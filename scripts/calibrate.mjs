#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fingerprint, grouped, parseNumbers, recommend, syntheticContext } from './calibrate-lib.mjs'

const argv = process.argv.slice(2)
const value = name => { const at = argv.indexOf(`--${name}`); return at < 0 ? undefined : argv[at + 1] }
const has = name => argv.includes(`--${name}`)

if (has('help')) {
  console.log(`Usage: pnpm calibrate [options]

Measures an OpenAI-compatible language-model deployment without reading a story.

  --mode quick|full           quick by default
  --url URL                   BENCH_LLM_URL or http://localhost:8081/v1
  --model NAME                BENCH_LLM_MODEL or qwen4-35b-a3b-heretic
  --reasoning LEVEL           BENCH_REASONING or off; use omit to send no field
  --contexts N,N              approximate prompt-token targets
  --cold-contexts N,N|none    override cold targets only
  --warm-contexts N,N|none    override warm-growth targets only
  --outputs N,N               maximum generated tokens
  --concurrency N,N           simultaneous requests to compare
                              use none to skip concurrency measurements
  --repeats N                 repetitions of each measurement
  --context N                 context used for concurrency tests
  --output N                  output used for concurrency tests
  --horizon N                 future turns used for compaction break-even
  --compaction-ms N           extra cost of making a compacted account
  --retain-ratio N            fraction retained by compaction; default 0.5
  --min-gain N                required speed gain before recommending; default 0.1
  --key-env NAME              environment variable holding the API key
  --body JSON                 extra top-level request fields (or BENCH_LLM_BODY)
  --chars-per-token N         synthetic text ratio; measured automatically when omitted
  --out FILE                  JSON result path
  --baseline FILE             extend a compatible earlier report
  --dry-run                   print the plan without requests
`)
  process.exit(0)
}

const mode = value('mode') ?? 'quick'
if (mode !== 'quick' && mode !== 'full') throw new Error('--mode must be quick or full')
const defaults = mode === 'quick'
  ? { contexts: [4096, 16384, 65536], outputs: [64, 256], concurrency: [1, 2, 4], repeats: 1 }
  : { contexts: [4096, 8192, 16384, 32768, 65536, 131072, 262144], outputs: [64, 256, 1024], concurrency: [1, 2, 4], repeats: 3 }
const configuredUrl = value('url') ?? process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1'
let urlEnd = configuredUrl.length
while (configuredUrl[urlEnd - 1] === '/') urlEnd -= 1
const baseUrl = configuredUrl.slice(0, urlEnd)
const model = value('model') ?? process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic'
const reasoning = value('reasoning') ?? process.env['BENCH_REASONING'] ?? 'off'
const contexts = parseNumbers(value('contexts'), defaults.contexts).sort((a, b) => a - b)
const optionalNumbers = (name, fallback) => value(name) === 'none' ? [] : parseNumbers(value(name), fallback).sort((a, b) => a - b)
const coldContexts = optionalNumbers('cold-contexts', contexts)
const warmContexts = optionalNumbers('warm-contexts', contexts)
const outputs = parseNumbers(value('outputs'), defaults.outputs).sort((a, b) => a - b)
const concurrencies = optionalNumbers('concurrency', defaults.concurrency)
const repeats = Number(value('repeats') ?? defaults.repeats)
const concurrencyContext = Number(value('context') ?? Math.min(16384, contexts.at(-1)))
const concurrencyOutput = Number(value('output') ?? (outputs.includes(256) ? 256 : outputs.at(-1)))
const horizon = Number(value('horizon') ?? 5)
const compactionMs = Number(value('compaction-ms') ?? 0)
const retainRatio = Number(value('retain-ratio') ?? 0.5)
const minGain = Number(value('min-gain') ?? 0.1)
for (const [name, number] of Object.entries({ repeats, concurrencyContext, concurrencyOutput, horizon })) if (!Number.isInteger(number) || number <= 0) throw new Error(`--${name} must be a positive integer`)
if (!Number.isFinite(compactionMs) || compactionMs < 0) throw new Error('--compaction-ms must be a non-negative number')
if (!(retainRatio > 0 && retainRatio < 1)) throw new Error('--retain-ratio must be between 0 and 1')
if (!(minGain >= 0 && minGain < 1)) throw new Error('--min-gain must be from 0 up to 1')
const keyName = value('key-env')
const apiKey = keyName === undefined ? undefined : process.env[keyName]
if (keyName !== undefined && apiKey === undefined) throw new Error(`--key-env names ${keyName}, but it is not set`)
const bodyText = value('body') ?? process.env['BENCH_LLM_BODY']
const extraBody = bodyText === undefined ? {} : JSON.parse(bodyText)
const slug = model.replace(/[^a-z0-9.-]+/gi, '-').replace(/^-|-$/g, '')
const out = resolve(value('out') ?? `eval/results/calibration-${slug}-${mode}.json`)
const baselinePath = value('baseline') === undefined ? undefined : resolve(value('baseline'))
const plan = { mode, baseUrl, model, reasoning, coldContexts, warmContexts, outputs, concurrencies, repeats, concurrencyContext, concurrencyOutput, horizon, compactionMs, retainRatio, minGain, baseline: baselinePath, out }
console.log(JSON.stringify(plan, null, 2))
if (has('dry-run')) process.exit(0)

