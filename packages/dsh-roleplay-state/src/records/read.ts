import type { CharacterId } from 'dsh-roleplay-model'
import { readClaims } from './claims.ts'
import { characterKey, locationKey, type RecordsTarget } from './edit-types.ts'
import { itemKey } from './items.ts'
import { localIso } from './time.ts'
import { describeValue } from './variables.ts'
import type { LoreRepository } from '../repositories.ts'

/** Which part of the story's records to read; all of it when left out. */
export interface RecordsScope {
  rounds?: readonly { turn: number; round: number }[]
  /** The time zone times are shown in; UTC when not given. */
  timeZone?: string
  /** Only these parts of the records; the others come back empty. Everything when left out. */
  only?: readonly RecordsSection[]
  /** Of the relationships, only those that changed in this turn or later. */
  relationshipsSince?: number
  /** Include omitted counts and distribute the knowledge budget across characters. */
  reportTruncation?: boolean
  knowledgeCharacter?: string
  knowledgeOffset?: number
}

export type RecordsSection = Exclude<keyof RecordsView, 'truncated'>

/** The records as models read them (snake_case, characters by key), the counterpart of the edit's wire format. */
export interface RecordsView {
  /** Counts within the requested scope before the current section cap. */
  truncated?: Partial<Record<RecordsSection, { shown: number; total: number; omitted: number; next_offset?: number }>>
  factions: { faction: string; name: string; public_state: string; inner_state: string; values: string[]; structure: string; goals: { id: number; name: string; status: string; horizon: string; priority: number; urgency: number; plan: string[] }[]; members: { character: string; role: string; rank: string; status: string; public: boolean; commitment: number }[] }[]
  faction_relationships: { from_kind: string; from: string; to_kind: string; to: string; label: string; summary: string; familiarity: number; trust: number; affinity: number; tension: number; updated_turn: number }[]
  characters: {
    character: string
    name: string
    controlled_by: 'the player' | 'an agent'
    public_state: string
    inner_state: string
    activity: string
    /** The key of the place it is in, and where in it; null while it is nowhere. */
    location: string | null
    position: string
    /** What it is after that is still live (active or paused), with the ids an edit refers to. */
    goals: { id: number; type: string; name: string; status: string; horizon: string; priority: number; urgency: number; deadline: string | null; plan: string[] }[]
  }[]
  events: {
    id: number
    turn: number
    round: number
    text: string
    importance: number
    tags: string[]
    involves: string[]
    /** The key of the place it happened in. */
    location: string | null
    sealed: boolean
    perceived_by: { id: number; character: string; mode: string; accuracy: string; content: string; gist: string }[]
  }[]
  beliefs: { id: number; character: string; kind: string; text: string; about: string[]; importance: number; confidence: string; evidence_for: number[]; evidence_against: number[]; turn: number }[]
  open_threads: { id: number; text: string; opened_turn: number; opened_event?: number }[]
  /** What people assert, with what the events say of each. A proposed claim's verdict is a keeper's view, not settled. */
  past_beliefs: { character: string; text: string; how: string; formed_turn: number; ended_turn: number | null; belief?: number }[]
  claims: { id: number; text: string; by: string | null; asserted_in: number | null; status: string; verdict: string; parts: { key: string; text: string }[]; links: { event: number; as: string; part: string }[]; turn: number }[]
  /** Sets of claims that cannot all be true. */
  claim_questions: { id: number; text: string; rivals: number[] }[]
  /** Events kept from a character. */
  concealments: { event: number; from: string }[]
  /** Who may have been part of each group. */
  groups: { group: string; members: string[] }[]
  /** How characters stand towards each other, most recently changed first (at most 80). */
  /** Things, notable first (at most 100), each with where it is. */
  items: { key: string; name: string; quantity: number; quality: string; state: string | null; hidden: boolean; notable: boolean; owner: string | null; holder: string }[]
  /** What is tracked: how each kind of variable is declared. */
  variable_defs: { key: string; name: string; description: string; update: string; kind: string; subject: string; only: string[]; min: number | null; max: number | null; options: string[]; default: string | number | boolean; visibility: string; baseline: boolean }[]
  /** What each subject holds that is not the default (at most 200, most recently changed first). */
  variables: { variable: string; subject: string; about: string; value: string | number | boolean; described: string; baseline: string | number | boolean | null; visibility: string }[]
  /** What characters have committed to that is still pending, in the order they are due (at most 40); times in the story's time zone. */
  engagements: { id: number; title: string; at: string; until: string | null; location: string | null; participants: string[]; note: string }[]
  relationships: { from: string; to: string; label: string; summary: string; familiarity: number; trust: number; affinity: number; tension: number; updated_turn: number; before?: { turn: number; label: string; trust: number; affinity: number; event?: number }[] }[]
  knowledge: { character: string; kind: string; subject: string; learned_turn: number; last_observed_turn: number | null }[]
}

