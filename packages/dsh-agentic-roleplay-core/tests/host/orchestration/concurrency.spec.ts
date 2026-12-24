import { describe, expect, it } from 'vitest'
import { characterRoom, CharacterConcurrencyGovernor, concurrencyGateOf, concurrencyLimitOf, roomForBackground } from '../../../src/host/orchestration/concurrency.ts'

function provider(rules: readonly { id: string; max: number; routes?: readonly string[] }[], status: readonly unknown[]) {
  return { gate: { status: () => status, options: { rules: () => rules } } }
}

const rule = { id: 'local', max: 1, routes: ['localai'] }
const room = { id: 'local', max: 2, active: 0, queued: { foreground: 0, background: 0 } }

describe('whether a turn may start while after-turn work runs', () => {
  it('says no without a readable gate (the setting then decides)', () => {
    expect(roomForBackground(undefined, 'cloud')).toBe(false)
    expect(roomForBackground({}, 'cloud')).toBe(false)
    expect(roomForBackground(provider([rule], []), 'cloud')).toBe(false)
    expect(concurrencyGateOf({ gate: { options: {} } })).toBeUndefined()
  })

  it('says yes for a cloud-like group with a free place and nobody waiting', () => {
    expect(roomForBackground(provider([rule], [room]), 'localai')).toBe(true)
  })

  it('says no for a local model that serves one call at a time', () => {
    expect(roomForBackground(provider([rule], [{ ...room, id: 'local', max: 1 }]), 'localai')).toBe(false)
  })

  it('says no when the group is full or a person is waiting in front', () => {
    expect(roomForBackground(provider([rule], [{ ...room, active: 2 }]), 'localai')).toBe(false)
    expect(roomForBackground(provider([rule], [{ ...room, queued: { foreground: 1, background: 0 } }]), 'localai')).toBe(false)
    // A background waiter is our own work; it does not take the place this turn would see.
    expect(roomForBackground(provider([rule], [{ ...room, queued: { foreground: 0, background: 3 } }]), 'localai')).toBe(true)
  })

  it('needs every group that names the route to have room', () => {
    const both = [rule, { id: 'shared', max: 3, routes: ['localai'] }]
    const status = [{ ...room, id: 'local' }, { ...room, id: 'shared', max: 3, active: 3 }]
    expect(roomForBackground(provider(both, status), 'localai')).toBe(false)
    const free = [{ ...room, id: 'local' }, { ...room, id: 'shared', max: 3 }]
    expect(roomForBackground(provider(both, free), 'localai')).toBe(true)
  })

  it('says no for a route no group names, and when the gate throws', () => {
    expect(roomForBackground(provider([rule], [room]), 'other')).toBe(false)
    expect(roomForBackground({ gate: { status: () => { throw new Error('broken') }, options: { rules: () => [rule] } } }, 'localai')).toBe(false)
  })
})

describe('how many calls a route may run at once', () => {
  it('is the smallest max among the groups that name the route', () => {
    expect(concurrencyLimitOf(provider([rule], [room]), 'localai')).toBe(2)
    const both = [rule, { id: 'shared', max: 3, routes: ['localai'] }]
    expect(concurrencyLimitOf(provider(both, [{ ...room }, { ...room, id: 'shared', max: 3 }]), 'localai')).toBe(2)
    expect(concurrencyLimitOf(provider([{ ...rule, max: 6 }], [{ ...room, id: 'local', max: 6 }]), 'localai')).toBe(6)
  })

  it('is undefined without a readable gate, a named group, or a usable max', () => {
    expect(concurrencyLimitOf(undefined, 'localai')).toBeUndefined()
    expect(concurrencyLimitOf(provider([rule], [room]), undefined)).toBeUndefined()
    expect(concurrencyLimitOf(provider([rule], [room]), 'other')).toBeUndefined()
    expect(concurrencyLimitOf(provider([rule], [{ ...room, max: 0 }]), 'localai')).toBeUndefined()
    expect(concurrencyLimitOf({ gate: { status: () => { throw new Error('broken') }, options: { rules: () => [rule] } } }, 'localai')).toBeUndefined()
  })

  it('caps the chat setting at the provider limit and never drops below one', () => {
    expect(characterRoom(4, undefined)).toBe(4)
    expect(characterRoom(4, 2)).toBe(2)
    expect(characterRoom(4, 8)).toBe(4)
    expect(characterRoom(4, 0)).toBe(1)
    expect(characterRoom(0, undefined)).toBe(1)
  })
})

describe('learning how many characters a route can be asked for at once', () => {
  const wave = (ms: number, count = 4) => Array.from({ length: count }, () => ms)

  it('starts at the ceiling and has nothing to learn without a route or a timing', () => {
    const governor = new CharacterConcurrencyGovernor()
    expect(governor.limit('localai', 4)).toBe(4)
    expect(governor.limit(undefined, 4)).toBe(4)
    expect(governor.limit('', 4)).toBe(4)
    governor.observe(undefined, 4, [100, 900])
    governor.observe('localai', 4, [])
    governor.observe('localai', 4, [0, Number.NaN, -5])
    expect(governor.limit('localai', 4)).toBe(4)
  })

  it('leaves the ceiling alone while the answers of a wave take about as long as each other', () => {
    const governor = new CharacterConcurrencyGovernor()
    governor.observe('localai', 4, wave(100))
    governor.observe('localai', 4, [100, 110, 120, 130])
    expect(governor.limit('localai', 4)).toBe(4)
  })

  it('halves the next wave when this one looks queued, never below one', () => {
    const governor = new CharacterConcurrencyGovernor()
    governor.observe('localai', 4, [100, 200, 300, 400])
    expect(governor.limit('localai', 4)).toBe(2)
    governor.observe('localai', 4, [100, 300])
    expect(governor.limit('localai', 4)).toBe(1)
    governor.observe('localai', 4, wave(1_000))
    expect(governor.limit('localai', 4)).toBe(1)
  })

  it('gives one place back after a few calm waves, but never above the ceiling', () => {
    const governor = new CharacterConcurrencyGovernor({ recoverAfter: 2 })
    governor.observe('localai', 4, [100, 200, 300, 400])
    expect(governor.limit('localai', 4)).toBe(2)
    governor.observe('localai', 4, wave(100, 2))
    expect(governor.limit('localai', 4)).toBe(2)
    governor.observe('localai', 4, wave(100, 2))
    expect(governor.limit('localai', 4)).toBe(3)
    for (let i = 0; i < 6; i += 1) governor.observe('localai', 4, wave(100, 2))
    expect(governor.limit('localai', 4)).toBe(4)
    // A lower ceiling from the provider or the setting caps what was learnt.
    expect(governor.limit('localai', 2)).toBe(2)
    governor.observe('localai', 2, wave(100))
    expect(governor.limit('localai', 2)).toBe(2)
  })

  it('keeps one route apart from another, and can forget one', () => {
    const governor = new CharacterConcurrencyGovernor()
    governor.observe('localai', 4, [100, 200, 300, 400])
    expect(governor.limit('localai', 4)).toBe(2)
    expect(governor.limit('cloud', 4)).toBe(4)
    governor.reset('localai')
    expect(governor.limit('localai', 4)).toBe(4)
  })

  it('uses the median of the wave, so one slow character does not make a wave look queued', () => {
    const governor = new CharacterConcurrencyGovernor()
    governor.observe('localai', 4, [100, 100, 110, 9_000])
    expect(governor.limit('localai', 4)).toBe(4)
  })
})
