import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ParseResult } from '../validation.ts'
import { Reader, formatIssue } from '../validation.ts'
import { InvalidEditProblems } from '../../shared/world-state.ts'
import { subfolders } from '../folders.ts'
import { CHARACTERS_DIR } from '../characters/load.ts'
import { CHARACTER_FILE_NAME, parseCharacterFile } from '../characters/character-file.ts'
import { LOCATIONS_DIR } from '../locations/load.ts'
import { LOCATION_FILE_NAME, parseLocationFile } from '../locations/location-file.ts'
import { ITEMS_DIR } from '../items/load.ts'
import { ITEM_FILE_NAME, parseItemFile } from '../items/item-file.ts'
import { FACTIONS_DIR } from '../factions/load.ts'
import { FACTION_FILE_NAME, parseFactionFile } from '../factions/faction-file.ts'
import { LORE_DIR } from '../lore/load.ts'
import { LORE_FILE_NAME, parseLoreFile } from '../lore/lore-file.ts'
import type { EditableWorld } from '../worlds/world-editor.ts'
import { atomicWrite } from '../atomic-write.ts'
import { serialized } from '../worlds/world-file-io.ts'
import { isDeepStrictEqual } from 'node:util'

export const AUTHORED_ENTITY_KINDS = ['character', 'location', 'item', 'faction', 'lore'] as const
export type AuthoredEntityKind = typeof AUTHORED_ENTITY_KINDS[number]

type EntityDefinition = { id: string }
type Parser = (text: string, fallback: string) => ParseResult<EntityDefinition>

const formats: Record<AuthoredEntityKind, { directory: string; file: string; parse: Parser }> = {
  character: { directory: CHARACTERS_DIR, file: CHARACTER_FILE_NAME, parse: parseCharacterFile },
  location: { directory: LOCATIONS_DIR, file: LOCATION_FILE_NAME, parse: parseLocationFile },
  item: { directory: ITEMS_DIR, file: ITEM_FILE_NAME, parse: parseItemFile },
  faction: { directory: FACTIONS_DIR, file: FACTION_FILE_NAME, parse: parseFactionFile },
  lore: { directory: LORE_DIR, file: LORE_FILE_NAME, parse: parseLoreFile },
}

/** Keys become folder names and image paths: letters (any script), digits, marks, `.`, `_` and `-`, starting with a letter or digit. */
const NEW_KEY = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]{0,99}$/u

function validNewKey(key: string): boolean {
  return NEW_KEY.test(key)
}

