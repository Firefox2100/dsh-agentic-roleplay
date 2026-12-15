import { MUSIC_SECONDS, MUSIC_WHEN, type MusicWhen } from './music.ts'
import { CLOCK_MODES, type ClockMode } from 'dsh-roleplay-model'
import type { ActivityEntry } from './activity.ts'
import type { TurnUsage } from './usage.ts'
import type { TurnTrace } from './trace.ts'
import type { Intervention } from './interventions.ts'
import type { StoryProblem } from './problems.ts'
import type { ReflectionStatus } from './reflection.ts'
import { DECISION_MODES, EXTRA_MODES, GATE_MODES, LOOKUP_MODES, REPEAT_MODES, type DecisionMode, type ExtraMode, type GateMode, type LookupMode, type RepeatMode } from './decisions.ts'
import type { VectorStatus } from './vectors.ts'
import { MAX_OWN_PINS } from './pins.ts'
import { MAX_OWN_RULES } from './rules.ts'
import { MAX_DIRECTOR_NOTE } from './director.ts'
import { ART_DIRECTION_DEFAULTS, ART_TEXT_MAX, MAX_PROMPT_TOKENS, MAX_STEPS, PROMPT_STYLES, sizeProblem, type PromptStyle } from './art-direction.ts'
import { workflowNameProblem } from './image-workflows.ts'

