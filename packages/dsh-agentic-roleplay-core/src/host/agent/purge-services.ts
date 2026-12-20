import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { resolveRootPath } from '../storage/root-path.ts'
import { purgeChat, purgeKnownSession, type PurgeDeps, type StoredSessions } from './purge.ts'
import { unloader } from './agent-sessions.ts'

interface LiveAgent {
  status: string
  session: unknown
  cancel(reason: { kind: 'user' }, options: { keepInbox: boolean }): void
  whenIdle(): Promise<void>
}

/** What DSH's services give and the purge needs, looked up when used: a profile without them cannot delete a chat. */
export function purgeDepsOf(ctx: Context, storePath: string): PurgeDeps {
  const service = <T>(name: string): T | undefined => ctx.get(name)
  return {
    storeRoot: () => resolveRootPath(storePath),
    stored: (): StoredSessions | undefined => {
      const persistence = ctx.get('sessionPersistence')
      return persistence === undefined ? undefined : { list: () => persistence.list(), stat: id => persistence.stat(SessionId(id)) }
    },
    quiet: async (chat) => {
      await ctx.roleplayOrchestration.halt(chat)
      const agents = ctx.get('agents')
      const live: LiveAgent | undefined = agents?.get(SessionId(chat))
      if (live === undefined) return
      if (live.status !== 'idle') { live.cancel({ kind: 'user' }, { keepInbox: true }); await live.whenIdle() }
      await service<{ flush(session: unknown): Promise<unknown> }>('sessions')?.flush(live.session)
      if (agents !== undefined) await unloader(ctx, agents)(chat)
    },
    removed: (id) => { (ctx as unknown as { emit(name: string, id: string): void }).emit('api-session/removed', id) },
    projection: () => service('sessionProjectionCache'),
  }
}

export function purgeOf(ctx: Context, storePath: string, options?: { detach: boolean }): (chat: string) => Promise<unknown> {
  return chat => purgeChat({
    ...purgeDepsOf(ctx, storePath),
    ...(options?.detach === true ? {
      detach: async (id: string) => {
        const session = SessionId(id)
        for (const workspace of ctx.get('workspaceRegistry')?.list() ?? []) {
          if (workspace.sessionIds.includes(session)) await workspace.detachSession(session)
        }
      },
    } : {}),
  }, chat)
}

/** Removes a finished helper's stored session, given the folder (cwd) its parent works in. */
export const discardOf = (ctx: Context, storePath: string): ((child: string, cwd: string | undefined, session: unknown) => Promise<unknown>) => async (child, cwd) => {
  return await purgeKnownSession(purgeDepsOf(ctx, storePath), { id: child, ...(cwd === undefined ? {} : { cwd }) })
}
