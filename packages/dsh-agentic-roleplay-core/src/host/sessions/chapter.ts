import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isSessionId, describeInstant, sessionDatabase, sessionFolder, type RoleplayState, type Session } from '@dsh-agentic-roleplay/state'
import { languageOf, translator } from 'dsh-roleplay-model'
import { chatSessionId } from '../../shared/chat.ts'
import type { NarrationSegment } from '../../shared/narration.ts'
import { MAX_NAME_LENGTH } from './start-session.ts'
import { InvalidStartError, SessionArchivedError, SessionNotFoundError } from './errors.ts'
import { readSettings } from './settings.ts'
import { readStatus } from './status.ts'
import { readChapter, writeChapter, writeOpening } from '../agent/history.ts'
import { openingEvents } from '../agent/opening.ts'
import { inheritImages } from '../images/storage.ts'
import { inheritPacks } from '../interface/packs.ts'
import { inheritPreset } from '../presets/apply.ts'
import { inheritPrompts } from '../prompts/library.ts'
import { inheritWorkflows } from '../images/workflows.ts'
import { readTimeline } from '../timeline/file.ts'
import type { AgentSessions } from '../agent/agent-sessions.ts'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'

/** How many of the player's own perceptions "Previously" tells, the latest ones. */
export const PREVIOUSLY_EVENTS = 12

/** The per-turn working state of a story, which belongs to the turns it was played in and not to what the story is. */
const WORKING_KEYS = ['activity', 'notes', 'usage', 'trace', 'autonomy', 'autonomy.look', 'roleplay.plan', 'doctor.undo'] as const

export type ChapterSession = Pick<Session, 'characters' | 'events' | 'threads' | 'clock' | 'metadata' | 'pendingCommits' | 'triggers' | 'transaction'>

export interface ChapterDeps {
  state: Pick<RoleplayState, 'fork' | 'openSession' | 'deleteSession' | 'snapshots' | 'readSnapshot'>
  agent: Pick<AgentSessions, 'ensure' | 'retire'>
  sessionsDir: () => string
  /** Whether a turn of the story is being played. */
  playing: (chat: string) => boolean
  /** Waits for what the story's last turn left to do in the background (the records of its rounds). */
  quiesce: (chat: string) => Promise<unknown>
  /** The DSH service a detached session reads states and forks through; without it only logs with no such state can be made. */
  sessionData?: SessionDataService | undefined
  now?: () => number
}

/** What of the old story a chapter brings. People, relationships, things, places, lore, plots and settings always come. */
export interface ChapterCarry {
  /** What happened and what each character took in of it, their beliefs, what was claimed, and the summaries: without it the characters start the chapter with no past. */
  memory?: boolean
  /** Where everyone is and what time it is: without it they are where and when the old story began. */
  positions?: boolean
  /** The tracked values (a feeling goes back to the character's temperament). */
  values?: boolean
  /** The threads the story had open or settled. */
  threads?: boolean
}

export interface ChapterRequest {
  /** The story the new one continues. */
  from: string
  name?: string
  /** A playable character of the story to play instead of the one it was played with, by id in the story's files. */
  playerCharacterId?: string
  /** What the new story brings of the old; everything unless said otherwise. */
  carry?: ChapterCarry
  /** The opening as the person wrote it; without it, "Previously" is made from what the player's character took in. */
  opening?: string
}

export interface ChapterPreview {
  name: string
  opening: string
  /** What the player's character took in that "Previously" tells, and the open matters it knows of. */
  perceptions: number
  threads: number
  /** The characters of the story that can be played, and which one is. */
  players: { id: string; name: string; current: boolean }[]
}

/**
 * What a story continued in a new chapter opens with, from the player's own side only: the latest things the player's character took in, in its own
 * version of each, the matters it knows are open, and the time. Nothing it did not perceive or was kept from can be in it.
 */
