import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, atomicWriteJson } from '../atomic-write.ts'
import { isTrackId, MAX_MUSIC_TRACKS, MUSIC_TEXT_MAX, parseManifest, type MusicManifest, type MusicOrigin, type MusicTrack, type MusicTrackUpdate } from '../../shared/music.ts'

/** The folder a world keeps its own music in. */
export const worldMusicFolder = (worldDirectory: string): string => join(worldDirectory, 'media', 'music')
/** The folder a story keeps the music made for it in. */
export const storyMusicFolder = (sessionFolder: string): string => join(sessionFolder, 'music')

const MANIFEST = 'manifest.json'
export const MAX_TRACK_BYTES = 40 * 1024 * 1024
const EXTENSIONS: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/opus': 'opus' }
export const extensionOfType = (mediaType: string): string | undefined => EXTENSIONS[mediaType]
const MEDIA_TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, extension]) => [extension, type]).reverse()) as Record<string, string>

/** The media type a file name stands for, or nothing when it is not audio the browser plays. */
export const mediaTypeOfName = (name: string): string | undefined => MEDIA_TYPES[name.split('.').pop()?.toLowerCase() ?? '']

/** One folder at a time: two writers of one manifest would lose a track. */
const chains = new Map<string, Promise<unknown>>()
function serial<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const run = (chains.get(folder) ?? Promise.resolve()).then(work, work)
  chains.set(folder, run.catch(() => undefined))
  return run
}

/** The manifest of a music folder; a folder with none has no music. @throws {Error} when the manifest is there and cannot be read, so that a later write never replaces it. */
export async function readManifest(folder: string): Promise<MusicManifest> {
  const path = join(folder, MANIFEST)
  if (!existsSync(path)) return { tracks: [] }
  let parsed: unknown
  try { parsed = JSON.parse(await readFile(path, 'utf8')) } catch (error) { throw new Error(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`) }
  const problems: string[] = []
  const manifest = parseManifest(parsed, problems)
  if (problems.length > 0) throw new Error(`${path}: ${problems.join('; ')}`)
  return manifest
}

async function writeManifest(folder: string, manifest: MusicManifest): Promise<void> {
  await atomicWriteJson(join(folder, MANIFEST), manifest, { createDirectory: true, indent: 2 })
}

const slug = (text: string): string => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

function freshId(taken: ReadonlySet<string>, title: string): string {
  const base = slug(title) || 'track'
  for (let number = 1; ; number += 1) {
    const id = number === 1 ? base : `${base}-${number}`
    if (!taken.has(id)) return id
  }
}

export interface NewTrack {
  title: string
  mood: string
  description?: string
  mediaType: string
  seconds: number
  origin: MusicOrigin
  loop?: boolean
  seed?: number
}

function checkWords(track: Pick<NewTrack, 'title' | 'mood' | 'description'>): void {
  if (track.title.trim() === '' || track.title.length > MUSIC_TEXT_MAX.title) throw new Error(`the title must be 1 to ${MUSIC_TEXT_MAX.title} characters`)
  if (track.mood.trim() === '' || track.mood.length > MUSIC_TEXT_MAX.mood) throw new Error(`the mood must be 1 to ${MUSIC_TEXT_MAX.mood} characters`)
  if ((track.description ?? '').length > MUSIC_TEXT_MAX.description) throw new Error(`the description must be at most ${MUSIC_TEXT_MAX.description} characters`)
}

/** Puts a piece into a music folder. @throws {Error} for audio of a type browsers do not play, one that is empty or too large, and a full folder. */
export function addTrack(folder: string, bytes: Uint8Array, track: NewTrack): Promise<MusicTrack> {
  const extension = EXTENSIONS[track.mediaType]
  if (extension === undefined) return Promise.reject(new Error(`${track.mediaType} is not audio a browser plays (${[...new Set(Object.values(EXTENSIONS))].join(', ')})`))
  if (bytes.byteLength === 0) return Promise.reject(new Error('the audio is empty'))
  if (bytes.byteLength > MAX_TRACK_BYTES) return Promise.reject(new Error(`the audio is larger than ${MAX_TRACK_BYTES / 1024 / 1024} MB`))
  try { checkWords(track) } catch (error) { return Promise.reject(error as Error) }
  return serial(folder, async () => {
    const manifest = await readManifest(folder)
    if (manifest.tracks.length >= MAX_MUSIC_TRACKS) throw new Error(`a music folder holds at most ${MAX_MUSIC_TRACKS} pieces`)
    const id = freshId(new Set(manifest.tracks.map(entry => entry.id)), track.title)
    const file = `${id}.${extension}`
    await atomicWrite(join(folder, file), bytes, { createDirectory: true })
    const entry: MusicTrack = { id, title: track.title.trim(), mood: track.mood.trim(), description: (track.description ?? '').trim(), file, mediaType: track.mediaType === 'audio/mp3' ? 'audio/mpeg' : track.mediaType, seconds: Math.round(track.seconds), origin: track.origin, loop: track.loop ?? true, ...track.seed === undefined ? {} : { seed: track.seed }, createdAt: new Date().toISOString() }
    await writeManifest(folder, { tracks: [...manifest.tracks, entry] })
    return entry
  })
}

/** Changes the words of a piece. @throws {Error} for a piece the folder does not have. */
export function updateTrack(folder: string, id: string, update: MusicTrackUpdate): Promise<MusicTrack> {
  return serial(folder, async () => {
    const manifest = await readManifest(folder)
    const found = manifest.tracks.find(track => track.id === id)
    if (found === undefined) throw new Error(`there is no piece "${id}"`)
    const changed: MusicTrack = { ...found, ...update }
    checkWords(changed)
    await writeManifest(folder, { tracks: manifest.tracks.map(track => (track.id === id ? changed : track)) })
    return changed
  })
}

/** Takes a piece out of the folder and deletes its file. @returns whether it was there. */
export function removeTrack(folder: string, id: string): Promise<boolean> {
  return serial(folder, async () => {
    const manifest = await readManifest(folder)
    const found = manifest.tracks.find(track => track.id === id)
    if (found === undefined) return false
    await writeManifest(folder, { tracks: manifest.tracks.filter(track => track.id !== id) })
    await rm(join(folder, found.file), { force: true })
    return true
  })
}

/** The file of a piece in a folder, or nothing when the folder lacks it. */
export async function trackFile(folder: string, id: string): Promise<{ file: string; track: MusicTrack } | undefined> {
  if (!isTrackId(id)) return undefined
  const track = (await readManifest(folder)).tracks.find(entry => entry.id === id)
  if (track === undefined) return undefined
  const file = join(folder, track.file)
  return existsSync(file) ? { file, track } : undefined
}
