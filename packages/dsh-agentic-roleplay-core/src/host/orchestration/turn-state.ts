import type { Recalled } from '@dsh-agentic-roleplay/state'
import type { OocRuling } from '../../shared/ooc.ts'
import type { BackgroundCandidate, BackgroundVerdict, CastMember, Reaction, TurnHandoff } from './boundaries.ts'
import type { CharacterFailure, CharacterReport, Outcome, Utterance } from './protocol.ts'

/** One part of the output as the game master delivers it, before it is checked. */
export interface RawSegment {
  type: 'utterance' | 'narration'
  character?: string
  text: string
}

/** Between rounds the game master chooses: another round of characters, or the output. */
export type Phase = 'idle' | 'resolving' | 'retrying' | 'between' | 'done' | 'skipped'

export interface Attempt {
  reports: CharacterReport[]
  failures: CharacterFailure[]
  outcomes?: Outcome[]
}

export interface TurnState {
  /**
   * The turn this state is for. While a player's turn is played it is the chat turn (`TurnOwner.turn`); work done
   * between turns (away characters, reflection) passes the story's own count (`SessionMetadata.turns`). See "Turn
   * numbers" in `docs/docs/specifications/turn-engine.md`.
   */
  turn: number
  phase: Phase
  cast: CastMember[]
  /** The rounds recorded so far. */
  rounds: number
  /** Sleeping recipients already queued for this player input. */
  deferredRecipients?: Set<string>
  situations: string[]
  /** Who was asked about what in the rounds of the turn, as `keys|situation`, so that the same question is not asked twice. */
  asked: string[]
  /** What the current round is about. */
  situation: string
  first?: Attempt
  second?: Attempt
  /** What happened in the rounds recorded so far, for the characters of the next one. */
  history: Reaction[]
  handoffs?: TurnHandoff[]
  /** The final report and outcome of every character in every recorded round. */
  reports: CharacterReport[]
  outcomes: Outcome[]
  utterances: Utterance[]
  /** The dice rolls of this turn that an outcome has already taken its result from. */
  cited: Set<number>
  /** The dice rolls of this turn already told to the record keeper with a round. */
  reported: Set<number>
  /** How many times the game master delivered an output that was refused. */
  refused: number
  /** What the player wrote this turn, for the checks of the output. */
  input?: string
  /** The most rounds the chat's settings allowed when last asked. */
  limit?: number
  /** What the game master said is worth keeping, when it asked for the records to be written. */
  focus: string[]
  /** How long the round in progress took, in seconds, when the game master said. */
  elapsed?: number
  /** Whether the game master already showed the player a preview of the scene in this turn. */
  previewed: boolean
  /** Whether the chat asked for a preview when the turn began: the characters are not asked before it is shown. */
  previewWanted: boolean
  /** How often the game master was sent back for a preview it did not show. */
  previewRefusals: number
  /** Whether the game master asked for the records to be written in this turn. */
  requested: boolean
  /** How many rounds off stage were recorded in this turn. */
  offstage: number
  cancel: AbortController
  /** What each character was reminded of in the first attempt of the round, so a retry is reminded of the same. */
  recalled: Map<string, readonly Recalled[]>
  /** Background decisions for the first attempt, reused only for identical retry inputs. */
  backgroundVerdicts: Map<string, { moment: string; candidates: readonly BackgroundCandidate[]; verdict: BackgroundVerdict }>
  /** What the world made each character notice in the first attempt of the round, so a retry is told the same. */
  cues: Map<string, readonly string[]>
  /** The sleeping characters the game master said the player's action woke, in this turn. */
  woken?: Set<string>
  /** The key of the sleeping character whose dream the player is in, in a dream turn. */
  dreaming?: string
  /** What the sleeper was told, kept for the dream's one question. */
  dreamSituation?: string
  /** The harness asked the sleeper: the game master only narrates. */
  dreamed?: true
  /** The beats the game master said it wove into the output it is delivering. */
  addressed: number[]
  /** Set when the turn is an out-of-character command or question of the player: what it asks, and how the game master ruled on it or answered it. */
  ooc?: { request: string; question?: true; ruling?: OocRuling }
  /** The game master's judgment of the player's action, which it gives before anything else in an ordinary turn. */
  judgement?: { allowed: boolean; reason: string; goesTo?: string }
  /** The output was sent back once because the player's character was to go somewhere and was not moved. */
  arrivalChecked?: true
  /** Whether the game master has to judge the player's action before anything else: the loop asks for it at the start of an ordinary turn. */
  judgeWanted?: true
  /** The rules were checked for the action the game master judged allowed; it is put to it once. */
  rulesChecked?: true
  /** The output was sent back once for giving away hidden lore; the same revelation, delivered again, is the game master's choice. */
  secretsFound?: true
  /** How the round's moment reaches each character asked that is not where the player's character is. */
  reaches?: Map<string, string>
  /** How many times a situation was sent back for naming a person (the key after the recipient's) the recipient does not know. */
  unknownRefused?: Map<string, number>
  /** The situation was sent back once for telling what the characters could not have perceived; the repeat goes through. */
  situationRefused?: true
  /** The judgement found the attempt uncertain and the game master has dice: it has to roll before anyone is asked to act. */
  rollWanted?: true
}
