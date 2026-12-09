import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { chooseFrom, directorPrompt, MUSIC_RESULT, type MusicAnswer } from '../../src/host/music/director.ts'
import { LANGUAGES, type Language } from './language.ts'
import { liveContext, newCounters, type LiveOptions } from './live.ts'
import { MUSIC_CASES, MUSIC_PIECES, type MusicCase } from './music-cases.ts'

/**
 * The music director, live: each moment goes to the language model with the shipped `roleplay/music-director` prompt and the product's result schema, and what the product would do
 * with its answer (`chooseFrom`) is held to the label. A switch for no change of feeling is a false flip, which costs a cross-fade; a missed change leaves the wrong mood playing. Runs only when asked:
 *
 *   BENCH_LIVE=1 BENCH_LABEL=music npx vitest run tests/benchmark/music.spec.ts
 *
 * Choices (environment): BENCH_LLM_MODEL, BENCH_LLM_URL, BENCH_LANGS, BENCH_REPEAT, BENCH_OUT.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'music')
const languages = env('BENCH_LANGS', LANGUAGES.join(',')).split(',') as Language[]
const repeat = Number(env('BENCH_REPEAT', '1'))
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const base: LiveOptions = {
  llm: { url: env('BENCH_LLM_URL', 'http://localhost:8081/v1'), model: env('BENCH_LLM_MODEL', 'qwen4-35b-a3b-heretic'), temperature: Number(env('BENCH_TEMPERATURE', '0.2')), reasoning: env('BENCH_REASONING', 'off') },
  concurrency: 2,
}

const decide = (made: MusicCase, answer: MusicAnswer) => {
  const current = made.current === undefined ? undefined : { id: made.current }
  return chooseFrom(answer, MUSIC_PIECES, current, made.canMake)
}
const matches = (made: MusicCase, choice: ReturnType<typeof decide>): boolean => (made.expect.action === 'switch' ? choice.action === 'switch' && choice.piece.id === made.expect.piece : choice.action === made.expect.action)

interface Result { id: string; language: Language; run: number; expected: string; got: string; right: boolean; reason: string; ms: number }
const results: Result[] = []

afterAll(() => {
  if (!live || results.length === 0) return
  const flips = results.filter(row => row.expected === 'keep' && row.got !== 'keep').length
  const summary = { label, llm: base.llm.model, runs: results.length, right: results.filter(row => row.right).length, falseFlips: flips, wrong: results.filter(row => !row.right).map(row => `${row.language} ${row.id}#${row.run}: expected ${row.expected}, got ${row.got} (${row.reason})`) }
  const file = join(out, `music-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary, results }, null, 1)}\n`)
  console.log(`benchmark results: ${file}\n${JSON.stringify(summary, null, 1)}`)
})

describe('the music director cases', () => {
  it('cover keeping, switching and making, with a distinct id each', () => {
    expect(new Set(MUSIC_CASES.map(made => made.id)).size).toBe(MUSIC_CASES.length)
    for (const kind of ['keep', 'switch', 'make'] as const) expect(MUSIC_CASES.some(made => made.expect.action === kind)).toBe(true)
    for (const made of MUSIC_CASES) for (const language of LANGUAGES) expect(made.scene[language].length).toBeGreaterThan(25)
  })

  it('are told apart by the product\'s own choice: a forbidden make falls back to the nearest piece, a missing piece never plays', () => {
    const forbidden = MUSIC_CASES.find(made => made.id === 'new-feeling-forbidden')!
    expect(decide(forbidden, { reason: 'x', action: 'make', feeling: 'joyful', style: 'folk' }).action).toBe('keep')
    expect(decide(MUSIC_CASES[0]!, { reason: 'x', action: 'switch', feeling: 'calm', piece: 'ghost' }).action).toBe('keep')
    expect(decide(MUSIC_CASES[0]!, { reason: 'x', action: 'switch', feeling: 'x', piece: 'Tense' })).toMatchObject({ action: 'switch', piece: { id: 'tense' } })
    expect(directorPrompt({ scene: 'S', place: '', time: '', pieces: MUSIC_PIECES, canMake: true })).toContain('- tense: tense (tense)')
  })
})

describe.skipIf(!live)(`the music director benchmark, live (${label})`, () => {
  for (const language of languages) {
    for (const made of MUSIC_CASES) {
      for (let run = 1; run <= repeat; run += 1) {
        it(`${language} ${made.id}${repeat > 1 ? ` #${run}` : ''}`, async () => {
          const context = liveContext(base, language, newCounters())
          const began = Date.now()
          const current = made.current === undefined ? undefined : { id: made.current, mood: MUSIC_PIECES.find(entry => entry.id === made.current)!.mood }
          const prompt = directorPrompt({ scene: made.scene[language], place: '', time: '', ...current === undefined ? {} : { current }, pieces: MUSIC_PIECES, canMake: made.canMake })
          const answer = await context.run({ persona: context.text('roleplay/music-director'), prompt, result: MUSIC_RESULT } as never) as MusicAnswer
          const choice = decide(made, answer)
          results.push({ id: made.id, language, run, expected: made.expect.action === 'switch' ? `switch ${made.expect.piece}` : made.expect.action, got: choice.action === 'switch' ? `switch ${choice.piece.id}` : choice.action, right: matches(made, choice), reason: answer.reason, ms: Date.now() - began })
          expect(typeof answer.action).toBe('string')
        }, 300_000)
      }
    }
  }
})
