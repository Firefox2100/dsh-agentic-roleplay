import type { Session } from '@dsh-agentic-roleplay/state'
import { defineCodec, isInteger, isRecord, readMetadata, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'

const KEY = 'triggers.judged'

/** What a model judged of a statement, and in which turn. */
export type Verdict = { holds: boolean; turn: number }

type VerdictSession = Pick<Session, 'metadata'>

const VERDICTS_CODEC: MetadataCodec<Record<string, Verdict>> = defineCodec(KEY, (value) => {
  if (!isRecord(value)) return undefined
  const verdicts: Record<string, Verdict> = {}
  for (const [statement, entry] of Object.entries(value)) {
    if (isRecord(entry) && typeof entry.holds === 'boolean' && isInteger(entry.turn)) verdicts[statement] = { holds: entry.holds, turn: entry.turn }
  }
  return verdicts
})

export function readVerdicts(session: VerdictSession): Record<string, Verdict> {
  return readMetadata(session.metadata, VERDICTS_CODEC) ?? {}
}

/** Keeps the verdicts of the given statements as they stand and drops every other: a statement no trigger waits on is no longer judged. */
export function writeVerdicts(session: VerdictSession, verdicts: Record<string, Verdict>, keep: ReadonlySet<string>): void {
  writeMetadata(session.metadata, VERDICTS_CODEC, Object.fromEntries(Object.entries(verdicts).filter(([statement]) => keep.has(statement))))
}

/** For `runTriggers`: a statement is true when its last verdict says so, and false when nobody judged it. */
export const verdictReader = (session: VerdictSession): ((statement: string) => boolean) => {
  const verdicts = readVerdicts(session)
  return statement => verdicts[statement]?.holds === true
}
