import { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentTools } from '../../../src/host/tools/agent-tools.ts'
import { mountAgentServices } from '../../support/mount.ts'

const tool = (name: string) => defineTool({ name, description: name, parameters: {}, output: { schema: { type: 'json' }, render: () => [] }, execute: () => Promise.resolve({}) })
const agentOf = (id: string) => ({ id, session: { id } }) as never

describe('the switchable tools of an agent', () => {
  let ctx: Context
  beforeEach(async () => { ctx = new Context(); await mountAgentServices(ctx) })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('are offered to an agent only while their condition holds for it, and renewed when asked', async () => {
    const on = { preview: true, dice: false }
    const tools = new AgentTools(ctx)
    tools.add(ctx, tool('preview_scene'), () => on.preview)
    tools.add(ctx, tool('roll_dice'), () => on.dice)
    const agent = agentOf('a')
    const offered = () => ctx.tools.getAll(agent).map(entry => entry.name).sort()
    expect(offered()).toEqual([])
    tools.update(agent)
    expect(offered()).toEqual(['preview_scene'])
    on.preview = false
    on.dice = true
    expect(offered()).toEqual(['preview_scene'])
    tools.update(agent)
    expect(offered()).toEqual(['roll_dice'])
  })

  it('are offered to each agent by its own condition, and a condition that has to look something up is waited for', async () => {
    const tools = new AgentTools(ctx)
    tools.add(ctx, tool('import_status'), async agent => { await Promise.resolve(); return agent.id === 'a' })
    const [a, b] = [agentOf('a'), agentOf('b')]
    await tools.update(a)
    await tools.update(b)
    expect(ctx.tools.getAll(a).map(entry => entry.name)).toEqual(['import_status'])
    expect(ctx.tools.getAll(b)).toEqual([])
  })

  it('treats a failed condition as off and keeps later renewals in order', async () => {
    const tools = new AgentTools(ctx)
    let release!: () => void
    let first = true
    tools.add(ctx, tool('import_status'), () => {
      if (!first) return false
      first = false
      return new Promise<boolean>(resolve => { release = () => resolve(true) })
    })
    const agent = agentOf('a')
    const one = tools.update(agent)
    const two = tools.update(agent)
    expect(one).toBeInstanceOf(Promise)
    release()
    await Promise.all([one, two])
    expect(offeredOf(ctx, agent)).toEqual([])

    const failing = new AgentTools(ctx)
    failing.add(ctx, tool('broken'), () => Promise.reject(new Error('no setting')))
    const other = agentOf('b')
    await failing.update(other)
    expect(offeredOf(ctx, other)).toEqual([])
  })
})

const offeredOf = (ctx: Context, agent: unknown) => ctx.tools.getAll(agent as never).map(entry => entry.name).sort()
