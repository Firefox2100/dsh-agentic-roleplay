import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ReasoningEffortId, type LlmModelInfo, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type { CalibrationModel, CalibrationReport, CalibrationRequest, CalibrationSample, CalibrationStatus } from '../../shared/calibration.ts'

interface Llm {
  listProviders(): readonly { id: string; name: string }[]
  listModels(provider: string): Promise<readonly LlmModelInfo[]>
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<LlmModelInfo & { context?: { contextWindow: number }; reasoning?: { efforts: readonly { id: string }[] } }>
  stream(options: { provider: string; model: string; reasoningEffort?: ReturnType<typeof ReasoningEffortId>; system?: string; messages: { role: 'user'; content: { type: 'text'; text: string }[] }[]; temperature: number; maxTokens: number; signal: AbortSignal }): AsyncIterable<StreamChunk>
}

interface Running {
  status: Extract<CalibrationStatus, { state: 'running' }>
  abort: AbortController
  done: Promise<void>
  samples: CalibrationSample[]
}

const contextsOf = (mode: CalibrationRequest['mode']): number[] => mode === 'quick' ? [4096, 16384, 65536] : [4096, 16384, 65536, 131072, 262144]
const concurrenciesOf = (mode: CalibrationRequest['mode']): number[] => mode === 'quick' ? [1, 2, 4] : [1, 2, 4, 6]
const RETAIN_RATIO = 0.5

/** Past the group's limit a request only waits for its turn: that is a queue time, not a concurrency number. */
function measuredConcurrencies(counts: readonly number[], room: number | undefined): number[] {
  if (room === undefined) return [...counts]
  return counts.filter(count => count <= Math.max(1, room))
}

function synthetic(tokens: number): string {
  const sentence = 'A measured deployment handles this neutral numbered material while preserving its order and punctuation. '
  return sentence.repeat(Math.ceil(tokens * 4 / sentence.length)).slice(0, tokens * 4)
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)]!
}

function recommendation(samples: readonly CalibrationSample[]): CalibrationReport['recommendation'] {
  const good = samples.filter(sample => sample.error === undefined)
  const concurrent = new Map<number, number[]>()
  for (const sample of good.filter(sample => sample.kind === 'concurrency')) concurrent.set(sample.concurrency, [...(concurrent.get(sample.concurrency) ?? []), sample.wallMs])
  const single = median(concurrent.get(1) ?? [])
  let characterConcurrency = 1
  if (single > 0) for (const [count, times] of concurrent) if (median(times) <= single * 1.5) characterConcurrency = Math.max(characterConcurrency, count)

  const warm = good.filter(sample => sample.kind === 'warm').sort((a, b) => a.inputTokens + a.cachedTokens - b.inputTokens - b.cachedTokens)
  const cold = good.filter(sample => sample.kind === 'cold').sort((a, b) => a.inputTokens + a.cachedTokens - b.inputTokens - b.cachedTokens)
  const smallest = cold[0]
  let workingTokens = warm.at(-1)?.requestedContext ?? 65536
  if (smallest !== undefined) {
    for (const sample of warm.filter(row => row.requestedContext > smallest.requestedContext)) {
      const target = sample.requestedContext * RETAIN_RATIO
      const compacted = cold.reduce((best, row) => Math.abs(row.requestedContext - target) < Math.abs(best.requestedContext - target) ? row : best, smallest)
      if (sample.wallMs >= compacted.wallMs * 1.1) { workingTokens = sample.requestedContext; break }
    }
  }
  const pair = median(concurrent.get(2) ?? [])
  return {
    values: { characterConcurrency, workingTokens, retainRatio: RETAIN_RATIO },
    evidence: {
      characterConcurrency: single > 0 ? 'measured' : 'fallback',
      workingTokens: warm.length > 1 && cold.length > 0 ? 'measured' : 'fallback',
      retainRatio: 'measured',
    },
    ...(single > 0 && pair > 0 ? { backgroundConcurrent: pair <= single * 1.25 } : {}),
  }
}

export class Calibrations {
  private running: Running | undefined
  private latest: CalibrationReport | undefined
  private lastStatus: CalibrationStatus = { state: 'idle' }

  constructor(private readonly llm: Llm, private readonly file: () => string, private readonly now = () => Date.now(), private readonly room?: (route: string) => number | undefined) {}

  async load(): Promise<void> {
    try { this.latest = JSON.parse(await readFile(this.file(), 'utf8')) as CalibrationReport; this.lastStatus = { state: 'idle', report: this.latest } } catch { this.latest = undefined; this.lastStatus = { state: 'idle' } }
  }

  async models(): Promise<CalibrationModel[]> {
    const answer: CalibrationModel[] = []
    for (const provider of this.llm.listProviders()) {
      for (const model of await this.llm.listModels(provider.id)) {
        const resolved = await this.llm.resolveModelInfo(provider.id, model.id).catch(() => undefined)
        answer.push({ provider: provider.id, model: model.id, name: `${provider.name} / ${model.name}`, ...(resolved?.context?.contextWindow === undefined ? {} : { contextWindow: resolved.context.contextWindow }), reasoning: resolved?.reasoning?.efforts.map(entry => String(entry.id)) ?? [] })
      }
    }
    return answer
  }

