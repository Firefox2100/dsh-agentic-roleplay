import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { InvalidEditError, type RecordsEdit } from '@dsh-agentic-roleplay/state'
import { estimateAnswer } from '../agents/budget.ts'
import { childModel, childSampling, childTrace, runChild } from '../agents/child.ts'
import { promptFor } from '../prompts/access.ts'
import type { CommitEntry, CommitJob, RoundRecord } from './boundaries.ts'

/** The most claims already recorded that the step is shown, the latest. */
export const CLAIMS_SHOWN = 12
/** The most new claims one run may add: a stretch of talk holds a few theories, not a dozen. */
export const MAX_NEW_CLAIMS = 6
/** The most bearings one stretch may add: enough for several facts against several theories, bounded against indiscriminate linking. */
export const MAX_CLAIM_LINKS = 12
const MAX_CLAIM_CHARS = 300

export const CLAIMS_RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: {
    claims: {
      type: 'array',
      description: 'The new claims in the lines, each with the number of the line it comes from. Empty when there are none.',
      items: {
        type: 'object',
        properties: {
          line: { type: 'integer', description: 'The event ID shown beside the spoken line that makes the claim.' },
          text: { type: 'string', description: 'The claim as one short statement about the world, the way the speaker means it.' },
        },
        required: ['line', 'text'],
        additionalProperties: false,
      },
    },
    rivals: {
      type: 'array',
      description: 'Sets of two to four claims that are rival answers to one question and cannot all be true. Empty when there are none.',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The question they answer.' },
          claims: { type: 'array', items: { type: 'string' }, description: 'The recorded claims by their numbers, and the new ones as n1, n2 in the order you listed them.' },
        },
        required: ['text', 'claims'],
        additionalProperties: false,
      },
    },
    links: {
      type: 'array',
      description: 'Events in this stretch that make a recorded or new claim more or less likely. Empty when none bear on a claim.',
      items: {
        type: 'object',
        properties: {
          claim: { type: 'string', description: 'A recorded claim number, or n1, n2 for a new claim in this answer.' },
          event: { type: 'integer', description: 'The id of an event in this stretch.' },
          as: { type: 'string', enum: ['supports', 'confirms', 'undermines', 'contradicts'], description: 'How the event bears on the claim.' },
          part: { type: 'string', description: 'The key of the part it bears on, only for a claim shown with parts.' },
        },
        required: ['claim', 'event', 'as'],
        additionalProperties: false,
      },
    },
  },
  required: ['claims', 'rivals', 'links'],
  additionalProperties: false,
}

export interface SpokenLine {
  /** The ID of the stored speech event, also used in the evidence list. */
  number: number
  round: RoundRecord
  entry: CommitEntry
}

export interface ClaimsAnswer {
  claims?: { line: number; text: string }[]
  rivals?: { text: string; claims: string[] }[]
  links?: { claim: string; event: number; as: 'supports' | 'confirms' | 'undermines' | 'contradicts'; part?: string }[]
}

function eventsInRounds(job: CommitJob) {
  if (job.rounds.length === 0) return []
  const turns = job.rounds.map(round => round.turn)
  const rounds = new Set(job.rounds.map(({ turn, round }) => `${turn}.${round}`))
  return job.store.story.events.list({ fromTurn: Math.min(...turns), toTurn: Math.max(...turns) })
    .filter(event => rounds.has(`${event.turn}.${event.round}`))
}

/** What the characters said aloud in the rounds, numbered by their stored speech events. */
export function spokenLines(job: CommitJob, roundEvents = eventsInRounds(job)): SpokenLine[] {
  return collectSpokenLines(job, roundEvents).lines
}

function collectSpokenLines(job: CommitJob, roundEvents: ReturnType<typeof eventsInRounds>) {
  const events = new Map(roundEvents.map(event => [`${event.turn}.${event.round}:${event.text}`, event.id]))
  const lines: SpokenLine[] = []
  const unmatched: string[] = []
  for (const round of job.rounds) for (const entry of round.entries) {
    if (!entry.spoken || (entry.utterance ?? '').trim() === '') continue
    const id = events.get(`${round.turn}.${round.round}:${entry.name}: "${entry.utterance}"`)
    if (id !== undefined) lines.push({ number: id, round, entry })
    else unmatched.push(`no stored speech event for ${entry.name} in ${round.turn}.${round.round}`)
  }
  return { lines, unmatched }
}

