import { createHash } from 'node:crypto'
import { readdir, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite } from '../atomic-write.ts'

/** A smaller copy of a picture, for a grid of pictures or for reading in the chat; the original is only sent when asked for. */
export type CopySize = 'thumb' | 'preview'
export const COPY_SIZES: readonly CopySize[] = ['thumb', 'preview']

export interface CopySettings {
  /** Where copies are kept; nothing is kept while there is no root. */
  directory(): string | undefined
  maxBytes(): number
  pixels(size: CopySize): number
  quality(): number
}

/** The part of sharp this module uses, so that a test can stand in for it and the plugin loads where it cannot be installed. */
export interface Resizer {
  (input: string | Uint8Array, options?: { animated?: boolean }): {
    rotate(): ReturnType<Resizer>
    resize(options: { width: number; height: number; fit: 'inside'; withoutEnlargement: boolean }): ReturnType<Resizer>
    webp(options: { quality: number }): ReturnType<Resizer>
    png(): ReturnType<Resizer>
    toBuffer(): Promise<Buffer>
  }
}

export interface CopyUsage { bytes: number; files: number; limit: number; available: boolean }

/** Bumped when copies are made differently, so that old ones are not served. */
const COPY_VERSION = 1
/** Pruning leaves this share of the limit, so that it does not run again at the next copy. */
const PRUNE_TO = 0.9

let sharpModule: Promise<Resizer> | undefined
/** sharp is loaded on first use, so the plugin still starts where its prebuilt library cannot be installed. */
function loadSharp(): Promise<Resizer> {
  sharpModule ??= (import('sharp') as Promise<unknown>).then(module => (module as { default: Resizer }).default)
  return sharpModule
}

/** A picture a service returned as JPEG, WebP or another format, as PNG, the format pictures are stored in. */
export async function pictureAsPng(data: Uint8Array, load: () => Promise<Resizer> = loadSharp): Promise<Uint8Array> {
  let sharp: Resizer
  try { sharp = await load() }
  catch (error) { throw new Error(`this picture is not PNG, and it cannot be converted here because the image library (sharp) could not be loaded: ${error instanceof Error ? error.message : String(error)}`) }
  return new Uint8Array(await sharp(data).png().toBuffer())
}

/**
 * Makes and keeps WebP copies of pictures in a cache folder that belongs to no story or world (never synced, never branched).
 * A copy is named by the source path, its size and its modification time, so an edited picture gets a new copy by itself;
 * the least recently served copies are removed past the limit. Without sharp, or for a picture it cannot read, the original is served.
 */
export class ImageCopies {
  private resizer: Promise<Resizer | undefined> | undefined
  private readonly making = new Map<string, Promise<string | undefined>>()
  private pruning: Promise<void> | undefined

  constructor(private readonly settings: CopySettings, private readonly problem: (message: string) => void = () => {}, private readonly load: () => Promise<Resizer> = loadSharp) {}

  /** Whether copies can be made here. */
  async available(): Promise<boolean> { return await this.sharp() !== undefined }

  /** The copy of a picture at a size, made when it is not there yet; undefined when the original must be sent. */
  async copy(file: string, size: CopySize): Promise<{ file: string; size: number; mediaType: 'image/webp' } | undefined> {
    const directory = this.settings.directory()
    if (directory === undefined || file.toLowerCase().endsWith('.gif')) return undefined
    const source = await stat(file)
    const pixels = this.settings.pixels(size)
    const quality = this.settings.quality()
    const key = createHash('sha256').update(JSON.stringify([COPY_VERSION, file, source.size, source.mtimeMs, pixels, quality])).digest('hex')
    const target = join(directory, key.slice(0, 2), `${key}.webp`)
    const found = await stat(target).catch(() => undefined)
    if (found !== undefined) {
      const now = new Date()
      await utimes(target, now, now).catch(() => {})
      return { file: target, size: found.size, mediaType: 'image/webp' }
    }
    let made = this.making.get(target)
    if (made === undefined) {
      made = this.make(file, target, pixels, quality).finally(() => { this.making.delete(target) })
      this.making.set(target, made)
    }
    const written = await made
    if (written === undefined) return undefined
    return { file: written, size: (await stat(written)).size, mediaType: 'image/webp' }
  }

  async usage(): Promise<CopyUsage> {
    const files = await this.files()
    return { bytes: files.reduce((total, entry) => total + entry.size, 0), files: files.length, limit: this.settings.maxBytes(), available: await this.available() }
  }

  /** Removes every copy; they are made again when next asked for. */
  async clear(): Promise<void> {
    const directory = this.settings.directory()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }

  private async make(file: string, target: string, pixels: number, quality: number): Promise<string | undefined> {
    const sharp = await this.sharp()
    if (sharp === undefined) return undefined
    let data: Buffer
    try {
      data = await sharp(file).rotate().resize({ width: pixels, height: pixels, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer()
    } catch (error) {
      this.problem(`no copy of ${file} could be made, so the original is sent: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
    await atomicWrite(target, data, { createDirectory: true })
    this.pruning ??= this.prune().finally(() => { this.pruning = undefined })
    return target
  }

  private async prune(): Promise<void> {
    const limit = this.settings.maxBytes()
    const files = await this.files()
    let total = files.reduce((sum, entry) => sum + entry.size, 0)
    if (total <= limit) return
    for (const entry of files.sort((a, b) => a.used - b.used)) {
      if (total <= limit * PRUNE_TO) break
      await rm(entry.path, { force: true })
      total -= entry.size
    }
  }

  private async files(): Promise<{ path: string; size: number; used: number }[]> {
    const directory = this.settings.directory()
    if (directory === undefined) return []
    const shards = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const found: { path: string; size: number; used: number }[] = []
    for (const shard of shards.filter(entry => entry.isDirectory())) {
      for (const name of await readdir(join(directory, shard.name)).catch(() => [] as string[])) {
        if (!name.endsWith('.webp')) continue
        const path = join(directory, shard.name, name)
        const info = await stat(path).catch(() => undefined)
        if (info !== undefined) found.push({ path, size: info.size, used: info.mtimeMs })
      }
    }
    return found
  }

  private async sharp(): Promise<Resizer | undefined> {
    this.resizer ??= this.load().catch((error: unknown) => {
      this.problem(`smaller copies of pictures are not made: the image library (sharp) could not be loaded: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    })
    return await this.resizer
  }
}

/** The size of copy a request asks for, or none for the original. */
export function copySizeOf(value: string | null): CopySize | undefined {
  return value === 'thumb' || value === 'preview' ? value : undefined
}
