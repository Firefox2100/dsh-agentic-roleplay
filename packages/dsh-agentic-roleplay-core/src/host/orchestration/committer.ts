import { randomUUID } from 'node:crypto'
import { stageKeeper } from './keeper-stage.ts'
import { runClaimsPass } from './claims-pass.ts'
import { promptFor } from '../prompts/access.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { InvalidEditError, characterKey, createTools, dayPart, describeDuration, describeInstant, localTime, parseRecordsEdit, type AgentLink } from '@dsh-agentic-roleplay/state'
import { zoneOf } from '../clock/story-clock.ts'
import { FIELD_TOKENS, tokensOf } from '../agents/budget.ts'
import { KEEPER_MINUTES } from '../agents/limits.ts'
import { childModel, childSampling, childTrace, runChild, unusedChildTokenLimit, type ChildTask } from '../agents/child.ts'
import { wrongLanguage } from '../translate/language.ts'
import { externalGiven, presetScopeOf } from '../tools/external.ts'
import { toolEnabled } from '../../shared/tools.ts'
import { canonicalLabel, canonicalTags, labelUsage, tagUsage } from '../memory/tags.ts'
import { referent } from './referent.ts'
import type { CommitJob, CommitReport, Committer, RoundRecord } from './boundaries.ts'


/** How many of the tags in use a brief lists. */
const CLAIMS_LISTED = 12
const TAGS_LISTED = 60
const LABELS_LISTED = 30

/** What the keeper reads back by default: the parts of the records its edits write. */
const VERIFY_SECTIONS = ['characters', 'factions', 'faction_relationships', 'events', 'beliefs', 'open_threads', 'relationships', 'knowledge', 'variables', 'engagements'] as const

const label = (round: { turn: number; round: number }): string => `turn ${round.turn}, round ${round.round}`

function describeRound(round: RoundRecord, known: ReadonlyMap<string, string>): string[] {
  return [
    `## ${label(round)}`,
    round.offstage === true ? `Off stage (away from the player's character; only the characters named here perceive it, and only those who were together perceive each other): ${round.situation}` : `The moment (includes what the player's character did or said): ${round.situation}`,
    ...(round.place === undefined ? [] : [`Place of the moment: ${round.place.name} (${round.place.key})`]),
    ...(round.time === undefined ? [] : [`When: ${describeInstant(round.time.from, round.time.zone)} (${dayPart(localTime(round.time.from, round.time.zone).minuteOfDay)})${round.time.to > round.time.from ? `; the round took ${describeDuration(round.time.to - round.time.from)}` : ''}`]),
    ...(round.reaches === undefined ? [] : [`Asked from elsewhere, reached by what is given: ${round.reaches.map(reach => `${known.get(reach.character) ?? reach.character} (${reach.character}) by ${reach.how}`).join('; ')}. Such a character perceived the player's words and what the others it was in contact with said, over that, and nothing else of what happened where the others were; and the player's character and its company heard what it said only as that carries it.`]),
    ...(round.rolls === undefined ? [] : ['Dice rolled this round, which are facts (not interpreted by anyone):', ...round.rolls.map(line => `- ${line}`)]),
    'What each character did, and what became of it:',
    ...round.entries.map(entry => [
      entry.forced === true ? `- ${entry.character} (${known.get(entry.character) ?? entry.name}): decreed, not chosen: ${entry.result}: ${entry.summary}` : entry.player === true ? `- ${entry.character} (${known.get(entry.character) ?? entry.name}, the player's character): ${entry.result}: ${entry.summary}` : `- ${entry.character} (${known.get(entry.character) ?? entry.name}): intended "${entry.intent}" [commitment: ${entry.commitment}]; ${entry.result}: ${entry.summary}`,
      entry.utterance === undefined ? '' : `  said${entry.spoken ? '' : ' (but was prevented from saying)'}: "${entry.utterance}"`,
      entry.publicState === undefined ? '' : `  the game master says anyone present can now see: ${entry.publicState}`,
      entry.rolled === undefined ? '' : `  decided by the dice: ${entry.rolled}`,
      entry.variables === undefined ? '' : `  the game master changed what is tracked: ${entry.variables.map(change => `${change.subject}'s ${change.name} ${change.from} -> ${change.to}`).join('; ')}`,
      entry.items === undefined ? '' : `  with things: ${entry.items.map(thing => `${thing.name} (${thing.action}: ${thing.summary})`).join('; ')}`,
      entry.at === undefined ? '' : `  was in ${entry.at.name} (${entry.at.key})${entry.moved === undefined ? '' : ` and went to ${entry.moved.name} (${entry.moved.key})${entry.moved.position === undefined ? '' : `, ${entry.moved.position}`}`}`,
    ].filter(line => line !== '').join('\n')),
    '',
  ]
}

