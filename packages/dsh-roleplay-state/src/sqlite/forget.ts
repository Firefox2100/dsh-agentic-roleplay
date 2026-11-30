import type { SqlDatabase } from '../driver/types.ts'

/** What of a story's records may be let go of, each independently. */
export interface Forgetting {
  /** Events and what the characters took in of them, beliefs, summaries, what was claimed, the history of relationships and beliefs, and the recall index. */
  memory?: boolean
  /** The values the story tracks go back to their defaults; a feeling goes back to the character's temperament. */
  values?: boolean
  /** Every thread, open or settled. */
  threads?: boolean
}

/**
 * Let go of parts of a story's records, together or not at all. What pointed at an event keeps existing without it (a claim, a thread, a piece of
 * knowledge simply no longer says where it came from), as the schema's own rules for removing an event say.
 * @param resetVectors - forgets the stored embeddings and what fixes their model, which belong to the recall index that is emptied.
 */
export function forget(db: SqlDatabase, parts: Forgetting, resetVectors: () => void): void {
  db.transaction(() => {
    if (parts.memory === true) {
      resetVectors()
      db.exec('DELETE FROM recall_fts; DELETE FROM recall_items;')
      db.exec('DELETE FROM claim_questions; DELETE FROM claims;')
      db.exec('DELETE FROM events; DELETE FROM memories; DELETE FROM summaries; DELETE FROM pending_commits;')
      db.exec('DELETE FROM relationship_log; DELETE FROM memory_history;')
    }
    if (parts.values === true) {
      db.exec('DELETE FROM variable_values WHERE baseline IS NULL; UPDATE variable_values SET value = baseline WHERE baseline IS NOT NULL;')
    }
    if (parts.threads === true) db.exec('DELETE FROM story_threads;')
  })
}
