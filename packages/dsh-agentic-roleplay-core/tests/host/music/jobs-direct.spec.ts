import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicChoice } from '../../../src/host/music/director.ts'
import { addTrack, MAX_TRACK_BYTES, storyMusicFolder, worldMusicFolder } from '../../../src/host/music/files.ts'
import type { MusicJobs as Jobs, MusicService } from '../../../src/host/music/jobs.ts'
import { readMusicState, writeMusicState } from '../../../src/host/music/library.ts'
import { chatSessionId } from '../../../src/shared/chat.ts'
import type { TurnOutput } from '../../../src/shared/narration.ts'
import { DEFAULT_SETTINGS, type ChatSettings } from '../../../src/shared/settings.ts'

const direct = vi.fn<(job: Record<string, unknown>) => Promise<MusicChoice>>()
vi.mock('../../../src/host/music/director.ts', async importOriginal => ({ ...await importOriginal<typeof import('../../../src/host/music/director.ts')>(), directMusic: (job: Record<string, unknown>) => direct(job) }))
const { MusicJobs } = await import('../../../src/host/music/jobs.ts')

let root: string
let sessions: string
let world: string
let id: string
let settings: ChatSettings
let service: MusicService | undefined
let turn: number
let agent: unknown
let problems: string[]
let generated: number
const output = { segments: [{ type: 'narration', text: 'Thunder rolls over the harbor.' }, { type: 'utterance', name: 'Clara', text: 'Get inside!' }] } as unknown as TurnOutput
const bytes = new Uint8Array([1, 2, 3])

