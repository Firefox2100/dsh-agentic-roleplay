import type { RequestStat } from './diagnostics.ts'

/** A part of a model request's prompt and its size, estimated from the text: the service counts only the whole. */
export interface PromptPart {
  /** `system`, `tools`, `notices` (what the story told the agent at the start of its turn), `input` (what it was asked), `steps` (its own earlier calls and their results this turn), `earlier` (the rest of the conversation, which is what the reported total leaves). */
  id: string
  tokens: number
}

/** One tool call of the game master and how it went. */
export interface MasterCall {
  tool: string
  /** Milliseconds from the call to its result. */
  ms?: number
  /** The harness or the tool refused it. */
  failed: boolean
  /** The reason it was refused, or the start of what it returned. */
  note: string
}

/** One earlier event the game master was reminded of at the start of the turn, and what brought it back. */
export interface RemindedEvent {
  turn: number
  text: string
  how: 'search' | 'cues'
}

/** What the game master was reminded of from the records, and how much was left out. */
export interface SceneSelection {
  events: RemindedEvent[]
  /** Candidates the limit left out. */
  omitted: number
  /** How many turns the summaries have folded out of the conversation: only they are searched. */
  folded: number
}

/** How many of each kind of thing a character was given, or was not given although the story holds it. */
export interface AccessCounts {
  people: number
  places: number
  things: number
  routes: number
  factions: number
  lore: number
}

/** Names behind the withheld counts; kept only when the story keeps what the helpers were told, because they are what the character must not know. */
export type WithheldNames = Partial<Record<keyof AccessCounts, string[]>>

/** What one character was given for one activation and what the story holds that it was not given. */
export interface CharacterAccess {
  character: string
  /** The round's attempt: 2 is the retry. */
  attempt: number
  given: AccessCounts & {
    memories: { clear: number; faded: number; vague: number }
    relationships: number
    present: number
    carrying: number
    cues: number
  }
  withheld: AccessCounts & {
    /** Hidden things in the character's own place. */
    hidden: number
    /** Events the story recorded that this character took no part in. */
    events: number
  }
  names?: WithheldNames
}

/** A look-up a character made that came back empty: it asked its own memory, its known entities or its lore for something it has nothing on. */
export interface MissingKnowledge {
  character: string
  /** `recall_my_memories`, `recall_my_known_entities` or `recall_my_lore`. */
  tool: string
  about: string
}

/** What the decision model made of a character's background for the moment it answered: how likely each entry it knows was to bear on it, and what became of it. */
export interface BackgroundVerdicts {
  character: string
  /** `given`: put into the brief. `unsure`: left to the character. `clear`: not given. */
  entries: { title: string; probability: number; outcome: 'given' | 'unsure' | 'clear' }[]
  /** Whether the character was given this (`on`) or only asked about (`shadow`). */
  acted: boolean
}

/** Where the game master's turn went and what it was given, from the chat's log and what the store knew at the time. */
export interface TurnTrace {
  turn: number
  startedAt: number
  /** When the output was delivered; absent while the turn runs. */
  endedAt?: number
  /** From the start of the turn to the first request: the wait for earlier background work and the scene notice. */
  beforeMs?: number
  /** Keeper jobs attributed to the turn that requested publication. */
  keeperAttempts?: {
    rounds: number
    queueMs: number
    attemptMs: number
    publishMs: number
    stageMs?: number
    claimsMs?: number
    keeperMs?: number
    tokenRetry?: boolean
    verifiedFromReceipt?: boolean
    outcome: 'published' | 'failed' | 'cancelled'
  }[]
  /** Work completed by the variable tracker after this turn. */
  variableTracking?: {
    items: number
    decided: number
    escalated: number
    fallbacks: number
    decisionMs: number
    classifierLlmMs: number
    valueLlmMs: number
  }
  /** Background jobs attributed to the turn that enqueued them. Times are wall-clock milliseconds. */
  backgroundWork?: { kind: string; queuedAt: number; startedAt?: number; endedAt: number; outcome: 'completed' | 'cancelled' | 'superseded' | 'failed' }[]
  /** First pre-step hook timings. Recall wait counts only time remaining when the vector is needed. */
  preparation?: {
    downstreamMs: number
    residencyMs: number
    backgroundMs: number
    backgroundJobs?: string[]
    /** Elapsed from admission wait start to last settlement of each job kind. Intervals can overlap. */
    backgroundSettledMs?: Record<string, number>
    syncMs: number
    timelineMs: number
    recallWaitMs: number
    totalMs: number
    overlapsBackground: boolean
  }
  /** Time from DSH turn start to the tool results the transcript can render. */
  delivery?: { previewMs?: number; outputMs?: number }
  /** The game master's requests with the parts of each prompt. */
  requests?: RequestStat[]
  calls?: MasterCall[]
  /** What stopped the turn from ending or ran the game master on after a refusal: the harness's own messages to it. */
  steered?: string[]
  /** The sections of the scene notice. */
  scene?: PromptPart[]
  selected?: SceneSelection
  access?: CharacterAccess[]
  /** What the characters looked up and found nothing on. */
  missing?: MissingKnowledge[]
  /** The decision model's verdicts on each character's background. */
  background?: BackgroundVerdicts[]
  /** The tracked values the check after the turn set: the value and whom it is of, before and after. */
  tracked?: { key: string; from: string; to: string }[]
}

/** The most turns a session keeps a trace of: the oldest are dropped. */
export const MAX_TRACES = 30
/** The most calls, steering messages and characters one trace keeps. */
export const MAX_TRACE_CALLS = 60
export const MAX_TRACE_STEERED = 20
export const MAX_TRACE_ACCESS = 40
export const MAX_TRACE_MISSING = 40
export const MAX_TRACE_BACKGROUND = 20
/** Longest note kept for one call or steering message. */
export const MAX_TRACE_NOTE = 240
