import type { MusicDirection, MusicTrack, MusicTrackUpdate } from '../../shared/music.ts'

export interface WorldMusicView { tracks: MusicTrack[]; direction: Partial<MusicDirection>; canGenerate: boolean; job?: { mood: string; startedAt: string } }

async function failed(response: Response): Promise<Error> {
  const text = await response.text()
  try { const body = JSON.parse(text) as { message?: string; error?: string }; return new Error(body.message ?? body.error ?? text) } catch { return new Error(text || `status ${response.status}`) }
}

const address = (worldId: string, extra = ''): string => `roleplay-api/worlds/music?id=${encodeURIComponent(worldId)}${extra}`

export async function loadWorldMusic(worldId: string, signal: AbortSignal): Promise<WorldMusicView> {
  const response = await fetch(address(worldId), { signal })
  if (!response.ok) throw await failed(response)
  return await response.json() as WorldMusicView
}

export const musicFileAddress = (worldId: string, track: string): string => `roleplay-api/worlds/music/file?id=${encodeURIComponent(worldId)}&track=${encodeURIComponent(track)}`

export async function uploadWorldMusic(worldId: string, file: File, fields: { title: string; mood: string }): Promise<void> {
  const query = `&title=${encodeURIComponent(fields.title)}&mood=${encodeURIComponent(fields.mood)}&origin=uploaded`
  const response = await fetch(address(worldId, query), { method: 'POST', headers: { 'content-type': file.type }, body: file })
  if (!response.ok) throw await failed(response)
}

export async function generateWorldMusic(worldId: string, request: { mood: string; style: string; seconds?: number }): Promise<void> {
  const response = await fetch(address(worldId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
  if (!response.ok) throw await failed(response)
}

export async function changeWorldMusic(worldId: string, track: string, update: MusicTrackUpdate): Promise<void> {
  const response = await fetch(address(worldId, `&track=${encodeURIComponent(track)}`), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(update) })
  if (!response.ok) throw await failed(response)
}

export async function removeWorldMusic(worldId: string, track: string): Promise<void> {
  const response = await fetch(address(worldId, `&track=${encodeURIComponent(track)}`), { method: 'DELETE' })
  if (!response.ok) throw await failed(response)
}

export async function saveMusicDirection(worldId: string, direction: Partial<MusicDirection>): Promise<void> {
  const response = await fetch(`roleplay-api/worlds/info?id=${encodeURIComponent(worldId)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ musicDirection: direction }) })
  if (!response.ok) throw await failed(response)
}
