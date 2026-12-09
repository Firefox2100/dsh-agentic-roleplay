import { statSync } from 'node:fs'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { baseWorld } from '../images/shared-media.ts'
import { readWorldInfo } from '../worlds/world-info.ts'
import type { MusicDirection, MusicStatus, MusicTrack, MusicTrackUpdate } from '../../shared/music.ts'
import { probeSeconds } from './audio.ts'
import { addTrack, extensionOfType, readManifest, removeTrack, storyMusicFolder, trackFile, updateTrack, worldMusicFolder } from './files.ts'
import { readMusicState, storyTrackFile, writeMusicState, type MusicSource } from './library.ts'
import type { MusicJobs } from './jobs.ts'

export interface WorldMusic { tracks: MusicTrack[]; direction: Partial<MusicDirection>; canGenerate: boolean; job?: { mood: string; startedAt: string } }
export interface MusicUpload { title: string; mood: string; description?: string; mediaType: string; seconds: number; loop?: boolean; origin: 'authored' | 'uploaded' }
export interface MusicFile { file: string; mediaType: string; size: number }
export interface MusicRequest { mood: string; style: string; seconds?: number; bpm?: number; key?: string; title?: string }

/** What the HTTP routes and the authoring tools ask of music: a story's, and a world's own. */
export interface MusicApi {
  status(id: string): Promise<MusicStatus>
  file(id: string, trackId: string, source?: MusicSource): Promise<MusicFile>
  play(id: string, trackId: string, source: MusicSource, turn: number): Promise<void>
  generate(id: string, request: MusicRequest & { target: 'world' | 'story' }): Promise<string>
  change(id: string, source: MusicSource, trackId: string, update: MusicTrackUpdate): Promise<MusicTrack>
  remove(id: string, source: MusicSource, trackId: string): Promise<boolean>
  world: {
    list(worldId: string): Promise<WorldMusic>
    file(worldId: string, trackId: string): Promise<MusicFile>
    add(worldId: string, bytes: Uint8Array, upload: MusicUpload): Promise<MusicTrack>
    generate(worldId: string, request: MusicRequest): Promise<string>
    change(worldId: string, trackId: string, update: MusicTrackUpdate): Promise<MusicTrack>
    remove(worldId: string, trackId: string): Promise<boolean>
  }
}

export interface MusicApiDeps {
  jobs: () => MusicJobs
  sessionsDir: () => string
  /** The folder of an editable world. @throws {Error} for a world there is none of. */
  worldDirectory: (worldId: string) => Promise<string>
  canGenerate: () => boolean
}

const sized = (found: { file: string; track: MusicTrack } | undefined, what: string): MusicFile => {
  if (found === undefined) throw new Error(`there is no piece "${what}"`)
  return { file: found.file, mediaType: found.track.mediaType, size: statSync(found.file).size }
}

export function createMusicApi(deps: MusicApiDeps): MusicApi {
  const folderOf = (id: string): string => sessionFolder(deps.sessionsDir(), id)
  return {
    status: async id => await deps.jobs().status(id),
    file: async (id, trackId, source) => {
      const found = await storyTrackFile(folderOf(id), trackId, source)
      return sized(found, trackId)
    },
    play: async (id, trackId, source, turn) => {
      const found = await storyTrackFile(folderOf(id), trackId, source)
      if (found === undefined) throw new Error(`there is no piece "${trackId}"`)
      await writeMusicState(folderOf(id), { lastChangeTurn: turn, current: { id: trackId, mood: found.track.mood, turn, source: found.source } })
    },
    generate: async (id, request) => await deps.jobs().generateNow(id, request),
    change: async (id, source, trackId, update) => await updateTrack(source === 'world' ? await worldFolderOfStory(deps, id) : storyMusicFolder(folderOf(id)), trackId, update),
    remove: async (id, source, trackId) => {
      const removed = await removeTrack(source === 'world' ? await worldFolderOfStory(deps, id) : storyMusicFolder(folderOf(id)), trackId)
      const state = await readMusicState(folderOf(id))
      if (removed && state.current?.id === trackId && state.current.source === source) await writeMusicState(folderOf(id), { lastChangeTurn: state.lastChangeTurn })
      return removed
    },
    world: {
      list: async worldId => {
        const directory = await deps.worldDirectory(worldId)
        const job = deps.jobs().makingFor(directory)
        return { tracks: (await readManifest(worldMusicFolder(directory))).tracks, direction: (await readWorldInfo(directory)).musicDirection, canGenerate: deps.canGenerate(), ...job === undefined ? {} : { job: { mood: job.mood, startedAt: job.startedAt } } }
      },
      file: async (worldId, trackId) => sized(await trackFile(worldMusicFolder(await deps.worldDirectory(worldId)), trackId), trackId),
      add: async (worldId, bytes, upload) => {
        const extension = extensionOfType(upload.mediaType)
        const measured = upload.seconds > 0 || extension === undefined ? undefined : await probeSeconds(bytes, extension)
        return await addTrack(worldMusicFolder(await deps.worldDirectory(worldId)), bytes, measured === undefined ? upload : { ...upload, seconds: measured })
      },
      generate: async (worldId, request) => await deps.jobs().generateForWorld(await deps.worldDirectory(worldId), request),
      change: async (worldId, trackId, update) => await updateTrack(worldMusicFolder(await deps.worldDirectory(worldId)), trackId, update),
      remove: async (worldId, trackId) => await removeTrack(worldMusicFolder(await deps.worldDirectory(worldId)), trackId),
    },
  }
}

async function worldFolderOfStory(deps: MusicApiDeps, id: string): Promise<string> {
  const directory = baseWorld(sessionFolder(deps.sessionsDir(), id))
  if (directory === undefined) throw new Error('the story has no world')
  return worldMusicFolder(directory)
}
