import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { it, expect } from 'vitest'
import { HELPER_PRESET, childSamplingOf, runChild } from '../../src/host/agents/child.ts'
import * as helper from '../../src/helper.ts'
import { mountAgentServices } from '../support/mount.ts'
import { ScriptedAdapter } from '../support/scripted-adapter.ts'
import { thinkingFields } from './live.ts'
import type { VariableCase, ValueCheck } from './variable-cases.ts'
import { runVariableCase } from './variables-harness.ts'

function payment(id: string, deed: string, narration: string, start: VariableCase['start'], expected: Record<string, number>): VariableCase {
  return { id, title: id, kind: 'change', ...(start ? { start } : {}),
    turn: () => ({ input: 'I stay and watch the settlement.', deeds: [deed], narration }),
    expect: Object.fromEntries(Object.entries(expected).map(([key, to]): [string, ValueCheck] => [key, { to }])),
  }
}

const fixtures = [
  payment('partial-invoice', 'Arthur pays Dov 7 coins toward a 19-coin invoice. Dov accepts and pockets the seven. Clara writes the receipt.',
    'Twelve coins are still owed. Clara lists the payment but takes nothing.', { 'coins:arthur': 53, 'coins:dov': 26 }, { 'coins:arthur': 46, 'coins:dov': 33 }),
  payment('split-fee', 'Arthur hands over 11 coins. Clara takes 3 for storage and Dov takes 8 for delivery.',
    'Both shares were paid and kept. The two recipients put their shares in separate purses.', { 'coins:clara': 21, 'coins:dov': 64 }, { 'coins:arthur': 29, 'coins:clara': 24, 'coins:dov': 72 }),
  payment('cash-change', 'Clara hands Arthur 20 coins. Arthur returns 6 in change. Dov counts the coins without taking any.',
    'Clara buys the goods for fourteen coins after taking her change.', { 'coins:arthur': 27, 'coins:clara': 50 }, { 'coins:arthur': 41, 'coins:clara': 36 }),
  payment('two-payments', 'Dov pays Clara 9 coins for supplies. Later Arthur gives Clara 4 more coins for the same order.',
    'Clara takes both payments and puts thirteen coins in her purse.', { 'coins:dov': 70, 'coins:clara': 32 }, { 'coins:arthur': 36, 'coins:clara': 45, 'coins:dov': 61 }),
  payment('completed-refund', 'Dov refunds Arthur 12 coins in cash. Clara asks for a separate six-coin refund, which Dov refuses.',
    'Arthur pockets the refund and Clara leaves empty-handed.', { 'coins:arthur': 9, 'coins:dov': 71 }, { 'coins:arthur': 21, 'coins:dov': 59 }),
  payment('payment-via-witness', 'Clara relays Dov’s instructions but handles no money. Arthur pays Dov 17 coins; Dov keeps them.',
    'The sum was given to Dov at the counter, in Clara’s presence.', { 'coins:arthur': 61, 'coins:dov': 34 }, { 'coins:arthur': 44, 'coins:dov': 51 }),
]

type Movement = readonly [from: string, to: string, coins: number]
const ledgerCases: { fixture: VariableCase; moves: readonly Movement[] }[] = [
  { fixture: fixtures[2]!, moves: [['clara', 'arthur', 20], ['arthur', 'clara', 6]] },
  { fixture: payment('stall-change', 'At the stall, Dov gives Clara 30 coins for tools. Clara returns 11 coins to Dov. Arthur counts the coins without taking any.',
    'The tools cost nineteen after change. Dov puts the eleven returned coins in his purse.',
    { 'coins:clara': 18, 'coins:dov': 62 }, { 'coins:clara': 37, 'coins:dov': 43 }),
    moves: [['dov', 'clara', 30], ['clara', 'dov', 11]] },
  { fixture: payment('two-credits-one-return', 'Arthur gives Dov 13 coins. Clara gives Dov 9 more. Dov returns 4 coins to Clara after correcting the second bill.',
    'Dov keeps Arthur’s thirteen and keeps five from Clara after the correction.',
    { 'coins:arthur': 51, 'coins:clara': 35, 'coins:dov': 23 }, { 'coins:arthur': 38, 'coins:clara': 30, 'coins:dov': 41 }),
    moves: [['arthur', 'dov', 13], ['clara', 'dov', 9], ['dov', 'clara', 4]] },
  { fixture: payment('two-equal-payments', 'Arthur pays Clara 6 coins for a lock. He separately pays her another 6 for fitting it. Dov’s offer of 6 for a spare key is refused.',
    'Clara receives twelve in two equal payments. Dov keeps his coins.',
    { 'coins:arthur': 55, 'coins:clara': 17 }, { 'coins:arthur': 43, 'coins:clara': 29 }),
    moves: [['arthur', 'clara', 6], ['arthur', 'clara', 6]] },
  { fixture: payment('split-and-refund', 'Arthur pays Clara 8 coins and Dov 7 coins. Dov refunds Arthur 3 after finding a defect.',
    'Clara keeps all eight, Dov keeps four, and Arthur pockets the three returned coins.',
    { 'coins:arthur': 50, 'coins:clara': 14, 'coins:dov': 22 }, { 'coins:arthur': 38, 'coins:clara': 22, 'coins:dov': 26 }),
    moves: [['arthur', 'clara', 8], ['arthur', 'dov', 7], ['dov', 'arthur', 3]] },
]

