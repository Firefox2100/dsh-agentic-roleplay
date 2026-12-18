import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { SerialQueue } from '../serial.ts'
import { noteOwnTools } from './external.ts'

/** Whether an agent may call a tool now. */
export type ToolCondition = (agent: Agent) => boolean | Promise<boolean>

/**
 * Tools that each agent is offered only while a condition on it holds. DSH fixes the tools of a model step before any hook of that step runs, so the offer is
 * kept per agent and renewed by `update` wherever what a condition reads may have changed; a step uses what was last set. Renewals of one agent run in
 * the order they were asked for, so a later answer is never replaced by an earlier one.
 */
export class AgentTools {
  private readonly registry = new AgentToolRegistry()
  private readonly entries: { name: string; when: ToolCondition }[] = []
  private readonly queue = new SerialQueue()
  /** How many renewals of each agent are still running or waiting; the agent is forgotten once the last one finishes. */
  private readonly waiting = new Map<Agent, number>()

  constructor(ctx: Context) {
    ctx.effect(() => ctx.tools.include(this.registry), 'roleplay: conditional tools')
  }

  /** Registers a tool that no agent has until its condition holds for that agent. */
  add(ctx: Context, tool: ToolDefinition, when: ToolCondition): void {
    noteOwnTools([tool])
    ctx.effect(() => this.registry.register(tool), `roleplay: tool ${tool.name}`)
    this.entries.push({ name: tool.name, when })
  }

  /** Asks every condition of the agent and sets what it is offered. A condition that answers at once is applied at once. */
  update(agent: Agent): void | Promise<void> {
    /** A condition that throws offers nothing, which is what an unavailable story setting means. */
    const ask = (entry: { when: ToolCondition }): boolean | Promise<boolean> => {
      try { return entry.when(agent) } catch { return false }
    }
    const answers = this.entries.map(ask)
    const waiting = this.waiting.get(agent) ?? 0
    if (waiting === 0 && answers.every((answer): answer is boolean => typeof answer === 'boolean')) {
      this.set(agent, answers)
      return
    }
    this.waiting.set(agent, waiting + 1)
    const job = this.queue.run(agent.id, async () => {
      const given = await Promise.all(answers.map(async answer => (typeof answer === 'boolean' ? answer : await answer.catch(() => false))))
      this.set(agent, given)
    })
    return job.finally(() => {
      const left = this.waiting.get(agent)! - 1
      if (left <= 0) this.waiting.delete(agent)
      else this.waiting.set(agent, left)
    })
  }

  private set(agent: Agent, given: readonly boolean[]): void {
    this.registry.set(agent, this.entries.filter((_entry, index) => given[index]).map(entry => entry.name))
  }
}