/** What can be set for one chat. Stored as a file next to the chat's database: it is configuration, not story state. */
export interface ChatSettings {
  /** The most rounds of characters acting that the game master may run for one player message. */
  maxRounds: number
  /** The most characters asked to act in one round. */
  maxCharacters: number
  /** The most character model requests run at once. Their decisions still share the same pre-round state. */
  characterConcurrency: number
  memory: {
    /** Whether characters remember imperfectly: details fade with age and unimportance, and they may misperceive. Off for exact recall. */
    flaky: boolean
    /** Whether what the record keeper writes about the player's character is shown to the player as a card after the turn. Off keeps the memory silent, as before. */
    cards: boolean
    /** The most things one character is reminded of when it acts. */
    recall: number
    /** Whether a character can ask itself about more of what it remembers while it decides what to do. It makes a character's turn a little longer. */
    lookup: boolean
    /** The most times a character may look into its memory while it decides, when it can at all; it is then told to answer. A character that keeps looking costs minutes. */
    lookupCalls: number
    /** Whether the record keeper must read back what it wrote and compare it with the round before it finishes. It costs a couple more model calls in the background of the narration; turn it off where speed matters more. */
    verify: boolean
    /** How many recorded rounds may wait for the memory keeper before it is run regardless of the game master. The game master normally decides when what happened is worth recording. */
    backlogRounds: number
    /** Who maintains claims (theories, accusations, rumours): a separate step that also links later evidence (`pass`), the record keeper (`keeper`), or nobody (`off`). */
    claims: 'pass' | 'keeper' | 'off'
    /** How many times the number of memories a character is reminded of are retrieved before a reranker (when there is one) and the memory's own weight choose the best. */
    overRetrieve: number
    associate: number
    /** How much a memory that repeats one already chosen counts against it, from 0 (none) to 1: maximal marginal relevance over the pool. */
    diversity: number
    /** How long what a character took in lasts once a belief rests on it, as a share of how long it would: below 1 it fades sooner and is not told again together with that belief. 1 changes nothing. */
    foldedFade: number
  }
  context: {
    /** The size of the conversation, in tokens, at which the oldest part is folded into the summaries; 0 takes a share of the model's context window (`limitRatio`). */
    limitTokens: number
    /** With no limit given, the share of the selected model's context window at which the conversation is folded. */
    limitRatio: number
    /** With no limit given, the most the conversation may grow to however large the window is, so the prompt stays small and the server's cache is cheap to rebuild; 0 sets no cap. */
    workingTokens: number
    /** The share of the limit that stays verbatim when the conversation is folded. */
    retainRatio: number
    /** The size of the short-term summary, in tokens, before its oldest part moves into the long-term one. */
    shortTermTokens: number
    /** The size of the long-term summary, in tokens, before its oldest part is condensed further. */
    longTermTokens: number
    /** The most estimated tokens each optional part of a character's brief may take; 0 gives every part in full. */
    briefSectionTokens: number
    /** `written`: a helper writes the digests and chapters from the recorded events. `events`: they are the recorded events themselves, the least important dropped to fit, so nothing is added to what was recorded. */
    account: 'written' | 'events'
  }
  authoring: {
    /** Whether the game master may have new characters and places made up when the story genuinely needs them. Off for a closed world. */
    enabled: boolean
    /** The most new characters and places that may be made up in one turn. */
    perTurn: number
    /** The most things (a barricade, a found note, a tool) the game master may introduce itself in one turn, with no author asked. 0 turns it off. */
    thingsPerTurn: number
    /** How many made-up characters and places may wait to be fitted into the world (connected to the rest, given relationships) before that is done at the end of the turn. */
    consolidateAfter: number
  }
  clock: {
    /** `simulated`: the story's time moves only with the story, by as much as the game master says, and it can be skipped ahead. `real`: the story's time is the wall clock. */
    mode: ClockMode
    /** The time zone the story's time is read in (an IANA name such as `Europe/London`); empty is UTC. */
    timeZone: string
    /** In simulated time, how long a round takes when the game master does not say. */
    roundSeconds: number
    /** The longest the game master may skip ahead in one go. */
    maxSkipDays: number
  }
  diagnostics: {
    /** Whether each helper run keeps what the helper was told and did (its instructions, what it was asked, its tool calls and its result), so that the chat settings can show why it said or wrote what it did. The latest 60 runs are kept. */
    keepRuns: boolean
  }
  background: {
    /** Whether what runs after a turn (writing the memory, making things up, characters away, suggestions, reflection) may run while the next turn is being generated; off, the next turn waits for it, which keeps one local model's cache for the game master. */
    concurrent: boolean
  }
  offstage: {
    /** The most characters, away from the player's character, that may be asked what they do about something that fell due (a commitment whose time came, a deadline that passed) after a turn. 0 turns it off. */
    perTurn: number
    /** The most times one character is asked in that run: a character with several things due is asked about the first and the rest waits for the next turn. */
    perCharacter: number
    /** Whether the characters of one commitment decide one after another, each told who has already meant to come, so that they meet; off, each decides alone, all at once. */
    joint: boolean
    /** Whether those characters also say in a line what came of it, in the same request, for the note shown to the player (it costs no request of its own). */
    summary: boolean
  }
  schedule: {
    /** Whether the characters keep to their days (routines): where they are, when they sleep, and that the story takes a moment's departure from it into account. Off for a story whose characters have no days to keep. */
    enabled: boolean
  }
  autonomy: {
    /** Whether the story goes on while you are away from the chat: characters keep to their days at the real time and may write to you. It needs the real clock, and costs model requests while nobody is reading. */
    enabled: boolean
    /** Whether characters, while you are away, write to you now and then (a message shown beside the story, which the story knows of). */
    messages: boolean
    /** The most things the characters do on their own in a row with no message from you in between: after that nothing runs until you write. */
    maxUnanswered: number
    /** How long you must have been away before the characters act on their own, in minutes. */
    idleMinutes: number
    /** After you have been away this many hours nothing more happens until you write: a player who is gone for good is not written to. */
    awayHours: number
    /** The chance, at each look (every 30 seconds by default), that someone writes once the idle time has passed; each message already sent without a reply multiplies it by `decay`, so a story that was left alone has a couple of messages and then goes quiet. */
    chance: number
    /** What each unanswered message multiplies the chance by, from 0 (one message and then quiet) to 1 (no easing off). */
    decay: number
    /** The chance that a character whose day just changed (work is over, it woke up) writes at that look. */
    transitionChance: number
    /** The least time between two messages from the same character, in minutes. */
    messageGapMinutes: number
  }
  sampling: {
    /** The temperature of the game master's own requests: it decides what happens and writes the narration. */
    master: number
    /** The temperature of the characters' requests: they write prose, so it is the highest. */
    characters: number
    /** The controls beyond temperature, for the game master's and the characters' requests. The neutral value (1 for topP, 0 for topK, minP and the penalties but repetition, 1 for that) leaves the choice to the model's server. */
    topP: number
    topK: number
    minP: number
    frequencyPenalty: number
    presencePenalty: number
    repetitionPenalty: number
    /** The temperature of the helper that writes the suggested actions for the player. */
    suggestions: number
    /** The temperature of the helpers that make things up (the world author, the plot author). */
    authoring: number
    /** The temperature of the helpers that must be exact (the record keeper, the image author): lower is more faithful to the rounds. */
    records: number
    /** The most tokens one request of the game master may produce, its reasoning included: a model that loops in its reasoning is cut off, and the turn steered on, instead of waited for. */
    masterMaxTokens: number
    /** The most tokens one request of a helper may produce; a helper that rambles is cut off instead of waited for. */
    maxTokens: number
    /** The same for the helpers whose answer is short (the characters and the suggestion writer): a run that does not stop costs minutes, so it is cut off much sooner. */
    shortMaxTokens: number
    /** How many times the estimated size of an answer a helper may produce before it is cut off (the room for a model that says a little before it answers). */
    headroom: number
    /** Whether those helpers must answer with a tool call, which keeps them from writing prose instead of their result. */
    tools: 'auto' | 'required'
  }
  prompts: {
    /** The language of the instructions the models are given: a folder under `prompts`. Each missing prompt file falls back to its English counterpart. */
    language: string
  }
  reasoning: {
    /** How hard the child agents think, as a level the model offers (for example `off` or `low`); empty is the game master's own level. Thinking makes helpers (records, checks) slow, so a model that offers an off level should use it; a level the model does not offer stalls the helper. */
    children: string
  }
  factions: {
    /** The most organisations that decide what they do after one player message; 0 turns it off. Each is one request, and only when its own time has come. */
    perTurn: number
    /** How many days of story time pass between one organisation's decisions. */
    everyDays: number
  }
  plan: {
    /** Whether the plan is made and revised by itself, in the background, when the records say it needs a look; off by default, because each look is a request. A look can always be asked for by hand, and the game master reads whatever plan there is. */
    auto: boolean
    /** The turns of story before the first automatic plan is made. */
    minTurns: number
    /** The most turns that pass without a look at the plan, whatever the records say. */
    everyTurns: number
    /** The most triggers one look may make. */
    perPass: number
  }
  reflection: {
    /** Whether the story reflects on its own: characters sort what they have taken in into what they believe, now and then (see `everyTurns`, `onSceneChange`). A pass can always be started by hand. */
    auto: boolean
    /** Reflect after this many turns since the last reflection; 0 turns this trigger off. */
    everyTurns: number
    /** Also reflect when the scene changes: the player's character has gone somewhere else, or `sceneDays` of story time have passed. */
    onSceneChange: boolean
    /** The days of story time since the last reflection that count as a change of scene; 0 turns that off. */
    sceneDays: number
    /** The fewest turns between two automatic reflections, whatever the trigger. */
    minTurns: number
    /** The most characters one automatic reflection takes up; each is one request in the background. */
    perRun: number
    /** A character is taken up only when this many things it took in are waiting; a pass started by hand takes one. */
    minNew: number
  }
  models: {
    /** The model each kind of helper runs on, as `provider/model`; empty is the chat's own model. A smaller, faster model suits the helpers that do not write the story's prose. */
    characters: string
    /** The characters of the background tier, when they should run on a cheaper model than the others; empty is the same as `characters`. */
    background: string
    /** The record keeper. */
    records: string
    /** The writer of suggested actions. */
    suggestions: string
    /** The world author and the plot author. */
    authoring: string
  }
  triggers: {
    /** Whether the world acts by itself when what its triggers wait for comes true. */
    enabled: boolean
    /** The most triggers that fire in one look (after a round, or at the start of a turn); the rest wait for the next. */
    maxFires: number
    /** How many turns a beat the game master does not weave in stays pending. */
    beatTurns: number
    /** How many turns a cue a character did not get to act on stays pending. */
    cueTurns: number
    /** The most statements that triggers wait on ("the mayor has lost the town's trust") a model judges after one player message, in one request; 0 turns judging off, and such triggers never fire. */
    judgedPerTurn: number
  }
  decisions: {
    /** Who judges the statements that triggers wait on: the language model, the decision model, both with the decision model where it is confident, or both with only the language model's answer used (to see how often they agree). */
    triggers: DecisionMode
    /** Who checks a belief against what a character took in since. */
    reflection: DecisionMode
    /** Whether the narration is checked for speaking, acting or thinking for the player's character beyond what the player wrote, and by whom; `hybrid` by default, which asks only while a decision model is selected. A narration that fails is sent back to the game master (at most twice, then it is delivered as it is). */
    agency: GateMode
    /** Whether the narration states something that happened which the turn's rounds do not record. */
    ledger: GateMode
    /** Whether the output is checked for stepping out of the story (a refusal, a warning, a disclaimer, a remark to the player), and by whom; `hybrid` by default, which asks only while a decision model is selected. */
    refusal: GateMode
    /** Whether the situation the game master gives the characters is checked for the private thoughts of the player's character and for anything the characters have no way of knowing, and by whom; `hybrid` by default, which asks only while a decision model is selected. A situation that fails is sent back to the game master once. Names a character does not know are always checked, by code. */
    situation: GateMode
    /** Whether the narration is checked for a sentence it already used in one of the last turns, and by whom; `hybrid` by default, which asks only while a decision model is selected. Only a repeat found by code is asked about: the decision model or the language model says whether it is meant (a refrain, a catchphrase, a ritual) or stale filler, and filler is sent back to the game master (at most twice, then it is delivered as it is). `strict` sends back every repeat with no model at all, for a world that has nothing meant to repeat: it is the cheapest and may refuse a repeat that was meant. */
    repeats: RepeatMode
    /** How many of the turns before this one a sentence is compared against, from 1 to 30. */
    repeatTurns: number
    /** The shortest sentence, in characters, that counts as a repeat, from 6 to 60; shorter ones (a name, "Yes.") are allowed to come back. */
    repeatChars: number
    /** The probability from which the decision model's answer that a repeated sentence is stale filler counts as a yes, from 0.1 to 0.95. The repeat gate has its own cut: a meant repeat (a refrain, a formula) is rated well above the cut the other gates use. */
    repeatThreshold: number
    /** The probability from which the decision model's answer that the situation carries what only a thought holds counts as a yes, from 0.1 to 0.95. Its own cut: a decision model rates this fault low even when it sees it. */
    situationThreshold: number
    /** Whether the player's action is also checked against every rule of the world and of the player in one pass of the decision model, when the game master judges it allowed; off by default. A rule it finds likely broken is put to the game master once, to judge again. Needs a decision model: without one nothing is checked. */
    rules: ExtraMode
    /** Whether the output is also checked, by the decision model, for giving away hidden lore the player's character does not know (lore listed for others only); off by default. A passage that fails is sent back to the game master like the other gates' (at most twice). Needs a decision model: without one nothing is checked. */
    secrets: ExtraMode
    /** Whether the hook of a plot the plot author wrote is checked against the recorded events by the decision model, which sends the plot back once when it contradicts them. */
    hooks: ExtraMode
    /** Whether the decision model says which of the background a character knows bears on the moment it answers: the entries it is sure of are put into the character's brief, and only the ones it is unsure of are left to the character to look up. `shadow` asks and records without changing what the character is given. */
    lookups: LookupMode
    /** Whether a decision model also says whether a character has a reason to write to the player now, when chance has picked one (without one, chance alone decides). */
    messages: ExtraMode
    errands: ExtraMode
    /** Whether the values the story tracks (fatigue, unrest, an injury) are looked at after every turn, one question for each value and each person it applies to, by the language model, the decision model or both; the language model then gives the new value of those that changed. Off by default: without it the game master changes a value only when it thinks of it. */
    variables: GateMode
    /** Whether a scene picture that is made on its own after a turn first looks for a stored picture that shows the moment, by asking the decision model about each close candidate's description, and shows that one instead of making a new one; off by default. The language model alone found one in half the cases where one fitted, the decision model in all of them. */
    reuse: ExtraMode
    /** The probability from which the decision model's answer to a gate's question counts as a fault, from 0.1 to 0.95; a little below it (0.15) is not sure. Decision models give a rare fault a low probability even when they see it, so this is not the confidence of the other sites. */
    gateThreshold: number
    /** The probability from which the decision model's answer that a stored picture shows the moment counts as a yes, from 0.1 to 0.95. Higher than the gates' cut on purpose: a wrong picture shown again is worse than a new one, and the measured separation needs 0.8 to 0.9. */
    reuseThreshold: number
    /** How sure the decision model must be before its answer is used, from 0 (always) to 1 (only when certain). A yes needs at least this much; between the two, `hybrid` asks the language model and `decision` counts it as no. */
    confidence: number
  }
  interface: {
    /** The interface pack the story uses: empty is the first pack the story carries, `none` turns packs off, a name picks that pack of the story or of the roleplay root. */
    pack: string
  }
  rewind: {
    /** How many of the turns most recently played keep a snapshot of the story's state, so that the story can be taken back to them; 0 keeps none and turns rewinding off. */
    keepSnapshots: number
    /** What taking the story back does to the dice: `reroll` rolls them again when a turn is played again; `keep` lets a turn played again from the same place meet the same dice in the same order. */
    rolls: 'reroll' | 'keep'
  }
  rules: {
    /** What is not allowed in this story besides what the world itself rules out, in your own words, one rule per line ("No one can fly"). The game master holds the player's actions and out-of-character commands to the world's rules and these. */
    own: string
  }
  pins: {
    /** Facts you fix for this story, one per line ("The cellar door stays locked"). The game master and the record keeper hold to them and cannot change or remove them; only you can. A pin is also checked against your actions when a decision model is selected, unless its line starts with ~ (a soft pin). They may flag a pin the story is running into, or suggest one, in a note for you. */
    own: string
  }
  director: {
    /** A stage direction for how the coming turns are told ("Keep the tension high; the rain never lets up"). The game master follows it in style, focus and pacing. It is not a fact of the world: it cannot override the rules, pinned facts or what the characters know, and the characters are not told it. */
    note: string
  }
  preview: {
    /** Whether the game master first shows the player a short opening of the scene, before the characters are asked, so that something is on screen while the rest of the turn is worked out. */
    enabled: boolean
  }
  suggestions: {
    /** How many things the player could do next are offered after each turn, to pick from and fill the input; 0 offers none. */
    count: number
  }
  images: {
    /** Whether scene illustrations are disabled, requested by the player, generated after the turns a helper judges worth a picture, or generated after every delivered turn. */
    mode: 'off' | 'manual' | 'important' | 'every-turn'
    /** Whether transient generation ignores, uses when available, or requires canonical reference images. */
    references: 'text-only' | 'prefer-reference' | 'require-reference'
    /** Whether a picture the story needs on its own (every-turn mode) is first looked for among the images the session already has. */
    reuse: boolean
    /** Whether a picture is rendered again larger from its first result, when the image service can (the hires fix). */
    highRes: boolean
    /** At most this many pictures a day made without being asked (important and every-turn modes); 0 is no limit. Pictures asked for are never held back. */
    perDay: number
    /** Whether images the person brings are described by a model that can read images, so that they can be found. */
    interpret: boolean
    /** The model that describes them, as `provider/model`; empty is the chat's own model, which must be able to read images. */
    interpreterModel: string
    /** A model that only writes captions for pictures, as `provider/model` (a captioning model cannot call tools); the chat's model turns its caption into the description. Empty: the model above does both. */
    captioner: string
    /** The art style every picture of the story shares; a new story takes its world's. */
    style: string
    /** The period, place and culture every picture belongs to; a new story takes its world's, and the image agent sets it from the world when it is empty. */
    setting: string
    /** What no picture should show, sent as the negative prompt where the image service has one. */
    negative: string
    /** Words the image model wants first (quality or score tags); empty for one that reads plain sentences. */
    quality: string
    /** Sizes as WIDTHxHEIGHT: portrait for people, wide for places and scenes, square for things. Used where the image service takes a size. */
    portraitSize: string
    wideSize: string
    squareSize: string
    /** Sampling steps where the image service takes them; 0 leaves them to it. */
    steps: number
    /** How picture prompts are written: sentences, a tag list, or tags for the look and sentences for the moment. */
    promptStyle: PromptStyle
    /** Most tokens a tag list may hold, estimated; 0 = no limit. */
    promptTokens: number
    /** The workflow of the image library pictures are drawn with (the story's, its world's, the root's or a shipped one, by name); empty is the image service's own. */
    workflow: string
    /** Values the workflow lets a picture set, by the names it declares. */
    workflowParams: EmbeddingOptions
    /** At most this many pictures in the whole story made without being asked; 0 is no limit. */
    perStory: number
  }
  aside: {
    /** Whether the player may step out of the story and talk with a character about it; nothing said there enters the story or is kept. */
    enabled: boolean
    /** What the character may speak from: `story` is what the player's character could know, `full` is the character's own knowledge, secrets included. */
    awareness: 'story' | 'full'
  }
  music: {
    /** Whether the story has background music: none, played from the pieces the world and the story already have, or also made when the mood calls for one. */
    mode: 'off' | 'library' | 'generate'
    /** When a piece is made: `auto` is between turns for a music service on this machine and at any time for one that runs elsewhere. */
    when: MusicWhen
    /** At most this many pieces made for the story itself (a world's own do not count); 0 is no limit. */
    perStory: number
    /** How long each piece made is, in seconds. */
    seconds: number
    /** The fewest turns between one change of music and the next. */
    minTurns: number
    /** A piece that takes longer than this many seconds to make is given up on and the story goes on with what it has. */
    timeoutSeconds: number
    /** Whether pieces are made with words to sing; most background music has none. */
    lyrics: boolean
    /** Whether a made piece is brought to a steady loudness when the audio toolkit (ffmpeg) is installed. */
    normalize: boolean
  }
  dice: {
    /** Whether the player sees what was rolled: a collapsed card under the narration that can be opened, or nothing, to stay in the story. The dice are rolled either way. */
    visibility: 'hidden' | 'card'
  }
  /**
   * The optional tools each kind of agent may use, as switches by tool name: a tool named true is on, false is off, one not named is as it is by default.
   * Names this version does not know are kept and have no effect, so that settings carried from a version with other tools still load.
   */
  tools: Switchboard
  embedding: {
    /**
     * What is set per request to the embedding provider, by the name the provider gives each option
     * (for instance the number of dimensions of the vectors). Which options exist is the provider's to
     * say; they are passed on as the options of every embedding call this chat makes.
     */
    options: EmbeddingOptions
  }
}

