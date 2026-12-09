import type { ImageGenerationService } from '@dsh-ai-providers/core'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { MUSIC_MODES, MUSIC_SECONDS, MUSIC_TEXT_MAX, parseTrackUpdate } from '../../shared/music.ts'
import { readManifest, removeTrack, updateTrack, worldMusicFolder } from '../music/files.ts'
import type { MusicJobs } from '../music/jobs.ts'
import { generateWorldCharacterPortrait, generateWorldEntityImage } from '../worlds/world-editor.ts'
import { editWorldInfo, readWorldInfo } from '../worlds/world-info.ts'
import type { AuthoredWorldReader } from './read-tools.ts'

export const MUSIC_MUTATION_TOOLS = ['generate_world_music', 'tag_world_music', 'delete_world_music', 'set_world_music_direction', 'generate_world_image'] as const

const output = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]
const jsonOutput = { schema: { type: 'json' as const }, render: (_args: unknown, value: unknown) => output(value) }
const trackParameter = { type: 'string' as const, required: true as const, description: 'The id of the piece, as list_world_music gives it.' }

export interface WorldMusicToolDeps {
  /** Background music jobs, which make the pieces; none while music is not running. */
  jobs: () => MusicJobs | undefined
  /** Whether a music service is selected. */
  canGenerate: () => boolean
  /** The image service, when one is selected. */
  images: () => ImageGenerationService | undefined
}

/**
 * The music and pictures of a world, made or arranged while it is written: the pieces its stories play (made here, or brought and tagged by the person), how they sound,
 * and the reference picture of a character, place or thing. Making a piece or a picture takes a while and uses the services the profile selects; each change asks first like any other write.
 */
export function worldMusicTools(reader: AuthoredWorldReader, deps: WorldMusicToolDeps): ToolDefinition[] {
  return [
    defineTool({
      name: 'list_world_music',
      description: 'List the music of the world: each piece with its mood, title, length, where it came from (authored, uploaded, generated) and whether it loops, how the world says its music should sound, and whether a music service is there to make more.',
      parameters: {},
      output: jsonOutput,
      isConcurrencySafe: () => true,
      async execute(_args, exec) {
        const { record } = await reader.read(exec)
        const tracks = (await readManifest(worldMusicFolder(record.directory))).tracks
        return { direction: (await readWorldInfo(record.directory)).musicDirection, canGenerate: deps.canGenerate(), tracks: tracks.map(({ id, title, mood, description, seconds, origin, loop }) => ({ id, title, mood, description, seconds, origin, loop })) }
      },
    }),
    defineTool({
      name: 'generate_world_music',
      description: 'Make one piece of background music for the world with the music service and keep it in the world, so every story of the world can play it. Give the mood it suits and a style description for the music model. It takes a minute or more; ask for one piece at a time. Instrumental only.',
      parameters: {
        mood: { type: 'string', required: true, description: `What the piece suits, in a word or two (calm, tense chase, tavern). At most ${MUSIC_TEXT_MAX.mood} characters.` },
        style: { type: 'string', required: true, description: 'English style tags, comma-separated: genre, instruments, tempo, mood (for example "warm acoustic folk, lute and fiddle, slow, cozy"). No names, no real songs, no words to sing.' },
        title: { type: 'string', description: 'A short title; the mood when left out.' },
        seconds: { type: 'integer', description: `Length in seconds, from ${MUSIC_SECONDS.min} to ${MUSIC_SECONDS.max}; 60 when left out.` },
        bpm: { type: 'integer', description: 'Beats per minute, where the music service takes one.' },
        key: { type: 'string', description: 'The key, such as D minor, where the music service takes one.' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const jobs = deps.jobs()
        if (jobs === undefined) throw new Error('music is not running in this profile')
        if (!deps.canGenerate()) throw new Error('no music generation provider is selected')
        if (args.seconds !== undefined && (args.seconds < MUSIC_SECONDS.min || args.seconds > MUSIC_SECONDS.max)) throw new Error(`seconds must be from ${MUSIC_SECONDS.min} to ${MUSIC_SECONDS.max}`)
        const id = await jobs.generateForWorld(record.directory, { mood: args.mood, style: args.style, ...args.title === undefined ? {} : { title: args.title }, ...args.seconds === undefined ? {} : { seconds: args.seconds }, ...args.bpm === undefined ? {} : { bpm: args.bpm }, ...args.key === undefined ? {} : { key: args.key } }, exec.signal)
        return { action: 'made', id } as never
      },
    }),
    defineTool({
      name: 'tag_world_music',
      description: 'Change the words of a piece of the world\'s music: its title, the mood it suits, a note on it, and whether it loops. The file stays as it is. Use it for a piece the person brought, so that a story can pick it by mood.',
      parameters: { id: trackParameter, title: { type: 'string' }, mood: { type: 'string', description: 'What the piece suits, in a word or two.' }, description: { type: 'string', description: 'A note on the piece.' }, loop: { type: 'boolean', description: 'Whether it is made to be played over and over.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const { id, ...changes } = args
        const update = parseTrackUpdate(changes)
        if (Array.isArray(update)) throw new Error(update.join('; '))
        const track = await updateTrack(worldMusicFolder(record.directory), id, update)
        return { action: 'tagged', id: track.id, title: track.title, mood: track.mood, loop: track.loop } as never
      },
    }),
    defineTool({
      name: 'delete_world_music',
      description: 'Delete one piece of the world\'s music and its file. Stories that were playing it fall back to their other pieces.',
      parameters: { id: trackParameter },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        if (!await removeTrack(worldMusicFolder(record.directory), args.id)) throw new Error(`there is no piece "${args.id}"`)
        return { action: 'deleted', id: args.id } as never
      },
    }),
    defineTool({
      name: 'set_world_music_direction',
      description: 'Say how the world\'s music is handled: `authored` plays only what the author brought or made here and never makes more in play, `generated` lets stories make the pieces they need, `mixed` plays what exists and makes the rest, `off` has no music. Also the sound every piece shares and what none should have.',
      parameters: { mode: { type: 'string', enum: [...MUSIC_MODES] }, style: { type: 'string', description: `The sound every piece shares: instruments, era, production. At most ${MUSIC_TEXT_MAX.style} characters.` }, avoid: { type: 'string', description: `What no piece should have. At most ${MUSIC_TEXT_MAX.avoid} characters.` } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const before = (await readWorldInfo(record.directory)).musicDirection
        const info = await editWorldInfo(record.directory, { musicDirection: { ...before, ...args } })
        return { action: 'set', direction: info.musicDirection } as never
      },
    }),
    defineTool({
      name: 'generate_world_image',
      description: 'Make or replace the reference picture of a character, place or thing of the world from its visual identity (set that first with the world editing tools). Uses the image service and takes a minute; ask for one at a time.',
      parameters: { kind: { type: 'string', required: true, enum: ['character', 'place', 'thing'] }, key: { type: 'string', required: true, description: 'The key of the character, place or thing, as the list tools give it.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const service = deps.images()
        if (service === undefined) throw new Error('no image generation provider is selected')
        const world = { id: record.summary.id, directory: record.directory }
        if (args.kind === 'character') await generateWorldCharacterPortrait(world, args.key, service)
        else await generateWorldEntityImage(world, args.kind, args.key, service)
        return { action: 'made', kind: args.kind, key: args.key } as never
      },
    }),
  ]
}
