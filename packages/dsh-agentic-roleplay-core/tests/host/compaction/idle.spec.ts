import { describe, expect, it, vi } from 'vitest'
import { RoleplayCompaction } from '../../../src/host/compaction/engine.ts'

const id = '12345678-1234-4123-8123-123456789abc'

function setup(tokens: number) {
  const warn = vi.fn()
  const compact = vi.fn(async () => null)
  const engine = Object.create(RoleplayCompaction.prototype) as {
    idleFolds: Set<string>
    precomputeIdle(agent: unknown): void
    limitOf: () => Promise<number>
    compactIfNeeded: typeof compact
  }
  Object.defineProperty(engine, 'ctx', { value: {
    roleplayRoot: { path: 'unused' },
    tokenMeter: { measure: () => ({ totalTokens: tokens }) },
    logger: { warn },
  } })
  engine.idleFolds = new Set()
  engine.limitOf = async () => 5000
  engine.compactIfNeeded = compact
  const agent = {
    session: { id: `session-${id}`, header: { origin: 'user' }, requestHeader: () => ({}) },
    runMaintenance: vi.fn(async (work: (signal: AbortSignal) => Promise<void>) => await work(new AbortController().signal)),
  }
  return { engine, agent, compact, warn }
}

describe('idle compaction', () => {
  it('folds once at pressure and releases the idle marker', async () => {
    const { engine, agent, compact } = setup(6000)
    engine.precomputeIdle(agent)
    engine.precomputeIdle(agent)
    await vi.waitFor(() => expect(engine.idleFolds.size).toBe(0))
    expect(agent.runMaintenance).toHaveBeenCalledOnce()
    expect(compact).toHaveBeenCalledWith(agent, 'pressure', expect.any(AbortSignal))
  })

  it('skips conversations below the limit and releases the marker', async () => {
    const { engine, agent, compact } = setup(4500)
    engine.precomputeIdle(agent)
    await vi.waitFor(() => expect(engine.idleFolds.size).toBe(0))
    expect(compact).not.toHaveBeenCalled()
    const small = setup(100)
    small.engine.precomputeIdle(small.agent)
    expect(small.agent.runMaintenance).not.toHaveBeenCalled()
  })

  it('logs a rejected or synchronously thrown maintenance task and allows retry', async () => {
    const { engine, agent, warn } = setup(6000)
    agent.runMaintenance.mockImplementationOnce(() => { throw new Error('unavailable') })
    engine.precomputeIdle(agent)
    await vi.waitFor(() => expect(engine.idleFolds.size).toBe(0))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unavailable'))
    agent.runMaintenance.mockRejectedValueOnce(new Error('cancelled'))
    engine.precomputeIdle(agent)
    await vi.waitFor(() => expect(engine.idleFolds.size).toBe(0))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cancelled'))
  })
})