/** Kinds of agent, each with a switch for each of its optional tools. */
export type Switchboard = Record<string, Record<string, boolean>>

/** At most this many kinds of agent and tools of one, so that a settings file cannot grow without bound. */
export const MAX_SWITCH_AGENTS = 20
export const MAX_SWITCHES = 300

export type EmbeddingValue = number | string | boolean
export type EmbeddingOptions = Record<string, EmbeddingValue>

/** At most this many options, so that a settings file cannot grow without bound. */
export const MAX_EMBEDDING_OPTIONS = 20

/** One of a fixed set of words. */
interface ChoiceSpec { kind: 'choice'; options: readonly string[]; fallback: string }
/** Free text of at most `max` characters. */
interface TextSpec { kind: 'text'; max: number; fallback: string }
/** A flat set of named values whose names are not known here. */
interface RecordSpec { kind: 'record'; fallback: EmbeddingOptions }
/** Switches by kind of agent and tool name, whose names are not known here. */
interface SwitchSpec { kind: 'switchboard' }
interface NumberSpec { kind: 'integer' | 'number'; min: number; max: number; fallback: number }
interface FlagSpec { kind: 'flag'; fallback: boolean }
type FieldSpec = NumberSpec | FlagSpec | RecordSpec | ChoiceSpec | TextSpec | SwitchSpec
type Spec = { [key: string]: FieldSpec | Spec }

