import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { guardRepeatedCalls } from '../../../src/host/agents/repeat-guard.ts'

describe('the repeat guard', () => {
  it('steers a repeating agent before stopping it as a hook, not as the player', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ctx = { on: (name: string, handler: (...args: unknown[]) => unknown) => { handlers.set(name, handler) } } as unknown as Context
    guardRepeatedCalls(ctx, () => 'en', 4, () => 'guide')
    const pre = handlers.get('tools/pre-execute') as (exec: ToolExecution, next: () => Promise<unknown>) => Promise<unknown>
    const result = handlers.get('tools/result') as (exec: ToolExecution, outcome: { isError: boolean }) => void
    const steer = vi.fn()
    const cancel = vi.fn()
    const exec = {
      name: 'resolve_round',
      arguments: {},
      agent: { session: { id: 'chat', header: { origin: 'user' } }, steer, cancel },
    } as unknown as ToolExecution
    await pre(exec, async () => ({ kind: 'ok' }))
    for (let attempt = 0; attempt < 6; attempt++) result(exec, { isError: true })
    for (let refusal = 0; refusal < 5; refusal++) {
      await pre(exec, async () => ({ kind: 'ok' }))
    }
    expect(steer).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    await pre(exec, async () => ({ kind: 'ok' }))
    expect(steer).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
    await pre(exec, async () => ({ kind: 'ok' }))
    expect(steer).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledWith({ kind: 'hook', reason: 'repeat-guard' }, { keepInbox: true })
  })

  it('lets a refused tool be called again after another tool succeeds', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ctx = { on: (name: string, handler: (...args: unknown[]) => unknown) => { handlers.set(name, handler) } } as unknown as Context
    guardRepeatedCalls(ctx, () => 'en', 4)
    const pre = handlers.get('tools/pre-execute') as (exec: ToolExecution, next: () => Promise<unknown>) => Promise<unknown>
    const result = handlers.get('tools/result') as (exec: ToolExecution, outcome: { isError: boolean }) => void
    const session = { id: 'chat', header: { origin: 'user' } }
    const exec = { name: 'resolve_round', arguments: {}, agent: { session } } as unknown as ToolExecution
    const other = { name: 'get_location', arguments: { location: 'pier' }, agent: { session } } as unknown as ToolExecution
    await pre(exec, async () => ({ kind: 'ok' }))
    for (let attempt = 0; attempt < 6; attempt++) result(exec, { isError: true })
    expect(await pre(exec, async () => ({ kind: 'ok' }))).toEqual({ kind: 'deny', reason: expect.stringContaining('resolve_round') })
    result(other, { isError: false })
    const next = vi.fn(async () => ({ kind: 'ok' }))
    expect(await pre({ ...exec, arguments: { outcomes: [] } } as unknown as ToolExecution, next)).toEqual({ kind: 'ok' })
    expect(next).toHaveBeenCalledOnce()
  })
})