async function find(world: EditableWorld, kind: AuthoredEntityKind, key: string): Promise<{ folder: string; file: string } | undefined> {
  const format = formats[kind]
  const root = join(world.directory, format.directory)
  for (const folder of await subfolders(root)) {
    const file = join(root, folder, format.file)
    try {
      const parsed = format.parse(await readFile(file, 'utf8'), folder)
      if (parsed.ok && parsed.value.id === key) return { folder, file }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return undefined
}

const LISTED_KEYS = 12

/** The refusal for a key that names nothing: it lists the keys there are, since a model that wrote a display name for a key needs the real ones. */
async function missing(world: EditableWorld, kind: AuthoredEntityKind, key: string): Promise<InvalidEditProblems> {
  const format = formats[kind]
  const root = join(world.directory, format.directory)
  const keys: string[] = []
  for (const folder of await subfolders(root)) {
    try {
      const parsed = format.parse(await readFile(join(root, folder, format.file), 'utf8'), folder)
      if (parsed.ok) keys.push(parsed.value.id)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const shown = keys.slice(0, LISTED_KEYS).join(', ')
  const known = keys.length === 0 ? `the world has no ${kind} yet` : `the ${kind} keys are: ${shown}${keys.length > LISTED_KEYS ? `, and ${keys.length - LISTED_KEYS} more` : ''}`
  return new InvalidEditProblems([`there is no ${kind} "${key}": a key is the stable id, not the display name; ${known} (list_${kind === 'location' ? 'locations' : kind === 'lore' ? 'lore' : `${kind}s`} shows them all)`])
}

/** What a write may do with fields the format does not read: they never reach a story, so the assistant is told to put the words where they are read (`unread-fields` finds them in a world that has them). */
export interface WriteOptions {
  refuseUnread?: boolean
  /** Only check what would be written: nothing is. */
  dryRun?: boolean
  /** The document shown when the user was asked to approve the edit. */
  expected?: { document: unknown }
}

function checkRevision(stored: unknown, expected: WriteOptions['expected']): void {
  if (expected !== undefined && !isDeepStrictEqual(stored, expected.document)) {
    throw new InvalidEditProblems(['the document changed while approval was pending; read it again and request a new approval'])
  }
}

async function readDocument(file: string): Promise<unknown> {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) as unknown
}

function unreadProblem(kind: AuthoredEntityKind, text: string, key: string): string | undefined {
  let parsed = false
  const { unread, read } = Reader.unreadBy(() => { parsed = formats[kind].parse(text, key).ok })
  if (!parsed || unread.length === 0) return undefined
  return `${unread.join(', ')} ${unread.length === 1 ? 'is' : 'are'} not read by anything, so a story would never see ${unread.length === 1 ? 'it' : 'them'}: put the words in the field that holds them. The fields a ${kind} reads: ${read.join(', ')}`
}

function serializeDocument(kind: AuthoredEntityKind, key: string, value: unknown, options: WriteOptions = {}): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidEditProblems(['document must be a JSON object'])
  const document = { ...(value as Record<string, unknown>), id: key }
  const text = `${JSON.stringify(document, null, 2)}\n`
  const parsed = formats[kind].parse(text, key)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const unread = options.refuseUnread === true ? unreadProblem(kind, text, key) : undefined
  if (unread !== undefined) throw new InvalidEditProblems([unread])
  return text
}


export async function readAuthoredEntityDocument(world: EditableWorld, kind: AuthoredEntityKind, key: string): Promise<unknown> {
  const found = await find(world, kind, key)
  if (found === undefined) throw await missing(world, kind, key)
  return await readDocument(found.file)
}

export async function createAuthoredEntity(world: EditableWorld, kind: AuthoredEntityKind, key: string, document: unknown, options: WriteOptions = {}): Promise<void> {
  return await serialized(world.directory, async () => {
    if (!validNewKey(key)) throw new InvalidEditProblems(['key must be letters (any script), digits, ".", "_" or "-", starting with a letter or digit, at most 100 characters (no brackets, spaces or slashes)'])
    if (await find(world, kind, key) !== undefined) throw new InvalidEditProblems([`the ${kind} "${key}" already exists: change it with update_world_element (only the fields that change) or replace_world_element (the whole document)`])
    const format = formats[kind]
    const root = join(world.directory, format.directory)
    const folder = join(root, key)
    const text = serializeDocument(kind, key, document, options)
    if (options.dryRun === true) return
    await mkdir(root, { recursive: true })
    await mkdir(folder, { recursive: false })
    try {
      await writeFile(join(folder, format.file), text, { flag: 'wx' })
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  })
}

export async function replaceAuthoredEntity(world: EditableWorld, kind: AuthoredEntityKind, key: string, document: unknown, options: WriteOptions = {}): Promise<void> {
  return await serialized(world.directory, async () => {
    const found = await find(world, kind, key)
    if (found === undefined) throw await missing(world, kind, key)
    if (options.expected !== undefined) checkRevision(await readDocument(found.file), options.expected)
    const text = serializeDocument(kind, key, document, options)
    if (options.dryRun === true) return
    await atomicWrite(found.file, text)
  })
}

/**
 * A change written as the fields that differ (JSON merge patch): an object is merged into the stored one field by field, `null` removes a field, and a list or a value replaces what was there whole.
 * @throws {InvalidEditProblems} when the change is not an object.
 */
export function mergeChanges(stored: unknown, changes: unknown): unknown {
  if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) return changes
  const base: Record<string, unknown> = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? { ...stored as Record<string, unknown> } : {}
  for (const [field, value] of Object.entries(changes as Record<string, unknown>)) {
    if (value === null) delete base[field]
    else base[field] = mergeChanges(base[field], value)
  }
  return base
}

/** Changes some fields of an entity's document and checks the result as a replacement is checked. */
export async function updateAuthoredEntity(world: EditableWorld, kind: AuthoredEntityKind, key: string, changes: unknown, options: WriteOptions = {}): Promise<void> {
  return await serialized(world.directory, async () => {
    if (typeof changes !== 'object' || changes === null || Array.isArray(changes) || Object.keys(changes).length === 0) throw new InvalidEditProblems(['changes must be an object holding the fields to change (null removes a field)'])
    const found = await find(world, kind, key)
    if (found === undefined) throw await missing(world, kind, key)
    const stored = await readDocument(found.file)
    checkRevision(stored, options.expected)
    const text = serializeDocument(kind, key, mergeChanges(stored, changes), options)
    if (options.dryRun !== true) await atomicWrite(found.file, text)
  })
}

/** Deletions remain recoverable without making the trash visible to the world loaders. */
export async function deleteAuthoredEntity(world: EditableWorld, kind: AuthoredEntityKind, key: string, expected?: WriteOptions['expected']): Promise<string> {
  return await serialized(world.directory, async () => {
    const found = await find(world, kind, key)
    if (found === undefined) throw await missing(world, kind, key)
    if (expected !== undefined) checkRevision(await readDocument(found.file), expected)
    const trash = join(world.directory, '.trash', formats[kind].directory)
    await mkdir(trash, { recursive: true })
    const destination = join(trash, `${found.folder}-${Date.now()}-${randomUUID()}`)
    await rename(dirname(found.file), destination)
    return destination
  })
}
