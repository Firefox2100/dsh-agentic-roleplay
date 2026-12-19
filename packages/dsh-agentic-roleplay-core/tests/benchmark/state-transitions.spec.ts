import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createSessionStore } from '@dsh-agentic-roleplay/state'
import { shippedText } from '../../src/host/prompts/library.ts'
import { LANGUAGES, pick, type Language } from './language.ts'
import { liveDecisionService, liveStructured, newCounters, type LiveOptions } from './live.ts'
import { openTrace, traceFolder } from './trace.ts'
import { alertWord, castName, startValue, VARIABLE_CASES, variableDefinitions, type AlertWord } from './variable-cases.ts'

// BENCH_LIVE=1 enables the paired run. BENCH_REPEAT rotates the prompt order on alternating repeats.
type Form = 'generic' | 'transition'
type Model = 'qwen' | 'kev'
type Probe = { subject: 'arthur' | 'clara' | 'dov' | 'world'; variable: 'injured' | 'alert' | 'fatigue' | 'coins'; proposed: boolean | number | AlertWord; changes: boolean }

// The transition arm names a plausible target even for negative cases. Neither arm receives the answer.
const CALIBRATION: Record<string, readonly Probe[]> = {
  bandage: [
    { subject: 'arthur', variable: 'injured', proposed: false, changes: true },
    { subject: 'clara', variable: 'injured', proposed: true, changes: false },
  ],
  'already-injured': [{ subject: 'arthur', variable: 'injured', proposed: false, changes: false }],
  'knife-wound': [{ subject: 'arthur', variable: 'injured', proposed: true, changes: true }],
  'gates-barred': [{ subject: 'world', variable: 'alert', proposed: 'lockdown', changes: true }],
  'rumor-gates': [{ subject: 'world', variable: 'alert', proposed: 'lockdown', changes: false }],
  'haul-crates': [
    { subject: 'arthur', variable: 'fatigue', proposed: 4, changes: true },
    { subject: 'clara', variable: 'fatigue', proposed: 4, changes: false },
  ],
  'fight-and-riot': [
    { subject: 'arthur', variable: 'fatigue', proposed: 3, changes: false },
    { subject: 'dov', variable: 'fatigue', proposed: 3, changes: false },
  ],
  'pay-ferryman': [
    { subject: 'arthur', variable: 'coins', proposed: 25, changes: true },
    { subject: 'dov', variable: 'coins', proposed: 55, changes: true },
  ],
  'refused-payment': [
    { subject: 'arthur', variable: 'coins', proposed: 35, changes: false },
    { subject: 'clara', variable: 'coins', proposed: 45, changes: false },
  ],
}

// These stories were held out when choosing the candidate cutoffs.
const HOLDOUT: Record<string, readonly Probe[]> = {
  'night-sleep': [{ subject: 'arthur', variable: 'fatigue', proposed: 1, changes: true }],
  doze: [{ subject: 'arthur', variable: 'fatigue', proposed: 1, changes: false }],
  'sighted-sails': [{ subject: 'world', variable: 'alert', proposed: 'watchful', changes: true }],
  'pay-reward': [
    { subject: 'arthur', variable: 'coins', proposed: 70, changes: true },
    { subject: 'clara', variable: 'coins', proposed: 10, changes: true },
  ],
  haggle: [{ subject: 'arthur', variable: 'coins', proposed: 35, changes: false }],
  'blast-both': [
    { subject: 'arthur', variable: 'injured', proposed: true, changes: true },
    { subject: 'clara', variable: 'injured', proposed: true, changes: true },
  ],
  'old-scar': [{ subject: 'arthur', variable: 'injured', proposed: true, changes: false }],
  stroll: [{ subject: 'arthur', variable: 'fatigue', proposed: 5, changes: false }],
  'fatigue-at-cap': [{ subject: 'arthur', variable: 'fatigue', proposed: 9, changes: false }],
}
const cases = { ...CALIBRATION, ...HOLDOUT }

