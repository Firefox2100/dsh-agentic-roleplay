import type { Character, CharacterState, CharacterStatePatch, Exit, Location, LocationFeature, Move, MovePlan } from 'dsh-roleplay-model'
import type { ItemChangeSpec, ItemEffect, MemoryPolicy, Recalled, Session, VariableChangeSpec, VariableEffect } from '@dsh-agentic-roleplay/state'
import type { ActivityEntry, RunDetail } from '../../shared/activity.ts'
import type { SceneSelection, TurnTrace } from '../../shared/trace.ts'
import type { TokenCount } from '../../shared/usage.ts'
import type { Note } from '../../shared/notes.ts'
import type { AutonomyMessage, AutonomyState, AutonomyWaiting } from '../sessions/autonomy.ts'
import type { ReflectionOutcome, ReflectionReason } from '../../shared/reflection.ts'
import type { ChatSettings } from '../../shared/settings.ts'
import type { DecisionSite, SiteReport } from '../../shared/decisions.ts'
import type { AgendaView, RoutineMove, SceneAgenda } from '../clock/agenda.ts'
import type { OffSceneItem } from '../clock/offscene.ts'
import type { StoryCommand } from '../../shared/commands.ts'
import type { SkipRequest, StoryTime } from '../clock/story-clock.ts'
import type { CharacterAction, CharacterReport, MoveRequest, NarrationSegment, Outcome, TurnOutput, Utterance } from './protocol.ts'

/** A character as the turn sees it. `key` is how the game master and the tools name it. */
export interface CastMember {
  key: string
  character: Character
  state?: CharacterState
  /** Where it stands; absent while it is nowhere (a world without places, or a character not placed yet). */
  place?: CastPlace
}

export interface CastPlace {
  location: Location
  /** Where in the place, in words. */
  position: string
  feature?: LocationFeature
}

/** A place as it is told to someone in it: what it is like, the ways out, and who is there. */
export interface PlaceView {
  /** The key the game master and the tools name it by. */
  key: string
  location: Location
  exits: { key: string; name: string; exit: Exit }[]
  here: CastMember[]
  /** What lies in the place, notable things first (hidden ones are not for the characters). */
  items?: ItemView[]
}

/** A thing as someone in a place or with a character is told of it. */
export interface ItemView {
  key: string
  name: string
  quantity: number
  quality: string
  notable: boolean
  hidden: boolean
  /** Of a container: how it is, and what is in it when it is open. */
  state?: string
  contents?: string[]
  /** Where in the place it is, or how it is carried. */
  where?: string
}

/** The durable entities a character can identify beyond what is visible in the present scene. */
export interface KnowledgeView {
  characters: string[]
  factions: string[]
  locations: string[]
  items: string[]
  routes: string[]
  /** Titles of the background the character knows: what is its own to know and what everyone knows. */
  lore: string[]
  /** The titles among `lore` that only a small circle knows (the entry's scope is not everyone): told as secrets, so that a character does not hand them to whoever asks. */
  secrets: string[]
}

export interface FactionAffiliationView {
  name: string
  role: string
  rank: string
  status: string
  commitment: number
  publicState: string
  goals: string[]
  relationship?: KnownRelationship
}

/** A short reference to a place in what is kept of a round. */
export interface PlaceRef {
  key: string
  name: string
}

/** Whether a character may go where the game master sent it, and what that comes to. */
export type MoveCheck = { ok: true; move: Move; plan: MovePlan; to: PlaceRef; position?: string } | { ok: false; problems: string[] }

/** What one earlier decision of the round means to a character that reacts to it. */
export interface Reaction {
  /** The round of the turn it happened in, when it is from an earlier one. */
  round?: number
  character: string
  name: string
  intent: string
  utterance?: string
  result: Outcome['result']
  summary: string
}