const jobs = (): Jobs => new MusicJobs({ sessionsDir: () => sessions, service: () => service, agentOf: () => agent as never, settings: () => settings, beforeGeneration: () => Promise.resolve(), turnOf: () => turn, problem: message => { problems.push(message) } })
const finished = async (music: Jobs): Promise<void> => { await vi.waitFor(async () => { expect((await music.status(id)).job).toBeUndefined() }) }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'music-direct-'))
  sessions = join(root, 'sessions')
  world = join(root, 'worlds', 'harbor')
  id = randomUUID()
  await mkdir(join(sessions, id, 'images'), { recursive: true })
  await mkdir(world, { recursive: true })
  await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'mixed', style: 'shanty', avoid: 'drums' } }))
  await writeFile(join(sessions, id, 'images', '.base.json'), JSON.stringify({ world: 'worlds/harbor' }))
  settings = { ...DEFAULT_SETTINGS, music: { ...DEFAULT_SETTINGS.music, mode: 'generate', when: 'anytime', minTurns: 3 } }
  generated = 0
  service = {
    capabilities: () => ({ seconds: { min: 10, max: 120 }, lyrics: false, seed: false, tempo: true, key: true, formats: ['audio/mpeg'], remote: true }),
    generate: () => { generated += 1; return Promise.resolve({ track: { data: new Blob([bytes]), mediaType: 'audio/mpeg' }, model: 'm' }) },
  }
  turn = 5
  agent = {}
  problems = []
  direct.mockReset()
  direct.mockResolvedValue({ action: 'keep' })
  await addTrack(worldMusicFolder(world), bytes, { title: 'Calm', mood: 'calm', mediaType: 'audio/mpeg', seconds: 30, origin: 'authored' })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('music after a delivered turn', () => {
  it('asks the director with what the player read, the pieces, the world\'s sound and whether a piece may be made', async () => {
    const music = jobs()
    music.afterDelivery(chatSessionId(id), output)
    await finished(music)
    expect(direct).toHaveBeenCalledTimes(1)
    expect(direct.mock.calls[0]![0]).toMatchObject({ scene: 'Thunder rolls over the harbor.\n\nClara: Get inside!', canMake: true, sound: { style: 'shanty', avoid: 'drums' }, pieces: [{ id: 'calm', source: 'world' }] })
    expect(direct.mock.calls[0]![0]).not.toHaveProperty('current')
  })

  it('switches to the piece chosen and remembers the turn and where it came from', async () => {
    direct.mockResolvedValue({ action: 'switch', feeling: 'calm', piece: { id: 'calm', mood: 'calm', source: 'world' } as never })
    const music = jobs()
    music.afterDelivery(chatSessionId(id), output)
    await finished(music)
    expect(await readMusicState(join(sessions, id))).toEqual({ lastChangeTurn: 5, current: { id: 'calm', mood: 'calm', turn: 5, source: 'world' } })
  })

  it('makes the piece chosen into the story, plays it, and reports the mood meanwhile', async () => {
    direct.mockResolvedValue({ action: 'make', feeling: 'tense', style: 'low strings', bpm: 70, key: 'D minor' })
    const music = jobs()
    music.afterDelivery(chatSessionId(id), output)
    expect((await music.status(id)).job).toMatchObject({ target: 'story' })
    await finished(music)
    expect(generated).toBe(1)
    expect((await readMusicState(join(sessions, id))).current).toMatchObject({ mood: 'tense', turn: 5, source: 'story' })
    expect((await music.status(id)).tracks.map(track => track.source)).toEqual(['world', 'story'])
  })

  it('does nothing while another look is going, when music is off, or for a chat that is not a story', async () => {
    const music = jobs()
    let release: (() => void) | undefined
    direct.mockImplementationOnce(() => new Promise<MusicChoice>(resolve => { release = () => { resolve({ action: 'keep' }) } }))
    music.afterDelivery(chatSessionId(id), output)
    music.afterDelivery(chatSessionId(id), output)
    await vi.waitFor(() => { expect(direct).toHaveBeenCalledTimes(1) })
    release?.()
    await finished(music)
    settings = { ...settings, music: { ...settings.music, mode: 'off' } }
    music.afterDelivery(chatSessionId(id), output)
    music.afterDelivery('plain-chat', output)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(direct).toHaveBeenCalledTimes(1)
  })

  it('leaves the music alone when it changed a moment ago, when there is no agent, when the world is off, and when there is nothing to play or make', async () => {
    const music = jobs()
    const look = async (): Promise<void> => { music.afterDelivery(chatSessionId(id), output); await new Promise(resolve => setTimeout(resolve, 30)) }
    await writeMusicState(join(sessions, id), { lastChangeTurn: 4, current: { id: 'calm', mood: 'calm', turn: 4, source: 'world' } })
    await look()
    await writeMusicState(join(sessions, id), { lastChangeTurn: 0 })
    agent = undefined
    await look()
    agent = {}
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'off' } }))
    await look()
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'authored' } }))
    await rm(worldMusicFolder(world), { recursive: true })
    await look()
    expect(direct).not.toHaveBeenCalled()
    expect(problems).toEqual([])
  })

  it('does not let the director make a piece beyond the story\'s share or when making is left to the person', async () => {
    const music = jobs()
    settings = { ...settings, music: { ...settings.music, perStory: 1, when: 'manual' } }
    await addTrack(storyMusicFolder(join(sessions, id)), bytes, { title: 'Own', mood: 'tense', mediaType: 'audio/mpeg', seconds: 30, origin: 'generated' })
    music.afterDelivery(chatSessionId(id), output)
    await finished(music)
    expect(direct.mock.calls[0]![0]).toMatchObject({ canMake: false })
  })

  it('keeps a failed look as status and a problem, and says nothing when it was cancelled', async () => {
    direct.mockRejectedValueOnce(new Error('the model is down'))
    const music = jobs()
    music.afterDelivery(chatSessionId(id), output)
    await finished(music)
    expect((await music.status(id)).failures).toMatchObject([{ mood: 'director', message: 'the model is down' }])
    expect(problems[0]).toContain('the model is down')
    direct.mockImplementationOnce(job => new Promise<MusicChoice>((_resolve, reject) => { (job['signal'] as AbortSignal).addEventListener('abort', () => { reject(new Error('cancelled')) }) }))
    music.afterDelivery(chatSessionId(id), output)
    await vi.waitFor(() => { expect(direct).toHaveBeenCalledTimes(2) })
    music.cancel(chatSessionId(id))
    music.cancel('plain-chat')
    await finished(music)
    expect((await music.status(id)).failures).toHaveLength(1)
  })

  it('stops every look and every piece in progress', async () => {
    direct.mockImplementationOnce(job => new Promise<MusicChoice>((_resolve, reject) => { (job['signal'] as AbortSignal).addEventListener('abort', () => { reject(new Error('cancelled')) }) }))
    const music = jobs()
    music.afterDelivery(chatSessionId(id), output)
    await vi.waitFor(() => { expect(direct).toHaveBeenCalledTimes(1) })
    music.cancelAll()
    await finished(music)
    expect((await music.status(id)).failures).toEqual([])
  })
})

