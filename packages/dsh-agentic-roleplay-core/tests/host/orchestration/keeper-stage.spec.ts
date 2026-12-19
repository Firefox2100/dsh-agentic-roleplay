import { createSessionStore } from '@dsh-agentic-roleplay/state'
import { expect, it } from 'vitest'
import type { TurnStore } from '../../../src/host/orchestration/boundaries.ts'
import { stageKeeper } from '../../../src/host/orchestration/keeper-stage.ts'

it('keeps staged records private and rolls back publication if acknowledgement fails', () => {
  const session = createSessionStore(':memory:', { id: 'draft', name: 'Draft', world: { id: 'world', name: 'World' } })
  const stage = stageKeeper({ chat: 'draft', rounds: [], store: { story: session } as unknown as TurnStore })
  try {
    stage.job.store.story.edit({ turn: 1, events: [{ turn: 1, round: 1, text: 'The keeper wrote a record.', importance: 3 }] })
    expect(stage.job.store.story.events.list()).toHaveLength(1)
    expect(session.events.list()).toEqual([])
    expect(() => session.transaction(() => {
      stage.publish()
      throw new Error('queue acknowledgement failed')
    })).toThrow('queue acknowledgement failed')
    expect(session.events.list()).toEqual([])
    session.transaction(stage.publish)
    expect(session.events.list().map(event => event.text)).toEqual(['The keeper wrote a record.'])
  } finally { stage.close(); session.close() }
})

it('does not replay a draft over changed records', () => {
  const session = createSessionStore(':memory:', { id: 'draft', name: 'Draft', world: { id: 'world', name: 'World' } })
  const stage = stageKeeper({ chat: 'draft', rounds: [], store: { story: session } as unknown as TurnStore })
  try {
    stage.job.store.story.edit({ turn: 1, events: [{ turn: 1, round: 1, text: 'Draft event.', importance: 3 }] })
    session.edit({ turn: 2, events: [{ turn: 2, round: 1, text: 'New live event.', importance: 3 }] })
    expect(() => session.transaction(stage.publish)).toThrow('story records changed')
    expect(session.events.list().map(event => event.text)).toEqual(['New live event.'])
  } finally { stage.close(); session.close() }
})
