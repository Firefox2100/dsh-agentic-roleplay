import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImageCopies, copySizeOf, pictureAsPng, type CopySettings } from '../../../src/host/images/copies.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'rp-copies-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) })

/** Sharp keeps a file open when it reads from a path on Windows; reading the bytes first lets the temporary folder be removed. */
const metadata = async (file: string) => await sharp(await readFile(file)).metadata()

const picture = async (name: string, width: number, height: number, colour = '#a05030'): Promise<string> => {
  const file = join(dir, name)
  await writeFile(file, await sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer())
  return file
}

const settings = (overrides: Partial<CopySettings> = {}): CopySettings => ({
  directory: () => join(dir, '.cache'), maxBytes: () => 10_000_000, pixels: size => (size === 'thumb' ? 64 : 256), quality: () => 80, ...overrides,
})

describe('smaller copies of pictures', () => {
  it('makes a WebP copy that fits the size asked for, keeping the shape and never enlarging', async () => {
    const copies = new ImageCopies(settings())
    const thumb = await copies.copy(await picture('wide.png', 1216, 832), 'thumb')
    expect(thumb?.mediaType).toBe('image/webp')
    expect(await metadata(thumb!.file)).toMatchObject({ format: 'webp', width: 64, height: 44 })
    const small = await copies.copy(await picture('small.png', 100, 50), 'preview')
    expect(await metadata(small!.file)).toMatchObject({ width: 100, height: 50 })
  })

  it('serves the kept copy again, and makes a new one when the picture changes', async () => {
    const copies = new ImageCopies(settings())
    const file = await picture('p.png', 400, 400)
    const first = await copies.copy(file, 'thumb')
    expect((await copies.copy(file, 'thumb'))?.file).toBe(first?.file)
    await writeFile(file, await sharp({ create: { width: 300, height: 400, channels: 3, background: '#000' } }).png().toBuffer())
    const later = new Date(Date.now() + 5000)
    await utimes(file, later, later)
    const changed = await copies.copy(file, 'thumb')
    expect(changed?.file).not.toBe(first?.file)
    expect(await metadata(changed!.file)).toMatchObject({ width: 48, height: 64 })
  })

  it('removes the least recently served copies past the limit', async () => {
    const copies = new ImageCopies(settings({ maxBytes: () => 1 }))
    const old = await copies.copy(await picture('a.png', 200, 200, '#102030'), 'thumb')
    await utimes(old!.file, new Date(1000), new Date(1000))
    await copies.copy(await picture('b.png', 200, 200, '#304050'), 'thumb')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await stat(old!.file).catch(() => undefined)).toBeUndefined()
  })

  it('sends the original for an animated GIF, a picture it cannot read, or when sharp cannot be loaded', async () => {
    const problems: string[] = []
    const copies = new ImageCopies(settings(), message => problems.push(message))
    expect(await copies.copy(await picture('moving.gif', 10, 10), 'thumb')).toBeUndefined()
    const broken = join(dir, 'broken.png')
    await writeFile(broken, 'not a picture')
    expect(await copies.copy(broken, 'thumb')).toBeUndefined()
    expect(problems[0]).toContain('the original is sent')
    const without = new ImageCopies(settings(), message => problems.push(message), () => Promise.reject(new Error('no prebuilt library')))
    expect(await without.copy(await picture('c.png', 50, 50), 'thumb')).toBeUndefined()
    expect(await without.available()).toBe(false)
    expect(problems.at(-1)).toContain('no prebuilt library')
  })

  it('reports and clears what it keeps', async () => {
    const copies = new ImageCopies(settings())
    await copies.copy(await picture('d.png', 300, 300), 'thumb')
    await copies.copy(await picture('d.png', 300, 300), 'preview')
    const usage = await copies.usage()
    expect(usage).toMatchObject({ files: 2, limit: 10_000_000, available: true })
    expect(usage.bytes).toBeGreaterThan(0)
    await copies.clear()
    expect(await readdir(dir)).not.toContain('.cache')
  })

  it('reads only the two sizes from a request', () => {
    expect(copySizeOf('thumb')).toBe('thumb')
    expect(copySizeOf('preview')).toBe('preview')
    expect(copySizeOf('full')).toBeUndefined()
    expect(copySizeOf(null)).toBeUndefined()
  })
})

describe('pictures returned in another format', () => {
  it('stores a JPEG or WebP as PNG', async () => {
    const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#fff' } }).jpeg().toBuffer()
    expect(await sharp(Buffer.from(await pictureAsPng(new Uint8Array(jpeg)))).metadata()).toMatchObject({ format: 'png', width: 40, height: 30 })
  })

  it('says why when it cannot convert', async () => {
    await expect(pictureAsPng(new Uint8Array([1, 2, 3]), () => Promise.reject(new Error('missing')))).rejects.toThrow('could not be loaded: missing')
  })
})