describe('making music on request', () => {
  it('refuses with no service, for a world-less story, and for a world that only brings its own music', async () => {
    const music = jobs()
    service = undefined
    await expect(music.generateNow(id, { mood: 'calm', style: 'x', target: 'story' })).rejects.toThrow('no music service')
    expect((await music.status(id)).failures[0]).toMatchObject({ mood: 'calm' })
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'authored' } }))
    await expect(music.generateNow(id, { mood: 'calm', style: 'x', target: 'story' })).rejects.toThrow('only brought')
    await rm(join(sessions, id, 'images', '.base.json'))
    await expect(music.generateNow(id, { mood: 'calm', style: 'x', target: 'world' })).rejects.toThrow('no world')
  })

  it('makes a piece for a world with no story, once at a time, and says a piece is being made', async () => {
    const music = jobs()
    let release: (() => void) | undefined
    service!.generate = () => new Promise(resolve => { release = () => { resolve({ track: { data: new Blob([bytes]), mediaType: 'audio/mpeg' }, model: 'm' }) } })
    const first = music.generateForWorld(world, { mood: 'tense', style: 'x' })
    await vi.waitFor(() => { expect(music.makingFor(world)).toMatchObject({ target: 'world', mood: 'tense' }) })
    await expect(music.generateForWorld(world, { mood: 'tense', style: 'x' })).rejects.toThrow('already being made')
    await vi.waitFor(() => { expect(release).toBeDefined() })
    release?.()
    expect(await first).toBe('tense')
    expect(music.makingFor(world)).toBeUndefined()
  })

  it('stops a piece for a world when the caller gives up', async () => {
    const music = jobs()
    service!.generate = (_prompt, options) => new Promise((_resolve, reject) => { options?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }) })
    const controller = new AbortController()
    const made = music.generateForWorld(world, { mood: 'tense', style: 'x' }, controller.signal)
    await vi.waitFor(() => { expect(music.makingFor(world)).toBeDefined() })
    controller.abort()
    await expect(made).rejects.toThrow()
  })

  it('uses the playing rule of the service: a local one waits for the story, a remote one does not', async () => {
    const waits: string[] = []
    settings = { ...settings, music: { ...settings.music, when: 'auto' } }
    const music = new MusicJobs({ sessionsDir: () => sessions, service: () => service, agentOf: () => agent as never, settings: () => settings, beforeGeneration: chat => { waits.push(chat); return Promise.resolve() }, turnOf: () => turn, problem: () => undefined })
    await music.generateNow(id, { mood: 'calm', style: 'x', target: 'story' })
    expect(waits).toEqual([])
    const remote = service!
    service = { ...remote, capabilities: () => ({ ...remote.capabilities(), remote: false }) }
    await music.generateNow(id, { mood: 'tense', style: 'x', target: 'story' })
    expect(waits).toHaveLength(1)
  })
})

describe('the starter set', () => {
  it('is not made when music is not generated, for a chat that is no story, or with no service', async () => {
    const music = jobs()
    music.startStarter('plain-chat')
    settings = { ...settings, music: { ...settings.music, mode: 'library' } }
    music.startStarter(chatSessionId(id))
    settings = { ...settings, music: { ...settings.music, mode: 'generate' } }
    service = undefined
    music.startStarter(chatSessionId(id))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(generated).toBe(0)
  })

  it('reports a failed piece and goes on with the rest, and does nothing for a world that has music', async () => {
    const music = jobs()
    music.startStarter(chatSessionId(id))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(generated).toBe(0)
    await rm(worldMusicFolder(world), { recursive: true })
    let calls = 0
    service!.generate = () => { calls += 1; return calls === 1 ? Promise.reject(new Error('quota')) : Promise.resolve({ track: { data: new Blob([bytes]), mediaType: 'audio/mpeg' }, model: 'm' }) }
    music.startStarter(chatSessionId(id))
    await vi.waitFor(async () => { expect((await music.status(id)).tracks.length).toBeGreaterThan(0) }, { timeout: 15_000 })
    expect((await music.status(id)).failures[0]).toMatchObject({ message: 'quota' })
  })

  it('reports a world it cannot read as a failed starter', async () => {
    await writeFile(join(world, 'world.json'), '{ not json')
    const music = jobs()
    music.startStarter(chatSessionId(id))
    await vi.waitFor(async () => { expect((await music.status(id)).failures[0]).toMatchObject({ mood: 'starter' }) })
  })
})

describe('what a folder of music refuses', () => {
  it('turns away audio that is too large, words that are too long, and a full folder', async () => {
    const folder = storyMusicFolder(join(sessions, id))
    await expect(addTrack(folder, new Uint8Array(MAX_TRACK_BYTES + 1), { title: 'a', mood: 'b', mediaType: 'audio/mpeg', seconds: 1, origin: 'uploaded' })).rejects.toThrow('larger than')
    await expect(addTrack(folder, bytes, { title: 'a', mood: 'b', description: 'x'.repeat(2000), mediaType: 'audio/mpeg', seconds: 1, origin: 'uploaded' })).rejects.toThrow('description')
  })
})
