import { languageOf, translator, type Verdict as ClaimVerdict, type Character, type Language, type Translate } from 'dsh-roleplay-model'
import type {
  ItemView, KnownRelationship, SceneItems,
  ActivationPlanner, Author, Boundaries, OutputGate, VariableTracker, ErrandKeeper, RuleCheck, HookCheck, BackgroundCheck, SituationGate, PlanKeeper, Reflector, Strategist, Suggester, TriggerJudge, TurnStore, CastMember, CharacterContextProvider, Committer, CharacterOutputValidator, CharacterRequest,
  InputValidator, PlaceView, NarrationChecker, Narrator, Recaller, RetryPolicy, SceneContextProvider,
} from './boundaries.ts'
import { describeDuration, locationKey, mentioned, overlap, tokens, MINUTE, type Recalled } from '@dsh-agentic-roleplay/state'
import { answerLimits, type NarrationSegment, type Utterance } from './protocol.ts'
import { trimCharacters } from '../../shared/text.ts'
import { referent } from './referent.ts'
import type { AgendaView, SceneAgenda } from '../clock/agenda.ts'
import { describeTime, describeWhen, type StoryTime } from '../clock/story-clock.ts'
import { estimateTokens } from '../diagnostics/estimate.ts'

const ENGLISH = translator('en')

/** Cut a character's optional section from the end until it fits the budget; its heading and an ellipsis stay. */
function fitSection(text: string, budget: number): string {
  if (budget <= 0 || estimateTokens(text) <= budget) return text
  const lines = text.split('\n')
  const kept: string[] = []
  const ellipsis = '…'
  for (const line of lines) {
    const next = kept.length === 0 ? line : `${kept.join('\n')}\n${line}`
    if (estimateTokens(`${next}\n${ellipsis}`) > budget) break
    kept.push(line)
  }
  if (kept.length > 0) return `${kept.join('\n')}\n${ellipsis}`
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (estimateTokens(`${text.slice(0, middle).trimEnd()}${ellipsis}`) <= budget) low = middle
    else high = middle - 1
  }
  return `${text.slice(0, low).trimEnd()}${ellipsis}`
}

/** What the instructions say about how long each part of a character's answer may run. */
const limitVariables = (language: string): { thoughtLimit: number; intentLimit: number; utteranceLimit: number } => {
  const limits = answerLimits(language)
  return { thoughtLimit: limits.thought, intentLimit: limits.intent, utteranceLimit: limits.utterance }
}

export function describe(character: Character, tr: Translate): string {
  const lines = [tr('You are {name}.', { name: character.name })]
  if (character.aliases.length > 0) lines.push(tr('You are also called {names}.', { names: character.aliases.join(tr(', ')) }))
  const facts = [
    character.age === undefined ? undefined : tr('age: {value}', { value: character.age }),
    character.gender === undefined ? undefined : tr('gender: {value}', { value: character.gender }),
    character.pronouns === undefined ? undefined : tr('pronouns: {value}', { value: character.pronouns }),
  ].filter(fact => fact !== undefined)
  if (facts.length > 0) lines.push(facts.join(tr('; ')) + tr('.'))
  const examples = (character.speech.examples ?? []).map(example => example.trim()).filter(example => example !== '')
  const voice = [character.speech.style.trim(), ...examples.map(example => `- ${example}`)].filter(text => text !== '').join('\n')
  for (const [label, text] of [
    ['Summary', character.summary], ['Personality', character.personality],
    ['Background', character.background], ['Appearance', character.appearance],
    ['How you speak', voice],
  ] as const) {
    if (text.trim() !== '') lines.push(`${tr(label)}${tr(': ')}${text.trim()}`)
  }
  return lines.join('\n')
}

/** At most this many features and ways out of a place are told at once. */
const SHOWN_FEATURES = 12
const SHOWN_EXITS = 12

const sentence = (text: string): string => {
  const match = /^[^.!?。！？]*[.!?。！？]?/u.exec(text.trim())
  return (match?.[0] ?? text).trim()
}

/** At most this many things are listed at once: the rest are said to be there and left for a closer look. */
const SHOWN_ITEMS = 12

/** One thing in a sentence: how many, what state it is in, where it is. */
export function describeItem(item: ItemView, { withKeys }: { withKeys: boolean }, tr: Translate = ENGLISH): string {
  const name = `${item.quantity > 1 ? `${item.quantity} ` : ''}${item.name}${item.quality === '' ? '' : ` (${item.quality})`}`
  const extra = [item.hidden ? tr('hidden') : '', item.state === undefined ? '' : item.state, item.where ?? ''].filter(part => part !== '').join(tr(', '))
  const inside = item.contents === undefined ? '' : tr(' holding {things}', { things: item.contents.join(tr(', ')) })
  return `${withKeys ? `${item.key}: ` : ''}${name}${extra === '' ? '' : ` [${extra}]`}${inside}`
}

/** A list of things, capped. */
export function describeItems(items: readonly ItemView[], options: { withKeys: boolean }, tr: Translate = ENGLISH): string {
  return `${items.slice(0, SHOWN_ITEMS).map(item => describeItem(item, options, tr)).join(tr('; '))}${items.length > SHOWN_ITEMS ? tr('; and {count} more', { count: items.length - SHOWN_ITEMS }) : ''}`
}