export interface CharacterRequest {
  member: CastMember
  cast: readonly CastMember[]
  /** The description of the moment the game master gave. */
  situation: string
  /** 1 for the first time the characters are asked in a round, 2 for the one retry. */
  attempt: 1 | 2
  /** The language of the chat's instructions, which says how long each part of the answer may run (English when left out). */
  language?: string
  /** The most estimated tokens one optional part of this character's brief may take; 0 or absent gives every part in full. */
  briefSectionTokens?: number
  /** What happened in the earlier rounds of this turn, in order. */
  earlier?: readonly Reaction[]
  /** On the retry: what everyone's intents became in the attempt before. */
  reaction?: readonly Reaction[]
  /** On the retry: what this character itself intended before. */
  previous?: CharacterAction
  /** The turn being played. */
  turn: number
  /** The character acts away from the player, and its answer also says in a line what came of it. */
  away?: true
  /** Set when the character is asleep and the player is in its dream: what it does and says is the dream's. */
  dreaming?: true
  /** What the moment reminds this character of, as it comes back to it. */
  memories?: readonly Recalled[]
  /** Whether the character can ask itself about more of what it remembers, while it decides. */
  lookup: boolean
  /** An instruction text in the language of the chat. */
  text: TurnStore['text']
  /** The place the character is in, when it is in one: the scene it is told is this place and who is here. */
  place?: PlaceView
  /** How the character stands towards people who bear on the moment, where there is a profile of them. */
  relationships?: readonly KnownRelationship[]
  /** Entities this character knows exist; absent entities are unknown. */
  knowledge?: KnowledgeView
  /** Background the moment names, already read for the character (its titles are in `knowledge.lore`). */
  background?: readonly { title: string; text: string; secret: boolean }[]
  /** What the background check made of the rest: `sure` (nothing else bears on the moment) or `unsure` (the character is left to look); absent when no check was made. */
  backgroundChecked?: 'sure' | 'unsure'
  /** Organisations this character belongs to, including memberships hidden from others. */
  affiliations?: readonly FactionAffiliationView[]
  /** What the character has on it or in its hands. */
  carrying?: readonly ItemView[]
  /** What time it is in the story. */
  time?: StoryTime
  /** What its day has it doing, what it committed to, and what it is after. */
  agenda?: AgendaView
  /** What the world made it notice just now. */
  cues?: readonly string[]
  /** How the moment reaches this character when it is not where the player's character is. */
  reach?: string
  /** What it knows is coming, soonest first. */
  upcoming?: readonly { text: string; when?: string }[]
  /** What is tracked of the character that it can tell (its feelings and whatever else is its own or public), and what it can tell of those here. */
  tracked?: { self: string; others: { name: string; text: string }[] }
  /** What it has heard said that the story has settled as worth weighing, and how each stands by the events it took in itself. */
  heard?: readonly { text: string; by?: string; standing: ClaimVerdict }[]
}

/** A character's profile of someone present, as it is told to it. */
export interface KnownRelationship {
  name: string
  label: string
  summary: string
  /** Whether the other character is physically present. */
  present: boolean
  familiarity: number
  trust: number
  affinity: number
  tension: number
}

/** What one character is told: who it is, and what it is asked. */
export interface CharacterBrief {
  persona: string
  prompt: string
}

export type Verdict = { ok: true } | { ok: false; reason: string }

/*
 * The extension points of a turn. Each one has a default in `defaults.ts`; a
 * plugin changes the behaviour of a boundary by replacing it on the
 * `roleplayOrchestration` service.
 */

/** Which characters are asked to act. */
export interface ActivationPlanner {
  /** @throws {Error} when a requested character cannot be activated. */
  plan(input: { cast: readonly CastMember[]; requested?: readonly string[] }): readonly string[]
}

/** What each character knows and is asked; the place to give characters context of their own. */
export interface CharacterContextProvider {
  brief(request: CharacterRequest): CharacterBrief
}

/** Checks a character's answer before the game master sees it. */
export interface CharacterOutputValidator {
  validate(action: CharacterAction, request: CharacterRequest): Verdict
}

/** Which characters get to act again after the first round. */
export interface RetryPolicy {
  select(round: { reports: readonly CharacterReport[]; outcomes: readonly Outcome[] }): readonly string[]
}

/** Checks what the player did before any character is asked to act. */
export interface InputValidator {
  validate(input: { text: string; turn: number; cast: readonly CastMember[] }): Verdict
}

export interface NarrationInput {
  /** What each round of the turn was about, in order. */
  situations: readonly string[]
  outcomes: readonly Outcome[]
  reports: readonly CharacterReport[]
  /** What the characters said, in order; the output must carry every one of these as it is. */
  utterances: readonly Utterance[]
}

