import { NO_TOKENS, addTokens, type TokenCount, type TurnUsage } from '../../shared/usage.ts'
import { defineCodec, readMetadata, writeMetadata, type MetadataCodec, type MetadataStore } from '../storage/metadata.ts'

const KEY = 'usage'

interface UsageSession {
  metadata: Pick<MetadataStore, 'getValue' | 'setValue'>
}

const isCount = (value: unknown): value is TokenCount => typeof value === 'object' && value !== null
  && ['input', 'cached', 'output'].every(field => typeof (value as Record<string, unknown>)[field] === 'number')

const isUsage = (value: unknown): value is TurnUsage => typeof value === 'object' && value !== null
  && typeof (value as TurnUsage).turn === 'number' && typeof (value as TurnUsage).runs === 'number' && isCount((value as TurnUsage).master) && isCount((value as TurnUsage).helpers)

export const USAGE_CODEC: MetadataCodec<TurnUsage[]> = defineCodec<TurnUsage[]>(KEY, value => {
  if (!Array.isArray(value)) return undefined
  return value.filter(isUsage)
})

/** What each turn used, oldest first. The record belongs to the story's state, so taking the story back takes the turns that no longer count with it. */
export function readUsage(session: UsageSession): TurnUsage[] {
  return readMetadata(session.metadata, USAGE_CODEC) ?? []
}

/** Adds tokens to a turn's record: the game master's own, or a helper's run. */
export function addUsage(session: UsageSession, turn: number, who: 'master' | 'helper', tokens: TokenCount, masterMs?: number): void {
  const all = readUsage(session)
  const at = all.findIndex(entry => entry.turn === turn)
  const entry: TurnUsage = at === -1 ? { turn, master: NO_TOKENS, helpers: NO_TOKENS, runs: 0 } : all[at]!
  const next: TurnUsage = who === 'master' ? { ...entry, master: addTokens(entry.master, tokens), ...masterMs === undefined ? {} : { masterMs: (entry.masterMs ?? 0) + masterMs } } : { ...entry, helpers: addTokens(entry.helpers, tokens), runs: entry.runs + 1 }
  if (at === -1) all.push(next)
  else all[at] = next
  all.sort((a, b) => a.turn - b.turn)
  writeMetadata(session.metadata, USAGE_CODEC, all)
}
