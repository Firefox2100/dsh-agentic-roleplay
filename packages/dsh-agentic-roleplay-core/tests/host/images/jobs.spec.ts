import { mkdir, utimes, rm, writeFile } from 'node:fs/promises'
import { readSettings } from '../../../src/host/sessions/settings.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ImageGenerationService, type ImageCapabilities, type ImageGenerationOptions, type ImageGenerationResult } from '@dsh-ai-providers/core'
import { createSessionStore, sessionDatabase } from '@dsh-agentic-roleplay/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addToLibrary } from '../../../src/host/images/library.ts'
import { present, presentedFor } from '../../../src/host/images/presented.ts'
import { updateImage } from '../../../src/host/images/gallery.ts'
import { ImageJobs } from '../../../src/host/images/jobs.ts'
import { generateTransientImage } from '../../../src/host/images/generator.ts'
import type { ImagePresenterJob } from '../../../src/host/images/presenter-agent.ts'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'
import type { Timeline } from '../../../src/shared/timeline.ts'

const roots: string[] = []
const TEST_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

class Images extends ImageGenerationService {
  readonly provider = 'test'
  readonly model = 'paint'
  generate(): Promise<ImageGenerationResult> { throw new Error('the fake author does not call the provider') }
}

class EditingImages extends ImageGenerationService {
  readonly provider = 'test'
  readonly model = 'paint'
  readonly asked: { prompt: string; options: ImageGenerationOptions & { edit?: { mask?: Blob; strength?: number } } }[] = []
  override capabilities(): ImageCapabilities {
    return { negativePrompt: true, seed: true, size: true, steps: true, references: 'none', maxCount: 1, formats: ['image/png'], edit: 'inpaint' } as ImageCapabilities
  }
  async generate(prompt: string, options: ImageGenerationOptions = {}): Promise<ImageGenerationResult> {
    this.asked.push({ prompt, options: options as ImageGenerationOptions & { edit?: { mask?: Blob; strength?: number } } })
    return { model: this.model, images: [{ data: new Blob([TEST_PNG], { type: 'image/png' }), mediaType: 'image/png' }] }
  }
}

async function fixture(mode: 'off' | 'manual' | 'important' | 'every-turn' = 'manual', extra: Partial<ConstructorParameters<typeof ImageJobs>[0]> = {}) {
  const directory = join(tmpdir(), `image-jobs-${process.pid}-${Date.now()}-${Math.random()}`)
  roots.push(directory)
  const id = '11111111-1111-4111-8111-111111111111'
  await mkdir(join(directory, id), { recursive: true })
  await writeFile(sessionDatabase(directory, id), '')
  const story = createSessionStore(':memory:', { id, name: 'S', world: { id: 'w', name: 'W' } })
  const output = { segments: [{ type: 'narration' as const, text: 'Rain crosses the empty street.' }], repaired: false }
  const timeline: Timeline = { version: 1, head: 'n1', next: 2, nodes: [{ id: 'n1', parent: null, turn: 3, userSeq: 1, createdAt: 'now', player: 'wait', output }] }
  let release: (() => void) | undefined
  const author = vi.fn((job: ImagePresenterJob) => new Promise<{ summary: string; images: string[] }>((resolve, reject) => {
    release = () => resolve({ summary: 'done', images: [] })
    job.signal.addEventListener('abort', () => { reject(job.signal.reason) }, { once: true })
  }))
  const problem = vi.fn()
  const jobs = new ImageJobs({
    state: { openSession: () => story } as never, sessionsDir: () => directory,
    timelines: { read: () => timeline } as never, service: () => new Images(), agentOf: () => ({}) as Agent,
    settings: () => ({ ...DEFAULT_SETTINGS, images: { ...DEFAULT_SETTINGS.images, mode } }), problem, presenter: author, ...extra,
  })
  return { id, directory, output, author, jobs, problem, release: () => { release?.() } }
}

