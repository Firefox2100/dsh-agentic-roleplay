import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'
import { detachedSession } from './detached.ts'
import type { NarrationSegment } from '../../shared/narration.ts'
import { pathTo, type Timeline } from '../../shared/timeline.ts'
import { atomicWriteSync } from '../atomic-write.ts'
import { appendEmptyTurn, appendNarratedTurn, type TurnSeqs } from './opening.ts'

/** The unknown seq of a turn that is not in the log. */
const NOT_IN_LOG = -1

export interface RebuiltChat {
  events: readonly SessionEvent[]
  /** Where each turn on the way to the head stands in the rebuilt log. */
  seqs: ReadonlyMap<string, TurnSeqs>
}

/**
 * The log of a chat made again from what the session folder keeps: the opening, then each turn from the first to the head as the player
 * said it and as it was delivered. The turns keep their numbers, so the story's own records (written under those numbers) and the next
 * turn agree with the log. The model's tool traffic is not kept; the story's state is in the database, not in the conversation.
 */
export function rebuildChat(opening: readonly NarrationSegment[], timeline: Timeline, openingTurn = 1, dataService?: SessionDataService): RebuiltChat {
  const session = detachedSession('rebuilt', dataService)
  for (let earlier = 1; earlier < openingTurn; earlier += 1) appendEmptyTurn(session, earlier)
  appendNarratedTurn(session, openingTurn, { segments: [...opening], repaired: false })
  const seqs = new Map<string, TurnSeqs>()
  let last = openingTurn
  for (const node of pathTo(timeline, timeline.head)) {
    if (node.output === undefined) continue
    // The log wants consecutive turns, and a turn the story left (a regenerated one) is not on the way to the head: it stays as an empty turn.
    for (let skipped = last + 1; skipped < node.turn; skipped += 1) appendEmptyTurn(session, skipped)
    seqs.set(node.id, appendNarratedTurn(session, node.turn, node.output, node.player))
    last = node.turn
  }
  return { events: session.snapshotEvents(), seqs }
}

/** The timeline with its turns pointed at the rebuilt log; a turn the log does not hold is marked as not in it. */
export function repointTimeline(timeline: Timeline, seqs: ReadonlyMap<string, TurnSeqs>): Timeline {
  return {
    ...timeline,
    nodes: timeline.nodes.map(({ startSeq: _start, endSeq: _end, noticeSeq: _notice, ...node }) => {
      const at = seqs.get(node.id)
      return at === undefined
        ? { ...node, userSeq: NOT_IN_LOG }
        : { ...node, userSeq: at.userSeq ?? NOT_IN_LOG, startSeq: at.startSeq, endSeq: at.endSeq }
    }),
  }
}

export const OPENING_FILE = 'opening.json'

/** What a story opens with when its world gives no opening: a chat with nothing in it is DSH's start screen, which has none of the story's tabs. */
export const DEFAULT_OPENING = 'The story begins.'

/** Keeps the opening in the session folder: it is not in the database, and a chat made again must begin with it. */
export function writeOpening(folder: string, opening: readonly NarrationSegment[]): void {
  atomicWriteSync(join(folder, OPENING_FILE), JSON.stringify(opening))
}

/** The opening a session began with, or nothing for a session made before it was kept. */
export function readOpening(folder: string): NarrationSegment[] | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, OPENING_FILE), 'utf8')) as NarrationSegment[]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export const CHAPTER_FILE = 'chapter.json'

/**
 * Where a story that continues another begins: the chat turn its opening has in its chat, which follows the last turn
 * of the story it came from. This is a chat turn (DSH's numbering), not the story's own count of turns; see "Turn
 * numbers" in `docs/docs/specifications/turn-engine.md`.
 */
export interface ChapterOrigin {
  openingTurn: number
  from: { id: string; name: string }
  createdAt: string
}

export function writeChapter(folder: string, origin: ChapterOrigin): void {
  atomicWriteSync(join(folder, CHAPTER_FILE), JSON.stringify(origin))
}

/** The chapter a story is, or nothing for a story that begins a world. */
export function readChapter(folder: string): ChapterOrigin | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, CHAPTER_FILE), 'utf8')) as ChapterOrigin
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
