import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSessionStore, DEFAULT_MEMORY_POLICY, type SessionStore } from '@dsh-agentic-roleplay/state'
import { LANGUAGES, type Language } from './language.ts'
import { RECALL_CASES, RECALL_MEMORIES } from './recall-cases.ts'

/**
 * The recall benchmark: Alice witnessed a dozen small facts, one of which has a near neighbour (another key, another coat, the same
 * shop at another hour), and Bob witnessed one thing Alice did not. A question is asked two days later (or ninety for one memory), and
 * the memories Alice gets back are scored: the expected phrase must be in the top five, and Bob's secret must not be. This is the only
 * benchmark that measures retrieval itself rather than whether a model writes correctly. Runs only when asked:
 *
 *   BENCH_LIVE=1 BENCH_LABEL=recall npx vitest run tests/benchmark/recall.spec.ts
 *
 * Choices (environment): BENCH_EMBED_MODEL, BENCH_EMBED_URL (falls back to BENCH_LLM_URL), BENCH_LANGS, BENCH_LABEL, BENCH_OUT.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'recall')
const languages = env('BENCH_LANGS', LANGUAGES.join(',')).split(',') as Language[]
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const base = env('BENCH_EMBED_URL', env('BENCH_LLM_URL', 'http://localhost:8081/v1'))
const model = env('BENCH_EMBED_MODEL', 'qwen3-embedding-8b')
const TOP = 5
const start = Date.UTC(1912, 9, 4, 12)

interface Result {
  language: Language
  id: string
  positive: boolean
  expected?: string
  forbidden?: string
  rank: number | undefined
  recalled: string[]
  ms: number
}

const results: Result[] = []

async function embed(texts: string[]): Promise<{ vectors: number[][]; model: string }> {
  const response = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: texts }),
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok) throw new Error(`${base}/embeddings answered ${response.status}: ${(await response.text()).slice(0, 300)}`)
  const answer = await response.json() as { data: { embedding: number[]; index: number }[]; model?: string }
  return {
    model: answer.model ?? model,
    vectors: [...answer.data].sort((a, b) => a.index - b.index).map(entry => entry.embedding),
  }
}

function character(sourceId: string, name: string): never {
  return {
    sourceId, name, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent',
    summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] },
  } as never
}

/** A store with Alice and Bob and the benchmark memories; every Alice memory is witnessed only by Alice, the locket only by Bob. */
function make(language: Language): { store: SessionStore; alice: number } {
  const store = createSessionStore(
    ':memory:',
    { id: 'recall-bench', name: 'Recall', world: { id: 'recall-bench', name: 'Recall' } },
    { clock: () => new Date(start) },
  )
  store.clock.start('simulated', start)
  const alice = store.characters.add(character('alice', 'Alice'))
  const bob = store.characters.add(character('bob', 'Bob'))
  for (const memory of RECALL_MEMORIES[language]) {
    const who = memory.who === 'alice' ? alice : bob
    store.events.add(
      { turn: memory.turn, round: 1, text: memory.text, importance: memory.importance, tags: memory.tags, involves: [who.id] },
      [{ characterId: who.id, mode: 'witnessed', content: memory.content, gist: memory.content, accuracy: 'accurate' }],
    )
  }
  return { store, alice: alice.id }
}

/** Everything the store has to embed, plus the questions, in one request. */
async function prepare(language: Language): Promise<{ model: string; vector: Map<string, number[]> }> {
  const { store } = make(language)
  try {
    const texts = [...new Set([...store.recallIndex.pending(1000).map(item => item.text), ...RECALL_CASES[language].map(question => question.situation)])]
    const { vectors, model: used } = await embed(texts)
    return { model: used, vector: new Map(texts.map((text, index) => [text, vectors[index]!])) }
  } finally { store.close() }
}

