import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvalidEditError, applyRecordsEdit, characterKey, parseRecordsEdit, readRecords, recordsEditSchema, type RecordsEdit, type SessionStore } from '../../src/index.ts'
import { memoryStore, newCharacter } from '../helpers.ts'

let store: SessionStore
beforeEach(() => {
  store = memoryStore()
  for (const [sourceId, name] of [['alice', 'Alice'], ['bob', 'Bob']] as const) {
    const { id } = store.characters.add(newCharacter({ sourceId, name, aliases: [] }))
    store.characterStates.create(id, { publicState: `${name} waits`, innerState: '', activity: 'idle' })
  }
})
afterEach(() => { store.close() })

const edit = (overrides: Partial<RecordsEdit> = {}): RecordsEdit => ({ turn: 1, ...overrides })
const problemsOf = (change: RecordsEdit): string[] => {
  try { store.edit(change) } catch (error) { if (error instanceof InvalidEditError) return [...error.problems]; throw error }
  return []
}
const idOf = (key: string) => store.characters.getBySourceId(key)!.id

describe('what a belief rests on', () => {
  const seen = (character: string, text = 'Bob took the key.') => store.edit(edit({ events: [{ turn: 1, round: 1, text, importance: 3, perceivedBy: [{ character, mode: 'witnessed' }] }] })).eventIds[0]!
  const perception = (eventId: number, character: string): number => store.events.perceptionsOf(eventId).find(entry => entry.characterId === idOf(character))!.id

  it('is written with the belief, with how sure the character is, and is read back', () => {
    const mine = perception(seen('alice'), 'alice')
    const result = store.edit(edit({ turn: 2, beliefs: [{ character: 'alice', kind: 'belief', text: 'Bob is a thief.', importance: 3, confidence: 'sure', evidenceFor: [mine] }] }))
    const [belief] = store.memories.list(idOf('alice'))
    expect(belief).toMatchObject({ id: result.beliefIds[0], confidence: 'sure' })
    expect(store.memories.evidenceOf(belief!.id)).toEqual([{ memoryId: belief!.id, perceptionId: mine, relation: 'supports', turn: 2 }])
    expect(readRecords(store).beliefs).toMatchObject([{ id: belief!.id, confidence: 'sure', evidence_for: [mine], evidence_against: [] }])
  })

  it('can be added to a belief, which then doubts itself, and goes with the belief', () => {
    const mine = perception(seen('alice'), 'alice')
    const later = perception(seen('alice', 'Bob returned the key.'), 'alice')
    store.edit(edit({ beliefs: [{ character: 'alice', kind: 'belief', text: 'Bob is a thief.', importance: 3, evidenceFor: [mine] }] }))
    const [belief] = store.memories.list(idOf('alice'))
    expect(belief!.confidence).toBe('likely')
    store.edit(edit({ turn: 3, beliefEdits: [{ id: belief!.id, confidence: 'doubtful', evidenceAgainst: [later] }] }))
    expect(store.memories.get(belief!.id)?.confidence).toBe('doubtful')
    expect(store.memories.evidenceIndex(idOf('alice'))).toEqual({ folded: new Map([[mine, [belief!.id]]]), disputed: new Set([belief!.id]) })
    store.edit(edit({ beliefRetractions: [belief!.id] }))
    expect(store.memories.evidenceOf(belief!.id)).toEqual([])
  })

  it('names what is wrong with it: a confidence that is not one, a perception that is not there or is another character\'s', () => {
    const bobs = perception(seen('bob'), 'bob')
    expect(problemsOf(edit({ beliefs: [{ character: 'alice', kind: 'belief', text: 'x', importance: 2, confidence: 'certain' as never, evidenceFor: [bobs, 999] }] }))).toEqual([
      'beliefs[0]: confidence is one of doubtful, likely, sure',
      `beliefs[0].evidence_for: perception ${bobs} is not one the character took in`,
      'beliefs[0].evidence_for: there is no perception 999 (read_records shows the ids)',
    ])
  })

  it('is read from the wire format, and offered in its schema', () => {
    const parsed = parseRecordsEdit({ turn: 1, beliefs: [{ character: 'alice', kind: 'belief', text: 'x', importance: 2, confidence: 'sure', evidence_for: [4], evidence_against: [5] }], belief_edits: [{ id: 1, confidence: 'doubtful', evidence_against: [6] }] })
    expect(parsed.beliefs?.[0]).toMatchObject({ confidence: 'sure', evidenceFor: [4], evidenceAgainst: [5] })
    expect(parsed.beliefEdits?.[0]).toMatchObject({ confidence: 'doubtful', evidenceAgainst: [6] })
    const schema = recordsEditSchema() as unknown as { properties: { beliefs: { items: { properties: Record<string, unknown> } } } }
    expect(Object.keys(schema.properties.beliefs.items.properties)).toEqual(expect.arrayContaining(['confidence', 'evidence_for', 'evidence_against']))
  })
})

