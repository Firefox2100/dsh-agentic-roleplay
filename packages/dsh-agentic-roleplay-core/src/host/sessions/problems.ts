import {
  defineCodec,
  isFiniteNumber,
  isInteger,
  isRecord,
  readMetadata,
  writeMetadata,
  type MetadataCodec,
  type MetadataStore,
} from '../storage/metadata.ts'
import { MAX_PROBLEMS, type StoryProblem } from '../../shared/problems.ts'

/** Where a session keeps what its turns could not do, so that the player can see it. */
export const PROBLEMS_KEY = 'roleplay.problems'

type ProblemSession = {
  metadata: Pick<MetadataStore, 'getValue' | 'setValue'>
}

function decodeProblem(value: unknown): StoryProblem | undefined {
  if (!isRecord(value)) return undefined
  const at = value['at']
  const message = value['message']
  const turn = value['turn']
  if (!isFiniteNumber(at) || typeof message !== 'string') return undefined
  if (turn !== undefined && !isInteger(turn)) return undefined
  return { at, message, ...(turn === undefined ? {} : { turn }) }
}

export const PROBLEMS_CODEC: MetadataCodec<StoryProblem[]> = defineCodec(PROBLEMS_KEY, (value) => {
  if (!Array.isArray(value)) return undefined
  const problems = value.map(decodeProblem).filter((problem): problem is StoryProblem => problem !== undefined)
  return problems.slice(-MAX_PROBLEMS)
})

/** What the session's turns and background work could not do lately, oldest first. */
export function readProblems(session: ProblemSession): StoryProblem[] {
  return readMetadata(session.metadata, PROBLEMS_CODEC) ?? []
}

/**
 * Keep one more failure for the player to see. The same failure twice in a row is kept once, because a
 * broken setting is reported on every turn and would otherwise push everything else out of the list.
 */
export function recordProblem(session: ProblemSession, message: string, turn?: number): void {
  const held = readProblems(session)
  const last = held[held.length - 1]
  if (last !== undefined && last.message === message) return
  const problem: StoryProblem = { at: Date.now(), message, ...(turn === undefined ? {} : { turn }) }
  writeMetadata(session.metadata, PROBLEMS_CODEC, [...held, problem].slice(-MAX_PROBLEMS))
}