/** The marks a line may arrive wrapped in, as they open and as they close. */
const OPENING_MARKS = new Set(['"', '“', '”', '「', '『', '«', '‘'])
const CLOSING_MARKS = new Set(['"', '“', '”', '」', '』', '»', '’'])

/** The words without the quotation marks a line may arrive wrapped in, so that the step is shown them once. */
const unquoted = (text: string): string => {
  const trimmed = text.trim()
  let start = 0
  let end = trimmed.length
  while (start < end && OPENING_MARKS.has(trimmed[start]!)) start += 1
  while (end > start && CLOSING_MARKS.has(trimmed[end - 1]!)) end -= 1
  return trimmed.slice(start, end)
}

/** A claim the events already show true or false takes no further evidence. */
const settledByEvents = (claim: { verdict: string }): boolean => claim.verdict === 'true' || claim.verdict === 'false'

export function claimsBrief(job: CommitJob, lines: readonly SpokenLine[], events = eventsInRounds(job)): string {
  const records = job.store.story.records({ only: ['claims'] })
  const so_far = (lines.length === 0 ? records.claims.filter(claim => !settledByEvents(claim)) : records.claims).slice(-CLAIMS_SHOWN)
  const spoken = new Set(lines.map(line => line.number))
  return [
    'What was said (cite the event ID as line):',
    ...lines.map(line => `${line.number}. ${line.entry.name}: "${unquoted(line.entry.utterance ?? '')}"`),
    '',
    'Events in this stretch:',
    ...(events.length === 0 ? ['- none'] : events.map(event => `- id ${event.id}: ${spoken.has(event.id) ? '(spoken line above)' : event.text}`)),
    '',
    'Claims already recorded:',
    ...(so_far.length === 0 ? ['- none'] : so_far.map(claim => `- ${claim.id}, ${claim.by ?? 'nobody in particular'}: ${claim.text} [asserted in event ${claim.asserted_in ?? 'unknown'}${claim.parts.length === 0 ? '' : `; parts: ${claim.parts.map(part => part.key).join(', ')}`}]`)),
  ].join('\n')
}

/**
 * Turns the step's answer into proposed claims: the speaker and the event the claim is made in come from the line it names, never from the model, and a claim the story refuses (the same words by the
 * same person, say) is left out alone. Rival sets are made last, from the recorded claims and the new ones. Returns what was written and what was left out, with the reason.
 */
