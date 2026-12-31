import { apply as installNativeTools } from '@deepseek-ai/dsh-tool-registry-native'
import type { AgentOptions } from '@deepseek-ai/dsh-agent'
import { outputBudget } from './budget.ts'
import { cutOff } from './cut-off.ts'
import { randomUUID } from 'node:crypto'
import { currentTurn } from '../orchestration/current-turn.ts'
import { tokensOf } from './usage.ts'
import { requestsOf } from './requests.ts'
import { briefSections, type BriefSection } from '../diagnostics/estimate.ts'
import type { RequestStat } from '../../shared/diagnostics.ts'
import { NO_TOKENS, type TokenCount } from '../../shared/usage.ts'
import { MAX_RUN_CALLS, MAX_RUN_PROMPT, MAX_RUN_TEXT, type ActivityEntry, type ActivityFailure, type RunCall, type RunDetail } from '../../shared/activity.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId, type ImageBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { ToolArgsError, validateJsonSchemaValue, type ObjectJsonSchema, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { DEFAULT_MAX_CALLS, MAX_REMINDERS, MAX_OVERRUN, STEPS_AFTER_RETIRE, STEPS_PAST_BUDGET, REPEATS_TOLD, REPEATS_STOPPED, MAX_RESULT_REFUSALS, STOP_GRACE_MS } from './limits.ts'
import { sharedSamplingOf, type SharedSamplingKey } from '../../shared/sampling.ts'
import { sessionOfChat, startHelperSpan, tracerOf } from '../observability/trace.ts'

/** The tool every child ends with: its arguments are the child's result. */
export const SUBMIT_TOOL = 'submit_result'

/** Said to every child once, after its persona, so it is the same for all of them and the start of every request stays the same. */
const SUBMIT_RULE = `When you are done, call ${SUBMIT_TOOL} with your result. It is the only way to finish: text you write instead is lost.`
const STRUCTURED_RULE = 'Your whole reply is the result, as one JSON object of the shape you were given: write nothing before or after it.'

/** A one-shot agent of the game master, with tools of its own. */
export interface ChildTask {
  /** The agent the child works for; the child runs on its model and inside its preset. */
  parent: Agent
  signal: AbortSignal
  /** Who the child is and the rules it follows. Keep it the same from run to run: it is the start of every request, so the provider's cache holds. */
  persona: string
  /** What is asked this time. Only what differs from run to run belongs here. */
  prompt: string
  /**
   * Tools only this child has. They are registered on the child's own scope, so a tool
   * built around one character's memory gives another child, running at the same time,
   * nothing of it. DSH's own global tools are hidden from the child.
   */
  tools?: readonly ToolDefinition[]
  /** Tools other plugins registered for everyone (a file or shell tool, an MCP server's) that this child may use, by name; the child has none of them otherwise. Names not registered now are left out. */
  external?: readonly string[]
  /** Images the child is shown with the prompt, saved through the attachment service. The model must be able to read images. */
  images?: readonly ImageBlock['attachment'][]
  /** The shape of the result; the child ends by calling `submit_result` with it. */
  result: ObjectJsonSchema
  /** Fields the model is asked for as required (so an engine that writes required fields first, in order, writes them first) but whose absence is not refused. */
  unenforced?: readonly string[]
  /** Refuses the result with a reason when the child may not finish yet; the child then carries on. */
  beforeSubmit?: (result: unknown) => string | undefined
  maxCalls?: number
  /** The model the child runs on, when it is not the parent's. */
  model?: { provider: string; model: string }
  /** How hard the child thinks, as a level the model offers (for example `off` or `low`); the game master's own level when absent. */
  reasoningEffort?: string
  /** The most tokens one model request of the child may produce; the model's own limit when absent. A child that rambles instead of answering is cut off, not waited for. */
  maxTokens?: number
  /** How the model is asked: how freely it writes, and whether it must answer with a tool call. Applied by the language model service that serves the child. */
  sampling?: ChildSampling
  /** The turn the run works for, when the caller knows it. Without it a run is filed under the turn that is current when it starts, which a background run that waits its turn gets wrong. */
  turn?: number
  /** Minutes the run may take before it is stopped with a {@link ChildTimeoutError}; none when absent or 0. A model that thinks without end never reaches a call budget. */
  timeoutMinutes?: number
  /**
   * Ask for the result as the model's whole reply, constrained to `result`'s schema by the endpoint (a JSON `response_format`), instead of a `submit_result` call. For a child that has no tools of its own:
   * the model cannot write an analysis first, and nothing about calling a tool has to be followed. The reply is read, checked and refused like a call would be.
   */
  structured?: boolean
  /**
   * What the child is given instead of `persona` and `prompt` when a structured reply has to fall back to a `submit_result` call (see {@link runChild}):
   * the wording that asked for a JSON object would contradict the tool it must now call.
   */
  unstructured?: { persona: string; prompt: string }
  /** Remove the child's stored session when the run ends, however it ends: for conversations that must leave nothing behind. */
  transient?: boolean
  /** Told how the run went when it ends, however it ends. */
  trace?: (run: ChildRun) => void
}

