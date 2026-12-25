import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { worldMusicTools } from '../../../src/host/authoring/music-tools.ts'
import { authoredWorldWriteTools, authoringApproval } from '../../../src/host/authoring/write-tools.ts'
import { authoringChatSessionId } from '../../../src/shared/authoring-chat.ts'
import { addToLibrary } from '../../../src/host/images/library.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const generate = vi.fn(async () => png)
vi.mock('../../../src/host/images/generator.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/images/generator.ts')>(),
  generateCoverPicture: (...args: unknown[]) => generate(...args as []),
}))
let directory: string
let refresh: ReturnType<typeof vi.fn>
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'author-media-'))
  await writeFile(join(directory, 'world.json'), JSON.stringify({ id: 'harbor', name: 'Harbor', description: 'A port.' }))
  await mkdir(join(directory, 'characters', 'clara'), { recursive: true })
  await writeFile(join(directory, 'characters', 'clara', 'character.json'), JSON.stringify({ name: 'Clara', role: 'npc' }))
  refresh = vi.fn(async () => {})
  generate.mockClear()
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

function reader(): never {
  return { read: async () => ({ record: { directory, summary: { id: 'harbor' } } }), refresh } as never
}
const exec = { agent: { session: { id: authoringChatSessionId('harbor') } }, signal: new AbortController().signal }
const media = () => worldMusicTools(reader(), { jobs: () => undefined, canGenerate: () => false, images: () => ({}) as never })
const invoke = async (name: string, args: object) => {
  const tool = [...media(), ...authoredWorldWriteTools(reader())].find(entry => entry.name === name)!
  return await tool.execute(args as never, exec as never)
}

describe('world media and routine tools', () => {
  it('generates, sets and clears a cover and refreshes the catalogue', async () => {
    await expect(invoke('generate_world_cover', { description: 'A lighthouse at dawn' })).resolves.toMatchObject({ action: 'generated' })
    expect(generate).toHaveBeenCalledOnce()
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toHaveProperty('cover_media_id')
    await expect(invoke('set_world_cover', { remove: true })).resolves.toMatchObject({ action: 'cleared' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('cover_media_id')
    expect(refresh).toHaveBeenCalledTimes(2)
    await expect(invoke('set_world_cover', { path: '../outside.png' })).rejects.toThrow()
  })

  it('edits routines through the same validation as the editor', async () => {
    await expect(invoke('set_world_routine', { key: 'clara', windows: [{ days: ['mon'], from: '07:00', to: '12:00', activity: 'Reads' }] })).resolves.toMatchObject({ action: 'set' })
    await expect(invoke('get_world_routines', {})).resolves.toMatchObject({ characters: [{ key: 'clara', routine: [{ activity: 'Reads' }] }] })
    await expect(invoke('set_world_routine', { key: 'clara', windows: [{ from: 'bad', to: '12:00', activity: 'Reads' }] })).rejects.toThrow()
  })

  it('uses a gallery picture for a cover and a character portrait', async () => {
    const path = await addToLibrary(directory, png, 'harbor.png')
    await expect(invoke('set_world_cover', { path })).resolves.toMatchObject({ action: 'set' })
    await expect(invoke('set_world_reference_image', { kind: 'character', key: 'clara', path })).resolves.toMatchObject({ action: 'set' })
    expect(await readFile(join(directory, 'images', 'characters', 'clara', 'reference.png'))).toBeDefined()
  })

  it('sets and clears the world narration voice', async () => {
    await expect(invoke('set_world_narration_voice', { voice: 'voice-1' })).resolves.toMatchObject({ voice: 'voice-1' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toHaveProperty('narration_voice', 'voice-1')
    await invoke('set_world_narration_voice', { voice: '' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('narration_voice')
  })

  it('asks for changes and respects automatic editing', async () => {
    const allow = async () => ({ kind: 'allow' } as never)
    for (const name of ['generate_world_cover', 'set_world_cover', 'set_world_reference_image', 'set_world_routine', 'set_world_narration_voice']) {
      const call = { ...exec, name, arguments: { key: 'clara', remove: true } } as never
      expect(await authoringApproval(call, allow)).toMatchObject({ kind: 'ask' })
      expect(await authoringApproval(call, allow, undefined, { auto: () => true })).toEqual({ kind: 'allow' })
    }
  })
})