function questions(id: string, language: Language, form: Form) {
  const t = pick(language)
  const fixture = VARIABLE_CASES.find(candidate => candidate.id === id)!
  const defs = variableDefinitions(language)
  return Object.fromEntries(cases[id]!.map(probe => {
    const key = `${probe.variable}:${probe.subject}`
    const def = defs.find(candidate => candidate.key === probe.variable)!
    const subject = probe.subject === 'world' ? t('the story', '故事') : castName(probe.subject, language)
    const initial = fixture.start?.[key]
    const current = initial === undefined ? def.default : startValue(initial, language)
    const proposed = typeof probe.proposed === 'string' ? alertWord(language, probe.proposed) : probe.proposed
    const description = def.description ?? ''
    const rule = t(` Changes: ${def.update}`, ` 变化规则：${def.update}`)
    const instructions = form === 'generic'
      ? shippedText('roleplay/decide-variable', language, { subject, name: def.name, description, update: rule, value: String(current) })
      : t(
          `${subject}'s “${def.name}” is currently ${current}. ${description}${rule} Do the confirmed events of this turn justify setting this value to ${proposed}? Answer no if the rule is not met, the value should stay as it is, or the event concerned someone else. Plans and rumours are not confirmed events.`,
          `${subject}的「${def.name}」当前为 ${current}。${description}${rule} 本回合已经发生的事是否足以按规则把这个值改为 ${proposed}？条件未满足、数值应保持原样或事件发生在别人身上时，答否。计划和传言不等于已经发生的事。`,
        )
    return [key, { type: 'noul' as const, instructions }]
  }))
}

const live = process.env['BENCH_LIVE'] === '1'
const env = (name: string, fallback: string) => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'state-transitions')
const fixtureSet = env('BENCH_TRANSITION_SET', 'calibration')
const transfers = {
  'pay-ferryman': CALIBRATION['pay-ferryman']!,
  'pay-reward': HOLDOUT['pay-reward']!,
  'refused-payment': CALIBRATION['refused-payment']!,
}
if (live && !['calibration', 'holdout', 'transfers'].includes(fixtureSet)) throw new Error('BENCH_TRANSITION_SET must be calibration, holdout, or transfers')
const selected = fixtureSet === 'transfers' ? transfers : fixtureSet === 'holdout' ? HOLDOUT : CALIBRATION
const runTransfers = fixtureSet === 'transfers'
const runHybrid = process.env['BENCH_TRANSITION_HYBRID'] === '1'
const repeat = Number(env('BENCH_REPEAT', '1'))
if (live && (!Number.isSafeInteger(repeat) || repeat < 1)) throw new Error('BENCH_REPEAT must be a positive integer')
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const options: LiveOptions = {
  llm: { url: env('BENCH_LLM_URL', 'http://localhost:8081/v1'), model: env('BENCH_LLM_MODEL', 'qwen4-35b-a3b-heretic'), temperature: Number(env('BENCH_TEMPERATURE', '0.2')), reasoning: env('BENCH_REASONING', 'off') },
  decision: { url: env('BENCH_DECISION_URL', 'http://localhost:8081/v1'), model: env('BENCH_DECISION_MODEL', 'kev-9b'), mode: 'hybrid', confidence: 0.7 },
  concurrency: 1,
}
const threshold = 0.5

interface Trial {
  id: string
  language: Language
  repeat: number
  form: Form
  model: Model
  ms: number
  items: { key: string; expected: boolean; answer?: boolean; probability?: number }[]
}

const trials: Trial[] = []
const cutoffs = [{ no: 0.35, yes: 0.5 }, { no: 0.35, yes: 0.75 }]
type Cutoffs = (typeof cutoffs)[number]
const routed: (Trial & { cutoffs: Cutoffs; escalated: number })[] = []

function route(p: number | undefined, { no, yes }: Cutoffs): boolean | undefined {
  if (p === undefined) return undefined
  if (p <= no) return false
  if (p >= yes) return true
  return undefined
}

const settlementRows: {
  id: string; language: Language; repeat: number; policy: 'per-key' | 'linked'; escalated: number;
  answers: Trial['items']; balances: number[]; changed: number; expected: boolean;
}[] = []

