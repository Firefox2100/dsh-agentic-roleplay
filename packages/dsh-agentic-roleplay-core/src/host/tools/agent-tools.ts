import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/** Whether an agent may call a tool now. */
export type ToolCondition = (agent: Agent) => boolean | Promise<boolean>

/**
 * Tools that each agent is offered only while a condition on it holds. DSH fixes the tools of a model step before any hook of that step runs, so the offer is
 * kept per agent and renewed by `update` wherever what a condition reads may have changed; a step uses what was last set.
 */
export class AgentTools {
  private readonly registry = new AgentToolRegistry()
  private readonly entries: { name: string; when: ToolCondition }[] = []

  constructor(ctx: Context) {
    ctx.effect(() => ctx.tools.include(this.registry), 'roleplay: conditional tools')
  }

  /** Registers a tool that no agent has until its condition holds for that agent. */
  add(ctx: Context, tool: ToolDefinition, when: ToolCondition): void {
    ctx.effect(() => this.registry.register(tool), `roleplay: tool ${tool.name}`)
    this.entries.push({ name: tool.name, when })
  }

  /** Asks every condition of the agent and sets what it is offered. A condition that answers at once is applied at once. */
  update(agent: Agent): void | Promise<void> {
    const answers = this.entries.map(entry => entry.when(agent))
    const set = (given: readonly boolean[]): void => { this.registry.set(agent, this.entries.filter((_entry, index) => given[index]).map(entry => entry.name)) }
    if (answers.every((answer): answer is boolean => typeof answer === 'boolean')) return set(answers)
    return Promise.all(answers).then(set)
  }
}
