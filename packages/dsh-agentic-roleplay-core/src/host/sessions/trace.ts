import { MAX_TRACES, type TurnTrace } from '../../shared/trace.ts'
import { defineCodec, readMetadata, writeMetadata, type MetadataCodec, type MetadataStore } from '../storage/metadata.ts'

const KEY = 'trace'

interface TraceSession {
  metadata: Pick<MetadataStore, 'getValue' | 'setValue'>
}

const isTrace = (value: unknown): value is TurnTrace => typeof value === 'object' && value !== null
  && typeof (value as TurnTrace).turn === 'number' && typeof (value as TurnTrace).startedAt === 'number'

export const TRACE_CODEC: MetadataCodec<TurnTrace[]> = defineCodec<TurnTrace[]>(KEY, value => {
  if (!Array.isArray(value)) return undefined
  return value.filter(isTrace)
})

/** What the story kept of each turn's work, oldest first. It belongs to the story's state, so taking the story back takes the turns that no longer count with it. */
export function readTraces(session: TraceSession): TurnTrace[] {
  return readMetadata(session.metadata, TRACE_CODEC) ?? []
}

/** Adds to a turn's trace what one source of it knows; the sources (the characters' briefs, the scene, the log at the end of the turn) arrive at different times. */
export function updateTrace(session: TraceSession, turn: number, patch: Partial<Omit<TurnTrace, 'turn'>>, merge?: (current: TurnTrace) => Partial<Omit<TurnTrace, 'turn'>>): void {
  const all = readTraces(session)
  const at = all.findIndex(entry => entry.turn === turn)
  const current: TurnTrace = at === -1 ? { turn, startedAt: 0 } : all[at]!
  const next: TurnTrace = { ...current, ...patch, ...merge?.(current) }
  if (at === -1) all.push(next)
  else all[at] = next
  all.sort((a, b) => a.turn - b.turn)
  writeMetadata(session.metadata, TRACE_CODEC, all.slice(-MAX_TRACES))
}
