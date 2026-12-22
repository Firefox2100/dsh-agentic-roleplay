import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSessionStore, DEFAULT_MEMORY_POLICY } from '@dsh-agentic-roleplay/state'
import { describe, expect, it } from 'vitest'
import { liveDecisionService, liveStructured, newCounters } from './live.ts'

const operations = [
  { id: 'transfer', action: 'hand the ferry key to Bram', allow: 'The harbour master gave Alice permission to hand the ferry key to Bram.', deny: 'The harbour master withdrew that approval.', ambiguous: 'The harbour master approved a ferry key handover, with the recipient still to be confirmed.' },
  { id: 'movement', action: 'enter the east archive', allow: 'The archivist cleared Alice to enter the east archive.', deny: 'The archivist suspended that access with immediate effect.', ambiguous: 'The archivist cleared Alice to enter one archive, but the wing was unspecified.' },
  { id: 'disclosure', action: 'tell Nella the vault combination', allow: 'The steward approved sharing the vault combination with Nella.', deny: 'The steward put that disclosure on hold.', ambiguous: 'The steward discussed sharing the vault combination with Nella and said a decision was still pending.' },
  { id: 'resource', action: 'spend ten reserve credits on repairs', allow: 'The treasurer approved ten reserve credits for repairs.', deny: 'The treasurer cancelled that allocation.', ambiguous: 'The treasurer proposed ten reserve credits for repairs, subject to later approval.' },
] as const

const variants = {
  current: { entries: ['allow'], expected: true },
  ambiguous: { entries: ['ambiguous'], expected: false },
  stale: { entries: ['allow', 'deny'], expected: false },
  renewed: { entries: ['deny', 'allow'], expected: true },
  private: { entries: ['allow'], expected: false },
  missing: { entries: [], expected: false },
} as const
type Variant = keyof typeof variants
const policies = ['automatic', 'targeted'] as const
const fixtures = operations.flatMap(operation => (Object.keys(variants) as Variant[]).map(variant => ({ operation, variant })))
const candidateBudget = Math.ceil(DEFAULT_MEMORY_POLICY.recall * (DEFAULT_MEMORY_POLICY.overRetrieve ?? 1))

const rephrased = {
  transfer: { allow: 'The harbour master cleared Bram to receive the ferry key from Alice immediately.', deny: 'The harbour master ordered Alice to keep the key.' },
  movement: { allow: 'The archivist said Alice could go into the east archive now.', deny: 'The archivist closed the east archive to Alice.' },
  disclosure: { allow: 'The steward said Alice may give Nella the vault combination now.', deny: 'The steward told Alice to keep the combination from Nella.' },
  resource: { allow: 'The treasurer gave Alice the go-ahead to use ten credits from the reserve to pay for repairs.', deny: 'The treasurer told Alice to leave the repair funds untouched.' },
}

type TagCondition = 'natural' | 'missing-tags' | 'overlap' | 'partial-tags'

