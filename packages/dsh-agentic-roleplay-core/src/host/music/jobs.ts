import type { Agent } from '@deepseek-ai/dsh-agent'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { chatSessionId, roleplaySessionOf } from '../../shared/chat.ts'
import { wordsOf, type TurnOutput } from '../../shared/narration.ts'
import { MUSIC_SECONDS, STARTER_MOODS, type MusicJobView, type MusicMode, type MusicStatus } from '../../shared/music.ts'
import type { ChatSettings } from '../../shared/settings.ts'
import { childSampling } from '../agents/child.ts'
import { baseWorld } from '../images/shared-media.ts'
import { readWorldInfo } from '../worlds/world-info.ts'
import { directMusic } from './director.ts'
import { normalise, probeSeconds } from './audio.ts'
import { addTrack, extensionOfType, storyMusicFolder, worldMusicFolder } from './files.ts'
import { readMusicState, storyTracks, writeMusicState } from './library.ts'

/** The music service as the providers plugin offers it, typed here because the installed providers package may not declare it. */
export interface MusicService {
  capabilities(): { seconds: { min: number; max: number }; lyrics: boolean; seed: boolean; tempo: boolean; key: boolean; formats: readonly string[]; remote: boolean }
  generate(prompt: string, options?: { seconds?: number; lyrics?: string; seed?: number; bpm?: number; key?: string; signal?: AbortSignal; priority?: 'foreground' | 'background' }): Promise<{ track: { data: Blob; mediaType: string; seconds?: number; seed?: number }; model: string }>
}

export interface MusicJobsDeps {
  sessionsDir: () => string
  service: () => MusicService | undefined
  agentOf: (chat: string) => Agent | undefined
  settings: (id: string) => ChatSettings
  /** Waits until the music may be made without competing with the story's own work. */
  beforeGeneration: (chat: string, signal: AbortSignal) => Promise<void>
  /** The turn count of the story, for debouncing. */
  turnOf: (id: string) => number
  problem: (message: string) => void
}

interface Active { target: 'world' | 'story'; mood: string; startedAt: number; controller: AbortController; promise: Promise<void> }
interface Failure { mood: string; message: string; at: number }

interface MakeLimits { normalize: boolean; seconds: number; timeoutSeconds: number; when: 'auto' | 'idle' | 'anytime' | 'manual' | 'pregenerate' }
const limitsOf = (settings: ChatSettings): MakeLimits => ({ normalize: settings.music.normalize, seconds: settings.music.seconds, timeoutSeconds: settings.music.timeoutSeconds, when: settings.music.when })
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const MAX_FAILURES = 5

export class MusicJobs {
  private readonly active = new Map<string, Active>()
  private readonly failures = new Map<string, Failure[]>()
  private readonly starters = new Set<string>()

  constructor(private readonly deps: MusicJobsDeps) {}

  /** `idle` waits for the story's own work; `anytime` does not: a service that runs elsewhere competes with nothing. */
  private whenOf(settings: ChatSettings, service: MusicService): 'idle' | 'anytime' | 'manual' {
    const { when } = settings.music
    if (when === 'manual' || when === 'pregenerate') return 'manual'
    if (when === 'auto') return service.capabilities().remote ? 'anytime' : 'idle'
    return when
  }

  private fail(id: string, mood: string, message: string): void {
    const list = [...this.failures.get(id) ?? [], { mood, message, at: Date.now() }].slice(-MAX_FAILURES)
    this.failures.set(id, list)
    this.deps.problem(`music for ${id} (${mood}): ${message}`)
  }

  /** What the world lets its stories do: `authored` never makes anything, whatever the story asks. */
  private async worldMode(folder: string): Promise<{ directory: string | undefined; mode: MusicMode; style: string; avoid: string }> {
    const directory = baseWorld(folder)
    if (directory === undefined) return { directory, mode: 'mixed', style: '', avoid: '' }
    const direction = (await readWorldInfo(directory)).musicDirection
    return { directory, mode: direction.mode ?? 'mixed', style: direction.style ?? '', avoid: direction.avoid ?? '' }
  }

  async status(id: string): Promise<MusicStatus> {
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const settings = this.deps.settings(id)
    const state = await readMusicState(folder)
    const job = this.active.get(id)
    const world = baseWorld(folder)
    const view: MusicJobView | undefined = job === undefined ? (world === undefined ? undefined : this.makingFor(world)) : { target: job.target, mood: job.mood, startedAt: new Date(job.startedAt).toISOString() }
    return {
      mode: settings.music.mode,
      tracks: await storyTracks(folder),
      ...state.current === undefined ? {} : { current: state.current },
      ...view === undefined ? {} : { job: view },
      failures: (this.failures.get(id) ?? []).map(failure => ({ mood: failure.mood, message: failure.message, at: new Date(failure.at).toISOString() })),
      canGenerate: this.deps.service() !== undefined,
    }
  }

