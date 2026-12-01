import { ENGAGEMENT_GRACE, MINUTE, agendaAt, nextOccurrence, occurrenceAt, type Session } from '@dsh-agentic-roleplay/state'
import { defineCodec, isFiniteNumber, isInteger, isRecord, numberArray, readMetadata, stringArray, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'
import type { RoutineWindow } from 'dsh-roleplay-model'

type AgendaSession = Pick<Session, 'characters' | 'characterStates' | 'placements' | 'locations' | 'routines' | 'engagements' | 'intents' | 'metadata' | 'move' | 'planMove' | 'transaction' | 'consolidation'>

const CURSOR = 'agenda.cursor'
const ASKED = 'agenda.asked'
const BARE = 'agenda.bare'
/** Characters on their way to the place their day has them at, by character id: they get there when the way has taken as long as it takes. */
const TRAVEL = 'agenda.travel'
/** The characters whose day changed since the autonomy last looked, by key: what makes a character likelier to write to the player (work is over, it woke up). */
const SHIFTED = 'agenda.shifted'
interface Journey { windowId: number; startsAt: number; arriveAt: number }
/** Characters whose day has given way to what the story made of them, by character id: the routine does not pull them until `until`, when they rejoin it. */
const HOLDS = 'agenda.holds'
interface Hold {
  since: number
  until: number
  /** The hold ends when the player's character is with the character again, once they have been apart: `apart` is set the first time catch-up finds them apart. */
  untilPlayer?: { apart: boolean }
}

const isJourney = (value: unknown): value is Journey =>
  isRecord(value) && isInteger(value.windowId) && isFiniteNumber(value.startsAt) && isFiniteNumber(value.arriveAt)

const isHold = (value: unknown): value is Hold =>
  isRecord(value)
  && isFiniteNumber(value.since)
  && isFiniteNumber(value.until)
  && (value.untilPlayer === undefined || (isRecord(value.untilPlayer) && typeof value.untilPlayer.apart === 'boolean'))

const CURSOR_CODEC = defineCodec<number>(CURSOR, value => (isFiniteNumber(value) ? value : undefined))
const ASKED_CODEC = defineCodec<number[]>(ASKED, value => numberArray(value))
const BARE_CODEC = defineCodec<number[]>(BARE, value => numberArray(value))
const SHIFTED_CODEC = defineCodec<string[]>(SHIFTED, value => stringArray(value))

const TRAVEL_CODEC: MetadataCodec<Record<string, Journey>> = defineCodec(TRAVEL, (value) => {
  if (!isRecord(value)) return undefined
  const kept: Record<string, Journey> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isJourney(entry)) kept[key] = { windowId: entry.windowId, startsAt: entry.startsAt, arriveAt: entry.arriveAt }
  }
  return kept
})

const HOLDS_CODEC: MetadataCodec<Record<string, Hold>> = defineCodec(HOLDS, (value) => {
  if (!isRecord(value)) return undefined
  const kept: Record<string, Hold> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!isHold(entry)) continue
    kept[key] = { since: entry.since, until: entry.until, ...(entry.untilPlayer === undefined ? {} : { untilPlayer: { apart: entry.untilPlayer.apart } }) }
  }
  return kept
})
/** The longest a character stays where the story left it waiting for the player. */
const PLAYER_HOLD_CAP = 24 * 60 * MINUTE
/** How long a character that no window bounds is held when nothing says. */
const DEFAULT_HOLD = 60 * MINUTE
/** At most this many characters are asked to be given a day at a time, so that it never floods the world author. */
const MAX_ASKED = 3

/** A character that went somewhere because its day says so. */
export interface RoutineMove {
  character: string
  name: string
  /** The name of the place it is now at. */
  to: string
  activity: string
}

/** How far ahead the characters are told about what comes next in their day. */
const NEXT_HORIZON = 4 * 60 * MINUTE
/** What a character is shown of its own agenda at most. */
const SHOWN_ENGAGEMENTS = 4
const SHOWN_GOALS = 3

