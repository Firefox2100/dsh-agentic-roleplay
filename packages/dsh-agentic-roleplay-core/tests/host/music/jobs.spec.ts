import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseFrom, directorPrompt, type MusicAnswer } from '../../../src/host/music/director.ts'
import { readManifest, storyMusicFolder, worldMusicFolder } from '../../../src/host/music/files.ts'
import { MusicJobs, type MusicService } from '../../../src/host/music/jobs.ts'
import { chatSessionId } from '../../../src/shared/chat.ts'
import type { MusicTrackView } from '../../../src/shared/music.ts'
import { DEFAULT_SETTINGS, type ChatSettings } from '../../../src/shared/settings.ts'

const piece = (id: string, mood: string): MusicTrackView => ({ id, title: id, mood, description: '', file: `${id}.mp3`, mediaType: 'audio/mpeg', seconds: 60, origin: 'generated', loop: true, createdAt: 'now', source: 'story' })

describe('choosing from what the director answered', () => {
  const pieces = [piece('a', 'calm'), piece('b', 'tense')]
  const answer = (partial: Partial<MusicAnswer>): MusicAnswer => ({ reason: 'r', action: 'keep', feeling: 'tense', ...partial })

  it('keeps, switches to an existing piece, and never plays a piece that is not there', () => {
    expect(chooseFrom(answer({}), pieces, { id: 'a' }, true)).toEqual({ action: 'keep' })
    expect(chooseFrom(answer({ action: 'switch', piece: 'b' }), pieces, { id: 'a' }, true)).toMatchObject({ action: 'switch', piece: { id: 'b' } })
    expect(chooseFrom(answer({ action: 'switch', piece: 'ghost' }), pieces, { id: 'a' }, true)).toMatchObject({ action: 'switch', piece: { id: 'b' } })
    expect(chooseFrom(answer({ action: 'switch', piece: 'a' }), pieces, { id: 'a' }, true)).toEqual({ action: 'keep' })
    expect(chooseFrom(answer({ action: 'switch', feeling: 'joyful' }), pieces, { id: 'a' }, true)).toEqual({ action: 'keep' })
  })

  it('makes a piece only when it may, has a style, and no existing piece fits the feeling', () => {
    expect(chooseFrom(answer({ action: 'make', feeling: 'joyful', style: 'bright folk', bpm: 120, key: ' G major ' }), pieces, { id: 'a' }, true)).toEqual({ action: 'make', feeling: 'joyful', style: 'bright folk', bpm: 120, key: 'G major' })
    expect(chooseFrom(answer({ action: 'make', feeling: 'joyful', style: 'bright folk' }), pieces, { id: 'a' }, false)).toEqual({ action: 'keep' })
    expect(chooseFrom(answer({ action: 'make', feeling: 'joyful', style: ' ' }), pieces, { id: 'a' }, true)).toEqual({ action: 'keep' })
    expect(chooseFrom(answer({ action: 'make', feeling: 'tense', style: 'drums' }), pieces, { id: 'a' }, true)).toMatchObject({ action: 'switch', piece: { id: 'b' } })
    expect(chooseFrom(answer({ action: 'make', feeling: 'tense', style: 'drums' }), pieces, { id: 'a' }, false)).toMatchObject({ action: 'switch', piece: { id: 'b' } })
  })

  it('asks only what differs from one ask to the next', () => {
    const text = directorPrompt({ scene: 'The door opens.', place: '', time: '', pieces, canMake: false, current: { id: 'a', mood: 'calm' }, sound: { style: 'lute', avoid: 'drums' } })
    expect(text).toContain('Playing now: a (calm)')
    expect(text).toContain('- b: tense (b)')
    expect(text).toContain('New pieces may be made: no')
    expect(text).toContain("The world's sound: lute; avoid: drums")
    expect(text).not.toContain('Place:')
  })
})

