import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadData } from './framework/index.ts'
import { bootstrapMean, byKind, deliverySummary, describeKinds, flaky, reliability } from './report.ts'
import { recoverFromTraces, readProgressFile, rowKey } from './resume.ts'
import { dataHash, playRow, StoryRig, type RowRun } from './rows-run.ts'
import { openTrace, traceFolder } from './trace.ts'

/**
 * The rows played as stories against a running DSH on a throwaway root, with the script's turns and expectations.
 *   BENCH_LIVE=1 BENCH_URL=<dsh url with token> BENCH_ROOT=<the rig's roleplay root> BENCH_LABEL=rows npx vitest run tests/benchmark/rows-live.spec.ts
 * Choices (environment): BENCH_ROWS (row ids, comma separated; default every row that has a script, except `extended` rows), BENCH_EXTENDED=1 (include `extended` rows), BENCH_REPEAT, BENCH_OUT, BENCH_TRACE, BENCH_TRACE_DIR, BENCH_DSH_SESSIONS.
 * With BENCH_RIG_ID set, a matching run resumes: completed rows (a `done` event in their trace) are skipped, and a progress snapshot is rewritten after every row. BENCH_FRESH=1 starts again and removes this label's progress and traces; a different label also keeps them apart. A row that was in flight when the process stopped is played again.
 * Change BENCH_RIG_ID when the host build, provider routes, or rig configuration changes.
 * The models are the rig's: their requests and answers are in the game master's log, kept beside each trace.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'rows')
const repeat = Number(env('BENCH_REPEAT', '1'))
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const data = loadData()
const chosen = process.env['BENCH_ROWS']?.split(',')
const extended = process.env['BENCH_EXTENDED'] === '1'
const rows = data.rows.filter(row => row.script !== undefined && (chosen === undefined ? (extended || row.extended !== true) : chosen.includes(row.id)))
const fresh = process.env['BENCH_FRESH'] === '1'
const traceDir = traceFolder(out, label)
const progressFile = join(out, `rows-${label}.progress.json`)
const finalFile = join(out, `rows-${label}.json`)
// A remote host's build and routes are identified by the person running the rig.
const rigIdentity = process.env['BENCH_RIG_ID']
const manifest = rigIdentity === undefined ? undefined : createHash('sha256').update(JSON.stringify([
  'post-wait-v1', env('BENCH_SETTLE_SECONDS', '45'), rigIdentity, env('BENCH_SETTINGS', ''), env('BENCH_DECISION_MODEL', ''),
  env('BENCH_DECISION_URL', ''), env('BENCH_URL', ''), env('BENCH_ROOT', ''),
])).digest('hex')
const rowHashes = new Map(rows.map(row => [row.id, dataHash(data, row)]))
const selected = new Set<string>()
for (const row of rows) for (let run = 1; run <= repeat; run += 1) selected.add(rowKey(row.id, run))
const completed = new Map<string, RowRun>()
if (live && !fresh && manifest !== undefined) {
  for (const result of readProgressFile(progressFile, manifest) ?? []) {
    const key = rowKey(result.row, result.run)
    if (selected.has(key) && result.data === rowHashes.get(result.row)) completed.set(key, result)
  }
  if (traceDir !== undefined && completed.size < selected.size) {
    for (const result of recoverFromTraces(rows, data, traceDir, repeat, manifest)) {
      const key = rowKey(result.row, result.run)
      if (selected.has(key) && !completed.has(key)) completed.set(key, result)
    }
  }
} else if (live && fresh) {
  rmSync(progressFile, { force: true })
  if (traceDir !== undefined && process.env['BENCH_TRACE_DIR'] === undefined) rmSync(traceDir, { recursive: true, force: true })
}
const results: RowRun[] = [...completed.values()]

function summaryOf(complete: boolean): Record<string, unknown> {
  const normal = results.filter(result => result.planted === undefined)
  const judged = normal.filter(result => result.score !== undefined)
  const scores = judged.map(result => result.score!)
  return {
    label, complete, runs: results.length, planted: results.filter(result => result.planted !== undefined).map(result => `${result.row} #${result.run}: ${result.planted!.what}: ${result.planted!.outcome}`), failed: results.filter(result => result.failure !== undefined).map(result => `${result.row} #${result.run}: ${result.failure}`),
    cleanupFailures: results.flatMap(result => (result.cleanupFailures ?? []).map(message => `${result.row} #${result.run}: ${message}`)),
    score: judged.length === 0 ? 'n/a' : Number((judged.reduce((sum, result) => sum + result.score!, 0) / judged.length).toFixed(3)),
    scoreInterval: bootstrapMean(scores),
    submissionToDetection: deliverySummary(results),
    reliability: reliability(results),
    missed: normal.flatMap(result => result.verdicts.filter(verdict => verdict.held === false).map(verdict => `${result.row} #${result.run} ${verdict.where} ${verdict.expectation.type}${verdict.found === undefined ? '' : `: ${verdict.found}`}`)),
    byRow: Object.fromEntries(rows.map(row => [row.id, results.filter(result => result.row === row.id).map(result => result.score ?? 'n/a')])),
    byKind: describeKinds(byKind(results, row => data.worlds[data.rows.find(entry => entry.id === row)?.world ?? '']?.meta.theme ?? '')),
    flaky: flaky(results),
    byLanguage: Object.fromEntries(['en', 'zh'].map(language => { const scored = judged.filter(result => result.language === language); return [language, scored.length === 0 ? 'n/a' : Number((scored.reduce((sum, result) => sum + result.score!, 0) / scored.length).toFixed(3))] })),
    helpers: { count: results.reduce((sum, result) => sum + (result.helpers?.count ?? 0), 0), failed: results.reduce((sum, result) => sum + (result.helpers?.failed ?? 0), 0), refusals: results.reduce((sum, result) => sum + (result.helpers?.refusals ?? 0), 0), seconds: Math.round(results.reduce((sum, result) => sum + (result.helpers?.ms ?? 0), 0) / 1000) },
    seconds: results.reduce((sum, result) => sum + result.seconds, 0),
    usage: {
      runs: results.reduce((sum, result) => sum + (result.usage?.runs ?? 0), 0),
      masterTokens: results.reduce((sum, result) => sum + (result.usage?.masterTokens ?? 0), 0),
      helperTokens: results.reduce((sum, result) => sum + (result.usage?.helperTokens ?? 0), 0),
      totalTokens: results.reduce((sum, result) => sum + (result.usage?.totalTokens ?? 0), 0),
      masterPrompt: results.reduce((sum, result) => sum + (result.usage?.masterPrompt ?? 0), 0),
      helperPrompt: results.reduce((sum, result) => sum + (result.usage?.helperPrompt ?? 0), 0),
      masterCached: results.reduce((sum, result) => sum + (result.usage?.masterCached ?? 0), 0),
      helperCached: results.reduce((sum, result) => sum + (result.usage?.helperCached ?? 0), 0),
      masterSeconds: Math.round(results.reduce((sum, result) => sum + (result.usage?.masterMs ?? 0), 0) / 1000),
    },
    extended: rows.filter(row => row.extended === true).map(row => row.id),
  }
}

function writeResults(file: string, complete: boolean): void {
  mkdirSync(dirname(file), { recursive: true })
  const text = `${JSON.stringify({ manifest, summary: summaryOf(complete), results }, null, 1)}\n`
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, text)
  renameSync(temporary, file)
}

const writeProgress = (): void => { writeResults(progressFile, false) }

beforeAll(() => {
  if (live && results.length > 0) writeProgress()
})

describe.skipIf(!live)(`the rows played as stories (${label})`, () => {
  const url = env('BENCH_URL', '')
  const root = env('BENCH_ROOT', '')
  const rig = new StoryRig(url, root)
  it('has a row to play or resume', () => {
    expect(selected.size).toBeGreaterThan(0)
    expect([...completed.values()].flatMap(result => result.cleanupFailures ?? [])).toEqual([])
    expect([...completed.values()].filter(result => result.failure !== undefined).map(result => result.row)).toEqual([])
  })
  for (const row of rows) {
    for (let run = 1; run <= repeat; run += 1) {
      const key = rowKey(row.id, run)
      it.skipIf(completed.has(key))(`${row.id}${repeat > 1 ? ` #${run}` : ''}`, async () => {
        if (url === '' || root === '') throw new Error('set BENCH_URL (the DSH url with its token) and BENCH_ROOT (the rig\'s roleplay root)')
        let result: RowRun
        let trace: ReturnType<typeof openTrace> | undefined
        try {
          await rig.login()
          const script = data.scripts.find(entry => entry.id === row.script)!
          const folder = traceDir
          trace = openTrace(folder, `${row.id}-${run}`, { id: row.id, label, language: row.language, run, data: dataHash(data, row), manifest, options: { models: 'the rig\'s' } })
          result = await playRow(rig, data, row, script, trace, folder === undefined ? undefined : join(folder, `${row.id}-${run}.chat.jsonl.zstd`))
          trace.event('done')
        } catch (error) {
          result = { row: row.id, language: row.language, run: 0, data: dataHash(data, row), verdicts: [], score: undefined, turns: [], failure: error instanceof Error ? error.message : String(error), seconds: 0, trace: trace?.file }
        }
        results.push({ ...result, run })
        writeProgress()
        expect(result.cleanupFailures ?? []).toEqual([])
        expect(result.failure).toBeUndefined()
        expect(result.turns.length, 'the row played at least one turn of the story').toBeGreaterThan(0)
      }, 60 * 60_000)
    }
  }
})

afterAll(() => {
  if (!live || results.length === 0) return
  writeResults(progressFile, true)
  writeResults(finalFile, true)
  console.log(`benchmark results: ${finalFile}\n${JSON.stringify(summaryOf(true), null, 1)}`)
})
