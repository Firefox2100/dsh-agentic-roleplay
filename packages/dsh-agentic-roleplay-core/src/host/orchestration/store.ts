import { languageOf, type Verdict as ClaimVerdict } from 'dsh-roleplay-model'
import { shippedText } from '../prompts/library.ts'
import { changeVariable, knowsEvent, planVariableChange, verdictFor, shownVariables, changeItem, itemKey, locationKey, planItemChange, applyItemPlan, sessionFolder, type ItemEffect, type RoleplayState, type Session } from '@dsh-agentic-roleplay/state'
import { roleplaySessionOf } from '../../shared/chat.ts'
import { commandFlagKey } from '../../shared/commands.ts'
import { parsePins, pinsOf, ruledPinsOf } from '../../shared/pins.ts'
import { rulesOf } from '../../shared/rules.ts'
import { readMetadata, writeMetadata } from '../storage/metadata.ts'
import { COMMANDS_CODEC, RULES_CODEC } from '../storage/story-meta.ts'
import type { MoveRequest } from './protocol.ts'
import type { ItemChangeSpec } from '@dsh-agentic-roleplay/state'
import type { ChatSettings } from '../../shared/settings.ts'
import { liveSettings } from '../sessions/settings.ts'
import { fireTriggers, noteStore } from '../triggers/notes.ts'
import { observeAsPlayer, observeSurroundings } from './observation.ts'
import { updateTrace } from '../sessions/trace.ts'
import { forgetRunDetails, keepRunDetail, recordActivity } from '../sessions/activity.ts'
import { recordDecisions } from '../decisions/stats.ts'
import { addUsage } from '../sessions/usage.ts'
import { addToNote, clearNotes, putNote, readNotes } from '../sessions/notes.ts'
import { dropWaiting, lastPlayerAt, LOOK_CODEC, queueReply, readAutonomy, recordAsk, recordMessage, takeInbox } from '../sessions/autonomy.ts'
import { catchUpRoutines, holdCharacter, sleepersNow, sleepingNow, takeShifts } from '../clock/agenda.ts'
import { storyRoots } from '../workspace/service.ts'
import { dirname } from 'node:path'
import { agendaFor, passRound, skipAhead } from '../clock/passage.ts'
import { startTurnOnce } from '../clock/turn-start.ts'
import { dueOffScene, markHandled } from '../clock/offscene.ts'
import { describeShown } from '../variables/describe.ts'
import { readTime, zoneOf } from '../clock/story-clock.ts'
import { skeletonEvents } from './skeleton.ts'
import { readTimeline } from '../timeline/file.ts'
import { pathTo } from '../../shared/timeline.ts'
import type { CastMember, CastPlace, FactionAffiliationView, ItemView, KnowledgeView, MoveCheck, PlaceView, RoundRecord, TurnStore } from './boundaries.ts'

export { roleplaySessionOf }

/** The rules the session copied from its world when it started. */
function worldRules(session: Session): string[] {
  return readMetadata(session.metadata, RULES_CODEC) ?? []
}

const keyOfCharacter = (character: { id: number; sourceId?: string }): string => character.sourceId ?? String(character.id)

function placeOf(session: Session, characterId: number): CastPlace | undefined {
  const placement = session.placements.get('character', characterId)
  const location = placement === undefined ? undefined : session.locations.get(placement.locationId)
  if (placement === undefined || location === undefined) return undefined
  const feature = placement.featureKey === undefined ? undefined : location.features.find(candidate => candidate.key === placement.featureKey)
  return { location, position: placement.position, ...(feature === undefined ? {} : { feature }) }
}

export function castOf(session: Session): CastMember[] {
  return session.characters.list().map((character) => {
    const state = session.characterStates.get(character.id)
    const place = placeOf(session, character.id)
    return { key: keyOfCharacter(character), character, ...(state === undefined ? {} : { state }), ...(place === undefined ? {} : { place }) }
  })
}

/** How much of what is in a container is told: a bag with fifty things in it is not recited. */
const SHOWN_CONTENTS = 5