/** What someone in a place is told about it: what it is like, what can be pointed at, and the ways out. */
export function describePlace(view: PlaceView, { withKeys }: { withKeys: boolean }, tr: Translate = ENGLISH): string[] {
  const { location, exits } = view
  const lines = [`${location.name}${withKeys ? ` (${view.key})` : ''}${location.description === '' ? '' : `: ${location.description}`}`]
  if (location.features.length > 0) {
    const shown = location.features.slice(0, SHOWN_FEATURES).map(feature => `${withKeys ? `${feature.key}: ` : ''}${feature.name}${feature.description === '' ? '' : ` - ${sentence(feature.description)}`}`)
    lines.push(`${tr('Things here: ')}${shown.join(tr('; '))}${location.features.length > SHOWN_FEATURES ? tr('; and {count} more', { count: location.features.length - SHOWN_FEATURES }) : ''}`)
  }
  if (exits.length > 0) {
    const shown = exits.slice(0, SHOWN_EXITS).map(({ key, name, exit }) => `${withKeys ? `${key}: ` : ''}${name}${exit.description === '' ? '' : ` (${sentence(exit.description)})`}${exit.state === 'open' ? '' : ` [${tr(exit.state)}${exit.note === '' ? '' : `: ${exit.note}`}]`}`)
    lines.push(`${tr('Ways out: ')}${shown.join(tr('; '))}${exits.length > SHOWN_EXITS ? tr('; and {count} more', { count: exits.length - SHOWN_EXITS }) : ''}`)
  }
  if (view.items !== undefined && view.items.length > 0) lines.push(`${tr('Lying about: ')}${describeItems(view.items, { withKeys }, tr)}`)
  return lines
}

/** How long the player has to have been away for it to be worth telling the game master. */
const NOTICEABLE_ABSENCE = 5 * MINUTE

/** What the game master is told about time at the start of a turn, and how it passes. */
function timeNotice(time: { now: StoryTime; away?: number }, language: Language, tr: Translate): string {
  const now = tr('Time: {time}.', { time: describeTime(time.now, language) })
  if (time.now.mode === 'simulated') return `${now} ${tr('The story\'s time moves only as you say: each round takes what you give it (elapsed_seconds in resolve_round, or the default), and advance_time skips ahead.')}`
  const away = time.away !== undefined && time.away >= NOTICEABLE_ABSENCE
    ? ` ${tr('The player was away for {duration} of real time and the story went on meanwhile: characters have been about their own business, so do not assume anyone is where or as the player left them unless the records say so.', { duration: describeDuration(time.away, language) })}`
    : ''
  return `${now} ${tr('The story\'s time follows the real clock: it cannot be skipped, and each round takes as long as it really took.')}${away}`
}

/** What a character is told of its day, its commitments and what it is after. */
export function describeAgenda(agenda: AgendaView, now: number, tr: Translate = ENGLISH, language: Language = 'en'): string[] {
  const { zone } = agenda
  const when = (instant: number): string => describeWhen(instant, now, zone, language)
  const at = (place: string | undefined): string => (place === undefined ? '' : tr(' at {place}', { place }))
  const lines: string[] = []
  if (agenda.now !== undefined) lines.push(tr('Your day, now: {activity}{place}, until {until}{note}.', { activity: agenda.now.activity, place: at(agenda.now.place), until: when(agenda.now.until), note: agenda.now.interruptible ? '' : tr(' (not something you would drop lightly)') }))
  if (agenda.now === undefined && agenda.offDay !== undefined) lines.push(tr('What is happening to you has taken you from your day for now; you take it up again {until}.', { until: when(agenda.offDay.until) }))
  if (agenda.next !== undefined) lines.push(tr('Your day, next: {activity}{place}, from {from}.', { activity: agenda.next.activity, place: at(agenda.next.place), from: when(agenda.next.at) }))
  for (const engagement of agenda.engagements) {
    const values = { title: engagement.title, place: at(engagement.place), with: engagement.with.length === 0 ? '' : tr(', with {names}', { names: engagement.with.join(tr(', ')) }), at: when(engagement.at) }
    lines.push(engagement.overdue ? tr('You were to: {title}{place}{with}, at {at}, which has passed and is still open.', values) : tr('You are due to: {title}{place}{with}, at {at}.', values))
  }
  if (agenda.goals.length > 0) {
    lines.push(tr('What you are after:'))
    for (const goal of agenda.goals) {
      const by = goal.deadline === undefined ? '' : goal.overdue ? tr(', by {deadline}, which has passed', { deadline: when(goal.deadline) }) : tr(', by {deadline}', { deadline: when(goal.deadline) })
      lines.push(`- ${goal.name} (${goal.type})${by}${goal.description === '' ? '' : `${tr(': ')}${sentence(goal.description)}`}${goal.plan.length === 0 ? '' : tr(' Next: {plan}.', { plan: goal.plan.join(tr('; ')) })}`)
    }
  }
  return lines
}

