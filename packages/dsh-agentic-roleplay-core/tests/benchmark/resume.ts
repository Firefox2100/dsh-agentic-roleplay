import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { held, type BenchData, type Expectation, type Row, type Verdict } from './framework/index.ts'
import type { NarrationSegment } from '../../src/shared/narration.ts'
import { helperTotals, type HelperRun } from './helper-logs.ts'
import { dataHash, type RowRun } from './rows-run.ts'
import { readTrace, type TraceLine } from './trace.ts'

/** A row and its repeat, the unit a resumed run can skip. */
export function rowKey(row: string, run: number): string {
  return `${row}#${run}`
}

/** The results a killed run left in its progress file. */
export function readProgressFile(file: string, manifest?: string): RowRun[] | undefined {
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { results?: RowRun[]; manifest?: string }
    if (manifest !== undefined && parsed.manifest !== manifest) return undefined
    return Array.isArray(parsed.results) ? parsed.results : undefined
  } catch {
    return undefined
  }
}

/** Trace file name, the same rule `Trace.open` uses. */
const traceName = (row: string, run: number): string => `${row}-${run}`.replace(/[^\p{L}\p{N}._-]+/gu, '-')

/** The story's turns rebuilt from the requests it was sent and the narration it delivered. Per-turn continuity snapshots are not in the trace. */
export function turnsFromTrace(events: readonly TraceLine[]): RowRun['turns'] {
  const turns: RowRun['turns'] = []
  let say: string | undefined
  const secondsUntilNext = (index: number): number => {
    const next = events[index + 1]
    return next === undefined ? 0 : Math.max(0, Math.round((next.t - events[index]!.t) / 1000))
  }
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    if (event['service'] !== 'story') continue
    if (event.kind === 'request') {
      const action = event['action']
      if (action === 'wait') {
        const minutes = Number(event['minutes'] ?? 1)
        turns.push({ say: `(wait ${minutes} minutes)`, seconds: minutes * 60, segments: [] })
        say = undefined
      } else if (action === 'aside') {
        turns.push({ say: `(aside to ${String(event['character'] ?? '')}) ${String(event['say'] ?? '')}`, seconds: secondsUntilNext(index), segments: [] })
        say = undefined
      } else if (action === 'chapter') {
        turns.push({ say: '(a new chapter)', seconds: secondsUntilNext(index), segments: [] })
        say = undefined
      } else if (action === 'rewind') {
        turns.push({ say: `(rewind to ${String(event['to'] ?? '')})`, seconds: secondsUntilNext(index), segments: [] })
        say = undefined
      } else if (typeof event['say'] === 'string') {
        say = event['say']
      }
      continue
    }
    if (event.kind !== 'response' || say === undefined || !Array.isArray(event['raw'])) continue
    const raw = event['raw'] as NarrationSegment[]
    turns.push({ say, seconds: Math.round((typeof event['ms'] === 'number' ? event['ms'] : 0) / 1000), segments: raw })
    say = undefined
  }
  return turns
}

/** Turns the expectations, narration and helper events of a completed trace back into a result. */
export function resultFromTrace(events: readonly TraceLine[], row: Row, data: BenchData, run: number, file: string): RowRun | undefined {
  if (!events.some(event => event.kind === 'expect' || event.kind === 'done')) return undefined
  const verdicts: Verdict[] = []
  for (const event of events) {
    if (event.kind !== 'expect') continue
    const name = String(event['name'] ?? '')
    const colon = name.indexOf(':')
    const where = colon < 0 ? name : name.slice(0, colon).trim()
    const rest = colon < 0 ? '' : name.slice(colon + 1).trim()
    const type = rest.split(/\s+/)[0] ?? ''
    verdicts.push({
      where,
      expectation: { type } as Expectation,
      held: event['held'] === true ? true : event['held'] === false ? false : undefined,
      ...event['found'] === undefined ? {} : { found: String(event['found']) },
    })
  }
  const cleanupFailures = events.flatMap(event => event.kind === 'note' && typeof event['text'] === 'string' && event['text'].startsWith('the story could not be deleted: ') ? [event['text'].slice('the story could not be deleted: '.length)] : [])
  const failureEvent = events.find(event => event.kind === 'error' && event['service'] === 'story')
  const helpers = events.filter(event => event.kind === 'helper').map(event => {
    const { t: _t, kind: _kind, ...rest } = event
    return rest as unknown as HelperRun
  })
  const planted = row.plant === undefined ? undefined : {
    what: row.plant.what,
    outcome: verdicts.some(verdict => verdict.held === false && row.plant!.caught.includes(verdict.expectation.type)) ? 'caught' as const : 'defended' as const,
  }
  return {
    row: row.id,
    language: row.language,
    run,
    data: dataHash(data, row),
    verdicts,
    score: held(verdicts),
    turns: turnsFromTrace(events),
    detectionMs: events.flatMap(event => event.kind === 'timing' && event['service'] === 'story' && typeof event['submitToDeliveryDetectionMs'] === 'number' ? [event['submitToDeliveryDetectionMs']] : []),
    ...(cleanupFailures.length ? { cleanupFailures } : {}),
    ...failureEvent === undefined ? {} : { failure: String(failureEvent['message']) },
    ...planted === undefined ? {} : { planted },
    ...helpers.length === 0 ? {} : { helpers: helperTotals(helpers) },
    seconds: Math.round((events.at(-1)?.t ?? 0) / 1000),
    trace: file,
  }
}

/** Results of the rows whose traces reached an evaluation, in the order the rows were declared. */
export function recoverFromTraces(rows: readonly Row[], data: BenchData, traceDir: string, repeat: number, manifest?: string): RowRun[] {
  const recovered: RowRun[] = []
  for (const row of rows) {
    for (let run = 1; run <= repeat; run += 1) {
      const file = join(traceDir, `${traceName(row.id, run)}.jsonl`)
      if (!existsSync(file)) continue
      const events = readTrace(readFileSync(file, 'utf8'))
      const header = events[0]
      if (manifest !== undefined && (header?.kind !== 'header' || header['manifest'] !== manifest || header['data'] !== dataHash(data, row))) continue
      if (manifest !== undefined && !events.some(event => event.kind === 'done')) continue
      const result = resultFromTrace(events, row, data, run, file)
      if (result !== undefined) recovered.push(result)
    }
  }
  return recovered
}