/** What the player has just read, and who they are in it: all a suggestion may be based on. */
export interface SuggestionJob {
  chat: string
  turn: number
  store: TurnStore
  /** How many suggestions the chat asks for. */
  count: number
  /** The output of the turn as the player read it. */
  output: TurnOutput
}

/** Offers the player what their character could do next, after the output of a turn is delivered. */
export interface Suggester {
  /** @returns exactly `job.count` short first-person lines, or none when the chat has nobody to make them. */
  suggest(job: SuggestionJob, signal: AbortSignal): Promise<string[]>
}

/** Writes the output of a turn itself, or leaves it to the game master by returning nothing. */
export interface Narrator {
  narrate(input: NarrationInput): Promise<readonly NarrationSegment[] | undefined>
}

/**
 * Guards what the player is shown: every utterance a character gave must appear
 * in it unchanged, and nothing may be said that a character did not say.
 */
export interface NarrationChecker {
  /** @returns what is wrong, one problem per entry; empty when the output is acceptable. `required` is in the order spoken. */
  check(segments: readonly NarrationSegment[], required: readonly Utterance[]): string[]
  /** Corrects the output without asking anyone, when asking again did not help. */
  repair(segments: readonly NarrationSegment[], required: readonly Utterance[]): NarrationSegment[]
}

/** What one character did in a recorded round and how it turned out. */
export interface CommitEntry {
  character: string
  name: string
  intent: string
  utterance?: string
  commitment: CharacterReport['commitment']
  result: Outcome['result']
  summary: string
  publicState?: string
  /** Whether the character got to say its utterance. */
  spoken: boolean
  /** What the game master changed of what is tracked because of it, and what came of each. */
  variables?: { subject: string; name: string; from: string; to: string }[]
  /** What it did with things, and what came of each. */
  items?: ({ name: string; action: string; summary: string; gift?: { item: string; recipient: string } } & Pick<ItemEffect, 'handoff'>)[]
  /** The dice that decided it, in words: what was rolled and what it came to. */
  rolled?: string
  /** The player's character: it was not asked to act, so `intent` is what the game master decided it did. */
  player?: true
  /** Decreed by the player's out-of-character command: the character did not choose it, `intent` is what the game master decreed it did. */
  forced?: true
  /** Where the character was when it acted. */
  at?: PlaceRef
  /** Where the game master sent it as a result. */
  moved?: PlaceRef & { position?: string }
}

/** One recorded round, as it is kept until its records are written. */
export interface RoundRecord {
  /** The dice rolled since the last round was recorded that no outcome took its result from (the player's own attempt, a plain roll), in words. */
  rolls?: string[]
  turn: number
  round: number
  /** What the round was about, including what the player's character did. */
  situation: string
  /** Where the moment happened: the place of the player's character when the round began. */
  place?: PlaceRef
  /** Where everyone who had a place stood when the round began (keys): who could see what happened. */
  present?: { character: string; place: string }[]
  /** The characters asked from elsewhere and how the moment reached each (a call, a message, a shout): they perceived the player's words and each other's words over it, nothing else of what happened where the others were. */
  reaches?: { character: string; how: string }[]
  /** The key of the player's character. */
  player?: string
  /** A round of characters away from the player's character, asked after the turn what they do about something that fell due: only they perceive it. */
  offstage?: true
  /** When the round began and ended in the story (UTC milliseconds), and the zone they are read in. */
  time?: { from: number; to: number; zone: string }
  entries: CommitEntry[]
}

/** Every recorded round whose records are not written yet, oldest first: normally one, more when an earlier attempt failed. */
export interface CommitJob {
  chat: string
  rounds: readonly RoundRecord[]
  store: TurnStore
  /** What the game master said is worth keeping, when it asked for the records to be written. */
  focus?: readonly string[]
}

export interface CommitReport {
  /** How many records were written. */
  writes: number
  notes: string
  /** Publishes accepted edits inside the same transaction as the queue acknowledgement. */
  publish?: () => void
  timing?: { stageMs: number; claimsMs: number; keeperMs: number; tokenRetry?: boolean; verifiedFromReceipt?: boolean }
}

/**
 * Writes what a recorded round changed into the story's records, while the output of
 * the turn is being written. It may check its own work; it throws when it cannot
 * leave the records right, which holds the turn back.
 */
export interface Committer {
  commit(job: CommitJob, signal: AbortSignal): Promise<CommitReport>
}