const integer = (min: number, max: number, fallback: number): NumberSpec => ({ kind: 'integer', min, max, fallback })
const ratio = (min: number, max: number, fallback: number): NumberSpec => ({ kind: 'number', min, max, fallback })
const flag = (fallback: boolean): FlagSpec => ({ kind: 'flag', fallback })
const record = (): RecordSpec => ({ kind: 'record', fallback: {} })
const switchboard = (): SwitchSpec => ({ kind: 'switchboard' })
const choice = (options: readonly string[], fallback: string): ChoiceSpec => ({ kind: 'choice', options, fallback })
const text = (max: number, fallback: string): TextSpec => ({ kind: 'text', max, fallback })

export const SETTINGS_SPEC = {
  maxRounds: integer(1, 10, 3),
  maxCharacters: integer(1, 30, 4),
  characterConcurrency: integer(1, 30, 4),
  memory: { flaky: flag(true), cards: flag(true), recall: integer(1, 30, 12), lookup: flag(true), lookupCalls: integer(1, 20, 5), verify: flag(true), backlogRounds: integer(1, 100, 6), claims: choice(['pass', 'keeper', 'off'], 'pass'), overRetrieve: integer(1, 10, 4), associate: integer(0, 10, 2), diversity: ratio(0, 1, 0.3), foldedFade: ratio(0.05, 1, 0.5) },
  context: {
    limitTokens: integer(0, 1_000_000, 0),
    limitRatio: ratio(0.1, 0.9, 0.6),
    workingTokens: integer(0, 1_000_000, 0),
    retainRatio: ratio(0.1, 0.9, 0.5),
    shortTermTokens: integer(200, 20_000, 1500),
    longTermTokens: integer(200, 40_000, 2500),
    briefSectionTokens: integer(0, 20_000, 0),
    account: choice(['written', 'events'], 'events'),
  },
  authoring: { enabled: flag(true), perTurn: integer(1, 5, 2), thingsPerTurn: integer(0, 20, 4), consolidateAfter: integer(1, 20, 3) },
  clock: { mode: choice(CLOCK_MODES, 'simulated'), timeZone: text(64, ''), roundSeconds: integer(0, 3600, 30), maxSkipDays: integer(1, 3650, 30) },
  diagnostics: { keepRuns: flag(false) },
  background: { concurrent: flag(false) },
  offstage: { perTurn: integer(0, 5, 2), perCharacter: integer(1, 3, 1), joint: flag(true), summary: flag(true) },
  schedule: { enabled: flag(true) },
  autonomy: { enabled: flag(false), messages: flag(true), maxUnanswered: integer(1, 20, 3), idleMinutes: integer(1, 10_080, 15), awayHours: integer(1, 720, 12), chance: ratio(0, 1, 0.05), decay: ratio(0, 1, 0.5), transitionChance: ratio(0, 1, 0.4), messageGapMinutes: integer(5, 10_080, 180) },
  sampling: { master: ratio(0, 2, 0.7), characters: ratio(0, 2, 0.8), topP: ratio(0, 1, 1), topK: integer(0, 1000, 0), minP: ratio(0, 1, 0), frequencyPenalty: ratio(-2, 2, 0), presencePenalty: ratio(-2, 2, 0), repetitionPenalty: ratio(0, 2, 1), suggestions: ratio(0, 2, 0.2), authoring: ratio(0, 2, 0.4), records: ratio(0, 2, 0.1), tools: choice(['auto', 'required'], 'required'), masterMaxTokens: integer(1024, 64000, 12000), maxTokens: integer(256, 64000, 8000), shortMaxTokens: integer(256, 64000, 2000), headroom: ratio(1, 10, 2) },
  prompts: { language: text(8, 'en') },
  reasoning: { children: text(40, '') },
  factions: { perTurn: integer(0, 3, 1), everyDays: integer(1, 365, 3) },
  plan: { auto: flag(false), minTurns: integer(1, 50, 1), everyTurns: integer(2, 100, 8), perPass: integer(0, 4, 2) },
  reflection: { auto: flag(true), everyTurns: integer(0, 500, 20), onSceneChange: flag(true), sceneDays: integer(0, 365, 1), minTurns: integer(1, 100, 5), perRun: integer(1, 6, 3), minNew: integer(1, 50, 4) },
  models: { characters: text(200, ''), background: text(200, ''), records: text(200, ''), suggestions: text(200, ''), authoring: text(200, '') },
  triggers: { enabled: flag(true), maxFires: integer(1, 10, 3), beatTurns: integer(1, 20, 3), cueTurns: integer(1, 20, 2), judgedPerTurn: integer(0, 5, 2) },
  decisions: { triggers: choice(DECISION_MODES, 'hybrid'), reflection: choice(DECISION_MODES, 'llm'), agency: choice(GATE_MODES, 'off'), refusal: choice(GATE_MODES, 'off'), ledger: choice(GATE_MODES, 'off'), situation: choice(GATE_MODES, 'hybrid'), repeats: choice(REPEAT_MODES, 'off'), repeatTurns: integer(1, 30, 6), repeatChars: integer(6, 60, 12), repeatThreshold: ratio(0.1, 0.95, 0.7), situationThreshold: ratio(0.1, 0.95, 0.3), rules: choice(EXTRA_MODES, 'off'), secrets: choice(EXTRA_MODES, 'off'), hooks: choice(EXTRA_MODES, 'off'), lookups: choice(LOOKUP_MODES, 'shadow'), messages: choice(EXTRA_MODES, 'off'), errands: choice(EXTRA_MODES, 'on'), variables: choice(GATE_MODES, 'llm'), reuse: choice(EXTRA_MODES, 'off'), gateThreshold: ratio(0.1, 0.95, 0.5), reuseThreshold: ratio(0.1, 0.95, 0.85), confidence: ratio(0, 1, 0.7) },
  interface: { pack: text(60, '') },
  rewind: { keepSnapshots: integer(0, 500, 30), rolls: choice(['reroll', 'keep'], 'reroll') },
  rules: { own: text(MAX_OWN_RULES, '') },
  pins: { own: text(MAX_OWN_PINS, '') },
  director: { note: text(MAX_DIRECTOR_NOTE, '') },
  preview: { enabled: flag(true) },
  suggestions: { count: integer(0, 5, 3) },
  aside: { enabled: flag(false), awareness: choice(['story', 'full'], 'story') },
  music: { mode: choice(['off', 'library', 'generate'], 'off'), when: choice(MUSIC_WHEN, 'auto'), perStory: integer(0, 200, 12), seconds: integer(MUSIC_SECONDS.min, MUSIC_SECONDS.max, 60), minTurns: integer(1, 50, 3), timeoutSeconds: integer(30, 1800, 150), lyrics: flag(false), normalize: flag(true) },
  images: { mode: choice(['off', 'manual', 'important', 'every-turn'], 'manual'), references: choice(['text-only', 'prefer-reference', 'require-reference'], 'prefer-reference'), reuse: flag(true), highRes: flag(false), perDay: integer(0, 1000, 0), interpret: flag(true), interpreterModel: text(200, ''), captioner: text(200, ''), style: text(ART_TEXT_MAX.style, ''), setting: text(ART_TEXT_MAX.setting, ''), negative: text(ART_TEXT_MAX.negative, ''), quality: text(ART_TEXT_MAX.quality, ''), portraitSize: text(9, ART_DIRECTION_DEFAULTS.portraitSize), wideSize: text(9, ART_DIRECTION_DEFAULTS.wideSize), squareSize: text(9, ART_DIRECTION_DEFAULTS.squareSize), steps: integer(0, MAX_STEPS, 0), promptStyle: choice(PROMPT_STYLES, 'natural'), promptTokens: integer(0, MAX_PROMPT_TOKENS, 0), workflow: text(64, ''), workflowParams: record(), perStory: integer(0, 100000, 0) },
  dice: { visibility: choice(['hidden', 'card'], 'card') },
  tools: switchboard(),
  embedding: { options: record() },
} as const satisfies Spec

