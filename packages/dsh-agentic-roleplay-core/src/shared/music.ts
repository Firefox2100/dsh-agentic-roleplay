/** Where a piece of music came from: the world's author made or chose it, a person put a file in, or a music service made it. */
export const MUSIC_ORIGINS = ['authored', 'uploaded', 'generated'] as const
export type MusicOrigin = typeof MUSIC_ORIGINS[number]

/** What a world says about its music: none, only what the author brought, only what is generated, or both. */
export const MUSIC_MODES = ['off', 'authored', 'generated', 'mixed'] as const
export type MusicMode = typeof MUSIC_MODES[number]

/** When a story's music is made: by itself between turns, at any time (a service that competes with nothing here), only when asked, or ahead of play. */
export const MUSIC_WHEN = ['auto', 'idle', 'anytime', 'manual', 'pregenerate'] as const
export type MusicWhen = typeof MUSIC_WHEN[number]

/** The moods a world's starter set covers: one piece each, so that play has something to fit to every turn of the story. */
export const STARTER_MOODS = ['calm', 'tense', 'sad', 'joyful', 'mysterious'] as const

export const MUSIC_TEXT_MAX = { style: 400, avoid: 300, title: 120, mood: 60, description: 600 } as const
export const MUSIC_SECONDS = { min: 10, max: 240 } as const
export const MAX_MUSIC_TRACKS = 200

/** How a world's music sounds and where it comes from; kept once instead of being invented at each piece. */
export interface MusicDirection {
  mode: MusicMode
  /** The sound every piece shares: instruments, era, production (for example "acoustic folk, lute and fiddle"). */
  style: string
  /** What no piece should have. */
  avoid: string
}

export const MUSIC_DIRECTION_DEFAULTS: MusicDirection = { mode: 'off', style: '', avoid: '' }

/** One piece of a world's or a story's music, as its folder's manifest holds it. */
export interface MusicTrack {
  /** Names the file (`<id>.<extension>`), so it never changes. */
  id: string
  title: string
  /** What the piece suits, in a word or two (`calm`, `tense chase`): a story's music is picked by this. */
  mood: string
  /** The words it was made from, or the author's note on it. */
  description: string
  /** The file's name inside the music folder. */
  file: string
  mediaType: string
  seconds: number
  origin: MusicOrigin
  /** Whether it is made to be played over and over (most background music) or is a stinger played once. */
  loop: boolean
  seed?: number
  createdAt: string
}

export interface MusicManifest { tracks: MusicTrack[] }

/** A track as the pages list it: where it lives and what to open for it. */
export interface MusicTrackView extends MusicTrack {
  /** `world` pieces are the author's and shared by every story of the world; `story` pieces are this story's own. */
  source: 'world' | 'story'
}

export interface MusicJobView { target: 'world' | 'story'; mood: string; startedAt: string }

/** What the player and the editors read about a story's or world's music. */
export interface MusicStatus {
  mode: 'off' | 'library' | 'generate'
  tracks: MusicTrackView[]
  /** The piece that should be playing now, with the turn it was chosen at. */
  current?: { id: string; mood: string; turn: number; source: 'world' | 'story' }
  job?: MusicJobView
  failures: { mood: string; message: string; at: string }[]
  /** Whether a music service is selected, so that generating can be offered. */
  canGenerate: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const FILE_KEYS = { mode: 'mode', style: 'style', avoid: 'avoid' } as const

/** Reads a world's `music_direction`; what it leaves out is not chosen, and every unknown name or unusable value is a problem. */
export function parseMusicDirection(value: unknown, where: string, problems: string[]): Partial<MusicDirection> {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) { problems.push(`${where} must be an object`); return {} }
  const direction: Partial<MusicDirection> = {}
  for (const key of Object.keys(value)) if (!(key in FILE_KEYS)) problems.push(`${where}.${key} is not part of a music direction (${Object.keys(FILE_KEYS).join(', ')})`)
  const mode = value['mode']
  if (mode !== undefined) {
    if (typeof mode !== 'string' || !(MUSIC_MODES as readonly string[]).includes(mode)) problems.push(`${where}.mode must be one of ${MUSIC_MODES.join(', ')}`)
    else direction.mode = mode as MusicMode
  }
  for (const field of ['style', 'avoid'] as const) {
    const text = value[field]
    if (text === undefined) continue
    if (typeof text !== 'string' || text.length > MUSIC_TEXT_MAX[field]) problems.push(`${where}.${field} must be text of at most ${MUSIC_TEXT_MAX[field]} characters`)
    else direction[field] = text
  }
  return direction
}

