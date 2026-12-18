import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chatSessionId } from '../../../src/shared/chat.ts'
import { writeFolders } from '../../../src/host/workspace/folders.ts'
import { grantStoryWritables, storyChatOf } from '../../../src/host/workspace/grants.ts'

const SESSION = '3b3f0c62-1d2f-4c52-8f1a-5c0e8d1b9a77'

let base: string
let root: string
let story: string
let notes: string
let reading: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'grants-'))
  root = join(base, 'roleplay')
  notes = join(base, 'notes')
  reading = join(base, 'reading')
  story = join(root, 'sessions', SESSION)
  await mkdir(join(root, 'workspace'), { recursive: true })
  await mkdir(story, { recursive: true })
  await mkdir(notes, { recursive: true })
  await mkdir(reading, { recursive: true })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

function fixture() {
  const registered: { session: object; directory: string }[] = []
  const removed: string[] = []
  const warnings: string[] = []
  const policy = {
    registerWritableRoot: (session: object, directory: string) => {
      registered.push({ session, directory })
      return () => { removed.push(directory) }
    },
  }
  const ctx = {
    get: (name: string) => name === 'roleplayRoot' ? { path: root } : name === 'sandboxPolicy' ? policy : undefined,
    logger: { warn: (message: string) => { warnings.push(message) } },
  } as unknown as Context
  return { ctx, registered, removed, warnings }
}

const agentOf = (id: string, header: Record<string, unknown>): Agent =>
  ({ session: { id, header } } as unknown as Agent)

const master = (): Agent => agentOf(chatSessionId(SESSION), { origin: 'user' })
const helper = (): Agent => agentOf('child-1', { origin: 'subagent', parentSession: chatSessionId(SESSION) })

describe('the folders DSH\'s own sandbox is told a story may write in', () => {
  it('tells the game master\'s session the workspace and the writable folders, not the read-only ones', async () => {
    await writeFolders(story, [{ path: notes, access: 'write' }, { path: reading, access: 'read' }], root)
    const { ctx, registered } = fixture()
    const agent = master()
    await grantStoryWritables(ctx, agent)
    expect(registered.map(entry => entry.directory)).toEqual([join(root, 'workspace'), notes])
    expect(registered.every(entry => entry.session === (agent as unknown as { session: object }).session)).toBe(true)
  })

  it('gives a helper\'s own session the story\'s folders of its parent chat, and nobody else\'s', async () => {
    await writeFolders(story, [{ path: notes, access: 'write' }], root)
    const { ctx, registered } = fixture()
    await grantStoryWritables(ctx, helper())
    expect(registered.map(entry => entry.directory)).toEqual([join(root, 'workspace'), notes])
    await grantStoryWritables(ctx, agentOf('ordinary-chat', { origin: 'user' }))
    expect(registered).toHaveLength(2)
  })

  it('gives each folder once, and withdraws the grant when the folder is no longer writable or has gone', async () => {
    await writeFolders(story, [{ path: notes, access: 'write' }], root)
    const { ctx, registered, removed } = fixture()
    const agent = master()
    await grantStoryWritables(ctx, agent)
    await grantStoryWritables(ctx, agent)
    expect(registered.map(entry => entry.directory)).toEqual([join(root, 'workspace'), notes])
    await writeFolders(story, [{ path: notes, access: 'read' }], root)
    await grantStoryWritables(ctx, agent)
    expect(removed).toEqual([notes])
    await grantStoryWritables(ctx, agent)
    expect(registered).toHaveLength(2)
    await writeFolders(story, [{ path: notes, access: 'write' }], root)
    await grantStoryWritables(ctx, agent)
    expect(registered.map(entry => entry.directory)).toEqual([join(root, 'workspace'), notes, notes])
    await rm(notes, { recursive: true })
    await grantStoryWritables(ctx, agent)
    expect(removed).toEqual([notes, notes])
  })

  it('names the story chat an agent works for and gives none to an unrelated chat', () => {
    expect(storyChatOf(master())).toBe(SESSION)
    expect(storyChatOf(helper())).toBe(SESSION)
    expect(storyChatOf(agentOf('ordinary-chat', { origin: 'user' }))).toBeUndefined()
    expect(storyChatOf(agentOf('x', { origin: 'subagent' }))).toBeUndefined()
    expect(storyChatOf(agentOf('session-something-else', { origin: 'user' }))).toBeUndefined()
  })

  it('keeps the story\'s folders when DSH has no sandbox policy to tell', async () => {
    const ctx = { get: () => undefined, logger: { warn: () => undefined } } as unknown as Context
    await expect(grantStoryWritables(ctx, master())).resolves.toBeUndefined()
  })
})
