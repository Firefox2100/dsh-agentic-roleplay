import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fingerprint, grouped, parseNumbers, recommend, syntheticContext } from './calibrate-lib.mjs'

test('calibration strips a long trailing slash run while retaining the endpoint path', () => {
  const script = fileURLToPath(new URL('./calibrate.mjs', import.meta.url))
  const endpoint = 'http://localhost:8081/v1'
  const plan = execFileSync(process.execPath, [script, '--dry-run', '--url', endpoint + '/'.repeat(4096)], { encoding: 'utf8' })
  assert.equal(JSON.parse(plan).baseUrl, endpoint)
})

test('parses lists and makes stable fingerprints', () => {
  assert.deepEqual(parseNumbers('4, 8,4', []), [4, 8])
  assert.throws(() => parseNumbers('4,no', []), /positive integers/)
  assert.equal(fingerprint({ a: 1 }), fingerprint({ a: 1 }))
  assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 2 }))
})

test('builds a synthetic context near the requested character budget', () => {
  const made = syntheticContext(4000, 4)
  assert.match(made.material, /Record 1:/)
  assert.ok(made.material.length > 14000)
  assert.ok(made.material.length < 17000)
})

test('groups samples and recommends a measured break and conservative concurrency', () => {
  const samples = [
    { cache: 'cold', requestedContext: 4000, requestedOutput: 256, promptTokens: 3900, outputTokens: 256, wallMs: 4000, ttftMs: 2000 },
    { cache: 'warm', requestedContext: 4000, requestedOutput: 256, promptTokens: 3900, outputTokens: 256, wallMs: 2000, ttftMs: 200 },
    { cache: 'warm', requestedContext: 64000, requestedOutput: 256, promptTokens: 62000, outputTokens: 256, wallMs: 6000, ttftMs: 500 },
  ]
  const contexts = grouped(samples, ['cache', 'requestedContext', 'requestedOutput'])
  const concurrency = [
    { concurrency: 1, wallMs: 1000, ttftMs: 100, promptTokens: 1000, outputTokens: 64 },
    { concurrency: 2, wallMs: 1200, ttftMs: 120, promptTokens: 1000, outputTokens: 64 },
    { concurrency: 4, wallMs: 2400, ttftMs: 240, promptTokens: 1000, outputTokens: 64 },
  ].map(sample => ({ ...sample, succeeded: 1, failed: 0, runs: 1, wallMs: { median: sample.wallMs, p95: sample.wallMs }, ttftMs: { median: sample.ttftMs, p95: sample.ttftMs } }))
  const result = recommend({ contexts, concurrency }, { horizon: 5 })
  assert.equal(result.steadyStateBreakEven.promptTokens, 62000)
  assert.equal(result.growthBreakEven, undefined)
  assert.equal(result.characterConcurrency, 2)
  assert.equal(result.backgroundAlongsideForeground, true)
})