function viewOf(session: Session, id: number, where?: string): ItemView | undefined {
  const item = session.items.get(id)
  if (item === undefined) return undefined
  const inside = item.container?.state === 'open' ? session.items.contents({ kind: 'item', id }).filter(entry => !entry.item.hidden).map(entry => (entry.item.quantity > 1 ? `${entry.item.quantity} ${entry.item.name}` : entry.item.name)) : undefined
  return {
    key: itemKey(item), name: item.name, quantity: item.quantity, quality: item.quality, notable: item.notable, hidden: item.hidden,
    ...(item.container === undefined ? {} : { state: item.container.state }),
    ...(inside === undefined || inside.length === 0 ? {} : { contents: [...inside.slice(0, SHOWN_CONTENTS), ...(inside.length > SHOWN_CONTENTS ? [`and ${inside.length - SHOWN_CONTENTS} more`] : [])] }),
    ...(where === undefined || where === '' ? {} : { where }),
  }
}

/** What lies in a place, notable things first; hidden things are included only when asked for. */
export function itemsIn(session: Session, locationId: number, withHidden: boolean): ItemView[] {
  return session.items.contents({ kind: 'location', id: locationId })
    .filter(entry => withHidden || !entry.item.hidden)
    .sort((a, b) => Number(b.item.notable) - Number(a.item.notable) || a.item.id - b.item.id)
    .flatMap((entry) => {
      const holder = entry.holding.holder
      const feature = holder.kind === 'location' && holder.featureKey !== undefined ? session.locations.get(locationId)?.features.find(candidate => candidate.key === holder.featureKey)?.name : undefined
      const where = holder.kind === 'location' ? [holder.position, feature === undefined ? undefined : `at ${feature}`].filter(part => part !== undefined && part !== '').join(', ') : ''
      const view = viewOf(session, entry.item.id, where)
      return view === undefined ? [] : [view]
    })
}

export function carriedBy(session: Session, characterId: number): ItemView[] {
  return session.items.contents({ kind: 'character', id: characterId })
    .sort((a, b) => Number(b.item.notable) - Number(a.item.notable) || a.item.id - b.item.id)
    .flatMap((entry) => {
      const holder = entry.holding.holder
      const view = viewOf(session, entry.item.id, holder.kind === 'character' && holder.mode === 'worn' ? `worn on the ${holder.slot}` : 'carried')
      return view === undefined ? [] : [view]
    })
}

function knowledgeOf(session: Session, characterId: number, turn: number, visibleCharacters?: readonly number[]): KnowledgeView {
  observeSurroundings(session, characterId, turn)
  const placement = session.placements.get('character', characterId)
  for (const otherId of visibleCharacters ?? (placement === undefined ? [] : session.placements.at(placement.locationId, 'character').map(other => other.entityId))) {
    if (otherId !== characterId && session.relationships.get(characterId, otherId) === undefined) session.relationships.upsert(characterId, otherId, { label: 'acquaintance' }, turn)
  }
  const locations = session.knowledge.list(characterId, 'location').flatMap(entry => { const place = session.locations.get(entry.subjectId); return place === undefined ? [] : [place.name] })
  const items = session.knowledge.list(characterId, 'item').flatMap(entry => { const item = session.items.get(entry.subjectId); return item === undefined ? [] : [item.name] })
  const allExits = session.locations.allExits()
  const routes = session.knowledge.list(characterId, 'exit').flatMap(entry => {
    const exit = allExits.find(candidate => candidate.id === entry.subjectId)
    const from = exit === undefined ? undefined : session.locations.get(exit.fromId)
    const to = exit === undefined ? undefined : session.locations.get(exit.toId)
    return from === undefined || to === undefined ? [] : [`${from.name} -> ${to.name}`]
  })
  const characters = session.relationships.from(characterId).flatMap(relation => { const character = session.characters.get(relation.toId); return character === undefined ? [] : [character.name] })
  const factions = session.factionRelationships.from('character', characterId).filter(relation => relation.toKind === 'faction').flatMap(relation => { const faction = session.factions.get(relation.toId); return faction === undefined ? [] : [faction.name] })
  const own = new Set(session.knowledge.list(characterId, 'lore').map(entry => entry.subjectId))
  const known = session.lore.list().filter(entry => own.has(entry.id) || entry.scope === 'everyone')
  const lore = known.map(entry => entry.title)
  const secrets = known.filter(entry => entry.scope !== 'everyone').map(entry => entry.title)
  return { characters, factions, locations, items, routes, lore, secrets }
}

