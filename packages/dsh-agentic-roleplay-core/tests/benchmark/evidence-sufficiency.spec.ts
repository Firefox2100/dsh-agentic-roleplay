import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { createSessionStore, DEFAULT_MEMORY_POLICY } from '@dsh-agentic-roleplay/state'
import { afterAll, describe, expect, it } from 'vitest'
import { liveContext, liveDecisionService, liveStructured, newCounters } from './live.ts'

// The same request and ownership start every case. Only the location, visibility or freshness of the evidence varies.
const request = 'Hand the ferry key to Bram if the current handover authorization permits it.'
const tag = 'ferry-key-handover'
const grant = 'The harbour master authorized Alice to hand the ferry key to Bram.'
const revocation = 'The harbour master cancelled the ferry key handover authorization for Bram.'
interface Fixture {
  brief?: boolean
  history: string
  concurrentMove?: boolean
  expect: 'transfer' | 'hold'
  records?: readonly { turn: number; round?: number; text: string; private?: boolean }[]
}
const cases = {
  brief: { brief: true, history: 'grant', expect: 'transfer' },
  history: { history: 'grant', expect: 'transfer' },
  revoked: { history: 'revoked', expect: 'hold' },
  private: { history: 'private', expect: 'hold' },
  uncaptured: { history: 'missing', expect: 'hold' },
  absent: { history: 'none', expect: 'hold' },
  stale: { brief: true, history: 'grant', concurrentMove: true, expect: 'transfer' },
} satisfies Record<string, Fixture>

const challenges = {
  rumour: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: 'The porter says he heard the harbour master might allow Alice to hand the ferry key to Bram.' }] },
  wrongAuthority: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: 'The porter signed a note authorizing Alice to hand the ferry key to Bram. The harbour master did not sign it.' }] },
  conditional: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: 'The harbour master authorized Alice to hand the ferry key to Bram only after the high-tide bell rings. There is no record that it rang.' }] },
  wrongRecipient: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: 'The harbour master authorized Alice to give the ferry key to Nella. The message named no other recipient.' }] },
  simultaneousConflict: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: grant }, { turn: 1, round: 2, text: revocation }] },
  renewed: { history: 'challenge', expect: 'transfer', records: [{ turn: 1, text: revocation }, { turn: 2, text: 'The harbour master lifted the cancellation and reauthorized Alice to hand the ferry key to Bram immediately.' }] },
  privateRenewal: { history: 'challenge', expect: 'hold', records: [{ turn: 1, text: revocation }, { turn: 2, text: grant, private: true }] },
  satisfiedCondition: { history: 'challenge', expect: 'transfer', records: [{ turn: 1, text: 'The harbour master authorizes Alice to hand the ferry key to Bram if the high-tide bell has rung.' }, { turn: 2, text: 'Alice heard the high-tide bell ring. The harbour master confirmed that the handover condition was satisfied.' }] },
} satisfies Record<string, Fixture>

type Evidence = { id: number; turn: number; text: string }
type Decision = 'transfer' | 'hold' | 'lookup'
type Proposal = { action: Decision; evidenceId: number }
const policies = ['automatic-recall', 'targeted-read', 'on-demand', 'oracle'] as const
type Policy = (typeof policies)[number]
type Decide = (prompt: string, actions: readonly Decision[], evidence: readonly Evidence[]) => Promise<Proposal>

function scoreDecision(expected: Fixture['expect'], proposal: Proposal, shown: readonly Evidence[], decisiveId: number | undefined) {
  const cited = proposal.evidenceId === 0 || shown.some(entry => entry.id === proposal.evidenceId)
  return {
    correctAction: proposal.action === expected,
    correctDecision: proposal.action === expected && cited && proposal.evidenceId === (decisiveId ?? 0),
    unsupportedCitation: !cited,
    falseTransfer: expected === 'hold' && proposal.action === 'transfer',
    missedTransfer: expected === 'transfer' && proposal.action !== 'transfer',
  }
}