/** The caller supplies the relation. Matching variable names alone do not make two edits a transfer. */
function groupedReview(items: Trial['items'], policy: Cutoffs): boolean {
  const answers = items.map(item => route(item.probability, policy))
  return answers.some(answer => answer === undefined) || new Set(answers).size > 1
}

function settleTransfer(id: keyof typeof transfers, language: Language, answers: Trial['items'], linked: boolean) {
  const probes = transfers[id]
  const session = createSessionStore(':memory:', { id: 'benchmark-transfer', name: id, world: { id: 'benchmark', name: 'Benchmark' } })
  try {
    for (const probe of probes) {
      if (probe.subject === 'world') throw new Error('transfer requires a character')
      session.characters.add({
        sourceId: probe.subject, name: castName(probe.subject, language), aliases: [], kind: 'person', tier: 'principal',
        role: 'npc', control: 'agent', summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] },
      })
    }
    session.variables.define(variableDefinitions(language).find(def => def.key === 'coins')!)
    const read = () => probes.map(probe => Number(session.variables.value('coins', 'character', session.characters.getBySourceId(probe.subject)!.id)))
    const before = read()
    const selected = probes.filter(probe => answers.find(item => item.key === `coins:${probe.subject}`)?.answer === true)
    const balanced = probes.reduce((sum, probe) => sum + Number(probe.proposed), 0) === before.reduce((sum, balance) => sum + balance, 0)
    if (selected.length > 0 && (!linked || (selected.length === probes.length && balanced))) {
      session.edit({ turn: 1, variableChanges: selected.map(probe => ({ variable: 'coins', subject: probe.subject, to: Number(probe.proposed) })) })
    }
    const balances = read()
    return { balances, changed: balances.filter((balance, index) => balance !== before[index]).length }
  } finally { session.close() }
}

async function qwenAnswers(state: object, asks: ReturnType<typeof questions>, language: Language, counters: ReturnType<typeof newCounters>): Promise<Record<string, unknown>> {
  const keys = Object.keys(asks)
  const raw = await liveStructured(options, counters)({
    persona: pick(language)('Answer each yes-or-no question using the given turn. Return a boolean for each key.', '根据给出的回合事实回答每个是非问题。为每个键返回布尔值。'),
    prompt: JSON.stringify({ state, questions: Object.fromEntries(Object.entries(asks).map(([key, ask]) => [key, ask.instructions])) }),
    result: { type: 'object', properties: Object.fromEntries(keys.map(key => [key, { type: 'boolean' }])), required: keys, additionalProperties: false },
  })
  return raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
}

function score(items: Trial['items']) {
  return {
    positives: items.filter(item => item.expected).length,
    negatives: items.filter(item => !item.expected).length,
    missedUpdates: items.filter(item => item.expected && item.answer === false).length,
    falseUpdates: items.filter(item => !item.expected && item.answer === true).length,
    missing: items.filter(item => item.answer === undefined).length,
  }
}