describe('applying an edit', () => {
  it('writes state, events with who took them in, beliefs and threads together', () => {
    const result = store.edit(edit({
      states: [{ character: 'alice', publicState: ' Standing at the bar. ', activity: 'pouring'}],
      events: [{ turn: 1, round: 1, text: ' Bob took the key. ', importance: 4, tags: ['Key', ' key ', 'desk'], involves: ['bob'], perceivedBy: [{ character: 'alice', mode: 'witnessed' }, { character: 'bob', mode: 'witnessed', content: 'I took the key.', accuracy: 'partial' }] }],
      beliefs: [{ character: 'alice', kind: 'relationship', text: 'Bob is a thief.', about: ['bob'], importance: 3 }],
      threadsOpened: ['Where did the key go?'],
    }))
    expect(result).toMatchObject({ eventIds: [1], beliefIds: [1], writes: 4 })
    expect(store.characterStates.get(idOf('alice'))).toMatchObject({ publicState: 'Standing at the bar.', activity: 'pouring', innerState: '' })
    expect(store.events.get(1)).toMatchObject({ text: 'Bob took the key.', tags: ['key', 'desk'], involves: [idOf('bob')] })
    const perceptions = store.events.perceptionsOf(1)
    expect(perceptions.map(entry => [entry.characterId, entry.content, entry.accuracy])).toEqual([[idOf('alice'), 'Bob took the key.', 'accurate'], [idOf('bob'), 'I took the key.', 'partial']])
    expect(perceptions[0]?.gist).toBe('Bob took the key.')
    expect(store.memories.list(idOf('alice'))[0]).toMatchObject({ turn: 1, about: [idOf('bob')] })
    expect(store.threads.list('open')[0]).toMatchObject({ text: 'Where did the key go?', openedTurn: 1 })
  })

  it('corrects and removes what was recorded', () => {
    store.edit(edit({ events: [{ turn: 1, round: 1, text: 'one', importance: 2, perceivedBy: [{ character: 'alice', mode: 'heard' }] }, { turn: 1, round: 1, text: 'two', importance: 2 }], beliefs: [{ character: 'bob', kind: 'belief', text: 'x', importance: 2 }], threadsOpened: ['t'] }))
    store.edit(edit({
      eventEdits: [{ id: 1, text: 'one, corrected', importance: 5, involves: ['alice'], perceivedBy: [{ character: 'bob', mode: 'told' }] }],
      eventRetractions: [2], beliefEdits: [{ id: 1, text: 'y', about: ['alice'] }], threadsResolved: [1],
    }))
    expect(store.events.list().map(event => [event.id, event.text, event.importance])).toEqual([[1, 'one, corrected', 5]])
    expect(store.events.perceptionsOf(1).map(entry => [entry.characterId, entry.mode])).toEqual([[idOf('bob'), 'told']])
    expect(store.memories.get(1)).toMatchObject({ text: 'y', about: [idOf('alice')] })
    expect(store.threads.get(1)?.status).toBe('resolved')
    store.edit(edit({ beliefRetractions: [1] }))
    expect(store.memories.get(1)).toBeUndefined()
  })

  it('refuses an event whose words the round already holds, also when the same edit retracts the earlier one', () => {
    const first = [{ turn: 1, round: 1, text: 'Bob took the key.', importance: 3 }, { turn: 1, round: 1, text: 'Alice saw it.', importance: 3 }]
    const ids = store.edit(edit({ events: first })).eventIds
    expect(problemsOf(edit({ events: [{ turn: 1, round: 1, text: ' bob took the KEY ', importance: 3 }] }))).toEqual([`events[0]: turn 1, round 1 already holds these words (event ${ids[0]}): change it with event_edits instead of writing it again`])
    expect(problemsOf(edit({ events: first, eventRetractions: ids }))).toHaveLength(2)
    expect(problemsOf(edit({ events: [{ turn: 1, round: 1, text: 'Same.', importance: 2 }, { turn: 1, round: 1, text: 'same', importance: 2 }] }))).toEqual(['events[1]: turn 1, round 1 already holds these words (earlier in this edit): change it with event_edits instead of writing it again'])
    expect(problemsOf(edit({ events: [{ turn: 1, round: 2, text: 'Bob took the key.', importance: 3 }] }))).toEqual([])
    expect(store.events.list()).toHaveLength(3)
  })

  it('names every problem and writes nothing when there is one', () => {
    const before = store.records()
    expect(problemsOf(edit({
      turn: 0,
      states: [{ character: 'carol', activity: 'x' }, { character: 'alice' }, { character: 'bob' }],
      events: [{ turn: 1, round: 1, text: ' ', importance: 9, involves: ['dan'], perceivedBy: [{ character: 'alice', mode: 'witnessed' }, { character: 'alice', mode: 'heard' }, { character: 'bob', mode: 'dreamt' as never }] }],
      eventEdits: [{ id: 99 }], eventRetractions: [98], beliefs: [{ character: 'alice', kind: 'rumour' as never, text: '', importance: 0 }], beliefEdits: [{ id: 97 }], beliefRetractions: [96], threadsResolved: [95], threadsOpened: [' '],
    }))).toEqual([
      'turn must be a whole number from 1',
      'states[0]: there is no character "carol" (the characters are: alice, bob)',
      'states[1]: nothing to change',
      'states[2]: nothing to change',
      'events[0]: say what happened',
      'events[0]: importance must be a whole number from 1 to 5',
      'events[0].involves: there is no character "dan" (the characters are: alice, bob)',
      'events[0].perceived_by[1]: alice is listed twice',
      'events[0].perceived_by[2]: unknown mode "dreamt" (witnessed, heard, told, inferred)',
      'event_edits[0]: there is no event 99 (read_records shows the ids)',
      'event_retractions: there is no event 98 (read_records shows the ids)',
      'beliefs[0]: unknown kind "rumour" (belief, relationship, knowledge)',
      'beliefs[0]: say what the character believes or knows',
      'beliefs[0]: importance must be a whole number from 1 to 5',
      'belief_edits[0]: there is no belief 97 (read_records shows the ids)',
      'belief_retractions: there is no belief 96 (read_records shows the ids)',
      'threads_opened[0]: say what is unsettled',
      'threads_resolved: there is no thread 95',
    ])
    expect(store.records()).toEqual(before)
  })

  it('is undone as a whole when it fails half way', () => {
    store.edit(edit({ events: [{ turn: 1, round: 1, text: 'one', importance: 2 }] }))
    store.events.add = () => { throw new Error('disk full') }
    expect(() => store.edit(edit({ states: [{ character: 'alice', activity: 'changed' }], events: [{ turn: 1, round: 1, text: 'two', importance: 2 }] }))).toThrow('disk full')
    expect(store.characterStates.get(idOf('alice'))?.activity).toBe('idle')
  })
})

