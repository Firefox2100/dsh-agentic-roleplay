import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { join } from 'node:path'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { roleplaySessionOf } from '../../shared/chat.ts'
import { storyRoots } from './service.ts'

/** Per DSH session: the folders granted to it, each with the disposer that lifts the grant. */
const granted = new WeakMap<object, Map<string, () => void>>()

/** The roleplay chat an agent works for: its own chat for the game master, the chat of its parent for a helper. */
export function storyChatOf(agent: Agent): string | undefined {
  const header = agent.session.header
  const chat = header.origin === 'subagent' ? header.parentSession : agent.session.id
  return chat === undefined ? undefined : roleplaySessionOf(chat)
}

/**
 * Tells DSH's sandbox that the DSH session of this agent may write in the story's own writable folders. DSH confines a workspace-write file
 * tool to the session's working folder, which for a story is the roleplay root: the folders the person gave the story usually lie outside it,
 * and DSH's file tools refuse to write there even when this plugin's jail allows it. The jail decides what a story's tools may reach; this
 * makes DSH's own permission agree. A grant is runtime-only (DSH keeps none across resume or fork), so it is given again whenever an agent is
 * created; the folder list is re-read, and grants for folders no longer given withdrawn, when the person changes the story's folders.
 */
export async function grantStoryWritables(ctx: Context, agent: Agent): Promise<void> {
  const chat = storyChatOf(agent)
  const root = ctx.get('roleplayRoot')?.path
  const policy = ctx.get('sandboxPolicy')
  if (chat === undefined || root === undefined || policy === undefined) return
  const roots = await storyRoots(root, sessionFolder(join(root, 'sessions'), chat))
  const wanted = roots.filter(root => root.write).map(root => root.path)
  let mine = granted.get(agent.session)
  if (mine === undefined) { mine = new Map(); granted.set(agent.session, mine) }
  for (const held of [...mine.keys()]) {
    if (wanted.includes(held)) continue
    mine.get(held)?.()
    mine.delete(held)
  }
  for (const path of wanted) {
    if (mine.has(path)) continue
    try {
      mine.set(path, policy.registerWritableRoot(agent.session, path))
    } catch (error) {
      ctx.logger.warn(`roleplay: DSH's sandbox was not told that the story may write in ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
