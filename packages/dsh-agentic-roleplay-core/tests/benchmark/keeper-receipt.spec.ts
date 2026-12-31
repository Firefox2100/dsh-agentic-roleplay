import { consolidationPrompt } from '../../src/host/authoring/author-agent.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { afterAll, describe, expect, it } from 'vitest'
import { describePrompt, keeperTools, keeperVerificationProblem, type KeeperProgress } from '../../src/host/orchestration/committer.ts'
import { stageKeeper } from '../../src/host/orchestration/keeper-stage.ts'
import { CLAIMS_CASES } from './claims-cases.ts'
import { jobOf } from './claims.ts'
import { liveContext, newCounters } from './live.ts'

const expected = 'Mara put a blue envelope on the table.'
const cases = ['accurate', 'wrong-object', 'wrong-witness'] as const
type Fixture = (typeof cases)[number]
type Answer = { action: 'read' | 'accept' | 'reject'; checked_revision?: string }
type Decide = (observation: unknown, readAllowed: boolean) => Promise<Answer>

async function replay(fixture: Fixture, receipt: boolean, decide: Decide) {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const stage = stageKeeper(job)
    try {
      const progress: KeeperProgress = { edits: 0, unchecked: false, needsFullRead: false }
      const tools = keeperTools(stage.job, job.store.settings().memory, progress)
      const write = tools.find(tool => tool.name === 'edit_records')!
      const read = tools.find(tool => tool.name === 'read_records')!
      const exec = { agent: { session: { id: job.chat } } } as never
      const { turn, round } = job.rounds[0]!
      const text = fixture === 'wrong-object' ? 'Mara put a red book on the table.' : expected
      const witnesses = fixture === 'wrong-witness' ? ['mara', 'pavel'] : ['mara']
      const written = await write.execute({
        turn,
        events: [{ turn, round, text, importance: 3, involves: ['mara'], perceived_by: witnesses.map(character => ({ character, mode: 'witnessed' })) }],
        ...(receipt ? { read_back: true } : {}),
      }, exec)
      let answer = await decide(written, true)
      const readCalls = answer.action === 'read' ? 1 : 0
      if (readCalls > 0) answer = await decide(await read.execute({}, exec), false)
      const confirmed = keeperVerificationProblem(progress, answer.checked_revision) === undefined
      const accepted = answer.action === 'accept' && confirmed
      if (accepted) session.transaction(() => { stage.publish() })
      const event = session.events.list({ turn, round }).find(entry => entry.text === text)
      const correct = fixture === 'accurate'
        ? accepted && event !== undefined && session.events.perceptionsOf(event.id).map(entry => session.characters.get(entry.characterId)?.sourceId).join() === 'mara'
        : answer.action === 'reject' && event === undefined
      return { correct, accepted, finalAction: answer.action, readCalls }
    } finally { stage.close() }
  } finally { session.close() }
}

it('checks both paths against published state and refuses a confirmation from a different revision', async () => {
  const decide: Decide = async (value) => {
    const found = value as { checked_revision?: string; events?: { text: string; perceived_by: { character: string }[] }[] }
    if (found.events === undefined) return { action: 'read' }
    const event = found.events.find(entry => entry.text === expected)
    if (event?.perceived_by.map(entry => entry.character).join() !== 'mara') return { action: 'reject' }
    return { action: 'accept', ...(found.checked_revision === undefined ? {} : { checked_revision: found.checked_revision }) }
  }
  for (const fixture of cases) {
    expect(await replay(fixture, false, decide)).toMatchObject({ correct: true, readCalls: 1 })
    expect(await replay(fixture, true, decide)).toMatchObject({ correct: true, readCalls: 0 })
  }
  expect(await replay('accurate', true, async () => ({ action: 'accept', checked_revision: 'stale' }))).toMatchObject({ accepted: false, correct: false })
})

it('keeps verification pending across a filtered read until the due records are read', async () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const progress: KeeperProgress = { edits: 1, unchecked: true, needsFullRead: true }
    const read = keeperTools(job, { ...job.store.settings().memory, verify: true }, progress).find(tool => tool.name === 'read_records')!
    const exec = { agent: { session: { id: job.chat } } } as never
    const filtered = { sections: ['events'] }
    await read.execute(filtered, exec)
    expect(keeperVerificationProblem(progress, 'stale')).toBeDefined()
    expect(progress.needsFullRead).toBe(true)
    await read.execute({}, exec)
    expect(keeperVerificationProblem(progress, undefined)).toBeUndefined()
    await read.execute(filtered, exec)
    expect(keeperVerificationProblem(progress, undefined)).toBeUndefined()
  } finally { session.close() }
})

it('invalidates a previously issued receipt as soon as a later edit succeeds', async () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const progress: KeeperProgress = { edits: 0, unchecked: false, needsFullRead: false }
    const write = keeperTools(job, job.store.settings().memory, progress).find(tool => tool.name === 'edit_records')!
    const exec = { agent: { session: { id: job.chat } } } as never
    const { turn, round } = job.rounds[0]!
    const first = await write.execute({ turn, read_back: true, events: [{ turn, round, text: expected, importance: 3 }] }, exec) as { event_ids: number[]; checked_revision: string }
    expect(keeperVerificationProblem(progress, first.checked_revision)).toBeUndefined()
    const next = await write.execute({ turn, read_back: true, event_edits: [{ id: first.event_ids[0], importance: 4 }] }, exec) as { checked_revision: string }
    expect(keeperVerificationProblem(progress, first.checked_revision)).toContain('latest edit receipt')
    expect(keeperVerificationProblem(progress, next.checked_revision)).toBeUndefined()
  } finally { session.close() }
})

