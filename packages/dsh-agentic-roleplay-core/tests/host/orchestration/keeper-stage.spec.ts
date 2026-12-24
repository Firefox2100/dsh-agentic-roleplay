import { createSessionStore } from '@dsh-agentic-roleplay/state'
import { expect, it } from 'vitest'
import type { TurnStore } from '../../../src/host/orchestration/boundaries.ts'
import { keeperTools } from '../../../src/host/orchestration/committer.ts'
import { KeeperSnapshotConflict, stageKeeper } from '../../../src/host/orchestration/keeper-stage.ts'
import { CLAIMS_CASES } from '../../benchmark/claims-cases.ts'
import { jobOf } from '../../benchmark/claims.ts'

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

it('rejects publication when focused knowledge outside the general view changes', () => {
  const { job, session } = jobOf(CLAIMS_CASES[0]!, 'en', 'pass')
  try {
    const characters = session.characters.list()
    const crowded = characters[0]!
    const thin = characters.at(-1)!
    const place = session.transaction(() => {
      let last
      for (let index = 0; index < 201; index += 1) {
        last = session.locations.add({ sourceId: `place-${index}`, name: `Place ${index}`, description: '', features: [] })
        session.knowledge.learn(crowded.id, 'location', last.id, 1, true)
      }
      return last!
    })
    session.knowledge.learn(thin.id, 'location', place.id, 1, true)
    const before = session.records()
    const stage = stageKeeper(job)
    try {
      const records = stage.job.store.story.records({ only: ['knowledge'], reportTruncation: true, knowledgeCharacter: thin.sourceId! })
      expect(records.knowledge).toMatchObject([{ subject: 'place-200', learned_turn: 1 }])
      stage.job.store.story.edit({ turn: 2, events: [{ turn: 2, round: 1, text: 'A drafted entry.', importance: 2 }] })
      session.knowledge.forget(thin.id, 'location', place.id)
      expect(session.records()).toEqual(before)
      expect(() => session.transaction(stage.publish)).toThrow('a records page changed')
      expect(session.events.list().some(event => event.text === 'A drafted entry.')).toBe(false)
    } finally { stage.close() }
  } finally { session.close() }
})

it.each(['description', 'off-list quantity', 'unrelated description'])('rechecks get_item after a staged edit with a concurrent %s change', async (change) => {
  const { job, session } = jobOf(CLAIMS_CASES[0]!, 'en', 'pass')
  const { turn, round } = job.rounds[0]!
  try {
    session.edit({
      turn,
      places: [{ key: 'test-room', name: 'Test Room' }],
      items: Array.from({ length: 101 }, (_, index) => ({
        key: `test-item-${index}`, name: `Item ${index}`, description: 'Original', at: { location: 'test-room' },
      })),
    })
    const key = change === 'off-list quantity' ? 'test-item-100' : 'test-item-0'
    const before = session.records()
    expect(before.items.some(item => item.key === key)).toBe(change !== 'off-list quantity')
    const stage = stageKeeper(job)
    try {
      stage.job.store.story.edit({ turn, itemEdits: [{ item: key, quality: 'Polished' }] })
      const tools = keeperTools(stage.job, job.store.settings().memory, { edits: 0, unchecked: false, needsFullRead: false }, stage.observeItem)
      const lookup = tools.find(tool => tool.name === 'get_item')!
      const observed = await lookup.execute({ item: key } as never, { agent: { session: { id: job.chat } } } as never)
      expect(observed).toMatchObject({ description: 'Original', quantity: 1, quality: 'Polished' })
      stage.job.store.story.edit({ turn, events: [{ turn, round, text: 'Item inspected.', importance: 3 }] })
      const changedKey = change === 'unrelated description' ? 'test-item-1' : key
      const liveItem = session.items.getBySourceId(changedKey)!
      const patch = change === 'off-list quantity' ? { quantity: 2 } : { description: 'New description' }
      session.items.update(liveItem.id, patch)
      expect(session.records()).toEqual(before)
      if (change === 'unrelated description') {
        session.transaction(stage.publish)
        expect(session.items.getBySourceId(key)?.quality).toBe('Polished')
        expect(session.events.list().some(event => event.text === 'Item inspected.')).toBe(true)
      } else {
        expect(() => session.transaction(stage.publish)).toThrow(KeeperSnapshotConflict)
        expect(session.items.getBySourceId(key)?.quality).not.toBe('Polished')
        expect(session.events.list().some(event => event.text === 'Item inspected.')).toBe(false)
      }
      expect(session.items.get(liveItem.id)).toMatchObject(patch)
    } finally { stage.close() }
  } finally { session.close() }
})

it('rejects acknowledgement after a changed lookup even when the keeper proposed no writes', () => {
  const session = createSessionStore(':memory:', { id: 'draft', name: 'Draft', world: { id: 'world', name: 'World' } })
  try {
    session.edit({ turn: 1, places: [{ key: 'room', name: 'Room' }],
      items: [{ key: 'coat', name: 'Coat', description: 'Dry', at: { location: 'room' } }] })
    const stage = stageKeeper({ chat: 'draft', rounds: [], store: { story: session } as unknown as TurnStore })
    try {
      expect(stage.observeItem(story => story.items.getBySourceId('coat')?.description)).toBe('Dry')
      session.items.update(session.items.getBySourceId('coat')!.id, { description: 'Wet' })
      expect(() => session.transaction(stage.publish)).toThrow(KeeperSnapshotConflict)
    } finally { stage.close() }
  } finally { session.close() }
})