/** What the game master is told of the characters' days at the start of a turn; nothing when there is nothing to tell. */
export function describeSceneAgenda(agenda: SceneAgenda, now: number, tr: Translate = ENGLISH, language: Language = 'en'): string {
  const lines: string[] = []
  const join = (entries: readonly string[]): string => entries.join(tr('; '))
  if (agenda.moved.length > 0) lines.push(tr('By their routines since you last looked: {moves}.', { moves: join(agenda.moved.map(move => tr('{name} went to {place} ({activity})', { name: move.name, place: move.to, activity: move.activity }))) }))
  if (agenda.here.length > 0) lines.push(tr('With the player\'s character, and their days: {days}. The characters decide for themselves whether to keep to their day; the moment may keep them.', { days: join(agenda.here.map(entry => `${entry.name}${tr(': ')}${entry.note}`)) }))
  if (agenda.asleep.length > 0) lines.push(tr('Asleep now: {names}. An asleep character takes part only if what the player does wakes them: name them in wakes when you ask them, and show them waking.', { names: join(agenda.asleep.map(entry => (entry.waiting === undefined ? tr('{name} (until {until})', { name: `${entry.name} [${entry.key}]`, until: describeWhen(entry.until, now, agenda.zone, language) }) : tr('{name} (until {until}; {count} left for them)', { name: `${entry.name} [${entry.key}]`, until: describeWhen(entry.until, now, agenda.zone, language), count: entry.waiting })))) }))
  if (agenda.engagements.length > 0) {
    const entries = agenda.engagements.map((engagement) => {
      const values = { title: engagement.title, with: engagement.with.join(tr(', ')), place: engagement.place === undefined ? '' : tr(', at {place}', { place: engagement.place }), when: describeWhen(engagement.at, now, agenda.zone, language) }
      return engagement.overdue ? tr('"{title}" ({with}{place}) was due {when} and is still open', values) : tr('"{title}" ({with}{place}) is due {when}', values)
    })
    lines.push(tr('Commitments due soon or overdue: {entries}.', { entries: join(entries) }))
  }
  return lines.join('\n')
}

/** In words, how a character stands with another, from the numbers of its profile; nothing for what is unremarkable. */
export function describeAttitude(relation: Pick<KnownRelationship, 'familiarity' | 'trust' | 'affinity' | 'tension'>, tr: Translate = ENGLISH): string {
  return [
    relation.familiarity >= 0.7 ? tr('knows them well') : relation.familiarity <= 0.15 ? tr('barely knows them') : '',
    relation.trust >= 0.4 ? tr('trusts them') : relation.trust <= -0.4 ? tr('distrusts them') : '',
    relation.affinity >= 0.4 ? tr('is fond of them') : relation.affinity <= -0.4 ? tr('dislikes them') : '',
    relation.tension >= 0.5 ? tr('things are strained between them') : '',
  ].filter(part => part !== '').join(tr(', '))
}

function whereIs(member: CastMember, tr: Translate = ENGLISH): string {
  const place = member.place
  if (place === undefined) return ''
  return [place.position, place.feature === undefined ? '' : tr('at {feature}', { feature: place.feature.name })].filter(part => part !== '').join(tr(', '))
}

function present(cast: readonly CastMember[], self: string, tr: Translate): string {
  return cast.map((member) => {
    const { key, character, state } = member
    const seen = [state?.publicState, state?.activity].filter(text => text !== undefined && text.trim() !== '')
    const where = whereIs(member)
    return `- ${key === self ? character.name : referent(character)}${key === self ? tr(' (you)') : ''}${where === '' ? '' : ` (${where})`}${seen.length > 0 ? `${tr(': ')}${seen.join(tr('; '))}` : ''}`
  }).join('\n')
}

