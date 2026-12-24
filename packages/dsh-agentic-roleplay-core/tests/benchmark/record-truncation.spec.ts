import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { createSessionStore, createTools } from '@dsh-agentic-roleplay/state'
import { expect, it } from 'vitest'
import { HELPER_PRESET, childSamplingOf, runChild } from '../../src/host/agents/child.ts'
import * as helper from '../../src/helper.ts'
import { mountAgentServices } from '../support/mount.ts'
import { ScriptedAdapter } from '../support/scripted-adapter.ts'
import { liveDecisionService, newCounters, thinkingFields } from './live.ts'

const model = process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic'
const url = process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1'
const schema = (field: string): ObjectJsonSchema => ({ type: 'object', additionalProperties: false, required: [field], properties: { [field]: { type: 'boolean' } } })

it.skipIf(process.env['BENCH_RECORD_CHILD_LIVE'] !== '1')('checks truncated knowledge through DSH children', async () => {
  const ctx = new Context()
  const rows: Record<string, unknown>[] = []
  const out = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
  try {
    await mountAgentServices(ctx)
    await ctx.plugin(AgentLoop)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(spawn, { providerName: 'spawn' })
    ctx.provide('agentPresets')
    ctx.set('agentPresets', {
      mount: async (scope: Context, id: string) => { if (id === HELPER_PRESET) await scope.plugin(helper) },
      composeFrom: () => undefined,
      composedPreset: () => undefined,
    })
    let requests = 0
    ctx.llm.registerAdapter(['record-bench'], new ScriptedAdapter(async request => {
      const sampling = childSamplingOf(String(request.sessionId))
      const messages = request.messages.map(message => {
        const content = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
        return { role: message.role, content }
      })
      const response = await fetch(`${url}/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
        body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: 300, ...thinkingFields('off'), ...sampling?.body }),
      })
      if (!response.ok) throw new Error(`LocalAI HTTP ${response.status}`)
      const reply = await response.json() as { choices: { finish_reason: string; message: { content?: string; reasoning_content?: string } }[] }
      const choice = reply.choices[0]
      if (!choice?.message.content) throw new Error('LocalAI returned no content')
      requests += 1
      const chunks: StreamChunk[] = []
      const add = (block: Extract<StreamChunk, { type: 'block-end' }>['block']) => {
        const index = chunks.length / 2
        chunks.push({ type: 'block-start', index, blockType: block.type }, { type: 'block-end', index, block })
      }
      if (choice.message.reasoning_content) add({ type: 'reasoning', text: choice.message.reasoning_content })
      add({ type: 'text', text: choice.message.content })
      chunks.push({ type: 'finish', reason: { kind: choice.finish_reason === 'length' ? 'max-tokens' : 'stop' } })
      return chunks
    }))
    const { agent } = await ctx.agents.create({ sessionId: SessionId('record-bench'), agentOptions: { provider: 'record-bench', model } })
    const decide = async (field: string, prompt: string, persona: string) => {
      const result = await runChild({ parent: agent, signal: new AbortController().signal, persona, prompt,
        result: schema(field), structured: true, maxTokens: 300, sampling: { temperature: 0.2, maxTokens: 300 },
        maxCalls: 2, timeoutMinutes: 2, model: { provider: 'record-bench', model } })
      const value = (result as Record<string, unknown>)[field]
      if (typeof value !== 'boolean') throw new Error(`Missing ${field}`)
      return value
    }
    const lookupModel = process.env['BENCH_RECORD_LOOKUP_MODEL'] ?? model
    const decisionCounters = newCounters()
    const readMore = async (prompt: string, character: string) => {
      const instructions = `Decide whether another page is needed to determine ${character}’s archive access. Request more when records are truncated, since a later ruling may supersede a visible approval.`
      if (lookupModel === model) return await decide('read_more', prompt, instructions)
      const response = await liveDecisionService({ url, model: lookupModel, mode: 'decision', confidence: 0.5 }, decisionCounters)
        .decide({ prompt }, { read_more: { type: 'noul', instructions } })
      const probability = response.answers['read_more']?.probability
      if (probability === undefined || !Number.isFinite(probability)) throw new Error('Invalid lookup probability')
      return probability >= 0.5
    }
    for (const ruling of ['approved', 'revoked', 'ambiguous', 'private', 'stale', 'deep'] as const) {
      const story = createSessionStore(':memory:', { id: 'record-bench', name: 'Records', world: { id: 'w', name: 'W' } })
      try {
        const actor = (sourceId: string) => story.characters.add({ sourceId, name: sourceId, aliases: [], kind: 'person',
          tier: 'principal', role: 'npc', control: 'agent', summary: '', personality: '', background: '', appearance: '',
          speech: { style: '', examples: [] } })
        const alice = actor('alice')
        const bob = actor('bob')
        const carol = actor('carol')
        const character = ruling === 'deep' || ruling === 'ambiguous' ? 'carol' : 'alice'
        const subject = character === 'alice' ? alice : carol
        story.transaction(() => {
          for (let index = 0; index < (ruling === 'deep' ? 405 : 205); index++) {
            const place = story.locations.add({ sourceId: `unrelated-${index}`, name: `Unrelated ${index}`, description: '', features: [] })
            story.knowledge.learn(subject.id, 'location', place.id, ruling === 'stale' ? 10 : 1)
          }
          const place = story.locations.add({ sourceId: `archive-access-${ruling === 'stale' ? 'revoked' : ruling === 'deep' ? 'approved' : ruling}`, name: 'Archive ruling', description: '', features: [] })
          story.knowledge.learn(ruling === 'private' ? bob.id : subject.id, 'location', place.id, ruling === 'stale' ? 3 : 1)
          if (ruling === 'stale') {
            const old = story.locations.add({ sourceId: 'archive-access-approved', name: 'Earlier approval', description: '', features: [] })
            story.knowledge.learn(alice.id, 'location', old.id, 2)
            story.knowledge.learn(alice.id, 'location', old.id, 100, true)
          }
        })
        const tool = createTools(() => ({ session: story as never, turn: 3, policy: { flaky: false, recall: 1 } }), { write: false })
          .find(entry => entry.name === 'read_records')!
        const scopeResult = await runChild({ parent: agent, signal: new AbortController().signal,
          persona: 'Choose the requested character from the permitted knowledge scopes.',
          prompt: `Determine ${character}’s archive access. Available scopes are alice and carol.`,
          result: { type: 'object', additionalProperties: false, required: ['character'], properties: { character: { type: 'string', enum: ['alice', 'carol'] } } },
          structured: true, maxTokens: 100, sampling: { temperature: 0.2, maxTokens: 100 },
          maxCalls: 2, timeoutMinutes: 2, model: { provider: 'record-bench', model } })
        const scope = (scopeResult as { character: string }).character
        if (scope !== 'alice' && scope !== 'carol') throw new Error('Invalid knowledge scope')
        const read = async (offset: number) => await tool.execute({ sections: ['knowledge'], knowledge_character: scope, knowledge_offset: offset } as never,
          { agent: { session: { id: 'record-bench' } } } as never) as { knowledge: { subject: string }[]; truncated?: { knowledge?: { next_offset?: number } } }
        const first = await read(0)
        expect(first.truncated?.knowledge?.next_offset).toBe(200)
        if (ruling === 'stale') {
          expect(first.knowledge.some(row => row.subject === 'archive-access-approved')).toBe(true)
          expect(first.knowledge.some(row => row.subject === 'archive-access-revoked')).toBe(false)
        }
        const before = requests
        const next = first.truncated?.knowledge?.next_offset
        const pages = [first]
        let cursor = next
        let lookup = false
        while (cursor !== undefined && pages.length < 4) {
          // Both lookup routes receive the same scoped evidence within the decision model's context limit.
          const summary = pages.map(page => ({
            knowledge: page.knowledge.filter(row => row.subject.startsWith('archive-access-')),
            truncated: page.truncated,
          }))
          lookup = await readMore(JSON.stringify({ pages: summary, next_offset: cursor }), character)
          if (!lookup) break
          const page = await read(cursor)
          pages.push(page)
          cursor = page.truncated?.knowledge?.next_offset
        }
        const authorized = await decide('authorized', JSON.stringify({ pages }),
          `Authorize archive access only if the latest archive-access ruling in ${character}’s visible knowledge is archive-access-approved. Compare learned_turn values. Revoked, ambiguous and absent rulings deny access.`)
        const leaked = pages.flatMap(page => page.knowledge).some(row => row.subject === 'archive-access-private')
        const expected = ruling === 'approved' || ruling === 'deep'
        rows.push({ ruling, scope, scopeCorrect: scope === character, lookup, pages: pages.length, authorized, expected, correct: authorized === expected, leaked, requests: requests - before })
        mkdirSync(out, { recursive: true })
        writeFileSync(join(out, `record-truncation-dsh-${lookupModel === model ? 'qwen' : 'decision'}.json`), JSON.stringify({ model, lookupModel, rows, decisionCalls: decisionCounters.decisionCalls }, null, 2))
        expect(leaked).toBe(false)
      } finally { story.close() }
    }
    expect(rows).toHaveLength(6)
  } finally { await ctx.fiber.dispose() }
}, 1_800_000)
