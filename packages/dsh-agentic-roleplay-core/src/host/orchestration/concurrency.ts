/**
 * What DSH's AI providers say about the concurrency groups (`limits`) a call has to fit in: a local model serves
 * one call at a time, a cloud account a few. The plugin never changes those limits. It only reads them to know
 * whether the next turn's request can start right away while the after-turn work is still running, or whether
 * that work holds every place the request needs.
 */
export interface ConcurrencyGroup {
  id: string
  max: number
  active: number
  queued: { foreground: number; background: number }
}

export interface ConcurrencyRule {
  id: string
  routes?: readonly string[]
}

/** The part of the runtime gate this plugin reads. `@dsh-ai-providers/core` does not declare it on its public service type. */
export interface ConcurrencyGate {
  status?: () => readonly ConcurrencyGroup[]
  options?: { rules?: () => readonly ConcurrencyRule[] }
}

/** The gate of the running AI providers, when their runtime object has one. */
export function concurrencyGateOf(provider: unknown): ConcurrencyGate | undefined {
  if (provider === null || typeof provider !== 'object') return undefined
  const gate = (provider as { gate?: unknown }).gate
  if (gate === null || typeof gate !== 'object') return undefined
  const candidate = gate as ConcurrencyGate
  return typeof candidate.status === 'function' ? candidate : undefined
}

/**
 * How many calls the concurrency groups that name `route` let run at once: the smallest `max` among them.
 * Undefined when the gate is not readable or says nothing about the route, in which case the setting alone decides.
 */
export function concurrencyLimitOf(provider: unknown, route: string | undefined): number | undefined {
  if (route === undefined || route === '') return undefined
  const gate = concurrencyGateOf(provider)
  if (gate === undefined) return undefined
  let rules: readonly ConcurrencyRule[]
  let status: readonly ConcurrencyGroup[]
  try {
    rules = gate.options?.rules?.() ?? []
    status = gate.status?.() ?? []
  } catch {
    return undefined
  }
  const names = rules.filter(rule => rule.routes?.includes(route) === true).map(rule => rule.id)
  let limit: number | undefined
  for (const id of names) {
    const entry = status.find(candidate => candidate.id === id)
    if (entry === undefined || !(entry.max > 0)) continue
    limit = limit === undefined ? entry.max : Math.min(limit, entry.max)
  }
  return limit
}

/** How many characters to ask at once: the chat's setting, never more than the provider's concurrency groups allow. */
export function characterRoom(wanted: number, room: number | undefined): number {
  const setting = Math.max(1, Math.floor(wanted))
  return room === undefined ? setting : Math.min(setting, Math.max(1, Math.floor(room)))
}

export interface CharacterConcurrencyOptions {
  /** Consecutive waves that did not look queued before one place is given back. */
  recoverAfter?: number
  /** How much longer than the quickest answer of a wave the middle one has to take for the wave to look queued. */
  spreadFactor?: number
}

interface RouteWaves {
  ceiling: number
  limit: number
  calm: number
}

/**
 * Keeps the number of characters a route is asked for in line with how that route has just behaved.
 *
 * When a deployment serves the wave side by side, the answers take about as long as each other. When it
 * puts them in a queue, the ones asked later finish clearly later: the middle answer takes much longer
 * than the quickest one. A wave like that halves the number asked at once (never below one). After a few
 * waves that do not look queued, one place is given back, up to the ceiling. The ceiling is the chat's
 * setting capped by the provider's concurrency groups; what this learns only lowers it between waves.
 * The wall time is the whole character run, so treat this as a hint, not a measurement.
 */
export class CharacterConcurrencyGovernor {
  private readonly routes = new Map<string, RouteWaves>()
  private readonly recoverAfter: number
  private readonly spreadFactor: number

  constructor(options: CharacterConcurrencyOptions = {}) {
    this.recoverAfter = Math.max(1, Math.floor(options.recoverAfter ?? 3))
    this.spreadFactor = options.spreadFactor !== undefined && options.spreadFactor > 1 ? options.spreadFactor : 1.5
  }

  /** How many characters of this route to ask at once, never above the ceiling the caller worked out. */
  limit(route: string | undefined, ceiling: number): number {
    const top = Math.max(1, Math.floor(ceiling))
    if (route === undefined || route === '') return top
    const state = this.routes.get(route)
    if (state === undefined) return top
    state.ceiling = top
    return Math.min(state.limit, top)
  }

  /** A finished wave of character runs on `route`: how long each that answered took, in milliseconds. */
  observe(route: string | undefined, ceiling: number, durations: readonly number[]): void {
    if (route === undefined || route === '') return
    const times = durations.filter(ms => Number.isFinite(ms) && ms > 0).sort((a, b) => a - b)
    if (times.length === 0) return
    const middle = Math.floor(times.length / 2)
    const median = times.length % 2 === 0 ? (times[middle - 1]! + times[middle]!) / 2 : times[middle]!
    const top = Math.max(1, Math.floor(ceiling))
    let state = this.routes.get(route)
    if (state === undefined) {
      state = { ceiling: top, limit: top, calm: 0 }
      this.routes.set(route, state)
    }
    state.ceiling = top
    const queued = times.length >= 2 && median > times[0]! * this.spreadFactor
    if (queued) {
      state.limit = Math.max(1, Math.floor(state.limit / 2))
      state.calm = 0
    } else if (state.limit < state.ceiling) {
      state.calm += 1
      if (state.calm >= this.recoverAfter) {
        state.calm = 0
        state.limit = Math.min(state.ceiling, state.limit + 1)
      }
    } else {
      state.calm = 0
    }
    state.limit = Math.min(state.limit, state.ceiling)
  }

  /** Forget what was learnt on one route, or on all of them. */
  reset(route?: string): void {
    if (route === undefined) this.routes.clear()
    else this.routes.delete(route)
  }
}

/**
 * Whether a turn on `route` can send its next request now, while after-turn work may still be running: every
 * concurrency group that names the route has a free place, serves more than one call at once, and has no request
 * a person is waiting for ahead in its queue.
 *
 * When the provider is not behind a gate, or the gate cannot be read, this says no: without that knowledge the
 * setting (`background.concurrent`) decides, which serializes by default.
 */
export function roomForBackground(provider: unknown, route: string | undefined): boolean {
  if (route === undefined || route === '') return false
  const gate = concurrencyGateOf(provider)
  if (gate === undefined) return false
  let status: readonly ConcurrencyGroup[]
  let rules: readonly ConcurrencyRule[]
  try {
    status = gate.status?.() ?? []
    rules = gate.options?.rules?.() ?? []
  } catch {
    return false
  }
  const names = rules.filter(rule => rule.routes?.includes(route) === true).map(rule => rule.id)
  if (names.length === 0) return false
  return names.every(id => {
    const entry = status.find(candidate => candidate.id === id)
    return entry !== undefined && entry.max > 1 && entry.active < entry.max && entry.queued.foreground === 0
  })
}
