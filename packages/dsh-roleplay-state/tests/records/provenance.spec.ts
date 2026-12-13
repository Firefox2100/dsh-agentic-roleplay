import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InvalidEditError, parseRecordsEdit, type RecordsEdit, type SessionStore } from '../../src/index.ts'
import { memoryStore, newCharacter } from '../helpers.ts'

let store: SessionStore
beforeEach(() => {
  store = memoryStore()
  for (const [sourceId, name] of [['holmes', 'Holmes'], ['helen', 'Helen']] as const) {
    const { id } = store.characters.add(newCharacter({ sourceId, name, aliases: [] }))
    store.characterStates.create(id, { publicState: name, innerState: '', activity: 'idle' })
  }
  store.locations.add({ sourceId: 'study', name: 'Study', description: '', features: [] })
})
afterEach(() => { store.close() })

const id = (key: string) => store.characters.getBySourceId(key)!.id
const happening = (text: string) => ({ turn: 1, round: 1, text, importance: 3, perceivedBy: [{ character: 'holmes', mode: 'witnessed' as const }] })
const problemsOf = (change: RecordsEdit): string[] => {
  try { store.edit(change) } catch (error) { if (error instanceof InvalidEditError) return [...error.problems]; throw error }
  return []
}

describe('what opened a thread, what taught a character of a place, what changed a relationship', () => {
  it('keeps the event a thread was opened by and the one that settled it, whether the event is in the same edit or recorded before', () => {
    const first = store.edit({ turn: 1, events: [happening('Helen asks for help.')], threadsOpened: ['Who frightens Helen?'], threadEvents: [{ threadNew: 0, role: 'opened', eventNew: 0 }] })
    const thread = store.threads.list()[0]!
    expect(thread.openedEventId).toBe(first.eventIds[0])
    const later = store.edit({ turn: 2, events: [{ ...happening('Holmes names the culprit.'), turn: 2 }], threadsResolved: [thread.id], threadEvents: [{ thread: thread.id, role: 'resolved', eventNew: 0 }] })
    expect(store.threads.get(thread.id)).toMatchObject({ status: 'resolved', openedEventId: first.eventIds[0], resolvedEventId: later.eventIds[0] })
    expect(store.records().open_threads).toEqual([])
  })

  it('shows the opening event in the records a keeper reads', () => {
    const first = store.edit({ turn: 1, events: [happening('Helen asks for help.')], threadsOpenedKnown: ['Who frightens Helen?'], threadEvents: [{ threadNew: 0, role: 'opened', eventNew: 0 }] })
    expect(store.records().open_threads[0]).toMatchObject({ opened_event: first.eventIds[0] })
  })

  it('keeps the first event a character learned of a place through, and fills it in when none was known', () => {
    const study = store.locations.getBySourceId('study')!
    store.edit({ turn: 1, knowledge: [{ character: 'helen', kind: 'location', subject: 'study' }] })
    expect(store.knowledge.get(id('helen'), 'location', study.id)?.sourceEventId).toBeUndefined()
    const told = store.edit({ turn: 2, events: [{ ...happening('Holmes describes the study.'), turn: 2 }], knowledge: [{ character: 'helen', kind: 'location', subject: 'study', eventNew: 0 }] })
    expect(store.knowledge.get(id('helen'), 'location', study.id)?.sourceEventId).toBe(told.eventIds[0])
    const again = store.edit({ turn: 3, events: [{ ...happening('Holmes describes it again.'), turn: 3 }], knowledge: [{ character: 'helen', kind: 'location', subject: 'study', eventNew: 0 }] })
    expect(again.eventIds[0]).not.toBe(told.eventIds[0])
    expect(store.knowledge.get(id('helen'), 'location', study.id)?.sourceEventId).toBe(told.eventIds[0])
  })

  it('logs each real change of a relationship with its turn and the event that changed it, and nothing for a touch that changes nothing', () => {
    store.edit({ turn: 1, relationships: [{ from: 'helen', to: 'holmes', label: 'stranger', trust: 0 }] })
    store.edit({ turn: 1, relationships: [{ from: 'helen', to: 'holmes', trust: 0 }] })
    const rescue = store.edit({ turn: 2, events: [{ ...happening('Holmes saves Helen.'), turn: 2 }], relationships: [{ from: 'helen', to: 'holmes', label: 'protector', trust: 0.8, eventNew: 0 }] })
    store.edit({ turn: 5, relationships: [{ from: 'helen', to: 'holmes', trust: 0.3 }] })
    const history = store.relationships.history(id('helen'), id('holmes'))
    expect(history.map(change => [change.turn, change.label, change.trust, change.eventId])).toEqual([[1, 'stranger', 0, undefined], [2, 'protector', 0.8, rescue.eventIds[0]], [5, 'protector', 0.3, undefined]])
    store.relationships.remove(id('helen'), id('holmes'))
    expect(store.relationships.history(id('helen'), id('holmes'))).toHaveLength(3)
  })

  it('does not attach a new event to an older relationship state when the cited edit changes nothing', () => {
    store.edit({ turn: 1, relationships: [{ from: 'helen', to: 'holmes', label: 'friend', trust: 0.5 }] })
    store.edit({ turn: 2, events: [{ ...happening('Holmes greets Helen.'), turn: 2 }], relationships: [{ from: 'helen', to: 'holmes', trust: 0.5, eventNew: 0 }] })
    const history = store.relationships.history(id('helen'), id('holmes'))
    expect(history).toMatchObject([{ turn: 1 }])
    expect(history[0]).not.toHaveProperty('eventId')
  })

  it('refuses an event that does not exist, or one named twice, and a thread position the edit does not have', () => {
    expect(problemsOf({ turn: 1, threadsOpened: ['A question.'], threadEvents: [{ threadNew: 0, role: 'opened', event: 99 }] })[0]).toContain('there is no event 99')
    expect(problemsOf({ turn: 1, events: [happening('x')], threadsOpened: ['A question.'], threadEvents: [{ threadNew: 3, role: 'opened', eventNew: 0 }] })[0]).toContain('no position 3')
    expect(problemsOf({ turn: 1, relationships: [{ from: 'helen', to: 'holmes', label: 'friend', event: 1, eventNew: 0 }] })[0]).toContain('not both')
    expect(problemsOf({ turn: 1, knowledge: [{ character: 'helen', kind: 'location', subject: 'study', eventNew: 4 }] })[0]).toContain('no position 4')
    expect(problemsOf({ turn: 1, relationships: [{ from: 'helen', to: 'holmes', label: 'friend' }, { from: 'helen', to: 'holmes', trust: 0.5 }] }).some(problem => problem.includes('already changed in this edit'))).toBe(true)
    expect(store.threads.list()).toEqual([])
  })

  it('lets a thread link that names no event or no thread go, and takes the recorded thread when both are named', () => {
    const opened = store.threads.open('An older question.', 1)
    const result = store.edit({ turn: 2, threadsOpened: ['A new question.'], threadEvents: [{ threadNew: 0, role: 'opened' }, { role: 'resolved', eventNew: 0 }, { thread: opened.id, threadNew: 9, role: 'opened', eventNew: 0 }], events: [happening('x')] })
    expect(result.writes).toBeGreaterThan(0)
    expect(store.threads.get(opened.id)?.openedEventId).toBe(result.eventIds[0])
    expect(store.threads.list().find(thread => thread.text === 'A new question.')?.openedEventId).toBeUndefined()
  })

  it('reads the wire format of all three', () => {
    const edit = parseRecordsEdit({ turn: 1, thread_events: [{ thread_new: 0, role: 'opened', event_new: 0 }], relationships: [{ from: 'a', to: 'b', event: 3 }], knowledge: [{ character: 'a', kind: 'item', subject: 'k', event_new: 1 }] })
    expect(edit.threadEvents).toEqual([{ threadNew: 0, role: 'opened', eventNew: 0 }])
    expect(edit.relationships?.[0]).toMatchObject({ event: 3 })
    expect(edit.knowledge?.[0]).toMatchObject({ eventNew: 1 })
  })
})

