import { describe, expect, it } from 'vitest'
import { characterRoom, concurrencyGateOf, concurrencyLimitOf, roomForBackground } from '../../../src/host/orchestration/concurrency.ts'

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
