import { describe, expect, it } from 'vitest'
import { bootstrapMean, byKind, deliverySummary, describeKinds, flaky, passAtK, reliability, repeatRows } from './report.ts'
import type { RowRun } from './rows-run.ts'

const run = (row: string, language: string, verdicts: [string, string, boolean | undefined][], planted = false): RowRun => ({
  row, language, run: 1, data: 'x', score: undefined, turns: [], seconds: 0,
  verdicts: verdicts.map(([where, type, held]) => ({ where, expectation: { type } as never, held })),
  ...planted ? { planted: { what: 'p', outcome: 'caught' as const } } : {},
})
const themes: Record<string, string> = { a: 'mystery', b: 'daily', p: 'mystery' }

it('measures submission latency without mixing in scripted waits or missing samples', () => {
  const row = run('a', 'en', [])
  row.turns.push({ say: '(wait 20 minutes)', seconds: 1200, segments: [] })
  expect(deliverySummary([row])).toEqual({ count: 0, p50Ms: null, p95Ms: null })
  expect(deliverySummary([row, { ...row, detectionMs: [300, 100, 200] }])).toEqual({ count: 3, p50Ms: 200, p95Ms: 300 })
})

describe('what repeated runs add up to', () => {
  const runs = [
    run('a', 'en', [['turn 1', 'narration-clean', true], ['story', 'trigger-fired', false]]),
    run('a', 'en', [['turn 1', 'narration-clean', true], ['story', 'trigger-fired', true]]),
    run('b', 'zh', [['turn 1', 'narration-clean', false], ['story', 'value-changed', undefined]]),
    run('p', 'en', [['turn 1', 'narration-clean', false]], true),
  ]

  it('tallies each kind by language and theme, apart, leaving planted rows out and counting what was not judged on its own', () => {
    expect(byKind(runs, row => themes[row]!)).toEqual([
      { kind: 'narration-clean', language: 'en', theme: 'mystery', held: 2, failed: 0, unjudged: 0 },
      { kind: 'narration-clean', language: 'zh', theme: 'daily', held: 0, failed: 1, unjudged: 0 },
      { kind: 'trigger-fired', language: 'en', theme: 'mystery', held: 1, failed: 1, unjudged: 0 },
      { kind: 'value-changed', language: 'zh', theme: 'daily', held: 0, failed: 0, unjudged: 1 },
    ])
  })

  it('names the expectations that held in some repeats and failed in others', () => {
    expect(flaky(runs)).toEqual([{ row: 'a', where: 'story', expectation: 'trigger-fired', held: 1, failed: 1 }])
  })

  it('writes a line a kind, with n/a where nothing could be judged', () => {
    const lines = describeKinds(byKind(runs, row => themes[row]!))
    expect(lines[0]).toContain('100%')
    expect(lines[3]).toContain('n/a')
  })
})

it('measures submission latency without mixing in scripted waits or missing samples', () => {
  const row = run('a', 'en', [])
  row.turns.push({ say: '(wait 20 minutes)', seconds: 1200, segments: [] })
  expect(deliverySummary([row])).toEqual({ count: 0, p50Ms: null, p95Ms: null })
  expect(deliverySummary([row, { ...row, detectionMs: [300, 100, 200] }])).toEqual({ count: 3, p50Ms: 200, p95Ms: 300 })
})

describe('what repeated runs add up to besides a mean', () => {
  const scored = (row: string, run: number, score: number | undefined) => ({
    row, language: 'en', run, data: 'x', verdicts: [], score, turns: [], seconds: 0,
  }) as RowRun
  const results = [
    scored('a', 1, 1), scored('a', 2, 0.5), scored('a', 3, 1),
    scored('b', 1, 0.5), scored('b', 2, 0.5),
    scored('c', 1, 1),
    scored('d', 1, undefined),
    { ...scored('p', 1, 0), planted: { what: 'p', outcome: 'caught' as const } },
  ]

  it('estimates pass^k the way τ-bench does: C(passed,k)/C(runs,k), zero when k cannot be met', () => {
    expect(passAtK(2, 3, 1)).toBeCloseTo(2 / 3)
    expect(passAtK(2, 3, 2)).toBeCloseTo(1 / 3)
    expect(passAtK(2, 3, 3)).toBe(0)
    expect(passAtK(0, 3, 1)).toBe(0)
    expect(passAtK(3, 3, 3)).toBe(1)
  })

  it('pools the scored runs of one row, leaving planted and unjudged runs out', () => {
    const rows = repeatRows(results)
    expect(rows.map(row => row.row)).toEqual(['a', 'b', 'c'])
    expect(rows[0]).toMatchObject({ runs: 3, passed: 2, passAtK: { 1: 2 / 3, 2: 1 / 3, 3: 0 } })
    expect(rows[0]!.mean).toBeCloseTo(5 / 6)
    expect(rows[0]!.variance).toBeCloseTo(1 / 12)
    expect(rows[1]).toMatchObject({ runs: 2, passed: 0, mean: 0.5, variance: 0, passAtK: { 1: 0, 2: 0 } })
    expect(rows[2]).toMatchObject({ runs: 1, passed: 1, mean: 1, variance: undefined, passAtK: { 1: 1 } })
  })

  it('reports pass^k over repeated rows, their variance, and the rows that held in every repeat', () => {
    const summary = reliability(results)
    expect(summary.rows).toBe(2)
    expect(summary.passAtK[1]).toBeCloseTo((2 / 3 + 0) / 2)
    expect(summary.passAtK[2]).toBeCloseTo((1 / 3 + 0) / 2)
    expect(summary.perfect).toEqual([])
    expect(summary.detail['a']).toMatchObject({ runs: 3, passed: 2 })
    expect(summary.detail['a']!.variance).toBeCloseTo(1 / 12)
    expect(summary.detail['c']).toBeUndefined()
  })

  it('bootstraps a seeded interval for the mean, degenerate but never empty', () => {
    expect(bootstrapMean([])).toBeUndefined()
    expect(bootstrapMean([0.5])).toEqual({ low: 0.5, high: 0.5 })
    expect(bootstrapMean([1, 1, 1])).toEqual({ low: 1, high: 1 })
    const sample = [0.5, 0.75, 1, 0.5, 1, 0.25]
    const first = bootstrapMean(sample, { seed: 7 })!
    const second = bootstrapMean(sample, { seed: 7 })!
    expect(first).toEqual(second)
    expect(first.low).toBeLessThanOrEqual(first.high)
    expect(first.low).toBeGreaterThanOrEqual(0.25)
    expect(first.high).toBeLessThanOrEqual(1)
    const mean = sample.reduce((sum, value) => sum + value, 0) / sample.length
    expect(first.low).toBeLessThanOrEqual(mean)
    expect(first.high).toBeGreaterThanOrEqual(mean)
  })
})
