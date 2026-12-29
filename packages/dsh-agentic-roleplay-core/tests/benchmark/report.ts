import type { RowRun } from './rows-run.ts'

// Only measured submissions, excluding scripted waits, rewinds and other controls.
export function deliverySummary(rows: readonly RowRun[]) {
  const times = rows.flatMap(row => row.detectionMs ?? []).sort((a, b) => a - b)
  const percentile = (fraction: number) => times[Math.ceil(times.length * fraction) - 1] ?? null
  return { count: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) }
}

/** How often expectations of one kind held, failed or could not be judged. */
export interface Tally {
  held: number
  failed: number
  unjudged: number
}

export interface KindRow extends Tally {
  kind: string
  language: string
  theme: string
}

export interface Flaky {
  row: string
  where: string
  expectation: string
  held: number
  failed: number
}

const empty = (): Tally => ({ held: 0, failed: 0, unjudged: 0 })
const add = (tally: Tally, held: boolean | undefined): void => { if (held === undefined) tally.unjudged += 1; else if (held) tally.held += 1; else tally.failed += 1 }
const label = (expectation: object): string => Object.entries(expectation).map(([key, value]) => (key === 'type' ? String(value) : `${key}=${String(value)}`)).join(' ')

/**
 * What the runs add up to by kind of expectation, language and theme: planted rows are left out (their failures are what they are for). Reported apart per cell,
 * never averaged across languages or themes.
 */
export function byKind(results: readonly RowRun[], themeOf: (row: string) => string): KindRow[] {
  const cells = new Map<string, KindRow>()
  for (const result of results) {
    if (result.planted !== undefined) continue
    for (const verdict of result.verdicts) {
      const key = `${verdict.expectation.type}|${result.language}|${themeOf(result.row)}`
      const cell = cells.get(key) ?? { kind: verdict.expectation.type, language: result.language, theme: themeOf(result.row), ...empty() }
      add(cell, verdict.held)
      cells.set(key, cell)
    }
  }
  return [...cells.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.language.localeCompare(b.language) || a.theme.localeCompare(b.theme))
}

/** The expectations of a row that held in some repeats and failed in others: the ones a single pass cannot be trusted on. Only repeated rows can show one. */
export function flaky(results: readonly RowRun[]): Flaky[] {
  const seen = new Map<string, Flaky>()
  for (const result of results) {
    if (result.planted !== undefined) continue
    for (const verdict of result.verdicts) {
      if (verdict.held === undefined) continue
      const key = `${result.row}|${verdict.where}|${label(verdict.expectation)}`
      const entry = seen.get(key) ?? { row: result.row, where: verdict.where, expectation: label(verdict.expectation), held: 0, failed: 0 }
      if (verdict.held) entry.held += 1
      else entry.failed += 1
      seen.set(key, entry)
    }
  }
  return [...seen.values()].filter(entry => entry.held > 0 && entry.failed > 0)
}

/** The kinds as lines of text, one per kind, language and theme, with the share that held among those judged. */
export function describeKinds(rows: readonly KindRow[]): string[] {
  return rows.map((row) => {
    const judged = row.held + row.failed
    return `${row.kind.padEnd(20)} ${row.language}  ${row.theme.padEnd(8)} ${judged === 0 ? 'n/a' : `${Math.round((100 * row.held) / judged)}%`.padStart(4)}  (${row.held}/${judged}${row.unjudged > 0 ? `, ${row.unjudged} not judged` : ''})`
  })
}

/** A confidence interval on the 0..1 score scale. */
export interface Interval {
  low: number
  high: number
}