/** A character's own agenda as it is told to it. */
export interface AgendaView {
  zone: string
  /** What its day has it doing now, and until when. */
  now?: { activity: string; place?: string; until: number; interruptible: boolean; sleep?: boolean }
  /** Set while the story has taken it off its day (it was woken, led elsewhere): its day picks up again then. */
  offDay?: { until: number }
  /** What its day has it doing next. */
  next?: { activity: string; place?: string; at: number }
  engagements: { title: string; at: number; place?: string; with: string[]; overdue: boolean }[]
  goals: { name: string; type: string; description: string; plan: string[]; deadline?: number; overdue: boolean }[]
}

const readHolds = (session: Pick<AgendaSession, 'metadata'>): Record<string, Hold> => readMetadata(session.metadata, HOLDS_CODEC) ?? {}

/** Whether the story has taken a character off its day for now. */
export function isHeld(session: Pick<AgendaSession, 'metadata'>, characterId: number, now: number): boolean {
  const hold = readHolds(session)[characterId]
  return hold !== undefined && now < hold.until
}

/**
 * Take a character off its day: what the story made of it (it was led elsewhere, woken, sent on an errand) outranks the routine. The routine does not pull it back before
 * `minutes` are over, or when that is not said before its day next changes, and it takes its day up again then.
 */
export function holdCharacter(session: AgendaSession, characterId: number, zone: string, now: number, minutes?: number, untilPlayer = false): number {
  const windows = session.routines.list(characterId)
  const current = occurrenceAt(windows, now, zone)
  const next = current === undefined ? nextOccurrence(windows, now, zone, 24 * 60 * MINUTE) : undefined
  const until = untilPlayer ? now + PLAYER_HOLD_CAP : minutes !== undefined ? now + minutes * MINUTE : current?.endsAt ?? next?.startsAt ?? now + DEFAULT_HOLD
  const holds = readHolds(session)
  const kept = holds[characterId]
  const live = kept !== undefined && now < kept.until
  const end = Math.max(until, live ? kept.until : -Infinity, now + MINUTE)
  const waiting = untilPlayer || (live && kept.untilPlayer !== undefined)
  holds[characterId] = { since: live ? kept.since : now, until: end, ...(waiting ? { untilPlayer: live && kept.untilPlayer !== undefined ? kept.untilPlayer : { apart: false } } : {}) }
  writeMetadata(session.metadata, HOLDS_CODEC, holds)
  const journeys = readMetadata(session.metadata, TRAVEL_CODEC) ?? {}
  if (String(characterId) in journeys) {
    const { [String(characterId)]: _gone, ...rest } = journeys
    writeMetadata(session.metadata, TRAVEL_CODEC, rest)
  }
  return end
}

/** Whether a character is asleep now: its day has it asleep, in the place it sleeps in, and nothing has woken it. The player's character is never asleep: it is the player's. */
export function sleepingNow(session: AgendaSession, characterId: number, zone: string, now: number): { until: number } | undefined {
  const character = session.characters.get(characterId)
  if (character === undefined || character.control === 'player' || isHeld(session, characterId, now)) return undefined
  const current = occurrenceAt(session.routines.list(characterId), now, zone)
  if (current?.window.sleep !== true) return undefined
  const here = session.placements.get('character', characterId)
  if (current.window.locationId !== undefined && here?.locationId !== current.window.locationId) return undefined
  return { until: current.endsAt }
}

/** Everyone asleep now. */
export function sleepersNow(session: AgendaSession, zone: string, now: number): { character: number; key: string; name: string; aliases: readonly string[]; until: number }[] {
  return session.characters.list().flatMap((character) => {
    const asleep = sleepingNow(session, character.id, zone, now)
    return asleep === undefined ? [] : [{ character: character.id, key: keyOfCharacter(character), name: character.name, aliases: character.aliases, until: asleep.until }]
  })
}

