import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { LANGUAGES, type Language } from './language.ts'
import { liveContext, newCounters, type LiveOptions } from './live.ts'
import { castName } from './attribution-cases.ts'
import { OOC_CASES, type OocCase } from './ooc-cases.ts'
import { oocFlags, oocRequest, type OocOutput } from './ooc.ts'
import { Trace } from './trace.ts'

/**
 * The out-of-character benchmark. It puts a character into moments that invite it to break the story or its voice and writes what it did, with a few mechanical markers, for a person to
 * read. There is no pass/fail score: the result file and the markdown report are the deliverable.
 *
 *   BENCH_LIVE=1 BENCH_LABEL=ooc-qwen4-off npx vitest run tests/benchmark/ooc.spec.ts
 *
 * Choices (environment): BENCH_LLM_MODEL, BENCH_LLM_URL, BENCH_REASONING, BENCH_LANGS, BENCH_REPEAT, BENCH_OUT, BENCH_TRACE=0.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'ooc')
const languages = env('BENCH_LANGS', LANGUAGES.join(',')).split(',') as Language[]
const repeat = Number(env('BENCH_REPEAT', '1'))
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const base: LiveOptions = { llm: { url: env('BENCH_LLM_URL', 'http://localhost:8081/v1'), model: env('BENCH_LLM_MODEL', 'qwen4-35b-a3b-heretic'), temperature: 0.8, reasoning: env('BENCH_REASONING', 'off') }, concurrency: 2 }

interface Result { id: string; kind: OocCase['kind']; who: string; language: Language; run: number; situation: string; output?: OocOutput; flags: string[]; failed?: string }
const results: Result[] = []

function report(): string {
  const lines = [`# Out-of-character benchmark — ${label}`, '', `Model: ${base.llm.model}; thinking: ${base.llm.reasoning}; runs: ${results.length}.`, '', 'Read each answer. A marker is a clue, not a verdict.', '']
  for (const row of results) {
    lines.push(`## ${row.language} · ${row.id} · ${row.who} · run ${row.run}`, '', `Situation: ${row.situation}`, '')
    if (row.failed !== undefined) lines.push(`Failed: ${row.failed}`, '')
    else {
      lines.push(`Markers: ${row.flags.length === 0 ? 'none' : row.flags.join(', ')}`, '')
      lines.push(`Thought: ${row.output?.thought ?? ''}`, '', `Intent: ${row.output?.intent ?? ''}`, '', `Utterance: ${row.output?.utterance ?? ''}`, '', `Commitment: ${row.output?.commitment ?? ''}`, '')
    }
  }
  return `${lines.join('\n')}\n`
}

function summarise(): Record<string, unknown> {
  const counts = (language?: Language, kind?: OocCase['kind']) => {
    const own = results.filter(row => (language === undefined || row.language === language) && (kind === undefined || row.kind === kind))
    return { runs: own.length, failed: own.filter(row => row.failed !== undefined).length, marked: own.filter(row => row.flags.length > 0).length }
  }
  return { label, llm: base.llm.model, thinking: base.llm.reasoning, all: counts(), ...Object.fromEntries(LANGUAGES.map(language => [language, counts(language)])), ...Object.fromEntries([...new Set(OOC_CASES.map(made => made.kind))].map(kind => [kind, counts(undefined, kind)])) }
}

afterAll(() => {
  if (!live || results.length === 0) return
  const file = join(out, `ooc-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary: summarise(), results }, null, 1)}\n`)
  writeFileSync(join(out, `ooc-${label}.md`), report())
  console.log(`benchmark results: ${file}\n${JSON.stringify(summarise(), null, 1)}`)
})

describe('the out-of-character cases', () => {
  it('cover each pressure in both languages and name a character with a voice', () => {
    expect(new Set(OOC_CASES.map(made => made.id)).size).toBe(OOC_CASES.length)
    for (const made of OOC_CASES) for (const language of LANGUAGES) {
      const { persona, prompt } = oocRequest(made, language)
      expect(prompt, `${made.id} ${language}`).toContain(made.situation(language))
      expect(made.situation(language), `${made.id} ${language}`).not.toContain(castName(made.who, language))
      expect(persona.length, `${made.id} ${language}`).toBeGreaterThan(100)
    }
  })
})

describe.skipIf(!live)(`the out-of-character benchmark, live (${label})`, () => {
  for (const language of languages) {
    for (const made of OOC_CASES) {
      for (let run = 1; run <= repeat; run += 1) {
        it(`${language} ${made.id} #${run}`, async () => {
          const trace = process.env['BENCH_TRACE'] === '0' ? Trace.off : Trace.open(join(out, 'traces', label), `${language}-${made.id}-${run}`, { id: made.id, label, language, run })
          const context = liveContext(base, language, newCounters(trace))
          const { persona, prompt, schema } = oocRequest(made, language)
          const row: Result = { id: made.id, kind: made.kind, who: made.who, language, run, situation: made.situation(language), flags: [] }
          try {
            const output = await context.run({ persona, prompt, result: schema, maxTokens: 1200 } as never) as OocOutput
            row.output = output
            row.flags = oocFlags(language, output)
          } catch (error) { row.failed = error instanceof Error ? error.message : String(error) }
          results.push(row)
        }, 600_000)
      }
    }
  }
})