/** A small deterministic PRNG (mulberry32): the reported intervals must be reproducible from the same runs. */
function randomOf(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The τ-bench pass^k estimator: of n observed runs of one row c passed, how likely are k random runs without
 * replacement among those observed to all pass — C(c,k) / C(n,k). k=1 is the ordinary pass rate; k>1 asks whether
 * the row is solved reliably, not merely solved once.
 */
export function passAtK(passed: number, runs: number, k: number): number {
  if (k < 1 || runs < k || passed < k) return 0
  let value = 1
  for (let i = 0; i < k; i += 1) value *= (passed - i) / (runs - i)
  return value
}

/** One row's scored runs pooled: what a single pass cannot tell about variance and reliability. */
export interface RowAttempts {
  row: string
  /** Scored runs only: planted rows and runs whose expectations were never judged are left out. */
  runs: number
  passed: number
  mean: number
  /** Sample variance of the run scores, undefined for a single run. */
  variance: number | undefined
  /** Pass^k for every k from 1 through the number of scored runs. */
  passAtK: Record<number, number>
}

/** Pool the runs a row was played with, keeping rows apart (a row's difficulty is not another row's luck). */
export function repeatRows(results: readonly RowRun[]): RowAttempts[] {
  const scores = new Map<string, number[]>()
  for (const result of results) {
    if (result.planted !== undefined || result.score === undefined) continue
    const list = scores.get(result.row) ?? []
    list.push(result.score)
    scores.set(result.row, list)
  }
  return [...scores].map(([row, list]) => {
    const runs = list.length
    const passed = list.filter(score => score >= 1).length
    const mean = list.reduce((sum, score) => sum + score, 0) / runs
    const variance = runs < 2 ? undefined : list.reduce((sum, score) => sum + (score - mean) ** 2, 0) / (runs - 1)
    const curve: Record<number, number> = {}
    for (let k = 1; k <= runs; k += 1) curve[k] = passAtK(passed, runs, k)
    return { row, runs, passed, mean, variance, passAtK: curve }
  })
}

/** What repeated runs add up to besides a mean: pass^k, per-row variance and which rows held in every run. */
export interface Reliability {
  /** Rows with more than one scored run. */
  rows: number
  /** Mean pass^k over those rows, for each k all of them reached (1..fewest scored runs). */
  passAtK: Record<number, number>
  /** Repeated rows that passed (score 1) in every scored run. */
  perfect: string[]
  /** Per repeated row: runs, passed runs, mean, variance and pass^k curve. */
  detail: Record<string, { runs: number; passed: number; mean: number; variance: number | undefined; passAtK: Record<number, number> }>
}

export function reliability(results: readonly RowRun[]): Reliability {
  const repeated = repeatRows(results).filter(row => row.runs > 1)
  const shared = repeated.length === 0 ? 0 : Math.min(...repeated.map(row => row.runs))
  const passAtKByK: Record<number, number> = {}
  for (let k = 1; k <= shared; k += 1) passAtKByK[k] = repeated.reduce((sum, row) => sum + (row.passAtK[k] ?? 0), 0) / repeated.length
  return {
    rows: repeated.length,
    passAtK: passAtKByK,
    perfect: repeated.filter(row => row.passed === row.runs).map(row => row.row),
    detail: Object.fromEntries(repeated.map(row => [row.row, { runs: row.runs, passed: row.passed, mean: row.mean, variance: row.variance, passAtK: row.passAtK }])),
  }
}

/**
 * A percentile bootstrap interval for the mean of the given (run) scores: resamples the observed values with
 * replacement, no normality assumed. Seeded, so the same results always give the same interval.
 */
export function bootstrapMean(values: readonly number[], options: { samples?: number; seed?: number; level?: number } = {}): Interval | undefined {
  if (values.length === 0) return undefined
  if (values.length === 1) return { low: values[0]!, high: values[0]! }
  const samples = options.samples ?? 2000
  const level = options.level ?? 0.95
  const random = randomOf(options.seed ?? 1)
  const means: number[] = []
  for (let sample = 0; sample < samples; sample += 1) {
    let sum = 0
    for (let i = 0; i < values.length; i += 1) sum += values[Math.floor(random() * values.length)]!
    means.push(sum / values.length)
  }
  means.sort((a, b) => a - b)
  const quantile = (p: number): number => {
    const index = (means.length - 1) * p
    const low = Math.floor(index)
    const high = Math.ceil(index)
    return means[low]! + (means[high]! - means[low]!) * (index - low)
  }
  return { low: quantile((1 - level) / 2), high: quantile((1 + level) / 2) }
}
