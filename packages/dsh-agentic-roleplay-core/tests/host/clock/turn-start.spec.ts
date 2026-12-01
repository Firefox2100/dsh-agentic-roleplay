import { HOUR, MINUTE, createSessionStore, type SessionStore } from '@dsh-agentic-roleplay/state'
import { afterEach, describe, expect, it } from 'vitest'
import { readTurnStart, startTurnOnce } from '../../../src/host/clock/turn-start.ts'
import type { ClockSettings } from '../../../src/host/clock/story-clock.ts'

const config: ClockSettings = { mode: 'real', timeZone: 'UTC', roundSeconds: 30, maxSkipDays: 30 }
const wall = Date.UTC(2026, 0, 1, 12)

let session: SessionStore

afterEach(() => { session?.close() })

const open = (): SessionStore => {
  session = createSessionStore(':memory:', { id: 's', name: 'S', world: { id: 'w', name: 'W' } })
  session.clock.start('real', wall - HOUR)
  return session
}

describe('starting a turn', () => {
  it('is the same start when the first step runs again, and moves the clock once', () => {
    const store = open()
    let observed = 0
    const first = startTurnOnce(store, config, 1, wall, false, () => { observed += 1 })
    const again = startTurnOnce(store, config, 1, wall, false, () => { observed += 1 })
    expect(observed).toBe(1)
    expect(again).toEqual(first)
    expect(first.away).toBe(HOUR)
    expect(store.clock.get()?.now).toBe(wall)
    expect(readTurnStart(store)).toEqual({ turn: 1, started: first })
  })

  it('starts a later turn afresh from the clock as it stands', () => {
    const store = open()
    let observed = 0
    startTurnOnce(store, config, 1, wall, false, () => { observed += 1 })
    const later = startTurnOnce(store, config, 2, wall + MINUTE, false, () => { observed += 1 })
    expect(observed).toBe(2)
    expect(later.away).toBe(MINUTE)
    expect(store.clock.get()?.now).toBe(wall + MINUTE)
    expect(readTurnStart(store)?.turn).toBe(2)
  })
})