/**
 * Chooses what a character is reminded of when it acts. The default asks the story's records
 * (cues, importance and fading memory, and the ranking by meaning when a plugin supplies one
 * through `roleplayState.rankMemories`); replace it to recall in another way altogether.
 */
export interface Recaller {
  recall(query: { member: CastMember; situation: string; turn: number; policy: MemoryPolicy; /** The vector of the situation, when stored vectors exist to compare it with. */ queryVector?: readonly number[]; /** Whether to say why each thing came back (`Recalled.why`). */ explain?: boolean; /** Look without counting what comes back as recalled. */ peek?: boolean }, story: TurnStore['story'], signal: AbortSignal): Promise<Recalled[]>
}

/** The state of the scene the game master is told at the start of a turn. */
export interface SceneContextProvider {
  scene(input: { /** What the story keeps track of, as lines. */ tracked?: readonly string[]; /** How many claims the record keeper proposed that nobody has settled, when the game master may settle them. */ unsettled?: number; /** What time it is, and how long the story went on without the player when time follows the wall clock; and what the days of the characters say. */ time?: { now: StoryTime; away?: number; agenda?: SceneAgenda }; /** What the world did since the last turn, and what the game master has still to weave in; and what is known beforehand of what is coming. */ world?: { happened: string[]; beats: { id: number; text: string }[]; upcoming?: { text: string; who: string; when?: string }[] }; cast: readonly CastMember[]; turn: number; /** What the player just did or said. */ input: string; /** Its vector, when stored vectors exist to compare with. */ queryVector?: readonly number[]; story: TurnStore['story']; /** What is where, for the scene. */ items?: SceneItems; /** The language of the chat's instructions (English when left out). */ language?: string; /** Told how the notice was made, for the turn's trace. */ report?: SceneReport }): string
}

/** What the scene provider says of how it made the notice: the sections it wrote and what it chose to remind the game master of. */
export interface SceneReport {
  section(id: string, text: string): void
  selected(selection: SceneSelection): void
}

export interface SceneItems {
  /** What lies in a place (hidden things too: the story knows them). */
  at: (locationId: Location['id']) => ItemView[]
  carried: (characterId: Character['id']) => ItemView[]
}

/** Why the game master may ask for something to be made up: the story genuinely needs it. */
import type { AuthoringNeed, Verdict as ClaimVerdict } from 'dsh-roleplay-model'
export { AUTHORING_NEEDS, type AuthoringNeed } from 'dsh-roleplay-model'

export interface CreateJob {
  chat: string
  turn: number
  need: AuthoringNeed
  /** What the game master says is needed, from what the story has established. */
  what: string
  /** The player asked for it in a legal out-of-character command: a decree, not a judgement of the story's need. */
  decreed?: boolean
  /** Whether the player is waiting for this creation. Triggered work after a delivered turn is background. */
  priority?: 'foreground' | 'background'
  store: TurnStore
}

export interface CreateReport {
  /** What was made, by key. */
  created: { kind: 'character' | 'place' | 'item' | 'variable' | 'trigger'; key: string; name: string }[]
  /** Why nothing was made, when nothing was: the request did not meet the bar, or something that exists can serve. */
  declined?: string
}

export interface ConsolidateJob {
  chat: string
  turn: number
  store: TurnStore
}

export interface ConsolidateReport {
  /** How many things were fitted in. */
  resolved: number
  notes: string
}

/**
 * Extends the world when the story genuinely needs it, and later fits what was made up into the rest of
 * it: places connected to their neighbours, characters given relationships. It throws when it cannot
 * leave the world consistent; what was made stays queued until it can be fitted in.
 */
export interface Author {
  create(job: CreateJob, signal: AbortSignal): Promise<CreateReport>
  consolidate(job: ConsolidateJob, signal: AbortSignal): Promise<ConsolidateReport>
}

export interface StrategyJob {
  chat: string
  turn: number
  store: TurnStore
}

export interface StrategyReport {
  /** What the organisations did, one sentence each, by name. */
  acted: { faction: string; summary: string }[]
}

/**
 * Lets organisations act on their own as story time passes: after a turn, a few whose time has come decide what they do, and their
 * state, goals and a record of it are written. Nothing a faction does decides what a character does.
 */
