import type { MusicStatus } from '../../shared/music.ts'

const idOf = (sessionId: string): string => (sessionId.startsWith('session-') ? sessionId.slice(8) : sessionId)

/** What a story's music stands at; nothing for a chat that is not a story. */
export async function readMusic(sessionId: string): Promise<MusicStatus | undefined> {
  const response = await fetch(`roleplay-api/sessions/music?id=${encodeURIComponent(idOf(sessionId))}`)
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`the music could not be read (${response.status})`)
  return await response.json() as MusicStatus
}

/** Where a piece of a story is played from; the page asks for byte ranges, which the host answers. */
export function musicFileUrl(sessionId: string, track: string, source: 'world' | 'story'): string {
  return `roleplay-api/sessions/music/file?id=${encodeURIComponent(idOf(sessionId))}&track=${encodeURIComponent(track)}&source=${source}`
}

const base = (sessionId: string): string => `roleplay-api/sessions/music?id=${encodeURIComponent(idOf(sessionId))}`

async function checked(response: Response): Promise<void> {
  if (response.ok) return
  const text = await response.text()
  let message = text
  try { const body = JSON.parse(text) as { message?: string }; message = body.message ?? text } catch { /* plain text */ }
  throw new Error(message || `status ${response.status}`)
}

export async function playMusic(sessionId: string, track: string, source: 'world' | 'story'): Promise<void> {
  await checked(await fetch(base(sessionId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ play: track, source }) }))
}

export async function makeMusic(sessionId: string, request: { mood: string; style: string }): Promise<void> {
  await checked(await fetch(base(sessionId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, target: 'story' }) }))
}

export async function removeStoryMusic(sessionId: string, track: string): Promise<void> {
  await checked(await fetch(`${base(sessionId)}&track=${encodeURIComponent(track)}&source=story`, { method: 'DELETE' }))
}