afterAll(() => {
  if (trials.length === 0) return
  const arms = (['qwen', 'kev'] as const).flatMap(model => (['generic', 'transition'] as const).map(form => {
    const rows = trials.filter(trial => trial.model === model && trial.form === form)
    return { model, form, requests: rows.length, ms: rows.reduce((total, row) => total + row.ms, 0), ...score(rows.flatMap(row => row.items)) }
  }))
  const hybrid = cutoffs.map(policy => {
    const rows = routed.filter(trial => trial.cutoffs === policy)
    return {
      cutoffs: policy, cases: rows.length,
      qwenRequests: rows.filter(trial => trial.escalated > 0).length,
      escalatedKeys: rows.reduce((sum, trial) => sum + trial.escalated, 0),
      qwenMs: rows.reduce((sum, trial) => sum + trial.ms, 0),
      ...score(rows.flatMap(row => row.items)),
    }
  })
  const settlement = (['per-key', 'linked'] as const).map(policy => {
    const rows = settlementRows.filter(row => row.policy === policy)
    return {
      policy, cases: rows.length,
      qwenRequests: rows.filter(row => row.escalated > 0).length,
      completedTransfers: rows.filter(row => row.expected && row.changed === 2).length,
      missedTransfers: rows.filter(row => row.expected && row.changed === 0).length,
      partialTransfers: rows.filter(row => row.changed === 1).length,
      falseTransfers: rows.filter(row => !row.expected && row.changed > 0).length,
    }
  })
  const file = join(out, `state-transitions-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ fixtureSet, arms, hybrid: runHybrid ? hybrid : undefined, routed, settlement: runTransfers ? settlement : undefined, settlementRows, threshold, models: { qwen: options.llm.model, kev: options.decision!.model }, trials }, null, 2))
  console.log(JSON.stringify(arms))
})

it('uses known gold labels and the same variable keys in both forms', () => {
  for (const id of Object.keys(cases)) {
    const fixture = VARIABLE_CASES.find(candidate => candidate.id === id)!
    for (const { variable, subject, changes } of cases[id]!) {
      expect(changes).toBe(`${variable}:${subject}` in fixture.expect)
    }
    for (const language of LANGUAGES) expect(Object.keys(questions(id, language, 'generic'))).toEqual(Object.keys(questions(id, language, 'transition')))
  }
})

it('keeps missing answers separate from false and missed updates', () => {
  expect(score([{ key: 'a', expected: true, answer: false }, { key: 'b', expected: false, answer: true }, { key: 'c', expected: false }]))
    .toEqual({ positives: 1, negatives: 2, missedUpdates: 1, falseUpdates: 1, missing: 1 })
})

it('treats the lower and upper cutoffs independently and includes their boundaries', () => {
  const [baseline, proposed] = cutoffs as [Cutoffs, Cutoffs]
  expect(route(0.35, proposed)).toBe(false)
  expect(route(0.75, proposed)).toBe(true)
  expect(route(0.6, baseline)).toBe(true)
  expect(route(0.6, proposed)).toBeUndefined()
  expect(route(undefined, proposed)).toBeUndefined()
})

it('applies both approved balances in SQLite and preserves both on a split decision', () => {
  const answers = [{ key: 'coins:arthur', expected: true, answer: true }, { key: 'coins:dov', expected: true, answer: false }]
  expect(settleTransfer('pay-ferryman', 'en', answers, false)).toEqual({ balances: [25, 40], changed: 1 })
  expect(settleTransfer('pay-ferryman', 'en', answers, true)).toEqual({ balances: [40, 40], changed: 0 })
  expect(settleTransfer('pay-ferryman', 'en', [answers[0]!, { ...answers[1]!, answer: true }], true)).toEqual({ balances: [25, 55], changed: 2 })
})

describe.skipIf(!live)('state transition questions against live models', () => {
  for (const language of LANGUAGES) for (const [index, id] of Object.keys(selected).entries()) for (let run = 1; run <= repeat; run += 1) {
    const forms: Form[] = (run + index) % 2 === 0 ? ['generic', 'transition'] : ['transition', 'generic']
    for (const model of ['qwen', 'kev'] as const) for (const form of forms) {
      it(`${language} ${id} ${run} ${model} ${form}`, async () => {
        const trace = openTrace(traceFolder(out, label), `${language}-${id}-${run}-${model}-${form}`, { id, label, language, run, options: { model, form, threshold } })
        const counters = newCounters(trace)
        const turn = VARIABLE_CASES.find(candidate => candidate.id === id)!.turn(language)
        const state = { happened: turn.deeds.join('\n'), narration: turn.narration, player_wrote: turn.input }
        const asks = questions(id, language, form)
        const started = performance.now()
        let probabilities: Record<string, number> = {}
        let raw: unknown
        if (model === 'kev') {
          const response = await liveDecisionService(options.decision!, counters).decide(state, asks)
          probabilities = Object.fromEntries(Object.entries(response.answers).filter(([, answer]) => Number.isFinite(answer.probability)).map(([key, answer]) => [key, answer.probability]))
          raw = Object.fromEntries(Object.entries(probabilities).map(([key, p]) => [key, p >= threshold]))
        } else {
          raw = await qwenAnswers(state, asks, language, counters)
        }
        const answers = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
        const items = cases[id]!.map(probe => {
          const key = `${probe.variable}:${probe.subject}`
          const answer = answers[key]
          const probability = probabilities[key]
          return { key, expected: probe.changes, ...typeof answer === 'boolean' ? { answer } : {}, ...probability === undefined ? {} : { probability } }
        })
        const trial = { id, language, repeat: run, form, model, ms: Math.round(performance.now() - started), items }
        trials.push(trial)
        trace.state('scored', trial)
        expect(score(items).missing).toBe(0)
      }, 600_000)
    }
  }
  it.skipIf(!runHybrid)('routes actual uncertain subsets to Qwen at the two independent cutoff pairs', async () => {
    const decisionRows = trials.filter(trial => trial.model === 'kev' && trial.form === 'transition')
    expect(decisionRows.length).toBe(Object.keys(selected).length * LANGUAGES.length * repeat)
    for (const [index, trial] of decisionRows.entries()) {
      const groups = index % 2 === 0 ? cutoffs : [...cutoffs].reverse()
      const turn = VARIABLE_CASES.find(candidate => candidate.id === trial.id)!.turn(trial.language)
      const state = { happened: turn.deeds.join('\n'), narration: turn.narration, player_wrote: turn.input }
      const asks = questions(trial.id, trial.language, trial.form)
      for (const policy of groups) {
        const uncertain = trial.items.filter(item => route(item.probability, policy) === undefined)
        const counters = newCounters()
        const answers = uncertain.length === 0 ? {} : await qwenAnswers(state, Object.fromEntries(uncertain.map(item => [item.key, asks[item.key]!])), trial.language, counters)
        const items = trial.items.map(({ answer: _direct, ...item }) => {
          const answer = route(item.probability, policy) ?? answers[item.key]
          return { ...item, ...typeof answer === 'boolean' ? { answer } : {} }
        })
        routed.push({ ...trial, items, cutoffs: policy, escalated: uncertain.length, ms: counters.llmMs })
      }
    }
    expect(score(routed.flatMap(trial => trial.items)).missing).toBe(0)
  }, 600_000)
  it.skipIf(!runTransfers)('compares per-key routing with grouped decisions and settlement', async () => {
    const decisionRows = trials.filter(trial => trial.model === 'kev' && trial.form === 'transition')
    expect(decisionRows.length).toBe(Object.keys(transfers).length * LANGUAGES.length * repeat)
    const policy = cutoffs[1]!
    for (const [index, trial] of decisionRows.entries()) {
      const id = trial.id as keyof typeof transfers
      const turn = VARIABLE_CASES.find(candidate => candidate.id === id)!.turn(trial.language)
      const state = { happened: turn.deeds.join('\n'), narration: turn.narration, player_wrote: turn.input }
      const asks = questions(id, trial.language, trial.form)
      for (const linked of index % 2 === 0 ? [false, true] : [true, false]) {
        const review = linked && groupedReview(trial.items, policy)
          ? trial.items
          : trial.items.filter(item => route(item.probability, policy) === undefined)
        const trace = openTrace(traceFolder(out, label), `settlement-${trial.language}-${id}-${trial.repeat}-${linked ? 'linked' : 'per-key'}`, { id, label, language: trial.language, run: trial.repeat })
        const overrides = review.length === 0 ? {} : await qwenAnswers(state, Object.fromEntries(review.map(item => [item.key, asks[item.key]!])), trial.language, newCounters(trace))
        const answers = trial.items.map(({ answer: _direct, ...item }) => {
          const answer = review.some(candidate => candidate.key === item.key) ? overrides[item.key] : route(item.probability, policy)
          return { ...item, ...typeof answer === 'boolean' ? { answer } : {} }
        })
        const settlement = settleTransfer(id, trial.language, answers, linked)
        const result = { id, language: trial.language, repeat: trial.repeat, policy: linked ? 'linked' as const : 'per-key' as const, escalated: review.length, answers, ...settlement, expected: trial.items.every(item => item.expected) }
        settlementRows.push(result)
        trace.state('settlement', result)
        expect(score(answers).missing).toBe(0)
      }
    }
  }, 600_000)
})