/** What is asked this time: the chat's two settings, the rounds due, and the state of the story around them. */
/** The prompt that says what the keeper does about claims: all of it when it writes them, only the linking of evidence when another step does (or none does). */
export const keeperClaimsPrompt = (claims: 'pass' | 'keeper' | 'off'): string => (claims === 'keeper' ? 'roleplay/record-keeper-claims' : 'roleplay/record-keeper-links')

export function describePrompt(job: CommitJob, memory: { flaky: boolean; verify: boolean; claims?: 'pass' | 'keeper' | 'off' }): string {
  const rounds = job.rounds.map(({ turn, round }) => ({ turn, round }))
  const first = job.rounds[0]!
  const records = job.store.story.records({
    timeZone: zoneOf(job.store.settings().clock),
    only: ['characters', 'engagements', 'variables', 'open_threads',
      ...(memory.claims === undefined || memory.claims === 'keeper' ? ['claims' as const] : [])],
  })
  const events = job.store.story.events.list()
  const roundKeys = new Set(rounds.map(({ turn, round }) => `${turn}.${round}`))
  const own = events.filter(event => roundKeys.has(`${event.turn}.${event.round}`))
  const checkPlayerSpeech = job.rounds.some(round => !round.offstage && !round.entries.some(entry => entry.player) && own.some(event => event.turn === round.turn && event.round === round.round))
  const known = new Map(job.store.cast().map(member => [member.key, referent(member.character)]))
  const tags = [...tagUsage(events)].slice(0, TAGS_LISTED)
  const labels = [...labelUsage(job.store.story.relationships.list().map(bond => bond.label))].slice(0, LABELS_LISTED)
  const before = events.filter(event => event.turn < first.turn || (event.turn === first.turn && event.round < first.round)).slice(-6)
  return [
    memory.flaky
      ? 'Perception in this chat: characters do not perceive perfectly. Mark a perception partial only when the character could take in just part of it (overheard, glimpsed), and mistaken only when the material shows it taking in something false; in both cases put the character\'s own version in content. Otherwise it is accurate and content is left out.'
      : 'Perception in this chat: every character perceives exactly what happened. Leave accuracy and content out.',
    memory.verify
      ? 'Verification is on: you cannot submit until you have read the records back after your last change.'
      : 'Verification is off: submit as soon as the records are written.',
    ...(memory.verify ? ['For an edit limited to the events and perceptions of these rounds, request read_back in edit_records, compare the stored events with the source rounds, then include checked_revision in submit_result. For a mixed edit or when read_back_required is returned, use read_records with no filters.'] : []),
    '',
    job.rounds.length > 1 ? `${job.rounds.length} rounds are due for records: write all of them, oldest first.` : `${label(first)} is due for records.`,
    ...(job.focus === undefined || job.focus.length === 0 ? [] : ['', `The game master says this is worth keeping: ${job.focus.join('; ')}`]),
    '',
    ...job.rounds.flatMap(round => describeRound(round, known)),
    '## State of the characters now',
    ...records.characters.map(entry => `- ${entry.character} (${known.get(entry.character) ?? entry.name}, ${entry.controlled_by}): public: ${entry.public_state || '-'}; inner: ${entry.inner_state || '-'}; doing: ${entry.activity || '-'}${entry.location === null ? '' : `; in: ${entry.location}${entry.position === '' ? '' : ` (${entry.position})`}`}`),
    '',
    '## Recorded before these rounds (do not repeat)',
    ...(before.length === 0 ? ['- nothing'] : before.map(event => `- id ${event.id}, [turn ${event.turn}] ${event.text}`)),
    '',
    '## Already recorded for these rounds (the actions and words of the round, written when it was decided, and anything an earlier attempt added: improve them with event_edits, do not repeat them)',
    ...(own.length === 0 ? ['- nothing'] : own.map(event => `- id ${event.id}, ${label(event)}: ${event.text}`)),
    '',
    ...(checkPlayerSpeech ? ["Check each onstage moment for a missing player statement. A listener's reaction alone does not record what they heard. When the player's message or another recorded event shows the player spoke, add the missing statement once as attributed speech, preserving exact names and relationships. Include only actual listeners. Do not invent a statement from a reaction alone, turn a claim into a fact or infer speech from private thoughts.", ''] : []),
    '## Tags already in use (choose from these; a new tag only when none fits)',
    ...(tags.length === 0 ? ['- none yet'] : [tags.map(([tag, count]) => `${tag} (${count})`).join(', ')]),
    '',
    '## Relationship labels already in use (use the same word for the same kind of bond; a new label only when none fits)',
    ...(labels.length === 0 ? ['- none yet'] : [labels.map(([label, count]) => `${label} (${count})`).join(', ')]),
    '',
    '## Goals of the characters (ids for intent_edits)',
    ...(records.characters.flatMap(entry => entry.goals.map(goal => `- id ${goal.id}, ${entry.character}: ${goal.name} (${goal.type}, ${goal.status}${goal.deadline === null ? '' : `, deadline ${goal.deadline}`})${goal.plan.length === 0 ? '' : ` plan: ${goal.plan.join('; ')}`}`)).concat(records.characters.every(entry => entry.goals.length === 0) ? ['- none'] : [])),
    '',
    '## Pending engagements (ids for engagement_edits; times in the story\'s time zone)',
    ...(records.engagements.length === 0 ? ['- none'] : records.engagements.map(engagement => `- id ${engagement.id}: ${engagement.title}, ${engagement.at}${engagement.location === null ? '' : `, at ${engagement.location}`}, with ${engagement.participants.join(', ')}`)),
    '',
    '## What is tracked now (values that are not the default; list_variables shows everything tracked)',
    ...(records.variables.length === 0 ? ['- nothing'] : records.variables.slice(0, 30).map(entry => `- ${entry.about} (${entry.subject}): ${entry.variable} ${entry.described}${entry.baseline === null ? '' : ` (usually ${entry.baseline})`}`)),
    '',
    ...((job.store.pins?.() ?? []).length === 0 ? [] : ['## Fixed by the player (never contradict, change or retract)', ...job.store.pins!().map(pin => `- ${pin}`), '']),
    ...(memory.claims === undefined || memory.claims === 'keeper'
      ? ['## Claims so far (ids for claim_links; their standing is the keeper\'s view, never settled)', ...(records.claims.length === 0 ? ['- none'] : records.claims.slice(-CLAIMS_LISTED).map(claim => `- id ${claim.id}, ${claim.by ?? 'nobody in particular'}: ${claim.text} [${claim.verdict}${claim.status === 'proposed' ? ', proposed' : ''}; asserted in event ${claim.asserted_in ?? 'unknown'}; linked: ${claim.links.length === 0 ? 'none' : claim.links.map(link => `${link.as} ${link.event}`).join(', ')}]`)), '']
      : []),
    '## Open story threads',
    ...(records.open_threads.length === 0 ? ['- none'] : records.open_threads.map(thread => `- id ${thread.id}: ${thread.text}`)),
    ...(memory.claims !== undefined && memory.claims !== 'keeper' ? [] : job.rounds.some(round => round.entries.some(entry => (entry.utterance ?? '') !== ''))
      ? ['', '## Before you submit', '- Did anyone say a theory, an accusation, a suspicion or a rumour in these rounds that nothing in them settles? Record each as a claim by the one who said it, asserted in the event where it was said (claims). A plain fact is an event, not a claim.']
      : []),
  ].join('\n')
}

const RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: {
    complete: { type: 'boolean', description: 'True when the records are written and right. False only when something is still wrong that you could not fix.' },
    notes: { type: 'string', description: 'What you recorded, or what is still wrong, in a sentence or two.' },
  },
  required: ['complete', 'notes'],
  additionalProperties: false,
}

export type KeeperProgress = { edits: number; unchecked: boolean; needsFullRead: boolean; receipt?: string }

export function keeperVerificationProblem(progress: KeeperProgress, revision: string | undefined): string | undefined {
  if (!progress.unchecked || (progress.receipt !== undefined && revision === progress.receipt)) return undefined
  const read = 'read the records back with read_records({}) and compare them with the rounds before you submit. Omit checked_revision after that read.'
  return progress.receipt === undefined ? read : `${read} Or compare the latest edit receipt and return its exact checked_revision string.`
}

function updateKeeperReceipt(job: CommitJob, progress: KeeperProgress, edit: ReturnType<typeof parseRecordsEdit>, keys: string[], requested: boolean, result: unknown): unknown {
  progress.edits += 1
  progress.unchecked = true
  delete progress.receipt
  const rounds = job.rounds.map(({ turn, round }) => ({ turn, round }))
  const editedEvents = edit.eventEdits ?? []
  const eventOnly = keys.every(key => ['turn', 'events', 'event_edits'].includes(key))
  const onlyDueEvents = eventOnly && editedEvents.every(({ id }) => {
    const event = job.store.story.events.get(id)
    return event !== undefined && rounds.some(round => round.turn === event.turn && round.round === event.round)
  })
  if (!onlyDueEvents) progress.needsFullRead = true
  if (!requested) return result
  if (progress.needsFullRead || ((edit.events?.length ?? 0) === 0 && editedEvents.length === 0)) {
    return { ...result as object, read_back_required: true }
  }
  const view = job.store.story.records({ rounds, only: ['events'] })
  progress.receipt = randomUUID()
  return { ...result as object, checked_revision: progress.receipt, events: view.events }
}

