import type { GalleryFilter, GalleryImage, GalleryPage } from '../../../shared/gallery.ts'
import { API_PREFIX } from '../../../shared/worlds.ts'

import type { ImageJobList } from '../../../shared/images.ts'
export type { ImageJobList }
export type { GalleryFilter, GalleryImage, GalleryPage }

/** Whose pictures: a session's, or a world's. */
export interface GalleryTarget { kind: 'sessions' | 'worlds'; id: string }

const route = (target: GalleryTarget, path = ''): string => `${API_PREFIX}/${target.kind}/gallery${path}?id=${encodeURIComponent(target.id)}`

export interface GalleryContents {
  images: GalleryImage[]
  /** Why a picture that was added could not be described, by its path. */
  failures: Record<string, string>
}

async function failure(response: Response): Promise<Error> {
  const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
  return new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
}

export async function loadGallery(target: GalleryTarget, signal: AbortSignal): Promise<GalleryContents> {
  const response = await fetch(route(target), { credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
  return await response.json() as GalleryContents
}

/** The newest pictures that match `filter`, `limit` of them from `offset`, with the counts of the whole gallery. */
export async function loadGalleryPage(target: GalleryTarget, query: { offset: number; limit: number; filter: GalleryFilter }, signal: AbortSignal): Promise<GalleryPage> {
  const response = await fetch(`${route(target)}&offset=${query.offset}&limit=${query.limit}&filter=${query.filter}`, { credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
  return await response.json() as GalleryPage
}

/** Adds a picture to the library. @returns its path. */
export async function uploadImage(target: GalleryTarget, file: File, signal: AbortSignal): Promise<string> {
  const response = await fetch(route(target, '/upload'), { method: 'POST', credentials: 'same-origin', headers: { 'x-file-name': encodeURIComponent(file.name), 'content-type': 'application/octet-stream' }, body: file, signal })
  if (!response.ok) throw await failure(response)
  return (await response.json() as { path: string }).path
}

export async function updateImage(target: GalleryTarget, path: string, update: { reusable?: boolean; description?: string; tags?: string[] }, signal: AbortSignal): Promise<GalleryImage> {
  const response = await fetch(`${route(target)}&path=${encodeURIComponent(path)}`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(update), signal })
  if (!response.ok) throw await failure(response)
  return await response.json() as GalleryImage
}

/** Makes a scene picture of a story again beside the first, with its prompt or an edited one, and its seed or a new one. @returns the new picture's path. */
export async function remakeImage(target: GalleryTarget, path: string, change: { prompt?: string; sameSeed: boolean }, signal: AbortSignal): Promise<string> {
  const response = await fetch(`${route(target, '/remake')}&path=${encodeURIComponent(path)}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change), signal })
  if (!response.ok) throw await failure(response)
  return (await response.json() as { path: string }).path
}

/** A part of a picture, in fractions of its width and height from its top left. */
export interface PictureBox { x: number; y: number; width: number; height: number }

/** Draws a story's picture again over itself with a prompt, the whole of it or only the parts marked. @returns the new picture's path. */
export async function changeImage(target: GalleryTarget, path: string, change: { prompt: string; strength: number; boxes?: PictureBox[] }, signal: AbortSignal): Promise<string> {
  const response = await fetch(`${route(target, '/change')}&path=${encodeURIComponent(path)}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change), signal })
  if (!response.ok) throw await failure(response)
  return (await response.json() as { path: string }).path
}

/** What the story's image service can do to a picture it has: draw all of it again, also only a marked part, or nothing. */
export async function editKind(target: GalleryTarget, signal: AbortSignal): Promise<'repaint' | 'inpaint' | undefined> {
  const response = await fetch(`${API_PREFIX}/${target.kind}/image-workflows?id=${encodeURIComponent(target.id)}`, { credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
  return (await response.json() as { service: { edit?: 'repaint' | 'inpaint' } }).service.edit
}

/** Has a model that reads images describe a picture of a world, replacing its description, tags and subjects. */
export async function describeImage(target: GalleryTarget, path: string, signal: AbortSignal): Promise<GalleryImage> {
  const response = await fetch(`${route(target, '/describe')}&path=${encodeURIComponent(path)}`, { method: 'POST', credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
  return await response.json() as GalleryImage
}

export const imageUrl = (target: GalleryTarget, image: GalleryImage): string => `${route(target, '/file')}&path=${encodeURIComponent(image.path)}&v=${encodeURIComponent(image.createdAt)}`

/** The picture a story is making and those it could not make. */
export async function loadImageJobs(target: GalleryTarget, signal: AbortSignal): Promise<ImageJobList> {
  const response = await fetch(`${API_PREFIX}/sessions/images/jobs?id=${encodeURIComponent(target.id)}`, { credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
  return await response.json() as ImageJobList
}

/** Stops the picture being made, or with a turn's node takes a failed one off the list. */
export async function clearImageJob(target: GalleryTarget, node: string | undefined, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${API_PREFIX}/sessions/images/jobs?id=${encodeURIComponent(target.id)}${node === undefined ? '' : `&node=${encodeURIComponent(node)}`}`, { method: 'DELETE', credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
}

/** Makes the picture of a turn again. */
export async function retryImageJob(target: GalleryTarget, node: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${API_PREFIX}/sessions/images?id=${encodeURIComponent(target.id)}&node=${encodeURIComponent(node)}`, { method: 'POST', credentials: 'same-origin', signal })
  if (!response.ok) throw await failure(response)
}