  cancel(chat: string): void {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    const job = this.active.get(id)
    if (job?.target === 'story') job.controller.abort()
  }

  cancelAll(): void {
    for (const job of this.active.values()) job.controller.abort()
  }

  /** After a turn is delivered: asks whether the feeling changed and plays or makes a piece; never fails the turn. */
  afterDelivery(chat: string, output: TurnOutput): Promise<void> | undefined {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    const settings = this.deps.settings(id)
    if (settings.music.mode === 'off' || this.active.has(id)) return
    const controller = new AbortController()
    const promise = this.direct(chat, id, output, settings, controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) this.fail(id, 'director', messageOf(error))
    }).finally(() => { if (this.active.get(id)?.controller === controller) this.active.delete(id) })
    this.active.set(id, { target: 'story', mood: '', startedAt: Date.now(), controller, promise })
    return promise
  }

  private async direct(chat: string, id: string, output: TurnOutput, settings: ChatSettings, signal: AbortSignal): Promise<void> {
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const turn = this.deps.turnOf(id)
    const state = await readMusicState(folder)
    if (state.current !== undefined && turn - state.lastChangeTurn < settings.music.minTurns) return
    const agent = this.deps.agentOf(chat)
    if (agent === undefined) return
    const world = await this.worldMode(folder)
    if (world.mode === 'off') return
    const service = this.deps.service()
    const pieces = await storyTracks(folder)
    const own = pieces.filter(piece => piece.source === 'story').length
    const mayMake = settings.music.mode === 'generate' && world.mode !== 'authored' && service !== undefined && this.whenOf(settings, service) !== 'manual' && (settings.music.perStory === 0 || own < settings.music.perStory)
    if (pieces.length === 0 && !mayMake) return
    const scene = wordsOf(output.segments, segment => `${segment.name}: ${segment.text}`).join('\n\n')
    const choice = await directMusic({
      parent: agent, signal, language: settings.prompts.language, scene, place: '', time: '', pieces, canMake: mayMake,
      ...state.current === undefined ? {} : { current: state.current },
      ...world.style === '' && world.avoid === '' ? {} : { sound: { style: world.style, avoid: world.avoid } },
      sampling: childSampling(settings, 'records'),
    })
    if (choice.action === 'keep') return
    if (choice.action === 'switch') {
      await writeMusicState(folder, { lastChangeTurn: turn, current: { id: choice.piece.id, mood: choice.piece.mood, turn, source: choice.piece.source } })
      return
    }
    const active = this.active.get(id)
    if (active !== undefined) { active.mood = choice.feeling }
    const made = await this.make({ chat, signal, limits: limitsOf(settings), mood: choice.feeling, style: choice.style, ...choice.bpm === undefined ? {} : { bpm: choice.bpm }, ...choice.key === undefined ? {} : { key: choice.key }, target: 'story', folder: storyMusicFolder(folder), soundStyle: world.style })
    await writeMusicState(folder, { lastChangeTurn: turn, current: { id: made, mood: choice.feeling, turn, source: 'story' } })
  }

  private async make(job: { chat: string; signal: AbortSignal; limits: MakeLimits; mood: string; style: string; bpm?: number; key?: string; target: 'world' | 'story'; folder: string; soundStyle: string; title?: string }): Promise<string> {
    const service = this.deps.service()
    if (service === undefined) throw new Error('no music service is selected')
    if (job.limits.when === 'auto' ? !service.capabilities().remote : job.limits.when === 'idle') await this.deps.beforeGeneration(job.chat, job.signal)
    job.signal.throwIfAborted()
    const capabilities = service.capabilities()
    const seconds = Math.max(capabilities.seconds.min, Math.min(capabilities.seconds.max, job.limits.seconds, MUSIC_SECONDS.max))
    const timeout = AbortSignal.timeout(job.limits.timeoutSeconds * 1000)
    const signal = AbortSignal.any([job.signal, timeout])
    const prompt = [job.style, job.soundStyle].filter(part => part.trim() !== '').join(', ')
    try {
      const result = await service.generate(prompt, { seconds, signal, priority: 'background', ...job.bpm !== undefined && capabilities.tempo ? { bpm: job.bpm } : {}, ...job.key !== undefined && capabilities.key ? { key: job.key } : {} })
      const raw = new Uint8Array(await result.track.data.arrayBuffer())
      const extension = extensionOfType(result.track.mediaType)
      const { bytes } = job.limits.normalize && extension !== undefined ? await normalise(raw, extension) : { bytes: raw }
      const measured = extension === undefined ? undefined : await probeSeconds(bytes, extension)
      const track = await addTrack(job.folder, bytes, { title: job.title ?? job.mood, mood: job.mood, description: prompt, mediaType: result.track.mediaType, seconds: measured ?? result.track.seconds ?? seconds, origin: 'generated', ...result.track.seed === undefined ? {} : { seed: result.track.seed } })
      return track.id
    } catch (error) {
      if (timeout.aborted && !job.signal.aborted) throw new Error(`the music service took longer than ${job.limits.timeoutSeconds} seconds`)
      throw error
    }
  }

  /** Makes a piece on request, into the story or its world, and says which one. */
  async generateNow(id: string, request: { mood: string; style: string; target: 'world' | 'story'; bpm?: number; key?: string; worldDirectory?: string }): Promise<string> {
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const world = await this.worldMode(folder)
    if (request.target === 'story' && world.mode === 'authored') throw new Error('the world\'s author chose music that is only brought, never made')
    const directory = world.directory
    if (request.target === 'world' && directory === undefined) throw new Error('the story has no world to put the piece in')
    const controller = new AbortController()
    const settings = this.deps.settings(id)
    const target = request.target === 'world' ? worldMusicFolder(directory!) : storyMusicFolder(folder)
    const promise = Promise.resolve()
    this.active.set(id, { target: request.target, mood: request.mood, startedAt: Date.now(), controller, promise })
    try {
      const made = await this.make({ chat: chatSessionId(id), signal: controller.signal, limits: limitsOf(settings), mood: request.mood, style: request.style, ...request.bpm === undefined ? {} : { bpm: request.bpm }, ...request.key === undefined ? {} : { key: request.key }, target: request.target, folder: target, soundStyle: world.style })
      return made
    } catch (error) {
      this.fail(id, request.mood, messageOf(error))
      throw error
    } finally {
      if (this.active.get(id)?.controller === controller) this.active.delete(id)
    }
  }

  /** Makes a piece for a world on request (the editor, the authoring assistant), with no story: the person waits for it, so nothing waits for a turn. */
  async generateForWorld(worldDirectory: string, request: { mood: string; style: string; seconds?: number; bpm?: number; key?: string; title?: string }, signal?: AbortSignal): Promise<string> {
    const key = `world:${worldDirectory}`
    if (this.active.has(key)) throw new Error('a piece for this world is already being made')
    const controller = new AbortController()
    signal?.addEventListener('abort', () => { controller.abort() }, { once: true })
    this.active.set(key, { target: 'world', mood: request.mood, startedAt: Date.now(), controller, promise: Promise.resolve() })
    try {
      const info = (await readWorldInfo(worldDirectory)).musicDirection
      const made = await this.make({ chat: key, signal: controller.signal, limits: { normalize: true, seconds: request.seconds ?? 60, timeoutSeconds: 300, when: 'anytime' }, mood: request.mood, style: request.style, ...request.bpm === undefined ? {} : { bpm: request.bpm }, ...request.key === undefined ? {} : { key: request.key }, target: 'world', folder: worldMusicFolder(worldDirectory), soundStyle: info.style ?? '', ...request.title === undefined ? {} : { title: request.title } })
      return made
    } finally { this.active.delete(key) }
  }

  /** Whether a piece for the world is being made now. */
  makingFor(worldDirectory: string): MusicJobView | undefined {
    const job = this.active.get(`world:${worldDirectory}`)
    if (job === undefined) return this.starters.has(worldDirectory) ? { target: 'world', mood: '', startedAt: new Date().toISOString() } : undefined
    return { target: 'world', mood: job.mood, startedAt: new Date(job.startedAt).toISOString() }
  }

  /**
   * A story whose music is on and whose world has none (and does not forbid making it) gets a starter set made in the background, straight into the world so every later story has it:
   * one piece for each of a few moods. Never twice for one world at a time; a failed piece is reported and the rest go on.
   */
  startStarter(chat: string): Promise<void> | undefined {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    const settings = this.deps.settings(id)
    if (settings.music.mode !== 'generate') return
    return this.starter(chat, id, settings).catch((error: unknown) => { this.fail(id, 'starter', messageOf(error)) })
  }

  private async starter(chat: string, id: string, settings: ChatSettings): Promise<void> {
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const world = await this.worldMode(folder)
    if (world.directory === undefined || world.mode === 'off' || world.mode === 'authored' || this.starters.has(world.directory)) return
    const service = this.deps.service()
    if (service === undefined) return
    this.starters.add(world.directory)
    try {
      const folderOfWorld = worldMusicFolder(world.directory)
      if ((await storyTracks(folder)).some(track => track.source === 'world')) return
      const controller = new AbortController()
      for (const mood of STARTER_MOODS) {
        try {
          await this.make({ chat, signal: controller.signal, limits: limitsOf(settings), mood, style: `${mood}, instrumental background music, ambient, looping`, target: 'world', folder: folderOfWorld, soundStyle: world.style })
        } catch (error) { this.fail(id, mood, messageOf(error)) }
      }
    } finally { this.starters.delete(world.directory) }
  }
}
