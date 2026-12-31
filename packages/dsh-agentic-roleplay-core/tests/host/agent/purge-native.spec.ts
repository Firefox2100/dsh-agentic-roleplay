import { describe, expect, it, vi } from 'vitest'
import { purgeOf } from '../../../src/host/agent/purge-services.ts'

const chat = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function context(options: { remove?: (id: string) => Promise<string[]>; canDelete?: boolean }) {
  const emitted: string[] = []
  const halted: string[] = []
  const services: Record<string, unknown> = {
    workspaceRegistry: options.remove === undefined ? { list: () => [] } : { deleteSession: options.remove, list: () => [] },
    sessionPersistence: { capabilities: () => ({ delete: options.canDelete ?? true }), list: () => Promise.resolve([]) },
    agents: undefined,
  }
  const ctx = {
    get: (name: string) => services[name],
    emit: (_name: string, id: string) => { emitted.push(id) },
    roleplayOrchestration: { halt: (id: string) => { halted.push(id); return Promise.resolve() } },
  }
  return { ctx: ctx as never, emitted, halted }
}

describe('purgeOf', () => {
  it('lets DSH delete the chat and everything it started, and tells the browser', async () => {
    const remove = vi.fn(() => Promise.resolve([chat, 'helper-1']))
    const { ctx, emitted, halted } = context({ remove })
    expect(await purgeOf(ctx, '/nowhere')(chat)).toEqual([chat, 'helper-1'])
    expect(halted).toEqual([chat])
    expect(emitted).toEqual([chat, 'helper-1'])
    expect(remove).toHaveBeenCalledWith(chat)
  })

  it('reports a failure of DSH\'s deletion instead of deleting folders by hand', async () => {
    const { ctx } = context({ remove: () => Promise.reject(new Error('locked')) })
    await expect(purgeOf(ctx, '/nowhere')(chat)).rejects.toThrow('locked')
  })

  it('falls back to the folder purge for a store that cannot delete', async () => {
    const { ctx } = context({ remove: () => Promise.resolve([]), canDelete: false })
    await expect(purgeOf(ctx, '/nowhere')(chat)).resolves.toEqual([])
  })

  it('falls back to the folder purge for a chat DSH does not know', async () => {
    const unknown = Object.assign(new Error('unknown'), { name: 'WorkspaceUnknownSessionError' })
    const { ctx } = context({ remove: () => Promise.reject(unknown) })
    await expect(purgeOf(ctx, '/nowhere')(chat)).resolves.toEqual([])
  })
})
