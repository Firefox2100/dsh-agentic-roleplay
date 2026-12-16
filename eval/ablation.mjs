#!/usr/bin/env node
// Compares two rows-live result files across correctness, latency, token cost, helper work and compaction. Use BENCH_SETTINGS to make the two runs from the same rows.
//   node eval/ablation.mjs <baseline.json> <variant.json> [--out report.json]
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const median = values => values.length === 0 ? 0 : [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const rounded = value => Number(value.toFixed(3))

function metrics(results) {
  const verdicts = results.flatMap(result => result.planted === undefined ? result.verdicts ?? [] : []).filter(verdict => verdict.held !== undefined)
  const turns = results.flatMap(result => result.turns ?? [])
  const helpers = results.flatMap(result => result.helpers === undefined ? [] : [result.helpers])
  const compactions = results.flatMap(result => result.compactions ?? [])
  const usage = results.flatMap(result => result.usage === undefined ? [] : [result.usage])
  return {
    runs: results.length,
    quality: verdicts.length === 0 ? null : rounded(verdicts.filter(verdict => verdict.held).length / verdicts.length),
    judged: verdicts.length,
    medianTurnSeconds: median(turns.map(turn => turn.seconds)),
    wallSeconds: results.reduce((sum, result) => sum + (result.seconds ?? 0), 0),
    helpers: {
      count: helpers.reduce((sum, item) => sum + (item.count ?? 0), 0),
      failed: helpers.reduce((sum, item) => sum + (item.failed ?? 0), 0),
      refusals: helpers.reduce((sum, item) => sum + (item.refusals ?? 0), 0),
      ms: helpers.reduce((sum, item) => sum + (item.ms ?? 0), 0),
    },
    compactions: { succeeded: compactions.filter(item => item.succeeded).length, failed: compactions.filter(item => !item.succeeded).length, shadowedTokens: compactions.reduce((sum, item) => sum + (item.shadowedTokens ?? 0), 0) },
    usage: usage.length === 0 ? null : {
      sessions: usage.reduce((sum, item) => sum + (item.sessions ?? 0), 0),
      runs: usage.reduce((sum, item) => sum + (item.runs ?? 0), 0),
      masterTokens: usage.reduce((sum, item) => sum + (item.masterTokens ?? 0), 0),
      helperTokens: usage.reduce((sum, item) => sum + (item.helperTokens ?? 0), 0),
      totalTokens: usage.reduce((sum, item) => sum + (item.totalTokens ?? 0), 0),
      masterMs: usage.reduce((sum, item) => sum + (item.masterMs ?? 0), 0),
    },
    continuitySnapshots: turns.filter(turn => turn.continuity !== undefined).length,
  }
}

const delta = (before, after) => before === null || after === null ? null : rounded(after - before)
const usageDelta = (before, after, field) => {
  const a = before.usage?.[field]
  const b = after.usage?.[field]
  return a === undefined || b === undefined ? null : rounded(b - a)
}

export function compareReports(baseline, variant) {
  const key = result => `${result.row}#${result.run}`
  const base = new Map(baseline.results.map(result => [key(result), result]))
  const changed = new Map(variant.results.map(result => [key(result), result]))
  const common = [...base.keys()].filter(id => changed.has(id))
  const mismatchedData = common.filter(id => base.get(id).data !== changed.get(id).data)
  if (mismatchedData.length > 0) throw new Error(`the benchmark data changed for: ${mismatchedData.join(', ')}`)
  const before = metrics(common.map(id => base.get(id)))
  const after = metrics(common.map(id => changed.get(id)))
  const rows = [...new Set(common.map(id => base.get(id).row))].sort().map(row => {
    const ids = common.filter(id => base.get(id).row === row)
    const a = metrics(ids.map(id => base.get(id)))
    const b = metrics(ids.map(id => changed.get(id)))
    return { row, baseline: a, variant: b, delta: { quality: delta(a.quality, b.quality), medianTurnSeconds: delta(a.medianTurnSeconds, b.medianTurnSeconds), wallSeconds: delta(a.wallSeconds, b.wallSeconds), helperCount: b.helpers.count - a.helpers.count, helperMs: b.helpers.ms - a.helpers.ms, totalTokens: usageDelta(a, b, 'totalTokens'), masterTokens: usageDelta(a, b, 'masterTokens'), masterMs: usageDelta(a, b, 'masterMs') } }
  })
  return {
    baseline: baseline.summary?.label ?? 'baseline', variant: variant.summary?.label ?? 'variant', matched: common.length,
    missing: { baseline: [...changed.keys()].filter(id => !base.has(id)), variant: [...base.keys()].filter(id => !changed.has(id)) },
    totals: { baseline: before, variant: after, delta: { quality: delta(before.quality, after.quality), medianTurnSeconds: delta(before.medianTurnSeconds, after.medianTurnSeconds), wallSeconds: delta(before.wallSeconds, after.wallSeconds), helperCount: after.helpers.count - before.helpers.count, helperMs: after.helpers.ms - before.helpers.ms, totalTokens: usageDelta(before, after, 'totalTokens'), masterTokens: usageDelta(before, after, 'masterTokens'), masterMs: usageDelta(before, after, 'masterMs') } },
    rows,
  }
}

function main(args) {
  const [baselineFile, variantFile] = args
  if (baselineFile === undefined || variantFile === undefined) throw new Error('usage: node eval/ablation.mjs <baseline.json> <variant.json> [--out report.json]')
  const at = args.indexOf('--out')
  const report = compareReports(JSON.parse(readFileSync(baselineFile, 'utf8')), JSON.parse(readFileSync(variantFile, 'utf8')))
  const text = `${JSON.stringify(report, null, 2)}\n`
  if (at >= 0) writeFileSync(resolve(args[at + 1]), text)
  else process.stdout.write(text)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === new URL(import.meta.url).pathname) main(process.argv.slice(2))