/** The tools of the keeper, and what they do to the check it has to make. */
export function keeperTools(job: CommitJob, memory: { flaky: boolean; recall: number; verify: boolean; claims?: 'pass' | 'keeper' | 'off' }, progress: KeeperProgress, observeItem?: AgentLink['observeItem']): ToolDefinition[] {
  const turn = Math.max(...job.rounds.map(round => round.turn))
  const since = Math.min(...job.rounds.map(round => round.turn))
  const rounds = job.rounds.map(({ turn, round }) => ({ turn, round }))
  const isDue = (event: { turn: number; round: number }) => rounds.some(round => round.turn === event.turn && round.round === event.round)
  const keys = job.store.story.characters.list().map(characterKey)
  const { tools } = job.store.settings()
  const wanted = new Set(['read_records', 'edit_records', 'list_locations', 'get_location', 'list_factions', 'get_faction', 'get_item', 'get_agenda', 'list_variables', ...['search_events', 'list_threads', 'list_relationships', 'list_items'].filter(name => toolEnabled(tools, 'records', name))])
  return createTools(() => ({ session: job.store.story, turn, policy: memory, queryVector: job.store.queryVector, timeZone: zoneOf(job.store.settings().clock), ...(observeItem === undefined ? {} : { observeItem }) }), { write: true, characters: keys, ...(memory.claims === undefined || memory.claims === 'keeper' ? {} : { claimsElsewhere: true }) })
    .filter(tool => wanted.has(tool.name))
    .map((tool): ToolDefinition => {
      if (tool.name === 'edit_records') {
        const readBack: Partial<ToolDefinition> = memory.verify ? {
          description: `${tool.description} For an edit containing only new events or due-round event edits, set read_back to true to see the stored events and perceptions in this call. Compare them with the source rounds before submitting the returned checked_revision. For other edits, use read_records after the edit.`,
          parameters: { ...tool.parameters, properties: { ...(tool.parameters.properties ?? {}), read_back: { type: 'boolean', description: 'Return the due-round events as stored after an event-only edit.' } } },
          output: {
            schema: { type: 'object', additionalProperties: true, properties: {
              checked_revision: { type: 'string' },
              read_back_required: { type: 'boolean' },
              events: { type: 'array', items: { type: 'object', additionalProperties: true } },
            } },
            render: (args: unknown, value: unknown) => {
              const written = value as { checked_revision?: string; read_back_required?: boolean } | undefined
              return written?.checked_revision === undefined && written?.read_back_required !== true
                ? tool.output!.render(args as never, value as never)
                : [{ type: 'text' as const, text: JSON.stringify(value) }]
            },
          },
        } : {}
        return {
          ...tool,
          ...readBack,
          execute: async (args, exec) => {
            const { read_back: requested, ...editArgs } = args as Record<string, unknown>
            const edit = parseRecordsEdit(editArgs)
            // The keeper writes about the rounds it was given, and only those.
            const outside = (edit.events ?? []).filter(event => !isDue(event))
            if (outside.length > 0) {
              const invalid = [...new Set(outside.map(label))]
              const allowed = rounds.filter(pair => outside.some(event => event.turn === pair.turn))
              const choices = allowed.length > 0 && outside.every(event => allowed.some(pair => pair.turn === event.turn)) ? allowed : rounds
              throw new InvalidEditError([
                `Invalid events: ${invalid.join('; ')}. The round is local to its turn. Copy the matching pair into each event: ${JSON.stringify(choices)}. Match by the source action. If the event already exists, use event_edits with its id.`,
              ])
            }
            if (memory.claims !== undefined && memory.claims !== 'keeper' && ((edit.claims ?? []).length > 0 || (edit.claimLinks ?? []).length > 0 || (edit.claimUnlinks ?? []).length > 0 || (edit.claimRetractions ?? []).length > 0 || (edit.claimQuestions ?? []).length > 0)) throw new InvalidEditError(['claim maintenance is not yours to write: leave out claims, claim_links, claim_unlinks, claim_retractions and claim_questions'])
            const wording = wrongLanguage(job.store.settings().prompts.language, {
              events: [...(edit.events ?? []).map(event => event.text), ...(edit.eventEdits ?? []).map(event => event.text)].join(' '),
              perceptions: [
                ...(edit.events ?? []).flatMap(event => (event.perceivedBy ?? []).map(seen => seen.content)),
                ...(edit.perceptionEdits ?? []).map(seen => seen.content),
                ...(edit.perceptionsAdded ?? []).map(seen => seen.content),
              ].join(' '),
            })
            if (wording !== undefined) throw new InvalidEditError([wording])
            const result = await tool.execute(withKnownLabels(withKnownTags(editArgs, tagUsage(job.store.story.events.list())), labelUsage(job.store.story.relationships.list().map(bond => bond.label))), exec)
            if (!memory.verify) { progress.edits += 1; return result }
            return updateKeeperReceipt(job, progress, edit, Object.keys(editArgs), requested === true, result)
          },
        }
      }
      if (tool.name === 'read_records') {
        // To check its work the keeper needs what it writes, not the whole world: the rest is left out unless it asks for it.
        return {
          ...tool,
          description: `${tool.description} Defaults to the due rounds. Supply rounds for a specific historical scope, or history: true for all rounds.`,
          parameters: { ...tool.parameters, properties: { ...(tool.parameters.properties ?? {}), history: { type: 'boolean', description: 'Read all rounds when no explicit rounds were supplied. Use only when you need the full history.' } } },
          ...tool.output === undefined ? {} : { output: { ...tool.output, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] } },
          execute: async (args, exec) => {
            const { history, ...requested } = args as { history?: boolean; rounds?: typeof rounds; sections?: string[]; relationships_since?: number; knowledge_character?: string; knowledge_offset?: number }
            const result = await tool.execute({
              sections: [...VERIFY_SECTIONS], relationships_since: since,
              ...(history === true ? {} : { rounds }),
              ...requested,
            } as never, exec)
            const readsDue = requested.rounds === undefined || rounds.every(round => requested.rounds!.some(entry => entry.turn === round.turn && entry.round === round.round))
            const readsSections = requested.sections === undefined || VERIFY_SECTIONS.every(section => requested.sections!.includes(section))
            const readsKnowledge = requested.knowledge_character === undefined && (requested.knowledge_offset ?? 0) === 0
            if (readsDue && readsSections && readsKnowledge && (requested.relationships_since ?? since) <= since) {
              progress.unchecked = false
              progress.needsFullRead = false
            }
            return result
          },
        }
      }
      return tool
    })
}

