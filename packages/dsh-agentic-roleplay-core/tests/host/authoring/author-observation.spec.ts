import { createSessionStore, type SessionStore } from '@dsh-agentic-roleplay/state'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { observeEditedCharacters } from '../../../src/host/authoring/author-agent.ts'

let session: SessionStore
const place = (key: string) => session.locations.getBySourceId(key)!

beforeEach(() => {
  session = createSessionStore(':memory:', { id: 'author-observe', name: 'Author Observe', world: { id: 'w', name: 'W' } })
  session.edit({
    turn: 1,
    places: [
      { key: 'pier', name: 'The Pier', exits: [{ to: 'market' }] },
      { key: 'market', name: 'The Market', exits: [{ to: 'inn' }] },
      { key: 'inn', name: 'The Inn' },
    ],
    characters: [
      { key: 'ines', name: 'Ines', summary: 'A dockhand who knows the harbor.', place: { location: 'pier' } },
      { key: 'bob', name: 'Bob', summary: 'A sailor who keeps to himself.', place: { location: 'pier' } },
    ],
  })
})
afterEach(() => { session.close() })

describe('what an authoring edit makes a moved character take in', () => {
  it('lets it know the ways out of the place the edit moved it to', () => {
    const ines = session.characters.getBySourceId('ines')!
    const market = place('market')
    session.placements.place('character', ines.id, { locationId: market.id })

    observeEditedCharacters({ story: session }, { moves: [{ character: 'ines', to: 'market' }] }, 1)

    expect(session.planKnownMove(ines.id, { to: place('inn').id })).toMatchObject({ ok: true })
    expect(session.knowledge.knows(ines.id, 'exit', session.locations.getExit(market.id, place('inn').id)!.id)).toBe(true)
  })

  it('does not show the new surroundings to a character the edit did not move', () => {
    const ines = session.characters.getBySourceId('ines')!
    const bob = session.characters.getBySourceId('bob')!
    const market = place('market')
    const exit = session.locations.getExit(market.id, place('inn').id)!
    session.placements.place('character', ines.id, { locationId: market.id })

    observeEditedCharacters({ story: session }, { moves: [{ character: 'ines', to: 'market' }] }, 1)

    expect(session.knowledge.knows(bob.id, 'exit', exit.id)).toBe(false)
  })
})