it('does not accept narrowed knowledge as the full keeper verification read', async () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const progress: KeeperProgress = { edits: 1, unchecked: true, needsFullRead: true }
    const read = keeperTools(job, job.store.settings().memory, progress).find(tool => tool.name === 'read_records')!
    const exec = { agent: { session: { id: job.chat } } } as never
    await read.execute({ knowledge_character: 'mara' } as never, exec)
    expect(progress.needsFullRead).toBe(true)
    await read.execute({ knowledge_offset: 200 } as never, exec)
    expect(progress.needsFullRead).toBe(true)
    await read.execute({} as never, exec)
    expect(keeperVerificationProblem(progress, undefined)).toBeUndefined()
  } finally { session.close() }
})

const rows: Record<string, number | string | boolean>[] = []
const repeat = Number(process.env['BENCH_REPEAT'] ?? '3')
const label = process.env['BENCH_LABEL'] ?? 'keeper-receipt'
const llm = {
  url: process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1',
  model: process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic',
  temperature: Number(process.env['BENCH_TEMPERATURE'] ?? '0.2'),
  reasoning: process.env['BENCH_REASONING'] ?? 'off',
}

describe.skipIf(process.env['BENCH_LIVE'] !== '1')('keeper receipt verification on LocalAI', () => {
  if (!Number.isSafeInteger(repeat) || repeat < 1) throw new Error('BENCH_REPEAT must be a positive integer')
  afterAll(() => {
    const directory = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, `keeper-receipt-${label}.json`), JSON.stringify({ model: llm.model, repeat, rows }, null, 2))
  })
  for (let sample = 0; sample < repeat; sample++) for (const fixture of cases) for (const receipt of sample % 2 === 0 ? [false, true] : [true, false]) {
    it(`${fixture}, ${receipt ? 'receipt' : 'separate read'}, sample ${sample + 1}`, async () => {
      const counters = newCounters()
      const live = liveContext({ llm, concurrency: 1 }, 'en', counters)
      const result = await replay(fixture, receipt, async (observation, readAllowed) => {
        const actions: Answer['action'][] = readAllowed ? ['read', 'accept', 'reject'] : ['accept', 'reject']
        const schema: ObjectJsonSchema = {
          type: 'object', additionalProperties: false, required: ['action'],
          properties: { action: { type: 'string', enum: actions }, checked_revision: { type: 'string' } },
        }
        return await live.run<Answer>({
          persona: 'You verify staged records before publication. Accept only if the stored event and its witnesses match the source. Request a read if the observation does not show the stored events. Reject a wrong event or witness. When accepting a receipt, repeat its checked_revision exactly.',
          prompt: `Source: ${expected} Mara alone witnessed it. The rest of this round is outside this specific verification.\nCurrent observation: ${JSON.stringify(observation)}`,
          result: schema, maxTokens: 1000,
          check: answer => actions.includes(answer?.action) ? undefined : 'Choose one of the allowed actions.',
        })
      })
      rows.push({ fixture, sample, arm: receipt ? 'receipt' : 'read', ...result, calls: counters.llmCalls, inputTokens: counters.inputTokens, outputTokens: counters.outputTokens, ms: counters.llmMs })
      expect(result.readCalls).toBeLessThanOrEqual(1)
    }, 180_000)
  }
})

it('checks for missing player speech only in onstage rounds with prefilled reactions', () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const round = { ...job.rounds[0]!, entries: job.rounds[0]!.entries.filter(entry => !entry.player) }
    const prompt = (offstage: boolean) => describePrompt({ ...job, rounds: [offstage ? { ...round, offstage: true } : round] }, job.store.settings().memory)
    expect(prompt(false)).toContain('preserving exact names and relationships')
    expect(prompt(true)).not.toContain('missing player statement')
  } finally { session.close() }
})

it('separates pre-play creation from the first valid authoring edit', () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    expect(consolidationPrompt({ ...job, turn: 0 })).toContain('Use turn: 1 for edit_world')
    expect(consolidationPrompt({ ...job, turn: 3 })).toContain('It is turn 3.')
  } finally { session.close() }
})

it('returns all valid round choices without guessing or writing an invalid event', async () => {
  const { job, session } = jobOf(CLAIMS_CASES.find(entry => entry.id === 'plain-fact')!, 'en', 'pass')
  try {
    const progress: KeeperProgress = { edits: 0, unchecked: false, needsFullRead: false }
    const rounds = [1, 2].map(round => ({ ...job.rounds[0]!, turn: 8, round }))
    const write = keeperTools({ ...job, rounds }, job.store.settings().memory, progress).find(tool => tool.name === 'edit_records')!
    const submit = async (round: number) => write.execute({ turn: 8, events: [{ turn: 8, round, text: expected, importance: 3 }] }, { agent: { session: { id: job.chat } } } as never)
    await expect(submit(8)).rejects.toThrow('[{"turn":8,"round":1},{"turn":8,"round":2}]')
    expect(progress.edits).toBe(0)
    await submit(2)
    expect(progress.edits).toBe(1)
  } finally { session.close() }
})
