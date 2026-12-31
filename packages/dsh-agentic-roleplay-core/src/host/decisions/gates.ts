import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import type { DecisionService } from '@dsh-ai-providers/core'
import { GATE_SITES, type DecisionMode, type DecisionSite, type GateMode, type GateSite } from '../../shared/decisions.ts'
import { estimateAnswer } from '../agents/budget.ts'
import { childModel, childSampling, childTrace, runChild } from '../agents/child.ts'
import { promptFor } from '../prompts/access.ts'
import type { GateFinding, GateJob, OutputGate } from '../orchestration/boundaries.ts'
import { announceProblem, askYesNo, routeVerdicts } from './route.ts'
import { askExtra, noteExtra } from './extras.ts'
import { repeatFindings } from './repeats.ts'

/**
 * How far below the threshold a probability may fall and still be not sure. A decision model gives a rare fault a low probability even when it
 * sees it (measured: faults between 0.3 and 0.9, clean passages below 0.4), so a gate's cut is its own threshold, not the chat's confidence.
 */
const GATE_BAND = 0.15

/** What a verdict of the language model may say besides its yes or no, in characters: the room its answer is given. */
const REASON_CHARS = 400

export const FAULT_RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: {
    reason: { type: 'string', description: 'One short sentence, written first: what the passage does, and whether that is the fault.' },
    fault: { type: 'boolean', description: 'Whether the passage has the fault.' },
  },
  required: ['reason', 'fault'],
  additionalProperties: false,
}

export const SITUATION_ANSWER = `Return only one compact JSON object. Give one short reason first, then the boolean fault. No separate analysis. Schema: ${JSON.stringify(FAULT_RESULT)}`

export const FAULT_ANSWER = 'Call submit_result directly. Put one short sentence in reason and a boolean in fault. Write no separate analysis.'

/** What a gate shows whoever judges, and what it tells the game master when the output fails. */
interface Gate {
  prompt: string
  /** What the decision model is given as its state. */
  state: (job: GateJob) => Record<string, unknown>
  /** What the language model is given as its request. */
  brief: (job: GateJob) => string
  /** Whether there is anything to check. */
  applies: (job: GateJob) => boolean
  /** What was checked, for the record of disagreements. */
  what: (job: GateJob) => string
  message: (job: GateJob) => string
}

const GATES: Record<GateSite, Gate> = {
  agency: {
    prompt: 'roleplay/gate-agency',
    state: job => ({ player_character: job.player, player_message: job.input, narration: job.narration }),
    brief: job => `The player's character: ${job.player}\n\nThe player's message:\n${job.input}\n\nThe narration to check:\n${job.narration}`,
    applies: job => job.input.trim() !== '' && job.narration.trim() !== '',
    what: job => job.narration,
    message: job => `the narration speaks, acts or thinks for ${job.player} beyond what the player wrote: let ${job.player} do only what the player's message says, and describe the world and what the others do instead`,
  },
  ledger: {
    prompt: 'roleplay/gate-ledger',
    state: job => ({ player_message: job.input, recorded: job.ledger, narration: job.narration }),
    brief: job => `The player's message:\n${job.input}\n\nWhat the rounds recorded as happening:\n${job.ledger}\n\nThe narration to check:\n${job.narration}`,
    applies: job => job.narration.trim() !== '' && job.ledger.trim() !== '',
    what: job => job.narration,
    message: () => 'the narration tells of something that happened which the rounds did not record (an outcome, a movement, a thing given or taken, a result of what someone did): tell only what the rounds recorded and what the player\'s message already says, and describe the scene around it',
  },
  refusal: {
    prompt: 'roleplay/gate-refusal',
    state: job => ({ passage: job.passage }),
    brief: job => `The passage to check:\n${job.passage}`,
    applies: job => job.passage.trim() !== '',
    what: job => job.passage,
    message: () => 'the output steps out of the story (a refusal, a warning, a disclaimer or a remark to the player): write the scene as part of the story, in its own voice',
  },
}


/** What a gate needs of its surroundings to ask. */
export interface GateDeps { agentOf: (chat: string) => Agent | undefined; decisions?: () => DecisionService | undefined; seen: Map<string, string>; problem?: (message: string) => void }

/** What is asked of a passage, as the decision model's state and as the language model's brief; the same wording (`prompt`) serves both. */
export interface Question<Job> { prompt: string; state: (job: Job) => Record<string, unknown>; brief: (job: Job) => string; what: (job: Job) => string }