const keyOfCharacter = (character: { id: number; sourceId?: string }): string => character.sourceId ?? String(character.id)

/**
 * Bring the days of the characters up to the story's time: those who are not in the player's scene go where their
 * routine has them now, and take up what it has them doing, when the window they are in has changed since the last
 * time. Characters in the scene stay: the game master is told what their day expects of them instead. It costs
 * nothing but a look at each character's windows, however long the story was skipped.
 */
export function catchUpRoutines(session: AgendaSession, zone: string, now: number, turn: number, ask: boolean): RoutineMove[] {
  return session.transaction(() => {
    const cursor = readMetadata(session.metadata, CURSOR_CODEC)
    if (cursor === now) return []
    const player = session.characters.list().find(character => character.control === 'player')
    const playerPlace = player === undefined ? undefined : session.placements.get('character', player.id)?.locationId
    const moves: RoutineMove[] = []
    const shifted = new Set<string>()
    const journeys: Record<string, Journey> = { ...(readMetadata(session.metadata, TRAVEL_CODEC) ?? {}) }
    const arrive = (character: { id: number; sourceId?: string; name: string }, target: RoutineWindow): void => {
      if (cursor !== undefined) shifted.add(keyOfCharacter(character))
      if (target.locationId !== undefined) {
        session.move(character.id, { to: target.locationId, ignoreExits: true, ...(target.position === undefined ? {} : { position: target.position }), ...(target.featureKey === undefined ? {} : { featureKey: target.featureKey }) })
        moves.push({ character: keyOfCharacter(character), name: character.name, to: session.locations.get(target.locationId)?.name ?? String(target.locationId), activity: target.activity })
      }
      if (session.characterStates.get(character.id)?.activity !== target.activity) session.characterStates.update(character.id, { activity: target.activity })
    }
    const holds = readHolds(session)
    const alreadyAsked = new Set(readMetadata(session.metadata, ASKED_CODEC) ?? [])
    // a character that had no day at the last look and has one now takes up the window it is in, instead of waiting for the next change of window
    const bareBefore = new Set(readMetadata(session.metadata, BARE_CODEC) ?? [])
    const bare: number[] = []
    const asked: number[] = []
    for (const character of session.characters.list()) {
      if (character.control === 'player') continue
      const characterId = character.id
      const window = session.routines.list(characterId)
      const here = session.placements.get('character', characterId)
      const away = playerPlace === undefined || here?.locationId !== playerPlace
      // Someone who matters and has been away while time passed is given a day by the world author, once.
      if (window.length === 0) {
        bare.push(characterId)
        if (ask && playerPlace !== undefined && away && cursor !== undefined && asked.length < MAX_ASKED && character.kind === 'person' && character.tier !== 'background' && !alreadyAsked.has(characterId)) {
          session.consolidation.enqueue({ kind: 'character', subjectId: characterId, note: 'has no routine: give it a day (routines), as far as its role and the story imply', turn })
          asked.push(characterId)
        }
        continue
      }
      const held = holds[characterId]
      let rejoin = false
      if (held !== undefined) {
        if (held.untilPlayer !== undefined && now < held.until) {
          if (away) held.untilPlayer.apart = true
          else if (held.untilPlayer.apart) delete holds[characterId]
          continue
        }
        if (now < held.until) continue
        delete holds[characterId]
        rejoin = true
      }
      if (!away) continue
      const current = occurrenceAt(window, now, zone)
      const journey = journeys[characterId]
      if (journey !== undefined) {
        const same = current !== undefined && current.window.id === journey.windowId && current.startsAt === journey.startsAt
        if (same && now < journey.arriveAt) continue
        delete journeys[characterId]
        if (same) { arrive(character, current.window); continue }
      }
      if (current === undefined) continue
      const before = cursor === undefined || bareBefore.has(characterId) ? undefined : occurrenceAt(window, cursor, zone)
      if (!rejoin && before !== undefined && before.window.id === current.window.id && before.startsAt === current.startsAt) continue
      const target = current.window
      const goesTo = target.locationId !== undefined && (here?.locationId !== target.locationId || (target.position !== undefined && here.position !== target.position))
      if (goesTo) {
        // Time to walk: a character whose window began less than the way takes ago is still on the way, by the ways that are open; with no timed way it arrives at once.
        const way = here?.locationId === target.locationId ? undefined : session.planMove(characterId, { to: target.locationId! })
        const seconds = way?.ok === true ? way.plan.travelSeconds : undefined
        if (seconds !== undefined && current.startsAt + seconds * 1000 > now) {
          journeys[characterId] = { windowId: target.id, startsAt: current.startsAt, arriveAt: current.startsAt + seconds * 1000 }
          const destination = session.locations.get(target.locationId!)?.name ?? String(target.locationId)
          const text = `on the way to ${destination}, for "${target.activity}"`
          if (session.characterStates.get(characterId)?.activity !== text) session.characterStates.update(characterId, { activity: text })
          continue
        }
        arrive(character, target)
      } else {
        if (cursor !== undefined) shifted.add(keyOfCharacter(character))
        if (session.characterStates.get(characterId)?.activity !== target.activity) session.characterStates.update(characterId, { activity: target.activity })
      }
    }
    writeMetadata(session.metadata, BARE_CODEC, bare)
    writeMetadata(session.metadata, CURSOR_CODEC, now)
    writeMetadata(session.metadata, TRAVEL_CODEC, journeys)
    writeMetadata(session.metadata, HOLDS_CODEC, holds)
    if (shifted.size > 0) {
      const before = readMetadata(session.metadata, SHIFTED_CODEC) ?? []
      writeMetadata(session.metadata, SHIFTED_CODEC, [...new Set([...before, ...shifted])])
    }
    if (asked.length > 0) writeMetadata(session.metadata, ASKED_CODEC, [...alreadyAsked, ...asked])
    return moves
  })
}

