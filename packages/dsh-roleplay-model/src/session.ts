import type { CharacterDefinition } from './character.ts'
import type { JsonValue } from './json.ts'
import type { CharacterStart } from './state.ts'
import type { Intent } from './intent.ts'

export const CHARACTER_CONTROLS = ['player', 'agent'] as const

export type CharacterId = number
export type IntentId = number

/** Who decides what a character does in a session. */
export type CharacterControl = typeof CHARACTER_CONTROLS[number]

/**
 * Where a session's world came from. The session keeps no copy of the world,
 * so this is only a reference; further provenance can go in `extra` without a
 * schema change.
 */
export interface WorldReference {
  /** The world's stable id, kept in its `world.json`; not a database id. */
  id: string
  name: string
  version?: string
  /** Identifies the exact world content the session was started from. */
  fingerprint?: string
  source?: string
  extra?: Record<string, JsonValue>
}

export interface NewSession {
  /** Also the name of the session's folder. */
  id: string
  /** What the player calls the session; usually starts as the world's name. */
  name: string
  world: WorldReference
}

/** An adjudicated whole-item transfer that retained its item identity. */
export interface TransferEvidence {
  turn: number
  round: number
  ordinal: number
  giver: string
  recipient: string
  item: string
}

export interface SessionMetadata extends NewSession {
  createdAt: string
  /** When the last turn was played; absent for a session that has not been played yet. */
  lastPlayedAt?: string
  /**
   * How many turns have been played on this branch of the story. This is not DSH's chat turn number
   * (`TimelineNode.turn` in the core package): the chat log only ever grows and never reuses a number, so after a
   * rewind the next turn has a higher chat turn while this count continues from the restored state. See "Turn numbers"
   * in `docs/docs/specifications/turn-engine.md`.
   */
  turns: number
}

/** A character in a session: the definition without its start state, under a session-local id. */
export interface Character extends Omit<CharacterDefinition, 'id' | 'start'> {
  id: CharacterId
  /** The character's provisional id in the world it came from; absent when created during play. */
  sourceId?: string
  control: CharacterControl
  createdAt: string
}

export type NewCharacter = Omit<Character, 'id' | 'createdAt'>

/** What of a character can be edited: who it is, not who controls it. A field left out stays; `null` takes an optional one away. */
export interface CharacterPatch {
  name?: string
  aliases?: string[]
  age?: string | null
  gender?: string | null
  pronouns?: string | null
  kind?: Character['kind']
  tier?: Character['tier']
  role?: Character['role']
  summary?: string
  personality?: string
  background?: string
  appearance?: string
  speech?: Character['speech']
  voice?: string | null
}

export interface CharacterFilter {
  role?: Character['role']
  tier?: Character['tier']
  kind?: Character['kind']
  control?: CharacterControl
}

/** A character's current state; it starts as the world's `start` block and changes during play. */
export interface CharacterState extends Omit<CharacterStart, 'intents' | 'emotion'> {
  characterId: CharacterId
  /** Increases with every change, for detecting conflicting updates. */
  version: number
  updatedAt: string
}

export type NewCharacterState = Omit<CharacterStart, 'intents' | 'emotion'>

/** Fields left out stay as they are. */
export interface CharacterStatePatch {
  publicState?: string
  innerState?: string
  activity?: string
}

export interface CharacterIntent extends Intent {
  id: IntentId
  characterId: CharacterId
  createdAt: string
  updatedAt: string
}

/** Fields left out stay as they are; `null` removes the deadline. */
export type IntentPatch = Partial<Omit<Intent, 'deadline'>> & { deadline?: string | null }

export interface IntentFilter {
  status?: Intent['status']
}
