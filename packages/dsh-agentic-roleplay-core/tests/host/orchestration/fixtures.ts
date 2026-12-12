import { shippedText } from '../../../src/host/prompts/library.ts'
import type { Character, CharacterState, Location } from 'dsh-roleplay-model'
import { createSessionStore, type SessionStore } from '@dsh-agentic-roleplay/state'
import type { CastMember, RoundRecord, TurnStore } from '../../../src/host/orchestration/boundaries.ts'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'
import type { CharacterAction } from '../../../src/host/orchestration/protocol.ts'
import type { RunCharacter } from '../../../src/host/orchestration/turn-engine.ts'
import { agendaFor, passRound, skipAhead, startTurn } from '../../../src/host/clock/passage.ts'
import { fireTriggers, noteStore } from '../../../src/host/triggers/notes.ts'
import { recordActivity } from '../../../src/host/sessions/activity.ts'
import { addToNote, clearNotes, putNote, readNotes } from '../../../src/host/sessions/notes.ts'
import { dueOffScene, markHandled } from '../../../src/host/clock/offscene.ts'
import { readTime, zoneOf } from '../../../src/host/clock/story-clock.ts'

export function member(key: string, name: string, control: Character['control'] = 'agent', state?: Partial<CharacterState>): CastMember {
  const character: Character = {
    id: key.length as Character['id'], sourceId: key, name, aliases: [], kind: 'person', tier: 'principal',
    role: control === 'player' ? 'playable' : 'npc', summary: `${name} summary`, personality: '', background: '', appearance: '',
    speech: { style: '', examples: [] }, control, createdAt: '2026-01-01T00:00:00.000Z',
  }
  return { key, character: { ...character, id: hash(key) as Character['id'] }, ...(state === undefined ? {} : { state: state as CharacterState }) }
}

function hash(key: string): number {
  return [...key].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 7) % 100000
}

export const arthur = member('arthur', 'Arthur', 'player')
export const alice = member('alice', 'Alice')
export const bob = member('bob', 'Bob')
export const carol = member('carol', 'Carol')
export const dan = member('dan', 'Dan')

/** A session store as the state plugin hands it out: with recall that can be ranked by meaning (nothing ranks here). */
export function withRanking(store: SessionStore): TurnStore['story'] {
  return Object.assign(Object.create(store) as SessionStore, { recallRanked: (query: Parameters<SessionStore['recall']>[0]) => Promise.resolve(store.recall(query)) })
}

export interface FakeStore extends TurnStore {
  commits: { character: number; patch: Record<string, unknown>; move?: unknown; items?: unknown; hold?: unknown }[][]
  /** Who is asleep now, by character id, and until when. */
  sleeping: Map<number, { until: number }>
  /** What the item check says is wrong, when something is. */
  itemsRefused?: string[]
  /** How many turns were counted as played. */
  completed: number
  /** What the chat's settings allow; change it to change the settings the engine reads. */
  maxRounds: number
  /** The most character runs the fake settings allow at once. */
  characterConcurrency: number
  /** The rounds whose records are not written yet. */
  queue: RoundRecord[]
  /** The session behind the store, to set up and read what the store does not offer. */
  session: SessionStore
  /** What the store reported as a problem, for example a trigger that could not fire. */
  problems: string[]
  /** What is not allowed in the story. */
  ruled: string[]
  /** The wall clock the story's time follows when it is asked to, in UTC milliseconds. */
  wall: number
}

