import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMusicApi, type MusicApi } from '../../../src/host/music/api.ts'
import { addTrack, readManifest, storyMusicFolder, worldMusicFolder } from '../../../src/host/music/files.ts'
import { readMusicState, writeMusicState } from '../../../src/host/music/library.ts'
import type { MusicJobs } from '../../../src/host/music/jobs.ts'

let root: string
let sessions: string
let world: string
let id: string
let api: MusicApi
let jobs: { status: ReturnType<typeof vi.fn>; generateNow: ReturnType<typeof vi.fn>; generateForWorld: ReturnType<typeof vi.fn>; makingFor: ReturnType<typeof vi.fn> }
let generating = true
const bytes = new Uint8Array([1, 2, 3, 4, 5])
const piece = { title: 'Harbor Dawn', mood: 'calm', mediaType: 'audio/mpeg', seconds: 30, origin: 'authored' as const }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'music-api-'))
  sessions = join(root, 'sessions')
  world = join(root, 'worlds', 'harbor')
  id = randomUUID()
  await mkdir(join(sessions, id, 'images'), { recursive: true })
  await mkdir(world, { recursive: true })
  await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'Harbor', music_direction: { mode: 'mixed', style: 'shanty' } }))
  await writeFile(join(sessions, id, 'images', '.base.json'), JSON.stringify({ world: 'worlds/harbor' }))
  generating = true
  jobs = { status: vi.fn(() => Promise.resolve({ mode: 'generate', tracks: [], failures: [], canGenerate: true })), generateNow: vi.fn(() => Promise.resolve('made')), generateForWorld: vi.fn(() => Promise.resolve('world-made')), makingFor: vi.fn(() => undefined) }
  api = createMusicApi({ jobs: () => jobs as unknown as MusicJobs, sessionsDir: () => sessions, worldDirectory: (worldId) => worldId === 'w' ? Promise.resolve(world) : Promise.reject(new Error('there is no world')), canGenerate: () => generating })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('a story\'s music', () => {
  it('passes the status and the making of a piece to the jobs', async () => {
    expect((await api.status(id)).mode).toBe('generate')
    expect(await api.generate(id, { mood: 'tense', style: 'drums', target: 'story' })).toBe('made')
    expect(jobs.generateNow).toHaveBeenCalledWith(id, { mood: 'tense', style: 'drums', target: 'story' })
  })

  it('finds a piece of the world or of the story with its size, and says when there is none', async () => {
    await addTrack(worldMusicFolder(world), bytes, piece)
    const own = await addTrack(storyMusicFolder(join(sessions, id)), bytes, { ...piece, title: 'Own', origin: 'generated' })
    expect(await api.file(id, 'harbor-dawn')).toMatchObject({ mediaType: 'audio/mpeg', size: 5, file: expect.stringContaining('harbor-dawn.mp3') })
    expect((await api.file(id, own.id, 'story')).size).toBe(5)
    await expect(api.file(id, 'nope')).rejects.toThrow(/there is no piece "nope"/)
  })

  it('records what plays now with the piece\'s mood and where it came from, and refuses a piece that does not exist', async () => {
    await addTrack(worldMusicFolder(world), bytes, piece)
    await api.play(id, 'harbor-dawn', 'world', 4)
    expect(await readMusicState(join(sessions, id))).toEqual({ lastChangeTurn: 4, current: { id: 'harbor-dawn', mood: 'calm', turn: 4, source: 'world' } })
    await expect(api.play(id, 'nope', 'world', 5)).rejects.toThrow(/there is no piece/)
  })

  it('changes and removes a piece of the story or, for a piece of the world, of the story\'s world', async () => {
    await addTrack(worldMusicFolder(world), bytes, piece)
    expect(await api.change(id, 'world', 'harbor-dawn', { mood: 'sad' })).toMatchObject({ mood: 'sad' })
    const own = await addTrack(storyMusicFolder(join(sessions, id)), bytes, { ...piece, title: 'Own', origin: 'generated' })
    expect(await api.change(id, 'story', own.id, { loop: false })).toMatchObject({ loop: false })
    await writeMusicState(join(sessions, id), { lastChangeTurn: 2, current: { id: own.id, mood: 'calm', turn: 2, source: 'story' } })
    expect(await api.remove(id, 'world', 'harbor-dawn')).toBe(true)
    expect((await readMusicState(join(sessions, id))).current?.id).toBe(own.id)
    expect(await api.remove(id, 'story', own.id)).toBe(true)
    expect(await readMusicState(join(sessions, id))).toEqual({ lastChangeTurn: 2 })
    expect(await api.remove(id, 'story', own.id)).toBe(false)
  })

  it('cannot change a piece of the world for a story that has no world', async () => {
    const lonely = randomUUID()
    await mkdir(join(sessions, lonely), { recursive: true })
    await expect(api.change(lonely, 'world', 'x', { mood: 'sad' })).rejects.toThrow(/no world/)
  })
})

describe('a world\'s own music', () => {
  it('lists the pieces with the world\'s direction, whether pieces can be made and the piece being made', async () => {
    await addTrack(worldMusicFolder(world), bytes, piece)
    const listed = await api.world.list('w')
    expect(listed).toMatchObject({ direction: { mode: 'mixed', style: 'shanty' }, canGenerate: true, tracks: [{ id: 'harbor-dawn' }] })
    expect(listed.job).toBeUndefined()
    generating = false
    jobs.makingFor.mockReturnValue({ target: 'world', mood: 'tense', startedAt: 'now' })
    expect(await api.world.list('w')).toMatchObject({ canGenerate: false, job: { mood: 'tense', startedAt: 'now' } })
    await expect(api.world.list('other')).rejects.toThrow(/no world/)
  })

  it('adds a brought piece (keeping the length it was given), changes it, serves it and removes it', async () => {
    const added = await api.world.add('w', bytes, { ...piece, seconds: 45 })
    expect(added).toMatchObject({ id: 'harbor-dawn', seconds: 45, origin: 'authored' })
    expect(await api.world.add('w', bytes, { ...piece, title: 'No length', seconds: 0 })).toMatchObject({ id: 'no-length' })
    expect(await api.world.add('w', bytes, { ...piece, title: 'Odd type', mediaType: 'audio/midi' }).catch((error: Error) => error.message)).toMatch(/not audio a browser plays/)
    expect(await api.world.change('w', 'harbor-dawn', { mood: 'tense' })).toMatchObject({ mood: 'tense' })
    expect((await api.world.file('w', 'harbor-dawn')).size).toBe(5)
    await expect(api.world.file('w', 'nope')).rejects.toThrow(/there is no piece/)
    expect(await api.world.remove('w', 'harbor-dawn')).toBe(true)
    expect((await readManifest(worldMusicFolder(world))).tracks.map(track => track.id)).toEqual(['no-length'])
  })

  it('has the jobs make a piece in the world\'s folder', async () => {
    expect(await api.world.generate('w', { mood: 'calm', style: 'x' })).toBe('world-made')
    expect(jobs.generateForWorld).toHaveBeenCalledWith(world, { mood: 'calm', style: 'x' })
  })
})