/** A music direction as a world file writes it, leaving out what is not chosen. */
export function musicDirectionToFile(direction: Partial<MusicDirection>): Record<string, string> {
  return Object.fromEntries((Object.keys(FILE_KEYS) as (keyof MusicDirection)[]).flatMap(field => (direction[field] === undefined || direction[field] === '' || (field === 'mode' && direction.mode === 'off') ? [] : [[field, direction[field]] as [string, string]])))
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export const isTrackId = (value: unknown): value is string => typeof value === 'string' && SAFE_ID.test(value)

/** Reads a folder's manifest; a track that cannot be read is a problem, never silently dropped, so that nothing the person brought is lost by a typo. */
export function parseManifest(value: unknown, problems: string[]): MusicManifest {
  if (!isRecord(value) || !Array.isArray(value['tracks'])) { problems.push('the manifest must be an object with a list of tracks'); return { tracks: [] } }
  const tracks: MusicTrack[] = []
  const seen = new Set<string>()
  value['tracks'].forEach((entry: unknown, index) => {
    const where = `tracks[${index}]`
    if (!isRecord(entry)) { problems.push(`${where} must be an object`); return }
    const { id, title, mood, description, file, mediaType, seconds, origin, loop, seed, createdAt } = entry
    if (!isTrackId(id)) { problems.push(`${where}.id must be lower case letters, digits and hyphens`); return }
    if (seen.has(id)) { problems.push(`${where}.id "${id}" is used twice`); return }
    if (typeof file !== 'string' || file.includes('/') || file.includes('\\') || file.startsWith('.') || file === '') { problems.push(`${where}.file must be a file name`); return }
    if (typeof title !== 'string' || typeof mood !== 'string' || typeof description !== 'string' || typeof mediaType !== 'string' || typeof createdAt !== 'string') { problems.push(`${where} lacks text for title, mood, description, mediaType or createdAt`); return }
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) { problems.push(`${where}.seconds must be a number`); return }
    if (typeof origin !== 'string' || !(MUSIC_ORIGINS as readonly string[]).includes(origin)) { problems.push(`${where}.origin must be one of ${MUSIC_ORIGINS.join(', ')}`); return }
    seen.add(id)
    tracks.push({ id, title, mood, description, file, mediaType, seconds, origin: origin as MusicOrigin, loop: loop !== false, ...typeof seed === 'number' ? { seed } : {}, createdAt })
  })
  return { tracks }
}

/** What a person may change about a track: its words, never its file or origin. */
export interface MusicTrackUpdate { title?: string; mood?: string; description?: string; loop?: boolean }

/** Reads an update; every field that is there is checked. @returns the update, or the problems with it. */
export function parseTrackUpdate(value: unknown): MusicTrackUpdate | string[] {
  if (!isRecord(value)) return ['send an object']
  const problems: string[] = []
  const update: MusicTrackUpdate = {}
  for (const key of Object.keys(value)) if (!['title', 'mood', 'description', 'loop'].includes(key)) problems.push(`${key} cannot be changed`)
  for (const field of ['title', 'mood', 'description'] as const) {
    const text = value[field]
    if (text === undefined) continue
    if (typeof text !== 'string' || text.length > MUSIC_TEXT_MAX[field]) problems.push(`${field} must be text of at most ${MUSIC_TEXT_MAX[field]} characters`)
    else update[field] = text
  }
  if (value['loop'] !== undefined) { if (typeof value['loop'] !== 'boolean') problems.push('loop must be true or false'); else update.loop = value['loop'] }
  return problems.length > 0 ? problems : update
}