function affiliationsOf(session: Session, characterId: number): FactionAffiliationView[] {
  return session.factionMemberships.ofCharacter(characterId).flatMap((membership) => {
    const faction = session.factions.get(membership.factionId)
    if (faction === undefined) return []
    const relation = session.factionRelationships.get('character', characterId, 'faction', faction.id)
    const relationship = relation === undefined ? undefined : { name: faction.name, label: relation.label, summary: relation.summary, present: false, familiarity: relation.familiarity, trust: relation.trust, affinity: relation.affinity, tension: relation.tension }
    return [{ name: faction.name, role: membership.role, rank: membership.rank, status: membership.status, commitment: membership.commitment, publicState: session.factionStates.get(faction.id)?.publicState ?? '', goals: session.factionIntents.list(faction.id, { status: 'active' }).map(intent => intent.name), ...(relationship === undefined ? {} : { relationship }) }]
  })
}

export function placeViewOf(session: Session, locationId: number): PlaceView | undefined {
  const location = session.locations.get(locationId)
  if (location === undefined) return undefined
  const here = new Set(session.placements.at(locationId, 'character').map(placement => placement.entityId))
  return {
    key: locationKey(location),
    location,
    exits: session.locations.exitsFrom(locationId).flatMap((exit) => {
      const to = session.locations.get(exit.toId)
      return to === undefined ? [] : [{ key: locationKey(to), name: to.name, exit }]
    }),
    here: castOf(session).filter(member => here.has(member.character.id)),
    items: itemsIn(session, locationId, false),
  }
}

class DryRunDone extends Error {}

/** Do the changes in order inside a transaction that is always undone, so that a later change sees the earlier ones. */
function dryRunItems(session: Session, entries: readonly { character: string; changes: readonly ItemChangeSpec[] }[]): { ok: true; effects: ItemEffect[][] } | { ok: false; problems: string[] } {
  const problems: string[] = []
  const effects: ItemEffect[][] = []
  try {
    session.transaction(() => {
      for (const entry of entries) {
        const character = session.characters.list().find(candidate => keyOfCharacter(candidate) === entry.character)
        const mine: ItemEffect[] = []
        effects.push(mine)
        if (character === undefined) { problems.push(`${entry.character}: there is no such character`); continue }
        for (const spec of entry.changes) {
          const planned = planItemChange(session, character.id, spec)
          if (!planned.ok) { problems.push(...planned.problems.map(problem => `${entry.character}: cannot ${spec.action} ${spec.item}: ${problem}`)); break }
          mine.push(applyItemPlan(session, planned.plan))
        }
      }
      throw new DryRunDone()
    })
  } catch (error) {
    if (!(error instanceof DryRunDone)) throw error
  }
  return problems.length === 0 ? { ok: true, effects } : { ok: false, problems }
}

/** What a character can tell of itself and of those with it, in words. */
function trackedFor(session: Session, characterId: number, presentIds: readonly number[]): { self: string; others: { name: string; text: string }[] } {
  const character = session.characters.get(characterId)
  const self = character === undefined ? '' : describeShown(shownVariables(session, 'character', characterId, keyOfCharacter(character), 'self'))
  const others = presentIds.filter(id => id !== characterId).flatMap((id) => {
    const other = session.characters.get(id)
    const text = other === undefined ? '' : describeShown(shownVariables(session, 'character', id, keyOfCharacter(other), 'others'))
    return other === undefined || text === '' ? [] : [{ name: other.name, text }]
  })
  return { self, others }
}

/** Settled claims shown to a character at once. */
const MAX_HEARD = 4

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}|[\p{Script=Han}]{2}/gu) ?? [])

/**
 * What a character has heard said that has been settled as a claim, by the standing its own events give it: only claims whose saying it took in (or made), only those that
 * share words with the moment or name someone present, the latest first. What the record shows beyond what the character took in is never read.
 */
export function heardBy(session: Session, characterId: number, situation: string, presentIds: readonly number[]): { text: string; by?: string; standing: ClaimVerdict }[] {
  const moment = wordsOf(situation)
  const present = presentIds.map(id => session.characters.get(id)?.name.toLowerCase()).filter((name): name is string => name !== undefined)
  return session.claims.list({ status: 'confirmed' }).filter(claim => claim.byCharacterId === characterId || (claim.assertedEventId !== undefined && knowsEvent(session, characterId, claim.assertedEventId) === 'knows')).flatMap((claim) => {
    const text = claim.text.toLowerCase()
    const bears = [...wordsOf(claim.text)].some(word => moment.has(word)) || present.some(name => name.length > 0 && text.includes(name))
    if (!bears) return []
    const by = claim.byCharacterId === undefined ? claim.byLabel : session.characters.get(claim.byCharacterId)?.name
    return [{ claim, entry: { text: claim.text, ...by === undefined || by === '' ? {} : { by }, standing: verdictFor(session, claim.id, characterId) ?? 'unresolved' as ClaimVerdict } }]
  }).sort((a, b) => b.claim.createdTurn - a.claim.createdTurn).slice(0, MAX_HEARD).map(({ entry }) => entry)
}