describe('the wire format', () => {
  it('reads what models write, in snake_case', () => {
    const parsed = parseRecordsEdit({
      turn: 2,
      states: [{ character: 'alice', public_state: 'p', inner_state: 'i', activity: 'a' }],
      events: [{ turn: 2, round: 1, text: 't', importance: 3, tags: ['k'], involves: ['bob'], perceived_by: [{ character: 'alice', mode: 'heard', content: 'c', gist: 'g', accuracy: 'partial' }] }],
      event_edits: [{ id: 1, text: 'x' }], event_retractions: [2], beliefs: [{ character: 'bob', kind: 'belief', text: 'b', about: ['alice'], importance: 2 }],
      belief_edits: [{ id: 1, importance: 4 }], belief_retractions: [3], threads_opened: ['o'], threads_resolved: [4],
    })
    expect(parsed).toEqual({
      turn: 2,
      perceptionEdits: [],
      perceptionsAdded: [],
      characters: [],
      items: [],
      slots: [],
      itemChanges: [],
      itemEdits: [],
      places: [],
      exits: [],
      relationships: [],
      relationshipRetractions: [],
      knowledge: [],
      knowledgeRetractions: [],
      factionStates: [],
      factionMemberships: [],
      factionRelationships: [],
      factionIntentsAdded: [],
      placeEdits: [],
      exitChanges: [],
      moves: [],
      variableChanges: [],
      variables: [],
      intentsAdded: [],
      intentEdits: [],
      engagements: [],
      engagementEdits: [],
      routines: [],
      routineExceptions: [],
      states: [{ character: 'alice', publicState: 'p', innerState: 'i', activity: 'a' }],
      events: [{ turn: 2, round: 1, text: 't', importance: 3, tags: ['k'], involves: ['bob'], perceivedBy: [{ character: 'alice', mode: 'heard', content: 'c', gist: 'g', accuracy: 'partial' }] }],
      eventEdits: [{ id: 1, text: 'x' }], eventRetractions: [2], beliefs: [{ character: 'bob', kind: 'belief', text: 'b', about: ['alice'], importance: 2 }],
      beliefEdits: [{ id: 1, importance: 4 }], beliefRetractions: [3], threadsOpened: ['o'], threadsDistinct: [], threadsOpenedKnown: [], threadsKnown: [], threadsResolved: [4], threadEvents: [], claims: [], claimLinks: [], claimUnlinks: [], claimStatuses: [], claimRetractions: [], claimQuestions: [], concealments: [], groupMembers: [], triggers: [],
    })
  })

  it('refuses what is not shaped as an edit, and leaves the rest to the checks of applying it', () => {
    expect(() => parseRecordsEdit('x')).toThrow(InvalidEditError)
    expect(() => parseRecordsEdit({ turn: 1, events: 'x', states: [1], event_retractions: ['a'] })).toThrow(/states\[0\] must be an object.*events must be a list.*event_retractions must be a list of numbers/)
    expect(parseRecordsEdit({}).turn).toBe(0)
    expect(problemsOf(parseRecordsEdit({}))).toEqual(['turn must be a whole number from 1'])
  })

  it('has a schema that names the characters a model may use, and adds the corrections when asked', () => {
    const plain = recordsEditSchema({ characters: ['alice', 'bob'] })
    expect(JSON.stringify(plain)).toContain('"enum":["alice","bob"]')
    expect(plain.properties).not.toHaveProperty('event_edits')
    expect(plain.required).toEqual(['turn'])
    expect(recordsEditSchema({ changes: true }).properties).toHaveProperty('event_edits')
    expect(recordsEditSchema().additionalProperties).toBe(false)
  })
})

