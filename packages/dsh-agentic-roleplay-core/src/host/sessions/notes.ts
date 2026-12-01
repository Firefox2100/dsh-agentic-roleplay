import { existsSync } from 'node:fs'
import { isSessionId, sessionDatabase } from '@dsh-agentic-roleplay/state'
import { NOTE_KINDS, type Note } from '../../shared/notes.ts'
import { defineCodec, readMetadata, writeMetadata, type MetadataCodec, type MetadataStore } from '../storage/metadata.ts'
import { SessionNotFoundError } from './errors.ts'

const KEY = 'notes'

interface NoteSession {
  metadata: Pick<MetadataStore, 'getValue' | 'setValue'>
  pendingCommits?: { list(): readonly unknown[] }
}

const isNote = (value: unknown): value is Note => {
  if (typeof value !== 'object' || value === null) return false
  const note = value as Record<string, unknown>
  return NOTE_KINDS.includes(note['kind'] as Note['kind']) && typeof note['turn'] === 'number'
    && Array.isArray(note['lines']) && note['lines'].every(line => typeof line === 'string')
}

export const NOTES_CODEC: MetadataCodec<Note[]> = defineCodec<Note[]>(KEY, value => {
  if (!Array.isArray(value)) return undefined
  return value.filter(isNote)
})

/** The notes of a session, at most one per kind. */
export function readNotes(session: NoteSession): Note[] {
  return readMetadata(session.metadata, NOTES_CODEC) ?? []
}

/** Replaces the note of the same kind. */
export function putNote(session: NoteSession, note: Note): void {
  writeMetadata(session.metadata, NOTES_CODEC, [...readNotes(session).filter(existing => existing.kind !== note.kind), note])
}

/** The most lines one note keeps: what is past it is not told. */
const MAX_NOTE_LINES = 8

/** Adds lines to the note of the kind when it is of the same turn, else starts it. */
export function addToNote(session: NoteSession, kind: Note['kind'], turn: number, lines: readonly string[]): void {
  if (lines.length === 0) return
  const existing = readNotes(session).find(note => note.kind === kind && note.turn === turn)
  putNote(session, { kind, turn, lines: [...(existing?.lines ?? []), ...lines].slice(0, MAX_NOTE_LINES) })
}

/** Removes every note: they belong to the turn that made them. */
export function clearNotes(session: NoteSession): void {
  if (readNotes(session).length > 0) writeMetadata(session.metadata, NOTES_CODEC, [])
}

export interface NotesDeps {
  sessionsDir: () => string
  open: (id: string) => NoteSession
}

/**
 * The notes of a session, for the player's screen.
 * @throws {SessionNotFoundError} when the id names no session.
 */
export function notesOfSession(deps: NotesDeps, id: string): Note[] {
  if (!isSessionId(id) || !existsSync(sessionDatabase(deps.sessionsDir(), id))) throw new SessionNotFoundError(`no session "${id}"`)
  const session = deps.open(id)
  const waiting = session.pendingCommits?.list().length ?? 0
  return waiting === 0 ? readNotes(session) : [...readNotes(session), { kind: 'unwritten', turn: 0, lines: [], count: waiting }]
}
