import { existsSync, readdirSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ImageGenerationService, RequestPriority } from '@dsh-ai-providers/core'
import { sessionDatabase, sessionFolder, type RoleplayState } from '@dsh-agentic-roleplay/state'
import type { GalleryImage } from '../../shared/gallery.ts'
import type { ImageJobList, SceneImageStatus } from '../../shared/images.ts'
import type { TurnOutput } from '../../shared/narration.ts'
import { wordsOf } from '../../shared/narration.ts'
import type { ChatSettings } from '../../shared/settings.ts'
import { artDirectionOf } from '../../shared/art-direction.ts'
import { API_PREFIX } from '../../shared/worlds.ts'
import { chatSessionId, roleplaySessionOf } from '../../shared/chat.ts'
import { describeGalleryImage, galleryFile, listGallery, updateImage, type ImageUpdate } from './gallery.ts'
import { changeImage, remakeImage, type ImageChange } from './generator.ts'
import { recordedWorkflow, storyRendering } from './rendering.ts'
import { maskPng, pngSize, type Box } from './mask.ts'
import { readImageMetadata } from './storage.ts'
import type { Timelines } from '../timeline/service.ts'
import { childSampling, childTrace } from '../agents/child.ts'
import { languageOf, translator } from 'dsh-roleplay-model'
import { runImagePresenter } from './presenter-agent.ts'
import type { ImagePresenterJob, ImagePresenterResult } from './presenter-agent.ts'
import { interpretImage, type ImageAttachments } from './interpreter.ts'
import { worthAPicture } from './worth.ts'
import { saveSetting, settingFacts } from './setting.ts'
import { addToLibrary, addToLibraryOnce } from './library.ts'
import type { Embedder } from '../memory/embedding-index.ts'
import type { TurnStore } from '../orchestration/boundaries.ts'
import { present as showStored, presentedFor } from './presented.ts'
import type { ReuseJob } from './reuse.ts'

/** The same service, whose requests stand where the job's do unless a call says otherwise. */
function withPriority(service: ImageGenerationService, priority: RequestPriority, highRes: boolean): ImageGenerationService {
  return Object.create(service, { generate: { value: (prompt: string, options?: Parameters<ImageGenerationService['generate']>[1]) => service.generate(prompt, { priority, ...highRes ? { highRes } : {}, ...options }) } }) as ImageGenerationService
}

interface ActiveJob {
  node: string
  turn: number
  startedAt: number
  controller: AbortController
  promise: Promise<void>
}

export interface ImageJobsDeps {
  state: Pick<RoleplayState, 'openSession'>
  sessionsDir: () => string
  timelines: Timelines
  service: () => ImageGenerationService | undefined
  agentOf: (chat: string) => Agent | undefined
  settings: (id: string) => ChatSettings
  /** The chat's story as the turn engine reads it; the pictures' reuse asks its settings and words. */
  turnStore?: (chat: string) => TurnStore | undefined
  problem: (message: string) => void
  presenter?: (job: ImagePresenterJob) => Promise<ImagePresenterResult>
  /** DSH's attachment service, which lets a model be shown a picture; none means pictures cannot be described. */
  attachments?: () => ImageAttachments | undefined
  /** Looks for a stored picture that shows the moment, before one is made; the path of the one to show again. */
  reuseExisting?: (job: ReuseJob, signal: AbortSignal) => Promise<string | undefined>
  /** Waits until the picture may be made (the story's own work is done when making it unloads the story's model). */
  beforeGeneration?: (chat: string, signal: AbortSignal) => Promise<void>
  /** The embedding service, when there is one: pictures are then found by meaning as well as words. */
  embedder?: () => Embedder | undefined
  /** Describes one picture of the library; replaced in tests. */
  interpret?: typeof interpretImage
  /** Says whether a moment is worth a picture, for the `important` mode; replaced in tests. */
  worth?: typeof worthAPicture
}

export class ImageJobs {
  private readonly active = new Map<string, ActiveJob>()
  private readonly failures = new Map<string, string>()
  /** When each failure of `failures` happened and at which turn, for the list of jobs. */
  private readonly failedAt = new Map<string, { turn: number; at: number }>()
  private readonly describing = new Map<string, Promise<void>>()
  private readonly interpretFailures = new Map<string, string>()

  constructor(private readonly deps: ImageJobsDeps) {}

  status(id: string, node: string): Promise<SceneImageStatus> {
    this.assertNode(id, node)
    return this.readStatus(id, node)
  }