const isField = (spec: FieldSpec | Spec): spec is FieldSpec => 'kind' in spec && typeof spec['kind'] === 'string'

function defaultsOf(spec: Spec): Record<string, unknown> {
  return Object.fromEntries(Object.entries(spec).map(([key, entry]) => [key, isField(entry) ? (entry.kind === 'record' ? { ...entry.fallback } : entry.kind === 'switchboard' ? {} : entry.fallback) : defaultsOf(entry)]))
}

export const DEFAULT_SETTINGS = defaultsOf(SETTINGS_SPEC) as unknown as ChatSettings

export type SettingsParse = { ok: true; value: ChatSettings } | { ok: false; problems: string[] }

/** Whether a name is a time zone the runtime knows. */
export function isTimeZone(zone: string): boolean {
  if (zone.trim() === '' || zone !== zone.trim()) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** A model as `provider/model`: both parts present, no spaces. */
export const MODEL_NAME = /^[^\s/]+\/\S+$/

const OPTION_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/

/** What tools registered by other plugins are named: letters, digits and `_ . : -`, as MCP servers and others name theirs. */
export const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/

/** The options, or what is wrong with them. */
function parseOptions(value: unknown, name: string): EmbeddingOptions | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `"${name}" must be an object`
  const entries = Object.entries(value)
  if (entries.length > MAX_EMBEDDING_OPTIONS) return `"${name}" may have at most ${MAX_EMBEDDING_OPTIONS} options`
  const bad = entries.find(([key, entry]) => !OPTION_NAME.test(key) || !(typeof entry === 'boolean' || typeof entry === 'string' || (typeof entry === 'number' && Number.isFinite(entry))))
  if (bad !== undefined) return `"${name}.${bad[0]}" must be a number, text or true/false, under a name of letters, digits and underscores`
  return Object.fromEntries(entries) as EmbeddingOptions
}

