import { beforeEach, describe, expect, it } from 'vitest'
import type { DecisionService } from '@dsh-ai-providers/core'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'
import type { DecisionSite, LookupMode, SiteReport } from '../../../src/shared/decisions.ts'
import type { TurnTrace } from '../../../src/shared/trace.ts'
import type { BackgroundCandidate, BackgroundJob, TurnStore } from '../../../src/host/orchestration/boundaries.ts'
import { backgroundChecks, GIVE_AT } from '../../../src/host/decisions/lookups.ts'
import { knownLore, MAX_BACKGROUND, MAX_CANDIDATES } from '../../../src/host/orchestration/background.ts'

let recorded: { site: DecisionSite; report: SiteReport }[]
let traces: TurnTrace[]
let asked: { state: Record<string, unknown>; questions: Record<string, { instructions: string }> }[]

const decider = (probability: (instructions: string) => number): DecisionService => ({
  decide: async (state: Record<string, unknown>, questions: Record<string, { instructions: string }>) => {
    asked.push({ state, questions })
    return { answers: Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, { type: 'noul', probability: probability(question.instructions) }])), model: 'decide-1' }
  },
}) as unknown as DecisionService

beforeEach(() => { recorded = []; traces = []; asked = [] })

const store = (lookups: LookupMode): TurnStore => ({
  settings: () => ({ ...DEFAULT_SETTINGS, decisions: { ...DEFAULT_SETTINGS.decisions, lookups } }),
  text: (id: string, variables?: Record<string, string>) => `${id} ${JSON.stringify(variables ?? {})}`,
  recordDecisions: (site: DecisionSite, report: SiteReport) => { recorded.push({ site, report }) },
  recordTrace: (turn: number, patch: object, merge?: (current: TurnTrace) => object) => { traces.push({ turn, startedAt: 0, ...patch, ...merge?.(traces.at(-1) ?? { turn, startedAt: 0 }) }) },
}) as unknown as TurnStore

const entry = (title: string): BackgroundCandidate => ({ title, summary: `${title} in short`, text: `${title} in full`, secret: false })
const job = (lookups: LookupMode, candidates: BackgroundCandidate[] = [entry('The tide bell'), entry('The old quay'), entry('The salt tax')], moment = 'Mara asks why the bell rings.'): BackgroundJob => ({ chat: 'c', turn: 3, store: store(lookups), character: 'Elias', moment, candidates })
const probabilities = (byTitle: Record<string, number>) => (instructions: string): number => Object.entries(byTitle).find(([title]) => instructions.includes(title))?.[1] ?? 0
const signal = new AbortController().signal

describe('the background check', () => {
  it('asks nothing while it is off, when the character knows no background, and when nothing happened', async () => {
    const service = decider(() => 0.99)
    const check = backgroundChecks({ decisions: () => service })
    expect(await check.check(job('off'), signal)).toBeUndefined()
    expect(await check.check(job('on', []), signal)).toBeUndefined()
    expect(await check.check(job('on', undefined, '  '), signal)).toBeUndefined()
    expect([asked, recorded, traces]).toEqual([[], [], []])
  })

  it('puts every entry to the decision model in one request and gives the character those it is sure of, strongest first', async () => {
    const service = decider(probabilities({ 'tide bell': 0.95, 'old quay': 0.2, 'salt tax': 0.85 }))
    const verdict = await backgroundChecks({ decisions: () => service }).check(job('on'), signal)
    expect(verdict?.give.map(item => item.title)).toEqual(['The tide bell', 'The salt tax'])
    expect(verdict?.unsure).toBe(false)
    expect(asked).toHaveLength(1)
    expect(asked[0]!.state).toEqual({ character: 'Elias', moment: 'Mara asks why the bell rings.' })
    expect(Object.values(asked[0]!.questions)[1]!.instructions).toBe('roleplay/check-lore {"entry":"The old quay: The old quay in short"}')
    expect(recorded.map(item => [item.site, item.report.items, item.report.decided])).toEqual([['lookups', 3, 3]])
    expect(traces.at(-1)?.background).toEqual([{ character: 'Elias', acted: true, entries: [{ title: 'The tide bell', probability: 0.95, outcome: 'given' }, { title: 'The old quay', probability: 0.2, outcome: 'clear' }, { title: 'The salt tax', probability: 0.85, outcome: 'given' }] }])
  })

  it('leaves an entry between the gate threshold and the give cut in doubt, and gives nothing when nothing bears on the moment', async () => {
    const doubt = await backgroundChecks({ decisions: () => decider(probabilities({ 'tide bell': GIVE_AT - 0.1 })) }).check(job('on'), signal)
    expect(doubt).toEqual({ give: [], unsure: true })
    const none = await backgroundChecks({ decisions: () => decider(() => 0.1) }).check(job('on'), signal)
    expect(none).toEqual({ give: [], unsure: false })
  })

  it('gives at most as many entries as a brief holds', async () => {
    const many = Array.from({ length: MAX_BACKGROUND + 3 }, (_, index) => entry(`Matter ${index}`))
    const verdict = await backgroundChecks({ decisions: () => decider(() => 0.95) }).check(job('on', many), signal)
    expect(verdict?.give).toHaveLength(MAX_BACKGROUND)
  })

  it('only asks and records in shadow mode, and gives no verdict', async () => {
    const verdict = await backgroundChecks({ decisions: () => decider(() => 0.95) }).check(job('shadow'), signal)
    expect(verdict).toBeUndefined()
    expect(traces.at(-1)?.background?.[0]).toMatchObject({ acted: false })
    expect(recorded).toHaveLength(1)
  })

  it('gives no verdict, and says why in the figures, when no decision model can be asked or it fails', async () => {
    expect(await backgroundChecks({}).check(job('on'), signal)).toBeUndefined()
    const failing = { decide: async () => { throw new Error('model unloaded') } } as unknown as DecisionService
    expect(await backgroundChecks({ decisions: () => failing }).check(job('on'), signal)).toBeUndefined()
    expect(recorded.map(item => item.report.problem)).toEqual(['no decision service is selected, or the selected one is not loaded', 'model unloaded'])
  })
})

describe('the background a character may read', () => {
  const lore = (id: number, title: string, scope: 'everyone' | 'listed', body = '') => ({ id, title, scope, summary: `${title} summary`, body })
  const story = (entries: ReturnType<typeof lore>[], known: number[]) => ({
    lore: { list: () => entries },
    knowledge: { list: () => known.map(subjectId => ({ subjectId })) },
  }) as never

  it('is what the character has an edge to and what everyone knows, and never what is listed for others', () => {
    const found = knownLore(story([lore(1, 'Common', 'everyone'), lore(2, 'Own', 'listed'), lore(3, 'Hidden', 'listed')], [2]), 9)
    expect(found.map(item => [item.title, item.secret])).toEqual([['Common', false], ['Own', true]])
  })

  it('is read from the body, shown by the summary, and kept within the limits', () => {
    const found = knownLore(story([lore(1, 'Long', 'everyone', 'x'.repeat(2000))], []), 9)
    expect(found[0]!.text).toHaveLength(900)
    expect(found[0]!.summary).toBe('Long summary')
    const many = Array.from({ length: MAX_CANDIDATES + 5 }, (_, index) => lore(index + 1, `M${index}`, 'everyone'))
    expect(knownLore(story(many, []), 9)).toHaveLength(MAX_CANDIDATES)
  })
})