type Discard = (child: string, cwd: string | undefined, session: unknown) => Promise<unknown>
let discard: Discard | undefined
let discardFailed: ((child: string, error: unknown) => void) | undefined

/** Installs how a transient child's stored session is removed; returns the undo. A failure to remove is reported, never thrown into the run. */
export function setChildDiscard(remove: Discard, failed: (child: string, error: unknown) => void): () => void {
  discard = remove
  discardFailed = failed
  return () => { if (discard === remove) { discard = undefined; discardFailed = undefined } }
}

/** A child ran out of the time it was given; asking again would only spend it again. */
export class ChildTimeoutError extends Error {
  readonly failure: ActivityFailure
  constructor(minutes: number) {
    super(`the agent was stopped after ${minutes} minute${minutes === 1 ? '' : 's'} without a result (a model that keeps thinking never answers: lower its thinking level, or raise the limit in the settings)`)
    this.failure = { key: 'timeout', minutes }
  }
}

class ChildResultError extends Error {
  constructor(message: string, readonly failure: ActivityFailure, readonly beforeToolCall = false) { super(message) }
}

/** The effective request ceiling when a child ran out of output before making any tool call. */
export function unusedChildTokenLimit(error: unknown): number | undefined {
  return error instanceof ChildResultError && error.failure.key === 'tokenLimit' && error.beforeToolCall ? error.failure.limit : undefined
}

function activityFailure(error: unknown): ActivityFailure {
  if (error instanceof ChildTimeoutError || error instanceof ChildResultError) return error.failure
  if (error instanceof Error && error.message === ANSWERED_IN_THINKING) return { key: 'answeredInThinking' }
  return { key: 'unexpected', message: error instanceof Error ? error.message : String(error) }
}

/** How one run of a child went, for the record of what the helpers did. */
export interface ChildRun {
  /** Wall-clock milliseconds the run took. */
  ms: number
  /** Tool calls the child made, `submit_result` included. */
  calls: number
  /** The error message when the run did not end with a result. */
  error?: ActivityFailure
  /** What the child was told and did. */
  detail: RunDetail
  /** The turn the run works for (the one the caller named, else the one the game master was in when the run began), and what the run used. */
  turn: number
  tokens: TokenCount
  requests?: RequestStat[]
}

/** The controls of a child's model requests that the plugin decides; the service that serves the route applies them. */
export interface ChildSampling extends Partial<Record<SharedSamplingKey, number>> {
  temperature?: number
  toolChoice?: 'auto' | 'required'
  /** The most tokens one request may produce; used when the task sets none of its own. */
  maxTokens?: number
  /**
   * The chat's ceiling for this kind of helper, kept only when {@link maxTokens} came from an estimate of the answer:
   * a helper that thinks is let use all of it, for its thinking is taken from the same limit as its answer.
   */
  ceiling?: number
  /** Further top-level fields of the request body, for what an endpoint accepts beyond the OpenAI API (the constrained reply of a structured child is one). */
  body?: Record<string, unknown>
  /** Where the request stands when the model is busy: what the player waits for in the turn (the characters, a thing made up on the spot) goes first, the records and the suggestions after. */
  priority?: 'foreground' | 'background'
}

export type ChildKind = 'characters' | 'suggestions' | 'authoring' | 'records'

/**
 * What the settings of a chat say about how a kind of helper is asked: prose is free, the keepers of records exact. A helper whose answer has a declared size (its `estimate`, in tokens)
 * is let produce that with room to spare, no more than the chat's ceiling for its kind.
 */