/** The switches, or what is wrong with them. Names are not checked against any list: what this version does not know is kept for the version that does. */
export function parseSwitchboard(value: unknown, name: string): Switchboard | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `"${name}" must be an object`
  const agents = Object.entries(value)
  if (agents.length > MAX_SWITCH_AGENTS) return `"${name}" may name at most ${MAX_SWITCH_AGENTS} kinds of agent`
  const result: Switchboard = {}
  for (const [agent, switches] of agents) {
    if (!OPTION_NAME.test(agent)) return `"${name}.${agent}" is not a name of letters, digits and underscores`
    if (typeof switches !== 'object' || switches === null || Array.isArray(switches)) return `"${name}.${agent}" must be an object`
    const entries = Object.entries(switches)
    if (entries.length > MAX_SWITCHES) return `"${name}.${agent}" may name at most ${MAX_SWITCHES} tools`
    const bad = entries.find(([tool, on]) => !TOOL_NAME.test(tool) || typeof on !== 'boolean')
    if (bad !== undefined) return `"${name}.${agent}.${bad[0]}" must be true or false, under a tool's name (letters, digits and _ . : -)`
    result[agent] = Object.fromEntries(entries) as Record<string, boolean>
  }
  return result
}

function describe(spec: NumberSpec): string {
  return spec.kind === 'integer' ? `a whole number from ${spec.min} to ${spec.max}` : `a number from ${spec.min} to ${spec.max}`
}

