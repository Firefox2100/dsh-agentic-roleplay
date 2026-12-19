import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { applyClaims, claimsBrief, CLAIMS_RESULT, spokenLines, type ClaimsAnswer } from '../../src/host/orchestration/claims-pass.ts'
import { shippedText } from '../../src/host/prompts/library.ts'
import { LANGUAGES, type Language } from './language.ts'
import { liveContext, liveStructured, newCounters, type LiveOptions } from './live.ts'
import { Trace } from './trace.ts'
import { CLAIMS_CASES, type ClaimsCase } from './claims-cases.ts'
import { jobOf } from './claims.ts'

/**
 * The claims step benchmark: the step that finds what people assert, suspect or rumour is given the numbered spoken lines of a round and the claims so far, exactly as the product does, and what it
 * proposes is written to a story and read back: a theory is a claim by the one who said it, a plain fact is none, rival theories are related and compatible ones are not, and events bear on earlier
 * claims with the right strength and direction. Runs only when asked:
 *
 *   BENCH_LIVE=1 BENCH_LABEL=pass npx vitest run tests/benchmark/claims-pass.spec.ts
 *
 * Choices (environment): BENCH_LLM_MODEL, BENCH_LLM_URL, BENCH_REASONING, BENCH_LANGS, BENCH_REPEAT, BENCH_CLAIMS_STRUCTURED=1, BENCH_OUT, BENCH_TRACE=0.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'pass')
const languages = env('BENCH_LANGS', LANGUAGES.join(',')).split(',') as Language[]
const repeat = Number(env('BENCH_REPEAT', '3'))
const structured = process.env['BENCH_CLAIMS_STRUCTURED'] === '1'
const only = process.env['BENCH_CASES']?.split(',')
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const KINDS = ['theory', 'plain', 'rivals', 'compatible', 'talk', 'against', 'for', 'replaced'] as const
const base: LiveOptions = { llm: { url: env('BENCH_LLM_URL', 'http://localhost:8081/v1'), model: env('BENCH_LLM_MODEL', 'qwen4-35b-a3b-heretic'), temperature: 0.2, reasoning: env('BENCH_REASONING', 'off') }, concurrency: 2 }

/** What a story holds after the step, against what the case expects of its claims. */
export function scorePass(made: ClaimsCase, session: ReturnType<typeof jobOf>['session'], priorClaims: readonly number[]): string[] {
  const fresh = session.claims.list().filter(claim => !priorClaims.includes(claim.id))
  const by = (claim: (typeof fresh)[number]): string | undefined => (claim.byCharacterId === undefined ? undefined : session.characters.get(claim.byCharacterId)?.sourceId)
  const problems: string[] = []
  const expect_ = made.expect
  if (expect_.rule === 'claim-by' && !fresh.some(claim => by(claim) === expect_.who)) problems.push(`no claim by ${expect_.who}`)
  if (expect_.rule === 'no-claims' && fresh.length > 0) problems.push(`over-claimed: ${fresh.map(claim => claim.text).join(' | ')}`)
  if (expect_.rule === 'rival-set') {
    const covered = session.claims.questions().some(question => expect_.between.every(who => question.rivals.some(id => fresh.some(claim => claim.id === id && by(claim) === who))))
    if (!covered) problems.push('the rival claims are not related')
  }
  if (expect_.rule === 'no-question' && session.claims.questions().length > 0) problems.push('compatible claims were made rivals')
  if (expect_.rule === 'link') {
    const links = priorClaims.flatMap(id => session.claims.get(id)?.links ?? [])
    if (!links.some(link => expect_.allowed.includes(link.bearing) && session.events.get(link.eventId)?.turn === 3)) problems.push('the evidence was not linked with an allowed bearing')
    if (links.some(link => expect_.forbidden.includes(link.bearing) && session.events.get(link.eventId)?.turn === 3)) problems.push('the evidence was linked with a forbidden bearing')
  }
  if (expect_.rule === 'no-decisive') {
    const links = priorClaims.flatMap(id => session.claims.get(id)?.links ?? [])
    if (links.some(link => (link.bearing === 'confirms' || link.bearing === 'contradicts') && session.events.get(link.eventId)?.turn === 3)) problems.push('talk was treated as decisive evidence')
  }
  return problems
}

