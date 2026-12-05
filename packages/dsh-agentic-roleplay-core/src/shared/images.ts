import type { GalleryImage } from './gallery.ts'

export type SceneImageState = 'absent' | 'generating' | 'ready' | 'failed'

export interface SceneImageStatus {
  node: string
  mode: 'off' | 'manual' | 'important' | 'every-turn'
  state: SceneImageState
  /** `existing`: an image the session already had, shown for this turn instead of a new one. */
  images: { serial: number; url: string; details?: GalleryImage; existing?: true }[]
  message?: string
}

/** The picture a story is making and those it could not make, for the list of jobs. */
export interface ImageJobList {
  running?: { node: string; turn: number; startedAt: string }
  failed: { node: string; message: string; turn?: number; at?: string }[]
}