describe('scene image jobs', () => {
  it('starts one manual job for a timeline node and exposes its state', async () => {
    const { id, author, jobs, release } = await fixture()
    expect(await jobs.generate(id, 'n1')).toMatchObject({ node: 'n1', mode: 'manual', state: 'generating' })
    expect(await jobs.generate(id, 'n1')).toMatchObject({ state: 'generating' })
    await vi.waitFor(() => { expect(author).toHaveBeenCalledTimes(1) })
    expect(author.mock.calls[0]?.[0]).toMatchObject({ turn: 3, timelineNode: 'n1', purpose: 'transient', request: 'Rain crosses the empty street.' })
    release()
    await vi.waitFor(async () => { expect((await jobs.status(id, 'n1')).state).toBe('absent') })
  })

  it('in important mode asks a helper first and makes a picture only when the moment is worth one', async () => {
    const no = await fixture('important', { worth: vi.fn(() => Promise.resolve(false)) })
    no.jobs.afterDelivery(`session-${no.id}`, 'n1', no.output)
    await vi.waitFor(() => { expect((no.jobs as unknown as { active: Map<string, unknown> }).active.size).toBe(0) })
    expect(no.author).not.toHaveBeenCalled()
    const yes = await fixture('important', { worth: vi.fn(() => Promise.resolve(true)) })
    yes.jobs.afterDelivery(`session-${yes.id}`, 'n1', yes.output)
    await vi.waitFor(() => { expect(yes.author).toHaveBeenCalledTimes(1) })
    yes.release()
  })

  it('runs automatically only in every-turn mode and cancels with the chat', async () => {
    const { id, output, author, jobs } = await fixture('every-turn')
    jobs.afterDelivery(`session-${id}`, 'n1', output)
    await vi.waitFor(() => { expect(author).toHaveBeenCalledTimes(1) })
    const signal = author.mock.calls[0]![0].signal
    jobs.cancel(`session-${id}`)
    expect(signal.aborted).toBe(true)
  })

  it('makes no picture on its own past the day\'s limit, and says so; one asked for is still made', async () => {
    const { id, directory, output, author, jobs, release } = await fixture('every-turn', { settings: () => ({ ...DEFAULT_SETTINGS, images: { ...DEFAULT_SETTINGS.images, mode: 'every-turn', perDay: 2 } }) })
    await mkdir(join(directory, id, 'images', 'scenes'), { recursive: true })
    for (const name of ['turn-a-01.png', 'turn-b-01.png']) await writeFile(join(directory, id, 'images', 'scenes', name), '')
    jobs.afterDelivery(`session-${id}`, 'n1', output)
    expect(author).not.toHaveBeenCalled()
    expect((await jobs.status(id, 'n1')).message).toMatch(/limit \(images\.perDay\)/)
    await jobs.generate(id, 'n1')
    await vi.waitFor(() => { expect(author).toHaveBeenCalledTimes(1) })
    release()
  })

  it('makes no picture on its own once the story holds its limit of scene pictures, whatever day they were made', async () => {
    const { id, directory, output, author, jobs } = await fixture('every-turn', { settings: () => ({ ...DEFAULT_SETTINGS, images: { ...DEFAULT_SETTINGS.images, mode: 'every-turn', perStory: 2 } }) })
    const scenes = join(directory, id, 'images', 'scenes')
    await mkdir(scenes, { recursive: true })
    for (const name of ['turn-a-01.png', 'turn-b-01.png']) await writeFile(join(scenes, name), '')
    await utimes(join(scenes, 'turn-a-01.png'), new Date(2000, 0, 1), new Date(2000, 0, 1))
    jobs.afterDelivery(`session-${id}`, 'n1', output)
    expect(author).not.toHaveBeenCalled()
    expect((await jobs.status(id, 'n1')).message).toMatch(/limit \(images\.perStory\)/)
  })

  it('lists the picture being made and stops it, and lists one that failed until it is dismissed', async () => {
    const { id, output, author, jobs, release } = await fixture('every-turn')
    jobs.afterDelivery(`session-${id}`, 'n1', output)
    await vi.waitFor(() => { expect(author).toHaveBeenCalledTimes(1) })
    expect(jobs.jobs(id).running).toMatchObject({ node: 'n1' })
    expect(jobs.stop(id)).toBe(true)
    expect(jobs.jobs(id).running).toBeUndefined()
    expect(jobs.stop(id)).toBe(false)
    release()
  })

  it('waits for the story\'s own work before it makes a picture when told to,', async () => {
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { open = resolve })
    const waiting = await fixture('every-turn', { beforeGeneration: () => gate })
    waiting.jobs.afterDelivery(`session-${waiting.id}`, 'n1', waiting.output)
    await Promise.resolve()
    expect(waiting.author).not.toHaveBeenCalled()
    open()
    await vi.waitFor(() => { expect(waiting.author).toHaveBeenCalledTimes(1) })
  })

  it('shows a stored picture instead of starting the presenter when one shows the moment, for a picture made on its own only', async () => {
    const reuseExisting = vi.fn(async (_job: { moment: string }) => 'library/bar.png')
    const beforeGeneration = vi.fn(async () => undefined)
    const automatic = await fixture('every-turn', { reuseExisting, beforeGeneration, turnStore: () => ({ settings: () => ({ models: { records: '' }, diagnostics: { keepRuns: false } }), recordActivity: () => undefined }) as never })
    automatic.jobs.afterDelivery(`session-${automatic.id}`, 'n1', automatic.output)
    await vi.waitFor(async () => { expect((await presentedFor(join(automatic.directory, automatic.id), 'n1')).map(entry => entry.path)).toEqual(['library/bar.png']) })
    expect(automatic.author).not.toHaveBeenCalled()
    expect(beforeGeneration).not.toHaveBeenCalled()
    expect(reuseExisting.mock.calls[0]![0]).toMatchObject({ moment: 'Rain crosses the empty street.' })
    const requested = await fixture('manual', { reuseExisting, turnStore: () => ({ settings: () => ({ models: { records: '' }, diagnostics: { keepRuns: false } }), recordActivity: () => undefined }) as never })
    await requested.jobs.generate(requested.id, 'n1')
    expect(requested.author).toHaveBeenCalledTimes(1)
    expect(reuseExisting).toHaveBeenCalledTimes(1)
  })

  it('asks the provider for what the player requested ahead of what a turn started on its own', async () => {
    const manual = await fixture()
    await manual.jobs.generate(manual.id, 'n1')
    const automatic = await fixture('every-turn')
    automatic.jobs.afterDelivery(`session-${automatic.id}`, 'n1', automatic.output)
    await vi.waitFor(() => { expect(manual.author).toHaveBeenCalled(); expect(automatic.author).toHaveBeenCalled() })
    const seen: unknown[] = []
    const record = (author: typeof manual.author) => {
      const service = author.mock.calls[0]![0].service as unknown as { generate(prompt: string, options?: object): unknown }
      return service
    }
    for (const fixtureOf of [manual, automatic]) {
      const service = record(fixtureOf.author)
      Object.getPrototypeOf(service).generate = (_prompt: string, options: object) => { seen.push(options); return Promise.resolve({}) }
    }
    expect(seen).toEqual([])
    await (record(manual.author) as { generate(prompt: string): Promise<unknown> }).generate('p')
    await (record(automatic.author) as { generate(prompt: string): Promise<unknown> }).generate('p')
    expect(seen).toEqual([{ priority: 'foreground' }, { priority: 'background' }])
  })

  it('refuses manual generation when illustrations are off', async () => {
    const { id, jobs } = await fixture('off')
    await expect(jobs.generate(id, 'n1')).rejects.toThrow(/disabled/)
  })

  it('generates the latest turn and refuses when a story has no turns', async () => {
    const latest = await fixture()
    await expect(latest.jobs.generateLatest(latest.id)).resolves.toMatchObject({ node: 'n1', state: 'generating' })
    latest.release()

    const empty = await fixture('manual', { timelines: { read: () => ({ version: 1, head: null, next: 1, nodes: [] }) } as never })
    await expect(empty.jobs.generateLatest(empty.id)).rejects.toThrow(/no turn has been played/)
  })

  it('reports a job that fails, then dismisses it', async () => {
    const failed = await fixture('manual', { presenter: () => Promise.reject(new Error('renderer unavailable')) })
    await failed.jobs.generate(failed.id, 'n1')
    await vi.waitFor(() => { expect(failed.jobs.jobs(failed.id).failed).toHaveLength(1) })
    expect(failed.jobs.jobs(failed.id).failed[0]).toMatchObject({ node: 'n1', turn: 3, message: 'renderer unavailable', at: expect.any(String) })
    expect(failed.problem).toHaveBeenCalledWith(expect.stringContaining('renderer unavailable'))
    failed.jobs.dismiss(failed.id, 'n1')
    expect(failed.jobs.jobs(failed.id).failed).toEqual([])
  })

  it('records a failure when an automatic job cannot start', async () => {
    const unavailable = await fixture('every-turn', { service: () => undefined })
    unavailable.jobs.afterDelivery(`session-${unavailable.id}`, 'n1', unavailable.output)
    expect(unavailable.jobs.jobs(unavailable.id).failed).toEqual([{ node: 'n1', message: 'no image generation provider is selected' }])
    expect(unavailable.problem).toHaveBeenCalledWith(expect.stringContaining('was not started'))
  })

  it('cancels every active job during shutdown', async () => {
    const active = await fixture()
    await active.jobs.generate(active.id, 'n1')
    const signal = active.author.mock.calls[0]![0].signal
    active.jobs.cancelAll()
    expect(signal.aborted).toBe(true)
    expect(active.jobs.jobs(active.id).running).toBeUndefined()
  })
})