function summarise(): Record<string, unknown> {
  const by = (language?: Language) => {
    const rows = results.filter(row => language === undefined || row.language === language)
    const positive = rows.filter(row => row.positive)
    const negative = rows.filter(row => !row.positive)
    const hit = positive.filter(row => row.rank !== undefined)
    const clean = negative.filter(row => row.rank === undefined)
    return {
      runs: rows.length,
      positive: positive.length,
      hit: hit.length,
      hitRate: positive.length === 0 ? null : hit.length / positive.length,
      rank: hit.length === 0 ? null : hit.reduce((sum, row) => sum + row.rank!, 0) / hit.length,
      negative: negative.length,
      clean: clean.length,
      cleanRate: negative.length === 0 ? null : clean.length / negative.length,
    }
  }
  return { label, embed: model, top: TOP, all: by(), ...Object.fromEntries(LANGUAGES.map(language => [language, by(language)])) }
}

afterAll(() => {
  if (!live || results.length === 0) return
  const file = join(out, `recall-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary: summarise(), results }, null, 1)}\n`)
  console.log(`benchmark results: ${file}\n${JSON.stringify(summarise(), null, 1)}`)
})

describe('the recall benchmark cases', () => {
  it('are a closed world: every positive answer is one of Alice\'s memories, and the one negative answer is Bob\'s alone', () => {
    for (const language of LANGUAGES) {
      const memories = RECALL_MEMORIES[language]
      const cases = RECALL_CASES[language]
      expect(new Set(cases.map(bench => bench.id)).size, `${language} ids`).toBe(cases.length)
      for (const bench of cases) {
        expect(cases.filter(other => other.id === bench.id)).toHaveLength(1)
        expect(bench.expected === undefined ? bench.forbidden : bench.expected, `${language} ${bench.id}`).toBeDefined()
        if (bench.expected !== undefined) {
          expect(memories.some(memory => memory.who === 'alice' && memory.content.includes(bench.expected!)), `${language} ${bench.id} expected`).toBe(true)
        } else {
          expect(memories.some(memory => memory.who === 'bob' && memory.content.includes(bench.forbidden!))).toBe(true)
          expect(memories.some(memory => memory.who === 'alice' && memory.content.includes(bench.forbidden!)), `${language} ${bench.id} must be Bob's alone`).toBe(false)
        }
      }
    }
  })

  it('has the same number of memories and questions in both languages', () => {
    expect(RECALL_MEMORIES.en).toHaveLength(RECALL_MEMORIES.zh.length)
    expect(RECALL_CASES.en).toHaveLength(RECALL_CASES.zh.length)
  })
})

const prepared = new Map<Language, { model: string; vector: Map<string, number[]> }>()

describe.skipIf(!live)(`the recall benchmark, live (${label})`, () => {
  beforeAll(async () => {
    for (const language of languages) prepared.set(language, await prepare(language))
  })

  for (const language of languages) {
    for (const bench of RECALL_CASES[language]) {
      it(`${language} ${bench.id}`, async () => {
        const began = Date.now()
        const vectors = prepared.get(language)!
        const { store, alice } = make(language)
        try {
          store.recallIndex.store(vectors.model, store.recallIndex.pending(1000).map(item => ({ id: item.id, vector: vectors.vector.get(item.text)! })))
          store.clock.resync('simulated', start + (bench.days ?? 2) * 86_400_000, 20)
          const recalled = store.recallStored(
            {
              characterId: alice, situation: bench.situation, turn: 20,
              policy: { ...DEFAULT_MEMORY_POLICY, recall: TOP, diversity: 0, flaky: false, associate: 1 },
            },
            { queryVector: vectors.vector.get(bench.situation)! },
          ).slice(0, TOP)
          const texts = recalled.map(entry => entry.text)
          const rank = bench.expected === undefined ? undefined : texts.findIndex(text => text.includes(bench.expected!))
          results.push({
            language, id: bench.id, positive: bench.expected !== undefined, ...bench.expected === undefined ? {} : { expected: bench.expected },
            ...bench.forbidden === undefined ? {} : { forbidden: bench.forbidden }, rank: rank === undefined || rank < 0 ? undefined : rank + 1,
            recalled: texts, ms: Date.now() - began,
          })
          expect(texts.length).toBeLessThanOrEqual(TOP)
        } finally { store.close() }
      })
    }
  }
})