export function previouslyOf(session: Pick<Session, 'characters' | 'events' | 'threads' | 'clock'>, language: 'en' | 'zh', zone: string): { text: string; perceptions: number; threads: number; lines: string[]; time?: string } {
  const tr = translator(language)
  const player = session.characters.list().find(character => character.control === 'player')
  const seen = player === undefined ? [] : session.events.perceivedBy(player.id)
    .sort((a, b) => a.event.turn - b.event.turn || a.event.id - b.event.id)
    .slice(-PREVIOUSLY_EVENTS)
    .map(({ perception }) => (perception.content.trim() === '' ? perception.gist : perception.content).trim())
    .filter(text => text !== '')
  const open = session.threads.list('open').filter(thread => thread.playerKnows)
  const lines: string[] = []
  if (seen.length > 0) lines.push(tr('Previously'), ...seen.map(text => `- ${text}`))
  if (open.length > 0) lines.push('', tr('Still open'), ...open.map(thread => `- ${thread.text}`))
  const now = session.clock.get()?.now
  const time = now === undefined ? undefined : tr('It is now {time}.', { time: describeInstant(now, zone, language) })
  const told = [...seen, ...open.map(thread => thread.text)]
  if (time !== undefined) lines.push('', time)
  return { text: lines.join('\n').trim() === '' ? tr('The story goes on.') : lines.join('\n').trim(), perceptions: seen.length, threads: open.length, lines: told, ...time === undefined ? {} : { time } }
}

/** The name of the next chapter: the story's name with its trailing "(n)" counted up, or "(2)" added. */
const nameOf = (name: string): string => {
  const counted = /^(.*) \((\d+)\)$/.exec(name.trimEnd())
  const base = counted === null ? name.trimEnd() : counted[1]!
  return `${[...base].slice(0, MAX_NAME_LENGTH - 10).join('').trimEnd()} (${counted === null ? 2 : Number(counted[2]) + 1})`
}

export function check(deps: Pick<ChapterDeps, 'sessionsDir'>, id: string): string {
  const directory = deps.sessionsDir()
  if (!isSessionId(id) || !existsSync(sessionDatabase(directory, id))) throw new SessionNotFoundError(`no session "${id}"`)
  if (readStatus(sessionFolder(directory, id)).archivedAt !== undefined) throw new SessionArchivedError(`the session "${id}" is put away: bring it back first`)
  return directory
}

export const languageAndZone = (folder: string): { language: 'en' | 'zh'; zone: string } => {
  const settings = readSettings(folder)
  return { language: languageOf(settings.prompts.language), zone: settings.clock.timeZone === '' ? 'UTC' : settings.clock.timeZone }
}

/** What a chapter of a story would open with and carry, to show before it is made. @throws {SessionNotFoundError} @throws {SessionArchivedError} */
export function previewChapter(deps: ChapterDeps, id: string): ChapterPreview {
  const directory = check(deps, id)
  const folder = sessionFolder(directory, id)
  const session = deps.state.openSession(directory, id)
  const { language, zone } = languageAndZone(folder)
  const made = previouslyOf(session, language, zone)
  const players = session.characters.list().flatMap(character => (character.role === 'playable' && character.sourceId !== undefined ? [{ id: character.sourceId, name: character.name, current: character.control === 'player' }] : []))
  return { name: nameOf(session.metadata.get().name), opening: made.text, perceptions: made.perceptions, threads: made.threads, players }
}

/** The highest turn the story's chat has used, withdrawn turns included: the opening of its chapter comes after it. */
export const lastTurnOf = (folder: string): number => readTimeline(folder).nodes.reduce((last, node) => Math.max(last, node.turn), readChapter(folder)?.openingTurn ?? 1)

/**
 * Make a new story that continues one: a copy of its records as they stand, the settings, prompts and packs it was played with, a new chat that
 * opens after the last turn the old one used, and no turns of its own yet. The story it continues is not changed.
 * @throws {SessionNotFoundError} @throws {SessionArchivedError}
 * @throws {InvalidStartError} when a turn is being played, the character cannot be played or the name is not acceptable.
 * @throws {AgentUnavailableError} when the chat cannot be made; nothing is left behind.
 */
