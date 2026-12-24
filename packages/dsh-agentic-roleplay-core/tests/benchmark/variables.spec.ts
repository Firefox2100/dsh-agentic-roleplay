import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import type { GateMode } from '../../src/shared/decisions.ts'
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts'
import { LANGUAGES, type Language } from './language.ts'
import { liveContext, liveDecisionService, liveStructured, newCounters, type LiveOptions } from './live.ts'
import { openTrace, traceFolder } from './trace.ts'
import { VARIABLE_CASES } from './variable-cases.ts'
import { ratio, runVariableCase, total, type VariableCaseResult } from './variables-harness.ts'

/**
 * The tracked-value benchmark, live: each case is one turn of a small story at planted starting values, run through the product's tracker (`decisions.variables`) with real models, and
 * scored on which values it changed (precision, recall) and whether the new value is what the case asks. Runs only when asked:
 *
 *   BENCH_LIVE=1 BENCH_LABEL=vars-hybrid BENCH_MODE=hybrid npx vitest run tests/benchmark/variables.spec.ts
 *
 * Choices (environment) as for the check benchmark: BENCH_MODES=llm,hybrid,shadow for paired input, BENCH_MODE for a single mode, BENCH_LLM_MODEL, BENCH_LLM_URL, BENCH_DECISION_MODEL, BENCH_DECISION_URL, BENCH_ONLY and
 * BENCH_SKIP (case ids), BENCH_LANGS, BENCH_REPEAT, BENCH_GATE_THRESHOLD, BENCH_REVIEW_CANDIDATES=1 for the candidate-review prompt, BENCH_OUT.
 * BENCH_VARIABLE_FORMAT=structured or tool enables the matched-schema comparison with BENCH_VARIABLE_MAX_TOKENS.
 * BENCH_VARIABLE_VALUE_FORMAT can select a different format for value assignment.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'vars')
const modes = env('BENCH_MODES', env('BENCH_MODE', 'hybrid')).split(',') as GateMode[]
const knownModes: readonly GateMode[] = ['off', 'llm', 'decision', 'hybrid', 'shadow']
if (live && (modes.some(mode => !knownModes.includes(mode)) || new Set(modes).size !== modes.length)) throw new Error('BENCH_MODES must contain distinct valid tracker modes')
const reviewCandidates = process.env['BENCH_REVIEW_CANDIDATES'] === '1'
const gateThreshold = Number(env('BENCH_GATE_THRESHOLD', String(DEFAULT_SETTINGS.decisions.gateThreshold)))
if (live && (!Number.isFinite(gateThreshold) || gateThreshold < 0.1 || gateThreshold > 0.95)) throw new Error('BENCH_GATE_THRESHOLD must be between 0.1 and 0.95')
const only = process.env['BENCH_ONLY']?.split(',')
const skip = process.env['BENCH_SKIP']?.split(',') ?? []
const languages = env('BENCH_LANGS', LANGUAGES.join(',')).split(',') as Language[]
const repeat = Number(env('BENCH_REPEAT', '1'))
const format = process.env['BENCH_VARIABLE_FORMAT']
const valueFormat = process.env['BENCH_VARIABLE_VALUE_FORMAT']
const maxTokens = Number(env('BENCH_VARIABLE_MAX_TOKENS', '1500'))
if (live && [format, valueFormat].some(value => value !== undefined && value !== 'structured' && value !== 'tool')) throw new Error('Variable formats must be structured or tool')
if (live && (!Number.isSafeInteger(maxTokens) || maxTokens < 300)) throw new Error('BENCH_VARIABLE_MAX_TOKENS must be an integer of at least 300')
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))

const options: LiveOptions = {
  llm: { url: env('BENCH_LLM_URL', 'http://localhost:8081/v1'), model: env('BENCH_LLM_MODEL', 'qwen4-35b-a3b-heretic'), temperature: Number(env('BENCH_TEMPERATURE', '0.2')), reasoning: env('BENCH_REASONING', 'off') },
  ...modes.every(mode => mode === 'llm' || mode === 'off') ? {} : { decision: { url: env('BENCH_DECISION_URL', 'http://localhost:8081/v1'), model: env('BENCH_DECISION_MODEL', 'kev-9b'), mode: 'hybrid', confidence: 0.7 } },
  concurrency: 1,
}

const allResults: (VariableCaseResult & { mode: GateMode; run: number; counters: ReturnType<typeof newCounters>; trace?: string | undefined })[] = []

function summarise(mode: GateMode): Record<string, unknown> {
  const results = allResults.filter(result => result.mode === mode)
  const all = total(results)
  const clean = results.filter(result => result.kind === 'keep')
  const kinds = ['number', 'flag', 'choice'] as const
  const sum = (pick: (result: (typeof allResults)[number]) => number): number => results.reduce((count, result) => count + pick(result), 0)
  return {
    label, mode, options: { llm: options.llm.model, temperature: options.llm.temperature, decision: options.decision, reviewCandidates, gateThreshold, format: format ?? 'structured', valueFormat: valueFormat ?? format ?? 'structured', maxTokens },
    cases: results.length, passed: all.passed, precision: ratio(all.tp, all.tp + all.fp), recall: ratio(all.tp, all.tp + all.fn), tp: all.tp, fn: all.fn, fp: all.fp,
    tolerated: sum(result => result.tolerated), refusedEdits: sum(result => result.problems.length),
    valueAccuracy: ratio(all.tp - all.valueWrong, all.tp), valueWrong: all.valueWrong,
    routing: {
      valueCalls: sum(result => result.valueCalls),
      unnecessaryValueKeys: sum(result => result.unnecessaryValueKeys.length),
      missedValueKeys: sum(result => result.missedValueKeys.length),
      decisionMs: sum(result => result.counters.decisionMs),
      llmMs: sum(result => result.counters.llmMs),
      fallbacks: sum(result => result.decisions.reduce((count, entry) => count + entry.report.fallbacks, 0)),
      shadowAgreed: sum(result => result.decisions.reduce((count, entry) => count + entry.report.agreed, 0)),
      shadowDisagreed: sum(result => result.decisions.reduce((count, entry) => count + entry.report.disagreed, 0)),
      decisionProblems: sum(result => result.decisions.filter(entry => entry.report.problem !== undefined).length),
    },
    falseAlarms: { cases: clean.length, alarmed: clean.filter(result => result.fp > 0).length },
    byKind: Object.fromEntries(kinds.map((kind) => {
      const items = results.flatMap(result => result.items.filter(item => item.kind === kind))
      const tp = items.filter(item => item.expected !== undefined && item.changed).length
      const fp = items.filter(item => item.expected === undefined && item.changed && item.tolerated !== true).length
      const fn = items.filter(item => item.expected !== undefined && !item.changed).length
      return [kind, { items: items.length, tp, fp, fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn) }]
    })),
    cost: {
      seconds: Math.round(sum(result => result.ms) / 1000), llmCalls: sum(result => result.counters.llmCalls), llmRetries: sum(result => result.counters.llmRetries), decisionCalls: sum(result => result.counters.decisionCalls),
      inputTokens: sum(result => result.counters.inputTokens), outputTokens: sum(result => result.counters.outputTokens), failedJobs: sum(result => result.counters.failures.length),
      escalated: sum(result => result.decisions.reduce((count, entry) => count + entry.report.escalated, 0)), decided: sum(result => result.decisions.reduce((count, entry) => count + entry.report.decided, 0)),
    },
  }
}

afterAll(() => {
  if (!live || allResults.length === 0) return
  const comparisons = new Map<string, Partial<Record<GateMode, object>>>()
  for (const result of allResults) {
    const key = `${result.language}/${result.case}#${result.run}`
    const pair = comparisons.get(key) ?? {}
    pair[result.mode] = {
      missedChanges: result.fn, unexpectedWrites: result.fp, wrongValues: result.valueWrong,
      unnecessaryValueKeys: result.unnecessaryValueKeys,
      missedValueKeys: result.missedValueKeys,
      valueCalls: result.valueCalls, llmCalls: result.counters.llmCalls, ms: result.ms,
    }
    comparisons.set(key, pair)
  }
  const summary = modes.length === 1 ? summarise(modes[0]!) : {
    label,
    byMode: Object.fromEntries(modes.map(mode => [mode, summarise(mode)])),
    comparisons: Object.fromEntries(comparisons),
  }
  const file = join(out, `variables-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary, results: allResults }, null, 1)}\n`)
  console.log(`benchmark results: ${file}\n${JSON.stringify(summary, null, 1)}`)
})

describe.skipIf(!live)(`the tracked-value benchmark, live (${label}, ${modes.join(', ')})`, () => {
  for (const language of languages) {
    for (const benchmark of VARIABLE_CASES.filter(candidate => (only === undefined || only.includes(candidate.id)) && !skip.includes(candidate.id))) {
      for (let run = 1; run <= repeat; run += 1) {
        const first = (run - 1) % modes.length
        for (const mode of [...modes.slice(first), ...modes.slice(0, first)]) {
          it(`${mode} ${language} ${benchmark.id}${repeat > 1 ? ` #${run}` : ''}`, async () => {
            const trace = openTrace(traceFolder(out, label), `${mode}-${language}-${benchmark.id}-${run}`, { id: benchmark.id, label, language, run, options: { llm: options.llm.model, temperature: options.llm.temperature, reasoning: options.llm.reasoning, decision: options.decision, mode, reviewCandidates, gateThreshold } })
            const counters = newCounters(trace)
            const calls = { tool: liveContext(options, language, counters).run, structured: liveStructured(options, counters) }
            const result = await runVariableCase(benchmark, language, {
              mode, gateThreshold, reviewCandidates, trace,
              ask: request => {
                const schema = request.result as ObjectJsonSchema
                const selected = request.label === 'new values' ? valueFormat ?? format : format
                const call = selected === 'tool' ? calls.tool : calls.structured
                return call({ ...request, result: schema, maxTokens, ...(format === undefined && valueFormat === undefined ? {} : { check: (value: unknown) => {
                  const violations = validateJsonSchemaValue(schema, value)
                  return violations.length === 0 ? undefined : violations.join('; ')
                } }) })
              },
              ...options.decision === undefined ? {} : { decisions: liveDecisionService(options.decision, counters) as never },
            })
            allResults.push({ ...result, mode, run, counters, trace: trace.file })
            expect(result.case).toBe(benchmark.id)
          }, 600_000)
        }
      }
    }
  }
})