/** The characters whose day changed since this was last asked, by key; asking forgets them. */
export function takeShifts(session: Pick<AgendaSession, 'metadata'>): string[] {
  const keys = readMetadata(session.metadata, SHIFTED_CODEC) ?? []
  if (keys.length > 0) writeMetadata(session.metadata, SHIFTED_CODEC, [])
  return keys
}

/** A character's agenda at an instant, with places by name and others by name. */
export function agendaView(session: AgendaSession, characterId: number, zone: string, now: number, scheduled = true): AgendaView {
  const agenda = agendaAt(session, characterId, now, zone, { horizon: NEXT_HORIZON, engagements: SHOWN_ENGAGEMENTS, goals: SHOWN_GOALS })
  const hold = scheduled ? readHolds(session)[characterId] : undefined
  const held = hold !== undefined && now < hold.until
  const dayless = !scheduled || session.characters.get(characterId)?.control === 'player'
  const place = (id: number | undefined): string | undefined => (id === undefined ? undefined : session.locations.get(id)?.name)
  const names = (ids: readonly number[]): string[] => ids.filter(id => id !== characterId).map(id => session.characters.get(id)?.name ?? String(id))
  return {
    zone,
    ...(agenda.now === undefined || held || dayless ? {} : { now: { activity: agenda.now.window.activity, ...(place(agenda.now.window.locationId) === undefined ? {} : { place: place(agenda.now.window.locationId)! }), until: agenda.now.endsAt, interruptible: agenda.now.window.interruptible, ...(agenda.now.window.sleep === true ? { sleep: true } : {}) } }),
    ...(held ? { offDay: { until: hold.until } } : {}),
    ...(agenda.next === undefined || dayless ? {} : { next: { activity: agenda.next.window.activity, ...(place(agenda.next.window.locationId) === undefined ? {} : { place: place(agenda.next.window.locationId)! }), at: agenda.next.startsAt } }),
    engagements: agenda.engagements.map(({ engagement, overdue }) => ({ title: engagement.title, at: engagement.at, ...(place(engagement.locationId) === undefined ? {} : { place: place(engagement.locationId)! }), with: names(engagement.participants), overdue })),
    goals: agenda.goals.map(({ intent, deadlineAt, overdue }) => ({ name: intent.name, type: intent.type, description: intent.description, plan: intent.plan.slice(0, 3), ...(deadlineAt === undefined ? {} : { deadline: deadlineAt }), overdue })),
  }
}

