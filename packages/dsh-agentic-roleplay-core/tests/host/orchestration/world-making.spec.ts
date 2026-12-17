import { describe, expect, it } from 'vitest'
import { introduceThing } from '../../../src/host/orchestration/world-making.ts'
import { itemProblems, mendOocMoves, moveProblems } from '../../../src/host/orchestration/turn-rules.ts'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'

/** What the function reads of a turn's store, and what it writes. */
const storeOf = (made: unknown[]) => ({
  settings: () => ({ ...DEFAULT_SETTINGS, authoring: { ...DEFAULT_SETTINGS.authoring, enabled: true, thingsPerTurn: 4 } }),
  cast: () => [],
  story: { consolidation: { createdIn: () => [] }, items: { list: () => [] }, edit: (edit: unknown) => { made.push(edit) } },
}) as never

const owner = { chat: 'session-x', turn: 1 } as never

describe('introducing a thing', () => {
  for (const phase of ['idle', 'resolving', 'retrying', 'between'] as const) {
    it(`is allowed while the round is ${phase}: a ruling may hand over a thing that does not exist yet, and a round that cannot be resolved without it cannot be resolved first`, () => {
      const made: unknown[] = []
      const thing = introduceThing(storeOf(made), { phase } as never, owner, { name: 'Dry towel', at: 'pier' })
      expect(thing).toMatchObject({ name: 'Dry towel', where: 'at pier' })
      expect(made).toHaveLength(1)
    })
  }
})

describe('a thing that can hold other things', () => {
  it('is made open when asked for, so that something can be put in it', () => {
    const made: { items?: { container?: unknown }[] }[] = []
    introduceThing(storeOf(made), { phase: 'idle' } as never, owner, { name: 'Satchel', heldBy: 'tieshan', container: true })
    expect(made[0]!.items![0]!.container).toEqual({ state: 'open' })
    introduceThing(storeOf(made), { phase: 'idle' } as never, owner, { name: 'Stone', heldBy: 'tieshan' })
    expect(made[1]!.items![0]!.container).toBeUndefined()
  })
})

describe('an item change the world cannot take', () => {
  const store = { checkItemChanges: () => ({ ok: false, problems: ['tieshan: cannot put letter: say which container it goes into'] }) } as never
  const outcome = { character: 'tieshan', result: 'succeeded', summary: 'x', itemChanges: [{ kind: 'put', item: 'letter' }] } as never

  it('is refused with a way out: it may be left out, because not every change needs tracking', () => {
    const problems = itemProblems([outcome], store)
    expect(problems[0]).toContain('say which container')
    expect(problems.at(-1)).toMatch(/leave it out of item_changes and say it in the summary/)
  })
})

describe('a move the map has no way for', () => {
  const store = (open: boolean, knows = true) => ({
    checkMove: () => ({ ok: false, problems: ['there is no way from The Market to The Inn'] }),
    story: {
      characters: { getBySourceId: () => ({ id: 1 }) },
      placements: { get: () => ({ locationId: 10 }) },
      locations: { allExits: () => (open ? [{ fromId: 10, toId: 11, state: 'open' }, { fromId: 10, toId: 12, state: 'locked' }] : []), get: (id: number) => ({ name: id === 11 ? 'The Pier' : 'The Cellar' }) },
      // A route needs the place, not the individual exit: the engine works out the open ways.
      knowledge: { knows: (_character: number, kind: string) => knows && kind === 'location' },
    },
  }) as never
  const outcome = { character: 'mara', result: 'succeeded', summary: 'x', moveTo: { location: 'inn' } } as never

  it('names an open way to a place the character knows even when it has not seen the exit', () => {
    const [problem] = moveProblems(outcome, store(true))
    expect(problem).toContain('mara: cannot go to inn: there is no way from The Market to The Inn. From where it is it knows open ways to: The Pier.')
    expect(problem).toContain('ignore_exits true')
    expect(problem).not.toContain('The Cellar')
  })

  it('does not name a way to a place the character has never heard of', () => {
    const [problem] = moveProblems(outcome, store(true, false))
    expect(problem).toContain('It knows no open way from where it is')
    expect(problem).not.toContain('The Pier')
  })

  it('says so when no open way leaves the place', () => {
    expect(moveProblems(outcome, store(false))[0]).toContain('It knows no open way from where it is')
  })
})

describe('a move decreed by a legal out-of-character command', () => {
  const store = (problem: string) => ({ checkMove: (_character: string, request: { ignoreExits?: boolean }) => request.ignoreExits === true ? { ok: true } : { ok: false, problems: [problem] } }) as never
  const outcome = { character: 'ines', result: 'succeeded', summary: 'Ines walks into the inn bar', moveTo: { location: 'inn-bar' } } as never
  const state = (legal: boolean, question = false) => ({ ooc: { request: 'Ines walks into the inn bar.', question, ruling: { legal, note: 'x' } } }) as never

  it('is carried by the command when the character knows no way', () => {
    const [mended] = mendOocMoves([outcome], store('there is no way from The Pier to The Inn'), state(true))
    expect((mended as { moveTo?: { ignoreExits?: boolean } }).moveTo?.ignoreExits).toBe(true)
  })

  it('is left alone in an ordinary turn or when the command was refused', () => {
    expect(mendOocMoves([outcome], store('there is no way from The Pier to The Inn'), {})).toEqual([outcome])
    expect(mendOocMoves([outcome], store('there is no way from The Pier to The Inn'), state(false))).toEqual([outcome])
  })

  it('does not hide an unknown place, because ignoring exits cannot make the place known', () => {
    expect(mendOocMoves([outcome], store('the character has not heard of The Inn'), state(true))).toEqual([outcome])
  })
})
