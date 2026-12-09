import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { worldMusicTools } from '../../../src/host/authoring/music-tools.ts'
import { authoringApproval } from '../../../src/host/authoring/write-tools.ts'
import { authoringChatSessionId } from '../../../src/shared/authoring-chat.ts'
import { addTrack, readManifest, worldMusicFolder } from '../../../src/host/music/files.ts'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'world-music-'))
  await writeFile(join(directory, 'world.json'), JSON.stringify({ id: 'harbor', name: 'Harbor' }))
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

const reader = { read: () => Promise.resolve({ record: { directory, summary: { id: 'harbor' } }, state: {} }) } as never
const bytes = new Uint8Array([1, 2, 3])
const generateForWorld = vi.fn(() => Promise.resolve('quiet-dock'))
const run = (name: string, args: Record<string, unknown>, options: { jobs?: boolean; canGenerate?: boolean } = {}) => {
  const tool = worldMusicTools(reader, { jobs: () => (options.jobs === false ? undefined : { generateForWorld } as never), canGenerate: () => options.canGenerate !== false, images: () => undefined }).find(candidate => candidate.name === name)!
  return (tool as unknown as { execute(args: unknown, exec: unknown): Promise<unknown> }).execute(args, { agent: { session: { id: 'x' } }, signal: new AbortController().signal })
}
const exec = (name: string, args: Record<string, unknown>) => ({ name, arguments: args, agent: { session: { id: authoringChatSessionId('harbor') } } }) as never

describe('the music tools of world authoring', () => {
  it('list the pieces and the direction, and say whether a service is there to make more', async () => {
    await addTrack(worldMusicFolder(directory), bytes, { title: 'Theme', mood: 'calm', mediaType: 'audio/mpeg', seconds: 30, origin: 'uploaded' })
    expect(await run('list_world_music', {}, { canGenerate: false })).toMatchObject({ canGenerate: false, direction: {}, tracks: [{ id: 'theme', mood: 'calm', origin: 'uploaded', loop: true }] })
  })

  it('make a piece through the music jobs, passing the abort signal, and refuse without a service or a job runner', async () => {
    expect(await run('generate_world_music', { mood: 'calm', style: 'harp', title: 'Quiet Dock', seconds: 20 })).toEqual({ action: 'made', id: 'quiet-dock' })
    expect(generateForWorld).toHaveBeenCalledWith(directory, { mood: 'calm', style: 'harp', title: 'Quiet Dock', seconds: 20 }, expect.any(AbortSignal))
    await expect(run('generate_world_music', { mood: 'calm', style: 'harp' }, { canGenerate: false })).rejects.toThrow(/no music generation provider/)
    await expect(run('generate_world_music', { mood: 'calm', style: 'harp' }, { jobs: false })).rejects.toThrow(/not running/)
    await expect(run('generate_world_music', { mood: 'calm', style: 'harp', seconds: 5 })).rejects.toThrow(/seconds must be from/)
  })

  it('retag a piece the person brought, delete one, and refuse a piece the world lacks', async () => {
    await addTrack(worldMusicFolder(directory), bytes, { title: 'Theme', mood: 'calm', mediaType: 'audio/mpeg', seconds: 30, origin: 'uploaded' })
    expect(await run('tag_world_music', { id: 'theme', mood: 'tavern', loop: false })).toMatchObject({ action: 'tagged', mood: 'tavern', loop: false })
    await expect(run('tag_world_music', { id: 'theme', colour: 'red' })).rejects.toThrow(/cannot be changed/)
    await expect(run('tag_world_music', { id: 'ghost', mood: 'x' })).rejects.toThrow(/no piece/)
    expect(await run('delete_world_music', { id: 'theme' })).toEqual({ action: 'deleted', id: 'theme' })
    await expect(run('delete_world_music', { id: 'theme' })).rejects.toThrow(/no piece/)
    expect((await readManifest(worldMusicFolder(directory))).tracks).toEqual([])
  })

  it('set how the world\'s music is handled without losing what was already said', async () => {
    await run('set_world_music_direction', { mode: 'authored', style: 'lute' })
    expect(await run('set_world_music_direction', { avoid: 'drums' })).toEqual({ action: 'set', direction: { mode: 'authored', style: 'lute', avoid: 'drums' } })
  })

  it('every change asks the person first, in both languages, naming what it touches', async () => {
    for (const [name, args] of [['generate_world_music', { mood: 'calm', style: 'x' }], ['tag_world_music', { id: 'theme' }], ['delete_world_music', { id: 'theme' }], ['set_world_music_direction', { mode: 'off' }], ['generate_world_image', { kind: 'place', key: 'dock' }]] as const) {
      const decision = await authoringApproval(exec(name, args), () => Promise.resolve({ kind: 'allow' } as never), () => Promise.resolve(false), { auto: () => false, validate: () => Promise.resolve(undefined), current: () => Promise.resolve(undefined), info: () => Promise.resolve(undefined) })
      expect(decision).toMatchObject({ kind: 'ask', displayReason: { en: expect.any(String), zh: expect.any(String) } })
    }
  })
})
