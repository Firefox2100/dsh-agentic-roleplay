import { existsSync } from 'node:fs'
import type { FoundWorkflow } from './workflows.ts'
import { readFile } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import type { ImageGenerationService } from '@dsh-ai-providers/core'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  characterKey, itemKey, locationKey, visibleLooks, type SessionStore, type VisualIdentity, type VisualSubjectKind,
} from '@dsh-agentic-roleplay/state'
import { capabilitiesOf, generateReferenceImage, generateTransientImage, type Person } from './generator.ts'
import { splitTags, type PictureBackground } from './compile.ts'
import { defineCodec, isRecord, readMetadata, stringArray, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'
import type { JsonValue } from 'dsh-roleplay-model'
import { ART_TEXT_MAX, type ArtDirection } from '../../shared/art-direction.ts'
import { listGallery } from './gallery.ts'
import { present } from './presented.ts'
import { findImages } from './image-vectors.ts'
import { galleryFile } from './gallery.ts'
import type { ImageAttachments } from './interpreter.ts'
import type { Embedder } from '../memory/embedding-index.ts'
import { nextSceneSerial, readImageMetadata, referenceImagePath, type EntityImageAddress, type VisualImageSubject } from './storage.ts'
import { sharedFile } from './shared-media.ts'

export interface Subject {
  kind: VisualSubjectKind
  key: string
  id: number
  name: string
  description: string
  current: string
  sourceId?: string
  hidden?: boolean
  age?: string
  gender?: string
}

export interface ImageToolDeps {
  root: string
  story: Omit<SessionStore, 'snapshotTo' | 'close'>
  service: ImageGenerationService
  turn: number
  timelineNode: string
  /** Filled by successful generation tools, in call order. */
  generated?: string[]
  referenceMode?: 'text-only' | 'prefer-reference' | 'require-reference'
  /** How every picture of the story looks; the model's art_direction only adds this picture's composition. */
  direction?: Partial<ArtDirection>
  /** The library workflow the direction names. */
  workflow?: FoundWorkflow
  /** Offers the tools that look for an image already in the session's library and show it instead of making a new one. `root` must then be the session's folder. */
  library?: boolean
  /** With a model that can see (`sees`), the pictures of what a search finds are shown to the agent with the results, saved through this service. */
  attachments?: ImageAttachments
  sees?: boolean
  /** Searching by meaning as well as words, when there is an embedding service. */
  embedder?: Embedder
  signal?: AbortSignal
  /** Offered while the story's pictures have no setting: keeps the setting the agent chooses from the world. */
  setting?: { save: (setting: string) => void }
}

const kindSchema = { type: 'string', enum: ['character', 'location', 'item'] } as const
const stringList = { type: 'array', items: { type: 'string' } } as const

type ImageStory = ImageToolDeps['story']

/** What a character has on, from the things it wears, so that the picture shows the same clothes until the story changes them. */
function worn(story: ImageStory, characterId: number): string {
  const clothes = story.items.contents({ kind: 'character', id: characterId }).filter(entry => entry.holding.holder.kind === 'character' && entry.holding.holder.mode === 'worn' && !entry.item.hidden)
  return clothes.length === 0 ? '' : `wearing ${clothes.map(entry => entry.item.name).join(', ')}`
}

export function storySubjects(story: ImageStory): Subject[] {
  const characters = story.characters.list().map((character): Subject => {
    const state = story.characterStates.get(character.id)
    return { kind: 'character', key: characterKey(character), id: character.id, name: character.name, description: character.appearance || character.summary, current: [state?.publicState, state?.activity, worn(story, character.id)].filter(Boolean).join('; '), ...(character.sourceId === undefined ? {} : { sourceId: character.sourceId }), ...(character.age === undefined || character.age === '' ? {} : { age: character.age }), ...(character.gender === undefined || character.gender === '' ? {} : { gender: character.gender }) }
  })
  const locations = story.locations.list().map((location): Subject => ({ kind: 'location', key: locationKey(location), id: location.id, name: location.name, description: location.description, current: '', ...(location.sourceId === undefined ? {} : { sourceId: location.sourceId }) }))
  const items = story.items.list().map((item): Subject => ({ kind: 'item', key: itemKey(item), id: item.id, name: item.name, description: item.description, current: item.quality, hidden: item.hidden, ...(item.sourceId === undefined ? {} : { sourceId: item.sourceId }) }))
  return [...characters, ...locations, ...items]
}

function findSubject(story: ImageStory, kind: VisualSubjectKind, key: string): Subject {
  const found = storySubjects(story).find(subject => subject.kind === kind && subject.key === key)
  if (found === undefined) {
    const keys = storySubjects(story).filter(subject => subject.kind === kind).map(subject => subject.key)
    throw new Error(`there is no ${kind} "${key}": ${keys.length === 0 ? `the story has no ${kind} to depict` : `the keys are ${keys.slice(0, 12).join(', ')}${keys.length > 12 ? `, and ${keys.length - 12} more` : ''}`} (list_visual_subjects shows them all)`)
  }
  return found
}

function address(subject: Subject, identity?: VisualIdentity): EntityImageAddress {
  return { kind: subject.kind, localId: subject.sourceId ?? subject.id, ...(identity?.globalId === undefined ? {} : { globalId: identity.globalId }) }
}

function imageSubject(subject: Subject, identity: VisualIdentity): VisualImageSubject {
  return { ...address(subject, identity), name: subject.name, identityVersion: identity.version }
}

function identityOf(story: ImageStory, subject: Subject): VisualIdentity {
  const identity = story.visualIdentities.get(subject.kind, subject.id)
  if (identity === undefined) throw new Error(`${subject.kind} ${subject.key} has no visual identity: establish it with set_visual_identity first`)
  return identity
}

/** What set_visual_identity learned of a person beyond its tags: which of them are its usual attire, and its gender when the story records none. Kept in the story by character id. */
interface PersonLook { attire: string[]; gender?: string }
const LOOKS_CODEC: MetadataCodec<Record<string, PersonLook>> = defineCodec('images.looks', (value) => {
  if (!isRecord(value)) return undefined
  const looks: Record<string, PersonLook> = {}
  for (const [id, entry] of Object.entries(value)) {
    const attire = isRecord(entry) ? stringArray(entry.attire) : undefined
    if (attire === undefined || !isRecord(entry)) continue
    looks[id] = { attire, ...(typeof entry.gender === 'string' ? { gender: entry.gender } : {}) }
  }
  return looks
}, looks => looks as unknown as JsonValue)

const personLooks = (story: ImageStory): Record<string, PersonLook> => readMetadata(story.metadata, LOOKS_CODEC) ?? {}

/** A person's gender and age: the story's own record first, the gender the picture agent chose when the story has none. */
function personOf(story: ImageStory, subject: Subject): Person | undefined {
  if (subject.kind !== 'character') return undefined
  const gender = subject.gender ?? personLooks(story)[String(subject.id)]?.gender
  return { ...(gender === undefined ? {} : { gender }), ...(subject.age === undefined ? {} : { age: subject.age }) }
}

/** Something drawn without a look of its own, from its name; its look should be set so that later pictures keep it. */
interface Lookless { kind: VisualSubjectKind; key: string; name: string }

const tagKeyOf = (tag: string): string => tag.trim().toLowerCase()

/**
 * The look of a person in a scene, its clothes apart: the clothes the story says it wears now replace the attire its identity names,
 * each drawn by its own look, or by its name while it has none.
 */
function lookNow(story: ImageStory, subject: Subject, identity: VisualIdentity, lookless: Lookless[]): { look: string[]; attire: string[] } {
  const named = new Set((personLooks(story)[String(subject.id)]?.attire ?? []).map(tagKeyOf))
  const look = identity.tags.filter(tag => !named.has(tagKeyOf(tag)))
  const usual = identity.tags.filter(tag => named.has(tagKeyOf(tag)))
  // What the story tracks and shows (a wound, wet clothes) is the person's state now, so it is kept with the clothes rather than among the traits a short prompt drops.
  const tracked = visibleLooks(story, 'character', subject.id)
  const clothes = story.items.contents({ kind: 'character', id: subject.id }).filter(entry => entry.holding.holder.kind === 'character' && entry.holding.holder.mode === 'worn' && !entry.item.hidden)
  if (clothes.length === 0) return { look, attire: [...usual, ...tracked] }
  // A worn thing is part of an outfit: its name says what it is, and one trait of its look is enough; its whole look made a model draw it as a subject of its own.
  const worn = clothes.flatMap(({ item }) => {
    const own = story.visualIdentities.get('item', item.id)
    if (own === undefined || own.tags.length === 0) lookless.push({ kind: 'item', key: itemKey(item), name: item.name })
    return [item.name.toLowerCase(), ...(own?.tags.slice(0, 1) ?? [])]
  })
  return { look, attire: [...worn, ...tracked] }
}

/** A place or thing drawn as a subject, with what the story tracks and shows of it now. */
function thingNow(story: ImageStory, subject: Subject, identity: VisualIdentity): { look: string[] } | undefined {
  const tracked = visibleLooks(story, subject.kind, subject.id)
  return tracked.length === 0 ? undefined : { look: [...identity.tags, ...tracked] }
}

/** Whether a generated portrait was made from an earlier look than the one recorded now; a portrait the person brought is theirs and never outdated. */
async function portraitOutdated(path: string, version: number): Promise<boolean> {
  if (!existsSync(path)) return false
  const metadata = await readImageMetadata(path).catch(() => undefined)
  const made = metadata?.subjects?.[0]?.identityVersion
  return metadata?.origin !== 'uploaded' && made !== undefined && made < version
}

/** The place a scene happens in: where its first person is, else where the player's character is. */
function placeOf(story: ImageStory, people: readonly Subject[]): { id: number } | undefined {
  const player = story.characters.list().find(character => character.control === 'player')
  const ids = [...people.map(person => person.id), ...(player === undefined ? [] : [player.id])]
  for (const id of ids) {
    const placement = story.placements.get('character', id)
    if (placement !== undefined) return { id: placement.locationId }
  }
  return undefined
}

/** The place drawn behind a scene: its own look, or its name and features while it has none. */
function background(story: ImageStory, id: number, lookless: Lookless[]): PictureBackground | undefined {
  const location = story.locations.list().find(entry => entry.id === id)
  if (location === undefined) return undefined
  const own = story.visualIdentities.get('location', id)
  const tracked = visibleLooks(story, 'location', id)
  if (own !== undefined && own.tags.length > 0) return { name: location.name, description: own.description, tags: [...own.tags, ...tracked] }
  lookless.push({ kind: 'location', key: locationKey(location), name: location.name })
  return { name: location.name, description: location.description, tags: [location.name, ...location.features.map(feature => feature.name), ...tracked] }
}

/** The place of the player's character and what the people there wear, when they have no look of their own yet: the picture agent is asked to set them. */
export function looklessNearPlayer(story: ImageStory): Lookless[] {
  const player = story.characters.list().find(character => character.control === 'player')
  const placement = player === undefined ? undefined : story.placements.get('character', player.id)
  if (placement === undefined) return []
  const found: Lookless[] = []
  background(story, placement.locationId, found)
  for (const here of story.placements.at(placement.locationId, 'character')) {
    for (const { item, holding } of story.items.contents({ kind: 'character', id: here.entityId })) {
      if (holding.holder.kind === 'character' && holding.holder.mode === 'worn' && !item.hidden && story.visualIdentities.get('item', item.id) === undefined) found.push({ kind: 'item', key: itemKey(item), name: item.name })
    }
  }
  return found
}

const PERSON_SLOTS = ['hair', 'eyes', 'age', 'build', 'skin', 'attire'] as const

/** An apparent age a picture can show: a bare number of years is no tag an image model knows. */
function ageTag(text: string): string {
  const years = /^(\d{1,3})(.*)$/u.exec(text.trim())
  if (years === null) return text.trim()
  const suffix = years[2]!.trim().toLowerCase()
  if (!['', 'year', 'years', 'year old', 'years old', 'yo', 'y.o', 'y.o.', '岁'].includes(suffix)) return text.trim()
  const age = Number(years[1])
  return age < 13 ? 'child' : age < 20 ? 'teenager' : age < 35 ? 'young adult' : age < 55 ? 'middle-aged' : 'old'
}

/**
 * One trait of a person as one tag: words a model wrote as a list ("dark, short, combed") become one phrase, and the hair and eye
 * traits name what they describe ("dark short combed hair"), so that no tag is a bare adjective.
 */
function slotTags(slot: typeof PERSON_SLOTS[number], text: string): string[] {
  if (slot === 'attire') return splitTags(text)
  const words = splitTags(text).join(' ').replace(/\s+/g, ' ').trim()
  if (words === '') return []
  if (slot === 'age') return [ageTag(words)]
  const noun = slot === 'hair' ? 'hair' : slot === 'eyes' ? 'eyes' : ''
  return [noun === '' || new RegExp(`\\b${noun}\\b`, 'i').test(words) ? words : `${words} ${noun}`]
}
const REQUIRED_SLOTS = ['hair', 'eyes', 'age', 'build', 'attire'] as const

const TAG_FORM = 'Write it as short comma-separated English visual tags (for example: rain, night, holding umbrella, looking back, from side): never a name, never a sentence.'

const output = (text: string) => [{ type: 'text' as const, text }]

/** Model-facing tools used by the image author. They are registered only on that child's scope. */
export function imageTools(deps: ImageToolDeps): ToolDefinition[] {
  const recorded = deps.generated ?? []
  let direction = deps.direction
  const asTags = direction?.promptStyle === 'tags'
  const settled = (): void => {
    if (deps.setting !== undefined && (direction?.setting ?? '').trim() === '') throw new Error('the story\'s pictures have no setting yet: set it with set_visual_setting first')
  }
  /** The image model reads a tag list in this style, so every text that goes into the prompt asks for tags. */
  const form = (prose: string): string => (asTags ? `${prose} ${TAG_FORM}` : prose)
  const list = defineTool({
    name: 'list_visual_subjects',
    description: 'List the characters, places and things available to depict, with their stable visual identity and current visible state.',
    parameters: { kind: { ...kindSchema, description: 'Limit the list to one kind.' } },
    output: { schema: { type: 'array', items: { type: 'json' } }, render: (_args, value) => output(JSON.stringify(value, null, 2)) },
    execute(args) {
      const found = storySubjects(deps.story).filter(subject => args.kind === undefined || subject.kind === args.kind).map(subject => {
        const identity = deps.story.visualIdentities.get(subject.kind, subject.id)
        return { kind: subject.kind, key: subject.key, name: subject.name, ...(subject.age === undefined ? {} : { age: subject.age }), ...(subject.gender === undefined ? {} : { gender: subject.gender }), description: subject.description, current: subject.current, ...(subject.hidden === undefined ? {} : { hidden: subject.hidden }), ...(identity === undefined ? {} : { visual_identity: { description: identity.description, tags: identity.tags, negative_tags: identity.negativeTags, version: identity.version, ...(identity.globalId === undefined ? {} : { global_id: identity.globalId }) }, reference_exists: existsSync(referenceImagePath(deps.root, address(subject, identity))) }) }
      })
      return Promise.resolve(found)
    },
  })
  const setIdentity = defineTool({
    name: 'set_visual_identity',
    description: 'Establish or correct the canonical visual identity of one entity. Include only traits that remain stable between scenes; never expression, pose, current clothing, activity, lighting, weather or surroundings.',
    parameters: {
      kind: { ...kindSchema, required: true }, key: { type: 'string', required: true },
      description: { type: 'string', required: true, description: 'One or two precise sentences of stable visual identity.' },
      person: { type: 'object', additionalProperties: false, description: 'Required for a character: its stable look, one trait each. Where the facts are silent, choose what fits the person and the setting.', properties: {
        hair: { type: 'string', description: form('Hair colour, length and style.') },
        eyes: { type: 'string', description: form('Eye colour; never a look or an expression.') },
        age: { type: 'string', description: form('Apparent age in words a picture shows (young, middle-aged, old).') },
        build: { type: 'string', description: form('Height and build.') },
        skin: { type: 'string', description: form('Skin, where it matters.') },
        attire: { type: 'string', description: form('The clothes the person usually wears, as they look in the story\'s setting; drawn when the story records nothing they wear.') },
        gender: { type: 'string', description: 'Only when the list shows no gender: man or woman, as the picture should show them.' },
      } },
      tags: { ...stringList, required: true, description: form('For a place or a thing: the stable traits a picture can show. For a person: only what the person fields do not hold (a scar, glasses, jewellery always worn); never personality, mood or manner.') },
      negative_tags: { ...stringList, required: true, description: 'What the picture must not show for this entity: its opposites and the drift a model tends to make (a different build, hair colour, age, style). Never a trait it has, and never an expression, pose or action.' },
      global_id: { type: 'string', description: 'Existing globally unique identity; omit rather than invent one.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => output(`Visual identity stored: ${JSON.stringify(value)}`) },
    execute(args) {
      const subject = findSubject(deps.story, args.kind, args.key)
      let tags = args.tags
      if (subject.kind === 'character') {
        const person = { ...args.person }
        const missing = REQUIRED_SLOTS.filter(slot => (person[slot] ?? '').trim() === '')
        if (missing.length > 0) throw new Error(`person needs ${missing.join(', ')}: a picture cannot draw the character the same way twice without ${missing.length === 1 ? 'it' : 'them'}; where the facts say nothing, choose what fits the person and the setting`)
        // The story's recorded age wins over the agent's guess at it: a tag model reads "young" beside "1girl" as a child.
        const recorded = /\d/.test(subject.age ?? '') ? ageTag(subject.age!) : undefined
        if (recorded !== undefined) person.age = recorded
        const attire = splitTags(person.attire ?? '')
        tags = [...PERSON_SLOTS.filter(slot => slot !== 'attire').flatMap(slot => slotTags(slot, person[slot] ?? '')), ...args.tags, ...attire]
        const gender = subject.gender === undefined && (person.gender ?? '').trim() !== '' ? person.gender!.trim() : undefined
        writeMetadata(deps.story.metadata, LOOKS_CODEC, { ...personLooks(deps.story), [String(subject.id)]: { attire, ...(gender === undefined ? {} : { gender }) } })
      }
      const contradicting = args.negative_tags.filter(tag => new Set(tags.map(tagKeyOf)).has(tagKeyOf(tag)))
      if (contradicting.length > 0) throw new Error(`${contradicting.map(tag => `"${tag}"`).join(', ')} ${contradicting.length === 1 ? 'is' : 'are'} also among its traits: a trait the entity has cannot be one to avoid. Leave ${contradicting.length === 1 ? 'it' : 'them'} out of negative_tags.`)
      const identity = deps.story.visualIdentities.set(subject.kind, subject.id, { description: args.description, tags, negativeTags: args.negative_tags, ...(args.global_id === undefined ? {} : { globalId: args.global_id }) })
      return Promise.resolve({ kind: subject.kind, key: subject.key, version: identity.version })
    },
  })
  const reference = defineTool({
    name: 'generate_reference_image',
    description: 'Generate or replace the canonical reference.png of one entity from its stored visual identity.',
    parameters: { kind: { ...kindSchema, required: true }, key: { type: 'string', required: true }, art_direction: { type: 'string', description: form('Composition of this picture (framing, pose, background), without changing identity. The story\'s art style is added by itself.') } },
    output: { schema: { type: 'json' }, render: (_args, value) => output(`Reference image generated: ${(value as { path: string }).path}`) },
    async execute(args) {
      settled()
      const subject = findSubject(deps.story, args.kind, args.key)
      if (subject.hidden === true) throw new Error(`${subject.key} is hidden until the story reveals it, and a reference picture would show it in the gallery`)
      const identity = identityOf(deps.story, subject)
      const person = personOf(deps.story, subject)
      const path = await generateReferenceImage(deps.service, { root: deps.root, subject: imageSubject(subject, identity), identity, ...(person === undefined ? {} : { person }), ...(args.art_direction === undefined ? {} : { artDirection: args.art_direction }), ...(direction === undefined ? {} : { direction }), ...(deps.workflow === undefined ? {} : { workflow: deps.workflow }), ...(deps.signal === undefined ? {} : { signal: deps.signal }) })
      const local = relative(deps.root, path).split(sep).join('/')
      recorded.push(local)
      return { path: local }
    },
  })
  const transient = defineTool({
    name: 'generate_transient_image',
    description: 'Generate a new immutable scene image for this turn. Every subject needs a stored visual identity. Describe only visible transient differences for each subject.',
    parameters: {
      scene: { type: 'string', required: true, description: form('The established visible moment, composition and environment; invent no event or subject.') },
      subjects: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { kind: { ...kindSchema, required: true }, key: { type: 'string', required: true }, transient: { type: 'string', required: true, description: form('Current expression, clothing, condition, activity, pose and interaction only.') } } } },
      art_direction: { type: 'string', description: form('Camera and composition of this picture. The story\'s art style is added by itself.') },
      segment: { type: 'integer', description: 'Optional zero-based narration segment this image illustrates.' },
      reusable: { type: 'boolean', description: 'true when the picture shows a place, a lasting look of someone or a mood that would fit a later scene as well; false (the default) when it depends on a one-off event.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => { const made = value as { path: string; note?: string; drawn_from_names?: string[]; outdated_note?: string; outdated_portraits?: string[] }; return output(`Scene image generated: ${made.path}${made.note === undefined ? '' : `\nNote: ${made.note}: ${(made.drawn_from_names ?? []).join(', ')}`}${made.outdated_note === undefined ? '' : `\nNote: ${made.outdated_note}: ${(made.outdated_portraits ?? []).join(', ')}`}`) } },
    async execute(args) {
      settled()
      if (args.subjects.length === 0) throw new Error('name at least one subject to depict')
      if (args.segment !== undefined && args.segment < 0) throw new Error('segment must be zero or greater')
      const lookless: Lookless[] = []
      const found = args.subjects.map(entry => ({ entry, subject: findSubject(deps.story, entry.kind, entry.key) }))
      // A picture is shown to the player, so a thing the story keeps hidden stays out of it until revealed.
      const concealed = found.filter(({ subject }) => subject.hidden === true).map(({ subject }) => subject.key)
      if (concealed.length > 0) throw new Error(`${concealed.join(', ')} ${concealed.length === 1 ? 'is' : 'are'} hidden until the story reveals ${concealed.length === 1 ? 'it' : 'them'}: leave ${concealed.length === 1 ? 'it' : 'them'} out of the picture and its scene`)
      const selected = found.map(({ entry, subject }) => {
        const identity = identityOf(deps.story, subject)
        const person = personOf(deps.story, subject)
        const now = subject.kind === 'character' ? lookNow(deps.story, subject, identity, lookless) : thingNow(deps.story, subject, identity)
        return { ...imageSubject(subject, identity), identity, transient: entry.transient, ...(now === undefined ? {} : now), ...(person === undefined ? {} : { person }) }
      })
      const people = found.filter(({ subject }) => subject.kind === 'character').map(({ subject }) => subject)
      const where = found.some(({ subject }) => subject.kind === 'location') ? undefined : placeOf(deps.story, people)
      const place = where === undefined ? undefined : background(deps.story, where.id, lookless)
      const referenceMode = deps.referenceMode ?? 'prefer-reference'
      const pathsOf = () => selected.map(subject => ({ subject, path: sharedFile(deps.root, referenceImagePath(deps.root, subject)) }))
      let referencePaths = pathsOf()
      // A portrait made before the look last changed shows the old look, so it is not sent; with a service that keeps faces it is made again.
      const outdated = new Set((await Promise.all(referencePaths.map(async (entry, index) => (await portraitOutdated(entry.path, entry.subject.identity.version) ? [index] : [])))).flat())
      const portraitsMade: string[] = []
      if (referenceMode !== 'text-only' && capabilitiesOf(deps.service).identity === true) {
        // A service that keeps faces from portraits draws a person the same way only from a portrait, so a missing one is made first, once.
        for (const [index, entry] of referencePaths.entries()) {
          if (entry.subject.kind !== 'character' || (existsSync(entry.path) && !outdated.has(index))) continue
          const subject = found[index]!.subject
          const person = personOf(deps.story, subject)
          const made = await generateReferenceImage(deps.service, { root: deps.root, subject: imageSubject(subject, entry.subject.identity), identity: entry.subject.identity, ...(person === undefined ? {} : { person }), ...(direction === undefined ? {} : { direction }), ...(deps.signal === undefined ? {} : { signal: deps.signal }) })
          recorded.push(relative(deps.root, made).split(sep).join('/'))
          portraitsMade.push(subject.name)
          outdated.delete(index)
        }
        referencePaths = pathsOf()
      }
      const usable = (entry: { path: string }, index: number): boolean => existsSync(entry.path) && !outdated.has(index)
      if (referenceMode === 'require-reference') {
        const missing = referencePaths.filter((entry, index) => !usable(entry, index))
        if (missing.length > 0) throw new Error(`canonical reference images are required; generate these first: ${missing.map(entry => `${entry.subject.kind} ${entry.subject.name}`).join(', ')}`)
      }
      const references = referenceMode === 'text-only' ? [] : await Promise.all(referencePaths.flatMap((entry, subject) => (usable(entry, subject) ? [{ entry, subject }] : [])).map(async ({ entry, subject }) => ({ data: new Blob([await readFile(entry.path)], { type: 'image/png' }), description: `${entry.subject.kind} ${entry.subject.name}`, subject })))
      const serial = await nextSceneSerial(deps.root, deps.timelineNode)
      const path = await generateTransientImage(deps.service, { root: deps.root, timelineNode: deps.timelineNode, turn: deps.turn, serial, scene: args.scene, subjects: selected, ...(place === undefined ? {} : { place }), ...(args.art_direction === undefined ? {} : { artDirection: args.art_direction }), ...(direction === undefined ? {} : { direction }), ...(deps.workflow === undefined ? {} : { workflow: deps.workflow }), ...(args.segment === undefined ? {} : { segment: args.segment }), ...(args.reusable === undefined ? {} : { reusable: args.reusable }), ...(references.length === 0 ? {} : { references }), ...(deps.signal === undefined ? {} : { signal: deps.signal }) })
      const local = relative(deps.root, path).split(sep).join('/')
      recorded.push(local)
      return { path: local, serial, ...(portraitsMade.length === 0 ? {} : { portraits_made: portraitsMade }), ...(outdated.size === 0 ? {} : { outdated_portraits: [...outdated].map(index => `${found[index]!.subject.kind} ${found[index]!.subject.key}`), outdated_note: 'their reference pictures show an earlier look and were not used: make them again with generate_reference_image' }), ...(lookless.length === 0 ? {} : { drawn_from_names: lookless.map(entry => `${entry.kind} ${entry.key} (${entry.name})`), note: 'these have no look of their own and were drawn from their names: set each with set_visual_identity so that later pictures keep them' }) }
    },
  })
  const setting = defineTool({
    name: 'set_visual_setting',
    description: 'Set the period, place and culture every picture of the story belongs to, so that clothes, hair, buildings and things fit the world. Kept for the whole story.',
    parameters: { setting: { type: 'string', required: true, description: form('What holds for every picture of the story: the era and region and, where it helps, the dress and buildings typical of them, as the world states or plainly implies them. Never a genre or mood word, the time of day, the weather, an event, a person or a place within the world.') } },
    output: { schema: { type: 'json' }, render: (_args, value) => output(`Setting stored: ${JSON.stringify(value)}`) },
    execute(args) {
      const text = args.setting.trim()
      if (text === '') throw new Error('write the setting: the period, place and culture in a few words')
      if (text.length > ART_TEXT_MAX.setting) throw new Error(`the setting is ${text.length} characters; keep it under ${ART_TEXT_MAX.setting}`)
      deps.setting!.save(text)
      direction = { ...direction, setting: text }
      return Promise.resolve({ setting: text })
    },
  })
  // An image can be shown only if this agent was given it by a search and so had the chance to judge it.
  const offered = new Set<string>()
  const search = defineTool({
    name: 'search_images',
    description: 'Look for images already in this session that may be shown for the moment instead of making a new one: pictures the person brought and pictures made earlier that were marked reusable. Describe the moment in words and name who should be in it: pictures that show more of them rank higher, but you are shown near matches too and judge them yourself. Returns the best matches, each with what it is described as and, when you can see pictures, the picture itself: look at each and judge whether it truly fits.',
    parameters: {
      text: { type: 'string', required: true, description: 'What the picture should show: place, who is there, what they do, the mood.' },
      subjects: { ...stringList, description: 'Names of characters, places or things that should be shown in the picture; a picture with more of them ranks higher.' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        const found = value as unknown as { matches: unknown[]; semantic: boolean; pictures: { path: string; attachment: ImageBlock['attachment'] }[] }
        if (found.matches.length === 0) return output('No image in the library fits. Generate one.')
        return [
          ...output(JSON.stringify(found.matches, null, 2)),
          ...found.pictures.flatMap(picture => [{ type: 'text' as const, text: `The picture ${picture.path}:` }, { type: 'image' as const, attachment: picture.attachment }]),
        ]
      },
    },
    async execute(args) {
      const images = await listGallery(deps.root)
      const { matches, semantic } = await findImages(deps.root, images, { text: args.text, ...(args.subjects === undefined ? {} : { subjects: args.subjects }), limit: 4 }, deps.embedder, deps.signal)
      for (const { image } of matches) offered.add(image.path)
      const pictures = deps.attachments === undefined || deps.sees !== true ? [] : await Promise.all(matches.map(async ({ image }) => {
        const { file, mediaType } = await galleryFile(deps.root, image.path)
        return { path: image.path, attachment: await deps.attachments!.saveImage({ data: new Uint8Array(await readFile(file)), mediaType: mediaType as 'image/png', name: image.path.split('/').at(-1) ?? 'image' }) }
      }))
      return { matches: matches.map(({ image, score }) => ({ path: image.path, score, kind: image.purpose, description: image.description ?? '', subjects: image.subjects.map(subject => subject.name), tags: image.tags })), semantic, pictures } as never
    },
  })
  const useExisting = defineTool({
    name: 'use_existing_image',
    description: 'Show an image from search_images for this moment instead of generating one. Use it only when it fits: the same place, the same people, nothing in it that contradicts what is true now. A picture that is close but wrong is worse than a new one.',
    parameters: { path: { type: 'string', required: true, description: 'The path of the image, exactly as search_images gave it.' }, reason: { type: 'string', required: true, description: 'One sentence: why this picture fits the moment.' } },
    output: { schema: { type: 'json' }, render: (_args, value) => output(`Showing ${(value as { path: string }).path} for this turn.`) },
    async execute(args) {
      if (!offered.has(args.path)) throw new Error(`"${args.path}" was not among the results of search_images: search for the moment first, and choose among what it returns`)
      const found = (await listGallery(deps.root)).find(image => image.path === args.path)
      if (found === undefined) throw new Error(`there is no image "${args.path}": use a path from search_images`)
      if (!found.reusable || found.pending) throw new Error(`"${args.path}" cannot be shown again: use a path from search_images`)
      await present(deps.root, deps.timelineNode, { path: found.path, reason: args.reason })
      recorded.push(found.path)
      return { path: found.path }
    },
  })
  const own = deps.setting === undefined ? [] : [setting]
  return deps.library === true ? [list, ...own, setIdentity, reference, transient, search, useExisting] : [list, ...own, setIdentity, reference, transient]
}