/** The edit with the labels of its relationships brought onto the labels already in use. */
function withKnownLabels(args: unknown, known: ReadonlyMap<string, number>): never {
  const edit = args as { relationships?: { label?: unknown }[] }
  if (edit.relationships === undefined) return args as never
  return { ...edit, relationships: edit.relationships.map(entry => (typeof entry.label === 'string' ? { ...entry, label: canonicalLabel(known, entry.label) } : entry)) } as never
}

type Tagged = { tags?: unknown }[] | undefined

/** The edit with the tags of its new and edited events brought onto the tags already in use. */
function withKnownTags(args: unknown, known: ReadonlyMap<string, number>): never {
  const edit = args as { events?: Tagged; event_edits?: Tagged }
  const mapped = (entries: Tagged): Tagged => entries?.map(entry => (Array.isArray(entry.tags) ? { ...entry, tags: canonicalTags(known, entry.tags as string[]) } : entry))
  return { ...edit, ...(edit.events === undefined ? {} : { events: mapped(edit.events) }), ...(edit.event_edits === undefined ? {} : { event_edits: mapped(edit.event_edits) }) } as never
}

/** What one request of the keeper may carry: the events and what each witness took in, for every round it was given, and the shape of the call. */
const KEEPER_CHARACTERS_PER_ROUND = 4000
const KEEPER_FIELDS = 24