export function applyClaims(job: CommitJob, lines: readonly SpokenLine[], answer: ClaimsAnswer): { claims: number[]; rivals: number; links: number; left: string[] } {
  const story = job.store.story
  const left: string[] = []
  const made: (number | undefined)[] = []
  for (const claim of (answer.claims ?? []).slice(0, MAX_NEW_CLAIMS)) {
    const text = String(claim.text ?? '').trim().slice(0, MAX_CLAIM_CHARS)
    const line = lines.find(candidate => candidate.number === claim.line)
    if (text === '' || line === undefined) { made.push(undefined); left.push(line === undefined ? `line ${String(claim.line)} is not one of the lines` : 'a claim without words'); continue }
    const said = `${line.entry.name}: "${line.entry.utterance}"`
    const event = story.events.get(line.number)
    if (event === undefined || event.turn !== line.round.turn || event.round !== line.round.round || event.text !== said) { made.push(undefined); left.push(`the words of line ${line.number} are not recorded yet`); continue }
    try {
      const result = story.edit({ turn: line.round.turn, claims: [{ text, byCharacter: line.entry.character, assertedIn: event.id }] } satisfies RecordsEdit)
      made.push(result.claimIds?.[0])
    } catch (error) {
      made.push(undefined)
      left.push(error instanceof InvalidEditError ? error.problems.join('; ') : error instanceof Error ? error.message : String(error))
    }
  }
  let rivals = 0
  const turn = Math.max(...job.rounds.map(round => round.turn))
  const known = new Set(story.claims.list().map(claim => claim.id))
  for (const set of answer.rivals ?? []) {
    const ids = [...new Set(set.claims.map((reference) => {
      const fresh = /^n(\d+)$/i.exec(reference.trim())
      return fresh === null ? Number(reference.trim().replace(/^#/, '')) : made[Number(fresh[1]) - 1]
    }).filter((id): id is number => typeof id === 'number' && known.has(id)))]
    if (ids.length < 2 || ids.length > 4 || String(set.text ?? '').trim() === '') { left.push('a rival set that does not name two to four recorded claims'); continue }
    try { story.edit({ turn, claimQuestions: [{ text: set.text.trim(), rivals: ids }] } satisfies RecordsEdit); rivals += 1 } catch (error) {
      left.push(error instanceof InvalidEditError ? error.problems.join('; ') : error instanceof Error ? error.message : String(error))
    }
  }
  let links = 0
  const eventIds = new Set(story.records({ rounds: job.rounds.map(round => ({ turn: round.turn, round: round.round })), only: ['events'] }).events.map(event => event.id))
  for (const link of (answer.links ?? []).slice(0, MAX_CLAIM_LINKS)) {
    const fresh = /^n(\d+)$/i.exec(String(link.claim).trim())
    const claim = fresh === null ? Number(String(link.claim).trim().replace(/^#/, '')) : made[Number(fresh[1]) - 1]
    if (claim === undefined || !known.has(claim)) { left.push(`claim ${String(link.claim)} is not recorded`); continue }
    if (!eventIds.has(link.event)) { left.push(`event ${String(link.event)} is not in these rounds`); continue }
    try {
      story.edit({ turn, claimLinks: [{ claim, event: link.event, as: link.as, ...(link.part === undefined ? {} : { part: link.part }) }] } satisfies RecordsEdit)
      links += 1
    } catch (error) {
      left.push(error instanceof InvalidEditError ? error.problems.join('; ') : error instanceof Error ? error.message : String(error))
    }
  }
  return { claims: made.filter((id): id is number => id !== undefined), rivals, links, left }
}

/**
 * The step that maintains claims before the keeper: it finds what people said and links events that bear on claims. It never settles a claim; each proposal is applied alone, so one bad proposal does
 * not discard the others.
 */
export async function runClaimsPass(job: CommitJob, parent: Agent, signal: AbortSignal): Promise<{ claims: number[]; rivals: number; links: number; left: string[] }> {
  const events = eventsInRounds(job)
  const { lines, unmatched } = collectSpokenLines(job, events)
  // A stretch with no talk is asked about only while a claim could still be moved by what happened.
  if (lines.length === 0 && !job.store.story.records({ only: ['claims'] }).claims.some(claim => !settledByEvents(claim))) return { claims: [], rivals: 0, links: 0, left: unmatched }
  const settings = job.store.settings()
  const language = settings.prompts.language
  const answer = await runChild<ClaimsAnswer>({
    parent, signal, reasoningEffort: settings.reasoning.children, sampling: childSampling(settings, 'records', estimateAnswer([MAX_CLAIM_CHARS, ...Array.from({ length: MAX_NEW_CLAIMS }, () => MAX_CLAIM_CHARS)], language)), ...childModel(settings, 'records'),
    trace: childTrace(job.store, 'records', 'claims'),
    persona: promptFor(parent, 'roleplay/claims-pass', language),
    prompt: claimsBrief(job, lines, events),
    result: CLAIMS_RESULT,
    beforeSubmit: (answer: unknown) => {
      const invalid = ((answer as ClaimsAnswer).claims ?? []).filter(claim => !lines.some(line => line.number === claim.line))
      return invalid.length === 0 ? undefined : `Use only the event IDs next to the spoken lines for line: ${lines.map(line => line.number).join(', ') || '(none)'}.`
    },
    maxCalls: 3,
  })
  const applied = applyClaims(job, lines, answer)
  return { ...applied, left: [...unmatched, ...applied.left] }
}