/** A bounded, advisory order for who is most likely to need a turn; reachability still governs activation. */
export function describeActivationCandidates(cast: readonly CastMember[], input: string, story: TurnStore['story'], tr: Translate = ENGLISH): string {
  const player = cast.find(member => member.character.control === 'player')
  if (player === undefined) return ''
  const named = mentioned(input, cast.map(member => member.character))
  const cues = tokens(input)
  const candidates = cast.filter(member => member.character.control === 'agent').map((member) => {
    const relation = story.relationships.get(member.character.id, player.character.id)
    const here = member.place === undefined || player.place === undefined || member.place.location.id === player.place.location.id
    const goal = story.intents.list(member.character.id, { status: 'active' }).map(intent => ({ intent, match: overlap(cues, `${intent.name} ${intent.description}`, []) })).sort((a, b) => b.match - a.match)[0]
    const factionGoal = story.factionMemberships.ofCharacter(member.character.id, 'active').flatMap(membership => story.factionIntents.list(membership.factionId, { status: 'active' }).map(intent => ({ intent, match: overlap(cues, `${intent.name} ${intent.description}`, []) * membership.commitment }))).sort((a, b) => b.match - a.match)[0]
    const reasons = [named.has(member.character.id) ? tr('named in the move') : '', here ? tr('in the scene') : '', (goal?.match ?? 0) >= 2 ? tr('own goal: {goal}', { goal: goal!.intent.name }) : '', (factionGoal?.match ?? 0) >= 2 ? tr('faction pressure: {goal}', { goal: factionGoal!.intent.name }) : '', relation !== undefined && relation.tension >= 0.5 ? tr('high tension toward the player') : '', relation !== undefined && relation.trust <= -0.4 ? tr('distrusts the player') : '', relation !== undefined && Math.abs(relation.affinity) >= 0.4 ? relation.affinity > 0 ? tr('cares about the player') : tr('dislikes the player') : ''].filter(reason => reason !== '')
    const score = (named.has(member.character.id) ? 4 : 0) + (here ? 2 : 0) + Math.min(2, (goal?.match ?? 0) / 2) + Math.min(2, (factionGoal?.match ?? 0) / 2) + (relation?.tension ?? 0) + Math.max(0, -(relation?.trust ?? 0)) * 0.5 + Math.abs(relation?.affinity ?? 0) * 0.5
    return { member, reasons, score }
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.member.key.localeCompare(b.member.key)).slice(0, 5)
  if (candidates.length === 0) return ''
  return `${tr('Likely characters to activate, in priority order (advice only; activate only whoever the moment actually reaches):')}\n${candidates.map(({ member, reasons }) => `- ${member.character.name} (${member.key}): ${reasons.join(tr(', ')) || tr('socially implicated')}`).join('\n')}`
}

function said(entry: { name: string; utterance?: string; intent: string; result: string; summary: string }, tr: Translate): string {
  return entry.utterance === undefined
    ? tr('- {name} intended: {intent} ({result}) {summary}', { name: entry.name, intent: entry.intent, result: entry.result, summary: entry.summary })
    : tr('- {name} said "{utterance}" and intended: {intent} ({result}) {summary}', { name: entry.name, utterance: entry.utterance, intent: entry.intent, result: entry.result, summary: entry.summary })
}

function age(at: number | undefined, now: number | undefined, tr: Translate): string {
  if (at === undefined || now === undefined) return tr('some time ago')
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return tr('just now')
  const amount = Math.floor(seconds / (seconds >= 86_400 ? 86_400 : seconds >= 3_600 ? 3_600 : 60))
  if (seconds >= 86_400) return amount === 1 ? tr('1 day ago') : tr('{amount} days ago', { amount })
  if (seconds >= 3_600) return amount === 1 ? tr('1 hour ago') : tr('{amount} hours ago', { amount })
  return amount === 1 ? tr('1 minute ago') : tr('{amount} minutes ago', { amount })
}

/** What a character remembers, in the way it remembers it: what is faded or vague is told as such, and what it is sure or doubtful of. */
function remembered(memories: readonly Recalled[], tr: Translate, now?: number): string {
  return memories.map((memory) => {
    const clarity = memory.clarity === 'clear' ? [] : [memory.clarity === 'faded' ? tr('the details are fuzzy') : tr('you barely remember')]
    const sure = memory.confidence === 'sure' ? [tr('you are sure of it')] : memory.confidence === 'doubtful' ? [tr('you doubt it')] : []
    const way = memory.mode === 'heard' ? [tr('you heard of it, you did not see it')] : memory.mode === 'told' ? [tr('you were told of it')] : memory.mode === 'inferred' ? [tr('you worked it out, you did not see it')] : []
    const against = memory.disputed === true ? [tr('something you have seen since speaks against it')] : []
    const how = [age(memory.at, now, tr), ...way, ...clarity, ...sure, ...against, ...(memory.linked === true ? [tr('it comes to mind with the rest')] : [])]
    return `- (${how.join(tr(', '))}) ${memory.text}`
  }).join('\n')
}

/** Every character is told the same thing about the scene, plus who it is and what it remembers. */
export const sharedContext: CharacterContextProvider = {
  brief(request: CharacterRequest) {
    const { member, cast, situation, attempt, earlier, reaction, previous, memories, place, relationships, knowledge, background, affiliations, carrying, time, agenda } = request
    const language = languageOf(request.language)
    const tr = translator(language)
    const list = (entries: readonly string[]): string => entries.join(tr('; '))
    // In a place, a character perceives who is there with it; in a story without places, everyone is present.
    const company = place === undefined ? cast : place.here
    const sections: string[] = []
    const optional: boolean[] = []
    const add = (text: string, trimmable = true): void => { sections.push(text); optional.push(trimmable) }
    add(`${tr('Situation:')}\n${situation}`, false)
    if (time !== undefined) add(tr('Now: {time}.', { time: describeTime(time, language) }), false)
    if (place !== undefined) add(`${tr('Where you are:')}\n${describePlace(place, { withKeys: false }, tr).join('\n')}`, false)
    add(`${tr('Present:')}\n${present(company, member.key, tr)}`, false)
    if (request.reach !== undefined) add(tr('This reaches you through: {how}. You are not where it happens, and you take in only what that carries.', { how: request.reach }), false)
    if (request.upcoming !== undefined && request.upcoming.length > 0) add(`${tr('What you know is coming:')}\n${request.upcoming.map(entry => `- ${entry.text}${entry.when === undefined ? '' : ` (${entry.when})`}`).join('\n')}`)
    if (request.cues !== undefined && request.cues.length > 0) add(`${tr('Just now you notice:')}\n${request.cues.map(cue => `- ${cue}`).join('\n')}`)
    if (request.tracked !== undefined && request.tracked.self !== '') add(`${tr('How you are (what you can tell of yourself):')}\n${request.tracked.self}`)
    if (request.tracked !== undefined && request.tracked.others.length > 0) add(`${tr('What you can tell of the others here:')}\n${request.tracked.others.map(other => `- ${other.name}: ${other.text}`).join('\n')}`)
    if (request.heard !== undefined && request.heard.length > 0) {
      const how: Record<ClaimVerdict, string> = { true: tr('what you saw says it is so'), false: tr('what you saw says it is not so'), likely: tr('what you saw makes it likely'), unlikely: tr('what you saw makes it unlikely'), open: tr('what you saw points both ways'), disputed: tr('what you saw both bears out and refutes'), unresolved: tr('you saw nothing that bears on it, so you cannot say whether it is so'), mixed: tr('what you saw bears out only part of it') }
      add(`${tr('What you have heard said, and how it stands by what you yourself saw (your own view, not necessarily the truth; never claim to know more than the note on each says):')}\n${request.heard.map(entry => `- ${entry.by === undefined ? '' : `${entry.by}: `}${entry.text} (${how[entry.standing]})`).join('\n')}`)
    }
    const day = agenda === undefined || time === undefined ? [] : describeAgenda(agenda, time.now, tr, language)
    if (day.length > 0) add(`${tr('Your day and what you are after (plans, not orders: keep them, put them off or drop them as the moment and your character suggest):')}\n${day.join('\n')}`)
    if (request.dreaming === true) add(tr('You are asleep and dreaming, and the player\'s character is in your dream. What you intend and say is the dream\'s: it may shift, blur and be odd, and it is not something you do awake. Answer from what the dream would make of the moment, out of your own fears, wants and what you have not said.'), false)
    if (carrying !== undefined && carrying.length > 0) add(`${tr('What you have on you:')}\n${describeItems(carrying, { withKeys: false }, tr)}`)
    if (relationships !== undefined && relationships.length > 0) {
      add(`${tr('How you stand with people who bear on this moment (your own view, not objective fact):')}\n${relationships.map((relation) => { const attitude = describeAttitude(relation, tr); return `- ${relation.name}${relation.present ? tr(' (here)') : tr(' (not here)')} — ${relation.label}${relation.summary === '' ? '' : `${tr(': ')}${relation.summary}`}${attitude === '' ? '' : ` [${attitude}]`}` }).join('\n')}`)
    }
    if (affiliations !== undefined && affiliations.length > 0) {
      add(`${tr('Your affiliations (their goals are pressures and commitments, not commands):')}\n${affiliations.map((entry) => {
        const position = [entry.role, entry.rank].filter(Boolean).join(tr(', ')) || tr('member')
        const goals = entry.goals.length === 0 ? '' : tr(' Goals: {goals}.', { goals: list(entry.goals) })
        const state = entry.publicState === '' ? '' : ` ${entry.publicState}`
        const attitude = entry.relationship === undefined ? '' : describeAttitude(entry.relationship, tr)
        return tr('- {name}: {position}; {status}; commitment {commitment}.', { name: entry.name, position, status: entry.status, commitment: entry.commitment.toFixed(2) }) + `${state}${goals}${attitude === '' ? '' : tr(' Your view: {attitude}.', { attitude })}`
      }).join('\n')}`)
    }
    if (knowledge !== undefined) {
      const shown = (entries: readonly string[]): string => list(entries.slice(0, 30)) + (entries.length > 30 ? tr('; and {count} more you can recall if needed', { count: entries.length - 30 }) : '')
      const lines = [
        knowledge.characters.length === 0 ? undefined : `${tr('People: ')}${shown(knowledge.characters)}`,
        knowledge.factions.length === 0 ? undefined : `${tr('Factions: ')}${shown(knowledge.factions)}`,
        knowledge.locations.length === 0 ? undefined : `${tr('Places: ')}${shown(knowledge.locations)}`,
        knowledge.routes.length === 0 ? undefined : `${tr('Routes: ')}${shown(knowledge.routes)}`,
        knowledge.items.length === 0 ? undefined : `${tr('Things: ')}${shown(knowledge.items)}`,
        knowledge.lore.length === 0 ? undefined : `${tr('Background you know, to read with recall_my_lore when it bears on the moment: ')}${shown(knowledge.lore)}`,
        (knowledge.secrets ?? []).length === 0 ? undefined : `${tr('Of that background, only you and a small circle know these: do not tell anyone outside it just because they ask; tell it only if you choose to, for a reason that fits you: ')}${shown(knowledge.secrets ?? [])}`,
      ].filter((line): line is string => line !== undefined)
      if (lines.length > 0) add(`${tr('What you know exists (this does not tell you where it is now or what state it is in):')}\n${lines.join('\n')}`)
    }
    if (background !== undefined && background.length > 0) {
      add(`${tr('Background you know that this moment names (read it; do not tell a secret to someone outside its circle just because they ask):')}\n${background.map(entry => `- ${entry.title}${entry.secret ? tr(' (secret)') : ''}: ${entry.text}`).join('\n')}`)
    }
    if (memories !== undefined && memories.length > 0) {
      sections.splice(1, 0, `${tr('What you remember that bears on this (only what you took in yourself; do not claim to remember more, and be unsure of what is fuzzy):')}\n${remembered(memories, tr, time?.now)}`)
      optional.splice(1, 0, true)
    } else if (memories !== undefined) {
      sections.splice(1, 0, tr('What you remember that bears on this: nothing comes to mind.'))
      optional.splice(1, 0, true)
    }
    if (earlier !== undefined && earlier.length > 0) {
      add(`${tr('Earlier in this scene, before this moment:')}\n${earlier.map(entry => said(entry, tr)).join('\n')}`)
    }
    if (attempt === 2 && reaction !== undefined) {
      add(`${tr('What just happened, and what you are reacting to:')}\n${reaction.map(entry => said(entry, tr)).join('\n')}`, false)
      if (previous !== undefined) add(tr('Your earlier intent did not work out: {intent}\nYou are trying again, knowing the above. Decide again what you do now.', { intent: previous.intent }), false)
    }
    // Everything that stays the same from one activation to the next is in the persona, which
    // starts every request; only what changes is in the prompt, so the provider's cache holds.
    return {
      persona: [
        describe(member.character, tr),
        request.text('roleplay/character-rules', { name: member.character.name }),
        request.text('roleplay/character-style', { name: member.character.name }),
        ...(request.lookup ? [request.text('roleplay/character-lookup')] : []),
        request.text('roleplay/character-decide', { name: member.character.name, ...limitVariables(request.language ?? 'en') }),
      ].join('\n\n'),
      prompt: sections.map((text, index) => optional[index] === true ? fitSection(text, request.briefSectionTokens ?? 0) : text).join('\n\n'),
    }
  },
}

/**
 * Whoever is with the player's character acts, unless the game master names who (it always does in play). While the world has places, a character that is in none
 * is not part of the scene: asking it to act is refused, so that someone the story never placed cannot answer from nowhere. (A character in
 * another place can be asked when the moment reaches it.)
 */
export const everyoneActs: ActivationPlanner = {
  plan({ cast, requested }) {
    const placed = cast.some(member => member.place !== undefined)
    const available = cast.filter(member => member.character.control === 'agent')
    const here = cast.find(member => member.character.control === 'player')?.place?.location.id
    const inScene = (member: CastMember): boolean => !placed || member.place !== undefined
    if (requested === undefined || requested.length === 0) return available.filter(member => (placed && here !== undefined ? member.place?.location.id === here : inScene(member))).map(member => member.key)
    const unknown = requested.filter(key => !available.some(member => member.key === key))
    if (unknown.length > 0) throw new Error(`cannot activate ${unknown.join(', ')}: not a character that acts on its own (available: ${available.map(member => member.key).join(', ')})`)
    const nowhere = [...new Set(requested)].map(key => available.find(member => member.key === key)!).filter(member => !inScene(member))
    if (nowhere.length > 0) throw new Error(`cannot activate ${nowhere.map(member => member.key).join(', ')}: in no place, so not part of this scene. Only characters that have a place act (${available.filter(inScene).map(member => member.key).join(', ') || 'nobody'}); leave the others out`)
    return [...new Set(requested)]
  },
}

export const acceptsAnyIntent: CharacterOutputValidator = {
  validate: ({ intent }) => (intent.trim() === '' ? { ok: false, reason: 'the intent is empty' } : { ok: true }),
}

/** A character whose intent failed and who is highly committed tries once more. */
export const persistentRetry: RetryPolicy = {
  select({ reports, outcomes }) {
    return reports
      .filter(report => report.commitment === 'high' && outcomes.some(outcome => outcome.character === report.character && outcome.result === 'failed'))
      .map(report => report.character)
  },
}

export const acceptsAnyInput: InputValidator = { validate: () => ({ ok: true }) }

/** The game master narrates. */
export const gameMasterNarrates: Narrator = { narrate: () => Promise.resolve(undefined) }

/** Compares what was said, ignoring the quotes around it, whether an apostrophe or a quotation mark is straight or curly, and the way whitespace is laid out. */
export function sameWords(a: string, b: string): boolean {
  const plain = (text: string): string => trimCharacters(text.trim().replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D\u201E]/g, '"'), '"«»\'').replace(/\s+/g, ' ').trim()
  return plain(a) === plain(b)
}