function parseLevel(spec: Spec, input: unknown, path: string, problems: string[]): Record<string, unknown> {
  const label = path === '' ? 'the settings' : `"${path}"`
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    problems.push(`${label} must be an object`)
    return {}
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) if (!(key in spec)) problems.push(`"${path === '' ? key : `${path}.${key}`}" is not a setting`)
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(spec)) {
    const name = path === '' ? key : `${path}.${key}`
    const given = key in record ? record[key] : undefined
    if (!isField(entry)) {
      result[key] = parseLevel(entry, given === undefined ? {} : given, name, problems)
    } else if (given === undefined) {
      result[key] = entry.kind === 'record' ? { ...entry.fallback } : entry.kind === 'switchboard' ? {} : entry.fallback
    } else if (entry.kind === 'switchboard') {
      const board = parseSwitchboard(given, name)
      if (typeof board === 'string') problems.push(board)
      else result[key] = board
    } else if (entry.kind === 'record') {
      const options = parseOptions(given, name)
      if (typeof options === 'string') problems.push(options)
      else result[key] = options
    } else if (entry.kind === 'flag') {
      if (typeof given === 'boolean') result[key] = given
      else problems.push(`"${name}" must be true or false`)
    } else if (entry.kind === 'choice') {
      if (typeof given === 'string' && entry.options.includes(given)) result[key] = given
      else problems.push(`"${name}" must be one of: ${entry.options.join(', ')}`)
    } else if (entry.kind === 'text') {
      if (typeof given === 'string' && given.length <= entry.max) result[key] = given
      else problems.push(`"${name}" must be text of at most ${entry.max} characters`)
    } else if (typeof given === 'number' && Number.isFinite(given) && (entry.kind === 'number' || Number.isInteger(given)) && given >= entry.min && given <= entry.max) {
      result[key] = given
    } else {
      problems.push(`"${name}" must be ${describe(entry)}`)
    }
  }
  return result
}