describe('reading the records back', () => {
  it('reads only requested turns and sections, keeping event order and exact rounds', () => {
    store.edit(edit({ events: [
      { turn: 1, round: 1, text: 'first', importance: 2 },
      { turn: 1, round: 2, text: 'other round', importance: 2 },
      { turn: 3, round: 1, text: 'last', importance: 2 },
    ] }))
    const list = vi.spyOn(store.events, 'list')
    const hidden = vi.spyOn(store.concealment, 'hiddenFrom')
    try {
      const view = readRecords(store, { only: ['events'], rounds: [
        { turn: 3, round: 1 }, { turn: 1, round: 1 }, { turn: 1, round: 1 },
      ] })
      expect(view.events.map(event => event.text)).toEqual(['first', 'last'])
      expect(view.characters).toEqual([])
      expect(list.mock.calls).toEqual([[{ turn: 1 }], [{ turn: 3 }]])
      expect(hidden).not.toHaveBeenCalled()
    } finally {
      list.mockRestore()
      hidden.mockRestore()
    }
  })

  it('shows states, the events of the rounds asked for with who took them in, beliefs of their turns and open threads', () => {
    store.edit(edit({
      events: [{ turn: 1, round: 1, text: 'a', importance: 2, involves: ['alice'], perceivedBy: [{ character: 'alice', mode: 'witnessed' }] }, { turn: 1, round: 2, text: 'b', importance: 2 }],
      beliefs: [{ character: 'alice', kind: 'belief', text: 'x', importance: 2 }], threadsOpened: ['open one'],
    }))
    store.edit({ turn: 2, beliefs: [{ character: 'bob', kind: 'belief', text: 'later', importance: 2 }] })
    const all = readRecords(store)
    expect(all.events).toHaveLength(2)
    expect(all.characters.map(entry => [entry.character, entry.controlled_by, entry.public_state])).toEqual([['alice', 'an agent', 'Alice waits'], ['bob', 'an agent', 'Bob waits']])
    const round = readRecords(store, { rounds: [{ turn: 1, round: 1 }] })
    expect(round.events.map(event => event.text)).toEqual(['a'])
    expect(round.events[0]).toMatchObject({ involves: ['alice'], perceived_by: [{ character: 'alice', mode: 'witnessed', accuracy: 'accurate' }] })
    expect(round.beliefs.map(belief => belief.text)).toEqual(['x'])
    expect(round.open_threads).toEqual([{ id: 1, text: 'open one', opened_turn: 1, player_knows: false }])
  })

  it('names a character by its key: its id in the world, or its number when it has none', () => {
    const made = store.characters.add(newCharacter({ sourceId: undefined, name: 'Walk-on', aliases: [] }))
    expect(characterKey(made)).toBe(String(made.id))
    expect(applyRecordsEdit(store, { turn: 1, states: [{ character: String(made.id), activity: 'x' }] }).writes).toBe(1)
    expect(store.characterStates.get(made.id)?.activity).toBe('x')
  })
})