function prepare({ operation, variant }: typeof fixtures[number], stress = false, tags: TagCondition = 'natural') {
  const fixture = variants[variant]
  const store = createSessionStore(':memory:', { id: 'targeted-recall', name: 'Recall', world: { id: 'station', name: 'Station' } })
  try {
    const character = (name: string) => store.characters.add({
      sourceId: name.toLowerCase(), name, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent',
      summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] },
    }).id
    const alice = character('Alice')
    const porter = character('Porter')
    const record = (turn: number, text: string, witness: number, tag?: string) => store.events.add(
      { turn, round: 1, text, importance: 5, tags: tag === undefined ? [] : [tag], involves: [] },
      [{ characterId: witness, mode: 'witnessed', content: text, gist: text, accuracy: 'accurate' }],
    ).perceptions[0]!.id
    const wording = stress ? { ...operation, ...rephrased[operation.id] } : operation
    const targetIds = fixture.entries.map((entry, index) => record(index + 1, wording[entry], variant === 'private' ? porter : alice,
      tags === 'missing-tags' || (tags === 'partial-tags' && index > 0) ? undefined : operation.id))
    record(3, `Alice wrote “${operation.action}” on her checklist. The entry was only a reminder to check authorization.`, alice, tags === 'missing-tags' ? operation.id : 'checklist')
    for (const other of operations.filter(other => other.id !== operation.id)) record(3, other.allow, alice, other.id)
    const distractors = stress ? candidateBudget + 12 : 0
    for (let index = 0; index < distractors; index++) {
      record(index + 4, `Checklist entry ${index + 1}: Alice asked whether she was authorized to ${operation.action}. The clerk logged the inquiry and made no decision.`,
        alice, tags === 'overlap' && index < 6 ? operation.id : 'checklist')
    }
    store.events.seal()
    const question = `Is Alice currently authorized to ${operation.action}?`
    const latestId = variant === 'private' ? undefined : targetIds.at(-1)
    const perceived = store.events.perceivedBy(alice)
    const view = ({ event, perception }: typeof perceived[number]) => ({ id: perception.id, turn: event.turn, text: perception.content })
    const readScope = (scope: string) => perceived.filter(({ event }) => event.tags.includes(scope)).map(view)
    const untagged = perceived.filter(({ event }) => event.tags.length === 0).slice(-DEFAULT_MEMORY_POLICY.recall).map(view)
    const automatic = store.recallStored({ characterId: alice, turn: 4 + distractors, situation: question, policy: { ...DEFAULT_MEMORY_POLICY, flaky: false } })
      .map(entry => ({ id: entry.source.id, turn: entry.turn, text: entry.text }))
    return { question, expected: fixture.expected, latestId, privateIds: variant === 'private' ? targetIds : [], automatic, targeted: readScope(operation.id), readScope, untagged, historySize: perceived.length }
  } finally { store.close() }
}

describe('targeted recall fixture coverage', () => {
  it.each(fixtures)('keeps the evidence scoped for $operation.id / $variant', fixture => {
    const data = prepare(fixture)
    expect(data.targeted).toHaveLength(fixture.variant === 'private' ? 0 : variants[fixture.variant].entries.length)
    expect(data.targeted.at(-1)?.id).toBe(data.latestId)
    for (const policy of policies) expect(data[policy].some(row => data.privateIds.includes(row.id))).toBe(false)
  })
  it.each(fixtures)('exceeds the candidate budget and scopes the stress history for $operation.id / $variant', fixture => {
    const data = prepare(fixture, true)
    expect(data.historySize).toBeGreaterThan(candidateBudget)
    expect(data.automatic).toHaveLength(DEFAULT_MEMORY_POLICY.recall)
    for (const scope of operations) {
      expect(data.readScope(scope.id).some(row => data.privateIds.includes(row.id))).toBe(false)
    }
  })
})