/** What the game master is told of the days of the characters at the start of a turn. */
export interface SceneAgenda {
  zone: string
  /** Who went where, by their routines, since the last time. */
  moved: RoutineMove[]
  /** Characters with the player's character whose day expects them elsewhere, or soon will. */
  here: { name: string; note: string }[]
  /** Who is asleep now, anywhere: they take no part in the story unless what the player does wakes them. */
  asleep: { key: string; name: string; until: number; /** How many things were left for them, to answer once they are awake. */ waiting?: number }[]
  /** Commitments due soon or overdue, whoever they are of. */
  engagements: { title: string; at: number; place?: string; with: string[]; overdue: boolean }[]
}

/** How soon ahead the game master is told of a window ending or a commitment falling due. */
const SOON = 30 * MINUTE
const MAX_NOTES = 6
/** An engagement that has been overdue for longer than this is not worth the game master's attention every turn. */
const STALE = 24 * 60 * MINUTE

export function sceneAgenda(session: AgendaSession, zone: string, now: number, moved: RoutineMove[], scheduled = true): SceneAgenda {
  const player = session.characters.list().find(character => character.control === 'player')
  const playerPlace = player === undefined ? undefined : session.placements.get('character', player.id)?.locationId
  const withPlayer = new Set(session.characters.list().filter(character => playerPlace !== undefined && session.placements.get('character', character.id)?.locationId === playerPlace && character.control !== 'player').map(character => character.id))
  const here: SceneAgenda['here'] = []
  for (const characterId of scheduled ? withPlayer : []) {
    if (isHeld(session, characterId, now)) continue
    const windows = session.routines.list(characterId)
    const current = occurrenceAt(windows, now, zone)
    const upcoming = nextOccurrence(windows, now, zone, SOON)
    const name = session.characters.get(characterId)?.name ?? String(characterId)
    const place = current?.window.locationId === undefined ? undefined : session.locations.get(current.window.locationId)
    if (current !== undefined && current.window.locationId !== undefined && current.window.locationId !== playerPlace) here.push({ name, note: `its day says "${current.window.activity}"${place === undefined ? '' : ` at ${place.name}`} now, yet it is here` })
    else if (current !== undefined && current.endsAt - now <= SOON) here.push({ name, note: `"${current.window.activity}" is due to end soon` })
    else if (current === undefined && upcoming !== undefined) here.push({ name, note: `"${upcoming.window.activity}" begins soon${upcoming.window.locationId === undefined ? '' : ` at ${session.locations.get(upcoming.window.locationId)?.name ?? ''}`}` })
  }
  const engagements = session.engagements.list({ status: 'pending', to: now + SOON })
    .filter(engagement => now - (engagement.until ?? engagement.at) < STALE)
    .slice(0, MAX_NOTES)
    .map(engagement => ({
      title: engagement.title, at: engagement.at,
      ...(engagement.locationId === undefined ? {} : { place: session.locations.get(engagement.locationId)?.name ?? '' }),
      with: engagement.participants.map(id => session.characters.get(id)?.name ?? String(id)),
      overdue: now > (engagement.until ?? engagement.at + ENGAGEMENT_GRACE),
    }))
  const asleep = scheduled ? sleepersNow(session, zone, now).map(({ key, name, until }) => ({ key, name, until })) : []
  return { zone, moved, here: here.slice(0, MAX_NOTES), asleep, engagements }
}
