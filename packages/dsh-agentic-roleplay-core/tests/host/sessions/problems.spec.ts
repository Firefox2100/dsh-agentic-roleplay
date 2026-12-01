import { describe, expect, it } from 'vitest'
import { MAX_PROBLEMS } from '../../../src/shared/problems.ts'
import { PROBLEMS_KEY, readProblems, recordProblem } from '../../../src/host/sessions/problems.ts'

const store = () => {
  const values = new Map<string, unknown>()
  return { metadata: { getValue: (key: string) => values.get(key), setValue: (key: string, value: unknown) => { values.set(key, value) } } }
}

describe('what a story could not do', () => {
  it('keeps failures oldest first, with the turn they happened in', () => {
    const s = store()
    recordProblem(s, 'the records were not written', 3)
    recordProblem(s, 'a trigger could not be looked at', 4)
    expect(readProblems(s).map(problem => problem.message)).toEqual(['the records were not written', 'a trigger could not be looked at'])
    expect(readProblems(s)[0]?.turn).toBe(3)
    expect(readProblems(s)[1]?.at).toBeGreaterThan(0)
  })

  it('keeps the same failure once when it repeats without anything else between', () => {
    const s = store()
    recordProblem(s, 'the settings could not be read')
    recordProblem(s, 'the settings could not be read')
    recordProblem(s, 'another failure')
    recordProblem(s, 'the settings could not be read')
    expect(readProblems(s).map(problem => problem.message)).toEqual(['the settings could not be read', 'another failure', 'the settings could not be read'])
  })

  it('keeps only the latest failures, so a long story cannot grow without bound', () => {
    const s = store()
    for (let index = 0; index < MAX_PROBLEMS + 5; index += 1) recordProblem(s, `failure ${index}`)
    const held = readProblems(s)
    expect(held).toHaveLength(MAX_PROBLEMS)
    expect(held[0]?.message).toBe('failure 5')
    expect(held[held.length - 1]?.message).toBe(`failure ${MAX_PROBLEMS + 4}`)
  })

  it('reads a value that is not a list of failures as none, and drops the broken entries it can name', () => {
    const s = store()
    s.metadata.setValue(PROBLEMS_KEY, { message: 'not a list' })
    expect(readProblems(s)).toEqual([])
    s.metadata.setValue(PROBLEMS_KEY, [{ at: 'now', message: 'bad' }, null, { at: 5, message: 'good', turn: 2 }, { at: 6, message: 'bad turn', turn: 1.5 }])
    expect(readProblems(s)).toEqual([{ at: 5, message: 'good', turn: 2 }])
  })
})