function netCoins(moves: readonly Movement[]): Map<string, number> {
  const net = new Map<string, number>()
  for (const [from, to, amount] of moves) {
    net.set(from, (net.get(from) ?? 0) - amount)
    net.set(to, (net.get(to) ?? 0) + amount)
  }
  return net
}

type Evidence = 'prose' | 'deeds' | 'ledger' | 'net'
function withEvidence(fixture: VariableCase, evidence: Evidence, moves: readonly Movement[]): VariableCase {
  if (evidence === 'prose') return fixture
  return { ...fixture, turn: language => {
    const turn = fixture.turn(language)
    const deeds = evidence === 'deeds' ? turn.deeds : evidence === 'net'
      ? [...netCoins(moves)].map(([actor, delta]) => `Confirmed net coin change for ${actor}: ${delta >= 0 ? '+' : ''}${delta} coins.`)
      : moves.map(([from, to, amount], index) => `Confirmed movement ${index + 1}: from ${from} to ${to}, ${amount} coins.`)
    return { ...turn, deeds, narration: '' }
  } }
}

it('checks that summing each authored movement once matches the saved-balance oracle', () => {
  for (const { fixture, moves } of ledgerCases) {
    expect(Object.fromEntries([...netCoins(moves)].filter(([, delta]) => delta !== 0).map(([actor, delta]) => {
      const key = `coins:${actor}`
      return [key, { to: Number(fixture.start?.[key] ?? 40) + delta }]
    }))).toEqual(fixture.expect)
  }
})

function wireMessage(message: GenerateOptions['messages'][number]) {
  const content = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  if (message.role === 'tool') return { role: message.role, content, tool_call_id: message.toolCallId }
  const calls = message.content.flatMap(block => block.type !== 'tool-call' ? [] :
    [{ id: block.id, type: 'function', function: { name: block.name, arguments: block.arguments } }])
  return { role: message.role, content: content || (calls.length ? null : ''), ...(calls.length ? { tool_calls: calls } : {}) }
}