/** How many earlier events the game master is reminded of at most. */
const REMINDED_EVENTS = 5

/**
 * The state of the scene, what is still open in the story, and the earlier events that the
 * player's move brings to mind (by the session's search of words and meaning, and by who is named):
 * those already folded out of the conversation into the summaries, whose detail the summaries may have lost.
 */
/** Where the player is and what is there, who is with them, and who is elsewhere. */
function placedScene(cast: readonly CastMember[], player: CastMember | undefined, story: TurnStore['story'], describeMember: (member: CastMember) => string, tr: Translate, things?: SceneItems): string {
  const here = player?.place?.location
  const sections: string[] = []
  if (here !== undefined) {
    const view: PlaceView = {
      key: locationKey(here), location: here, here: cast.filter(member => member.place?.location.id === here.id),
      ...(things === undefined ? {} : { items: things.at(here.id) }),
      exits: story.locations.exitsFrom(here.id).flatMap((exit) => { const to = story.locations.get(exit.toId); return to === undefined ? [] : [{ key: locationKey(to), name: to.name, exit }] }),
    }
    sections.push(tr('The player\'s character is in {place}', { place: describePlace(view, { withKeys: true }, tr).join('\n') }))
    sections.push(`${tr('Characters here:')}\n${view.here.map(describeMember).join('\n')}`)
  }
  const elsewhere = cast.filter(member => member.place !== undefined && member.place.location.id !== here?.id)
  if (elsewhere.length > 0) sections.push(`${tr('Characters elsewhere (they perceive nothing here unless the moment reaches them):')}\n${elsewhere.map(member => tr('{member} - in {place} ({key})', { member: describeMember(member), place: member.place!.location.name, key: locationKey(member.place!.location) })).join('\n')}`)
  const nowhere = cast.filter(member => member.place === undefined)
  if (nowhere.length > 0) sections.push(`${tr('Characters with no place (not part of this scene; they cannot be asked to act):')}\n${nowhere.map(describeMember).join('\n')}`)
  return sections.join('\n\n')
}