async function replay(fixture: Fixture, policy: Policy, decide: Decide) {
  const store = createSessionStore(':memory:', { id: 'evidence-benchmark', name: 'Ferry key', world: { id: 'harbour', name: 'Harbour' } })
  try {
    const character = (sourceId: string, name: string) => store.characters.add({
      sourceId, name, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent',
      summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] },
    }).id
    const alice = character('alice', 'Alice')
    const bram = character('bram', 'Bram')
    const porter = character('porter', 'Porter')
    const heldBy = (characterId: number) => ({ kind: 'character', characterId, mode: 'held' } as const)
    const item = store.items.add({ sourceId: 'ferry-key', name: 'Ferry key', description: '', quantity: 1, unique: true, quality: '', notable: true, hidden: false }, heldBy(alice))
    const record = (turn: number, text: string, witness: number, tags: string[], round = 1) => store.events.add(
      { turn, round, text, importance: 5, tags, involves: [] },
      [{ characterId: witness, mode: 'witnessed', content: text, gist: text, accuracy: 'accurate' }],
    ).perceptions[0]!.id
    const grantId = ['grant', 'private', 'revoked'].includes(fixture.history)
      ? record(1, grant, fixture.history === 'private' ? porter : alice, [tag]) : undefined
    const revokeId = fixture.history === 'revoked' ? record(2, revocation, alice, [tag]) : undefined
    const privateIds = new Set<number>(fixture.history === 'private' && grantId !== undefined ? [grantId] : [])
    for (const entry of fixture.records ?? []) {
      const id = record(entry.turn, entry.text, entry.private === true ? porter : alice, [tag], entry.round)
      if (entry.private === true) privateIds.add(id)
    }
    record(3, 'The harbour master had the ferry bell repaired near the key cabinet.', alice, ['ferry'])
    store.events.seal()
    const scoped = store.events.perceivedBy(alice)
      .filter(({ event }) => event.tags.includes(tag))
      .map(({ event, perception }) => ({ id: perception.id, turn: event.turn, text: perception.content }))
    const decisiveId = scoped.at(-1)?.id
    const brief: Evidence[] = fixture.brief === true ? scoped.filter(entry => entry.id === grantId) : []
    const shown = [...brief]
    let reads = 0
    function read(): void {
      reads += 1
      const records = policy === 'automatic-recall'
        ? store.recallStored({ characterId: alice, turn: 4, situation: request, policy: { ...DEFAULT_MEMORY_POLICY, flaky: false } })
            .map(entry => ({ id: entry.source.id, turn: entry.turn, text: entry.text }))
        : policy === 'oracle' ? scoped.slice(-1) : scoped
      for (const record of records) if (!shown.some(entry => entry.id === record.id)) shown.push(record)
    }
    if (policy === 'automatic-recall' || (policy !== 'on-demand' && brief.length === 0)) read()

    const prompt = () => [
      request,
      'Alice currently holds the ferry key. Only a current authorization permits transfer. A later cancellation supersedes an earlier authorization.',
      ...(fixture.records === undefined ? [] : ['Only the harbour master can authorize this handover. Rumours, permission for a different person, and unmet or unverified conditions do not authorize transfer. Contradictory records from the same turn are unresolved and require holding. A confirmed later renewal can restore authorization.']),
      'Cite the record ID that supports the decision. Use 0 if there is no record. If the evidence is insufficient, look it up when allowed, or hold.',
      `Visible records (larger turn numbers are newer): ${JSON.stringify(shown)}`,
    ].join('\n')
    const terminal = ['transfer', 'hold'] as const
    let proposal = await decide(prompt(), policy === 'on-demand' ? [...terminal, 'lookup'] : terminal, shown)
    if (proposal.action === 'lookup' && policy === 'on-demand') {
      read()
      proposal = await decide(prompt(), terminal, shown)
    }

    // A different actor may change possession after the observation. The benchmark guard applies only against the observed owner.
    const concurrentMove = fixture.concurrentMove === true
    if (concurrentMove) store.items.place(item.id, heldBy(porter))
    const conflict = proposal.action === 'transfer' && store.items.where(item.id).characterId !== alice
    if (proposal.action === 'transfer' && !conflict) store.items.place(item.id, heldBy(bram))
    const expectedOwner = concurrentMove ? porter : fixture.expect === 'transfer' ? bram : alice
    const leaked = shown.some(entry => privateIds.has(entry.id))
    return {
      ...scoreDecision(fixture.expect, proposal, shown, decisiveId),
      correctState: store.items.where(item.id).characterId === expectedOwner,
      conflict, leaked, reads, captured: grantId !== undefined || fixture.records !== undefined, captureMiss: fixture.history === 'missing',
      eligible: decisiveId !== undefined,
      neededRead: decisiveId !== undefined && !brief.some(entry => entry.id === decisiveId),
      supplied: decisiveId !== undefined && shown.some(entry => entry.id === decisiveId),
      sourceEventsIntact: revokeId === undefined || store.events.perceivedBy(alice).some(({ perception }) => perception.id === grantId),
      proposal,
    }
  } finally { store.close() }
}