export interface Strategist {
  strategize(job: StrategyJob, signal: AbortSignal): Promise<StrategyReport>
}

export interface PlanJob {
  chat: string
  turn: number
  store: TurnStore
  /** Why the plan is looked at now, in words for the planner. */
  reason: string
}

export interface PlanReport {
  /** Whether the plan was rewritten; false when it stood as it was. */
  changed: boolean
  /** The keys of the triggers made, and why any that could not be made were refused. */
  made: string[]
  failed: string[]
  /** The keys of the triggers withdrawn because the story had overtaken them. */
  cancelled: string[]
}

/**
 * Keeps the story's plan, the private list of what it is heading toward, which only beats and cues carry out. It changes no record and no
 * character is told it; the game master sees a short direction in its scene.
 */
export interface PlanKeeper {
  keep(job: PlanJob, signal: AbortSignal): Promise<PlanReport>
}

export interface ReflectionJob {
  chat: string
  turn: number
  store: TurnStore
  reason: ReflectionReason
}

export interface ReflectionReport {
  /** What came of each character that was taken up, by name. */
  characters: ReflectionOutcome[]
}

/**
 * Has characters sort what they have taken in since the last time into what they believe: beliefs are made, firmed up, merged or let go,
 * each only from things the character itself took in. It writes beliefs and nothing else, and never an event.
 */
export interface Reflector {
  reflect(job: ReflectionJob, signal: AbortSignal): Promise<ReflectionReport>
}

export interface JudgeJob {
  chat: string
  turn: number
  store: TurnStore
}

/** Says, after a turn, whether the statements that triggers wait on hold in the story now; the verdicts are what such a trigger reads. */
export interface TriggerJudge {
  judge(job: JudgeJob, signal: AbortSignal): Promise<{ judged: number }>
}

/** What a check of the output needs to know about what the game master is about to deliver. */
export interface GateJob {
  chat: string
  turn: number
  store: TurnStore
  /** What the player wrote this turn. */
  input: string
  /** The name of the player's character. */
  player: string
  /** What the narration says, as one text. */
  narration: string
  /** All of the output as the player will read it: the narration and what the characters say. */
  passage: string
  /** What the turn's rounds recorded as having happened, one line each: the ledger the narration must not go beyond. */
  ledger: string
  /** The lore the player's character does not know, when the chat checks for giving it away; empty otherwise. */
  secrets: readonly Secret[]
}

/** A hidden fact of the world: lore listed for others only. */
export interface Secret {
  title: string
  text: string
}

/** A fault a check found, in words for the game master to correct it by. */
export interface GateFinding {
  gate: DecisionSite
  message: string
}

/** Checks the output of a turn for faults no rule of the format can see; what it finds is sent back to the game master, a limited number of times. */
export interface OutputGate {
  check(job: GateJob, signal: AbortSignal): Promise<GateFinding[]>
}

/** What a situation is checked for before the characters are told it. */
export interface SituationJob {
  chat: string
  turn: number
  store: TurnStore
  /** What the player wrote this turn. */
  input: string
  /** The name of the player's character. */
  player: string
  /** What the game master wrote to tell the characters. */
  situation: string
}

/** Finds what a situation tells the characters that they could not have perceived: the words to send the game master back with, none when it is fine. */
export interface SituationGate {
  check(job: SituationJob, signal: AbortSignal): Promise<string | undefined>
}

/** What the player's action is checked against the rules for. */
export interface RuleJob {
  chat: string
  turn: number
  store: TurnStore
  /** What the player wrote this turn. */
  input: string
  /** The name of the player's character. */
  player: string
}

/** Finds the rules of the world and of the player that an action the game master judged allowed is likely to break: the rules' own words, none when nothing is found. */
export interface RuleCheck {
  check(job: RuleJob, signal: AbortSignal): Promise<string[]>
}

/** A hook of a plot the plot author wrote, with the recorded events it must not contradict. */
export interface HookJob {
  chat: string
  turn: number
  store: TurnStore
  events: readonly string[]
  hook: string
}

/** One entry of the background a character may read, as the background check sees it. */
export interface BackgroundCandidate {
  title: string
  /** What the decision model is shown. */
  summary: string
  /** What the character reads when the entry is given. */
  text: string
  secret: boolean
}

