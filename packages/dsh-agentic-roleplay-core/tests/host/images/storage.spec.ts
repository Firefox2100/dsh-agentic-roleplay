import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImageGenerationService, type ImageCapabilities, type ImageGenerationOptions, type ImageGenerationResult } from '@dsh-ai-providers/core'
import { native } from '../../support/native.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { generateReferenceImage, generateTransientImage } from '../../../src/host/images/generator.ts'
import { readPngMetadata, withPngMetadata } from '../../../src/host/images/png-metadata.ts'
import { entityImageDirectory, inheritImages, readImageMetadata, sceneImagePath } from '../../../src/host/images/storage.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const roots: string[] = []

afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

class Images extends ImageGenerationService {
  readonly provider = 'test'
  readonly model = 'paint-1'
  async generate(prompt: string): Promise<ImageGenerationResult> {
    return { model: this.model, images: [{ data: new Blob([PNG], { type: 'image/png' }), mediaType: 'image/png', revisedPrompt: `${prompt} revised` }] }
  }
}

/** An image service that takes every option and reports the seed it used. */
class Capable extends ImageGenerationService {
  readonly provider = 'capable'
  readonly model = 'paint-2'
  readonly asked: { prompt: string; options: ImageGenerationOptions }[] = []
  override capabilities(): ImageCapabilities { return { negativePrompt: true, seed: true, size: true, steps: true, references: 'reference', maxCount: 4, formats: ['image/png'] } }
  async generate(prompt: string, options: ImageGenerationOptions = {}): Promise<ImageGenerationResult> {
    this.asked.push({ prompt, options })
    return { model: this.model, images: [{ data: new Blob([PNG], { type: 'image/png' }), mediaType: 'image/png', ...(this.asked.length === 1 ? { seed: 77 } : {}) }] }
  }
}

const identity = { subjectKind: 'character' as const, subjectId: 3, description: 'Black hair and grey eyes.', tags: ['black hair'], negativeTags: ['blue eyes'], version: 2, updatedAt: 'now' }

function root(): string {
  const value = join(tmpdir(), `roleplay-images-${process.pid}-${Date.now()}-${Math.random()}`)
  roots.push(value)
  return value
}

describe('PNG metadata', () => {
  it('round trips UTF-8 metadata and replaces its own chunk', () => {
    const first = withPngMetadata(PNG, { prompt: '雨の夜' })
    expect(readPngMetadata(first)).toEqual({ prompt: '雨の夜' })
    const second = withPngMetadata(first, { prompt: 'second' })
    expect(readPngMetadata(second)).toEqual({ prompt: 'second' })
  })
})