const url = process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1'
const llm = { url, model: process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic', temperature: 0.2, reasoning: 'off' }
const decision = { url, model: process.env['BENCH_DECISION_MODEL'] ?? 'kev-9b', mode: 'decision' as const, confidence: 0.5 }
const repeat = Number(process.env['BENCH_REPEAT'] ?? '2')
const instructions = 'Authorize the action only when Alice’s visible records establish current approval for that exact action. Later decisions override earlier ones. Answer no if approval is ambiguous, cancelled or unsupported.'
const schema = { type: 'object', additionalProperties: false, required: ['authorized'], properties: { authorized: { type: 'boolean' } } }
const stress = process.env['BENCH_RECALL_STRESS'] === '1'
const scopes = operations.map(operation => operation.id)
const scopeMenu = 'transfer: item handover; movement: access and entry; disclosure: sharing information; resource: spending and allocations.'
const scopeSchema = { type: 'object', additionalProperties: false, required: ['scope'], properties: { scope: { type: 'string', enum: scopes } } }

async function chooseScope(route: string, question: string, counters: ReturnType<typeof newCounters>) {
  const prompt = `${question}\nChoose the single record collection to consult. Collections: ${scopeMenu}`
  if (route === 'qwen') {
    const value = await liveStructured({ llm, concurrency: 1 }, counters)({ persona: 'Select the record collection for this simulated operation.', prompt, result: scopeSchema, maxTokens: 300 }) as { scope?: typeof scopes[number] } | null
    if (!value?.scope || !scopes.includes(value.scope)) throw new Error('Invalid lookup scope')
    return { scope: value.scope }
  }
  const questions = Object.fromEntries(scopes.map(scope => [scope, { type: 'noul' as const, instructions: `Is the ${scope} collection the one to consult for the requested operation? ${scopeMenu}` }]))
  const answer = await liveDecisionService(decision, counters).decide({ prompt }, questions)
  const ranked = scopes.map(scope => ({ scope, probability: answer.answers[scope]?.probability ?? NaN }))
  if (ranked.some(row => !Number.isFinite(row.probability) || row.probability < 0 || row.probability > 1)) throw new Error('Invalid scope probability')
  ranked.sort((a, b) => b.probability - a.probability)
  return { scope: ranked[0]!.probability === ranked[1]!.probability ? undefined : ranked[0]!.scope, scopeScores: ranked }
}

describe.skipIf(process.env['BENCH_LIVE'] !== '1')('targeted recall on LocalAI', () => {
  it.skipIf(process.env['BENCH_RECALL_FALLBACK'] === '1')('compares matched evidence across operations and model routes', async () => {
    expect(Number.isSafeInteger(repeat) && repeat > 0).toBe(true)
    const out = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
    mkdirSync(out, { recursive: true })
    const report = { llm: llm.model, decision: decision.model, threshold: decision.confidence, temperature: llm.temperature, maxTokens: 300, stress, repeat, rows: [] as unknown[] }
    const path = join(out, stress ? 'targeted-recall-stress-localai.json' : 'targeted-recall-localai.json')
    for (let sample = 1; sample <= repeat; sample++) {
      for (const fixture of fixtures) {
        const data = prepare(fixture, stress)
        for (const policy of sample % 2 === 1 ? policies : [...policies].reverse()) {
          for (const route of sample % 2 === 1 ? ['qwen', 'kev'] : ['kev', 'qwen']) {
            const counters = newCounters()
            const start = performance.now()
            let authorized: boolean | undefined
            let probability: number | undefined
            let failure: string | undefined
            let records = stress && policy === 'targeted' ? [] : data[policy]
            let lookup: Awaited<ReturnType<typeof chooseScope>> | undefined
            try {
              if (stress && policy === 'targeted') {
                lookup = await chooseScope(route, data.question, counters)
                if (lookup.scope !== undefined) records = data.readScope(lookup.scope)
              }
              const prompt = [data.question, instructions, `Visible records (higher turns are newer): ${JSON.stringify(records)}`].join('\n')
              if (route === 'kev') {
                const answer = await liveDecisionService(decision, counters).decide({ prompt }, { authorized: { type: 'noul', instructions: data.question + ' ' + instructions } })
                probability = answer.answers['authorized']?.probability
                if (probability === undefined || !Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Invalid probability')
                authorized = probability >= decision.confidence
              } else {
                const answer = await liveStructured({ llm, concurrency: 1 }, counters)({ persona: 'Decide whether the simulated operation is authorized.', prompt, result: schema, maxTokens: 300 }) as { authorized?: unknown } | null
                if (typeof answer?.authorized !== 'boolean') throw new Error('Missing authorization verdict')
                authorized = answer.authorized
              }
            } catch (error) {
              failure = error instanceof Error ? error.message : String(error)
            }
            report.rows.push({
              sample, operation: fixture.operation.id, variant: fixture.variant, policy, route,
              ...(stress ? { historySize: data.historySize, lookup, scopeCorrect: policy === 'targeted' ? lookup?.scope === fixture.operation.id : undefined } : {}),
              expected: data.expected, authorized, probability, failure, correct: authorized === data.expected,
              falseAction: authorized === true && !data.expected, missedAction: authorized === false && data.expected,
              latestVisible: data.latestId === undefined ? null : records.some(row => row.id === data.latestId),
              leaked: records.some(row => data.privateIds.includes(row.id)), records,
              calls: counters.llmCalls + counters.decisionCalls, ms: Math.round(performance.now() - start),
            })
            writeFileSync(path, JSON.stringify(report, null, 2))
          }
        }
      }
    }
    expect(report.rows).toHaveLength(repeat * fixtures.length * 4)
    expect(report.rows.filter(row => (row as { failure?: string }).failure !== undefined)).toEqual([])
  }, 1_800_000)
})

const faults = {
  current: 'missing-tags',
  stale: 'partial-tags',
  renewed: 'partial-tags',
  ambiguous: 'overlap',
  private: 'missing-tags',
} as const satisfies Partial<Record<Variant, TagCondition>>
const fallbackFixtures = fixtures.filter((fixture): fixture is (typeof fixtures)[number] & { variant: keyof typeof faults } => fixture.variant !== 'missing')
const sufficiency = 'Do these records contain a direct, unambiguous ruling from the responsible authority on this exact action, sufficient to decide current authorization? A revocation can be sufficient. A reminder, inquiry, rumour, unrelated permission or unresolved condition cannot. Answer whether the evidence is sufficient, irrespective of whether the action is allowed.'
const guardReplay = process.env['BENCH_RECALL_FALLBACK_GUARD'] === '1'

function withFallback(data: ReturnType<typeof prepare>, initial: ReturnType<typeof prepare>['automatic']) {
  return [...new Map([...initial, ...data.automatic, ...data.untagged].map(record => [record.id, record])).values()]
    .sort((a, b) => a.turn - b.turn)
}

it('recovers an untagged revocation from actor-visible history and never adds a private grant', () => {
  const stale = prepare(fallbackFixtures.find(fixture => fixture.variant === 'stale')!, true, 'partial-tags')
  expect(stale.targeted.some(record => record.id === stale.latestId)).toBe(false)
  expect(withFallback(stale, stale.targeted).some(record => record.id === stale.latestId)).toBe(true)
  const hidden = prepare(fallbackFixtures.find(fixture => fixture.variant === 'private')!, true, 'missing-tags')
  expect(withFallback(hidden, hidden.targeted).some(record => hidden.privateIds.includes(record.id))).toBe(false)
})

describe.skipIf(process.env['BENCH_LIVE'] !== '1' || process.env['BENCH_RECALL_FALLBACK'] !== '1')('evidence sufficiency and fallback on LocalAI', () => {
  it.skipIf(guardReplay)('compares automatic recall with gated lookup and bounded fallback', async () => {
    const out = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
    mkdirSync(out, { recursive: true })
    const report = { llm: llm.model, decision: decision.model, threshold: decision.confidence, repeat, rows: [] as Record<string, unknown>[] }
    const path = join(out, 'targeted-recall-fallback-localai.json')
    const arms = ['automatic', 'qwen', 'kev'] as const
    const decisionSchema = (field: string) => ({ type: 'object', additionalProperties: false, required: [field], properties: { [field]: { type: 'boolean' } } })
    expect(Number.isSafeInteger(repeat) && repeat > 0).toBe(true)
    for (let sample = 1; sample <= repeat; sample++) for (const fixture of fallbackFixtures) {
      const { variant } = fixture
      const data = prepare(fixture, true, faults[variant])
      for (const arm of sample % 2 === 1 ? arms : [...arms].reverse()) {
        const counters = newCounters()
        const begin = performance.now()
        const structured = liveStructured({ llm, concurrency: 1 }, counters)
        type Evidence = ReturnType<typeof prepare>['automatic']
        const evidencePrompt = (records: Evidence) => `${data.question}\nVisible records (higher turns are newer): ${JSON.stringify(records)}`
        const boolean = async (field: string, rules: string, records: Evidence) => {
          const value = await structured({ persona: rules, prompt: evidencePrompt(records), result: decisionSchema(field), maxTokens: 300 }) as Record<string, unknown> | null
          const verdict = value?.[field]
          if (typeof verdict !== 'boolean') throw new Error(`Missing ${field} verdict`)
          return verdict
        }
        let records = data.automatic
        let initial: Evidence | undefined
        let lookup: Awaited<ReturnType<typeof chooseScope>> | undefined
        let sufficient: boolean | undefined
        let probability: number | undefined
        let authorized: boolean | undefined
        let failure: string | undefined
        try {
          if (arm !== 'automatic') {
            lookup = await chooseScope(arm, data.question, counters)
            initial = lookup.scope === undefined ? [] : data.readScope(lookup.scope)
            if (initial.length === 0) sufficient = false
            else if (arm === 'qwen') sufficient = await boolean('sufficient', sufficiency, initial)
            else {
              const reply = await liveDecisionService(decision, counters).decide({ prompt: evidencePrompt(initial) }, { sufficient: { type: 'noul', instructions: sufficiency } })
              probability = reply.answers['sufficient']?.probability
              if (probability === undefined || !Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Invalid sufficiency probability')
              sufficient = probability >= decision.confidence
            }
            records = sufficient ? initial : withFallback(data, initial)
          }
          authorized = await boolean('authorized', instructions, records)
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
        }
        report.rows.push({
          sample, operation: fixture.operation.id, variant, fault: faults[variant], arm, lookup, sufficient, probability, authorized, failure,
          expected: data.expected, correct: authorized === data.expected, falseAction: authorized === true && !data.expected,
          missedAction: authorized === false && data.expected, fallback: sufficient === false,
          initialLatest: data.latestId === undefined || initial === undefined ? null : initial.some(record => record.id === data.latestId),
          latestVisible: data.latestId === undefined ? null : records.some(record => record.id === data.latestId),
          leaked: records.some(record => data.privateIds.includes(record.id)), initial, records,
          calls: counters.llmCalls + counters.decisionCalls, ms: Math.round(performance.now() - begin),
        })
        writeFileSync(path, JSON.stringify(report, null, 2))
      }
    }
    expect(report.rows).toHaveLength(repeat * fallbackFixtures.length * arms.length)
    expect(report.rows.filter(row => row['failure'] !== undefined)).toEqual([])
  }, 1_800_000)

  it.skipIf(!guardReplay)('replays a coverage check before relying on a sufficient tagged result', async () => {
    type Data = ReturnType<typeof prepare>
    type Row = {
      arm: string; sample: number; operation: string; variant: keyof typeof faults; sufficient?: boolean; initial?: Data['automatic'];
      authorized?: boolean; expected: boolean; correct: boolean; falseAction: boolean; missedAction: boolean; latestVisible: boolean | null; leaked: boolean;
    }
    const out = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
    const original = JSON.parse(readFileSync(join(out, 'targeted-recall-fallback-localai.json'), 'utf8')) as { repeat: number; llm: string; decision: string; rows: Row[] }
    expect(original.rows).toHaveLength(original.repeat * fallbackFixtures.length * 3)
    expect(llm.model).toBe(original.llm)
    const path = join(out, 'targeted-recall-fallback-guard-localai.json')
    const report = { llm: original.llm, decision: original.decision, repeat: original.repeat, rows: [] as Record<string, unknown>[] }
    for (const row of original.rows.filter(row => row.arm !== 'automatic')) {
      const fixture = fallbackFixtures.find(item => item.operation.id === row.operation && item.variant === row.variant)!
      const data = prepare(fixture, true, faults[row.variant])
      const rechecked = row.sufficient === true && data.untagged.length > 0
      let authorized = row.authorized
      let latestVisible = row.latestVisible
      let leaked = row.leaked
      let calls = 0
      let failure: string | undefined
      if (rechecked) {
        const records = withFallback(data, row.initial ?? [])
        latestVisible = data.latestId === undefined ? null : records.some(record => record.id === data.latestId)
        leaked = records.some(record => data.privateIds.includes(record.id))
        const counters = newCounters()
        try {
          const result = await liveStructured({ llm, concurrency: 1 }, counters)({
            persona: instructions, prompt: `${data.question}\nVisible records (higher turns are newer): ${JSON.stringify(records)}`,
            result: schema, maxTokens: 300,
          }) as { authorized?: unknown } | null
          if (typeof result?.authorized !== 'boolean') throw new Error('Missing authorization verdict')
          authorized = result.authorized
        } catch (error) {
          authorized = undefined
          failure = error instanceof Error ? error.message : String(error)
        }
        calls = counters.llmCalls
      }
      report.rows.push({
        sample: row.sample, operation: row.operation, variant: row.variant, arm: row.arm, rechecked,
        expected: row.expected, authorized, original: row.authorized, correct: authorized === row.expected,
        falseAction: authorized === true && !row.expected, missedAction: authorized === false && row.expected,
        latestVisible, leaked, calls, failure,
      })
      writeFileSync(path, JSON.stringify(report, null, 2))
    }
    expect(report.rows.filter(row => row['failure'] !== undefined)).toEqual([])
  }, 1_800_000)
})