export const castSummary: SceneContextProvider = {
  scene({ tracked, unsettled, time, world, cast, turn, input, queryVector, story, items, language: code, report }) {
    const language = languageOf(code)
    const tr = translator(language)
    const join = (entries: readonly string[]): string => entries.join(tr('; '))
    const describeMember = (member: CastMember): string => {
      const { key, character, state } = member
      const role = character.control === 'player' ? tr('the player\'s character, "{key}"', { key }) : tr('acts through "{key}"', { key })
      const seen = [state?.publicState, state?.activity].filter(text => text !== undefined && text.trim() !== '')
      const where = whereIs(member, tr)
      return `- ${referent(character)} (${role})${where === '' ? '' : ` [${where}]`}${character.summary === '' ? '' : `${tr(': ')}${character.summary}`}${seen.length > 0 ? ` ${tr('Currently: {state}', { state: join(seen as string[]) })}` : ''}`
    }
    const player = cast.find(member => member.character.control === 'player')
    const days = time?.agenda === undefined ? '' : describeSceneAgenda(time.agenda, time.now.now, tr, language)
    const scene = cast.some(member => member.place !== undefined) ? placedScene(cast, player, story, describeMember, tr, items) : cast.map(describeMember).join('\n')
    const parts: string[] = []
    const add = (id: string, text: string): void => { parts.push(text); report?.section(id, text) }
    if (time !== undefined) add('time', timeNotice(time, language, tr))
    if (days !== '') add('agenda', days)
    add('scene', `${tr('Scene before turn {turn}:', { turn })}\n${scene}`)
    if (unsettled !== undefined && unsettled > 0) add('claims', tr('{count} claims the record keeper proposed wait for your word: read them with list_claims, settle the ones whose wording and evidence are right with confirm_claim and leave the doubtful ones.', { count: unsettled }))
    const activation = describeActivationCandidates(cast, input, story, tr)
    if (activation !== '') add('activation', activation)
    if (items !== undefined) {
      const carried = cast.flatMap(member => { const mine = items.carried(member.character.id); return mine.length === 0 ? [] : [`- ${member.character.name} (${member.key}): ${describeItems(mine, { withKeys: true }, tr)}`] })
      if (carried.length > 0) add('carried', `${tr('What characters have on them:')}\n${carried.join('\n')}`)
    }
    if (world !== undefined && world.happened.length > 0) add('world', `${tr('The world acted since the last turn, by itself:')}\n${world.happened.map(line => `- ${line}`).join('\n')}`)
    if (world?.upcoming !== undefined && world.upcoming.length > 0) add('upcoming', `${tr('Known beforehand, still to come (who knows of it; it will happen by itself when its time comes):')}\n${world.upcoming.map(entry => `- ${entry.text}${entry.when === undefined ? '' : ` (${entry.when})`} ${tr('[known to {who}]', { who: entry.who })}`).join('\n')}`)
    if (world !== undefined && world.beats.length > 0) add('beats', `${tr('Weave these into the story when it fits, then say you did with addressed in narrate (each stays for a few turns and is then let go):')}\n${world.beats.map(beat => `- [${beat.id}] ${beat.text}`).join('\n')}`)
    if (tracked !== undefined && tracked.length > 0) add('tracked', `${tr('What the story keeps track of (change it with variable_changes in an outcome when what happened calls for it):')}\n${tracked.map(line => `- ${line}`).join('\n')}`)
    const threads = story.threads.list('open')
    if (threads.length > 0) add('threads', `${tr('Still open in the story:')}\n${threads.map(thread => `- ${thread.text}`).join('\n')}`)
    const folded = story.summaries.list().reduce((latest, summary) => Math.max(latest, summary.toTurn), 0)
    if (folded > 0) {
      const mentionedIds = mentioned(input, cast.map(({ character }) => character))
      const cues = tokens(input)
      const names = new Map(cast.map(({ character }) => [character.id, character.name]))
      const byMeaning = story.searchEvents({ text: input, ...(queryVector === undefined ? {} : { vector: queryVector }), toTurn: folded, limit: 2 * REMINDED_EVENTS })
      const byCues = story.events.list({ toTurn: folded })
        .filter(event => !byMeaning.some(found => found.id === event.id))
        .map(event => ({ event, score: 3 * event.involves.filter(id => mentionedIds.has(id)).length + overlap(cues, event.text, event.tags) }))
        .filter(({ score }) => score >= 2)
        .sort((a, b) => b.score + 0.5 * b.event.importance - a.score - 0.5 * a.event.importance || b.event.turn - a.event.turn)
        .map(({ event }) => event)
      const ranked = [...byMeaning.map(event => ({ event, how: 'search' as const })), ...byCues.map(event => ({ event, how: 'cues' as const }))]
      const chosen = ranked.slice(0, REMINDED_EVENTS).sort((a, b) => a.event.turn - b.event.turn)
      const relevant = chosen.map(({ event }) => ({ event }))
      report?.selected({ events: chosen.map(({ event, how }) => ({ turn: event.turn, text: event.text, how })), omitted: ranked.length - chosen.length, folded })
      if (relevant.length > 0) {
        add('events', `${tr('Earlier events that bear on what the player just did (from the records of the story):')}\n${relevant.map(({ event }) => {
          const who = event.involves.map(id => names.get(id)).filter(name => name !== undefined).join(tr(', '))
          return `- (${tr('turn {turn}', { turn: event.turn })}) ${event.text}${who === '' ? '' : ` [${who}]`}`
        }).join('\n')}`)
      }
    } else report?.selected({ events: [], omitted: 0, folded: 0 })
    return parts.join('\n\n')
  },
}