export function childSampling(settings: { sampling: Record<ChildKind, number> & Record<SharedSamplingKey, number> & { tools: 'auto' | 'required'; maxTokens: number; shortMaxTokens: number; headroom: number } }, kind: ChildKind, estimate?: number, priority?: ChildSampling['priority']): ChildSampling {
  const ceiling = kind === 'characters' || kind === 'suggestions' ? settings.sampling.shortMaxTokens : settings.sampling.maxTokens
  return { temperature: settings.sampling[kind], ...(kind === 'characters' ? sharedSamplingOf(settings.sampling) : {}), toolChoice: settings.sampling.tools, maxTokens: estimate === undefined ? ceiling : Math.min(ceiling, outputBudget(estimate, settings.sampling.headroom)), ...(estimate === undefined ? {} : { ceiling }), priority: priority ?? (kind === 'characters' || kind === 'authoring' ? 'foreground' : 'background') }
}

const briefOf = (prompt: string): { brief?: BriefSection[] } => { const brief = briefSections(prompt); return brief.length > 1 ? { brief } : {} }

/** What a caller passes as `trace`: files each run of a kind of helper under a label in the store's record of activity, with its detail when the chat keeps it. */
export function childTrace(store: { settings(): { models: Record<ChildKind, string>; diagnostics: { keepRuns: boolean } }; recordActivity(entry: ActivityEntry, detail?: RunDetail): void }, kind: ChildKind, label: string, extra: Pick<RunDetail, 'recalled'> = {}, named?: string, cause?: string): NonNullable<ChildTask['trace']> {
  const model = (named ?? store.settings().models[kind]).trim()
  return (run) => {
    const keep = store.settings().diagnostics.keepRuns
    const id = keep ? randomUUID() : undefined
    store.recordActivity({ at: Date.now(), label, model, ms: run.ms, calls: run.calls, ...(cause === undefined ? {} : { cause }), ...briefOf(run.detail.prompt), ...run.detail.calls.some(call => call.failed) ? { refused: run.detail.calls.filter(call => call.failed).length } : {}, turn: run.turn, tokens: run.tokens, ...(run.requests ?? []).length === 0 ? {} : { requests: run.requests }, ...(run.error === undefined ? {} : { error: run.error }), ...(id === undefined ? {} : { run: id }) }, keep ? { ...run.detail, ...extra } : undefined)
  }
}

/** The `model` the settings give a kind of helper, to spread into its task; nothing when it runs on the chat's own model. */
export function childModel(settings: { models: Record<ChildKind, string> }, kind: ChildKind, override?: string): Pick<ChildTask, 'model'> {
  return namedModel(override ?? settings.models[kind])
}

/** The `model` for a name written `provider/model`; nothing for an empty name. */
export function namedModel(name: string): Pick<ChildTask, 'model'> {
  const named = name.trim()
  if (named === '') return {}
  const slash = named.indexOf('/')
  return { model: { provider: named.slice(0, slash), model: named.slice(slash + 1) } }
}

export const samplings = new Map<string, ChildSampling>()

/** The id of the agent preset every helper runs under; it must match the preset row in the bundle's patch. */
export const HELPER_PRESET = 'roleplay-helper'

/** What the helper preset's plugin does for a running child, found by the child's session id, which the caller reserves before the child exists. */
export interface HelperEntry {
  persona: string
  /** Equips the child when it is created: its tools, its limits and its hooks, all on its own scope. */
  setup(agent: Agent): void
  agent?: Agent
}

export const helpers = new Map<string, HelperEntry>()

/** The controls set for a running child, by its session id. */
export const childSamplingOf = (sessionId: string): ChildSampling | undefined => samplings.get(sessionId)

export function childOptions(task: Pick<ChildTask, 'reasoningEffort' | 'maxTokens' | 'sampling' | 'model'>): AgentOptions | undefined {
  const maxTokens = task.maxTokens ?? task.sampling?.maxTokens
  const options = {
    ...(task.reasoningEffort === undefined || task.reasoningEffort === '' ? {} : { reasoningEffort: ReasoningEffortId(task.reasoningEffort) }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(task.model === undefined ? {} : { provider: task.model.provider, model: task.model.model }),
  }
  return Object.keys(options).length === 0 ? undefined : options
}

/** The schema an answer is checked against: the one the model was given, without requiring what it was only asked for ({@link ChildTask.unenforced}). */
export function enforcedSchema(task: Pick<ChildTask, 'result' | 'unenforced'>): ObjectJsonSchema {
  const skipped = task.unenforced ?? []
  return skipped.length === 0 || task.result.required === undefined ? task.result : { ...task.result, required: task.result.required.filter(name => !skipped.includes(name)) }
}

/** A model that is cut off in the middle of its tool call leaves an unfinished argument no one can read; asking again usually gives a whole one. */
export const isUnfinishedCall = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as { code?: unknown }).code
  return isUnfinishedFailure({ message: error.message, ...typeof code === 'string' ? { code } : {} })
}

