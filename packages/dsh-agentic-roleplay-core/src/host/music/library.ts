import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MusicStatus, MusicTrack, MusicTrackView } from '../../shared/music.ts'
import { atomicWriteJson } from '../atomic-write.ts'
import { baseWorld } from '../images/shared-media.ts'
import { readManifest, storyMusicFolder, trackFile, worldMusicFolder } from './files.ts'

export type MusicSource = 'world' | 'story'

/** A story reads its world's music as it reads its pictures: it copies none of it, and what it makes itself is its own. */
export async function storyTracks(sessionFolder: string): Promise<MusicTrackView[]> {
  const world = baseWorld(sessionFolder)
  const own = (await readManifest(storyMusicFolder(sessionFolder))).tracks.map((track): MusicTrackView => ({ ...track, source: 'story' }))
  const shared = world === undefined ? [] : (await readManifest(worldMusicFolder(world))).tracks.map((track): MusicTrackView => ({ ...track, source: 'world' }))
  return [...shared, ...own]
}

/** The file of a piece a story can play, from its own folder or else the world's; `source` says which when both have the id. */
export async function storyTrackFile(sessionFolder: string, id: string, source?: MusicSource): Promise<{ file: string; track: MusicTrack; source: MusicSource } | undefined> {
  if (source !== 'world') {
    const own = await trackFile(storyMusicFolder(sessionFolder), id)
    if (own !== undefined) return { ...own, source: 'story' }
  }
  const world = source === 'story' ? undefined : baseWorld(sessionFolder)
  const shared = world === undefined ? undefined : await trackFile(worldMusicFolder(world), id)
  return shared === undefined ? undefined : { ...shared, source: 'world' }
}

const STATE = 'music-state.json'

/** What the story's music stands at: the piece chosen and when, so that a restart or another device plays the same. */
export interface MusicState { current?: NonNullable<MusicStatus['current']>; lastChangeTurn: number }

export async function readMusicState(sessionFolder: string): Promise<MusicState> {
  const path = join(sessionFolder, STATE)
  if (!existsSync(path)) return { lastChangeTurn: 0 }
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<MusicState>
    return { lastChangeTurn: typeof value.lastChangeTurn === 'number' ? value.lastChangeTurn : 0, ...value.current !== undefined && typeof value.current.id === 'string' ? { current: value.current } : {} }
  } catch { return { lastChangeTurn: 0 } }
}

export async function writeMusicState(sessionFolder: string, state: MusicState): Promise<void> {
  await atomicWriteJson(join(sessionFolder, STATE), state)
}

/** The pieces whose mood is the one asked for, best fit first: an exact mood, then one that holds its words. */
export function fitting(tracks: readonly MusicTrackView[], mood: string): MusicTrackView[] {
  const wanted = mood.trim().toLowerCase()
  if (wanted === '') return []
  const words = wanted.split(/[\s,;/]+/).filter(word => word !== '')
  const score = (track: MusicTrackView): number => {
    const have = track.mood.toLowerCase()
    if (have === wanted) return 3
    if (have.includes(wanted) || wanted.includes(have)) return 2
    return words.some(word => have.includes(word)) ? 1 : 0
  }
  return tracks.map(track => [track, score(track)] as const).filter(([, points]) => points > 0).sort((a, b) => b[1] - a[1]).map(([track]) => track)
}