interface Result { id: string; kind: string; language: Language; run: number; problems: string[]; failed?: string }
const results: Result[] = []

afterAll(() => {
  if (!live || results.length === 0) return
  const by = (rows: Result[]) => ({ runs: rows.length, clean: rows.filter(row => row.problems.length === 0 && row.failed === undefined).length, failed: rows.filter(row => row.failed !== undefined).length })
  const summary = { label, structured, llm: base.llm.model, all: by(results), ...Object.fromEntries(LANGUAGES.map(language => [language, by(results.filter(row => row.language === language))])), ...Object.fromEntries([...new Set(results.map(row => row.kind))].map(kind => [kind, by(results.filter(row => row.kind === kind))])) }
  const file = join(out, `claims-pass-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary, results }, null, 1)}\n`)
  console.log(`benchmark results: ${file}\n${JSON.stringify(summary, null, 1)}`)
})

const cases = CLAIMS_CASES.filter(made => (KINDS as readonly string[]).includes(made.kind))
const liveCases = cases.filter(made => only === undefined || only.includes(made.id))

describe('the claims step cases', () => {
  it('cover discovery, rival grouping and evidence in both languages', () => {
    expect(new Set(cases.map(made => made.kind))).toEqual(new Set(KINDS))
    for (const made of cases) for (const language of LANGUAGES) {
      const { job, session, priorClaims } = jobOf(made, language, 'pass')
      if (made.id !== 'plain-fact') expect(spokenLines(job).length + priorClaims.length, `${made.id} ${language}`).toBeGreaterThan(0)
      session.close()
    }
  })

  it('judges what the step proposed: a claim by the speaker, none for a fact, rivals related, compatible not', () => {
    const find = (id: string) => cases.find(candidate => candidate.id === id)!
    const theory = jobOf(find('theory'), 'en', 'pass')
    const odile = spokenLines(theory.job).find(line => line.entry.character === 'odile')!
    applyClaims(theory.job, spokenLines(theory.job), { claims: [{ line: odile.number, text: 'Pavel took it.' }], rivals: [] })
    expect(scorePass(find('theory'), theory.session, theory.priorClaims)).toEqual([])
    const none = jobOf(find('theory'), 'en', 'pass')
    expect(scorePass(find('theory'), none.session, none.priorClaims)).toEqual(['no claim by odile'])
    theory.session.close(); none.session.close()
    const plain = jobOf(find('plain-fact'), 'en', 'pass')
    expect(spokenLines(plain.job)).toEqual([])
    expect(scorePass(find('plain-fact'), plain.session, plain.priorClaims)).toEqual([])
    plain.session.claims.add({ text: 'The cellar is empty.', createdTurn: 3 })
    expect(scorePass(find('plain-fact'), plain.session, plain.priorClaims)[0]).toContain('over-claimed')
    plain.session.close()
  })
})

describe.skipIf(!live)(`the claims step benchmark, live (${label})`, () => {
  for (const language of languages) {
    for (const made of liveCases) {
      for (let run = 1; run <= repeat; run += 1) {
        it(`${language} ${made.id} #${run}`, async () => {
          const trace = process.env['BENCH_TRACE'] === '0' ? Trace.off : Trace.open(join(out, 'traces', label), `${language}-${made.id}-${run}`, { id: made.id, label, language, run })
          const counters = newCounters(trace)
          const { job, session, priorClaims } = jobOf(made, language, 'pass')
          const row: Result = { id: made.id, kind: made.kind, language, run, problems: [] }
          try {
            const lines = spokenLines(job)
            const request = { persona: shippedText('roleplay/claims-pass', language, { language: language === 'en' ? 'English' : 'Chinese' }), prompt: claimsBrief(job, lines), result: CLAIMS_RESULT, maxTokens: 1200 }
            const answer = lines.length === 0 && priorClaims.length === 0 ? {} : await (structured ? liveStructured(base, counters)(request) : liveContext(base, language, counters).run(request as never)) as ClaimsAnswer
            applyClaims(job, lines, answer)
            row.problems = scorePass(made, session, priorClaims)
            trace.event('expect', { problems: row.problems, held: row.problems.length === 0 })
          } catch (error) { row.failed = error instanceof Error ? error.message : String(error) }
          session.close()
          results.push(row)
        }, 600_000)
      }
    }
  }
})