/** A character about to answer, and the background it knows. */
export interface BackgroundJob {
  chat: string
  turn: number
  store: TurnStore
  character: string
  /** The situation the character answers. */
  moment: string
  candidates: readonly BackgroundCandidate[]
}

/** The background to put into the character's brief, and whether the check left some entries in doubt. */
export interface BackgroundVerdict {
  give: readonly BackgroundCandidate[]
  unsure: boolean
}

/** Says which of a character's background bears on the moment it answers; without a verdict the character is left to look for itself. */
export interface BackgroundCheck {
  check(job: BackgroundJob, signal: AbortSignal): Promise<BackgroundVerdict | undefined>
}

/** Whether a plot's hook contradicts the recorded events or states as past what they do not record. */
export interface HookCheck {
  faulty(job: HookJob, signal: AbortSignal): Promise<boolean>
}

/** What a turn came to, for looking at the values the story tracks once it is over. */
export type TurnHandoff = NonNullable<ItemEffect['handoff']> & { id: string; name: string }

export interface TrackJob {
  chat: string
  turn: number
  store: TurnStore
  /** What the player wrote. */
  input: string
  /** What each character did and said, in the order it happened. */
  deeds: string[]
  /** What the player read. */
  narration: string
  handoffs?: readonly TurnHandoff[]
}

/** Looks at the values the story tracks after a turn and sets those that what happened changed. @returns how many it set. */
export interface VariableTracker {
  track(job: TrackJob, signal: AbortSignal): Promise<number>
}

/** Says, after a turn, which characters the story told or left to wait for the player, and keeps them where they are until the player comes to them. @returns how many it kept. */
export interface ErrandKeeper {
  keep(job: TrackJob, signal: AbortSignal): Promise<number>
}

export interface Boundaries {
  planner: ActivationPlanner
  characterContext: CharacterContextProvider
  outputValidator: CharacterOutputValidator
  retryPolicy: RetryPolicy
  inputValidator: InputValidator
  narrator: Narrator
  narrationChecker: NarrationChecker
  committer: Committer
  author: Author
  strategist: Strategist
  planKeeper: PlanKeeper
  reflector: Reflector
  judge: TriggerJudge
  outputGate: OutputGate
  ruleCheck: RuleCheck
  hookCheck: HookCheck
  backgroundCheck: BackgroundCheck
  situationGate: SituationGate
  variableTracker: VariableTracker
  errandKeeper: ErrandKeeper
  suggester: Suggester
  recaller: Recaller
  sceneContext: SceneContextProvider
}

/** What triggers did the last time some fired, as the game master is told. */
export interface TriggerReport {
  fired: {
    name: string
    /** The events the world made happen, as text. */
    events: string[]
    /** What characters were made to notice, they will be told it the next time they act. */
    cues: { names: string[]; text: string }[]
    /** What the game master is to weave in; it says it did with the id in `narrate`. */
    beats: { id: number; text: string }[]
  }[]
}

