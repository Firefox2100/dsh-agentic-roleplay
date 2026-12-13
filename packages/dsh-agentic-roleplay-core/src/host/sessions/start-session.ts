import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { lintWorld, parseInstant, sessionFolder, systemTimeZone, type RoleplayState } from '@dsh-agentic-roleplay/state'
import type { CharacterDefinition } from 'dsh-roleplay-model'
import type { StartedSession, StartSessionRequest } from '../../shared/sessions.ts'
import type { WorldProblem } from '../../shared/worlds.ts'
import type { NarrationSegment } from '../../shared/narration.ts'
import { addToNote } from './notes.ts'
import { populatePlots } from '../pacing/director.ts'
import type { AgentSessions } from '../agent/agent-sessions.ts'
import { DEFAULT_OPENING, writeOpening } from '../agent/history.ts'
import type { WorldCatalog } from '../worlds/catalog.ts'
import { WORLD_FILE_NAME, type OpeningSegment } from '../worlds/world-file.ts'
import { DEFAULT_SETTINGS, parseSettings, type ChatSettings } from '../../shared/settings.ts'
import { COMMANDS_CODEC, NARRATION_VOICE_CODEC, RULES_CODEC } from '../storage/story-meta.ts'
import { combineAnswers } from '../../shared/start-questions.ts'
import { MAX_RULES } from '../worlds/world-file.ts'
import { writeSettings } from './settings.ts'
import { InvalidStartError, InvalidWorldError, WorldNotFoundError } from './errors.ts'
import { populateCalendar, populateCharacters, populateDice, populateClock, populateFactions, populateItems, knowsCharacter, populateKnowledge, populateLocations, populateLore, populateRoutines, populateTriggers, populateVariables } from './populate.ts'
import { inheritImages } from '../images/storage.ts'
import { copyWorldPrompts } from '../prompts/library.ts'
import { copyWorldWorkflows } from '../images/workflows.ts'
import { copyPreset, recordPreset } from '../presets/apply.ts'
import { loadPreset, type LoadedPreset } from '../presets/presets.ts'
import { lorebookLore } from '../lorebooks/apply.ts'
import { LOREBOOKS_CODEC } from '../lorebooks/story.ts'
import { writeMetadata } from '../storage/metadata.ts'
import { copyWorldPacks } from '../interface/packs.ts'
import { broughtAvatars, copyPortrait } from '../avatars/avatars.ts'
import { parseCharacterFile } from '../characters/character-file.ts'
import type { EditableWorld } from '../worlds/world-editor.ts'
import { loadValidatedWorld } from '../worlds/validated-world.ts'
import { shareWorldImages } from '../images/shared-media.ts'

export const MAX_NAME_LENGTH = 200

/** The request's `preset` that stands for none, even when the world suggests one. */
export const NO_PRESET = 'none'

export interface StartSessionDeps {
  worlds: Pick<WorldCatalog, 'find'>
  state: Pick<RoleplayState, 'createSession' | 'deleteSession'>
  agent: Pick<AgentSessions, 'ensure' | 'retire'>
  /** The player avatars, when there are any to bring along. */
  avatars?: () => Promise<EditableWorld>
  /** Read for each session, because the roleplay root can move. */
  sessionsDir: () => string
  /** The roleplay root, where the preset library is; without it no preset can be used. */
  root?: () => string
  /** The wall clock, in UTC milliseconds. */
  now?: () => number
  /** Told once a story is made and its chat exists, so that background work for it (a world's starter music) can begin. */
  started?: (chat: string) => void
  /** Deployment defaults copied into a new story before its own settings are applied. */
  settingsDefaults?: () => Partial<ChatSettings>
}

function overlay(base: unknown, given: unknown): unknown {
  if (typeof base !== 'object' || base === null || Array.isArray(base) || typeof given !== 'object' || given === null || Array.isArray(given)) return given
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(given)])].map(key => [key, key in given ? overlay((base as Record<string, unknown>)[key], (given as Record<string, unknown>)[key]) : (base as Record<string, unknown>)[key]]))
}

