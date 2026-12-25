import { randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { pictureAsPng } from './copies.ts'
import type { ImageCapabilities, ImageGenerationOptions, ImageGenerationService } from '@dsh-ai-providers/core'
import type { VisualIdentity, VisualSubjectKind } from 'dsh-roleplay-model'
import { ART_DIRECTION_DEFAULTS, sizeFor, type ArtDirection, type PictureShape } from '../../shared/art-direction.ts'
import { compilePrompt, type CompiledRegion, type PictureBackground, type PictureParts } from './compile.ts'
import { workflowProblem, type FoundWorkflow } from './workflows.ts'
import { IMAGE_SCHEMA, linkOrCopy, nextSceneSerial, readImageMetadata, referenceImagePath, sceneImagePath, writeImage, type EntityImageAddress, type VisualImageMetadata, type VisualImageSubject } from './storage.ts'

/** How every picture of a world or story looks, the library workflow it is drawn with, and a seed to repeat one picture with. */
export interface Rendering {
  direction?: Partial<ArtDirection>
  /** The document the direction's `workflow` names, found in the library by the caller. */
  workflow?: FoundWorkflow
  seed?: number
}

export interface ReferenceImageRequest extends Rendering {
  root: string
  subject: VisualImageSubject
  identity: VisualIdentity
  /** Composition for this picture only; the shared style is the direction's. */
  artDirection?: string
  /** A person's gender and apparent age as the story records them. */
  person?: Person
  signal?: AbortSignal
}

export interface Person { gender?: string; age?: string }

/** A reference picture of one subject of a request, by that subject's place in the request's subjects. */
export interface SubjectReference { data: Blob; description?: string; subject?: number }

export interface TransientSubject extends VisualImageSubject {
  identity: VisualIdentity
  /** Only what differs for this image: expression, clothing, condition, activity, pose and interaction. */
  transient: string
  /** A person's look in this picture without its clothes, and the clothes apart (the story's worn things, else the usual attire). */
  look?: string[]
  attire?: string[]
  person?: Person
}

export interface TransientImageRequest extends Rendering {
  root: string
  timelineNode: string
  turn: number
  serial: number
  segment?: number
  scene: string
  subjects: TransientSubject[]
  /** Camera and composition for this picture only; the shared style is the direction's. */
  artDirection?: string
  /** Reference pictures, each with the place in `subjects` of the one it shows. */
  references?: SubjectReference[]
  /** The place behind the subjects, when none of them is a place. */
  place?: PictureBackground
  /** Whether the picture may be shown again in a later scene: true when it shows a place, a lasting look or a repeatable mood rather than a one-off event. */
  reusable?: boolean
  signal?: AbortSignal
}

const unique = (values: readonly string[]): string[] => [...new Set(values.map(value => value.trim()).filter(value => value !== ''))]

/** What a reference image shows: the subject and its stable look. */
export function referenceDescription(request: Pick<ReferenceImageRequest, 'subject' | 'identity'>): string {
  return `${request.subject.name} (${request.subject.kind}): ${request.identity.description}`.trim()
}

/** What a scene image shows: the established moment, then how each subject looks in it. */
export function transientDescription(request: Pick<TransientImageRequest, 'scene' | 'subjects'>): string {
  return [request.scene.trim(), ...request.subjects.map(subject => (subject.transient.trim() === '' ? undefined : `${subject.name}: ${subject.transient.trim()}`))].filter(part => part !== undefined && part !== '').join('\n')
}

const personParts = (person: Person | undefined): { gender?: string; age?: string } => ({ ...(person?.gender === undefined ? {} : { gender: person.gender }), ...(person?.age === undefined ? {} : { age: person.age }) })

function referenceParts(request: Pick<ReferenceImageRequest, 'subject' | 'identity' | 'artDirection' | 'person'>): Omit<PictureParts, 'quality' | 'style'> {
  const { subject, identity } = request
  return { purpose: 'reference', subjects: [{ kind: subject.kind, name: subject.name, description: identity.description, tags: identity.tags, ...personParts(request.person) }], ...(request.artDirection === undefined ? {} : { composition: request.artDirection }), avoided: identity.negativeTags }
}

/** The prompt of a reference picture for a service that has no negative prompt. */
export function referencePrompt(request: Pick<ReferenceImageRequest, 'subject' | 'identity' | 'artDirection' | 'direction' | 'person'>): string {
  return composed(BASIC_IMAGE, referenceParts(request), shapeOf(request.subject.kind), request.direction).prompt
}

/** What one subject must not look like may well be what another in the same picture does look like, so a trait that any subject has is not avoided. */
function avoidedIn(subjects: TransientImageRequest['subjects']): string[] {
  const wanted = new Set(subjects.flatMap(subject => [...subject.identity.tags, ...(subject.look ?? []), ...(subject.attire ?? [])].map(tag => tag.trim().toLowerCase())))
  return [...new Set(subjects.flatMap(subject => subject.identity.negativeTags))].filter(tag => !wanted.has(tag.trim().toLowerCase()))
}

function transientParts(request: Pick<TransientImageRequest, 'scene' | 'subjects' | 'artDirection' | 'place'>): Omit<PictureParts, 'quality' | 'style'> {
  return {
    purpose: 'scene', scene: request.scene, ...(request.place === undefined ? {} : { place: request.place }),
    subjects: request.subjects.map(subject => ({ kind: subject.kind, name: subject.name, description: subject.identity.description, tags: subject.look ?? subject.identity.tags, ...(subject.attire === undefined ? {} : { attire: subject.attire }), transient: subject.transient, ...personParts(subject.person) })),
    ...(request.artDirection === undefined ? {} : { composition: request.artDirection }), avoided: avoidedIn(request.subjects),
  }
}

/** The prompt of a scene picture for a service that has no negative prompt. */
export function transientPrompt(request: Pick<TransientImageRequest, 'scene' | 'subjects' | 'artDirection' | 'direction' | 'place'>): string {
  return composed(BASIC_IMAGE, transientParts(request), 'wide', request.direction).prompt
}

/** What a service that says nothing of itself is taken to do: an image service from before capabilities existed. */
const BASIC_IMAGE: ImageCapabilities = { negativePrompt: false, seed: false, size: false, steps: false, references: 'none', maxCount: 1, formats: ['image/png'] }

export function capabilitiesOf(service: ImageGenerationService): Capabilities {
  return typeof (service as { capabilities?: unknown }).capabilities === 'function' ? service.capabilities() : BASIC_IMAGE
}

/** People are drawn upright, places wide, things square. */
export function shapeOf(kind: VisualSubjectKind): PictureShape {
  return kind === 'character' ? 'portrait' : kind === 'location' ? 'wide' : 'square'
}

/** What a picture was asked with beyond its prompt, kept in its file so that it can be made again. */
export interface RenderRecord { negativePrompt?: string; size?: string; seed?: number; steps?: number; regions?: { prompt: string; x: number; y: number; width: number; height: number }[]; workflow?: string; workflowParams?: Record<string, string | number | boolean> }

/** A part of a picture with a prompt of its own; `@dsh-ai-providers/core` from 0.8.1 types it, typed here so that an older core still builds. */
interface Region { prompt: string; x: number; y: number; width: number; height: number; references?: number[] }
type Options = ImageGenerationOptions & { regions?: Region[]; edit?: { image: Blob; mask?: Blob; strength?: number } }
type Capabilities = ImageCapabilities & { regions?: number; identity?: boolean; workflows?: { format: string }; edit?: 'repaint' | 'inpaint' }

interface Composed { prompt: string; options: Options; record: RenderRecord; regions?: CompiledRegion[] }

/**
 * Puts a picture's request together for one service, written the way its model reads (`promptStyle`).
 * What it must not show goes to the negative prompt where the service has one; only sentences may carry it otherwise, as an
 * "Avoid:" line, because in a tag list a diffusion model reads the tag as a wish for it.
 */
function composed(capabilities: Capabilities, parts: Omit<PictureParts, 'quality' | 'style'>, shape: PictureShape, given: Partial<ArtDirection> = {}, seed?: number, workflow?: FoundWorkflow): Composed {
  const direction = { ...ART_DIRECTION_DEFAULTS, ...given }
  const compiled = compilePrompt({ ...parts, quality: direction.quality, style: direction.style, setting: direction.setting, avoided: [...parts.avoided, direction.negative] }, { style: direction.promptStyle, tokens: direction.promptTokens, regions: capabilities.regions ?? 0 })
  const avoidLine = !capabilities.negativePrompt && compiled.negative !== '' && direction.promptStyle === 'natural' ? `\nAvoid: ${compiled.negative}.` : ''
  const record: RenderRecord = {
    ...(capabilities.negativePrompt && compiled.negative !== '' ? { negativePrompt: compiled.negative } : {}),
    ...(capabilities.size ? { size: sizeFor(direction, shape) } : {}),
    ...(capabilities.seed ? { seed: seed ?? randomInt(0, 2 ** 31 - 1) } : {}),
    ...(capabilities.steps && direction.steps > 0 ? { steps: direction.steps } : {}),
  }
  if (compiled.regions !== undefined) record.regions = compiled.regions.map(({ subject: _subject, ...region }) => region)
  const extra = workflowExtra(capabilities, direction, workflow)
  if (workflow !== undefined) record.workflow = workflow.name
  if (extra !== undefined && Object.keys(direction.workflowParams).length > 0) record.workflowParams = { ...direction.workflowParams }
  const { regions: _regions, workflow: _workflow, workflowParams: _params, ...asked } = record
  return { prompt: compiled.prompt + avoidLine, options: { count: 1, ...asked, ...(extra === undefined ? {} : { extra }) }, record, ...(compiled.regions === undefined ? {} : { regions: compiled.regions }) }
}

/**
 * What the service is given for the library workflow and its values: the document and the values by name, for a service that takes workflows. The values alone
 * name the parameters of the service's own workflow. A workflow the service cannot take is refused, so that a picture is not drawn some other way in silence.
 */
function workflowExtra(capabilities: Capabilities, direction: ArtDirection, workflow: FoundWorkflow | undefined): Record<string, unknown> | undefined {
  if (workflow !== undefined) {
    const problem = workflowProblem({ capabilities: () => capabilities, checkWorkflow: () => Promise.reject(new Error('unused')) }, workflow.document)
    if (problem !== undefined) throw new Error(`workflow "${workflow.name}": ${problem}`)
    return { workflow: workflow.document, ...direction.workflowParams }
  }
  return capabilities.workflows !== undefined && Object.keys(direction.workflowParams).length > 0 ? { ...direction.workflowParams } : undefined
}

/** The parts of a picture as the service takes them, each naming the references of the person in it. */
function regionOptions(regions: readonly CompiledRegion[] | undefined, references: readonly SubjectReference[]): Pick<Options, 'regions'> {
  if (regions === undefined) return {}
  return { regions: regions.map(({ subject, ...region }) => {
    const own = references.flatMap((reference, index) => (reference.subject === subject ? [index] : []))
    return own.length === 0 ? region : { ...region, references: own }
  }) }
}

async function firstPng(service: ImageGenerationService, request: Composed, options: { references?: SubjectReference[]; signal?: AbortSignal } = {}): Promise<{ data: Uint8Array; model: string; revisedPrompt?: string; record: RenderRecord }> {
  const references = options.references?.map(({ subject: _subject, ...reference }) => reference)
  const asked: Options = { ...request.options, ...regionOptions(request.regions, options.references ?? []), ...(references === undefined ? {} : { references }), ...(options.signal === undefined ? {} : { signal: options.signal }) }
  const result = await service.generate(request.prompt, asked)
  const image = result.images[0]
  if (image === undefined) throw new Error(`${service.provider} returned no image`)
  const record = image.seed === undefined ? request.record : { ...request.record, seed: image.seed }
  const bytes = new Uint8Array(await image.data.arrayBuffer())
  // Pictures are stored as PNG whatever the service returns: the metadata and the reference pictures depend on it.
  const data = image.mediaType === 'image/png' ? bytes : await pictureAsPng(bytes)
  return { data, model: result.model, ...(image.revisedPrompt === undefined ? {} : { revisedPrompt: image.revisedPrompt }), record }
}

/**
 * Makes a scene picture again from what its file records: the same prompt or one the person edited, the same seed or a new one, the same size, steps, negative
 * prompt, parts and workflow. The new picture is another picture of the same moment, beside the first; the portraits a scene was drawn with are not recorded, so none are sent.
 * @throws when the picture is not a generated scene that records its prompt.
 */
export async function remakeImage(service: ImageGenerationService, request: { root: string; from: VisualImageMetadata; prompt?: string; sameSeed: boolean; workflow?: FoundWorkflow; signal?: AbortSignal }): Promise<string> {
  const { from } = request
  if (from.purpose !== 'transient' || from.origin === 'uploaded' || from.prompt === undefined || from.source === undefined) throw new Error('only a scene picture that was generated, and records its prompt, can be made again')
  const prompt = (request.prompt ?? from.prompt).trim()
  if (prompt === '') throw new Error('the prompt is empty')
  const seed = from.seed === undefined ? undefined : request.sameSeed ? from.seed : randomInt(0, 2 ** 31 - 1)
  const record: RenderRecord = { ...recordedRender(from), ...(seed === undefined ? {} : { seed }) }
  const image = await firstPng(service, { prompt, options: { count: 1, ...renderOptions(service, record, request.workflow) }, record }, request.signal === undefined ? {} : { signal: request.signal })
  request.signal?.throwIfAborted()
  const path = sceneImagePath(request.root, from.source.timelineNode, await nextSceneSerial(request.root, from.source.timelineNode))
  const { revisedPrompt: _old, editedFrom: _from, editStrength: _strength, ...kept } = from
  await writeImage(path, image.data, { ...kept, schema: IMAGE_SCHEMA, origin: 'generated', createdAt: new Date().toISOString(), prompt, ...image.record, ...(image.revisedPrompt === undefined ? {} : { revisedPrompt: image.revisedPrompt }), provider: service.provider, model: image.model })
  return path
}

/** The rest of what a picture was asked with, as its file records it. */
function recordedRender(from: VisualImageMetadata): RenderRecord {
  return {
    ...(from.negativePrompt === undefined ? {} : { negativePrompt: from.negativePrompt }), ...(from.size === undefined ? {} : { size: from.size }), ...(from.seed === undefined ? {} : { seed: from.seed }),
    ...(from.steps === undefined ? {} : { steps: from.steps }), ...(from.regions === undefined ? {} : { regions: from.regions }),
    ...(from.workflow === undefined ? {} : { workflow: from.workflow }), ...(from.workflowParams === undefined ? {} : { workflowParams: from.workflowParams }),
  }
}

/** The service's options for a recorded render: the workflow found again by the name the file records. */
function renderOptions(service: ImageGenerationService, record: RenderRecord, workflow: FoundWorkflow | undefined): Options {
  if (record.workflow !== undefined && workflow?.name !== record.workflow) throw new Error(`the picture was drawn with workflow "${record.workflow}", which this story's library no longer has`)
  const { workflow: _workflow, workflowParams, regions, ...asked } = record
  const extra = workflowExtra(capabilitiesOf(service), { ...ART_DIRECTION_DEFAULTS, workflowParams: workflowParams ?? {} }, workflow)
  return { ...asked, ...(regions === undefined ? {} : { regions }), ...(extra === undefined ? {} : { extra }) }
}

/** What a change to a picture is: the words for what it should show, how far it may move, and where (white in the mask) when not all over. */
export interface ImageChange { prompt: string; strength: number; mask?: Blob }

/**
 * Draws a picture again over itself with a prompt, the whole of it or only where the mask is white, as a new scene picture beside the first (the first is kept).
 * The size, negative prompt, steps and workflow are the first picture's; the seed is new. Only for an image service that takes edits (`capabilities().edit`).
 * @throws when the service cannot change pictures or the picture is not a scene of the story.
 */
export async function changeImage(service: ImageGenerationService, request: { root: string; file: string; from: VisualImageMetadata; change: ImageChange; workflow?: FoundWorkflow; signal?: AbortSignal }): Promise<string> {
  const { from, change } = request
  const edit = capabilitiesOf(service).edit
  if (edit === undefined) throw new Error(`the image service of ${service.provider} cannot change a picture`)
  if (change.mask !== undefined && edit !== 'inpaint') throw new Error(`the image service of ${service.provider} can only change a whole picture, not a part of it`)
  if (from.source === undefined) throw new Error('only a scene picture of the story can be changed')
  const prompt = change.prompt.trim()
  if (prompt === '') throw new Error('say what the changed picture should show')
  if (!(change.strength > 0 && change.strength <= 1)) throw new Error('the strength of a change must be above 0 and at most 1')
  const { regions: _regions, ...render } = recordedRender(from)
  const record: RenderRecord = { ...render, ...(capabilitiesOf(service).seed ? { seed: randomInt(0, 2 ** 31 - 1) } : {}) }
  const picture = new Blob([new Uint8Array(await readFile(request.file))], { type: 'image/png' })
  const options = { ...renderOptions(service, record, request.workflow), edit: { image: picture, strength: change.strength, ...(change.mask === undefined ? {} : { mask: change.mask }) } }
  const image = await firstPng(service, { prompt, options: { count: 1, ...options } as Options, record }, request.signal === undefined ? {} : { signal: request.signal })
  request.signal?.throwIfAborted()
  const path = sceneImagePath(request.root, from.source.timelineNode, await nextSceneSerial(request.root, from.source.timelineNode))
  const { revisedPrompt: _old, regions: _parts, ...kept } = from
  await writeImage(path, image.data, {
    ...kept, schema: IMAGE_SCHEMA, origin: 'generated', reusable: false, createdAt: new Date().toISOString(), prompt, ...image.record, provider: service.provider, model: image.model,
    editedFrom: relative(request.root, request.file), editStrength: change.strength, ...(image.revisedPrompt === undefined ? {} : { revisedPrompt: image.revisedPrompt }),
  })
  return path
}

/** Generates the stable reference.png of one entity. It is intentionally not registered in the live roleplay loop yet. */
export async function generateReferenceImage(service: ImageGenerationService, request: ReferenceImageRequest): Promise<string> {
  const asked = composed(capabilitiesOf(service), referenceParts(request), shapeOf(request.subject.kind), request.direction, request.seed, request.workflow)
  const image = await firstPng(service, asked, request.signal === undefined ? {} : { signal: request.signal })
  request.signal?.throwIfAborted()
  const path = referenceImagePath(request.root, request.subject)
  await keepEarlierPortrait(path)
  const metadata: VisualImageMetadata = {
    schema: IMAGE_SCHEMA, purpose: 'reference', origin: 'generated', reusable: true, createdAt: new Date().toISOString(), prompt: asked.prompt, ...image.record,
    description: referenceDescription(request), tags: unique([request.subject.name, ...request.identity.tags]),
    ...(image.revisedPrompt === undefined ? {} : { revisedPrompt: image.revisedPrompt }),
    provider: service.provider, model: image.model, subjects: [{ ...request.subject, identityVersion: request.identity.version }],
  }
  await writeImage(path, image.data, metadata, { replace: true })
  return path
}

/** Draw a wide cover from an author's description and the world's art direction. */
export async function generateCoverPicture(service: ImageGenerationService, description: string, rendering: Rendering, signal?: AbortSignal): Promise<Uint8Array> {
  const scene = description.trim()
  if (scene === '' || scene.length > 4000) throw new Error('the cover description must contain 1–4000 characters')
  const asked = composed(capabilitiesOf(service), {
    purpose: 'scene', scene, subjects: [], composition: 'A wide world cover illustration, readable at thumbnail size, without lettering.', avoided: [],
  }, 'wide', rendering.direction, rendering.seed, rendering.workflow)
  const image = await firstPng(service, asked, signal === undefined ? {} : { signal })
  signal?.throwIfAborted()
  return image.data
}

/** A portrait being replaced is kept beside it in `earlier/`, named by when it was made, so a look the story had stays in the gallery. */
async function keepEarlierPortrait(path: string): Promise<void> {
  if (!existsSync(path)) return
  const made = (await readImageMetadata(path).catch(() => undefined))?.createdAt ?? new Date().toISOString()
  const target = join(dirname(path), 'earlier', `${made.replace(/[^0-9A-Za-z]/g, '')}.png`)
  if (existsSync(target)) return
  await mkdir(dirname(target), { recursive: true })
  await linkOrCopy(path, target)
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Takes a picture the person brought as the stable reference.png of one entity, replacing the one there. Only PNG is stored, so any other format is refused. */
export async function uploadReferenceImage(request: { root: string; subject: VisualImageSubject; png: Uint8Array; originalName?: string }): Promise<string> {
  if (request.png.length < PNG_SIGNATURE.length || PNG_SIGNATURE.some((byte, index) => request.png[index] !== byte)) throw new Error('the portrait must be a PNG picture: convert it first')
  const path = referenceImagePath(request.root, request.subject)
  const metadata: VisualImageMetadata = {
    schema: IMAGE_SCHEMA, purpose: 'reference', origin: 'uploaded', reusable: true, createdAt: new Date().toISOString(),
    description: `${request.subject.name}, a picture brought by the author.`, tags: [request.subject.name],
    ...(request.originalName === undefined ? {} : { originalName: request.originalName }), subjects: [request.subject],
  }
  await writeImage(path, request.png, metadata, { replace: true })
  return path
}

/** Generates one immutable picture of an established moment, kept under the timeline node that showed it. */
export async function generateTransientImage(service: ImageGenerationService, request: TransientImageRequest): Promise<string> {
  if (request.subjects.length === 0) throw new Error('a transient image needs at least one subject')
  const asked = composed(capabilitiesOf(service), transientParts(request), 'wide', request.direction, request.seed, request.workflow)
  const image = await firstPng(service, asked, { ...(request.references === undefined ? {} : { references: request.references }), ...(request.signal === undefined ? {} : { signal: request.signal }) })
  request.signal?.throwIfAborted()
  const path = sceneImagePath(request.root, request.timelineNode, request.serial)
  const metadata: VisualImageMetadata = {
    schema: IMAGE_SCHEMA, purpose: 'transient', origin: 'generated', reusable: request.reusable === true, createdAt: new Date().toISOString(), prompt: asked.prompt, ...image.record,
    description: transientDescription(request), tags: unique([...request.subjects.flatMap(subject => [subject.name, ...(subject.look ?? subject.identity.tags), ...(subject.attire ?? [])]), ...(request.place === undefined ? [] : [request.place.name])]),
    ...(image.revisedPrompt === undefined ? {} : { revisedPrompt: image.revisedPrompt }),
    provider: service.provider, model: image.model,
    subjects: request.subjects.map(({ identity, transient: _transient, look: _look, attire: _attire, person: _person, ...subject }) => ({ ...subject, identityVersion: identity.version })),
    source: { turn: request.turn, timelineNode: request.timelineNode, ...(request.segment === undefined ? {} : { segment: request.segment }) },
  }
  await writeImage(path, image.data, metadata)
  return path
}

export type { EntityImageAddress }
