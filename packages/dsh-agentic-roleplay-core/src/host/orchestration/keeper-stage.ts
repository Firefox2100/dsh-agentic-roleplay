import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { openSessionStore, type SessionStore } from '@dsh-agentic-roleplay/state'
import type { CommitJob } from './boundaries.ts'

/** A competing write invalidated the snapshot. The pending rounds can be retried from live state. */
export class KeeperSnapshotConflict extends Error {}

/** Run the keeper against a private copy so read-back sees its edits and other consumers never see an interrupted attempt. */
export function stageKeeper(source: CommitJob): { job: CommitJob; publish: () => void; close: () => void } {
  const live = source.store.story
  const before = live.records()
  const folder = mkdtempSync(join(tmpdir(), 'roleplay-keeper-'))
  const path = join(folder, 'draft.sqlite')
  let draft: SessionStore | undefined
  const close = (): void => {
    try { draft?.close() } finally {
      for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true })
      rmdirSync(folder)
    }
  }
  try {
    live.snapshotTo(path)
    const snapshot = draft = openSessionStore(path)
    const edits: { args: Parameters<typeof live.edit>; result: ReturnType<typeof live.edit> }[] = []
    const story = new Proxy(live, {
      get(target, key, receiver) {
        if (key === 'edit') return (...args: Parameters<typeof live.edit>) => {
          const result = snapshot.edit(...args)
          edits.push({ args, result })
          return result
        }
        if (key in snapshot) {
          const value: unknown = Reflect.get(snapshot, key)
          return typeof value === 'function' ? value.bind(snapshot) : value
        }
        return Reflect.get(target, key, receiver)
      },
    })
    return {
      job: { ...source, store: { ...source.store, story } },
      publish: () => {
        if (edits.length > 0 && !isDeepStrictEqual(live.records(), before)) throw new KeeperSnapshotConflict('story records changed while the keeper was working; retry from the current records')
        for (const { args, result } of edits) {
          if (!isDeepStrictEqual(live.edit(...args), result)) throw new Error('keeper edit had a different result on the live story; retry from the current records')
        }
      },
      close,
    }
  } catch (error) {
    close()
    throw error
  }
}
