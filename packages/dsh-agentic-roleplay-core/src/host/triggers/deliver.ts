import type { Session } from '@dsh-agentic-roleplay/state'
import type { TriggerNote } from 'dsh-roleplay-model'
import { defineCodec, isInteger, isRecord, readMetadata, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'

const KEY = 'triggers.withdrawn'
/** The reasons kept for notes that were withdrawn: the latest of them. */
const KEPT = 100

type DeliverySession = Pick<Session, 'metadata' | 'triggers' | 'deliverNotes' | 'transaction'>

interface Withdrawn {
  note: number
  reason: string
}

const WITHDRAWN_CODEC: MetadataCodec<Withdrawn[]> = defineCodec<Withdrawn[]>(KEY, (value) => {
  if (!Array.isArray(value)) return undefined
  const entries: Withdrawn[] = []
  for (const entry of value) {
    if (isRecord(entry) && isInteger(entry.note) && typeof entry.reason === 'string') entries.push({ note: entry.note, reason: entry.reason })
  }
  return entries
})

/** Why a note was withdrawn instead of told, by the number of the note. */
export function readWithdrawn(session: Pick<Session, 'metadata'>): Record<number, string> {
  const stored = readMetadata(session.metadata, WITHDRAWN_CODEC) ?? []
  return Object.fromEntries(stored.map(entry => [entry.note, entry.reason]))
}

/**
 * Tells these notes as the story stands now: each is written from the story at this moment, and one that no longer applies is let go and the
 * reason kept (`readWithdrawn`). @returns what is to be told, with the number of its note.
 */
export function deliverNow(session: DeliverySession, notes: readonly TriggerNote[], clock: { now: number; zone: string }): { id: number; text: string }[] {
  const { shown, withdrawn } = session.deliverNotes(notes, clock)
  if (withdrawn.length > 0) {
    session.transaction(() => {
      for (const { note } of withdrawn) session.triggers.resolveNote(note.id, 'lapsed')
      const before = readMetadata(session.metadata, WITHDRAWN_CODEC) ?? []
      writeMetadata(session.metadata, WITHDRAWN_CODEC, [...before, ...withdrawn.map(({ note, reason }) => ({ note: note.id, reason }))].slice(-KEPT))
    })
  }
  return shown.map(({ note, text }) => ({ id: note.id, text }))
}
