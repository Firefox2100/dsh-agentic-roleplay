/** A failure the story went on without: something in the turn or its background work could not be done. */
export interface StoryProblem {
  /** When it happened, in UTC milliseconds. */
  at: number
  /** The story's turn at the time, when it has one. */
  turn?: number
  /** What could not be done, in the words the runtime logged. */
  message: string
}

/** How many of the latest are kept and listed. */
export const MAX_PROBLEMS = 50