const sameCharacter = (utterance: Utterance, character: string): boolean => utterance.character === character || utterance.name === character

/** Every utterance appears once, exactly as given and in the order spoken, and no one speaks who did not. */
export const exactUtterances: NarrationChecker = {
  check(segments, required) {
    const problems: string[] = []
    const used = new Set<number>()
    let latest = 0
    segments.forEach((segment, index) => {
      const at = `segment ${index + 1}`
      if (segment.type === 'image') return
      if (segment.type === 'narration') {
        if (segment.text.trim() === '') problems.push(`${at}: the narration is empty`)
        return
      }
      const own = required.flatMap((utterance, position) => (sameCharacter(utterance, segment.character) ? [position] : []))
      const free = own.filter(position => !used.has(position))
      const exact = free.find(position => sameWords(segment.text, required[position]!.text))
      if (exact !== undefined) {
        used.add(exact)
        const spoken = required[exact]!
        if (spoken.round < latest) problems.push(`${at}: the utterance of ${spoken.name} from round ${spoken.round} comes after one from a later round; utterances keep the order they were spoken in`)
        latest = Math.max(latest, spoken.round)
      } else if (free.length > 0) {
        used.add(free[0]!)
        problems.push(`${at}: the utterance of ${required[free[0]!]!.name} was changed; it must be exactly "${required[free[0]!]!.text}"`)
      } else if (own.length > 0) {
        problems.push(`${at}: ${required[own[0]!]!.name} has no more utterances to say; this one is repeated or invented, remove it`)
      } else {
        problems.push(`${at}: ${segment.character} has nothing to say this turn, so this utterance is invented; remove it`)
      }
    })
    required.forEach((utterance, position) => {
      if (!used.has(position)) problems.push(`the utterance of ${utterance.name}${utterance.round > 1 ? ` (round ${utterance.round})` : ''} is missing; it must appear exactly as "${utterance.text}"`)
    })
    return problems
  },

  repair(segments, required) {
    const used = new Set<number>()
    const kept: { segment: NarrationSegment; round: number | undefined }[] = []
    for (const segment of segments) {
      if (segment.type === 'image') continue
      if (segment.type === 'narration') {
        if (segment.text.trim() !== '') kept.push({ segment, round: undefined })
        continue
      }
      const free = required.flatMap((utterance, position) => (sameCharacter(utterance, segment.character) && !used.has(position) ? [position] : []))
      const position = free.find(candidate => sameWords(segment.text, required[candidate]!.text)) ?? free[0]
      if (position === undefined) continue
      used.add(position)
      const spoken = required[position]!
      kept.push({ segment: { type: 'utterance', character: spoken.character, name: spoken.name, text: spoken.text }, round: spoken.round })
    }
    required.forEach((utterance, position) => {
      if (used.has(position)) return
      const restored: NarrationSegment = { type: 'utterance', character: utterance.character, name: utterance.name, text: utterance.text }
      const later = kept.findIndex(entry => entry.round !== undefined && entry.round > utterance.round)
      kept.splice(later < 0 ? kept.length : later, 0, { segment: restored, round: utterance.round })
    })
    return kept.map(entry => entry.segment)
  },
}

