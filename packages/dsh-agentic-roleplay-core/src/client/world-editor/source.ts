import type { EditorClaims } from '../../shared/claims.ts'
import type { EditorHistory } from '../../shared/history.ts'
import type { GalleryTarget } from '../widgets/gallery-view/gallery-api.ts'
import type { CharacterEdit, FactionEdit, LoreEdit, PlaceEdit, PlotsEdit, RelationChange, ThingEdit, WorldState } from '../../shared/world-state.ts'

/** The claims of a story, for the person who settles what a keeper proposed. */
export interface ClaimsApi {
  list(signal: AbortSignal): Promise<EditorClaims>
  setStatus(claim: number, status: 'proposed' | 'confirmed', signal: AbortSignal): Promise<EditorClaims>
  remove(claim: number, signal: AbortSignal): Promise<EditorClaims>
}

/** Where the editor reads a world from and writes its changes to: a session's story, or a world's files. */
export interface WorldSource {
  /** The authored world this source reads, when it is one: only a world's files have fields, prompts and pictures of their own. */
  worldId?: string
  /** Only a story has claims to settle. */
  claims?: ClaimsApi
  /** Only a story has records that came from somewhere. */
  history?: { read(signal: AbortSignal): Promise<EditorHistory> }
  /** Whose gallery pictures can be chosen as a character's, a place's or a thing's picture, when it has one. */
  gallery?: GalleryTarget
  load(signal: AbortSignal): Promise<WorldState>
  /** Saves the changes of one character and answers the world as it stands after. */
  saveCharacter(key: string, edit: CharacterEdit, signal: AbortSignal): Promise<WorldState>
  savePlace(key: string, edit: PlaceEdit, signal: AbortSignal): Promise<WorldState>
  saveThing(key: string, edit: ThingEdit, signal: AbortSignal): Promise<WorldState>
  saveFaction(key: string, edit: FactionEdit, signal: AbortSignal): Promise<WorldState>
  saveLore(key: string, edit: LoreEdit, signal: AbortSignal): Promise<WorldState>
  /** Only a world's files can have entries added and removed; a session's story keeps the lore it started with. */
  addLore?(title: string, signal: AbortSignal): Promise<WorldState>
  removeLore?(key: string, signal: AbortSignal): Promise<WorldState>
  /** Only a world's files have triggers to write: the document of one as the file has it, a complete document to make or replace one by key, and removing one. */
  readTrigger?(key: string, signal: AbortSignal): Promise<Record<string, unknown>>
  writeTrigger?(key: string, document: unknown, signal: AbortSignal): Promise<WorldState>
  removeTrigger?(key: string, signal: AbortSignal): Promise<WorldState>
  savePlots(edit: PlotsEdit, signal: AbortSignal): Promise<WorldState>
  saveRelation(edit: RelationChange, signal: AbortSignal): Promise<WorldState>
  saveNarrationVoice(voice: string, signal: AbortSignal): Promise<WorldState>
  listVoices(signal: AbortSignal): Promise<{ id: string; name?: string }[]>
  /** Generate or replace the character's canonical portrait and answer the refreshed world. */
  generatePortrait(key: string, signal: AbortSignal): Promise<WorldState>
  /** Use a PNG picture the author brought as the character's portrait and answer the refreshed world. */
  uploadPortrait(key: string, file: File, signal: AbortSignal): Promise<WorldState>
  /** Generate or replace the reference picture of a place or a thing from its saved visual identity. */
  generateImage(kind: 'place' | 'thing', key: string, signal: AbortSignal): Promise<WorldState>
  /** Use a PNG picture as the reference picture of a place or a thing. */
  uploadImage(kind: 'place' | 'thing', key: string, file: File, signal: AbortSignal): Promise<WorldState>
}

/** The chat or the world is not something that can be edited: it does not exist, or is not a roleplay session. */
export class NotEditableError extends Error {}

/** What the host said when it refused an edit, in its words. */
export class RefusedEditError extends Error {}

export async function answer(response: Response): Promise<WorldState> {
  if (response.status === 404) throw new NotEditableError('not found')
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { message?: unknown; problems?: unknown } | undefined
    const problems = Array.isArray(body?.problems) ? body.problems.join('; ') : undefined
    const message = problems ?? (typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
    throw response.status === 422 ? new RefusedEditError(message) : new Error(message)
  }
  return await response.json() as WorldState
}

export async function put(url: string, edit: CharacterEdit | PlaceEdit | ThingEdit | FactionEdit | LoreEdit | PlotsEdit | RelationChange | { voice: string }, signal: AbortSignal): Promise<WorldState> {
  return await answer(await fetch(url, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(edit), signal }))
}

export async function postJson(url: string, body: { title: string }, signal: AbortSignal): Promise<WorldState> {
  return await answer(await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }))
}

export async function remove(url: string, signal: AbortSignal): Promise<WorldState> {
  return await answer(await fetch(url, { method: 'DELETE', credentials: 'same-origin', signal }))
}

export async function post(url: string, signal: AbortSignal): Promise<WorldState> {
  return await answer(await fetch(url, { method: 'POST', credentials: 'same-origin', signal }))
}

/** Sends a picture file as the body, with its name, and answers the refreshed world. */
export async function postFile(url: string, file: File, signal: AbortSignal): Promise<WorldState> {
  return await answer(await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type || 'application/octet-stream' }, body: file, signal }))
}

/** Voice discovery is optional: an unavailable or unsupported endpoint leaves manual entry usable. */
export async function listVoices(url: string, signal: AbortSignal): Promise<{ id: string; name?: string }[]> {
  const response = await fetch(url, { credentials: 'same-origin', signal })
  if (!response.ok) return []
  const value = await response.json() as unknown
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): { id: string; name?: string }[] => {
    if (typeof entry !== 'object' || entry === null || typeof (entry as { id?: unknown }).id !== 'string') return []
    const voice = entry as { id: string; name?: unknown }
    return [{ id: voice.id, ...(typeof voice.name === 'string' ? { name: voice.name } : {}) }]
  })
}