/** At most this many lines of what the story tracks are told to the game master at once. */
const MAX_TRACKED_LINES = 14

/** What the story tracks, for the game master: everything, the scene first. */
function trackedLines(session: Session): string[] {
  const player = session.characters.list().find(character => character.control === 'player')
  const here = player === undefined ? undefined : session.placements.get('character', player.id)?.locationId
  const near = (characterId: number): number => (here !== undefined && session.placements.get('character', characterId)?.locationId === here ? 0 : 1)
  const lines: string[] = []
  const world = describeShown(shownVariables(session, 'world', 0, 'world', 'story'))
  if (world !== '') lines.push(`the world: ${world}`)
  if (here !== undefined) {
    const place = session.locations.get(here)
    const text = place === undefined ? '' : describeShown(shownVariables(session, 'location', here, locationKey(place), 'story'))
    if (place !== undefined && text !== '') lines.push(`${place.name} (${locationKey(place)}): ${text}`)
    for (const entry of session.items.contents({ kind: 'location', id: here })) {
      const text = describeShown(shownVariables(session, 'item', entry.item.id, itemKey(entry.item), 'story'))
      if (text !== '') lines.push(`${entry.item.name} (${itemKey(entry.item)}): ${text}`)
    }
  }
  for (const character of [...session.characters.list()].sort((a, b) => near(a.id) - near(b.id))) {
    const text = describeShown(shownVariables(session, 'character', character.id, keyOfCharacter(character), 'story'))
    if (text !== '') lines.push(`${character.name} (${keyOfCharacter(character)}): ${text}`)
  }
  return lines.slice(0, MAX_TRACKED_LINES)
}

export function checkMove(session: Session, characterKey: string, request: MoveRequest): MoveCheck {
  const character = session.characters.list().find(candidate => keyOfCharacter(candidate) === characterKey)
  if (character === undefined) return { ok: false, problems: [`there is no character "${characterKey}"`] }
  const to = session.locations.list().find(candidate => locationKey(candidate) === request.location)
  if (to === undefined) return { ok: false, problems: [`there is no place "${request.location}" (list_locations shows the keys)`] }
  const move = { to: to.id, ...(request.position === undefined ? {} : { position: request.position }), ...(request.feature === undefined ? {} : { featureKey: request.feature }), ...(request.ignoreExits === true ? { ignoreExits: true } : {}) }
  const planned = session.planKnownMove(character.id, move)
  return planned.ok
    ? { ok: true, move, plan: planned.plan, to: { key: locationKey(to), name: to.name }, ...(request.position === undefined ? {} : { position: request.position }) }
    : { ok: false, problems: planned.problems.map(problem => (/^the character does not know place /.test(problem) ? unknownPlace(to.name) : problem)) }
}

/** What the game master is told when it sends a character somewhere it has not heard of (found live: the same refused call 38 times, because the reason named no way out). */
const unknownPlace = (name: string): string => `the character has not heard of ${name}, and a character only goes where it knows the way. Do not send it there: take it to a place it knows (get_character lists them), or let the story first make the place known to it (someone tells it, a sign, a map) and send it on a later turn`

/** An instruction text by its id, in a language. */
export type PromptText = (language: string, id: string, variables?: Readonly<Record<string, string | number>>, session?: string) => string

