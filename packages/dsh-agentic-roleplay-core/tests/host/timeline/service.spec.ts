import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { afterAll, describe, expect, it } from 'vitest'
import { Timelines, type TimelineDeps } from '../../../src/host/timeline/service.ts'

const root = mkdtempSync(join(tmpdir(), 'dsh-roleplay-timeline-'))

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** A story of its own for each test: the timeline is read from the folder, so tests must not share one. */
function timelines(problems?: () => { at: number; message: string }[], overrides: Partial<TimelineDeps> = {}): { timelines: Timelines; cancelled: () => number; chat: string; id: string } {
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
    ...overrides,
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

  it('identifies a granted command on the current branch even on retry without persisting the hint', async () => {
    const { timelines: service, chat, id } = timelines()
    await service.begin(chat, 1, 'open')
    service.delivered(chat, { repaired: false, segments: [], ooc: { legal: true, note: 'Granted' } })
    expect((await service.begin(chat, 2, 'look')).afterOoc).toBe(true)
    expect((await service.begin(chat, 2, 'look')).afterOoc).toBe(true)
    expect(service.read(id).nodes[1]).not.toHaveProperty('afterOoc')
    service.delivered(chat, { repaired: false, segments: [], ooc: { legal: true, note: 'Yes', question: true } })
    expect((await service.begin(chat, 3, 'wait')).afterOoc).toBeUndefined()
  })

  it('adds a later turn after the head as usual', async () => {
    const { timelines: service, chat, id } = timelines()
    const first = await service.begin(chat, 4, 'one')
    const second = await service.begin(chat, 5, 'two')
    expect(second.parent).toBe(first.id)
    expect(service.read(id).nodes.map(node => [node.turn, node.parent])).toEqual([[4, null], [5, first.id]])
  })

  it('preserves delivery and log anchors written while a checkpoint waits for quiescence', async () => {
    let duringQuiescence: (() => void) | undefined
    const { timelines: service, chat, id } = timelines(undefined, {
      state: { snapshot: () => undefined } as unknown as TimelineDeps['state'],
      engine: {
        stop: () => undefined, forget: () => undefined,
        quiesce: async () => {
          const action = duringQuiescence
          duringQuiescence = undefined
          action?.()
        },
      },
    })
    const node = await service.begin(chat, 2, 'Open the door')
    const output = { repaired: false, segments: [{ type: 'narration' as const, text: 'The door opens.' }] }
    duringQuiescence = () => {
      service.delivered(chat, output)
      service.ended(chat, { snapshotEvents: () => [{ seq: 3, type: 'user/message', data: { source: { kind: 'user' } } }] }, 8)
    }
    await service.mark(chat, node.id, 'Door opened')
    expect(service.read(id).nodes[0]).toMatchObject({ label: 'Door opened', output, userSeq: 3, startSeq: 3, endSeq: 8 })
  })

  it('carries what the story could not do into what the client is told', async () => {
    const { timelines: service, chat, id } = timelines(() => [{ at: 1, message: 'the records were not written' }])
    await service.begin(chat, 1, 'hello')
    expect(service.view(id).problems).toEqual([{ at: 1, message: 'the records were not written' }])
  })
})
