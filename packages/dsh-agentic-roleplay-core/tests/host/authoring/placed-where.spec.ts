import { describe, expect, it } from 'vitest'
import { placedWhereThePlayerIs } from '../../../src/host/authoring/author-agent.ts'

/** A store whose player's character stands somewhere; the helper only reads where that is. */
const at = (key: string): never => ({ cast: () => [{ key: 'rae', character: { control: 'player' }, place: { location: { id: 1, sourceId: key }, position: '' } }] }) as never

describe('where a person made up without a place is put', () => {
  it('is the one place the same edit makes, not where the player happens to stand', () => {
    const out = placedWhereThePlayerIs({ characters: [{ key: 'dorian', name: 'Dorian' }], places: [{ key: 'throwing-tent', name: "The knife-thrower's booth", parent: 'midway' }] }, at('marshal-tent'))
    expect(out['characters']).toEqual([{ key: 'dorian', name: 'Dorian', place: { location: 'throwing-tent' } }])
  })

  it('falls back to the place of the player\'s character when the edit makes no place or several', () => {
    expect(placedWhereThePlayerIs({ characters: [{ key: 'a' }] }, at('courtyard'))['characters']).toEqual([{ key: 'a', place: { location: 'courtyard' } }])
    expect(placedWhereThePlayerIs({ characters: [{ key: 'a' }], places: [{ key: 'p' }, { key: 'q' }] }, at('courtyard'))['characters']).toEqual([{ key: 'a', place: { location: 'courtyard' } }])
    expect(placedWhereThePlayerIs({ characters: [{ key: 'a' }], places: [null, 3, { key: 4 }] }, at('courtyard'))['characters']).toEqual([{ key: 'a', place: { location: 'courtyard' } }])
  })

  it('keeps the place the author gave', () => {
    expect(placedWhereThePlayerIs({ characters: [{ key: 'a', place: { location: 'stall' } }], places: [{ key: 'p' }] }, at('courtyard'))['characters']).toEqual([{ key: 'a', place: { location: 'stall' } }])
  })

  it('leaves the edit alone when there is nowhere to put anyone', () => {
    const args = { characters: [{ key: 'a' }] }
    expect(placedWhereThePlayerIs(args, { cast: () => [] } as never)).toBe(args)
    expect(placedWhereThePlayerIs({ places: [{ key: 'p' }] }, at('courtyard'))).toEqual({ places: [{ key: 'p' }] })
  })
})