/** What a character is reminded of is what the story's records bring back for it: by the cues of the moment, by its words, and by its meaning when vectors exist. */
export const recordsRecall: Recaller = {
  recall: ({ member, situation, turn, policy, queryVector, explain, peek }, story, signal) =>
    story.recallRanked({ characterId: member.character.id, situation, turn, policy, ...(explain === true ? { explain } : {}), ...(member.place === undefined ? {} : { locationId: member.place.location.id }) }, signal, { ...(queryVector === undefined ? {} : { queryVector }), ...(peek === true ? { peek } : {}) }),
}

/**
 * Writes no memory. What the game master decided about each character is applied when the round is
 * recorded, so without a memory keeper the story keeps its states and no events.
 */
export const writesNothing: Committer = {
  commit: () => Promise.resolve({ writes: 0, notes: '' }),
}

/** Makes up nothing, and has nothing to fit in: without a world author the world stays as it was written. */
export const declinesToAuthor: Author = {
  create: () => Promise.resolve({ created: [], declined: 'no world author is installed, so the world cannot grow' }),
  consolidate: () => Promise.resolve({ resolved: 0, notes: '' }),
}

/** Lets no organisation act: without a strategist factions change only through what the story records. */
export const factionsStayPut: Strategist = { strategize: () => Promise.resolve({ acted: [] }) }

/** Keeps no plan: without a planner the game master has only the scene in front of it. */
export const plansNothing: PlanKeeper = { keep: () => Promise.resolve({ changed: false, made: [], failed: [], cancelled: [] }) }

/** Reflects on nothing: without a reflector what characters believe changes only through what the story records. */
export const reflectsOnNothing: Reflector = { reflect: () => Promise.resolve({ characters: [] }) }

/** Finds no fault: without a gate the output is delivered as the game master wrote it. */
export const tracksNothing: VariableTracker = { track: () => Promise.resolve(0) }
export const keepsNoErrands: ErrandKeeper = { keep: () => Promise.resolve(0) }
export const passesEverything: OutputGate = { check: () => Promise.resolve([]) }

/** Finds no broken rule: without a check the game master's judgement of an action stands as it is. */
export const breaksNoRule: RuleCheck = { check: () => Promise.resolve([]) }

/** Finds no fault in a hook: without a check the plot author's plot stands as written. */
export const acceptsEveryHook: HookCheck = { faulty: () => Promise.resolve(false) }

/** Gives no verdict on a character's background: the character looks for what it needs itself. */
export const givesNoVerdict: BackgroundCheck = { check: () => Promise.resolve(undefined) }

export const tellsNothingPrivate: SituationGate = { check: () => Promise.resolve(undefined) }

/** Judges nothing: without a judge a trigger that waits on a statement never sees it hold. */
export const judgesNothing: TriggerJudge = { judge: () => Promise.resolve({ judged: 0 }) }

/** Offers nothing: without a suggester the player writes their own move. */
export const offersNothing: Suggester = { suggest: () => Promise.resolve([]) }

export function defaultBoundaries(): Boundaries {
  return {
    planner: everyoneActs,
    characterContext: sharedContext,
    outputValidator: acceptsAnyIntent,
    retryPolicy: persistentRetry,
    inputValidator: acceptsAnyInput,
    narrator: gameMasterNarrates,
    narrationChecker: exactUtterances,
    committer: writesNothing,
    author: declinesToAuthor,
    strategist: factionsStayPut,
    planKeeper: plansNothing,
    reflector: reflectsOnNothing,
    judge: judgesNothing,
    outputGate: passesEverything,
    ruleCheck: breaksNoRule,
    hookCheck: acceptsEveryHook,
    backgroundCheck: givesNoVerdict,
    situationGate: tellsNothingPrivate,
    variableTracker: tracksNothing,
    errandKeeper: keepsNoErrands,
    suggester: offersNothing,
    recaller: recordsRecall,
    sceneContext: castSummary,
  }
}
