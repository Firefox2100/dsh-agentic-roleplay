import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Calibrations } from '../../../src/host/calibration/calibration.ts'

describe('deployment calibration', () => {
  it('uses registered models, reports progress and persists a recommendation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'calibration-'))
    let clock = 0
    const prompts = new Map<string, number>()
    const llm = {
      listProviders: () => [{ id: 'local', name: 'Local' }],
      listModels: async () => [{ provider: 'local', id: 'model', name: 'Model' }],
      resolveModelInfo: async () => ({ provider: 'local', id: 'model', name: 'Model', context: { contextWindow: 262144 }, reasoning: { efforts: [{ id: 'off' }, { id: 'low' }] } }),
      stream: async function * (request: { system?: string; messages: { content: { text: string }[] }[]; maxTokens: number }) {
        const key = `${request.system ?? ''}\n${request.messages[0]!.content[0]!.text}`
        const seen = prompts.get(key) ?? 0
        prompts.set(key, seen + 1)
        clock += seen > 0 ? 1 : request.messages[0]!.content[0]!.text.length > 200000 ? 20 : 5
        yield { type: 'text-delta', index: 0, text: 'one' }
        yield { type: 'usage', usage: { inputTokens: Math.round(request.messages[0]!.content[0]!.text.length / 4), outputTokens: request.maxTokens } }
        yield { type: 'finish', reason: 'stop' }
      },
    }
    const file = join(root, 'latest.json')
    const service = new Calibrations(llm as never, () => file, () => clock)
    expect(await service.models()).toEqual([{ provider: 'local', model: 'model', name: 'Local / Model', contextWindow: 262144, reasoning: ['off', 'low'] }])
    expect(service.start({ provider: 'local', model: 'model', reasoning: 'off', mode: 'quick' })).toMatchObject({ state: 'running', completed: 0 })
    await vi.waitFor(() => { expect(service.status().state).toBe('done') })
    const status = service.status()
    expect(status).toMatchObject({ state: 'done', report: { schema: 1, request: { provider: 'local', model: 'model', reasoning: 'off', mode: 'quick' }, recommendation: { values: { workingTokens: 65536, retainRatio: 0.5 }, evidence: { workingTokens: 'measured' } } } })
    const warm = [...prompts.entries()].filter(([prompt]) => prompt.startsWith('Deployment calibration roleplay-calibration-local-model.\n'))
    expect(warm).toHaveLength(3)
    expect(warm.every(([, calls]) => calls === 2)).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ schema: 1 })
    await rm(root, { recursive: true, force: true })
  })

  it('does not measure more requests at once than the route may run', async () => {
    const llm = {
      listProviders: () => [],
      listModels: async () => [],
      resolveModelInfo: async () => ({ provider: 'local', id: 'model', name: 'Model', context: { contextWindow: 65536 } }),
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: 'one' }
        yield { type: 'finish', reason: 'stop' }
      },
    }
    const root = await mkdtemp(join(tmpdir(), 'calibration-'))
    const file = join(root, 'latest.json')
    const service = new Calibrations(llm as never, () => file, () => Date.now(), route => route === 'local' ? 2 : undefined)
    service.start({ provider: 'local', model: 'model', mode: 'quick' })
    await vi.waitFor(() => { expect(service.status().state).toBe('done') })
    const status = service.status()
    const concurrency = status.state === 'done' ? status.report.samples.filter(sample => sample.kind === 'concurrency').map(sample => sample.concurrency).sort() : []
    expect(concurrency).toEqual([1, 2, 2])
    await rm(root, { recursive: true, force: true })
  })

  it('stops an in-flight request and records the stopped state', async () => {
    let release: (() => void) | undefined
    const llm = {
      listProviders: () => [],
      listModels: async () => [],
      resolveModelInfo: async () => ({ provider: 'local', id: 'model', name: 'Model', context: { contextWindow: 65536 } }),
      stream: async function * (request: { signal: AbortSignal }) {
        await new Promise<void>((resolve, reject) => {
          release = resolve
          request.signal.addEventListener('abort', () => { reject(request.signal.reason) }, { once: true })
        })
        yield { type: 'finish', reason: 'stop' }
      },
    }
    const service = new Calibrations(llm as never, () => '/unused')
    service.start({ provider: 'local', model: 'model', mode: 'quick' })
    await vi.waitFor(() => { expect(release).toBeTypeOf('function') })
    expect(await service.stop()).toEqual({ state: 'stopped' })
    release?.()
  })
})
