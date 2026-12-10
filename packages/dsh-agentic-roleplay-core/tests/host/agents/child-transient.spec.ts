import { afterEach, describe, expect, it } from 'vitest'
import { runChild, setChildDiscard } from '../../../src/host/agents/child.ts'

/** A parent whose sub-agent ends at once without a result: enough to reach the end of a run, however it ends. */
function ending() {
  const parent = {
    session: { snapshotEvents: () => [] },
    ctx: { get: () => ({ startActivation: () => Promise.resolve({ result: Promise.resolve(undefined), dispose: () => Promise.resolve() }) }) },
  }
  return parent as never
}

const task = (parent: never, extra: object = {}) => ({ parent, signal: new AbortController().signal, persona: 'p', prompt: 'q', result: { type: 'object', properties: {} } as never, ...extra })
let undo: (() => void) | undefined
afterEach(() => { undo?.(); undo = undefined })

describe('a transient helper', () => {
  it('has its stored session removed when the run ends, even without a result', async () => {
    const removed: string[] = []
    undo = setChildDiscard((child) => { removed.push(child); return Promise.resolve() }, () => undefined)
    await expect(runChild(task(ending(), { transient: true }))).rejects.toThrow()
    expect(removed).toHaveLength(1)
  })

  it('is left alone when the run is not transient', async () => {
    const removed: string[] = []
    undo = setChildDiscard((child) => { removed.push(child); return Promise.resolve() }, () => undefined)
    await expect(runChild(task(ending()))).rejects.toThrow()
    expect(removed).toEqual([])
  })

  it('does not fail the run when the removal fails, and says so', async () => {
    const reported: string[] = []
    undo = setChildDiscard(() => Promise.reject(new Error('locked')), (_child, error) => { reported.push((error as Error).message) })
    await expect(runChild(task(ending(), { transient: true }))).rejects.toThrow(/stopped without submitting/)
    expect(reported).toEqual(['locked'])
  })
})
