import { describe, expect, it } from 'vitest'
import { danglingReferences } from '../../src/records/references.ts'
import { memoryStore, newCharacter } from '../helpers.ts'

function story() {
  const store = memoryStore()
  const arthur = store.characters.add(newCharacter({ sourceId: 'arthur', name: 'Arthur' }))
  const clara = store.characters.add(newCharacter({ sourceId: 'clara', name: 'Clara' }))
  const hall = store.locations.add({ sourceId: 'hall', name: 'Hall', description: '', features: [] })
  store.placements.place('character', arthur.id, { locationId: hall.id })
  const { event } = store.events.add({ turn: 2, round: 1, text: 'Clara locks the door.', importance: 3, tags: [], involves: [arthur.id, clara.id] }, [
    { characterId: arthur.id, mode: 'witnessed', content: 'Clara locked the door.', gist: 'door locked', accuracy: 'accurate' },
  ])
  store.memories.add({ characterId: arthur.id, kind: 'belief', text: 'Clara hides something.', about: [clara.id], importance: 3, turn: 2 })
  store.claims.add({ text: 'The door was never locked.', byCharacterId: clara.id, assertedEventId: event.id, createdTurn: 2 })
  store.threads.open('Who has the key?', 2, true, event.id)
  store.variables.define({ key: 'dust', name: 'Dust', kind: 'number', subject: 'world', min: 0, max: 5, default: 1 })
  store.variables.set('dust', 'world', 0, { value: 4 }, 2)
  store.variables.set('valence', 'character', arthur.id, { value: -0.5, baseline: 0.3 }, 2)
  store.pendingCommits.enqueue(2, 1, { entries: [] } as never)
  return { store, arthur, hall }
}

describe('letting go of parts of a story', () => {
  it('forgets its memory and what hung on it, and leaves who, where and what are', () => {
    const { store, arthur, hall } = story()
    expect(store.recallIndex.pending(10).length).toBeGreaterThan(0)
    store.forget({ memory: true })
    expect(store.events.list()).toEqual([])
    expect(store.memories.list(arthur.id)).toEqual([])
    expect(store.claims.list()).toEqual([])
    expect(store.pendingCommits.list()).toEqual([])
    expect(store.recallIndex.pending(10)).toEqual([])
    expect(store.threads.list().map(thread => thread.text)).toEqual(['Who has the key?'])
    expect(store.threads.list()[0]!.openedEventId).toBeUndefined()
    expect(store.characters.list()).toHaveLength(2)
    expect(store.placements.get('character', arthur.id)?.locationId).toBe(hall.id)
    expect(danglingReferences(store)).toEqual([])
  })

  it('returns tracked values to their defaults and a feeling to the temperament, without touching the rest', () => {
    const { store, arthur } = story()
    store.forget({ values: true })
    expect(store.variables.value('dust', 'world', 0)).toBe(1)
    expect(store.variables.value('valence', 'character', arthur.id)).toBe(0.3)
    expect(store.events.list()).toHaveLength(1)
  })

  it('lets go of the threads alone', () => {
    const { store } = story()
    store.forget({ threads: true })
    expect(store.threads.list()).toEqual([])
    expect(store.events.list()).toHaveLength(1)
  })

  it('does nothing for nothing asked', () => {
    const { store } = story()
    store.forget({})
    expect([store.events.list().length, store.threads.list().length, store.claims.list().length]).toEqual([1, 1, 1])
  })
})
