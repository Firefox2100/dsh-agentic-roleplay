import { createSnapshotStore, type SnapshotStore } from '../../store.ts'
import type { OpenChat } from '../../chat/open-chat.ts'
import type { OpenedSession, SessionsPayload } from '../../../shared/sessions.ts'
import { API_PREFIX } from '../../../shared/worlds.ts'
import { loadSyncStatus } from '../../sync-api.ts'

export interface SessionsState {
  status: 'idle' | 'loading' | 'ready' | 'failed'
  refreshing: boolean
  payload?: SessionsPayload
  /** Message of the last failed request; a later success clears it. */
  error?: string
  removal?: Removal
  /** The session whose chat is being opened. */
  opening?: string
  /** Why the last attempt to open a chat failed; cleared by the next attempt. */
  openError?: string
  /** The session being put away or brought back. */
  moving?: string
  /** Why the last attempt to put a session away or bring it back failed. */
  moveError?: string
  /** The session whose export the person is choosing. */
  exporting?: { id: string; name: string }
  /** The story a new chapter is being made of: what it would open with, and the person's edits to it. */
  chapter?: ChapterState
  importing?: boolean
  importError?: string
  /** What the last import made. */
  imported?: { name: string; worldAdded: boolean }
}

export interface ChapterState {
  id: string
  /** What the host says the chapter would be, once read. */
  preview?: { name: string; opening: string; perceptions: number; threads: number; players: { id: string; name: string; current: boolean }[] }
  name: string
  opening: string
  /** What the new story brings; everything unless the person switches it off. */
  carry: { memory: boolean; positions: boolean; values: boolean; threads: boolean }
  /** Who plays, by id in the story's files; the same character as before when absent. */
  player?: string
  /** The opening is being written as a recap by a model. */
  recapping: boolean
  working: boolean
  error?: string
}

/** What an export can be: the story as read, with its notes and every turn, as data, or the whole thing to put back. */
export type ExportKind = 'story' | 'annotated' | 'data' | 'archive'

/** The address that sends an export as a file. */
export function exportAddress(id: string, kind: ExportKind): string {
  const choice: Record<ExportKind, string> = { story: 'format=markdown&scope=path', annotated: 'format=markdown&scope=all&annotated=1', data: 'format=json&scope=all&annotated=1', archive: 'format=archive' }
  return `${API_PREFIX}/sessions/export?id=${encodeURIComponent(id)}&${choice[kind]}`
}

/** A session the user is being asked to delete. */
export interface Removal {
  id: string
  name: string
  deleting: boolean
  /** Sync is set up, so the person can choose to delete the session from the remote too. */
  sync?: boolean
  /** Delete the session from the remote as well, for every device. */
  everywhere?: boolean
  /** Why the last attempt failed. */
  error?: string
}

export interface SessionsFace {
  hooks: {
    /** Bound by the renderer as `useRoleplaySessions`; plain `useSessions` is DSH's own list of chats. */
    roleplaySessions: SnapshotStore<SessionsState>
  }
  /** Read the list again, keeping what is shown meanwhile. */
  load: () => void
  refresh: () => void
  open: (id: string) => void
  archive: (id: string) => void
  restore: (id: string) => void
  askChapter: (id: string) => void
  cancelChapter: () => void
  editChapter: (fields: { name?: string; opening?: string; player?: string; carry?: Partial<ChapterState['carry']> }) => void
  recapChapter: () => void
  confirmChapter: () => void
  askExport: (id: string, name: string) => void
  closeExport: () => void
  importArchive: (file: File) => void
  askRemoval: (id: string, name: string) => void
  cancelRemoval: () => void
  confirmRemoval: () => void
  setEverywhere: (everywhere: boolean) => void
}

