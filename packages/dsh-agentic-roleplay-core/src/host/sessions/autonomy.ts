import type { Session } from '@dsh-agentic-roleplay/state'
import { defineCodec, isFiniteNumber, isInteger, isRecord, readMetadata, writeMetadata, type MetadataCodec, type MetadataStore } from '../storage/metadata.ts'

type AutonomySession = { metadata: Pick<MetadataStore, 'getValue' | 'setValue'> }

const KEY = 'autonomy'
/** The most messages kept for the story to be told of at the player's next message. */
const MAX_INBOX = 20

/** A message a character wrote to the player while the player was away. */
export interface AutonomyMessage {
  /** When it was written, in UTC milliseconds. */
  at: number
  /** The character's key. */
  character: string
  name: string
  text: string
}

/** Something said to a character who was asleep, which it answers once it wakes. */
export interface AutonomyWaiting {
  character: string
  name: string
  /** What happened where the character could not answer, as the game master described it to them, oldest first. */
  situations: string[]
  /** When it was said, in UTC milliseconds. */
  at: number
}

/** The most replies kept waiting for sleepers. */
const MAX_WAITING = 10

/** What the story did on its own since the player last wrote. */
export interface AutonomyState {
  /** How many things the characters did on their own with no message from the player in between. */
  unanswered: number
  /** When each character was last asked whether to write, by key (whether it wrote or not). */
  sent: Record<string, number>
  /** What the story has not been told of yet. */
  inbox: AutonomyMessage[]
  /** What was said to characters who were asleep, to be answered when they wake: one per character. */
  waiting: AutonomyWaiting[]
}

const isMessage = (value: unknown): value is AutonomyMessage =>
  isRecord(value)
  && typeof value.at === 'number'
  && typeof value.character === 'string'
  && typeof value.name === 'string'
  && typeof value.text === 'string'

const isWaiting = (value: unknown): value is AutonomyWaiting =>
  isRecord(value)
  && typeof value.at === 'number'
  && typeof value.character === 'string'
  && typeof value.name === 'string'
  && (typeof value.situation === 'string' || (Array.isArray(value.situations) && value.situations.every(line => typeof line === 'string')))

/** A reply kept by an older version held one situation; it is the same as a list of one. */
const withSituations = (entry: AutonomyWaiting & { situation?: string }): AutonomyWaiting => {
  const { situation, ...rest } = entry
  return { ...rest, situations: Array.isArray(entry.situations) ? entry.situations : situation === undefined ? [] : [situation] }
}

/** What the story did on its own: a partial or corrupt record is read as the defaults it can stand for. */
export const AUTONOMY_CODEC: MetadataCodec<AutonomyState> = defineCodec<AutonomyState>(KEY, (value) => {
  if (!isRecord(value)) return undefined
  const sent: Record<string, number> = isRecord(value.sent) ? Object.fromEntries(Object.entries(value.sent).filter(([, at]) => isFiniteNumber(at))) as Record<string, number> : {}
  return {
    unanswered: isInteger(value.unanswered) ? value.unanswered : 0,
    sent,
    inbox: Array.isArray(value.inbox) ? value.inbox.filter(isMessage) as unknown as AutonomyMessage[] : [],
    waiting: Array.isArray(value.waiting) ? value.waiting.filter(isWaiting).map(entry => withSituations(entry as unknown as AutonomyWaiting & { situation?: string })) : [],
  }
})

/** What the story's last look around found, for the editor to read after a turn that went wrong. */
export interface AutonomyLook {
  outcome: string
  at: number
}

/** `autonomy.look` is written by the turn and only kept for diagnosing it. */
export const LOOK_CODEC: MetadataCodec<AutonomyLook> = defineCodec<AutonomyLook>('autonomy.look', value => (
  isRecord(value) && typeof value.outcome === 'string' && isFiniteNumber(value.at) ? { outcome: value.outcome, at: value.at } : undefined
))

export function readAutonomy(session: AutonomySession): AutonomyState {
  return readMetadata(session.metadata, AUTONOMY_CODEC) ?? { unanswered: 0, sent: {}, inbox: [], waiting: [] }
}

/** A character wrote to the player: it counts as one more thing done without a reply, and waits to be told to the story. */
export function recordMessage(session: AutonomySession, message: AutonomyMessage): AutonomyState {
  const state = readAutonomy(session)
  const next: AutonomyState = { ...state, unanswered: state.unanswered + 1, sent: { ...state.sent, [message.character]: message.at }, inbox: [...state.inbox, message].slice(-MAX_INBOX) }
  writeMetadata(session.metadata, AUTONOMY_CODEC, next)
  return next
}

/** A character was asked whether it wants to write and did not: it is not asked again until the gap has passed. */
export function recordAsk(session: AutonomySession, character: string, at: number): void {
  const state = readAutonomy(session)
  writeMetadata(session.metadata, AUTONOMY_CODEC, { ...state, sent: { ...state.sent, [character]: at } })
}

/** The most things kept for one sleeper: it answers them together when it wakes. */
const MAX_SITUATIONS = 5

/** Something was left for a sleeper: it is kept with what was already waiting for the same character, to be answered when the character wakes. */
export function queueReply(session: AutonomySession, waiting: AutonomyWaiting): void {
  const state = readAutonomy(session)
  const before = state.waiting.find(entry => entry.character === waiting.character)
  const situations = [...(before?.situations ?? []), ...waiting.situations.filter(line => !(before?.situations ?? []).includes(line))].slice(-MAX_SITUATIONS)
  writeMetadata(session.metadata, AUTONOMY_CODEC, { ...state, waiting: [...state.waiting.filter(entry => entry.character !== waiting.character), { ...waiting, situations }].slice(-MAX_WAITING) })
}

/** These replies are no longer waiting: they were answered, or the character did not want to. */
export function dropWaiting(session: AutonomySession, characters: readonly string[]): void {
  const state = readAutonomy(session)
  if (!state.waiting.some(entry => characters.includes(entry.character))) return
  writeMetadata(session.metadata, AUTONOMY_CODEC, { ...state, waiting: state.waiting.filter(entry => !characters.includes(entry.character)) })
}

/** The player wrote: what the story was not told of yet, and the count of things done without a reply starts again. */
export function takeInbox(session: AutonomySession): AutonomyMessage[] {
  const state = readAutonomy(session)
  if (state.inbox.length === 0 && state.unanswered === 0) return []
  writeMetadata(session.metadata, AUTONOMY_CODEC, { ...state, unanswered: 0, inbox: [] })
  return state.inbox
}

/** When the player last played: the last turn, or the start of a story not yet played. */
export function lastPlayerAt(session: Pick<Session, 'metadata'>): number | undefined {
  const { lastPlayedAt, createdAt } = session.metadata.get()
  const at = Date.parse(lastPlayedAt ?? createdAt)
  return Number.isNaN(at) ? undefined : at
}