  async generate(id: string, node: string): Promise<SceneImageStatus> {
    const timelineNode = this.assertNode(id, node)
    const settings = this.deps.settings(id)
    if (settings.images.mode === 'off') throw new Error('scene illustrations are disabled for this chat')
    this.start(id, node, timelineNode.turn, timelineNode.output!, settings, 'foreground', false)
    return await this.readStatus(id, node)
  }

  /** The scene pictures of a story made since `since` (ms), by this computer's clock; all of them without it. */
  private made(id: string, since = 0): number {
    const directory = join(sessionFolder(this.deps.sessionsDir(), id), 'images', 'scenes')
    if (!existsSync(directory)) return 0
    return readdirSync(directory).filter(name => name.endsWith('.png') && (since === 0 || statSync(join(directory, name)).mtimeMs >= since)).length
  }

  /** Why no picture is made on its own after a turn: the story has reached its daily or overall limit. */
  private capReached(id: string, images: { perDay: number; perStory: number }): string | undefined {
    if (images.perStory > 0) {
      const made = this.made(id)
      if (made >= images.perStory) return `no picture was made on its own: the story has ${made} scene pictures, its limit (images.perStory); Generate still makes one`
    }
    if (images.perDay > 0) {
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0)
      const made = this.made(id, midnight.getTime())
      if (made >= images.perDay) return `no picture was made on its own: the story made ${made} today, its limit (images.perDay); Generate still makes one`
    }
    return undefined
  }

  /** A picture of the turn the story stands at, asked for by the player (`/image`): as Generate under that turn. */
  async generateLatest(id: string): Promise<SceneImageStatus> {
    const head = this.deps.timelines.read(id).head
    if (head === null) throw new Error('no turn has been played yet')
    return await this.generate(id, head)
  }

  afterDelivery(chat: string, node: string, output: TurnOutput): void {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    const settings = this.deps.settings(id)
    if (settings.images.mode !== 'every-turn' && settings.images.mode !== 'important') return
    const capped = this.capReached(id, settings.images)
    if (capped !== undefined) {
      this.failures.set(this.key(id, node), capped)
      return
    }
    try { this.start(id, node, this.assertNode(id, node).turn, output, settings, 'background', true, settings.images.mode === 'important') } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.failures.set(this.key(id, node), message)
      this.deps.problem(`image for ${id}/${node} was not started: ${message}`)
    }
  }

  cancel(chat: string): void {
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    this.active.get(id)?.controller.abort()
    this.active.delete(id)
  }

  /** The picture being made for a story, if one is, and the pictures that could not be made, newest first. */
  jobs(id: string): ImageJobList {
    this.assertSession(id)
    const running = this.active.get(id)
    const failed = [...this.failures.entries()].flatMap(([key, message]) => {
      if (!key.startsWith(`${id}/`)) return []
      const node = key.slice(id.length + 1)
      const when = this.failedAt.get(key)
      return [{ node, message, ...(when === undefined ? {} : { turn: when.turn, at: new Date(when.at).toISOString() }) }]
    }).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    return { ...(running === undefined ? {} : { running: { node: running.node, turn: running.turn, startedAt: new Date(running.startedAt).toISOString() } }), failed }
  }

  /** Stops the picture being made for a story. @returns whether one was. */
  stop(id: string): boolean {
    this.assertSession(id)
    const running = this.active.get(id)
    if (running === undefined) return false
    running.controller.abort()
    this.active.delete(id)
    return true
  }

  /** Forgets that a picture of a turn could not be made, so that it is no longer listed. */
  dismiss(id: string, node: string): void {
    this.assertSession(id)
    this.failures.delete(this.key(id, node))
    this.failedAt.delete(this.key(id, node))
  }

  cancelAll(): void {
    for (const job of this.active.values()) job.controller.abort()
    this.active.clear()
  }

  /**
   * @param priority - `foreground` when the player asked for the picture, `background` when it is made on its own after a turn and may wait behind the next one.
   * @param automatic - the picture was not asked for: the library is looked at first, and the pictures the person brought are described before that.
   * @param selective - a helper first says whether the moment is worth a picture at all; when it is not, nothing is made and nothing is reported.
   */
  private start(id: string, node: string, turn: number, output: TurnOutput, settings: ChatSettings, priority: RequestPriority, automatic: boolean, selective = false): void {
    const current = this.active.get(id)
    if (current?.node === node) return
    current?.controller.abort()
    const service = this.deps.service()
    if (service === undefined) throw new Error('no image generation provider is selected')
    const parent = this.deps.agentOf(chatSessionId(id))
    if (parent === undefined) throw new Error('the roleplay agent is not loaded')
    const controller = new AbortController()
    this.failures.delete(this.key(id, node))
    this.failedAt.delete(this.key(id, node))
    const request = wordsOf(output.segments, segment => `${segment.name}: “${segment.text}”`).join('\n')
    const reuse = automatic && settings.images.reuse
    const tr = translator(languageOf(settings.prompts.language))
    const present = async (): Promise<ImagePresenterResult> => { const turns = store(); const story = this.deps.state.openSession(this.deps.sessionsDir(), id); const folder = sessionFolder(this.deps.sessionsDir(), id); return await (this.deps.presenter ?? runImagePresenter)({
      parent, signal: controller.signal, service: withPriority(service, priority, settings.images.highRes), story,
      root: folder, turn, timelineNode: node, request, purpose: 'transient', reuse,
      language: settings.prompts.language, ...(turns === undefined ? {} : { trace: childTrace(turns, 'records', tr('Scene picture')) }), sampling: childSampling(settings, 'records'), referenceMode: settings.images.references, ...storyRendering(folder, artDirectionOf(settings.images)), ...(settings.images.setting.trim() === '' ? { setting: { ...await settingFacts(story, this.deps.sessionsDir()), save: (text: string) => { saveSetting(folder, text) } } } : {}), ...(reuse && this.deps.attachments?.() !== undefined ? { attachments: this.deps.attachments() as ImageAttachments } : {}), ...(reuse && this.deps.embedder?.() !== undefined ? { embedder: this.deps.embedder() as Embedder } : {}), ...(settings.reasoning.children === '' ? {} : { reasoningEffort: settings.reasoning.children }),
    }) }
    const store = (): TurnStore | undefined => this.deps.turnStore?.(chatSessionId(id))
    const begin = (): Promise<unknown> => {
      const make = (): Promise<unknown> => (reuse && settings.images.interpret && this.deps.attachments?.() !== undefined ? this.describePending(id, controller.signal).then(present) : present())
      const waiting = this.deps.beforeGeneration?.(chatSessionId(id), controller.signal)
      return waiting === undefined ? make() : waiting.then(make)
    }
    const makeOrShow = async (): Promise<unknown> => {
      if (selective && !await (this.deps.worth ?? worthAPicture)({ parent, signal: controller.signal, language: settings.prompts.language, moment: request, sampling: childSampling(settings, 'records'), ...(settings.reasoning.children === '' ? {} : { reasoningEffort: settings.reasoning.children }) })) return undefined
      const turns = store()
      const picked = automatic && reuse && turns !== undefined && this.deps.reuseExisting !== undefined ? await this.deps.reuseExisting({ chat: chatSessionId(id), store: turns, root: sessionFolder(this.deps.sessionsDir(), id), moment: request }, controller.signal) : undefined
      if (picked === undefined) return await begin()
      await showStored(sessionFolder(this.deps.sessionsDir(), id), node, { path: picked, reason: 'a stored picture that shows this moment' })
      return undefined
    }
    const promise = makeOrShow().then(() => undefined).catch((error: unknown) => {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      this.failures.set(this.key(id, node), message)
      this.failedAt.set(this.key(id, node), { turn, at: Date.now() })
      this.deps.problem(`image for ${id}/${node} was not made: ${message}`)
    }).finally(() => {
      if (this.active.get(id)?.controller === controller) this.active.delete(id)
    })
    this.active.set(id, { node, turn, startedAt: Date.now(), controller, promise })
  }

  /** The images of a session and why any of the pictures brought could not be described. Describing what is waiting starts on its own. */
  async gallery(id: string): Promise<{ images: GalleryImage[]; failures: Record<string, string> }> {
    this.assertSession(id)
    const images = await listGallery(sessionFolder(this.deps.sessionsDir(), id))
    if (images.some(image => image.pending) && this.deps.settings(id).images.interpret) this.describeInBackground(id)
    return { images, failures: Object.fromEntries(this.interpretFailures) }
  }

  /** Puts a picture the person brought into the library and starts describing it. @returns its path. */
  async upload(id: string, name: string, bytes: Uint8Array): Promise<string> {
    this.assertSession(id)
    const path = await addToLibrary(sessionFolder(this.deps.sessionsDir(), id), bytes, name)
    if (this.deps.settings(id).images.interpret) this.describeInBackground(id)
    return path
  }

  /**
   * Pictures the player sent with a message: each goes into the library (once, whatever its name) and is described there before the turn is played, so that the
   * game master's judgement and the story's records keep it as words. A picture that cannot be described is still kept, with no words.
   */
  async receive(id: string, pictures: readonly { data: Uint8Array; name: string }[], signal: AbortSignal): Promise<{ path: string; description?: string }[]> {
    this.assertSession(id)
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const settings = this.deps.settings(id)
    const attachments = this.deps.attachments?.()
    const parent = this.deps.agentOf(chatSessionId(id))
    const received: { path: string; description?: string }[] = []
    for (const picture of pictures) {
      const { path } = await addToLibraryOnce(folder, picture.data, picture.name)
      const known = (await listGallery(folder)).find(image => image.path === path)
      let description = known !== undefined && !known.pending && (known.description ?? '') !== '' ? known.description : undefined
      if (description === undefined && settings.images.interpret && attachments !== undefined && parent !== undefined && !signal.aborted) {
        try {
          description = (await (this.deps.interpret ?? interpretImage)({
            parent, signal, attachments, story: this.deps.state.openSession(this.deps.sessionsDir(), id), sessionFolder: folder, path, language: settings.prompts.language, model: settings.images.interpreterModel, captioner: settings.images.captioner,
            sampling: childSampling(settings, 'records'), ...(settings.reasoning.children === '' ? {} : { reasoningEffort: settings.reasoning.children }),
          })).description
          this.interpretFailures.delete(path)
        } catch (error) {
          if (signal.aborted) throw error
          const message = error instanceof Error ? error.message : String(error)
          this.interpretFailures.set(path, message)
          this.deps.problem(`${path}, sent by the player, was not described: ${message}`)
        }
      }
      received.push({ path, ...(description === undefined ? {} : { description }) })
    }
    return received
  }

  /** Makes a scene picture of the story again, with its prompt or an edited one, and its seed or a new one: see `remakeImage`. @returns the new picture's path. */
  async remake(id: string, path: string, change: { prompt?: string; sameSeed: boolean }): Promise<string> {
    this.assertSession(id)
    const service = this.deps.service()
    if (service === undefined) throw new Error('no image service is configured')
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const { file } = await galleryFile(folder, path)
    const from = await readImageMetadata(file)
    if (from === undefined) throw new Error(`${path} records nothing it could be made again from`)
    const workflow = recordedWorkflow(folder, from.workflow)
    const made = await remakeImage(service, { root: folder, from, ...(change.prompt === undefined ? {} : { prompt: change.prompt }), sameSeed: change.sameSeed, ...(workflow === undefined ? {} : { workflow }) })
    return relative(join(folder, 'images'), made).split(sep).join('/')
  }

  /** Draws a scene picture of the story again over itself, whole or where the mask is white: see `changeImage`. @returns the new picture's path. */
  async change(id: string, path: string, change: Omit<ImageChange, 'mask'> & { boxes?: Box[] }, signal?: AbortSignal): Promise<string> {
    this.assertSession(id)
    const service = this.deps.service()
    if (service === undefined) throw new Error('no image service is configured')
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    const { file } = await galleryFile(folder, path)
    const from = await readImageMetadata(file)
    if (from === undefined) throw new Error(`${path} is not a picture of the story`)
    const workflow = recordedWorkflow(folder, from.workflow) ?? storyRendering(folder, artDirectionOf(this.deps.settings(id).images)).workflow
    const { boxes, ...asked } = change
    const mask = boxes === undefined ? undefined : new Blob([maskPng(await pngSize(file), boxes)], { type: 'image/png' })
    const made = await changeImage(service, { root: folder, file, from, change: { ...asked, ...(mask === undefined ? {} : { mask }) }, ...(workflow === undefined ? {} : { workflow }), ...(signal === undefined ? {} : { signal }) })
    return relative(join(folder, 'images'), made).split(sep).join('/')
  }

  /** Changes a picture's metadata through the session: see `updateImage`. */
  async update(id: string, path: string, update: ImageUpdate): Promise<GalleryImage> {
    this.assertSession(id)
    const image = await updateImage(sessionFolder(this.deps.sessionsDir(), id), path, update)
    this.interpretFailures.delete(path)
    return image
  }

  private describeInBackground(id: string): void {
    this.describePending(id, new AbortController().signal).catch((error: unknown) => { this.deps.problem(`pictures of ${id} were not described: ${error instanceof Error ? error.message : String(error)}`) })
  }

  /** Describes the pictures of the library that are waiting, one at a time, behind everything a person waits for. One run at a time per session; a picture that fails stays as it was. */
  describePending(id: string, signal: AbortSignal): Promise<void> {
    const running = this.describing.get(id)
    if (running !== undefined) return running
    const run = (async () => {
      const attachments = this.deps.attachments?.()
      const parent = this.deps.agentOf(chatSessionId(id))
      const settings = this.deps.settings(id)
      const folder = sessionFolder(this.deps.sessionsDir(), id)
      const waiting = (await listGallery(folder)).filter(entry => entry.pending)
      if (attachments === undefined || parent === undefined) {
        const reason = attachments === undefined ? 'this DSH profile has no attachment service, so a picture cannot be shown to a model' : 'the story\'s chat is not loaded: open the chat once, then refresh'
        for (const image of waiting) this.interpretFailures.set(image.path, reason)
        return
      }
      for (const image of waiting) {
        if (signal.aborted) return
        try {
          await (this.deps.interpret ?? interpretImage)({
            parent, signal, attachments, story: this.deps.state.openSession(this.deps.sessionsDir(), id), sessionFolder: folder, path: image.path, language: settings.prompts.language, model: settings.images.interpreterModel, captioner: settings.images.captioner,
            sampling: childSampling(settings, 'records'), ...(settings.reasoning.children === '' ? {} : { reasoningEffort: settings.reasoning.children }),
          })
          this.interpretFailures.delete(image.path)
        } catch (error) {
          if (signal.aborted) return
          const message = error instanceof Error ? error.message : String(error)
          this.interpretFailures.set(image.path, message)
          this.deps.problem(`${image.path} was not described: ${message}`)
        }
      }
    })().finally(() => { this.describing.delete(id) })
    this.describing.set(id, run)
    return run
  }

  private assertSession(id: string): void {
    if (!existsSync(sessionDatabase(this.deps.sessionsDir(), id))) throw new Error(`no session "${id}"`)
  }

  private assertNode(id: string, node: string) {
    if (!existsSync(sessionDatabase(this.deps.sessionsDir(), id))) throw new Error(`no session "${id}"`)
    const found = this.deps.timelines.read(id).nodes.find(candidate => candidate.id === node)
    if (found === undefined || found.output === undefined) throw new Error(`there is no delivered turn "${node}"`)
    return found
  }

  private async readStatus(id: string, node: string): Promise<SceneImageStatus> {
    const directory = join(sessionFolder(this.deps.sessionsDir(), id), 'images', 'scenes')
    let files: string[] = []
    try { files = await readdir(directory) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const prefix = `turn-${node}-`
    const found = files.flatMap((file) => {
      const match = file.startsWith(prefix) ? /-(\d{2,3})\.png$/.exec(file) : null
      return match === null ? [] : [{ file, serial: Number(match[1]) }]
    }).sort((a, b) => a.serial - b.serial)
    const images: SceneImageStatus['images'] = await Promise.all(found.map(async ({ file, serial }) => ({
      serial,
      url: `/${API_PREFIX}/sessions/images/file?id=${encodeURIComponent(id)}&node=${encodeURIComponent(node)}&serial=${serial}`,
      details: await describeGalleryImage(sessionFolder(this.deps.sessionsDir(), id), `scenes/${file}`),
    })))
    const folder = sessionFolder(this.deps.sessionsDir(), id)
    for (const shown of await presentedFor(folder, node)) {
      const details = await describeGalleryImage(folder, shown.path).catch(() => undefined)
      images.push({ serial: images.length + 1, url: `/${API_PREFIX}/sessions/gallery/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(shown.path)}`, ...(details === undefined ? {} : { details }), existing: true })
    }
    const active = this.active.get(id)?.node === node
    const message = this.failures.get(this.key(id, node))
    return { node, mode: this.deps.settings(id).images.mode, state: active ? 'generating' : images.length > 0 ? 'ready' : message === undefined ? 'absent' : 'failed', images, ...(message === undefined || images.length > 0 ? {} : { message }) }
  }

  private key(id: string, node: string): string { return `${id}/${node}` }
}
