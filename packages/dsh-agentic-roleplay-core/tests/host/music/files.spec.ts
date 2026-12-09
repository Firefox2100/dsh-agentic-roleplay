import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addTrack, readManifest, removeTrack, storyMusicFolder, trackFile, updateTrack, worldMusicFolder } from '../../../src/host/music/files.ts'
import { fitting, readMusicState, storyTracks, storyTrackFile, writeMusicState } from '../../../src/host/music/library.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'music-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const bytes = new Uint8Array([1, 2, 3, 4])
const piece = { title: 'Harbor Dawn', mood: 'hopeful', mediaType: 'audio/mpeg', seconds: 60.4, origin: 'generated' as const, seed: 7 }

describe('a music folder', () => {
  it('keeps pieces with their words in a manifest, names the file by the id, and never reuses an id', async () => {
    const folder = join(root, 'music')
    const first = await addTrack(folder, bytes, piece)
    const second = await addTrack(folder, bytes, piece)
    expect([first.id, second.id]).toEqual(['harbor-dawn', 'harbor-dawn-2'])
    expect(first).toMatchObject({ file: 'harbor-dawn.mp3', seconds: 60, loop: true, origin: 'generated', seed: 7 })
    expect((await readManifest(folder)).tracks.map(track => track.id)).toEqual(['harbor-dawn', 'harbor-dawn-2'])
    expect([...await readFile(join(folder, 'harbor-dawn.mp3'))]).toEqual([1, 2, 3, 4])
  })

  it('names a file from the title without leading or doubled dashes, however many symbols the title holds, and falls back when nothing is left', async () => {
    const folder = join(root, 'music')
    const names = await Promise.all(['  --Sea & Shore!!  ', '日本語', 'a'.repeat(60), `${'-'.repeat(50)}x${'-'.repeat(50)}`].map(async title => (await addTrack(folder, bytes, { ...piece, title })).id))
    expect(names).toEqual(['sea-shore', 'track', 'a'.repeat(40), 'x'])
  })

  it('refuses audio a browser does not play, empty audio, an empty mood and a title that is too long, and leaves nothing behind', async () => {
    const folder = join(root, 'music')
    await expect(addTrack(folder, bytes, { ...piece, mediaType: 'audio/midi' })).rejects.toThrow(/not audio a browser plays/)
    await expect(addTrack(folder, new Uint8Array(), piece)).rejects.toThrow(/empty/)
    await expect(addTrack(folder, bytes, { ...piece, mood: ' ' })).rejects.toThrow(/mood/)
    await expect(addTrack(folder, bytes, { ...piece, title: 'x'.repeat(200) })).rejects.toThrow(/title/)
    expect(existsSync(join(folder, 'manifest.json'))).toBe(false)
  })

  it('changes the words of a piece and removes a piece with its file', async () => {
    const folder = join(root, 'music')
    const made = await addTrack(folder, bytes, piece)
    expect(await updateTrack(folder, made.id, { mood: 'calm', loop: false })).toMatchObject({ mood: 'calm', loop: false, title: 'Harbor Dawn' })
    await expect(updateTrack(folder, 'nope', { mood: 'x' })).rejects.toThrow(/no piece/)
    expect(await removeTrack(folder, made.id)).toBe(true)
    expect(await removeTrack(folder, made.id)).toBe(false)
    expect(existsSync(join(folder, made.file))).toBe(false)
    expect((await readManifest(folder)).tracks).toEqual([])
  })

  it('does not lose a piece when two are added at once', async () => {
    const folder = join(root, 'music')
    await Promise.all(Array.from({ length: 8 }, (_, index) => addTrack(folder, bytes, { ...piece, title: `Piece ${index}` })))
    expect((await readManifest(folder)).tracks).toHaveLength(8)
  })

  it('refuses to read a manifest it cannot understand rather than replacing it, and a file name that leaves the folder', async () => {
    const folder = join(root, 'music')
    await mkdir(folder)
    await writeFile(join(folder, 'manifest.json'), '{ nope')
    await expect(readManifest(folder)).rejects.toThrow(/not valid JSON/)
    await expect(addTrack(folder, bytes, piece)).rejects.toThrow(/not valid JSON/)
    await writeFile(join(folder, 'manifest.json'), JSON.stringify({ tracks: [{ id: 'a', title: 't', mood: 'm', description: '', file: '../x.mp3', mediaType: 'audio/mpeg', seconds: 1, origin: 'authored', createdAt: 'now' }] }))
    await expect(readManifest(folder)).rejects.toThrow(/file must be a file name/)
    expect(await trackFile(folder, '../x')).toBeUndefined()
  })
})

describe('a story reading music', () => {
  async function story(): Promise<{ session: string; world: string }> {
    const world = join(root, 'worlds', 'harbor')
    const session = join(root, 'sessions', 'abc')
    await mkdir(join(session, 'images'), { recursive: true })
    await mkdir(world, { recursive: true })
    await writeFile(join(session, 'images', '.base.json'), JSON.stringify({ world: 'worlds/harbor' }))
    return { session, world }
  }

  it('lists the world\'s pieces beside its own, finds a file in its own folder first, then the world\'s', async () => {
    const { session, world } = await story()
    const shared = await addTrack(worldMusicFolder(world), bytes, { ...piece, title: 'Theme', mood: 'calm', origin: 'authored' })
    const own = await addTrack(storyMusicFolder(session), bytes, { ...piece, title: 'Theme', mood: 'tense' })
    expect((await storyTracks(session)).map(track => [track.source, track.id, track.mood])).toEqual([['world', 'theme', 'calm'], ['story', 'theme', 'tense']])
    expect((await storyTrackFile(session, own.id))?.source).toBe('story')
    expect((await storyTrackFile(session, shared.id, 'world'))?.track.mood).toBe('calm')
    expect(await storyTrackFile(session, 'gone')).toBeUndefined()
  })

  it('has only its own music when it has no world to read from', async () => {
    const session = join(root, 'sessions', 'solo')
    await mkdir(session, { recursive: true })
    await addTrack(storyMusicFolder(session), bytes, piece)
    expect((await storyTracks(session)).map(track => track.source)).toEqual(['story'])
  })

  it('remembers which piece was chosen', async () => {
    const { session } = await story()
    expect(await readMusicState(session)).toEqual({ lastChangeTurn: 0 })
    await writeMusicState(session, { lastChangeTurn: 4, current: { id: 'theme', mood: 'calm', turn: 4, source: 'world' } })
    expect(await readMusicState(session)).toMatchObject({ lastChangeTurn: 4, current: { id: 'theme' } })
  })
})

describe('fitting a mood', () => {
  const tracks = [{ id: 'a', mood: 'calm tavern', source: 'world' }, { id: 'b', mood: 'tense', source: 'world' }, { id: 'c', mood: 'calm', source: 'story' }] as never[]
  it('puts the exact mood first, then moods that hold its words, and nothing for a mood no piece has', () => {
    expect(fitting(tracks, 'calm').map(track => (track as { id: string }).id)).toEqual(['c', 'a'])
    expect(fitting(tracks, 'a calm evening').map(track => (track as { id: string }).id)).toEqual(['c', 'a'])
    expect(fitting(tracks, 'joyful')).toEqual([])
    expect(fitting(tracks, ' ')).toEqual([])
  })
})
