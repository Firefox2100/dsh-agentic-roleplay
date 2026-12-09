import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import type { MusicTrackView } from '../../shared/music.ts'
import { runChild, type ChildSampling } from '../agents/child.ts'
import { promptFor } from '../prompts/access.ts'
import { fitting } from './library.ts'

export const MUSIC_RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: {
    reason: { type: 'string', description: 'One short sentence, written first: what the scene feels like now and whether that differs from the music playing.' },
    action: { type: 'string', enum: ['keep', 'switch', 'make'], description: 'keep the music playing, switch to an existing piece, or make a new piece.' },
    feeling: { type: 'string', description: 'The feeling of the scene in one or two words.' },
    piece: { type: 'string', description: 'For switch: the id of the existing piece to play.' },
    style: { type: 'string', description: 'For make: English style tags for the music model, comma-separated: genre, instruments, tempo, mood.' },
    bpm: { type: 'integer', description: 'For make: the tempo in beats per minute.' },
    key: { type: 'string', description: 'For make: the key, such as D minor.' },
  },
  required: ['reason', 'action', 'feeling'],
  additionalProperties: false,
}

export interface MusicAnswer { reason: string; action: 'keep' | 'switch' | 'make'; feeling: string; piece?: string; style?: string; bpm?: number; key?: string }

export type MusicChoice =
  | { action: 'keep' }
  | { action: 'switch'; piece: MusicTrackView; feeling: string }
  | { action: 'make'; feeling: string; style: string; bpm?: number; key?: string }

export interface MusicDirectorJob {
  parent: Agent
  signal: AbortSignal
  language: string
  /** What the player read of the turn. */
  scene: string
  place: string
  time: string
  current?: { id: string; mood: string }
  pieces: readonly MusicTrackView[]
  /** Whether a new piece may be made if none fits. */
  canMake: boolean
  /** The world's sound and what it avoids, when it says. */
  sound?: { style: string; avoid: string }
  sampling?: ChildSampling
  reasoningEffort?: string
}

/** The request the director is given: only what differs from one ask to the next, so that its persona stays the start of every request. */
export function directorPrompt(job: Pick<MusicDirectorJob, 'scene' | 'place' | 'time' | 'current' | 'pieces' | 'canMake' | 'sound'>): string {
  const list = job.pieces.length === 0 ? '(none yet)' : job.pieces.map(piece => `- ${piece.id}: ${piece.mood} (${piece.title})`).join('\n')
  return [
    `Playing now: ${job.current === undefined ? 'nothing' : `${job.current.id} (${job.current.mood})`}`,
    `Pieces that exist:\n${list}`,
    `New pieces may be made: ${job.canMake ? 'yes' : 'no'}`,
    ...job.sound === undefined || (job.sound.style === '' && job.sound.avoid === '') ? [] : [`The world's sound: ${job.sound.style}${job.sound.avoid === '' ? '' : `; avoid: ${job.sound.avoid}`}`],
    ...job.place === '' ? [] : [`Place: ${job.place}`],
    ...job.time === '' ? [] : [`Time: ${job.time}`],
    `What the player just read:\n${job.scene}`,
  ].join('\n\n')
}

/**
 * What to do with an answer: a piece that does not exist is replaced by the closest one by feeling, a new piece that may not be made by the closest existing one, and
 * a switch to what already plays is a keep. A model's slip never plays a piece that is not there or makes one that is forbidden.
 */
export function chooseFrom(answer: MusicAnswer, pieces: readonly MusicTrackView[], current: { id: string } | undefined, canMake: boolean): MusicChoice {
  const nearest = (): MusicTrackView | undefined => fitting(pieces, answer.feeling).find(piece => piece.id !== current?.id)
  const named = (text: string | undefined): MusicTrackView | undefined => {
    const wanted = text?.trim().toLowerCase()
    return wanted === undefined || wanted === '' ? undefined : pieces.find(piece => piece.id === text) ?? pieces.find(piece => [piece.id, piece.mood, piece.title].some(name => name.toLowerCase() === wanted))
  }
  const play = (piece: MusicTrackView | undefined): MusicChoice => (piece === undefined || piece.id === current?.id ? { action: 'keep' } : { action: 'switch', piece, feeling: answer.feeling })
  if (answer.action === 'keep') return { action: 'keep' }
  if (answer.action === 'switch') return play(named(answer.piece) ?? nearest())
  const style = (answer.style ?? '').trim()
  if (!canMake || style === '') return play(nearest())
  const existing = fitting(pieces, answer.feeling).find(piece => piece.id !== current?.id)
  if (existing !== undefined) return play(existing)
  return { action: 'make', feeling: answer.feeling.trim(), style, ...answer.bpm === undefined ? {} : { bpm: answer.bpm }, ...answer.key === undefined || answer.key.trim() === '' ? {} : { key: answer.key.trim() } }
}

/** Whether the scene's feeling has changed, and which piece or new piece suits it now, as a helper with no tools judges it from what the player read. */
export async function directMusic(job: MusicDirectorJob): Promise<MusicChoice> {
  const limits: { reasoningEffort?: string; sampling?: ChildSampling } = {}
  if (job.reasoningEffort !== undefined) limits.reasoningEffort = job.reasoningEffort
  if (job.sampling !== undefined) limits.sampling = job.sampling
  const answer = await runChild<MusicAnswer>({ parent: job.parent, signal: job.signal, ...limits, persona: promptFor(job.parent, 'roleplay/music-director', job.language), prompt: directorPrompt(job), result: MUSIC_RESULT, unenforced: ['feeling'], maxCalls: 2 })
  return chooseFrom(answer, job.pieces, job.current, job.canMake)
}