/**
 * Start a new session for a world: create its folder and database and fill it
 * from the world. Either the whole session exists afterwards or nothing does.
 * @throws {WorldNotFoundError} when no world has that id.
 * @throws {InvalidWorldError} when the world's characters cannot be read.
 * @throws {InvalidStartError} when the name or the player's character is not acceptable.
 * @throws {AgentUnavailableError} when the chat cannot be created.
 */
/** What is unfinished in the world as it was started, errors first, for the player's card before the first message. */
function worldFindings(session: Parameters<typeof lintWorld>[0]): string[] {
  const rank = { error: 0, warning: 1, info: 2 } as const
  return lintWorld(session).filter(finding => finding.severity !== 'info').sort((a, b) => rank[a.severity] - rank[b.severity]).map(finding => finding.message)
}

export async function startSession(deps: StartSessionDeps, request: StartSessionRequest): Promise<StartedSession> {
  const world = await deps.worlds.find(request.worldId)
  if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${request.worldId}"`)

  const { characters: authored, factions, locations, items, slots, authoredLore, declared, scripted, authoredPlots, calendar, checks, commands } = await loadValidatedWorld(world)


  const answered = combineAnswers(world.startQuestions ?? [], request.answers ?? {})
  if (answered.problems.length > 0) throw new InvalidStartError(answered.problems.join('; '))
  const answers = answered.effect
  const unknownPlot = Object.keys(answers.plots ?? {}).find(id => !authoredPlots.plots.some(plot => plot.id === id))
  if (unknownPlot !== undefined) throw new InvalidStartError(`an answer names the plot "${unknownPlot}", which the world does not have`)
  // What the person chose in the dialog is theirs; an answer only fills what they left unsaid.
  const openingIndex = request.opening ?? answers.opening
  const startingTimeAsked = request.startingTime?.trim() || answers.startingTime
  if (openingIndex !== undefined && (!Number.isInteger(openingIndex) || openingIndex < 0 || openingIndex >= (world.alternateOpenings?.length ?? 0))) throw new InvalidStartError(`the world has no alternate opening ${String(openingIndex)}`)
  const opening = openingIndex === undefined ? openingOf(world, authored) : speakingOf(world, world.alternateOpenings![openingIndex]!.parts ?? [{ type: 'narration' as const, text: world.alternateOpenings![openingIndex]!.text }], authored, `alternate_openings[${openingIndex}]`)
  const keys = [...new Set(request.avatars ?? [])]
  if (keys.length > 0 && deps.avatars === undefined) throw new InvalidStartError('player avatars are not available')
  const avatars = keys.length === 0 ? undefined : await deps.avatars!()
  const brought = avatars === undefined ? [] : await broughtAvatars(avatars, keys, authored, locations)
  const characters = [...authored, ...brought.map(entry => (parseCharacterFile(JSON.stringify(entry.document), entry.id) as { value: CharacterDefinition }).value)]
  if ((request.playerCharacterId === undefined) === (request.playerAvatar === undefined)) throw new InvalidStartError('name the character the player takes: one of the world\'s or one of the avatars')
  const playerId = request.playerAvatar === undefined ? request.playerCharacterId : brought.find(entry => entry.from === request.playerAvatar)?.id
  const player = characters.find(character => character.id === playerId)
  if (player === undefined) throw new InvalidStartError(request.playerAvatar === undefined ? `"${world.summary.name}" has no character "${request.playerCharacterId}"` : `the avatar "${request.playerAvatar}" is not among the avatars brought along`)
  if (player.role !== 'playable') throw new InvalidStartError(`${player.name} cannot be played`)
  const openingProblems = (world.alternateOpenings ?? []).flatMap((entry, index) => (entry.character === undefined || authored.some(character => character.id === entry.character && character.role === 'playable') ? [] : [{ path: `alternate_openings[${index}].character`, message: `"${entry.character}" is not a playable character of this world` }]))
  const speakerProblems = (world.alternateOpenings ?? []).flatMap((entry, index) => (entry.parts ?? []).flatMap(part => (part.type === 'utterance' && !authored.some(character => character.id === part.character) ? [{ path: `alternate_openings[${index}].parts`, message: `"${part.character}" is not a character of this world` }] : [])))
  openingProblems.push(...speakerProblems)
  if (openingProblems.length > 0) throw new InvalidWorldError(`the alternate openings of "${world.summary.name}" have ${openingProblems.length} problem(s)`, openingProblems)
  const forCharacter = openingIndex === undefined ? undefined : world.alternateOpenings![openingIndex]!.character
  if (forCharacter !== undefined && forCharacter !== player.id) throw new InvalidStartError(`this opening is for ${authored.find(character => character.id === forCharacter)?.name ?? forCharacter}, not for ${player.name}`)
  const name = request.name?.trim() || world.summary.name
  if (name.length > MAX_NAME_LENGTH) throw new InvalidStartError(`the name must be at most ${MAX_NAME_LENGTH} characters`)

  const performance = deps.settingsDefaults?.() ?? {}
  const baseSettings = overlay(DEFAULT_SETTINGS, performance) as ChatSettings
  let settings: ChatSettings = baseSettings
  if (request.settings !== undefined) {
    const parsed = parseSettings(overlay(baseSettings, request.settings))
    if (!parsed.ok) throw new InvalidStartError(`the settings are not acceptable: ${parsed.problems.join('; ')}`)
    settings = parsed.value
    if (typeof request.settings === 'object' && request.settings !== null && !Object.hasOwn(request.settings, 'characterConcurrency') && Object.hasOwn(request.settings, 'maxCharacters')) settings = { ...settings, characterConcurrency: settings.maxCharacters }
  }
  const givenClock = ((request.settings as { clock?: { mode?: unknown } } | undefined)?.clock)?.mode
  if (answers.clockMode !== undefined && givenClock === undefined) settings = { ...settings, clock: { ...settings.clock, mode: answers.clockMode } }
  // A world that goes on without its player starts its stories that way, on the real clock, unless the start chose otherwise; a world that does not say so never does.
  // The player's explicit language wins over the world's default.
  if (world.language !== undefined && ((request.settings as { prompts?: { language?: unknown } } | undefined)?.prompts)?.language === undefined) settings = { ...settings, prompts: { ...settings.prompts, language: world.language } }
  const givenAutonomy = ((request.settings as { autonomy?: { enabled?: unknown } } | undefined)?.autonomy)?.enabled
  if (world.autonomy === true && givenAutonomy === undefined) settings = { ...settings, autonomy: { ...settings.autonomy, enabled: true }, ...givenClock === undefined && answers.clockMode === undefined ? { clock: { ...settings.clock, mode: 'real' as const } } : {} }
  // The zone a story is read in is chosen once, here: the zone of the computer when time follows the wall clock, otherwise the world's.
  const timeZone = settings.clock.timeZone !== '' ? settings.clock.timeZone : settings.clock.mode === 'real' ? systemTimeZone() : world.clock?.timeZone ?? 'UTC'
  // What the world says of its tools is where the story starts from; a choice made at the start is added on top, tool by tool.
  const tools = Object.fromEntries([...new Set([...Object.keys(world.tools ?? {}), ...Object.keys(answers.tools ?? {}), ...Object.keys(settings.tools)])].map(agent => [agent, { ...world.tools?.[agent], ...answers.tools?.[agent], ...settings.tools[agent] }]))
  settings = { ...settings, clock: { ...settings.clock, timeZone }, tools }

  const { preset, unavailable } = presetFor(deps, request.preset, world.preset)
  const asked = request.lorebooks !== undefined
  const wanted = request.lorebooks ?? world.lorebooks ?? []
  let books: Awaited<ReturnType<typeof lorebookLore>> = { definitions: [], applied: [], notes: [] }
  if (wanted.length > 0) {
    if (deps.root === undefined) throw new InvalidStartError('the lorebook library is not available')
    try { books = await lorebookLore(deps.root(), wanted, asked, reference => knowsCharacter(characters, reference), new Set(authoredLore.lore.map(entry => entry.id))) } catch (error) { throw new InvalidStartError(error instanceof Error ? error.message : String(error)) }
    unavailable.push(...books.notes)
  }
  // What the person chose is theirs; then the preset's values, then the world's, which only fill what is left unsaid.
  const given = ((request.settings as { sampling?: Record<string, unknown> } | undefined)?.sampling) ?? {}
  const suggested = { ...world.sampling, ...preset?.summary.sampling }
  if (Object.keys(suggested).length > 0) settings = { ...settings, sampling: { ...settings.sampling, ...Object.fromEntries(Object.entries(suggested).filter(([key]) => given[key] === undefined)) } }
  // The world's look becomes the story's own, so the person can change it for this story alone; what the start chose wins.
  const givenImages = ((request.settings as { images?: Record<string, unknown> } | undefined)?.images) ?? {}
  if (world.artDirection !== undefined) settings = { ...settings, images: { ...settings.images, ...Object.fromEntries(Object.entries(world.artDirection).filter(([key]) => givenImages[key] === undefined)) } }

  // The world says whether its story has music: only what the author brought, or also what is made; what the start chose wins.
  const givenMusic = ((request.settings as { music?: Record<string, unknown> } | undefined)?.music) ?? {}
  const worldMusic = world.musicDirection?.mode
  if (worldMusic !== undefined && worldMusic !== 'off' && givenMusic['mode'] === undefined) settings = { ...settings, music: { ...settings.music, mode: worldMusic === 'authored' ? 'library' : 'generate' } }

  let startsAt = world.clock?.startingTime
  if (startingTimeAsked !== undefined && startingTimeAsked.trim() !== '') {
    if (settings.clock.mode === 'real') throw new InvalidStartError('the story\'s time follows the wall clock, so it has no starting time to choose')
    try { startsAt = parseInstant(startingTimeAsked.trim(), timeZone) } catch (error) { throw new InvalidStartError(`the starting time is not acceptable: ${error instanceof Error ? error.message : String(error)}`) }
  }

  const storyRules = [...world.rules ?? [], ...answers.rules ?? []]
  if (storyRules.length > MAX_RULES) throw new InvalidStartError(`the world's rules and the answers' rules come to ${storyRules.length}, and a story holds at most ${MAX_RULES}`)
  const sessionsDir = deps.sessionsDir()
  const session = deps.state.createSession(sessionsDir, {
    name,
    world: { id: world.summary.id, name: world.summary.name, ...(world.summary.version === undefined ? {} : { version: world.summary.version }), source: `worlds/${world.folder}` },
  })
  const { id } = session.metadata.get()
  let chatSessionId: string
  try {
    session.transaction(() => {
      populateLocations(session, locations)
      populateCharacters(session, characters, player.id)
      populateFactions(session, factions)
      populateCalendar(session, calendar)
      populateDice(session, checks)
      populateRoutines(session, characters)
      populateItems(session, items, slots, locations)
      populateLore(session, [...authoredLore.lore, ...books.definitions])
      if (books.applied.length > 0) writeMetadata(session.metadata, LOREBOOKS_CODEC, books.applied)
      populateKnowledge(session, characters)
      populateVariables(session, declared.defs, { characters, items, locations, values: world.variables })
      populateTriggers(session, scripted.triggers)
      populatePlots(session.metadata, authoredPlots.plots.map(plot => (answers.plots?.[plot.id] === undefined ? plot : { ...plot, start: answers.plots[plot.id]! })))
      populateClock(session, settings.clock, startsAt === undefined ? undefined : { startingTime: startsAt }, (deps.now ?? Date.now)())
      if (commands.length > 0) writeMetadata(session.metadata, COMMANDS_CODEC, commands)
      if (storyRules.length > 0) writeMetadata(session.metadata, RULES_CODEC, storyRules)
      if (world.narrationVoice !== undefined) writeMetadata(session.metadata, NARRATION_VOICE_CODEC, world.narrationVoice)
    })
    if (!await shareWorldImages(sessionFolder(sessionsDir, id), world.directory)) await inheritImages(world.directory, sessionFolder(sessionsDir, id), [])
    if (avatars !== undefined) for (const entry of brought) await copyPortrait(avatars, entry.from, entry.document, sessionFolder(sessionsDir, id), entry.id)
    const folder = sessionFolder(sessionsDir, id)
    // A preset the person chose outranks the world's own prompts; the one the world suggests is below them.
    if (preset !== undefined && request.preset === undefined) copyPreset(preset, folder)
    const promptProblems = copyWorldPrompts(world.directory, folder)
    if (promptProblems.length > 0) throw new InvalidWorldError(`the prompts of "${world.summary.name}" have ${promptProblems.length} problem(s)`, promptProblems)
    if (preset !== undefined) { if (request.preset !== undefined) copyPreset(preset, folder); recordPreset(folder, preset) }
    copyWorldWorkflows(world.directory, folder)
    const packProblems = copyWorldPacks(world.directory, sessionFolder(sessionsDir, id))
    if (packProblems.length > 0) throw new InvalidWorldError(`the interface packs of "${world.summary.name}" have ${packProblems.length} problem(s)`, packProblems)
    writeSettings(sessionFolder(sessionsDir, id), settings)
    addToNote(session, 'world', 1, [...unavailable, ...worldFindings(session)])
    if (opening !== undefined) writeOpening(folder, opening)
    chatSessionId = await deps.agent.ensure(id, name, opening)
  } catch (error) {
    deps.state.deleteSession(sessionsDir, id)
    // The chat may have been made before the failure; a chat with no session behind it is not wanted.
    await deps.agent.retire(id).catch(() => undefined)
    throw error
  }
  deps.started?.(chatSessionId)
  return { id, chatSessionId, name, worldId: world.summary.id, worldName: world.summary.name, characterCount: characters.length }
}