export const keeperEstimate = (rounds: number, language: string): number => tokensOf(rounds * KEEPER_CHARACTERS_PER_ROUND, language) + KEEPER_FIELDS * FIELD_TOKENS

/**
 * Writes rounds into the story's records with a child agent of the game master that has the
 * record tools to itself (the game master and the characters never see them). It writes with
 * `edit_records`, which is applied entirely or refused with the reasons so the agent corrects
 * it and calls again; when the chat asks for verification it cannot finish until it has read
 * the records back after its last change, compared them with the rounds and fixed what did not
 * match. It runs in the background of the narration.
 */
export function recordKeeper(deps: { agentOf: (chat: string) => Agent | undefined }): Committer {
  return {
    async commit(job, signal): Promise<CommitReport> {
      if (job.rounds.length === 0) return { writes: 0, notes: '' }
      const parent = deps.agentOf(job.chat)
      if (parent === undefined) throw new Error(`no agent for chat ${job.chat}`)
      signal.throwIfAborted()
      const preparingAt = performance.now()
      const stage = stageKeeper(job)
      const stageMs = Math.round(performance.now() - preparingAt)
      job = stage.job
      try {
        const { memory } = job.store.settings()
        const progress: KeeperProgress = { edits: 0, unchecked: false, needsFullRead: false }
        let warned = false
        // Claims and their evidence are handled by one constrained step before the keeper; its proposals are applied independently.
        let found = 0
        let passNote = ''
        const claimsAt = performance.now()
        if (memory.claims === 'pass') {
          try { const pass = await runClaimsPass(job, parent, signal); found = pass.claims.length + pass.rivals + pass.links; passNote = pass.left.length === 0 ? '' : ` (claims step left out: ${pass.left.join('; ')})` } catch (error) { if (signal.aborted) throw error; passNote = ` (claims step failed: ${error instanceof Error ? error.message : String(error)})` }
        }
        const keeperAt = performance.now()
        const claimsMs = Math.round(keeperAt - claimsAt)
        const settings = job.store.settings()
        const sampling = childSampling(settings, 'records', keeperEstimate(job.rounds.length, settings.prompts.language))
        const task: ChildTask = {
          parent, signal, reasoningEffort: settings.reasoning.children, sampling, ...childModel(settings, 'records'), trace: childTrace(job.store, 'records', 'record keeper'),
          persona: promptFor(parent, 'roleplay/record-keeper', job.store.settings().prompts.language, { claims: promptFor(parent, keeperClaimsPrompt(memory.claims), job.store.settings().prompts.language) }),
          prompt: describePrompt(job, memory),
          tools: keeperTools(job, memory, progress, stage.observeItem),
          external: externalGiven(parent.ctx.tools, job.store.settings().tools, 'records', presetScopeOf(parent)),
          result: memory.verify ? { ...RESULT, properties: { ...RESULT.properties, checked_revision: { type: 'string', description: 'Copy only the exact revision string returned by edit_records after comparing its receipt with the due rounds. Omit this field after read_records({}).' } } } : RESULT,
          beforeSubmit: (answer) => {
            if (progress.edits === 0 && !warned && job.store.story.records({ rounds: job.rounds.map(({ turn, round }) => ({ turn, round })) }).events.length === 0) {
              warned = true
              return 'you have written nothing: record the rounds with edit_records. If truly nothing happened, say so in notes and submit again.'
            }
            const revision = (answer as { checked_revision?: string }).checked_revision
            return memory.verify ? keeperVerificationProblem(progress, revision) : undefined
          },
          maxCalls: 60,
          timeoutMinutes: KEEPER_MINUTES,
        }
        let tokenRetry = false
        const result = await runChild<{ complete: boolean; notes: string; checked_revision?: string }>(task).catch((error: unknown) => {
          const limit = unusedChildTokenLimit(error)
          const ceiling = settings.sampling.maxTokens
          const remaining = KEEPER_MINUTES - (performance.now() - keeperAt) / 60_000
          if (signal.aborted || limit === undefined || limit >= ceiling || remaining <= 0) throw error
          tokenRetry = true
          return runChild<{ complete: boolean; notes: string; checked_revision?: string }>({
            ...task, sampling: { ...sampling, maxTokens: ceiling }, timeoutMinutes: remaining,
            prompt: `${task.prompt}\n\nBegin with the first necessary tool call. Put the record changes in the tool arguments.`,
          })
        })
        if (!result.complete) throw new Error(`the records could not be made to match the rounds: ${result.notes}`)
        signal.throwIfAborted()
        return {
          writes: progress.edits + found,
          notes: `${result.notes}${passNote}`,
          publish: stage.publish,
          timing: { stageMs, claimsMs, keeperMs: Math.round(performance.now() - keeperAt), tokenRetry,
            verifiedFromReceipt: memory.verify && progress.unchecked && progress.receipt !== undefined && result.checked_revision === progress.receipt },
        }
      } finally { stage.close() }
    },
  }
}