export function fakeStore(cast: CastMember[], maxRounds = 3): FakeStore {
  const commits: FakeStore['commits'] = []
  const session = createSessionStore(':memory:', { id: 'fake', name: 'Fake', world: { id: 'w', name: 'W' } })
  const store: FakeStore = {
    wall: Date.UTC(2026, 0, 1, 9),
    ruled: [],
    problems: [],
    session,
    commits,
    sleeping: new Map(),
    completed: 0,
    maxRounds,
    characterConcurrency: 1,
    cast: () => cast,
    rules: () => store.ruled,
    text: (id, variables) => shippedText(id, 'en', variables),
    settings: () => ({ ...DEFAULT_SETTINGS, maxRounds: store.maxRounds, characterConcurrency: store.characterConcurrency, suggestions: { count: 0 }, preview: { enabled: false } }),
    time: turn => readTime(session, store.settings().clock, turn, store.wall),
    beginTurn: turn => startTurn(session, store.settings().clock, turn, store.wall),
    endRound: (turn, round, stated, minimum) => passRound(session, store.settings().clock, turn, round, store.wall, stated, minimum),
    skipTime: (turn, round, request) => skipAhead(session, store.settings().clock, turn, round, store.wall, request),
    checkVariableChanges: () => [],
    changeVariables: () => [],
    trackedFor: () => ({ self: '', others: [] }),
    tracked: () => [],
    dueOffScene: turn => dueOffScene(session, zoneOf(store.settings().clock), readTime(session, store.settings().clock, turn, store.wall).now),
    markHandled: (keys) => { markHandled(session, keys) },
    runTriggers: (turn, round) => fireTriggers(session, { settings: store.settings(), turn, round, now: readTime(session, store.settings().clock, turn, store.wall).now, zone: zoneOf(store.settings().clock), problem: (message) => { store.problems.push(message) } }),
    ...noteStore(session, () => store.settings(), turn => { const { now, zone } = readTime(session, store.settings().clock, turn, store.wall); return { now, zone } }),
    putNote: (note) => { putNote(session, note) },
    addNote: (kind, turn, lines) => { addToNote(session, kind, turn, lines) },
    recordActivity: (entry) => { recordActivity(session, entry) },
    notes: () => readNotes(session),
    clearNotes: () => { clearNotes(session) },
    asleep: (_turn, characterId) => store.sleeping.get(characterId),
    sleepers: () => [...store.sleeping].flatMap(([id, entry]) => { const found = cast.find(candidate => candidate.character.id === id); return found === undefined ? [] : [{ key: found.key, name: found.character.name, until: entry.until }] }),
    agenda: (turn, characterId) => agendaFor(session, store.settings().clock, turn, () => store.wall, characterId),
    commit: (updates) => {
      commits.push(updates.map(update => ({ character: update.character as number, patch: { ...update.patch }, ...(update.move === undefined ? {} : { move: update.move }), ...(update.items === undefined ? {} : { items: update.items }), ...(update.hold === undefined ? {} : { hold: update.hold }) })))
      return updates.map(() => [])
    },
    checkItemChanges: entries => (store.itemsRefused === undefined ? { ok: true, effects: entries.map(() => []) } : { ok: false, problems: store.itemsRefused }),
    carried: () => [],
    knowledge: () => ({ characters: [], factions: [], locations: [], items: [], routes: [], lore: [], secrets: [] }),
    affiliations: () => [],
    itemsAt: () => [],
    completeTurn: () => { store.completed += 1 },
    queueCommit: (record) => { store.queue = [...store.queue.filter(entry => entry.turn !== record.turn || entry.round !== record.round), record] },
    pendingCommits: () => [...store.queue],
    completeCommits: (rounds) => { store.queue = store.queue.filter(entry => !rounds.some(round => round.turn === entry.turn && round.round === entry.round)) },
    story: withRanking(session),
    checkMove: () => ({ ok: false, problems: ['this story has no places'] }),
    place: () => undefined,
    queryVector: () => Promise.resolve(undefined),
    queue: [],
  }
  return store
}

/** Answers each character from a table, and records every request it receives. */
export function scriptedRunner(answers: Record<string, CharacterAction | CharacterAction[] | Error>) {
  const requests: Parameters<RunCharacter>[0][] = []
  const run: RunCharacter = (request) => {
    requests.push(request)
    const answer = answers[request.member.key]
    if (answer === undefined) return Promise.reject(new Error(`no answer scripted for ${request.member.key}`))
    if (answer instanceof Error) return Promise.reject(answer)
    if (Array.isArray(answer)) {
      const next = answer.shift()
      return next === undefined ? Promise.reject(new Error('answers exhausted')) : Promise.resolve(next)
    }
    return Promise.resolve(answer)
  }
  return { run, requests }
}

export function location(id: number, name: string, extra: Partial<Location> = {}): Location {
  return { id, sourceId: name.toLowerCase().replaceAll(' ', '-'), name, description: `${name} description.`, features: [], createdAt: '2026-01-01T00:00:00.000Z', ...extra }
}

/** A cast member standing in a place. */
export function placed(base: CastMember, where: Location, position = ''): CastMember {
  return { ...base, place: { location: where, position } }
}