/**
 * The preset a story uses: the one asked for, else the one the world suggests. Asking for one that cannot be used refuses the start;
 * a suggestion that cannot be followed is told to the player instead, because the world may come from someone whose library differs.
 */
function presetFor(deps: StartSessionDeps, asked: string | undefined, suggested: string | undefined): { preset?: LoadedPreset; unavailable: string[] } {
  const name = asked ?? suggested
  if (name === undefined || name === NO_PRESET) return { unavailable: [] }
  const load = (): LoadedPreset => {
    if (deps.root === undefined) throw new Error('the preset library is not available')
    const loaded = loadPreset(deps.root(), name)
    if (loaded.summary.problems.length > 0) throw new Error(`it has problems: ${loaded.summary.problems.join('; ')}`)
    return loaded
  }
  try { return { preset: load(), unavailable: [] } } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (asked !== undefined) throw new InvalidStartError(`the preset "${name}" cannot be used: ${reason}`)
    return { unavailable: [`The world suggests the preset "${name}", which cannot be used here (${reason}), so the story is told in the default style.`] }
  }
}

/** The parts of an opening with each speaker's name, or the reason it cannot be used: a speaker the world does not have. */
function speakingOf(world: { directory: string; summary: { name: string } }, parts: readonly OpeningSegment[], characters: readonly { id: string; name: string }[], where: string): NarrationSegment[] {
  const problems: WorldProblem[] = []
  const segments = parts.map((segment): NarrationSegment => {
    if (segment.type === 'narration') return segment
    if (segment.type === 'image') {
      if (!existsSync(join(world.directory, 'images', segment.path))) problems.push({ path: join(world.directory, WORLD_FILE_NAME), message: `${where}: the picture "${segment.path}" is not in the world's images` })
      return segment
    }
    const speaker = characters.find(character => character.id === segment.character)
    if (speaker === undefined) problems.push({ path: join(world.directory, WORLD_FILE_NAME), message: `${where}: "${segment.character}" is not a character of this world` })
    return { type: 'utterance', character: segment.character, name: speaker?.name ?? segment.character, text: segment.text }
  })
  if (problems.length > 0) throw new InvalidWorldError(`the opening of "${world.summary.name}" has ${problems.length} problem(s)`, problems)
  return segments
}

/** The opening of the world with each speaker's name, or the reason it cannot be used. */
function openingOf(world: { directory: string; summary: { name: string }; opening?: readonly OpeningSegment[] }, characters: readonly { id: string; name: string }[]): NarrationSegment[] | undefined {
  if (world.opening === undefined) return [{ type: 'narration', text: DEFAULT_OPENING }]
  return speakingOf(world, world.opening, characters, 'opening_message')
}