/** Checks a settings value; fields left out take their default, anything unknown is refused. */
export function parseSettings(value: unknown): SettingsParse {
  const problems: string[] = []
  const parsed = parseLevel(SETTINGS_SPEC, value, '', problems)
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && !Object.hasOwn(value, 'characterConcurrency')) parsed['characterConcurrency'] = parsed['maxCharacters']
  const zone = (parsed['clock'] as { timeZone?: unknown } | undefined)?.timeZone
  if (typeof zone === 'string' && zone !== '' && !isTimeZone(zone)) problems.push(`"clock.timeZone" is not a time zone this system knows: write it like Europe/London or UTC`)
  for (const [kind, name] of Object.entries((parsed['models'] ?? {}) as Record<string, unknown>)) {
    if (typeof name === 'string' && name !== '' && !MODEL_NAME.test(name)) problems.push(`"models.${kind}" must be written provider/model, for example localai/qwen`)
  }
  const images = (parsed['images'] ?? {}) as Record<string, unknown>
  for (const field of ['portraitSize', 'wideSize', 'squareSize']) {
    const size = images[field]
    const problem = typeof size === 'string' ? sizeProblem(size) : undefined
    if (problem !== undefined) problems.push(`"images.${field}" ${problem}`)
  }
  if (typeof images['workflow'] === 'string' && images['workflow'] !== '') {
    const problem = workflowNameProblem(images['workflow'])
    if (problem !== undefined) problems.push(`"images.workflow": ${problem}`)
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: parsed as unknown as ChatSettings }
}

/** The settings of a chat as the API gives them, with the bounds the form needs. */
export interface SettingsPayload {
  settings: ChatSettings
  bounds: typeof SETTINGS_SPEC
  /** How many recorded rounds are not yet written into the story's records; they are caught up with the next turn. */
  pendingRecords: number
  /** How many made-up characters, places and things are waiting to be fitted into the world. */
  pendingConsolidation: number
  /** How the latest runs of the story's helper agents went, oldest first. */
  activity: ActivityEntry[]
  /** What each turn of the story used, in tokens, oldest first. */
  usage: TurnUsage[]
  /** Where each turn's time went and what its agents were given, oldest first. */
  trace: TurnTrace[]
  /** What the story's triggers delivered lately (beats for the game master, cues for characters) and what became of each. */
  interventions: Intervention[]
  /** What the story's turns and background work could not do lately, oldest first: logged failures the player can see. */
  problems: StoryProblem[]
  /** The state of the session's search by meaning. */
  vectors: VectorStatus
  /** Whether the characters are sorting what they took in into what they believe, and the latest time they did. */
  reflection: ReflectionStatus
  /** The mode the story's clock is in now; time that is simulated cannot be made to follow the real clock again. */
  clockMode?: ClockMode
}