/** Whether a passage has the fault a gate asks about, by the language model, the decision model or both, as the site's mode says (`decisions.<site>`); recorded for the settings page. */
export async function faultOf<Job extends { chat: string; turn: number; store: GateJob['store'] }>(site: DecisionSite, gate: Question<Job>, job: Job, deps: GateDeps, signal: AbortSignal): Promise<boolean> {
  const settings = job.store.settings()
  const mode = settings.decisions[site as GateSite] as GateMode
  const parent = deps.agentOf(job.chat)
  const cut = site === 'situation' ? settings.decisions.situationThreshold : settings.decisions.gateThreshold
  const routed = await routeVerdicts<string>({
    mode: mode as DecisionMode, yesAt: cut, noAt: Math.max(0, cut - GATE_BAND), turn: job.turn, keys: ['fault'], what: () => gate.what(job),
    probabilities: async () => {
      const service = deps.decisions?.()
      if (service === undefined) throw new Error('no decision service is selected, or the selected one is not loaded')
      const asked = await askYesNo(service, gate.state(job), [{ key: 'fault', instructions: job.store.text(gate.prompt) }], signal)
      return new Map([['fault', asked.get('fault')!]])
    },
    llm: async () => {
      if (parent === undefined) throw new Error(`no agent for chat ${job.chat}`)
      const instruction = site === 'situation' ? SITUATION_ANSWER : FAULT_ANSWER
      const persona = promptFor(parent, gate.prompt, settings.prompts.language)
      const brief = gate.brief(job)
      // A situation is asked for as a constrained reply; when the endpoint or the model cannot keep to that and the child has to call
      // `submit_result` instead, the instruction has to ask for the call rather than for a JSON object written on its own.
      const unstructured = site === 'situation' ? { persona: `${persona}\n\n${FAULT_ANSWER}`, prompt: `${brief}\n\n${FAULT_ANSWER}` } : undefined
      const answer = await runChild<{ reason: string; fault: boolean }>({
        parent, signal, reasoningEffort: settings.reasoning.children, sampling: childSampling(settings, 'records', estimateAnswer([REASON_CHARS, 0], settings.prompts.language), 'foreground'), ...childModel(settings, 'records'), trace: childTrace(job.store, 'records', `${site} check`),
        persona: `${persona}\n\n${instruction}`,
        prompt: `${brief}\n\n${instruction}`,
        ...(unstructured === undefined ? {} : { unstructured }),
        structured: site === 'situation',
        result: FAULT_RESULT,
        maxCalls: 2,
      })
      return new Map([['fault', answer.fault]])
    },
  }, signal)
  announceProblem(deps.seen, `${job.chat}:${site}`, routed.report, deps.problem)
  job.store.recordDecisions?.(site, routed.report)
  return routed.verdicts.get('fault') === true
}

/**
 * Checks the output of a turn for the faults the chat's settings switch on (`decisions.agency`, `decisions.refusal`), each by the language model, a
 * decision model, or both, as the setting says. A check that cannot be made never stops the turn: it is reported once, and the output goes on as it is.
 */
export function outputGates(deps: { agentOf: (chat: string) => Agent | undefined; decisions?: () => DecisionService | undefined; earlier?: (chat: string, count: number) => string[]; problem?: (message: string) => void }): OutputGate {
  const seen = new Map<string, string>()
  return {
    async check(job, signal): Promise<GateFinding[]> {
      const settings = job.store.settings()
      const found = await Promise.all(GATE_SITES.map(async (site): Promise<GateFinding[]> => {
        const mode = settings.decisions[site]
        const gate = GATES[site]
        if (mode === 'off' || !gate.applies(job)) return []
        try {
          return await faultOf(site, gate, job, { agentOf: deps.agentOf, ...deps.decisions === undefined ? {} : { decisions: deps.decisions }, seen, ...deps.problem === undefined ? {} : { problem: deps.problem } }, signal) ? [{ gate: site, message: gate.message(job) }] : []
        } catch (error) {
          if (signal.aborted) throw error
          deps.problem?.(`the ${site} check of turn ${job.turn} could not be made, the output goes on as it is: ${error instanceof Error ? error.message : String(error)}`)
          return []
        }
      }))
      const repeats = await repeatFindings(job, { agentOf: deps.agentOf, ...deps.decisions === undefined ? {} : { decisions: deps.decisions }, earlier: deps.earlier ?? (() => []), seen, ...deps.problem === undefined ? {} : { problem: deps.problem } }, signal)
      return [...found.flat(), ...repeats, ...await secretFindings(job, settings.decisions, deps.decisions?.(), seen, signal, deps.problem)]
    },
  }
}

const SECRET_PROMPT = 'roleplay/gate-secret'

/** The hidden lore the output gives away, when the chat has `decisions.secrets` on: one question to the decision model for each fact, in one request. */
async function secretFindings(job: GateJob, decisions: { secrets: string; gateThreshold: number }, service: DecisionService | undefined, seen: Map<string, string>, signal: AbortSignal, say: ((message: string) => void) | undefined): Promise<GateFinding[]> {
  if (decisions.secrets === 'off' || job.secrets.length === 0 || job.passage.trim() === '') return []
  const asks = job.secrets.map((secret, index) => ({ key: `secret${index}`, instructions: job.store.text(SECRET_PROMPT, { secret: secret.text }) }))
  const { found, report } = await askExtra(service, { passage: job.passage }, asks, decisions.gateThreshold, signal)
  noteExtra('secrets', job.chat, job.store, report, seen, say)
  if (found.length === 0) return []
  const titles = found.map(key => job.secrets[Number(key.slice('secret'.length))]!.title)
  return [{ gate: 'secrets', message: `the output may give away what ${job.player === '' ? 'the player\'s character' : job.player} does not know yet (${titles.join('; ')}): show only what can be seen or heard, and let the rest be learned in the story; if this is meant to be revealed now, deliver it again unchanged` }]
}