const thinking = reasoning === 'omit' || reasoning === '' ? {} : reasoning === 'off' ? { metadata: { enable_thinking: 'false' } } : { reasoning_effort: reasoning }
const headers = { 'content-type': 'application/json', ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }) }
const timeoutMs = Number(value('timeout-ms') ?? 900_000)
let charsPerToken = Number(value('chars-per-token') ?? 0)
if (!Number.isFinite(charsPerToken) || charsPerToken < 0) throw new Error('--chars-per-token must be a positive number')

async function modelsMetadata() {
  try {
    const response = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(30_000) })
    if (!response.ok) return { error: `${response.status} ${await response.text()}`.slice(0, 300) }
    const answer = await response.json()
    const entries = Array.isArray(answer?.data) ? answer.data : []
    return { selected: entries.find(entry => entry?.id === model), available: entries.map(entry => entry?.id).filter(Boolean) }
  } catch (error) { return { error: error instanceof Error ? error.message : String(error) } }
}

const tokenUsage = usage => ({
  promptTokens: usage?.prompt_tokens ?? 0,
  outputTokens: usage?.completion_tokens ?? 0,
  cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_tokens_details?.cached ?? usage?.cached_tokens ?? 0,
})

async function completion({ requestedContext, requestedOutput, cache, seed, suffix }) {
  const made = syntheticContext(requestedContext, charsPerToken || 4)
  const system = cache === 'cold' ? `Cold calibration ${crypto.randomUUID()}. ${made.system}` : `Warm calibration ${seed}. ${made.system}`
  const prompt = `${made.material}\n\nContinue with an endless numbered list, one short item per line. Start at ${suffix ?? 1}. Do not conclude, explain, or stop voluntarily.`
  const request = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    temperature: 0,
    max_tokens: requestedOutput,
    stream: true,
    stream_options: { include_usage: true },
    ...thinking,
    ...extraBody,
  }
  const began = performance.now()
  let first
  let usage
  let content = ''
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(request), signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`${response.status}: ${(await response.text()).slice(0, 500)}`)
    if (response.body === null) throw new Error('the response had no body')
    const decoder = new TextDecoder()
    let pending = ''
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const data = line.trim().replace(/^data:\s*/, '')
        if (data === '' || data === '[DONE]') continue
        let event
        try { event = JSON.parse(data) } catch { continue }
        if (event.usage !== undefined) usage = event.usage
        const delta = event.choices?.[0]?.delta
        const text = delta?.content ?? delta?.reasoning_content ?? ''
        if (text !== '' && first === undefined) first = performance.now()
        content += text
      }
    }
    const ended = performance.now()
    const counted = tokenUsage(usage)
    const outputTokens = counted.outputTokens || Math.max(1, Math.round(content.length / 4))
    const decodeSeconds = first === undefined ? 0 : Math.max(0.001, (ended - first) / 1000)
    return {
      requestedContext, requestedOutput, cache,
      wallMs: Math.round(ended - began), ttftMs: Math.round((first ?? ended) - began),
      ...counted, outputTokens, decodeTokensPerSecond: Number((outputTokens / decodeSeconds).toFixed(2)),
    }
  } catch (error) {
    return { requestedContext, requestedOutput, cache, wallMs: Math.round(performance.now() - began), error: error instanceof Error ? error.message : String(error) }
  }
}