export async function startChapter(deps: ChapterDeps, request: ChapterRequest): Promise<{ id: string; chatSessionId: string; name: string }> {
  const directory = check(deps, request.from)
  const chat = chatSessionId(request.from)
  if (deps.playing(chat)) throw new InvalidStartError('a turn is being played: continue the story when it is over')
  await deps.quiesce(chat)
  const from = sessionFolder(directory, request.from)
  const old = deps.state.openSession(directory, request.from)
  const name = (request.name ?? nameOf(old.metadata.get().name)).trim()
  if (name === '' || [...name].length > MAX_NAME_LENGTH) throw new InvalidStartError(`the name must be 1 to ${MAX_NAME_LENGTH} characters`)
  const { language, zone } = languageAndZone(from)
  const openingTurn = lastTurnOf(from) + 1
  const text = request.opening !== undefined && request.opening.trim() !== '' ? request.opening.trim() : previouslyOf(old, language, zone).text
  const opening: NarrationSegment[] = [{ type: 'narration', text }]
  const id = randomUUID()
  deps.state.fork(directory, request.from, id, { live: true }, { name, keep: [] })
  const folder = sessionFolder(directory, id)
  try {
    const story = deps.state.openSession(directory, id)
    story.transaction(() => {
      story.pendingCommits.complete(story.pendingCommits.list().map(({ turn, round }) => ({ turn, round })))
      for (const note of story.triggers.notes({ status: 'pending' })) story.triggers.resolveNote(note.id, 'lapsed')
      for (const key of WORKING_KEYS) story.metadata.deleteValue(key)
      const carry = request.carry ?? {}
      story.forget({ memory: carry.memory === false, values: carry.values === false, threads: carry.threads === false })
      if (request.playerCharacterId !== undefined) {
        const chosen = story.characters.getBySourceId(request.playerCharacterId)
        if (chosen === undefined || chosen.role !== 'playable') throw new InvalidStartError(`"${request.playerCharacterId}" is not a character of this story that can be played`)
        for (const character of story.characters.list()) if (character.control === 'player' && character.id !== chosen.id) story.characters.setControl(character.id, 'agent')
        story.characters.setControl(chosen.id, 'player')
      }
    })
    if (request.carry?.positions === false) backToStart(deps, directory, request.from, deps.state.openSession(directory, id), openingTurn)
    await inheritImages(from, folder, [])
    inheritPrompts(from, folder)
    inheritPreset(from, folder)
    inheritPacks(from, folder)
    inheritWorkflows(from, folder)
    writeOpening(folder, opening)
    writeChapter(folder, { openingTurn, from: { id: request.from, name: old.metadata.get().name }, createdAt: new Date((deps.now ?? Date.now)()).toISOString() })
    const chatId = await deps.agent.ensure(id, name, opening, openingEvents(opening, openingTurn, deps.sessionData))
    return { id, chatSessionId: chatId, name }
  } catch (error) {
    // Whatever went wrong, nothing of the new story is left behind: the folder and the chat are made again from the old story alone.
    deps.state.deleteSession(directory, id)
    await deps.agent.retire(id).catch(() => undefined)
    throw error
  }
}

const START = 'start'

/**
 * Put everyone where they were, and the clock where it was, when the story began: the state the old story kept before its first turn. A story never played
 * has not moved, so there is nothing to undo.
 */
function backToStart(deps: Pick<ChapterDeps, 'state'>, directory: string, from: string, story: Pick<Session, 'characters' | 'locations' | 'placements' | 'clock'>, turn: number): void {
  if (!deps.state.snapshots(directory, from).includes(START)) return
  const began = deps.state.readSnapshot(directory, from, START, (earlier) => ({
    places: earlier.characters.list().flatMap((character) => {
      if (character.sourceId === undefined) return []
      const placement = earlier.placements.get('character', character.id)
      const place = placement === undefined ? undefined : earlier.locations.get(placement.locationId)
      return placement === undefined || place?.sourceId === undefined ? [] : [{ character: character.sourceId, place: place.sourceId, position: placement.position, ...placement.featureKey === undefined ? {} : { feature: placement.featureKey } }]
    }),
    clock: earlier.clock.get(),
  }))
  story.characters.list().forEach((character) => {
    if (character.sourceId === undefined) return
    const was = began.places.find(entry => entry.character === character.sourceId)
    const place = was === undefined ? undefined : story.locations.getBySourceId(was.place)
    if (was !== undefined && place !== undefined) story.placements.place('character', character.id, { locationId: place.id, position: was.position, ...was.feature === undefined ? {} : { featureKey: was.feature } })
  })
  if (began.clock !== undefined) story.clock.resync(began.clock.mode, began.clock.now, turn, 'a new chapter begins')
}
