/** What a turn that is being played is waiting for, besides the game master's own writing. */
export const PROGRESS_LABELS = ['characters', 'author', 'records', 'checking'] as const
export type ProgressLabel = (typeof PROGRESS_LABELS)[number]

export interface TurnProgress {
  label: ProgressLabel
  /** Who or what, when it helps: the names of the characters being asked. */
  detail?: string
  /** Whole seconds it has been waiting. */
  seconds: number
}