let targetingProbe
if (charsPerToken === 0) {
  process.stdout.write('measuring synthetic token ratio ... ')
  targetingProbe = await completion({ requestedContext: 2048, requestedOutput: 1, cache: 'cold', seed: 'targeting' })
  if (targetingProbe.error !== undefined || targetingProbe.promptTokens <= 0) throw new Error(`could not measure the synthetic token ratio: ${targetingProbe.error ?? 'the service reported no prompt tokens'}`)
  charsPerToken = Number((4 * 2048 / targetingProbe.promptTokens).toFixed(3))
  console.log(`${targetingProbe.promptTokens} prompt tokens; using ${charsPerToken} characters/token`)
}

const contextSamples = []
for (const requestedOutput of outputs) {
  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    for (const requestedContext of coldContexts) {
      process.stdout.write(`cold context=${requestedContext} output=${requestedOutput} repeat=${repeat} ... `)
      const sample = await completion({ requestedContext, requestedOutput, cache: 'cold', seed: `cold-${repeat}-${requestedContext}-${requestedOutput}` })
      contextSamples.push({ ...sample, repeat })
      console.log(sample.error ?? `${sample.wallMs}ms, ttft ${sample.ttftMs}ms, prompt ${sample.promptTokens}`)
    }
    const seed = `${fingerprint({ baseUrl, model, reasoning, requestedOutput })}-${repeat}`
    for (const requestedContext of warmContexts) {
      process.stdout.write(`warm context=${requestedContext} output=${requestedOutput} repeat=${repeat} ... `)
      const sample = await completion({ requestedContext, requestedOutput, cache: 'warm', seed })
      contextSamples.push({ ...sample, repeat })
      console.log(sample.error ?? `${sample.wallMs}ms, ttft ${sample.ttftMs}ms, prompt ${sample.promptTokens}, cached ${sample.cachedTokens}`)
    }
  }
}

const concurrencySamples = []
for (const concurrency of concurrencies) {
  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    const seed = `concurrency-${fingerprint({ baseUrl, model, reasoning, concurrency, repeat })}`
    await completion({ requestedContext: concurrencyContext, requestedOutput: 1, cache: 'warm', seed, suffix: 0 })
    process.stdout.write(`concurrency=${concurrency} context=${concurrencyContext} output=${concurrencyOutput} repeat=${repeat} ... `)
    const began = performance.now()
    const samples = await Promise.all(Array.from({ length: concurrency }, (_, index) => completion({ requestedContext: concurrencyContext, requestedOutput: concurrencyOutput, cache: 'warm', seed, suffix: 1000 + index * 1000 })))
    const batchMs = Math.round(performance.now() - began)
    concurrencySamples.push(...samples.map(sample => ({ ...sample, concurrency, repeat, batchMs })))
    console.log(`${batchMs}ms batch; ${samples.map(sample => sample.error ?? `${sample.wallMs}ms`).join(', ')}`)
  }
}

const metadata = await modelsMetadata()
let baseline
if (baselinePath !== undefined) {
  baseline = JSON.parse(await readFile(baselinePath, 'utf8'))
  for (const key of ['baseUrl', 'model', 'reasoning']) if (baseline.config?.[key] !== { baseUrl, model, reasoning }[key]) throw new Error(`the baseline has a different ${key}`)
  contextSamples.unshift(...(baseline.samples?.contexts ?? []))
  concurrencySamples.unshift(...(baseline.samples?.concurrency ?? []))
}
const config = { baseUrl, model, reasoning, extraBody, mode, coldContexts, warmContexts, outputs, concurrencies, repeats, concurrencyContext, concurrencyOutput, charsPerToken }
const report = {
  schema: 1,
  measuredAt: new Date().toISOString(),
  fingerprint: fingerprint({ baseUrl, model, reasoning, extraBody, metadata: metadata.selected }),
  config,
  metadata,
  ...(baselinePath === undefined ? {} : { extends: baselinePath }),
  targeting: { charsPerToken, ...(targetingProbe === undefined ? {} : { probe: targetingProbe }) },
  samples: { contexts: contextSamples, concurrency: concurrencySamples },
  contexts: grouped(contextSamples, ['cache', 'requestedContext', 'requestedOutput']),
  concurrency: grouped(concurrencySamples, ['concurrency', 'requestedContext', 'requestedOutput']),
}
report.recommendations = recommend(report, { horizon, compactionMs, retainRatio, minGain })
await mkdir(dirname(out), { recursive: true })
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`)
console.log(`\nSaved ${out}`)
console.log(JSON.stringify(report.recommendations, null, 2))
