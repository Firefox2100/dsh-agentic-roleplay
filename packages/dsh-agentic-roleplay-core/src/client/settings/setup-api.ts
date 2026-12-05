import { API_PREFIX } from '../../shared/worlds.ts'

/** The ids of the plugin rows the profile holds more than once; empty when the profile is as it should be. */
export async function loadRedundantLayers(signal: AbortSignal): Promise<string[]> {
  const response = await fetch(`${API_PREFIX}/setup`, { credentials: 'same-origin', signal })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
  const body = await response.json() as { redundantLayers?: unknown }
  return Array.isArray(body.redundantLayers) ? body.redundantLayers.filter((id): id is string => typeof id === 'string') : []
}

/** What the smaller copies of pictures take, and whether the host can make them. */
export interface PictureCache { bytes: number; files: number; limit: number; available: boolean }

export async function pictureCache(signal: AbortSignal, clear = false): Promise<PictureCache> {
  const response = await fetch(`${API_PREFIX}/images/cache`, { method: clear ? 'DELETE' : 'GET', credentials: 'same-origin', signal })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
  return await response.json() as PictureCache
}