const MAX_RELATIONSHIPS_SHOWN = 80
const MAX_KNOWLEDGE_SHOWN = 200
const MAX_ITEMS_SHOWN = 100
const MAX_ENGAGEMENTS_SHOWN = 40
const MAX_VARIABLES_SHOWN = 200

/** Where an item is, in words. */
export function describeHolder(target: Pick<RecordsTarget, 'items' | 'locations' | 'characters'>, id: number, keyOfCharacter: (id: number) => string = String): string {
  const holding = target.items.holding(id)
  if (holding === undefined) return 'nowhere'
  const { holder } = holding
  if (holder.kind === 'location') return `at ${target.locations.get(holder.locationId)?.name ?? holder.locationId}${holder.position === undefined ? '' : ` (${holder.position})`}`
  if (holder.kind === 'item') return `inside ${target.items.get(holder.itemId)?.name ?? holder.itemId}`
  const who = keyOfCharacter(holder.characterId)
  return holder.mode === 'worn' ? `worn by ${who} on the ${holder.slot}` : `carried by ${who}`
}

/** Read the records back from the database, as the edit wrote them. */
/** At most this many of what characters used to believe are shown at once, the latest. */
const MAX_PAST_BELIEFS_SHOWN = 20

export function readRecords(target: Omit<RecordsTarget, 'transaction'> & { lore?: Pick<LoreRepository, 'get'> }, scope: RecordsScope = {}): RecordsView {
  const truncated: NonNullable<RecordsView['truncated']> = {}
  const cap = <T>(key: RecordsSection, rows: readonly T[], limit: number, options: { tail?: boolean; offset?: number } = {}): T[] => {
    const offset = options.offset ?? 0
    const shown = options.tail ? rows.slice(-limit) : rows.slice(offset, offset + limit)
    if (scope.reportTruncation && shown.length < rows.length) truncated[key] = {
      shown: shown.length, total: rows.length, omitted: rows.length - shown.length,
      ...(key === 'knowledge' && offset + shown.length < rows.length ? { next_offset: offset + shown.length } : {}),
    }
    return shown
  }
  const characters = target.characters.list()
  const characterKeys = new Map(characters.map(character => [character.id, characterKey(character)]))
  const factions = target.factions.list()
  const keyOf = (id: CharacterId): string => {
    return characterKeys.get(id) ?? String(id)
  }
  const factionKey = (id: number): string => { const faction = factions.find(entry => entry.id === id); return faction?.sourceId ?? String(id) }
  const socialKey = (kind: 'character' | 'faction', id: number): string => kind === 'character' ? keyOf(id) : factionKey(id)
  const places = new Map(target.locations.list().map(place => [place.id, locationKey(place)]))
  const placeKey = (id: number): string => places.get(id) ?? String(id)
  const where = (id: CharacterId): { location: string | null; position: string } => {
    const placement = target.placements.get('character', id)
    return placement === undefined ? { location: null, position: '' } : { location: placeKey(placement.locationId), position: placement.position }
  }
  const zone = scope.timeZone ?? 'UTC'
  const inScope = (turn: number, round?: number): boolean =>
    scope.rounds === undefined || scope.rounds.some(entry => entry.turn === turn && (round === undefined || entry.round === round))
  const eventsInScope = () => scope.rounds === undefined ? target.events.list()
    : [...new Set(scope.rounds.map(entry => entry.turn))].sort((a, b) => a - b)
        .flatMap(turn => target.events.list({ turn }).filter(event => inScope(event.turn, event.round)))
  const sections: { [K in RecordsSection]: () => RecordsView[K] } = {
    factions: () => factions.map((faction) => {
      const state = target.factionStates.get(faction.id)
      return { faction: factionKey(faction.id), name: faction.name, public_state: state?.publicState ?? '', inner_state: state?.innerState ?? '', values: faction.values, structure: faction.structure, goals: target.factionIntents.list(faction.id).filter(goal => goal.status === 'active' || goal.status === 'paused').map(goal => ({ id: goal.id, name: goal.name, status: goal.status, horizon: goal.horizon, priority: goal.priority, urgency: goal.urgency, plan: goal.plan })), members: target.factionMemberships.ofFaction(faction.id).map(member => ({ character: keyOf(member.characterId), role: member.role, rank: member.rank, status: member.status, public: member.public, commitment: member.commitment })) }
    }),
    faction_relationships: () => target.factionRelationships.list().filter(relation => scope.relationshipsSince === undefined || relation.updatedTurn >= scope.relationshipsSince).map(relation => ({ from_kind: relation.fromKind, from: socialKey(relation.fromKind, relation.fromId), to_kind: relation.toKind, to: socialKey(relation.toKind, relation.toId), label: relation.label, summary: relation.summary, familiarity: relation.familiarity, trust: relation.trust, affinity: relation.affinity, tension: relation.tension, updated_turn: relation.updatedTurn })),
    characters: () => characters.map((character) => {
      const state = target.characterStates.get(character.id)
      return {
        character: characterKey(character),
        name: character.name,
        controlled_by: character.control === 'player' ? 'the player' : 'an agent',
        public_state: state?.publicState ?? '',
        inner_state: state?.innerState ?? '',
        activity: state?.activity ?? '',
        ...where(character.id),
        goals: target.intents.list(character.id).filter(goal => goal.status === 'active' || goal.status === 'paused').map(goal => ({ id: goal.id, type: goal.type, name: goal.name, status: goal.status, horizon: goal.horizon, priority: goal.priority, urgency: goal.urgency, deadline: goal.deadline ?? null, plan: goal.plan })),
      }
    }),
    events: () => eventsInScope().map(event => ({
      id: event.id, turn: event.turn, round: event.round, text: event.text, importance: event.importance, tags: event.tags,
      involves: event.involves.map(keyOf), location: event.locationId === undefined ? null : placeKey(event.locationId), sealed: event.sealed,
      perceived_by: target.events.perceptionsOf(event.id).map(entry => ({ id: entry.id, character: keyOf(entry.characterId), mode: entry.mode, accuracy: entry.accuracy, content: entry.content, gist: entry.gist })),
    })),
    beliefs: () => characters.flatMap(character => target.memories.list(character.id)
      .filter(belief => inScope(belief.turn))
      .map(belief => { const evidence = target.memories.evidenceOf(belief.id); return { id: belief.id, character: characterKey(character), kind: belief.kind, text: belief.text, about: belief.about.map(keyOf), importance: belief.importance, confidence: belief.confidence, evidence_for: evidence.filter(entry => entry.relation === 'supports').map(entry => entry.perceptionId), evidence_against: evidence.filter(entry => entry.relation === 'contradicts').map(entry => entry.perceptionId), turn: belief.turn } })),
    past_beliefs: () => cap('past_beliefs', characters.flatMap(character => target.memories.past(character.id).map(past => ({ character: characterKey(character), text: past.text, how: past.how, formed_turn: past.formedTurn, ended_turn: past.endedTurn ?? null, ...(past.memoryId === undefined ? {} : { belief: past.memoryId }) }))), MAX_PAST_BELIEFS_SHOWN, { tail: true }),
    claims: () => readClaims(target).map(({ claim, verdict }) => ({
      id: claim.id, text: claim.text, by: claim.byCharacterId !== undefined ? keyOf(claim.byCharacterId) : claim.byLabel === '' ? null : claim.byLabel, asserted_in: claim.assertedEventId ?? null,
      status: claim.status, verdict, parts: claim.parts, links: claim.links.map(link => ({ event: link.eventId, as: link.bearing, part: link.part })), turn: claim.createdTurn,
    })),
    claim_questions: () => target.claims.questions(),
    concealments: () => target.events.list().flatMap(event => target.concealment.hiddenFrom(event.id).map(characterId => ({ event: event.id, from: keyOf(characterId) }))),
    groups: () => characters.flatMap(character => { const members = target.groups.members(character.id); return members.length === 0 ? [] : [{ group: characterKey(character), members: members.map(keyOf) }] }),
    open_threads: () => target.threads.list('open').map(thread => ({ id: thread.id, text: thread.text, opened_turn: thread.openedTurn, ...(thread.openedEventId === undefined ? {} : { opened_event: thread.openedEventId }), player_knows: thread.playerKnows })),
    items: () => cap('items', [...target.items.list()].sort((a, b) => Number(b.notable) - Number(a.notable) || a.id - b.id), MAX_ITEMS_SHOWN).map(item => ({
      key: itemKey(item), name: item.name, quantity: item.quantity, quality: item.quality, state: item.container?.state ?? null, hidden: item.hidden, notable: item.notable,
      owner: item.ownerId === undefined ? null : keyOf(item.ownerId), holder: describeHolder(target, item.id, keyOf),
    })),
    variable_defs: () => target.variables.defs().map(def => ({
      key: def.key, name: def.name, description: def.description, update: def.update, kind: def.kind, subject: def.subject, only: def.only, min: def.min ?? null, max: def.max ?? null, options: def.options, default: def.default, visibility: def.visibility, baseline: def.baseline,
    })),
    variables: () => cap('variables', target.variables.all().flatMap((entry) => {
      const def = target.variables.def(entry.variable)
      if (def === undefined || entry.value === def.default) return []
      const key = entry.subject === 'world' ? 'world' : entry.subject === 'character' ? keyOf(entry.subjectId) : entry.subject === 'item' ? (target.items.get(entry.subjectId) === undefined ? String(entry.subjectId) : itemKey(target.items.get(entry.subjectId)!)) : placeKey(entry.subjectId)
      const about = entry.subject === 'world' ? 'the world' : entry.subject === 'character' ? characters.find(character => character.id === entry.subjectId)?.name ?? key : entry.subject === 'item' ? target.items.get(entry.subjectId)?.name ?? key : target.locations.get(entry.subjectId)?.name ?? key
      return [{ variable: def.key, subject: key, about, value: entry.value, described: describeValue(def, entry.value), baseline: entry.baseline ?? null, visibility: def.visibility }]
    }), MAX_VARIABLES_SHOWN),
    engagements: () => cap('engagements', target.engagements.list({ status: 'pending' }), MAX_ENGAGEMENTS_SHOWN).map(engagement => ({
      id: engagement.id, title: engagement.title, at: localIso(engagement.at, zone), until: engagement.until === undefined ? null : localIso(engagement.until, zone),
      location: engagement.locationId === undefined ? null : placeKey(engagement.locationId), participants: engagement.participants.map(keyOf), note: engagement.note,
    })),
    relationships: () => cap('relationships', [...target.relationships.list()].filter(relation => scope.relationshipsSince === undefined || relation.updatedTurn >= scope.relationshipsSince).sort((a, b) => b.updatedTurn - a.updatedTurn || b.id - a.id), MAX_RELATIONSHIPS_SHOWN).map(relation => ({
      from: keyOf(relation.fromId), to: keyOf(relation.toId), label: relation.label, summary: relation.summary,
      familiarity: relation.familiarity, trust: relation.trust, affinity: relation.affinity, tension: relation.tension, updated_turn: relation.updatedTurn,
      ...earlierStates(target, relation.fromId, relation.toId),
    })),
    knowledge: () => {
      let exits: Map<number, ReturnType<typeof target.locations.allExits>[number]> | undefined
      const subjects = new Map<string, string | undefined>()
      const resolveSubject = (kind: string, id: number): string | undefined => {
        const key = `${kind}:${id}`
        if (subjects.has(key)) return subjects.get(key)
        let subject: string | undefined
        if (kind === 'location') {
          subject = places.get(id)
        } else if (kind === 'item') {
          const item = target.items.get(id)
          subject = item === undefined ? undefined : itemKey(item)
        } else if (kind === 'exit') {
          exits ??= new Map(target.locations.allExits().map(exit => [exit.id, exit]))
          const exit = exits.get(id)
          subject = exit === undefined ? undefined : `${placeKey(exit.fromId)} -> ${placeKey(exit.toId)}`
        } else {
          const lore = target.lore?.get(id)
          subject = lore === undefined ? undefined : lore.sourceId ?? String(lore.id)
        }
        subjects.set(key, subject)
        return subject
      }
      const offset = scope.knowledgeOffset ?? 0
      const groups = characters.filter(character => scope.knowledgeCharacter === undefined || characterKey(character) === scope.knowledgeCharacter)
        .map(character => target.knowledge.list(character.id).flatMap(entry => {
          const subject = resolveSubject(entry.subjectKind, entry.subjectId)
          return subject === undefined ? [] : [{ character: characterKey(character), kind: entry.subjectKind, subject, learned_turn: entry.learnedTurn, last_observed_turn: entry.lastObservedTurn ?? null }]
        }))
      const legacy = !scope.reportTruncation || groups.reduce((sum, rows) => sum + rows.length, 0) <= MAX_KNOWLEDGE_SHOWN
      const rows = legacy ? groups.flat() : interleaveKnowledge(groups)
      return cap('knowledge', rows, MAX_KNOWLEDGE_SHOWN, { offset })
    },
  }
  const included = scope.only === undefined ? undefined : new Set<string>(scope.only)
  const view = Object.fromEntries(Object.entries(sections).map(([key, read]) => [key, included === undefined || included.has(key) ? read() : []])) as unknown as RecordsView
  if (Object.keys(truncated).length > 0) view.truncated = truncated
  return view
}

function interleaveKnowledge(groups: RecordsView['knowledge'][]): RecordsView['knowledge'] {
  const rows: RecordsView['knowledge'] = []
  const recency = (entry: RecordsView['knowledge'][number]): number => Math.max(entry.learned_turn, entry.last_observed_turn ?? 0)
  for (const group of groups) group.sort((a, b) => recency(b) - recency(a))
  for (let index = 0, active = groups; active.length > 0; index += 1) {
    active = active.filter(group => index < group.length)
    for (const group of active) rows.push(group[index]!)
  }
  return rows
}

/** The states a profile was in before the present one (the last three), so that "used to trust" can be told apart from "trusts". */
function earlierStates(target: Pick<RecordsTarget, 'relationships'>, fromId: number, toId: number): { before?: { turn: number; label: string; trust: number; affinity: number; event?: number }[] } {
  const history = target.relationships.history(fromId, toId)
  const before = history.slice(0, -1).slice(-3).map(change => ({ turn: change.turn, label: change.label, trust: change.trust, affinity: change.affinity, ...(change.eventId === undefined ? {} : { event: change.eventId }) }))
  return before.length === 0 ? {} : { before }
}