describe('pictures the person brings', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

  it('are described in the background once added, and stay as they were when no model can read them', async () => {
    const interpret = vi.fn(async (job: { sessionFolder: string; path: string }) => updateImage(job.sessionFolder, job.path, { description: 'A foggy dock.' }))
    const { id, jobs } = await fixture('manual', { attachments: () => ({ saveImage: vi.fn() }) as never, interpret: interpret as never })
    const path = await jobs.upload(id, 'dock.png', PNG)
    await jobs.describePending(id, new AbortController().signal)
    expect(interpret).toHaveBeenCalledTimes(1)
    expect((await jobs.gallery(id)).images.find(image => image.path === path)).toMatchObject({ description: 'A foggy dock.', reusable: true })

    const without = await fixture('manual')
    const other = await without.jobs.upload(without.id, 'dock.png', PNG)
    await without.jobs.describePending(without.id, new AbortController().signal)
    expect((await without.jobs.gallery(without.id)).images.find(image => image.path === other)).toMatchObject({ pending: true })
  })

  it('say why when nothing can describe them: no attachment service, or a chat that is not loaded', async () => {
    const noService = await fixture('manual')
    const first = await noService.jobs.upload(noService.id, 'a.png', PNG)
    await noService.jobs.describePending(noService.id, new AbortController().signal)
    expect((await noService.jobs.gallery(noService.id)).failures[first]).toMatch(/no attachment service/)

    const noChat = await fixture('manual', { attachments: () => ({}) as never, agentOf: () => undefined })
    const second = await noChat.jobs.upload(noChat.id, 'a.png', PNG)
    await noChat.jobs.describePending(noChat.id, new AbortController().signal)
    expect((await noChat.jobs.gallery(noChat.id)).failures[second]).toMatch(/chat is not loaded/)
  })

  it('that the player sends are kept once and described before the turn, and kept without words when nothing reads them', async () => {
    const interpret = vi.fn(async (job: { sessionFolder: string; path: string }) => updateImage(job.sessionFolder, job.path, { description: 'A map of the harbour.' }))
    const { id, jobs } = await fixture('manual', { attachments: () => ({ saveImage: vi.fn() }) as never, interpret: interpret as never })
    const signal = new AbortController().signal
    expect(await jobs.receive(id, [{ data: PNG, name: 'sent-1.png' }], signal)).toEqual([{ path: expect.stringMatching(/^library\//) as unknown as string, description: 'A map of the harbour.' }])
    const again = await jobs.receive(id, [{ data: PNG, name: 'other.png' }], signal)
    expect(again[0]?.description).toBe('A map of the harbour.')
    expect(interpret).toHaveBeenCalledTimes(1)

    const without = await fixture('manual')
    expect(await without.jobs.receive(without.id, [{ data: PNG, name: 'sent-1.png' }], signal)).toEqual([{ path: expect.any(String) as unknown as string }])
  })

  it('that fail to be described are listed with the reason and tried again by the next run', async () => {
    let fail = true
    const interpret = vi.fn(async (job: { sessionFolder: string; path: string }) => { if (fail) throw new Error('the model cannot read images'); return updateImage(job.sessionFolder, job.path, { description: 'ok' }) })
    const { id, jobs } = await fixture('manual', { attachments: () => ({}) as never, interpret: interpret as never })
    const path = await jobs.upload(id, 'a.png', PNG)
    await jobs.describePending(id, new AbortController().signal)
    expect((await jobs.gallery(id)).failures).toEqual({ [path]: 'the model cannot read images' })
    fail = false
    await jobs.describePending(id, new AbortController().signal)
    const after = await jobs.gallery(id)
    expect(after.failures).toEqual({})
    expect(after.images[0]?.description).toBe('ok')
  })

  it('make an automatic picture look in the library first, and a requested one never', async () => {
    const automatic = await fixture('every-turn')
    automatic.jobs.afterDelivery(`session-${automatic.id}`, 'n1', automatic.output)
    await vi.waitFor(() => { expect(automatic.author).toHaveBeenCalled() })
    expect(automatic.author.mock.calls[0]![0]).toMatchObject({ reuse: true })
    const requested = await fixture('manual')
    await requested.jobs.generate(requested.id, 'n1')
    await vi.waitFor(() => { expect(requested.author).toHaveBeenCalled() })
    expect(requested.author.mock.calls[0]![0]).toMatchObject({ reuse: false })
    const off = await fixture('every-turn')
    ;(off.jobs as unknown as { deps: { settings: () => unknown } }).deps.settings = () => ({ ...DEFAULT_SETTINGS, images: { ...DEFAULT_SETTINGS.images, mode: 'every-turn', reuse: false } })
    off.jobs.afterDelivery(`session-${off.id}`, 'n1', off.output)
    await vi.waitFor(() => { expect(off.author).toHaveBeenCalled() })
    expect(off.author.mock.calls[0]![0]).toMatchObject({ reuse: false })
  })

  it('show an existing image for a turn in its status', async () => {
    const { id, directory, jobs } = await fixture('manual')
    const path = await addToLibrary(join(directory, id), PNG, 'a.png')
    await updateImage(join(directory, id), path, { description: 'A dock.' })
    await present(join(directory, id), 'n1', { path, reason: 'same dock' })
    expect(await jobs.status(id, 'n1')).toMatchObject({ state: 'ready', images: [{ serial: 1, existing: true, details: { path, description: 'A dock.' } }] })
  })

  it('remakes, edits, and updates a generated scene picture through the story service', async () => {
    const service = new EditingImages()
    const current = await fixture('manual', { service: () => service })
    const folder = join(current.directory, current.id)
    const file = await generateTransientImage(service, {
      root: folder, timelineNode: 'n1', turn: 3, serial: 1, scene: 'Rain crosses the street.',
      subjects: [{ kind: 'character', localId: 1, name: 'Mira', identity: { subjectKind: 'character', subjectId: 1, description: 'A courier.', tags: ['black hair'], negativeTags: [], version: 1, updatedAt: 'now' }, transient: '' }],
    })
    expect(file).toBe(join(folder, 'images', 'scenes', 'turn-n1-01.png'))

    const remade = await current.jobs.remake(current.id, 'scenes/turn-n1-01.png', { prompt: 'Rain at dusk.', sameSeed: false })
    expect(remade).toBe('scenes/turn-n1-02.png')
    const changed = await current.jobs.change(current.id, remade, { prompt: 'Rain and a red umbrella.', strength: 0.5, boxes: [{ x: 0, y: 0, width: 1, height: 1 }] })
    expect(changed).toBe('scenes/turn-n1-03.png')
    expect(service.asked.at(-1)?.options.edit).toMatchObject({ strength: 0.5, mask: expect.any(Blob) })

    const updated = await current.jobs.update(current.id, changed, { description: 'A red umbrella in the rain.' })
    expect(updated).toMatchObject({ path: changed, description: 'A red umbrella in the rain.' })
  })
})

describe('the setting of a story\'s pictures', () => {
  it('asks the agent to set it from the world when the story has none, and keeps what it chose in the story\'s settings', async () => {
    const { id, directory, author, jobs } = await fixture()
    await mkdir(join(directory, '..', 'worlds', 'w'), { recursive: true })
    await writeFile(join(directory, '..', 'worlds', 'w', 'world.json'), JSON.stringify({ name: 'W', description: 'A harbour town in the age of sail.' }))
    ;(jobs as unknown as { deps: { state: unknown } }).deps.state = { openSession: () => createSessionStore(':memory:', { id, name: 'S', world: { id: 'w', name: 'W', source: 'worlds/w' } }) }
    await jobs.generate(id, 'n1')
    await vi.waitFor(() => { expect(author).toHaveBeenCalled() })
    const job = author.mock.calls[0]![0]
    expect(job.setting?.world).toBe('World: W.\nA harbour town in the age of sail.')
    job.setting!.save('age of sail, harbour town')
    expect(readSettings(join(directory, id)).images.setting).toBe('age of sail, harbour town')
  })

  it('leaves it alone when the story has one', async () => {
    const { id, author, jobs } = await fixture()
    ;(jobs as unknown as { deps: { settings: () => unknown } }).deps.settings = () => ({ ...DEFAULT_SETTINGS, images: { ...DEFAULT_SETTINGS.images, setting: 'present day' } })
    await jobs.generate(id, 'n1')
    await vi.waitFor(() => { expect(author).toHaveBeenCalled() })
    expect(author.mock.calls[0]![0].setting).toBeUndefined()
  })
})
