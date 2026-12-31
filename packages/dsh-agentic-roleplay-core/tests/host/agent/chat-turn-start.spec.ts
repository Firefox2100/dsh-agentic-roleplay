import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detachedSession } from '../../../src/host/agent/detached.ts'
import { appendEmptyTurn, appendNarratedTurn } from '../../../src/host/agent/opening.ts'
import { mountAgentServices } from '../../support/mount.ts'
import { ScriptedAdapter } from '../../support/scripted-adapter.ts'

const reply = [
  { type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: 'ok' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }, { type: 'finish', reason: { kind: 'stop' } },
] as const
const out = { segments: [{ type: 'narration' as const, text: 'Before.' }], repaired: false }

/**
 * These start a live agent from a seed, which accepts any first turn. A chat that is stored and resumed later is stricter: DSH refuses it unless its turns
 * run from 1 without a gap (found live: "turn/start does not open the expected turn"), which is why a chapter's opening is preceded by empty turns.
 */
describe('the turn a chat starts at', () => {
  let ctx: Context
  beforeEach(async () => { ctx = new Context(); await mountAgentServices(ctx); await ctx.plugin(AgentLoop) })
  afterEach(async () => { await ctx.fiber.dispose() })

  const play = async (id: string, build: (session: Session) => void) => {
    const session = detachedSession('seed'); build(session)
    const adapter = new ScriptedAdapter(() => [...reply]); ctx.llm.registerAdapter(['mock'], adapter)
    const data = await ctx.sessionData.create(SessionId(id), {}, { seed: session.snapshotEvents() })
    const { agent } = await ctx.agents.createFromData(data, { agentOptions: { provider: 'mock', model: 'mock' } })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    return agent.session.snapshotEvents().filter(e => e.type === 'turn/start').map(e => (e.data as { turn: number }).turn)
  }

  it('opens at any turn number, nothing before it, and the next turn follows: a chat that continues a story begins after the last turn it used', async () => {
    expect(await play('c-from-five', session => appendNarratedTurn(session, 5, out))).toEqual([5, 6])
  })

  it('may open at zero', async () => {
    expect(await play('c-from-zero', session => appendNarratedTurn(session, 0, out))).toEqual([0, 1])
  })

  it('does not need the earlier turns filled in', async () => {
    expect(await play('c-filled', session => { for (let turn = 1; turn <= 4; turn += 1) appendEmptyTurn(session, turn); appendNarratedTurn(session, 5, out) })).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('refuses a negative turn, so a history cannot be moved below zero to make room', async () => {
    await expect(play('c-negative', session => appendNarratedTurn(session, -3, out))).rejects.toThrow(/invalid settlement/)
  })
})
