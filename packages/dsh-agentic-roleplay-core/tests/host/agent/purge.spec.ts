import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { native } from '../../support/native.ts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { helpersOf, purgeChat, purgeKnownSession, sessionFolderOf, type PurgeDeps, type StoredHeader } from '../../../src/host/agent/purge.ts'

let root: string
let headers: StoredHeader[]
let events: string[]
let quietError: Error | undefined
const CWD = '/home/x/workspace/dsh-roleplay'
const chat = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function store(header: StoredHeader, files = ['session.v4.jsonl.zstd']): Promise<void> {
  const folder = sessionFolderOf(root, header)
  await mkdir(folder, { recursive: true })
  for (const file of files) await writeFile(join(folder, file), 'x')
  headers.push(header)
}
const deps = (extra: Partial<PurgeDeps> = {}): PurgeDeps => ({
  storeRoot: () => root,
  stored: () => ({ list: () => Promise.resolve(headers.map(header => ({
    header, location: { kind: 'jsonl', path: join(sessionFolderOf(root, header), 'session.v4.jsonl.zstd') },
  }))) }),
  quiet: (id) => { events.push(`quiet ${id}`); return quietError === undefined ? Promise.resolve() : Promise.reject(quietError) },
  removed: (id) => { events.push(`removed ${id}`) },
  ...extra,
})
const project = () => join(root, '--home-x-workspace-dsh-roleplay--')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'purge-'))
  headers = []
  events = []
  quietError = undefined
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('where DSH keeps a session', () => {
  it('is a folder of the session\'s own under a folder of its project, named as DSH names them', () => {
    expect(sessionFolderOf('/store', { id: chat, cwd: CWD })).toBe(native(`/store/--home-x-workspace-dsh-roleplay--/${chat}`))
    expect(sessionFolderOf('/store', { id: chat })).toBe(native(`/store/_no-cwd/${chat}`))
    expect(sessionFolderOf('/store', { id: 'a/b', cwd: '/my project/é' })).toBe(native('/store/--my~0020project-~00E9--/a~002Fb'))
  })

  it('finds what a chat started, to any depth, and not what only has it as a parent: a branch is a session of its own', () => {
    const all: StoredHeader[] = [
      { id: chat }, { id: 'c1', origin: 'subagent', parentSession: chat }, { id: 'c2', origin: 'subagent', parentSession: 'c1' },
      { id: 'branch', parentSession: chat }, { id: 'other', origin: 'subagent', parentSession: 'x' },
    ]
    expect(helpersOf(all, chat).map(header => header.id)).toEqual(['c1', 'c2'])
  })
})