describe('making music', () => {
  let root: string
  let sessions: string
  let world: string
  let id: string
  let settings: ChatSettings
  let service: MusicService
  let calls: { prompt: string; seconds?: number | undefined; bpm?: number | undefined }[]
  const problems: string[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'music-jobs-'))
    sessions = join(root, 'sessions')
    world = join(root, 'worlds', 'harbor')
    id = randomUUID()
    await mkdir(join(sessions, id, 'images'), { recursive: true })
    await mkdir(world, { recursive: true })
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'mixed', style: 'sea shanty' } }))
    await writeFile(join(sessions, id, 'images', '.base.json'), JSON.stringify({ world: 'worlds/harbor' }))
    settings = { ...DEFAULT_SETTINGS, music: { ...DEFAULT_SETTINGS.music, mode: 'generate', when: 'anytime' } }
    calls = []
    service = {
      capabilities: () => ({ seconds: { min: 10, max: 120 }, lyrics: false, seed: true, tempo: true, key: true, formats: ['audio/mpeg'], remote: false }),
      generate: (prompt, options) => { calls.push({ prompt, seconds: options?.seconds, bpm: options?.bpm }); return Promise.resolve({ track: { data: new Blob([new Uint8Array([1, 2, 3])]), mediaType: 'audio/mpeg', seconds: 30, seed: 9 }, model: 'm' }) },
    }
    problems.length = 0
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  const jobs = (extra: Partial<ConstructorParameters<typeof MusicJobs>[0]> = {}): MusicJobs => new MusicJobs({ sessionsDir: () => sessions, service: () => service, agentOf: () => undefined, settings: () => settings, beforeGeneration: () => Promise.resolve(), turnOf: () => 1, problem: message => problems.push(message), ...extra })

  it('makes a piece on request into the story with the world\'s sound added, within the service\'s limits', async () => {
    const made = await jobs().generateNow(id, { mood: 'tense', style: 'low strings', target: 'story', bpm: 70 })
    expect(calls).toEqual([{ prompt: 'low strings, sea shanty', seconds: 60, bpm: 70 }])
    expect((await readManifest(storyMusicFolder(join(sessions, id)))).tracks).toMatchObject([{ id: made, mood: 'tense', origin: 'generated', seconds: 30, seed: 9 }])
  })

  it('refuses to make anything for a world whose author chose only brought music, and says why', async () => {
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'authored' } }))
    await expect(jobs().generateNow(id, { mood: 'calm', style: 'x', target: 'story' })).rejects.toThrow(/only brought/)
    expect(calls).toEqual([])
  })

  it('reports a failed piece and a piece that takes too long, never leaving a half-made one', async () => {
    service.generate = () => Promise.reject(new Error('the music server is down'))
    const music = jobs()
    await expect(music.generateNow(id, { mood: 'calm', style: 'x', target: 'story' })).rejects.toThrow(/down/)
    expect((await music.status(id)).failures).toMatchObject([{ mood: 'calm', message: 'the music server is down' }])
    expect(problems[0]).toContain('the music server is down')
    settings = { ...settings, music: { ...settings.music, timeoutSeconds: 0.05 } }
    service.generate = (_prompt, options) => new Promise((_resolve, reject) => { options?.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }) })
    await expect(music.generateNow(id, { mood: 'slow', style: 'x', target: 'story' })).rejects.toThrow(/longer than 0.05 seconds/)
    expect((await readManifest(storyMusicFolder(join(sessions, id)))).tracks).toEqual([])
  })

  it('makes the starter set into the world, once, only when the world has no music and may have it made', async () => {
    const generate = service.generate
    let release: (() => void) | undefined
    const started = new Promise<void>(resolve => { release = resolve })
    let requests = 0
    service.generate = async (...args) => {
      requests += 1
      if (requests === 1) await started
      return await generate(...args)
    }
    const music = jobs()
    music.startStarter(chatSessionId(id))
    music.startStarter(chatSessionId(id))
    await vi.waitFor(async () => { expect((await music.status(id)).job).toMatchObject({ target: 'world' }) })
    release?.()
    await vi.waitFor(async () => { expect((await readManifest(worldMusicFolder(world))).tracks).toHaveLength(5) }, { timeout: 15_000 })
    expect(calls).toHaveLength(5)
    music.startStarter(chatSessionId(id))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(calls).toHaveLength(5)
  })

  it('makes no starter set when music is off, only played, or the author brings it all', async () => {
    settings = { ...settings, music: { ...settings.music, mode: 'library' } }
    jobs().startStarter(chatSessionId(id))
    settings = { ...settings, music: { ...settings.music, mode: 'generate' } }
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'authored' } }))
    jobs().startStarter(chatSessionId(id))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(calls).toEqual([])
  })

  it('waits for the story\'s own work before a piece made on this computer, but not for a service that runs elsewhere', async () => {
    const waited: string[] = []
    settings = { ...settings, music: { ...settings.music, when: 'auto' } }
    await jobs({ beforeGeneration: chat => { waited.push(chat); return Promise.resolve() } }).generateNow(id, { mood: 'calm', style: 'x', target: 'story' })
    expect(waited).toEqual([chatSessionId(id)])
    service.capabilities = () => ({ seconds: { min: 10, max: 120 }, lyrics: false, seed: true, tempo: true, key: true, formats: ['audio/mpeg'], remote: true })
    await jobs({ beforeGeneration: chat => { waited.push(chat); return Promise.resolve() } }).generateNow(id, { mood: 'calm', style: 'y', target: 'story' })
    expect(waited).toHaveLength(1)
  })

  it('makes a piece for a world on request, and only one at a time', async () => {
    const music = jobs()
    const first = music.generateForWorld(world, { mood: 'calm', style: 'harp', title: 'Quiet Dock', seconds: 20 })
    await expect(music.generateForWorld(world, { mood: 'calm', style: 'harp' })).rejects.toThrow(/already being made/)
    await first
    expect((await readManifest(worldMusicFolder(world))).tracks).toMatchObject([{ id: 'quiet-dock', title: 'Quiet Dock', mood: 'calm' }])
    expect(calls[0]).toMatchObject({ prompt: 'harp, sea shanty', seconds: 20 })
  })
})