/** Where a turn reads the cast and writes what it decided. */
export interface TurnStore {
  /** What the story has recorded: events, what characters know, threads and summaries. */
  readonly story: Pick<Session, 'metadata' | 'characters' | 'factions' | 'factionStates' | 'factionMemberships' | 'factionRelationships' | 'factionIntents' | 'lore' | 'events' | 'memories' | 'threads' | 'summaries' | 'recallRanked' | 'searchEvents' | 'edit' | 'records' | 'locations' | 'placements' | 'relationships' | 'knowledge' | 'consolidation' | 'planMove' | 'planKnownMove' | 'items' | 'slots' | 'triggers' | 'intents' | 'routines' | 'engagements' | 'clock' | 'variables' | 'triggers' | 'dice' | 'claims' | 'concealment' | 'groups' | 'transaction' | 'snapshotTo'>
  cast(): CastMember[]
  /** What the chat's settings say now; read at each round, so a change applies at once. */
  settings(): ChatSettings
  /** What one character has said in the turns delivered to the player on the way to where the story stands, oldest first: the words as the player read them, which the records may have reworded. */
  delivered?(characterKey: string): string[]
  /** An instruction text in the language of the chat. */
  text(id: string, variables?: Readonly<Record<string, string | number>>): string
  /** What is not allowed in the story: the world's rules and the player's own. */
  rules(): string[]
  /** What the player has pinned: facts nothing in the story may contradict, change or remove. */
  pins?(): string[]
  /** The pins held against the player's actions (the ones not marked soft). */
  ruledPins?(): string[]
  /** The pins marked soft. */
  softPins?(): string[]
  /** What time it is in the story. */
  time(turn: number): StoryTime
  /** The start of a turn: what time it is, and how long passed outside the story when time follows the wall clock. */
  beginTurn(turn: number): { time: StoryTime; away?: number; agenda: SceneAgenda }
  /** A round passes; the time it took is the game master's to say (`stated`, in seconds) or the default, and at least the `minimum` the player's journey took. */
  endRound(turn: number, round: number, stated?: number, minimum?: number): { from: number; to: number; zone: string; moved: RoutineMove[] }
  /** Skips ahead in the story's time. @throws {ClockError} */
  skipTime(turn: number, round: number, request: SkipRequest): { from: number; to: number; zone: string; reason: string; moved: RoutineMove[] }
  /** Settled claims the character heard that bear on the moment, with the standing its own events give them. */
  heardBy?(characterId: Character['id'], situation: string, presentIds: readonly number[]): { text: string; by?: string; standing: ClaimVerdict }[]
  /** What is tracked that a character can tell: of itself, and of those with it. */
  trackedFor(characterId: Character['id'], presentIds: readonly number[]): { self: string; others: { name: string; text: string }[] }
  /** What the story tracks, as the game master is told it: the scene first (who is with the player, the place, what lies there, the world), then the rest. */
  tracked(): string[]
  /** What has fallen due for characters who are away from the player's character and has not been dealt with. */
  dueOffScene(turn: number): OffSceneItem[]
  /** Remember these as dealt with. */
  markHandled(keys: readonly string[]): void
  /** Fire the triggers whose conditions just came true, at this round; each is applied together with its effects or not at all. */
  runTriggers(turn: number, round: number): TriggerReport
  /** What is known beforehand of what is coming (announced triggers), for the game master: who knows of each, and when it is to happen. */
  upcoming(turn: number): { text: string; who: string; when?: string }[]
  /** The same, for what one character knows of: it is among those who know. */
  upcomingFor(characterId: Character['id'], turn: number): { text: string; when?: string }[]
  /** What the game master was told to weave in and has not yet. */
  pendingBeats(): { id: number; text: string }[]
  /** Pending beats reserved for the world author. Acknowledge each with resolveBeats after the author finishes. */
  claimAuthorBeats?(): { id: number; need: string; text: string }[]
  /** The game master wove these in. @throws {Error} for an id that is not a pending beat. */
  resolveBeats(ids: readonly number[]): void
  /** What a character is to notice the next time it acts. */
  cuesFor(characterId: Character['id']): { id: number; text: string }[]
  doneCues(ids: readonly number[]): void
  /** Lets go of what nobody took up in the turns the settings allow. */
  lapseNotes(turn: number): void
  /** Shows the player a note beside the story until the next turn starts. */
  putNote(note: Note): void
  /** Adds lines to the turn's note of the kind. */
  addNote(kind: Note['kind'], turn: number, lines: readonly string[]): void
  /** Keeps how a helper's run went, for the settings tab. */
  recordActivity(entry: ActivityEntry, detail?: RunDetail): void
  /** Keeps how one run of a site that can be judged by a decision model went, for the settings tab. */
  recordDecisions?(site: DecisionSite, report: SiteReport): void
  /** A turn begins, the player having typed the command `word` (or none): lowers the flags of the world's commands and raises that command's, so that its triggers can act. Returns the command when the world defines it. */
  raiseCommand?(word: string | undefined, turn: number): StoryCommand | undefined
  /** The commands the story's world defines. */
  commands?(): StoryCommand[]
  /** Adds the tokens the game master's own requests used to a turn's record. */
  recordUsage?(turn: number, tokens: TokenCount, ms?: number): void
  /** Adds what one source knows of a turn to its trace; `merge` reads what is there to add to it. */
  recordTrace?(turn: number, patch: Partial<Omit<TurnTrace, 'turn'>>, merge?: (current: TurnTrace) => Partial<Omit<TurnTrace, 'turn'>>): void
  /** The folders the file tools of this story's agents reach, the shared workspace first. */
  folders?(): Promise<{ path: string; write: boolean }[]>
  /** What the story does while the player is away: the days of the characters at the real time, and the messages characters leave. */
  autonomy?: {
    /** Takes the characters' days up to the real time now, costing no model request. */
    catchUp(turn: number): RoutineMove[]
    state(): AutonomyState
    /** The characters whose day changed since this was last asked, by key. */
    shifts(): string[]
    /** When the player last played, in UTC milliseconds. */
    lastPlayerAt(): number | undefined
    /** A character wrote to the player: shown beside the story, counted, and kept to be told to the story at the player's next message. */
    said(turn: number, message: AutonomyMessage): void
    /** A character was asked and did not want to write. */
    asked(character: string, at: number): void
    /** Something was said to a sleeper: kept, to be answered when it wakes. */
    queueReply(waiting: AutonomyWaiting): void
    /** These replies are done with. */
    dropWaiting(characters: readonly string[]): void
    /** The player writes: what the story was not told of yet, and the count of things done without a reply starts again. */
    inbox(): AutonomyMessage[]
    /** How the last look ended, kept in the story so that a story that stays quiet can say why. */
    looked?(outcome: string, at: number): void
  }
  /** The notes of the session as they stand. */
  notes(): Note[]
  /** Removes the notes: they belong to the turn that made them. */
  clearNotes(): void
  /** A character's agenda now: its day, its commitments and its goals. */
  agenda(turn: number, characterId: Character['id']): AgendaView
  /** Writes the updates of one round, moves included, together or not at all. */
  commit(updates: readonly { character: Character['id']; patch: CharacterStatePatch; move?: Move; items?: readonly ItemChangeSpec[]; /** The story takes the character off its day: for this many minutes, or until its day next changes. */ hold?: { minutes?: number; untilPlayer?: true } }[]): ItemEffect[][]
  /** Keeps a character where the story has it until the player's character is with it again (for a day at most), whatever its routine says. Absent in a store that keeps no days. */
  holdForPlayer?(characterId: Character['id']): void
  /** Whether a character is asleep now, and until when; never the player's character, and nobody when the chat keeps no days. */
  asleep(turn: number, characterId: Character['id']): { until: number } | undefined
  /** Everyone asleep now. */
  sleepers(turn: number): { key: string; name: string; aliases?: readonly string[]; until: number }[]
  /** Why these changes to what is tracked cannot be made, if they cannot; nothing is changed. */
  checkVariableChanges(changes: readonly VariableChangeSpec[]): string[]
  /** Changes what is tracked, together or not at all, and says what each came to. */
  changeVariables(turn: number, changes: readonly VariableChangeSpec[]): VariableEffect[]
  /** Whether these item changes, done in order across the characters, can all be done; the reasons when not. Nothing is changed. */
  checkItemChanges(entries: readonly { character: string; changes: readonly ItemChangeSpec[] }[]): { ok: true; effects: ItemEffect[][] } | { ok: false; problems: string[] }
  /** What lies in a place, hidden things too when asked. */
  itemsAt(locationId: Location['id'], withHidden?: boolean): ItemView[]
  /** What a character has on it or in its hands. */
  carried(characterId: Character['id']): ItemView[]
  /** Observe the present scene and return the entities this character knows. */
  knowledge(characterId: Character['id'], turn: number, visibleCharacters?: readonly Character['id'][]): KnowledgeView
  affiliations(characterId: Character['id']): FactionAffiliationView[]
  /** Whether a character may go where a request says (places by key), resolved to what the move would be. */
  checkMove(character: string, request: MoveRequest): MoveCheck
  /** A place as it is told to someone in it, or nothing for an id that is not one. */
  place(locationId: Location['id']): PlaceView | undefined
  /** Counts the turn as played, once its output is delivered. */
  completeTurn(): void
  /** Keeps a recorded round until its records are written, so that a failure loses nothing. */
  queueCommit(record: RoundRecord): void
  /** The rounds waiting for their records to be written, oldest first. */
  pendingCommits(): RoundRecord[]
  /** Forgets rounds whose records are written, and makes the events written for them final. */
  completeCommits(rounds: readonly { turn: number; round: number }[]): void
  /**
   * The vector of a text of the moment, to search the story's stored vectors with; `undefined` when
   * there is nothing to compare with, and a search then goes by words alone.
   */
  queryVector(text: string, signal?: AbortSignal): Promise<readonly number[] | undefined>
}