/** The same for a failure DSH reports: the provider's `INVALID_TOOL_ARGUMENTS` code, or the backend's own wording. */
export const isUnfinishedFailure = (failure: { message: string; code?: string }): boolean =>
  failure.code === 'INVALID_TOOL_ARGUMENTS' || /parse tool call arguments|unfinished tool call|^Tool call ".*":/i.test(failure.message)

/** The task as a child that must call `submit_result`, in the words the task gave for that way of answering when it has its own. */
function withoutStructured(task: ChildTask): ChildTask {
  const words = task.unstructured
  return { ...task, structured: false, ...(words === undefined ? {} : { persona: words.persona, prompt: words.prompt }) }
}

/**
 * Run a child agent to its result through DSH's public sub-agent API: the child starts under the helper preset, whose plugin hands it its persona and
 * lets {@link HelperEntry.setup} give it tools of its own. Several run side by side with different tools and different results from the same tool.
 * @throws {Error} when the child is cancelled, stops without a result, or exceeds its calls.
 */
export async function runChild<T>(asked: ChildTask): Promise<T> {
  let task = asked
  let unfinished = 0
  for (;;) {
    // Some endpoints put constrained output in reasoning and leave the answer empty.
    if (task.structured === true && hidesAnswers.has(modelOf(task))) task = withoutStructured(task)
    const began = Date.now()
    const turnAtStart = task.turn ?? currentTurn(task.parent)
    const stats: RunStats = { calls: 0, record: [] }
    const detail = (): RunDetail => ({ persona: task.persona.slice(0, MAX_RUN_PROMPT), prompt: task.prompt.slice(0, MAX_RUN_PROMPT), calls: stats.record, ...(stats.result === undefined ? {} : { result: stats.result }) })
    const minutes = task.timeoutMinutes ?? 0
    const clock = new AbortController()
    const timer = minutes > 0 ? setTimeout(() => { clock.abort() }, minutes * 60_000) : undefined
    const limited: ChildTask = minutes > 0 ? { ...task, signal: AbortSignal.any([task.signal, clock.signal]) } : task
    try {
      const result = await execute<T>(limited, stats)
      task.trace?.({ ms: Date.now() - began, calls: stats.calls, detail: detail(), turn: turnAtStart, tokens: stats.tokens ?? NO_TOKENS, requests: stats.requests ?? [] })
      return result
    } catch (cause) {
      const error = clock.signal.aborted && !task.signal.aborted ? new ChildTimeoutError(minutes) : cause
      task.trace?.({ ms: Date.now() - began, calls: stats.calls, error: activityFailure(error), detail: detail(), turn: turnAtStart, tokens: stats.tokens ?? NO_TOKENS, requests: stats.requests ?? [] })
      if (task.signal.aborted) throw error
      if (task.structured === true && error instanceof Error && error.message === ANSWERED_IN_THINKING) {
        const model = modelOf(task)
        if (model !== '') hidesAnswers.add(model)
        task = withoutStructured(task)
        continue
      }
      unfinished += 1
      if (unfinished >= 2 || error instanceof ChildTimeoutError || !isUnfinishedCall(error)) throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}

/** Models known to return constrained output only in their reasoning block. */
const hidesAnswers = new Set<string>()

/** The selected model as `provider/model`, or an empty string when it is unknown. */
function modelOf(task: Pick<ChildTask, 'parent' | 'model'>): string {
  const config = task.model === undefined ? task.parent.session.requestHeader?.()?.config : undefined
  const model = task.model ?? (config?.provider === undefined || config.model === undefined ? undefined : { provider: config.provider, model: config.model })
  return model === undefined ? '' : `${model.provider}/${model.model}`
}

/**
 * The thinking level a child may be given on its model: the one asked for when the model offers it, none when it does not (a model chosen for a
 * helper has its own levels, and one that lacks the level the chat asks for would refuse the request).
 */
export async function supportedEffort(task: Pick<ChildTask, 'parent' | 'signal' | 'model' | 'reasoningEffort'>): Promise<string | undefined> {
  const level = task.reasoningEffort
  if (level === undefined || level === '' || task.model === undefined) return level
  try {
    const info = await task.parent.ctx.llm.resolveModelInfo(task.model.provider, task.model.model, task.signal)
    return info.reasoning?.efforts.some(effort => effort.id === level) === true ? level : undefined
  } catch { return level }
}

/** Whether a thinking level lets the model think: any level but none (`''` and `'off'` name none). */
export function thinksAt(level: string | undefined): boolean {
  return level !== undefined && level !== '' && level !== 'off'
}

/**
 * The thinking level a child's requests end up with: the level accepted for it when it names one, else the chat's own level when it runs on the chat's
 * route, else the model's configured default (its route differs from the chat's, so the chat's level is dropped). Used to tell whether the child's
 * answer shares its output limit with its thinking.
 */
export async function thinkingEffort(task: Pick<ChildTask, 'parent' | 'signal' | 'model'>, reasoningEffort: string | undefined): Promise<string | undefined> {
  if (reasoningEffort !== undefined && reasoningEffort !== '') return reasoningEffort
  const route = task.parent.model?.current()
  if (task.model === undefined) return route?.reasoningEffort
  if (route?.provider === task.model.provider && route.model === task.model.model) return route.reasoningEffort
  try {
    const info = await task.parent.ctx.llm.resolveModelInfo(task.model.provider, task.model.model, task.signal)
    return info.reasoning?.defaultEffort
  } catch { return undefined }
}

/**
 * A JSON text that was cut off, closed after the last whole entry it holds: what a reply that ran into its limit in the middle of a long list still says. Nothing when no such cut makes it JSON.
 */
export function repairedJson(text: string, accepts: (value: unknown) => boolean = () => true): string | undefined {
  const cuts: number[] = []
  // after a closed entry first, and only then before a comma, which may leave an entry half written
  for (const marks of ['}]', ',']) for (let at = text.length - 1, found = 0; at >= 0 && found < 300; at -= 1) if (marks.includes(text[at]!)) { cuts.push(at); found += 1 }
  for (const at of cuts) {
    // a comma is cut off with what follows it; a bracket is kept
    const head = text.slice(0, text[at] === ',' ? at : at + 1)
    const stack: string[] = []
    let inString = false
    for (let index = 0; index < head.length; index += 1) {
      const char = head[index]!
      if (inString) { if (char === '\\') index += 1; else if (char === '"') inString = false; continue }
      if (char === '"') inString = true
      else if (char === '{') stack.push('}')
      else if (char === '[') stack.push(']')
      else if (char === '}' || char === ']') stack.pop()
    }
    if (inString) continue
    const closed = head + stack.reverse().join('')
    try { if (accepts(JSON.parse(closed))) return closed } catch { continue }
  }
  return undefined
}

/** A constrained result was returned only as reasoning, leaving the answer empty. */
export const ANSWERED_IN_THINKING = 'the reply is empty: the answer was written as thinking, which this endpoint does with a constrained reply while the model thinks'

/** A reply that a model wrapped in a code fence, without the fence: the opening one and the closing one at the end. */
function unfenced(text: string): string {
  const open = text.startsWith('```json') ? 7 : text.startsWith('```') ? 3 : 0
  const body = text.slice(open).trimEnd()
  return (body.endsWith('```') ? body.slice(0, -3) : body).trim()
}

/** The result in the last reply of a structured child: its JSON, which must fit the schema; else what is wrong with it. */
export function structuredReply(child: Agent, schema: ObjectJsonSchema, cut = false): { value: unknown } | { problem: string } {
  const message = child.session.snapshotEvents().findLast(event => event.type === 'assistant/message')
  const content = message?.type === 'assistant/message' ? message.data.message.content : []
  const text = unfenced(content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('').trim())
  if (text === '') return { problem: content.some(block => block.type === 'reasoning' && block.text.trim() !== '') ? ANSWERED_IN_THINKING : 'the reply is empty' }
  let value: unknown
  try { value = JSON.parse(text) } catch (error) {
    // the cut that keeps the most is the one after the last whole entry: a cut inside a half-written entry makes JSON that does not fit the schema
    const mended = cut ? repairedJson(text, candidate => validateJsonSchemaValue(schema, candidate).length === 0) : undefined
    if (mended === undefined) return { problem: `the reply is not valid JSON (${error instanceof Error ? error.message : String(error)})` }
    value = JSON.parse(mended)
  }
  const violations = validateJsonSchemaValue(schema, value)
  return violations.length > 0 ? { problem: violations.map(violation => String(violation)).join('; ') } : { value }
}

/** What one run counts and keeps for its trace. */
interface RunStats { calls: number; record: RunCall[]; result?: string; tokens?: TokenCount; requests?: RequestStat[] }

const cut = (value: unknown, limit = MAX_RUN_TEXT): string => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  return text.length > limit ? `${text.slice(0, limit)} ... (${text.length - limit} more characters)` : text
}

async function execute<T>(task: ChildTask, stats: RunStats): Promise<T> {
  const { parent, signal } = task
  const reasoningEffort = await supportedEffort(task)
  const thinking = thinksAt(await thinkingEffort(task, reasoningEffort))
  // A model that thinks spends the same output limit on its thinking first: the estimate of the answer is no budget for the request, its kind's ceiling is.
  const sampling = task.sampling === undefined || !thinking || task.sampling.ceiling === undefined ? task.sampling : { ...task.sampling, maxTokens: task.sampling.ceiling }
  let submitted: { value: unknown } | undefined
  let reminders = 0
  let stopped: (() => void) | undefined
  let giveUp: (() => void) | undefined
  const gaveUp = new Promise<void>((resolve) => { giveUp = resolve })
  let retire: (() => void) | undefined
  let stepsAfterRetire = -1
  let overran = false
  let rambled = false
  let hidden = false
  let toolAttempted = false
  let refusals = 0
  let lastRefusal = ''
  let previous: { name: string; args: string; failed: boolean; repeats: number } | undefined
  const budget = task.maxCalls ?? DEFAULT_MAX_CALLS
  const counted = (tool: ToolDefinition): ToolDefinition => ({
    ...tool,
    execute: async (args, exec) => {
      stats.calls += 1
      const note = (outcome: unknown, failed: boolean): void => { if (stats.record.length < MAX_RUN_CALLS) stats.record.push({ tool: tool.name, args: cut(args), outcome: cut(outcome), failed }) }
      if (stats.calls > budget + MAX_OVERRUN) {
        overran = true
        stopped?.()
      }
      if (stats.calls > budget) { const message = `you have made ${budget} calls: submit your result now and say what is still missing`; note(message, true); throw new Error(message) }
      const signature = JSON.stringify(args)
      const repeats = previous?.name === tool.name && previous.args === signature && previous.failed ? previous.repeats + 1 : 0
      if (repeats >= REPEATS_STOPPED) {
        overran = true
        stopped?.()
      }
      if (repeats >= REPEATS_TOLD) {
        previous = { name: tool.name, args: signature, failed: true, repeats }
        const message = 'this is exactly the call that just failed, with the same arguments, so it fails for the same reasons: read the reasons the last result gave and change the arguments to fix every one of them'
        note(message, true)
        throw new Error(message)
      }
      previous = { name: tool.name, args: signature, failed: false, repeats }
      try {
        const outcome = await tool.execute(args, exec)
        note(outcome, false)
        return outcome
      } catch (error) {
        if (previous !== undefined) previous.failed = true
        note(error instanceof Error ? error.message : String(error), true)
        throw error
      } finally {
        // with a call required at every step, a model that is out of calls but still has tools picks one again; with only the submit tool left it can only submit
        if (stats.calls >= budget) retire?.()
      }
    },
  })
  const submit: ToolDefinition = {
    name: SUBMIT_TOOL,
    description: 'Submit your final result. Call it exactly once, when you are done; the arguments are the result.',
    parameters: task.result as unknown as Record<string, unknown>,
    output: { schema: { type: 'object', properties: { recorded: { type: 'boolean', const: true } }, required: ['recorded'], additionalProperties: false }, render: () => [{ type: 'text', text: 'Result recorded.' }] },
    execute(args, exec) {
      const violations = validateJsonSchemaValue(enforcedSchema(task), args)
      if (violations.length > 0) throw new ToolArgsError(violations)
      const refusal = task.beforeSubmit?.(args)
      if (refusal !== undefined) {
        if (stats.record.length < MAX_RUN_CALLS) stats.record.push({ tool: SUBMIT_TOOL, args: cut(args), outcome: cut(refusal), failed: true })
        refusals += 1
        lastRefusal = refusal
        if (refusals >= MAX_RESULT_REFUSALS) { overran = true; stopped?.() }
        throw new Error(refusal)
      }
      submitted = { value: args }
      stats.result = cut(args, MAX_RUN_PROMPT)
      if (stats.record.length < MAX_RUN_CALLS) stats.record.push({ tool: SUBMIT_TOOL, args: cut(args), outcome: 'Result recorded.', failed: false })
      exec.concludeTurn()
      return Promise.resolve({ recorded: true })
    },
  }

  const childId = SessionId(randomUUID())
  const entry: HelperEntry = {
    persona: `${task.persona}\n\n${task.structured === true ? STRUCTURED_RULE : SUBMIT_RULE}`,
    setup(child) {
      entry.agent = child
      stopped = () => {
        child.cancel({ kind: 'parent' })
        setTimeout(() => { giveUp?.() }, STOP_GRACE_MS)
      }
      const childCtx = child.ctx
      // The tools every agent shares (the story's readers, a working directory) are not the child's: it has its own and what the task lets through.
      childCtx.tools.restrict({ allow: [...(task.external ?? [])] })
      // RC5 can attach desktop instructions in agent scope even after its tools were restricted.
      // Withdraw the section only for children without external tools. Other sessions keep their guidance.
      if (!task.external?.length) childCtx.on('system-prompt/assemble', async (_presentation, _context, next) => {
        const presentation = await next()
        return {
          ...presentation,
          sections: presentation.sections.map(section => section.name === 'computer-use:dsh-cua' ? { ...section, text: '' } : section),
        }
      })
      const registered = (task.tools ?? []).map(tool => childCtx.tools.register(counted(tool)))
      retire = () => {
        for (const dispose of registered) dispose()
        if (stepsAfterRetire < 0) stepsAfterRetire = 0
      }
      let steps = 0
      childCtx.on('agent/pre-step', async (_payload, next) => {
        const decision = await next()
        steps += 1
        if (steps > budget + STEPS_PAST_BUDGET && submitted === undefined) { overran = true; stopped?.() }
        if (stepsAfterRetire < 0) return decision
        stepsAfterRetire += 1
        if (stepsAfterRetire > STEPS_AFTER_RETIRE && submitted === undefined) { overran = true; stopped?.() }
        return decision
      })
      if (task.structured !== true) childCtx.tools.register(submit)
      // restrict() only filters inherited tools. Plugins can add agent-local
      // entries at agent/created. Bound the native root to this task as well.
      const permitted = new Set([...(task.external ?? []), ...(task.tools ?? []).map(tool => tool.name)])
      if (task.structured !== true) permitted.add(SUBMIT_TOOL)
      const allow = childCtx.tools.getAll(child).map(tool => tool.name).filter(name => permitted.has(name))
      installNativeTools(childCtx, { allow })
      childCtx.on('agent/turn-stopping', () => {
        if (submitted !== undefined) return
        if (task.structured === true) {
          // the reply is the result: read it, check it, and send it back with the reasons when it will not do
          const reply = structuredReply(child, enforcedSchema(task), cutOff(child))
          // a reply that ran to the limit but is whole is a result; only one that was cut short is a ramble
          if (cutOff(child) && !('value' in reply)) { rambled = true; overran = true; stopped?.(); return }
          const refusal = 'value' in reply ? task.beforeSubmit?.(reply.value) : reply.problem
          if ('value' in reply && refusal === undefined) {
            submitted = { value: reply.value }
            stats.result = cut(reply.value, MAX_RUN_PROMPT)
            if (stats.record.length < MAX_RUN_CALLS) stats.record.push({ tool: 'reply', args: '', outcome: cut(reply.value), failed: false })
            return
          }
          refusals += 1
          lastRefusal = refusal ?? ''
          if (stats.record.length < MAX_RUN_CALLS) stats.record.push({ tool: 'reply', args: '', outcome: cut(lastRefusal), failed: true })
          if (lastRefusal === ANSWERED_IN_THINKING) { hidden = true; overran = true; stopped?.(); return }
          if (refusals >= MAX_RESULT_REFUSALS) { overran = true; stopped?.(); return }
          child.steer(createUserMessage({ content: [{ type: 'text', text: `That reply cannot be used: ${lastRefusal}\nReply again with the whole result as one JSON object.` }], source: { kind: 'roleplay' } }))
          return
        }
        // text that fills the whole request instead of the call: a reminder would be answered the same way at the same cost
        if (cutOff(child)) { rambled = true; overran = true; stopped?.(); return }
        if (reminders >= MAX_REMINDERS) return
        reminders += 1
        child.steer(createUserMessage({ content: [{ type: 'text', text: `You have not finished: call ${SUBMIT_TOOL} with your result, as the tool lists it.` }], source: { kind: 'roleplay' } }))
      })
      childCtx.tools.guard((exec) => {
        toolAttempted = true
        return submitted === undefined ? undefined : `the result is already submitted, so \`${exec.name}\` is not run`
      })
    },
  }
  helpers.set(childId, entry)
  // The helper's span is where its model requests nest: they are made by an agent DSH runs on its own, which the async context does not reach.
  const tracer = tracerOf(parent.ctx)
  const chat = String(parent.session.id)
  const span = tracer === undefined ? undefined : startHelperSpan(tracer, chat, {
    name: task.persona.split('\n', 1)[0]!.slice(0, 80), kind: 'agent', input: task.prompt,
    metadata: { turn: task.turn ?? currentTurn(parent), session: sessionOfChat(chat), tools: (task.tools ?? []).map(tool => tool.name), external: task.external ?? [] },
  })
  const unlink = span === undefined ? undefined : tracer?.link(String(childId), span.ref)
  if (task.structured === true) {
    const { toolChoice: _unused, ...rest } = sampling ?? {}
    samplings.set(childId, { ...rest, body: { ...rest.body, response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: task.result } } } })
  } else if (sampling !== undefined) samplings.set(childId, sampling)
  try {
    const subagents = parent.ctx.get('subagents')
    if (subagents === undefined) throw new Error('the sub-agent service is not loaded')
    const options = childOptions({ ...task, ...(sampling === undefined ? {} : { sampling }), ...(reasoningEffort === undefined ? { reasoningEffort: '' } : { reasoningEffort }) })
    const activation = await subagents.startActivation({
      provider: 'spawn',
      label: 'roleplay helper',
      childId,
      delivery: 'caller',
      signal,
      parent,
      agentPreset: HELPER_PRESET,
      ...(options === undefined ? {} : { agentOptions: options }),
      prompt: [{ type: 'text', text: task.prompt }, ...(task.images ?? []).map((attachment): ImageBlock => ({ type: 'image', attachment }))],
    })
    try {
      await Promise.race([activation.result, gaveUp])
    } catch (error) {
      if (submitted === undefined && !overran && !signal.aborted) throw error
    } finally {
      if (entry.agent !== undefined) {
        const events = entry.agent.session.snapshotEvents()
        stats.tokens = tokensOf(events)
        stats.requests = requestsOf(events)
      }
      await (overran ? Promise.race([activation.dispose(), new Promise<void>((resolve) => { setTimeout(resolve, STOP_GRACE_MS) })]) : activation.dispose())
    }
  } catch (error) {
    span?.update({ level: 'ERROR', statusMessage: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    helpers.delete(childId)
    samplings.delete(childId)
    unlink?.()
    if (task.transient === true) await discardChild(String(childId), task.parent.session.header?.cwd, entry.agent?.session)
    span?.end({ ...submitted === undefined ? {} : { output: submitted.value }, metadata: { calls: stats.calls, tokens: stats.tokens ?? NO_TOKENS } })
  }
  if (signal.aborted) throw new ChildResultError('cancelled', { key: 'cancelled' })
  if (rambled && submitted === undefined) {
    const limit = task.maxTokens ?? sampling?.maxTokens
    const ceiling = limit === undefined ? 'its model' : `${limit} tokens`
    throw new ChildResultError(`the agent wrote text up to the limit of ${ceiling} and never called ${SUBMIT_TOOL}, and was stopped`,
      { key: 'tokenLimit', ...(limit === undefined ? {} : { limit }), tool: SUBMIT_TOOL }, !toolAttempted && stats.record.length === 0)
  }
  if (hidden && submitted === undefined) throw new Error(ANSWERED_IN_THINKING)
  if (overran && submitted === undefined) {
    if (refusals >= MAX_RESULT_REFUSALS) throw new ChildResultError(`the result was refused ${refusals} times and the agent was stopped; the last reason: ${lastRefusal}`, { key: 'resultRefused', count: refusals, reason: lastRefusal })
    const failed = stats.record.findLast(call => call.failed && call.tool !== SUBMIT_TOOL)
    const why = failed === undefined ? '' : ` The last call that failed was ${failed.tool}: ${failed.outcome.slice(0, 300)}`
    throw new ChildResultError(`the agent went on past its ${budget} calls, or kept repeating a call that failed, without submitting a result and was stopped${why}`, { key: 'callLimit', budget, ...(failed === undefined ? {} : { tool: failed.tool, outcome: failed.outcome.slice(0, 300) }) })
  }
  if (submitted === undefined) {
    const ended = entry.agent?.session.snapshotEvents().findLast(event => event.type === 'turn/end')
    const reason = ended?.type === 'turn/end' ? ended.data.reason : undefined
    if (reason?.kind === 'error') throw new ChildResultError(`the agent failed: ${reason.error.message}`, { key: 'agentFailed', message: reason.error.message })
    throw new ChildResultError(`the agent stopped without submitting a result (${stats.calls} call(s))`, { key: 'noResult', calls: stats.calls })
  }
  return submitted.value as T
}

async function discardChild(child: string, cwd: string | undefined, session: unknown): Promise<void> {
  if (discard === undefined) return
  try { await discard(child, cwd, session) } catch (error) { discardFailed?.(child, error) }
}