describe('image storage and unwired generators', () => {
  it('uses stable global and local entity paths', () => {
    expect(entityImageDirectory('/world', { kind: 'character', localId: 'alice' })).toBe(native('/world/images/characters/alice'))
    expect(entityImageDirectory('/world', { kind: 'item', localId: 4, globalId: 'urn-4' })).toBe(native('/world/images/global/urn-4'))
    expect(sceneImagePath('/session', 'n12', 2)).toBe(native('/session/images/scenes/turn-n12-02.png'))
  })

  it('takes ids in any script and refuses what would leave the directory', () => {
    expect(entityImageDirectory('/world', { kind: 'character', localId: '陌白-福尔摩斯' })).toBe(native('/world/images/characters/陌白-福尔摩斯'))
    for (const bad of ['..', 'a/b', '../x', '.hidden', 'a\\b', '']) expect(() => entityImageDirectory('/world', { kind: 'character', localId: bad })).toThrow(/not safe/)
  })

  it('writes a reference and transient scene as self-describing PNG files', async () => {
    const directory = root()
    const service = new Images()
    const subject = { kind: 'character' as const, localId: 3, name: 'Mira' }
    const reference = await generateReferenceImage(service, { root: directory, subject, identity })
    expect(reference).toBe(join(directory, 'images/characters/3/reference.png'))
    expect(await readImageMetadata(reference)).toMatchObject({ purpose: 'reference', provider: 'test', model: 'paint-1', subjects: [{ identityVersion: 2 }], description: 'Mira (character): Black hair and grey eyes.', tags: ['Mira', 'black hair'] })

    const scene = await generateTransientImage(service, { root: directory, timelineNode: 'n12', turn: 4, serial: 1, scene: 'Mira waits in the rain.', subjects: [{ ...subject, identity, transient: 'Wet coat, guarded expression.' }] })
    expect(scene).toBe(join(directory, 'images/scenes/turn-n12-01.png'))
    expect(await readImageMetadata(scene)).toMatchObject({ purpose: 'transient', source: { turn: 4, timelineNode: 'n12' }, description: 'Mira waits in the rain.\nMira: Wet coat, guarded expression.', tags: ['Mira', 'black hair'] })
    expect((await readImageMetadata(scene))?.prompt).toContain('Mira waits in the rain.')
    expect(readPngMetadata(await readFile(scene))).toMatchObject({ schema: 'dsh-roleplay-image/v4', origin: 'generated', reusable: false })
  })

  it('writes what a service without a negative prompt cannot take into the prompt, and records nothing it did not take', async () => {
    const directory = root()
    const service = new Images()
    const reference = await generateReferenceImage(service, { root: directory, subject: { kind: 'character', localId: 3, name: 'Mira' }, identity, direction: { style: 'ink wash', negative: 'text', quality: 'masterpiece', steps: 30 } })
    const metadata = await readImageMetadata(reference)
    expect(metadata?.prompt?.split('\n').slice(0, 2)).toEqual(['masterpiece', 'ink wash'])
    expect(metadata?.prompt).toContain('Avoid: blue eyes, text.')
    expect(metadata).not.toHaveProperty('negativePrompt')
    expect(metadata).not.toHaveProperty('size')
    expect(metadata).not.toHaveProperty('seed')
    expect(metadata).not.toHaveProperty('steps')
  })

  it('writes a tag list for a tag model, and leaves out what it cannot take as a negative rather than asking for it', async () => {
    const basic = new Images()
    const reference = await generateReferenceImage(basic, { root: root(), subject: { kind: 'character', localId: 3, name: 'Mira' }, identity, direction: { style: 'ink wash', negative: 'text', promptStyle: 'tags' } })
    expect((await readImageMetadata(reference))?.prompt).toBe('ink wash, black hair, solo, full body, simple background')
    const capable = new Capable()
    await generateReferenceImage(capable, { root: root(), subject: { kind: 'character', localId: 3, name: 'Mira' }, identity, direction: { negative: 'text', promptStyle: 'tags' } })
    expect(capable.asked[0]).toMatchObject({ prompt: 'black hair, solo, full body, simple background', options: { negativePrompt: 'blue eyes, text' } })
  })

  it('gives a capable service the negative prompt, the size of the subject\'s shape, steps and a seed, and keeps them in the picture', async () => {
    const directory = root()
    const service = new Capable()
    const direction = { negative: 'watermark', portraitSize: '640x960', wideSize: '960x640', squareSize: '768x768', steps: 24 }
    const reference = await generateReferenceImage(service, { root: directory, subject: { kind: 'character', localId: 3, name: 'Mira' }, identity, direction })
    expect(service.asked[0]?.options).toMatchObject({ negativePrompt: 'blue eyes, watermark', size: '640x960', steps: 24 })
    expect(service.asked[0]?.prompt).not.toContain('Avoid')
    expect(await readImageMetadata(reference)).toMatchObject({ schema: 'dsh-roleplay-image/v4', negativePrompt: 'blue eyes, watermark', size: '640x960', steps: 24, seed: 77 })

    await generateReferenceImage(service, { root: directory, subject: { kind: 'item', localId: 'lamp', name: 'Lamp' }, identity: { ...identity, subjectKind: 'item', negativeTags: [] }, direction, seed: 5 })
    expect(service.asked[1]?.options).toMatchObject({ size: '768x768', seed: 5, negativePrompt: 'watermark' })

    await generateTransientImage(service, { root: directory, timelineNode: 'n3', turn: 3, serial: 1, scene: 'Rain.', subjects: [{ kind: 'character', localId: 3, name: 'Mira', identity, transient: '' }], direction: {} })
    expect(service.asked[2]?.options).toMatchObject({ size: '1216x832', negativePrompt: 'blue eyes' })
    expect(service.asked[2]?.options).not.toHaveProperty('steps')
    expect(typeof service.asked[2]?.options.seed).toBe('number')
  })

  it('gives a branch all references but only scenes inherited by its timeline', async () => {
    const from = root()
    const to = root()
    await mkdir(join(from, 'images/characters/mira'), { recursive: true })
    await mkdir(join(from, 'images/scenes'), { recursive: true })
    await writeFile(join(from, 'images/characters/mira/reference.png'), PNG)
    await writeFile(join(from, 'images/scenes/turn-n1-01.png'), PNG)
    await writeFile(join(from, 'images/scenes/turn-n2-01.png'), PNG)
    await inheritImages(from, to, ['n1'])
    expect(await readFile(join(to, 'images/characters/mira/reference.png'))).toEqual(PNG)
    expect(await readFile(join(to, 'images/scenes/turn-n1-01.png'))).toEqual(PNG)
    await expect(readFile(join(to, 'images/scenes/turn-n2-01.png'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('people drawn in parts of their own', () => {
  class Parts extends Capable {
    override capabilities(): ImageCapabilities { return { ...super.capabilities(), regions: 4, identity: true } as ImageCapabilities }
  }

  it('asks a service that draws parts apart for one part per person, each with that person\'s reference', async () => {
    const service = new Parts()
    const other = { ...identity, subjectId: 4, tags: ['red hair'] }
    const references = [{ data: new Blob([PNG]), description: 'character Odo', subject: 1 }]
    await generateTransientImage(service, {
      root: root(), timelineNode: 'n1', turn: 1, serial: 1, scene: 'talking', references, direction: { promptStyle: 'tags', quality: '', style: '', negative: '' },
      subjects: [{ kind: 'character', localId: 3, name: 'Mira', identity, transient: 'smiling', person: { gender: 'woman' } }, { kind: 'character', localId: 4, name: 'Odo', identity: other, transient: 'frowning', person: { gender: 'man' } }],
    })
    const { prompt, options } = service.asked[0]!
    const regions = (options as { regions?: { prompt: string; x: number; width: number; references?: number[] }[] }).regions
    expect(prompt).toBe('1girl, 1boy, talking')
    expect(regions?.map(region => region.prompt)).toEqual(['1girl, black hair, smiling', '1boy, red hair, frowning'])
    expect(regions?.map(region => region.references)).toEqual([undefined, [0]])
    expect(options.references?.[0]).not.toHaveProperty('subject')
  })

  it('keeps one prompt for a service that cannot', async () => {
    const service = new Capable()
    await generateTransientImage(service, {
      root: root(), timelineNode: 'n1', turn: 1, serial: 1, scene: 'talking', direction: { promptStyle: 'tags', quality: '', style: '', negative: '' },
      subjects: [{ kind: 'character', localId: 3, name: 'Mira', identity, transient: '' }, { kind: 'character', localId: 4, name: 'Odo', identity: { ...identity, subjectId: 4 }, transient: '' }],
    })
    expect(service.asked[0]!.options).not.toHaveProperty('regions')
  })
})