describe('removing a chat for good', () => {
  it('removes the chat and everything it started, after stopping it, and tells the browser of each; other sessions stay', async () => {
    await store({ id: chat, cwd: CWD })
    await store({ id: 'child-1', cwd: CWD, origin: 'subagent', parentSession: chat })
    await store({ id: 'child-2', cwd: CWD, origin: 'subagent', parentSession: 'child-1' })
    await store({ id: 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', cwd: CWD })
    await store({ id: 'stranger', cwd: CWD, origin: 'subagent', parentSession: 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })
    expect(await purgeChat(deps(), chat)).toEqual(['child-2', 'child-1', chat])
    expect(events).toEqual([`quiet ${chat}`, 'quiet child-2', 'removed child-2', 'quiet child-1', 'removed child-1', `removed ${chat}`])
    expect((await readdir(project())).sort()).toEqual(['session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'stranger'])
  })

  it('forgets what DSH read of each session when it keeps a cache of it', async () => {
    await store({ id: chat, cwd: CWD })
    await store({ id: 'child-1', cwd: CWD, origin: 'subagent', parentSession: chat })
    const forgotten: string[] = []
    await purgeChat(deps({ projection: () => ({ whenIdle: () => Promise.resolve(), delete: (id: string) => { forgotten.push(id); return Promise.resolve() } }) }), chat)
    expect(forgotten).toEqual(['child-1', chat])
  })

  it('does not need the cache to be able to forget a session: stock DSH\'s cannot', async () => {
    await store({ id: chat, cwd: CWD })
    expect(await purgeChat(deps({ projection: () => ({ whenIdle: () => Promise.resolve() }) }), chat)).toEqual([chat])
  })

  it('removes nothing when the store cannot be listed or the chat cannot be stopped', async () => {
    await store({ id: chat, cwd: CWD })
    await expect(purgeChat(deps({ stored: () => undefined }), chat)).rejects.toThrow(/cannot be listed/)
    quietError = new Error('still busy')
    await expect(purgeChat(deps(), chat)).rejects.toThrow('still busy')
    expect(await readdir(project())).toEqual([chat])
  })

  it('removes a chat whose folder is already gone as done, and a chat DSH does not know as nothing', async () => {
    await store({ id: chat, cwd: CWD })
    await rm(sessionFolderOf(root, { id: chat, cwd: CWD }), { recursive: true })
    expect(await purgeChat(deps(), chat)).toEqual([])
    expect(await purgeChat(deps(), 'session-unknown')).toEqual([])
  })

  it('keeps ancestors when a descendant cannot safely be removed, then cleans up on retry', async () => {
    await store({ id: chat, cwd: CWD })
    await store({ id: 'child-1', cwd: CWD, origin: 'subagent', parentSession: chat }, ['notes.txt'])
    await store({ id: 'child-2', cwd: CWD, origin: 'subagent', parentSession: chat })
    const link = sessionFolderOf(root, { id: 'child-2', cwd: CWD })
    await rm(link, { recursive: true })
    const elsewhere = await mkdtemp(join(tmpdir(), 'purge-elsewhere-'))
    await writeFile(join(elsewhere, 'session.v4.jsonl.zstd'), 'precious')
    await symlink(elsewhere, link)
    await expect(purgeChat(deps(), chat)).rejects.toThrow(/0 of 3 removed.*child-2: refusing to delete .*not a plain folder/)
    expect(await readdir(elsewhere)).toEqual(['session.v4.jsonl.zstd'])
    expect(await readdir(project())).toEqual(expect.arrayContaining([chat, 'child-1']))
    await rm(link)
    await expect(purgeChat(deps(), chat)).rejects.toThrow(/child-1: refusing to delete .*no session log/)
    await writeFile(join(sessionFolderOf(root, { id: 'child-1', cwd: CWD }), 'session.v4.jsonl.zstd'), 'recovered')
    expect(await purgeChat(deps(), chat)).toEqual(['child-1', chat])
    await rm(elsewhere, { recursive: true })
  })

  it('uses the backend location when its root differs from the configured fallback', async () => {
    const header = { id: chat, cwd: CWD }
    await store(header)
    const stored = deps().stored()
    expect(await purgeChat(deps({ stored: () => stored, storeRoot: () => join(root, 'different-root') }), chat)).toEqual([chat])
    expect(await readdir(project())).toEqual([])
  })

  it('detaches workspace entries for permanent deletion even when the parent log is already gone', async () => {
    const child = { id: 'child-1', cwd: CWD, origin: 'subagent', parentSession: chat }
    await store(child)
    const detach = async (id: string) => { events.push(`detached ${id}`) }
    expect(await purgeChat(deps({ detach }), chat)).toEqual(['child-1'])
    expect(events).toEqual([`quiet ${chat}`, 'quiet child-1', 'detached child-1', 'removed child-1', `detached ${chat}`, `removed ${chat}`])
    expect(await readdir(project())).toEqual([])
  })

  it('reports unsupported storage instead of deleting a guessed directory', async () => {
    await store({ id: chat, cwd: CWD })
    const stored = () => ({ list: async () => [{ header: { id: chat }, location: { kind: 'sqlite', path: join(root, 'sessions.sqlite') } }] })
    await expect(purgeChat(deps({ stored }), chat)).rejects.toThrow(/did not report a JSONL log location/)
    expect(await readdir(project())).toEqual([chat])
  })
})

describe('removing a helper that has just ended', () => {
  it('removes its folder from the header alone, without listing the store, and tells the browser', async () => {
    const child = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', cwd: CWD }
    await mkdir(sessionFolderOf(root, child), { recursive: true })
    await writeFile(join(sessionFolderOf(root, child), 'session.v4.jsonl.zstd'), 'x')
    expect(await purgeKnownSession(deps(), child)).toBe(true)
    expect(await readdir(project())).toEqual([])
    expect(events).toEqual([`removed ${child.id}`])
    expect(await purgeKnownSession(deps(), child)).toBe(false)
  })

  it('refuses a folder that holds no session log', async () => {
    const child = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', cwd: CWD }
    await mkdir(sessionFolderOf(root, child), { recursive: true })
    await writeFile(join(sessionFolderOf(root, child), 'notes.txt'), 'x')
    await expect(purgeKnownSession(deps(), child)).rejects.toThrow(/holds no session log/)
  })
})
