import { createHash } from 'node:crypto'

export const median = values => percentile(values, 0.5)

export function percentile(values, part) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(part * sorted.length) - 1))
  return sorted[at]
}

export function summarise(samples) {
  const good = samples.filter(sample => sample.error === undefined)
  const field = key => good.map(sample => Number(sample[key] ?? 0)).filter(value => Number.isFinite(value))
  return {
    runs: samples.length,
    succeeded: good.length,
    failed: samples.length - good.length,
    wallMs: { median: median(field('wallMs')), p95: percentile(field('wallMs'), 0.95) },
    ttftMs: { median: median(field('ttftMs')), p95: percentile(field('ttftMs'), 0.95) },
    promptTokens: median(field('promptTokens')),
    outputTokens: median(field('outputTokens')),
    cachedTokens: median(field('cachedTokens')),
    cachedTokensP95: percentile(field('cachedTokens'), 0.95),
    cacheHitRuns: good.filter(sample => Number(sample.cachedTokens ?? 0) > 0).length,
    decodeTokensPerSecond: median(field('decodeTokensPerSecond')),
  }
}

export function grouped(samples, keys) {
  const groups = new Map()
  for (const sample of samples) {
    const key = keys.map(name => String(sample[name])).join('\u0000')
    const found = groups.get(key) ?? { values: Object.fromEntries(keys.map(name => [name, sample[name]])), samples: [] }
    found.samples.push(sample)
    groups.set(key, found)
  }
  return [...groups.values()].map(group => ({ ...group.values, ...summarise(group.samples) }))
}

const closest = (rows, target) => [...rows].sort((a, b) => Math.abs(a.promptTokens - target) - Math.abs(b.promptTokens - target))[0]

const interpolate = (rows, tokens) => {
  const sorted = [...rows].sort((a, b) => a.promptTokens - b.promptTokens)
  if (sorted.length === 0 || tokens < sorted[0].promptTokens || tokens > sorted.at(-1).promptTokens) return undefined
  const after = sorted.find(row => row.promptTokens >= tokens)
  const before = [...sorted].reverse().find(row => row.promptTokens <= tokens)
  if (before === undefined || after === undefined) return undefined
  if (before === after) return before.wallMs.median
  const part = (tokens - before.promptTokens) / (after.promptTokens - before.promptTokens)
  return before.wallMs.median + part * (after.wallMs.median - before.wallMs.median)
}

export function recommend(report, options = {}) {
  const horizon = options.horizon ?? 5
  const maxSlowdown = options.maxSlowdown ?? 1.5
  const retainRatio = options.retainRatio ?? 0.5
  const minGain = options.minGain ?? 0.1
  const rows = report.contexts.filter(row => row.succeeded > 0)
  const outputs = [...new Set(rows.map(row => row.requestedOutput))].sort((a, b) => a - b)
  const representativeOutput = outputs[Math.floor(outputs.length / 2)] ?? 0
  const comparable = rows.filter(row => row.requestedOutput === representativeOutput)
  const cold = comparable.filter(row => row.cache === 'cold')
  const warm = comparable.filter(row => row.cache === 'warm').sort((a, b) => a.promptTokens - b.promptTokens)
  const compactTarget = cold.length === 0 ? undefined : cold.reduce((best, row) => row.promptTokens < best.promptTokens ? row : best)
  const compactWarm = compactTarget === undefined || warm.length === 0 ? undefined : closest(warm, compactTarget.promptTokens)
  let breakEven
  if (compactTarget !== undefined && compactWarm !== undefined) {
    for (const row of warm.filter(row => row.promptTokens > compactTarget.promptTokens * 1.25)) {
      const keep = row.wallMs.median * horizon
      const compact = compactTarget.wallMs.median + compactWarm.wallMs.median * Math.max(0, horizon - 1) + (options.compactionMs ?? 0)
      if (keep > compact) { breakEven = { promptTokens: row.promptTokens, keepMs: keep, compactMs: compact, horizon }; break }
    }
  }
  const steps = warm.slice(1).map((row, index) => row.promptTokens - warm[index].promptTokens).filter(step => step > 0)
  const growthTokens = median(steps)
  let growthBreakEven
  if (cold.length > 0 && warm.length > horizon && growthTokens > 0) {
    for (const row of warm) {
      let keep = 0
      let compact = options.compactionMs ?? 0
      let complete = true
      for (let turn = 1; turn <= horizon; turn += 1) {
        const kept = interpolate(warm, row.promptTokens + growthTokens * turn)
        const foldedTokens = row.promptTokens * retainRatio + growthTokens * turn
        const folded = turn === 1 ? interpolate(cold, foldedTokens) : interpolate(warm, foldedTokens)
        if (kept === undefined || folded === undefined) { complete = false; break }
        keep += kept
        compact += folded
      }
      if (complete && keep >= compact * (1 + minGain)) {
        growthBreakEven = { promptTokens: row.promptTokens, compactToTokens: Math.round(row.promptTokens * retainRatio), growthTokens: Math.round(growthTokens), keepMs: Math.round(keep), compactMs: Math.round(compact), gain: Number(((keep - compact) / keep).toFixed(3)), horizon }
        break
      }
    }
  }
  const concurrency = report.concurrency.filter(row => row.succeeded > 0).sort((a, b) => a.concurrency - b.concurrency)
  const single = concurrency.find(row => row.concurrency === 1)
  let characterConcurrency = single === undefined ? 1 : single.concurrency
  if (single !== undefined) {
    for (const row of concurrency) if (row.wallMs.p95 <= single.wallMs.p95 * maxSlowdown) characterConcurrency = row.concurrency
  }
  const pair = concurrency.find(row => row.concurrency === 2)
  const backgroundAlongsideForeground = single !== undefined && pair !== undefined && pair.wallMs.p95 <= single.wallMs.p95 * 1.25
  return {
    representativeOutput,
    compactTargetTokens: compactTarget?.promptTokens,
    steadyStateBreakEven: breakEven,
    growthBreakEven,
    characterConcurrency,
    backgroundAlongsideForeground,
    basis: { horizon, maxSlowdown, compactionMs: options.compactionMs ?? 0, retainRatio, minGain },
  }
}

export function fingerprint(config) {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16)
}

export function parseNumbers(value, fallback) {
  if (value === undefined) return fallback
  const values = value.split(',').map(item => Number(item.trim()))
  if (values.length === 0 || values.some(value => !Number.isInteger(value) || value <= 0)) throw new Error(`expected positive integers separated by commas, got "${value}"`)
  return [...new Set(values)]
}

export function syntheticContext(targetTokens, charsPerToken = 4) {
  const system = 'You are measuring an inference deployment. Continue the requested harmless sequence exactly. Do not discuss the benchmark.'
  const lines = []
  let length = 0
  let index = 1
  const targetChars = Math.max(0, targetTokens * charsPerToken - system.length - 300)
  while (length < targetChars) {
    const line = `Record ${index}: lantern ${index % 97} crossed the quiet square; the brass clock marked ${index % 24}:${String(index % 60).padStart(2, '0')}; cedar, river, amber, slate.`
    lines.push(line)
    length += line.length + (lines.length === 1 ? 0 : 1)
    index += 1
  }
  return { system, material: lines.join('\n').slice(0, targetChars) }
}