interface Reply {
  choices: { finish_reason: string; message: { content?: string | null; reasoning_content?: string | null;
    tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

const live = process.env['BENCH_VALUE_CHILD_LIVE'] === '1'
const ledger = process.env['BENCH_VALUE_LEDGER'] === '1'
const netOnly = process.env['BENCH_VALUE_NET'] === '1'
const url = process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1'
const model = process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic'
const budget = 750

it.skipIf(!live)('compares value assignment with fixed verdicts through the DSH child runner', async () => {
  const ctx = new Context()
  const rows = []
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
    const requests: { format: string; maxTokens: number; finish: string; ms: number; inputTokens: number; outputTokens: number }[] = []
    ctx.llm.registerAdapter(['value-bench'], new ScriptedAdapter(async request => {
      const sampling = childSamplingOf(String(request.sessionId))
      const format = sampling?.body?.['response_format'] ? 'schema' : 'tool'
      const maxTokens = sampling?.maxTokens ?? request.maxTokens ?? 0
      const began = performance.now()
      const response = await fetch(`${url}/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
        body: JSON.stringify({
          model, messages: request.messages.map(wireMessage), temperature: sampling?.temperature ?? 0.2, max_tokens: maxTokens,
          ...(request.tools?.length ? { tools: request.tools.map(tool => ({ type: 'function',
            function: { name: tool.name, description: tool.description, parameters: tool.parameters } })), tool_choice: sampling?.toolChoice } : {}),
          ...thinkingFields('off'), ...sampling?.body,
        }),
      })
      if (!response.ok) throw new Error(`LocalAI HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`)
      const reply = await response.json() as Reply
      const inputTokens = reply.usage?.prompt_tokens ?? 0
      const outputTokens = reply.usage?.completion_tokens ?? 0
      const choice = reply.choices[0]
      if (!choice) throw new Error('LocalAI returned no choice')
      requests.push({ format, maxTokens, finish: choice.finish_reason, ms: Math.round(performance.now() - began), inputTokens, outputTokens })
      const chunks: StreamChunk[] = [{ type: 'usage', usage: { inputTokens, outputTokens } }]
      const add = (block: Extract<StreamChunk, { type: 'block-end' }>['block']) => {
        const index = (chunks.length - 1) / 2
        chunks.push({ type: 'block-start', index, blockType: block.type }, { type: 'block-end', index, block })
      }
      if (choice.message.reasoning_content) add({ type: 'reasoning', text: choice.message.reasoning_content })
      if (choice.message.content) add({ type: 'text', text: choice.message.content })
      for (const call of choice.message.tool_calls ?? []) add({ type: 'tool-call', id: ToolCallId(call.id), name: call.function.name, arguments: call.function.arguments })
      chunks.push({ type: 'finish', reason: { kind: choice.finish_reason === 'length' ? 'max-tokens' : choice.message.tool_calls?.length ? 'tool-calls' : 'stop' } })
      return chunks
    }))
    const { agent } = await ctx.agents.create({ sessionId: SessionId('value-assignment-bench'), agentOptions: { provider: 'value-bench', model } })
    const cases = ledger || netOnly ? ledgerCases : fixtures.map(fixture => ({ fixture, moves: [] }))
    const evidenceModes: readonly Evidence[] = netOnly ? ['net'] : ledger ? ['prose', 'deeds', 'ledger'] : ['prose']
    const comparisons = (['schema', 'tool'] as const).flatMap(format => evidenceModes.map(evidence => ({ format, evidence })))
    for (const { fixture, moves } of cases) {
      for (const repeat of [1, 2]) {
        for (const { format, evidence } of repeat === 1 ? comparisons : [...comparisons].reverse()) {
          const before = requests.length
          const start = performance.now()
          const verdicts = Object.keys(fixture.expect)
          const result = await runVariableCase(withEvidence(fixture, evidence, moves), 'en', { mode: 'llm', ask: request => {
            const schema = request.result as ObjectJsonSchema
            if (request.label === 'tracked values') return Promise.resolve(Object.fromEntries(
              Object.keys(schema.properties ?? {}).map(key => [key, verdicts.includes(key)])))
            expect(schema.required?.slice().sort()).toEqual(verdicts.slice().sort())
            return runChild({ parent: agent, signal: new AbortController().signal, persona: request.persona,
              prompt: request.prompt, result: schema, structured: format === 'schema', maxTokens: budget,
              sampling: { temperature: 0.2, toolChoice: 'required', maxTokens: budget }, maxCalls: 2, timeoutMinutes: 2,
              model: { provider: 'value-bench', model: `${model}-${fixture.id}-${repeat}-${format}-${evidence}` },
            })
          } })
          const wire = requests.slice(before)
          const row = { format, evidence, repeat, verdicts, childMs: Math.round(performance.now() - start), requests: wire, result }
          rows.push(row)
          mkdirSync(out, { recursive: true })
          const report = netOnly ? 'value-assignment-net-dsh.json' : ledger ? 'value-assignment-ledger-dsh.json' : 'value-assignment-dsh.json'
          writeFileSync(join(out, report), JSON.stringify({ model, budget, rows }, null, 2))
          expect(wire[0]?.format, `${fixture.id} ${format}: ${result.problems.join('; ')}`).toBe(format)
          expect(wire.every(request => request.maxTokens === budget)).toBe(true)
        }
      }
    }
  } finally { await ctx.fiber.dispose() }
}, 900_000)