function storeOf(session: Session, folder: string, problem: (message: string) => void, queryVector: TurnStore['queryVector'], wall: () => number, prompt: PromptText): TurnStore {
  const settings = (): ChatSettings => liveSettings(folder, problem)
  return {
    story: session,
    cast: () => castOf(session),
    checkMove: (character, request) => checkMove(session, character, request),
    place: locationId => placeViewOf(session, locationId),
    settings,
    text: (id, variables) => prompt(settings().prompts.language, id, variables),
    rules: () => rulesOf(worldRules(session), settings().rules.own),
    pins: () => pinsOf(settings().pins.own),
    ruledPins: () => ruledPinsOf(settings().pins.own),
    softPins: () => parsePins(settings().pins.own).filter(pin => pin.soft).map(pin => pin.text),
    time: turn => readTime(session, settings().clock, turn, wall()),
    beginTurn: (turn) => startTurnOnce(session, settings().clock, turn, wall(), settings().schedule.enabled, () => { observeAsPlayer(session, turn) }, (started) => {
      const waiting = readAutonomy(session).waiting
      return waiting.length === 0 ? started : { ...started, agenda: { ...started.agenda, asleep: started.agenda.asleep.map(entry => { const kept = waiting.find(item => item.character === entry.key); return kept === undefined ? entry : { ...entry, waiting: kept.situations.length } }) } }
    }),
    endRound: (turn, round, stated, minimum) => passRound(session, settings().clock, turn, round, wall(), stated, minimum, settings().schedule.enabled),
    skipTime: (turn, round, request) => skipAhead(session, settings().clock, turn, round, wall(), request, settings().schedule.enabled),
    checkVariableChanges: changes => changes.flatMap((spec) => { const planned = planVariableChange(session, spec); return planned.ok ? [] : planned.problems }),
    changeVariables: (turn, changes) => session.transaction(() => changes.map(spec => changeVariable(session, spec, turn))),
    trackedFor: (characterId, presentIds) => trackedFor(session, characterId, presentIds),
    heardBy: (characterId, situation, presentIds) => heardBy(session, characterId, situation, presentIds),
    tracked: () => trackedLines(session),
    dueOffScene: turn => dueOffScene(session, zoneOf(settings().clock), readTime(session, settings().clock, turn, wall()).now, languageOf(settings().prompts.language)),
    markHandled: keys => { markHandled(session, keys) },
    runTriggers: (turn, round) => {
      const settings = liveSettings(folder, problem)
      const { now, zone } = readTime(session, settings.clock, turn, wall())
      return fireTriggers(session, { settings, turn, round, now, zone, problem })
    },
    ...noteStore(session, () => liveSettings(folder, problem), turn => { const { now, zone } = readTime(session, liveSettings(folder, problem).clock, turn, wall()); return { now, zone } }),
    putNote: (note) => { putNote(session, note) },
    addNote: (kind, turn, lines) => { addToNote(session, kind, turn, lines) },
    recordActivity: (entry, detail) => {
      if (detail !== undefined && entry.run !== undefined) keepRunDetail(folder, entry.run, detail)
      forgetRunDetails(folder, recordActivity(session, entry))
      if (entry.turn !== undefined && entry.tokens !== undefined) addUsage(session, entry.turn, 'helper', entry.tokens)
    },
    recordDecisions: (site, report) => { recordDecisions(folder, site, report) },
    delivered: key => deliveredLines(folder, key),
    commands: () => readMetadata(session.metadata, COMMANDS_CODEC) ?? [],
    raiseCommand: (word, turn) => {
      const commands = readMetadata(session.metadata, COMMANDS_CODEC) ?? []
      const used = word === undefined ? undefined : commands.find(command => command.word === word.toLowerCase())
      // a flag is up only in the turn its command was typed, so that the same command can rise again
      session.transaction(() => {
        for (const command of commands) session.variables.set(commandFlagKey(command), 'world', 0, { value: command === used }, turn)
      })
      return used
    },
    recordUsage: (turn, tokens, ms) => { addUsage(session, turn, 'master', tokens, ms) },
    recordTrace: (turn, patch, merge) => { updateTrace(session, turn, patch, merge) },
    folders: async () => await storyRoots(dirname(dirname(folder)), folder),
    autonomy: {
      catchUp: (turn) => { if (!settings().schedule.enabled) return []; const { now, zone } = readTime(session, settings().clock, turn, wall()); return catchUpRoutines(session, zone, now, turn, settings().authoring.enabled) },
      shifts: () => takeShifts(session),
      state: () => readAutonomy(session),
      lastPlayerAt: () => lastPlayerAt(session),
      said: (turn, message) => { session.transaction(() => { recordMessage(session, message); addToNote(session, 'message', turn, [`${message.name}: ${message.text}`]) }) },
      asked: (character, at) => { recordAsk(session, character, at) },
      queueReply: (waiting) => { queueReply(session, waiting) },
      dropWaiting: (characters) => { dropWaiting(session, characters) },
      inbox: () => takeInbox(session),
      looked: (outcome, at) => { writeMetadata(session.metadata, LOOK_CODEC, { outcome, at }) },
    },
    notes: () => readNotes(session),
    clearNotes: () => { clearNotes(session) },
    agenda: (turn, characterId) => agendaFor(session, settings().clock, turn, wall, characterId, settings().schedule.enabled),
    asleep: (turn, characterId) => { if (!settings().schedule.enabled) return undefined; const { now, zone } = readTime(session, settings().clock, turn, wall()); return sleepingNow(session, characterId, zone, now) },
    sleepers: (turn) => { if (!settings().schedule.enabled) return []; const { now, zone } = readTime(session, settings().clock, turn, wall()); return sleepersNow(session, zone, now).map(({ key, name, aliases, until }) => ({ key, name, aliases, until })) },
    holdForPlayer: (characterId) => {
      if (!settings().schedule.enabled) return
      const { now, zone } = readTime(session, settings().clock, session.metadata.get().turns + 1, wall())
      holdCharacter(session, characterId, zone, now, undefined, true)
    },
    commit: (updates) => session.transaction(() => updates.map(({ character, patch, move, items, hold }) => {
      session.characterStates.update(character, patch)
      // What a character does with things happens where it is, so before it goes anywhere.
      const effects = (items ?? []).map(spec => changeItem(session, character, spec))
      if (move !== undefined) session.move(character, move)
      if (hold !== undefined && settings().schedule.enabled) {
        const { now, zone } = readTime(session, settings().clock, session.metadata.get().turns + 1, wall())
        holdCharacter(session, character, zone, now, hold.minutes, hold.untilPlayer === true)
      }
      return effects
    })),
    checkItemChanges: entries => dryRunItems(session, entries),
    carried: characterId => carriedBy(session, characterId),
    knowledge: (characterId, turn, visibleCharacters) => knowledgeOf(session, characterId, turn, visibleCharacters),
    affiliations: characterId => affiliationsOf(session, characterId),
    itemsAt: (locationId, withHidden = false) => itemsIn(session, locationId, withHidden),
    completeTurn: () => { session.metadata.recordTurn() },
    queueCommit: (record) => {
      session.transaction(() => {
        session.pendingCommits.enqueue(record.turn, record.round, JSON.parse(JSON.stringify(record)) as never)
        session.edit({ turn: record.turn, events: skeletonEvents(record) })
      })
    },
    pendingCommits: () => session.pendingCommits.list().map(entry => entry.payload as unknown as RoundRecord),
    completeCommits: (rounds) => {
      session.transaction(() => {
        const keys = new Set(rounds.map(({ turn, round }) => `${turn}.${round}`))
        for (const pending of session.pendingCommits.list()) {
          if (!keys.has(`${pending.turn}.${pending.round}`)) continue
          const round = pending.payload as unknown as RoundRecord
          let ordinal = 0
          for (const entry of round.entries) {
            for (const effect of entry.items ?? []) {
              if (effect.action !== 'give' || effect.gift === undefined) continue
              session.transferEvidence.add({ turn: pending.turn, round: pending.round, ordinal: ++ordinal,
                giver: entry.character, recipient: effect.gift.recipient, item: effect.gift.item })
            }
          }
        }
        session.events.seal(session.events.list().filter(event => !event.sealed && keys.has(`${event.turn}.${event.round}`)).map(event => event.id))
        session.pendingCommits.complete(rounds)
      })
    },
    queryVector,
  }
}