  status(): CalibrationStatus {
    return this.running?.status ?? this.lastStatus
  }

  start(request: CalibrationRequest): CalibrationStatus {
    if (this.running !== undefined) throw new Error('a calibration is already running')
    const contexts = contextsOf(request.mode)
    const concurrencies = measuredConcurrencies(concurrenciesOf(request.mode), this.room?.(request.provider))
    const total = contexts.length * 3 + concurrencies.reduce((sum, count) => sum + count, 0)
    const status: Running['status'] = { state: 'running', completed: 0, total, step: 'checking the model', startedAt: new Date(this.now()).toISOString(), request }
    const run: Running = { status, abort: new AbortController(), done: Promise.resolve(), samples: [] }
    run.done = this.run(run, request, contexts, concurrencies).catch(error => { this.lastStatus = { state: 'failed', error: error instanceof Error ? error.message : String(error) } }).finally(() => { this.running = undefined })
    this.running = run
    return status
  }

  async stop(): Promise<CalibrationStatus> {
    const run = this.running
    if (run === undefined) return this.status()
    run.abort.abort()
    await run.done
    return this.status()
  }

  async dispose(): Promise<void> { await this.stop() }

  private async run(run: Running, request: CalibrationRequest, contexts: number[], concurrencies: number[]): Promise<void> {
    try {
      const model = await this.llm.resolveModelInfo(request.provider, request.model, run.abort.signal)
      const availableContexts = model.context?.contextWindow === undefined ? contexts : contexts.filter(context => context + 256 <= model.context!.contextWindow)
      if (availableContexts.length === 0) throw new Error('the selected model has too little context for calibration')
      run.status.total = availableContexts.length * 3 + concurrencies.reduce((sum, count) => sum + count, 0)
      const warmSeed = `roleplay-calibration-${request.provider}-${request.model}`
      for (const context of availableContexts) {
        if (run.abort.signal.aborted) return
        run.status.step = `cold context: ${context} tokens`
        run.samples.push(await this.measure(request, context, 64, 'cold', 1, crypto.randomUUID(), run.abort.signal))
        run.status.completed += 1
      }
      for (const context of availableContexts) {
        if (run.abort.signal.aborted) return
        run.status.step = `warming context: ${context} tokens`
        await this.measure(request, context, 64, 'warm', 1, warmSeed, run.abort.signal)
        run.status.completed += 1
        if (run.abort.signal.aborted) return
        run.status.step = `cached context: ${context} tokens`
        run.samples.push(await this.measure(request, context, 64, 'warm', 1, warmSeed, run.abort.signal))
        run.status.completed += 1
      }
      for (const concurrency of concurrencies) {
        if (run.abort.signal.aborted) return
        run.status.step = `${concurrency} requests at once`
        const batch = await Promise.all(Array.from({ length: concurrency }, (_, index) => this.measure(request, 16384, 128, 'concurrency', concurrency, `${warmSeed}-${concurrency}-${index}`, run.abort.signal)))
        run.samples.push(...batch)
        run.status.completed += concurrency
      }
      const report: CalibrationReport = { schema: 1, measuredAt: new Date(this.now()).toISOString(), request, samples: run.samples, recommendation: recommendation(run.samples) }
      this.latest = report
      await mkdir(dirname(this.file()), { recursive: true })
      await writeFile(this.file(), `${JSON.stringify(report, null, 2)}\n`)
      this.lastStatus = { state: 'done', report }
    } catch (error) {
      if (!run.abort.signal.aborted) throw error
      this.lastStatus = { state: 'stopped', ...(this.latest === undefined ? {} : { report: this.latest }) }
    }
  }

  private async measure(request: CalibrationRequest, context: number, output: number, kind: CalibrationSample['kind'], concurrency: number, seed: string, signal: AbortSignal): Promise<CalibrationSample> {
    const began = this.now()
    let first: number | undefined
    let usage: TokenUsage | undefined
    try {
      for await (const chunk of this.llm.stream({ provider: request.provider, model: request.model, ...(request.reasoning === undefined || request.reasoning === '' ? {} : { reasoningEffort: ReasoningEffortId(request.reasoning) }), system: `Deployment calibration ${seed}.`, messages: [{ role: 'user', content: [{ type: 'text', text: `${synthetic(context)}\nContinue with a short numbered list.` }] }], temperature: 0, maxTokens: output, signal })) {
        if (first === undefined && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')) first = this.now()
        if (chunk.type === 'usage') usage = chunk.usage
      }
      const ended = this.now()
      return { kind, requestedContext: context, requestedOutput: output, concurrency, wallMs: ended - began, ttftMs: (first ?? ended) - began, inputTokens: usage?.inputTokens ?? 0, cachedTokens: usage?.cacheReadTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 }
    } catch (error) {
      if (signal.aborted) throw error
      return { kind, requestedContext: context, requestedOutput: output, concurrency, wallMs: this.now() - began, ttftMs: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, error: error instanceof Error ? error.message : String(error) }
    }
  }
}
