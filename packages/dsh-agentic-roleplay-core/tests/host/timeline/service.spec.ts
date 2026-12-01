import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { afterAll, describe, expect, it } from 'vitest'
import { Timelines } from '../../../src/host/timeline/service.ts'

const root = mkdtempSync(join(tmpdir(), 'dsh-roleplay-timeline-'))

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** A story of its own for each test: the timeline is read from the folder, so tests must not share one. */
function timelines(problems?: () => { at: number; message: string }[]): { timelines: Timelines; cancelled: () => number; chat: string; id: string } {
  const id = randomUUID()
  const chat = `session-${id}`
  mkdirSync(sessionFolder(root, id), { recursive: true })
  let cancelled = 0
  const service = new Timelines({
    state: {} as never,
    sessionsDir: () => root,
    engine: { stop: () => undefined, quiesce: async () => undefined, forget: () => undefined },
    cancel: () => { cancelled += 1 },
    agentOf: async () => undefined,
    keepSnapshots: () => 0,
    ...(problems === undefined ? {} : { problems }),
  })
  return { timelines: service, cancelled: () => cancelled, chat, id }
}

describe('the timeline of a story', () => {
  it('takes up a turn whose first step ran again instead of adding it twice', async () => {
    const { timelines: service, cancelled, chat, id } = timelines()
    const first = await service.begin(chat, 3, 'hello')
    const again = await service.begin(chat, 3, 'hello')
    expect(again.id).toBe(first.id)
    expect(again.parent).toBe(first.parent)
    expect(service.read(id).nodes).toHaveLength(1)
    expect(service.read(id).head).toBe(first.id)
    // the work that belongs to the turn is cancelled once, when the turn really begins
    expect(cancelled()).toBe(1)
  })

  it('adds a later turn after the head as usual', async () => {
    const { timelines: service, chat, id } = timelines()
    const first = await service.begin(chat, 4, 'one')
    const second = await service.begin(chat, 5, 'two')
    expect(second.parent).toBe(first.id)
    expect(service.read(id).nodes.map(node => [node.turn, node.parent])).toEqual([[4, null], [5, first.id]])
  })

  it('carries what the story could not do into what the client is told', async () => {
    const { timelines: service, chat, id } = timelines(() => [{ at: 1, message: 'the records were not written' }])
    await service.begin(chat, 1, 'hello')
    expect(service.view(id).problems).toEqual([{ at: 1, message: 'the records were not written' }])
  })
})