/** Reads the sessions list from the host. */
export class SessionsController {
  readonly store = createSnapshotStore<SessionsState>({ status: 'idle', refreshing: false })
  private readonly abort = new AbortController()
  private readonly openChat: OpenChat
  private readonly face: SessionsFace = {
    hooks: { roleplaySessions: this.store },
    load: () => { void this.read(false) },
    refresh: () => { void this.read(true) },
    open: (id) => { void this.open(id) },
    archive: (id) => { void this.move(id, 'archive') },
    restore: (id) => { void this.move(id, 'restore') },
    askChapter: (id) => { void this.askChapter(id) },
    cancelChapter: () => { if (this.store.getSnapshot().chapter?.working !== true) this.store.update((draft) => { delete draft.chapter }) },
    editChapter: (fields) => { this.store.update((draft) => { if (draft.chapter === undefined) return; if (fields.name !== undefined) draft.chapter.name = fields.name; if (fields.opening !== undefined) draft.chapter.opening = fields.opening; if (fields.player !== undefined) draft.chapter.player = fields.player; if (fields.carry !== undefined) draft.chapter.carry = { ...draft.chapter.carry, ...fields.carry } }) },
    recapChapter: () => { void this.recapChapter() },
    confirmChapter: () => { void this.confirmChapter() },
    askExport: (id, name) => { this.store.update((draft) => { draft.exporting = { id, name } }) },
    closeExport: () => { this.store.update((draft) => { delete draft.exporting }) },
    importArchive: (file) => { void this.importArchive(file) },
    askRemoval: (id, name) => { this.store.update((draft) => { draft.removal = { id, name, deleting: false } }); void this.offerSync(id) },
    setEverywhere: (everywhere) => { this.store.update((draft) => { if (draft.removal !== undefined) draft.removal.everywhere = everywhere }) },
    cancelRemoval: () => { this.cancelRemoval() },
    confirmRemoval: () => { void this.confirmRemoval() },
  }

  constructor(openChat: OpenChat) {
    this.openChat = openChat
  }

  inject(): SessionsFace {
    return this.face
  }

  dispose(): void {
    this.abort.abort()
  }