describe('which threads the player\'s character knows of', () => {
  it('opens a thread as known, or tells the character of an open one, and refuses what is not there or already settled', () => {
    store.edit(edit({ threadsOpened: ['The cellar is flooding'], threadsOpenedKnown: ['Deliver the letter to the harbourmaster'] }))
    expect(store.threads.list('open').map(thread => [thread.text, thread.playerKnows])).toEqual([['The cellar is flooding', false], ['Deliver the letter to the harbourmaster', true]])
    store.edit(edit({ turn: 2, threadsKnown: [1] }))
    expect(store.threads.get(1)?.playerKnows).toBe(true)
    expect(problemsOf(edit({ turn: 3, threadsKnown: [99] }))).toEqual(['threads_known: there is no thread 99'])
    store.edit(edit({ turn: 3, threadsResolved: [2] }))
    expect(problemsOf(edit({ turn: 4, threadsKnown: [2] }))).toEqual(['threads_known: thread 2 is already settled'])
    expect(problemsOf(edit({ turn: 4, threadsOpenedKnown: ['  '] }))).toEqual(['threads_opened_known[0]: say what is unsettled'])
  })

  it('judges a known thread against the open ones like any other, and shows what is known when the records are read', () => {
    store.edit(edit({ threadsOpened: ['Where did the vault key go after the festival?'] }))
    expect(problemsOf(edit({ turn: 2, threadsOpenedKnown: ['Where did the key to the vault go after the festival'] }))).toEqual([expect.stringMatching(/threads_opened_known\[0\]: resembles thread 1 .* threads_known tells the player's character .* threads_distinct/)])
    expect(problemsOf(edit({ turn: 2, threadsOpened: ['Who is following Clara through the market?'], threadsOpenedKnown: ['Who is following Clara through the market'] }))).toEqual([expect.stringMatching(/threads_opened_known\[0\]: resembles the thread opened as threads_opened\[0\]/)])
    expect(store.records().open_threads).toEqual([{ id: 1, text: 'Where did the vault key go after the festival?', opened_turn: 1, player_knows: false }])
  })

  it('is offered in the schema and read from the wire', () => {
    expect(JSON.stringify(recordsEditSchema())).toContain('threads_opened_known')
    expect(parseRecordsEdit({ turn: 1, threads_opened_known: ['a b c', 7], threads_known: [2] })).toMatchObject({ threadsOpenedKnown: ['a b c'], threadsKnown: [2] })
  })
})

describe('threads that restate an open one', () => {
  it('are refused with the thread they resemble, unless the writer says they are separate, and a settled one may be opened again', () => {
    store.edit(edit({ threadsOpened: ['Where did the vault key go after the festival?'] }))
    expect(problemsOf(edit({ turn: 2, threadsOpened: ['Where did the key to the vault go after the festival'] }))).toEqual([expect.stringMatching(/threads_opened\[0\]: resembles thread 1 .* threads_distinct/)])
    expect(problemsOf(edit({ turn: 2, threadsOpened: ['Who is following Clara through the market?'] }))).toEqual([])
    expect(problemsOf(edit({ turn: 2, threadsDistinct: ['Where did the key to the vault go after the festival'] }))).toEqual([])
    expect(store.threads.list('open')).toHaveLength(3)
    expect(problemsOf(edit({ turn: 3, threadsResolved: [1, 3], threadsOpened: ['Where did the vault key go after the festival, really?'] }))).toEqual([])
  })

  it('also catches the same thread twice in one edit, and is offered in the schema', () => {
    expect(problemsOf(edit({ threadsOpened: ['The lighthouse keeper is hiding something', 'The lighthouse keeper hides something'] }))).toEqual([expect.stringMatching(/resembles the thread opened as threads_opened\[0\]/)])
    expect(JSON.stringify(recordsEditSchema())).toContain('threads_distinct')
    expect(parseRecordsEdit({ turn: 1, threads_distinct: ['a b c'] }).threadsDistinct).toEqual(['a b c'])
  })
})