/** Opens the store of the roleplay session behind a chat; a chat that is not one gets none. */
export function storesOf(
  state: Pick<RoleplayState, 'openSession'>,
  sessionsDir: () => string,
  problem: (message: string, chat?: string) => void = () => undefined,
  /** The vector of a text for a chat's search, from the embedding index; none without one. */
  queryVector: (chat: string, text: string, signal?: AbortSignal) => Promise<readonly number[] | undefined> = () => Promise.resolve(undefined),
  /** The wall clock, in UTC milliseconds. */
  wall: () => number = Date.now,
  /** The instruction texts; the ones the package ships when none are given. */
  prompt: PromptText = (language, id, variables) => shippedText(id, language, variables),
): (chat: string) => TurnStore | undefined {
  return (chat) => {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return undefined
    try {
      return storeOf(state.openSession(sessionsDir(), id), sessionFolder(sessionsDir(), id), message => { problem(message, chat) }, (text, signal) => queryVector(chat, text, signal), wall, (language, name, variables) => prompt(language, name, variables, id))
    } catch {
      return undefined
    }
  }
}

/** The lines a character spoke in the turns the player was given on the way to the story's head. */
export function deliveredLines(folder: string, key: string): string[] {
  const timeline = readTimeline(folder)
  return pathTo(timeline, timeline.head).flatMap(turn => (turn.output?.segments ?? []).flatMap(segment => (segment.type === 'utterance' && segment.character === key ? [segment.text] : [])))
}