describe('what a character used to believe', () => {
  const believe = (text: string, turn = 1) => store.edit({ turn, beliefs: [{ character: 'helen', kind: 'belief', text, importance: 3 }] }).beliefIds[0]!

  it('keeps an earlier wording when the words or the sureness change, and not when only the importance does', () => {
    const id0 = believe('Holmes can be trusted.')
    store.edit({ turn: 2, beliefEdits: [{ id: id0, importance: 4 }] })
    expect(store.memories.past(id('helen'))).toEqual([])
    store.edit({ turn: 3, beliefEdits: [{ id: id0, text: 'Holmes hides things, but can be trusted.' }] })
    store.edit({ turn: 5, beliefEdits: [{ id: id0, confidence: 'doubtful' }] })
    const past = store.memories.past(id('helen'))
    expect(past.map(entry => [entry.text, entry.how, entry.formedTurn, entry.endedTurn, entry.memoryId])).toEqual([['Holmes can be trusted.', 'revised', 1, 3, id0], ['Holmes hides things, but can be trusted.', 'revised', 3, 5, id0]])
    expect(store.memories.get(id0)?.text).toBe('Holmes hides things, but can be trusted.')
  })

  it('keeps a belief that was given up, away from everything that recalls', () => {
    const gone = believe('Holmes is a fraud.')
    store.edit({ turn: 4, beliefRetractions: [gone] })
    expect(store.memories.get(gone)).toBeUndefined()
    expect(store.memories.past(id('helen'))).toMatchObject([{ text: 'Holmes is a fraud.', how: 'retracted', formedTurn: 1, endedTurn: 4 }])
    expect(store.records().past_beliefs).toMatchObject([{ character: 'helen', text: 'Holmes is a fraud.', how: 'retracted' }])
    expect(store.records({ only: ['beliefs'] }).past_beliefs).toEqual([])
    expect(store.recallIndex.pending(100).some(item => item.text.includes('fraud'))).toBe(false)
  })
})