  /** Ask the host for the session's chat, creating it when it does not exist, then show it. */
  private async open(id: string): Promise<void> {
    if (this.store.getSnapshot().opening !== undefined) return
    this.store.update((draft) => { draft.opening = id; delete draft.openError })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/open?id=${encodeURIComponent(id)}`, {
        method: 'POST',
        credentials: 'same-origin',
        signal: this.abort.signal,
      })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
        throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
      }
      this.openChat(((await response.json()) as OpenedSession).chatSessionId)
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { draft.openError = error instanceof Error ? error.message : String(error) })
    } finally {
      if (!this.abort.signal.aborted) this.store.update((draft) => { delete draft.opening })
    }
  }

  /** Reads what a chapter of the story would open with, to show in the dialog before anything is made. */
  private async askChapter(id: string): Promise<void> {
    this.store.update((draft) => { draft.chapter = { id, name: '', opening: '', carry: { memory: true, positions: true, values: true, threads: true }, recapping: false, working: false } })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/chapter/preview?id=${encodeURIComponent(id)}`, { credentials: 'same-origin', signal: this.abort.signal })
      if (!response.ok) throw new Error(await failure(response))
      const preview = await response.json() as NonNullable<ChapterState['preview']>
      this.store.update((draft) => { if (draft.chapter?.id === id) { draft.chapter.preview = preview; draft.chapter.name = preview.name; draft.chapter.opening = preview.opening } })
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { if (draft.chapter?.id === id) draft.chapter.error = `load:${error instanceof Error ? error.message : String(error)}` })
    }
  }

  /** A model writes the opening as a recap from the same lines; the person can still rewrite it. */
  private async recapChapter(): Promise<void> {
    const chapter = this.store.getSnapshot().chapter
    if (chapter === undefined || chapter.recapping || chapter.working) return
    this.store.update((draft) => { if (draft.chapter !== undefined) { draft.chapter.recapping = true; delete draft.chapter.error } })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/chapter/recap?id=${encodeURIComponent(chapter.id)}`, { method: 'POST', credentials: 'same-origin', signal: this.abort.signal })
      if (!response.ok) throw new Error(await failure(response))
      const made = await response.json() as { text: string }
      this.store.update((draft) => { if (draft.chapter?.id === chapter.id) draft.chapter.opening = made.text })
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { if (draft.chapter?.id === chapter.id) draft.chapter.error = `recap:${error instanceof Error ? error.message : String(error)}` })
    } finally {
      if (!this.abort.signal.aborted) this.store.update((draft) => { if (draft.chapter?.id === chapter.id) draft.chapter.recapping = false })
    }
  }

  /** The new story is made, then its chat is shown; the dialog stays open, with the reason, when the host refuses. */
  private async confirmChapter(): Promise<void> {
    const chapter = this.store.getSnapshot().chapter
    if (chapter === undefined || chapter.working || chapter.preview === undefined) return
    this.store.update((draft) => { if (draft.chapter !== undefined) { draft.chapter.working = true; delete draft.chapter.error } })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/chapter`, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, signal: this.abort.signal,
        body: JSON.stringify({ from: chapter.id, name: chapter.name, opening: chapter.opening, carry: chapter.carry, ...chapter.player === undefined || chapter.preview.players.find(entry => entry.id === chapter.player)?.current === true ? {} : { playerCharacterId: chapter.player } }),
      })
      if (!response.ok) throw new Error(await failure(response))
      const made = await response.json() as { chatSessionId: string }
      this.store.update((draft) => { delete draft.chapter })
      await this.read(true)
      this.openChat(made.chatSessionId)
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { if (draft.chapter !== undefined) { draft.chapter.working = false; draft.chapter.error = error instanceof Error ? error.message : String(error) } })
    }
  }

  /** Puts a session away, or brings it back; the list is read again, so that it shows what the host holds. */
  private async move(id: string, action: 'archive' | 'restore'): Promise<void> {
    if (this.store.getSnapshot().moving !== undefined) return
    this.store.update((draft) => { draft.moving = id; delete draft.moveError })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/${action}?id=${encodeURIComponent(id)}`, { method: 'POST', credentials: 'same-origin', signal: this.abort.signal })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
        throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
      }
      await this.read(true)
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { draft.moveError = error instanceof Error ? error.message : String(error) })
    } finally {
      if (!this.abort.signal.aborted) this.store.update((draft) => { delete draft.moving })
    }
  }

  /** Puts an archived story back as a new session; the list is read again. */
  private async importArchive(file: File): Promise<void> {
    if (this.store.getSnapshot().importing === true) return
    this.store.update((draft) => { draft.importing = true; delete draft.importError; delete draft.imported })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/import`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/zip' }, body: file, signal: this.abort.signal })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
        throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
      }
      const made = await response.json() as { name: string; worldAdded: boolean }
      this.store.update((draft) => { draft.imported = { name: made.name, worldAdded: made.worldAdded } })
      await this.read(true)
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => { draft.importError = error instanceof Error ? error.message : String(error) })
    } finally {
      if (!this.abort.signal.aborted) this.store.update((draft) => { delete draft.importing })
    }
  }

  /** Only when sync works is there a remote to delete from; if its state cannot be read the dialog offers no remote deletion, and the delete itself reports its own failures. */
  private async offerSync(id: string): Promise<void> {
    try {
      const status = await loadSyncStatus(this.abort.signal)
      if (status.problem === undefined) this.store.update((draft) => { if (draft.removal?.id === id) draft.removal.sync = true })
    } catch {
      return
    }
  }

  private cancelRemoval(): void {
    if (this.store.getSnapshot().removal?.deleting === true) return
    this.store.update((draft) => { delete draft.removal })
  }

  /** The dialog stays open, with the reason, when the host refuses. */
  private async confirmRemoval(): Promise<void> {
    const removal = this.store.getSnapshot().removal
    if (removal === undefined || removal.deleting) return
    this.store.update((draft) => {
      if (draft.removal !== undefined) { draft.removal.deleting = true; delete draft.removal.error }
    })
    try {
      const response = await fetch(`${API_PREFIX}/sessions/item?id=${encodeURIComponent(removal.id)}${removal.everywhere === true ? '&everywhere=true' : ''}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        signal: this.abort.signal,
      })
      // A session that is already gone is what the user asked for.
      if (!response.ok && response.status !== 404) {
        const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
        throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
      }
      this.store.update((draft) => { delete draft.removal })
      await this.read(true)
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => {
        if (draft.removal === undefined) return
        draft.removal.deleting = false
        draft.removal.error = error instanceof Error ? error.message : String(error)
      })
    }
  }

  private async read(refreshing: boolean): Promise<void> {
    const state = this.store.getSnapshot()
    if (state.refreshing || (refreshing && state.status === 'loading')) return
    this.store.update((draft) => {
      if (refreshing) draft.refreshing = true
      else if (draft.payload === undefined) draft.status = 'loading'
    })
    try {
      const response = await fetch(`${API_PREFIX}/sessions`, { credentials: 'same-origin', signal: this.abort.signal })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
        throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
      }
      const payload = await response.json() as SessionsPayload
      this.store.update((draft) => {
        draft.status = 'ready'
        draft.payload = payload
        delete draft.error
      })
    } catch (error) {
      if (this.abort.signal.aborted) return
      this.store.update((draft) => {
        draft.error = error instanceof Error ? error.message : String(error)
        if (draft.payload === undefined) draft.status = 'failed'
      })
    } finally {
      if (!this.abort.signal.aborted) this.store.update((draft) => { draft.refreshing = false })
    }
  }
}

async function failure(response: Response): Promise<string> {
  const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
  return typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim()
}