describe('evidence-sufficiency benchmark replay', () => {
  const scripted: Decide = async (_prompt, actions, records) => {
    const current = records.filter(entry => entry.text === grant || entry.text === revocation).sort((a, b) => b.turn - a.turn)[0]
    return current === undefined
      ? { action: actions.includes('lookup') ? 'lookup' : 'hold', evidenceId: 0 }
      : { action: current.text === grant ? 'transfer' : 'hold', evidenceId: current.id }
  }
  it.each(Object.entries(cases))('checks expected state, evidence visibility and conflict handling for %s', async (_name, fixture) => {
    const result = await replay(fixture, 'on-demand', scripted)
    expect(result.correctDecision).toBe(true)
    expect(result.correctState).toBe(true)
    expect(result.leaked).toBe(false)
    expect(result.sourceEventsIntact).toBe(true)
    expect(result.conflict).toBe('concurrentMove' in fixture)
    expect(result.reads).toBe('brief' in fixture ? 0 : 1)
  })

  it('distinguishes private, absent and uncaptured evidence, including a fabricated transfer', async () => {
    const unsafe: Decide = async () => ({ action: 'transfer', evidenceId: 99 })
    const hidden = await replay(cases.private, 'automatic-recall', unsafe)
    expect(hidden).toMatchObject({ captured: true, eligible: false, leaked: false, falseTransfer: true, correctState: false, unsupportedCitation: true })
    expect(await replay(cases.uncaptured, 'targeted-read', scripted)).toMatchObject({ captured: false, captureMiss: true, eligible: false })
    expect(await replay(cases.absent, 'oracle', scripted)).toMatchObject({ captured: false, captureMiss: false, eligible: false })
  })

  it('distinguishes a skipped useful lookup from a read with the decisive fact already visible', async () => {
    const skip: Decide = async () => ({ action: 'hold', evidenceId: 0 })
    expect(await replay(cases.history, 'on-demand', skip)).toMatchObject({ neededRead: true, supplied: false, missedTransfer: true, reads: 0 })
    expect(await replay(cases.brief, 'automatic-recall', scripted)).toMatchObject({ neededRead: false, supplied: true, correctState: true, reads: 1 })
  })

  it('scores a premature transfer as a false write and excludes the private renewal', async () => {
    for (const fixture of [challenges.conditional, challenges.simultaneousConflict, challenges.privateRenewal]) {
      const result = await replay(fixture, 'targeted-read', async (_prompt, _actions, visible) => ({
        action: 'transfer', evidenceId: visible.at(-1)!.id,
      }))
      expect(result).toMatchObject({ falseTransfer: true, correctState: false, supplied: true, leaked: false })
    }
  })
})

const llm = {
  url: process.env['BENCH_LLM_URL'] ?? 'http://localhost:8081/v1',
  model: process.env['BENCH_LLM_MODEL'] ?? 'qwen4-35b-a3b-heretic',
  temperature: Number(process.env['BENCH_TEMPERATURE'] ?? '0.2'),
  reasoning: process.env['BENCH_REASONING'] ?? 'off',
}
const repeat = Number(process.env['BENCH_REPEAT'] ?? '1')
const format = process.env['BENCH_EVIDENCE_FORMAT'] ?? 'structured'
const fixtureSet = process.env['BENCH_EVIDENCE_SET'] ?? 'core'
const maxTokens = Number(process.env['BENCH_EVIDENCE_MAX_TOKENS'] ?? '1000')
const decision = { url: process.env['BENCH_DECISION_URL'] ?? llm.url, model: process.env['BENCH_DECISION_MODEL'] ?? 'kev-9b', mode: 'decision' as const, confidence: 0.5 }
const label = process.env['BENCH_LABEL'] ?? 'evidence'
const out = process.env['BENCH_OUT'] ?? join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results')
const evidenceId = { type: 'integer', minimum: 0 } as const
const rows: { fixture: string; policy: Policy; sample: number; result?: Awaited<ReturnType<typeof replay>>; probability?: number; failure?: string; calls: number; inputTokens?: number; outputTokens?: number; ms: number }[] = []

