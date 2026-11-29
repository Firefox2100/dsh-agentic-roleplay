import { describe, expect, it } from 'vitest'
import { arrange, firstFilter, inFilter, isDecisive } from '../../../src/client/world-editor/claims-arrange.ts'
import type { EditorClaim } from '../../../src/shared/claims.ts'

const claim = (id: number, over: Partial<EditorClaim>): EditorClaim => ({ id, text: `claim ${id}`, by: null, assertedIn: null, status: 'proposed', verdict: 'unresolved', parts: [], links: [], turn: 1, ...over })
const link = { event: 1, text: 'e', as: 'confirms', part: '' }

describe('arranging the claims of a story', () => {
  const claims = [
    claim(1, { verdict: 'unresolved' }),
    claim(2, { verdict: 'likely', links: [link] }),
    claim(3, { verdict: 'true', links: [link] }),
    claim(4, { verdict: 'false', links: [link] }),
    claim(5, { status: 'confirmed', verdict: 'true', links: [link] }),
    claim(6, { verdict: 'open', links: [link] }),
  ]

  it('puts what the evidence settles first, then what it leans on, and keeps the unsettled out of the first view', () => {
    expect(arrange(claims, 'review').map(entry => entry.id)).toEqual([4, 3, 2, 6])
    expect(arrange(claims, 'bare').map(entry => entry.id)).toEqual([1])
    expect(arrange(claims, 'settled').map(entry => entry.id)).toEqual([5])
    expect(arrange(claims, 'all').map(entry => entry.id)).toEqual([5, 4, 3, 2, 6, 1])
  })

  it('counts as decisive only a proposed claim with a link that events show true or false', () => {
    expect(claims.filter(isDecisive).map(entry => entry.id)).toEqual([3, 4])
    expect(isDecisive(claim(7, { verdict: 'true' }))).toBe(false)
  })

  it('opens on what needs a look, else the bare ones, else the settled, else everything', () => {
    expect(firstFilter(claims)).toBe('review')
    expect(firstFilter([claim(1, {})])).toBe('bare')
    expect(firstFilter([claim(1, { status: 'confirmed' })])).toBe('settled')
    expect(firstFilter([])).toBe('all')
    expect(inFilter(claim(1, {}), 'all')).toBe(true)
  })
})
