import type { TurnProgress } from '../../shared/progress.ts'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Boundaries } from './boundaries.ts'
import { defaultBoundaries } from './defaults.ts'
import type { Timelines } from '../timeline/service.ts'
import type { ImageJobs } from '../images/jobs.ts'
import type { MusicJobs } from '../music/jobs.ts'
import { MasterRecovery } from './recovery.ts'
import type { ModelResidency } from '../residency/residency.ts'
import type { AsideRequest, AsideStatus } from '../../shared/aside.ts'
import type { RecallPreview, RecallPreviewRequest } from '../../shared/recall-preview.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    roleplayOrchestration: RoleplayOrchestration
  }
}

/**
 * The extension points of a roleplay turn. Another plugin changes how the turn
 * behaves by replacing a boundary; the change applies from the next call on.
 */
export class RoleplayOrchestration extends Service {
  private current: Boundaries = defaultBoundaries()

  /** The game master's steps that were run again after a call that could not be read, and the output they were left. */
  readonly recovery = new MasterRecovery()

  /** Resolves once the records of a chat's recorded rounds are written (or have failed): the writing goes on behind the story, so what needs them waits here. */
  settle: (chat: string) => Promise<void> = () => Promise.resolve()

  /** Resolves once the chat's story is free: a turn waits here while the story is being synced. */
  unitFree: (chat: string) => Promise<void> = () => Promise.resolve()

  /** Resolves once nothing of the chat writes to its story in the background (the records, the made-up things, the characters away, the suggestions); there while the orchestration is. */
  quiesce: (chat: string) => Promise<void> = () => Promise.resolve()

  /** The player is looking at what to offer them next: make the suggestions of the chat's last delivered turn now, in the background; there while the orchestration is. */
  wantSuggestions: (chat: string) => void = () => undefined

  /** Stops everything a chat has in flight in the background and waits for it; there while the orchestration is. */
  halt: (chat: string) => Promise<void> = () => Promise.resolve()

  /** Starts a reflection of a chat's characters on what they have taken in, in the background; there while the orchestration is. */
  reflect: (chat: string) => Promise<void> = () => Promise.reject(new Error('the orchestration is not running'))

  /** Starts a look at a chat's story plan, in the background; there while the orchestration is. */
  plan: (chat: string) => Promise<void> = () => Promise.reject(new Error('the orchestration is not running'))

  /** What a moment would bring back for the chat's characters, without playing it or changing the story; there while the orchestration is. */
  recallPreview: (chat: string, request: RecallPreviewRequest, signal: AbortSignal) => Promise<RecallPreview> = () => Promise.reject(new Error('the orchestration is not running'))

  /** Whether a turn of the chat is being played; there while the orchestration is. */
  playing: (chat: string) => boolean = () => false
  /** What the chat's turn is waiting for besides the game master's own writing; there while the orchestration is. */
  progressOf: (chat: string) => TurnProgress | undefined = () => undefined

  /** Removes a finished helper's stored session; set by the host plugin, which knows DSH's store. The orchestration runs from the preset, in a module instance of its own, so it reaches the host through here. */
  discardChild: (child: string, cwd: string | undefined, session: unknown) => Promise<unknown> = () => Promise.resolve()

  /** One reply of a character to the player outside the story; nothing is recorded; there while the orchestration is. */
  aside: (chat: string, request: AsideRequest, signal: AbortSignal) => Promise<string> = () => Promise.reject(new Error('the orchestration is not running'))

  /** Whether talking with characters outside the story is on, and with whom; nothing for a chat that is not a story. */
  asideStatus: (chat: string) => AsideStatus | undefined = () => undefined

  /** One look at a story that goes on while its player is away (the characters' days, and perhaps a message); there while the orchestration is. */
  autonomy: (chat: string, signal: AbortSignal) => Promise<{ outcome: string; moved: number; message?: string }> = () => Promise.resolve({ outcome: 'off', moved: 0 })

  /** Embeds in the background whatever of the chat's story has no vector yet, with the model now selected; there while the orchestration is. */
  reindex: (chat: string) => void = () => undefined

  /** Whether a reflection of the chat is running; there while the orchestration is. */
  reflecting: (chat: string) => boolean = () => false

  /** What the story's turns are and taking the story back to one; there while the orchestration is. */
  timelines: Timelines | undefined

  /** Unloads the models that cannot share memory with the one about to be used; there while the plugin is. */
  residency: ModelResidency | undefined

  /** Background scene illustration jobs; there while the orchestration is mounted. */
  images: ImageJobs | undefined

  /** Background music jobs; there while the orchestration is mounted. */
  music: MusicJobs | undefined

  constructor(ctx: Context) {
    super(ctx, 'roleplayOrchestration')
  }

  get boundaries(): Boundaries {
    return this.current
  }

  /** @returns a function that puts the replaced boundaries back. */
  replace(replacements: Partial<Boundaries>): () => void {
    const previous = { ...this.current }
    this.current = { ...this.current, ...replacements }
    return () => {
      for (const key of Object.keys(replacements) as (keyof Boundaries)[]) {
        if (this.current[key] === replacements[key]) (this.current as Record<keyof Boundaries, unknown>)[key] = previous[key]
      }
    }
  }
}