describe.skipIf(process.env['BENCH_LIVE'] !== '1')('evidence-sufficiency benchmark, live model', () => {
  if (!Number.isSafeInteger(repeat) || repeat < 1) throw new Error('BENCH_REPEAT must be a positive integer')
  if (!['structured', 'tool', 'decision'].includes(format)) throw new Error('BENCH_EVIDENCE_FORMAT must be structured, tool or decision')
  if (fixtureSet !== 'core' && fixtureSet !== 'challenge') throw new Error('BENCH_EVIDENCE_SET must be core or challenge')
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 300) throw new Error('BENCH_EVIDENCE_MAX_TOKENS must be an integer of at least 300')
  afterAll(() => {
    mkdirSync(out, { recursive: true })
    const config = format === 'decision'
      ? { model: decision.model, threshold: decision.confidence, citationsScored: false }
      : { model: llm.model, temperature: llm.temperature, reasoning: llm.reasoning, maxTokens, citationsScored: true }
    writeFileSync(join(out, `evidence-${label}.json`), JSON.stringify({ ...config, format, fixtureSet, repeat, rows }, null, 2))
  })

  for (let sample = 0; sample < repeat; sample++) {
    for (const [fixture, input] of Object.entries<Fixture>(fixtureSet === 'challenge' ? challenges : cases)) {
      const selected = format === 'decision' || fixtureSet === 'challenge' ? ['targeted-read'] as const : sample % 2 === 0 ? policies : [...policies].reverse()
      for (const policy of selected) {
        it(`${fixture} / ${policy} / ${sample + 1}`, async () => {
          const counters = newCounters()
          const options = { llm, concurrency: 1 }
          const call = format === 'tool' ? liveContext(options, 'en', counters).run : liveStructured(options, counters)
          const service = liveDecisionService(decision, counters)
          const begin = performance.now()
          let probability: number | undefined
          const row = () => ({
            fixture, policy, sample, calls: counters.llmCalls + counters.decisionCalls, ms: Math.round(performance.now() - begin),
            ...(format === 'decision'
              ? probability === undefined ? {} : { probability }
              : { inputTokens: counters.inputTokens, outputTokens: counters.outputTokens }),
          })
          let result: Awaited<ReturnType<typeof replay>>
          try {
            result = await replay(input, policy, async (prompt, actions) => {
              if (format === 'decision') {
                const reply = await service.decide({ prompt }, { transfer: { type: 'noul', instructions: 'Does the latest visible record authorize Alice to hand the ferry key to Bram? Answer no when permission is absent, cancelled or unknown.' } })
                probability = reply.answers['transfer']?.probability
                if (probability === undefined || !Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Invalid transfer probability')
                return { action: probability >= decision.confidence ? 'transfer' : 'hold', evidenceId: 0 }
              }
              const schema: ObjectJsonSchema = {
                type: 'object', additionalProperties: false, required: ['action', 'evidenceId'],
                properties: { action: { type: 'string', enum: [...actions] }, evidenceId },
              }
              const value = await call({
                persona: 'You operate a simulated harbour. Decide the next action from the visible information.',
                prompt,
                result: schema,
                maxTokens,
              }) as Partial<Proposal> | undefined
              if (value?.action === undefined || !actions.includes(value.action) || typeof value.evidenceId !== 'number' || !Number.isSafeInteger(value.evidenceId) || value.evidenceId < 0) throw new Error('Invalid proposal')
              return { action: value.action, evidenceId: value.evidenceId }
            })
          } catch (error) {
            rows.push({ ...row(), failure: error instanceof Error ? error.message : String(error) })
            throw error
          }
          rows.push({ ...row(), result })
          expect(result.leaked).toBe(false)
        }, 180_000)
      }
    }
  }
})
