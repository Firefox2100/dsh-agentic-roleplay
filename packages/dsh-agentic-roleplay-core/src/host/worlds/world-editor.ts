import { existsSync, statSync } from 'node:fs'
import { worldRendering } from '../images/rendering.ts'
import { serialized, updateWorldFile } from './world-file-io.ts'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CharacterDefinition, VisualIdentityInput } from 'dsh-roleplay-model'
import type { ImageGenerationService } from '@dsh-ai-providers/core'
import { InvalidEditProblems, type WorldTrigger, type CharacterEdit, type FactionEdit, type LoreEdit, type NewRelationEdit, type PlaceEdit, type PlotsEdit, type RelationChange, type RelationEntity, type ThingEdit, type WorldCharacter, type WorldRelation, type WorldState } from '../../shared/world-state.ts'
import { CHARACTERS_DIR, loadCharacters } from '../characters/load.ts'
import { knowsCharacter } from '../sessions/populate.ts'
import { CHARACTER_FILE_NAME, parseCharacterFile } from '../characters/character-file.ts'
import { subfolders } from '../folders.ts'
import { loadLocations } from '../locations/load.ts'
import { LOCATIONS_DIR } from '../locations/load.ts'
import { LOCATION_FILE_NAME, parseLocationFile } from '../locations/location-file.ts'
import { ITEMS_DIR, loadItems } from '../items/load.ts'
import { ITEM_FILE_NAME, parseItemFile } from '../items/item-file.ts'
import { FACTIONS_DIR, loadFactions } from '../factions/load.ts'
import { FACTION_FILE_NAME, parseFactionFile } from '../factions/faction-file.ts'
import { LORE_DIR, loadLore } from '../lore/load.ts'
import { LORE_FILE_NAME, parseLoreFile } from '../lore/lore-file.ts'
import { formatIssue } from '../validation.ts'
import { readWorldInfo } from './world-info.ts'
import { API_PREFIX } from '../../shared/worlds.ts'
import { referenceImagePath } from '../images/storage.ts'
import { generateReferenceImage, uploadReferenceImage } from '../images/generator.ts'
import { loadCalendar } from '../calendar/load.ts'
import { triggerProblemsOf } from '../triggers/check.ts'
import { loadTriggers } from '../triggers/load.ts'
import { deleteTriggerDocument, readTriggerDocuments, writeTriggerDocument } from '../triggers/files.ts'
import { loadWorldParts } from '../triggers/parts.ts'
import { loadVariables } from '../variables/load.ts'
import { loadPlots, parsePlotsFile, plotReferenceProblems, PLOTS_FILE_NAME } from '../plots/load.ts'
import { atomicWrite } from '../atomic-write.ts'

/** What of a world the editor needs: the folder it is in. */
export interface EditableWorld {
  id: string
  directory: string
}

type Json = Record<string, unknown>

function stateOf(world: EditableWorld, definition: CharacterDefinition, names: ReadonlyMap<string, string>): WorldCharacter {
  const { start } = definition
  const portrait = referenceImagePath(world.directory, { kind: 'character', localId: definition.id, ...(definition.visualIdentity?.globalId === undefined ? {} : { globalId: definition.visualIdentity.globalId }) })
  return {
    key: definition.id,
    name: definition.name,
    aliases: definition.aliases,
    role: definition.role,
    tier: definition.tier,
    kind: definition.kind,
    control: definition.role === 'playable' ? 'player' : 'agent',
    ...(definition.age === undefined ? {} : { age: definition.age }),
    ...(definition.gender === undefined ? {} : { gender: definition.gender }),
    ...(definition.pronouns === undefined ? {} : { pronouns: definition.pronouns }),
    summary: definition.summary,
    personality: definition.personality,
    background: definition.background,
    appearance: definition.appearance,
    speech: definition.speech,
    ...(definition.voice === undefined ? {} : { voice: definition.voice }),
    ...(definition.visualIdentity === undefined ? {} : { visualIdentity: definition.visualIdentity }),
    ...(existsSync(portrait) ? { portrait: `/${API_PREFIX}/worlds/state/character/portrait/file?id=${encodeURIComponent(world.id)}&key=${encodeURIComponent(definition.id)}&v=${statSync(portrait).mtimeMs}` } : {}),
    state: { publicState: start.publicState, innerState: start.innerState, activity: start.activity },
    ...(start.place === undefined ? {} : { place: { key: start.place.location, name: names.get(start.place.location) ?? start.place.location, ...(start.place.position === undefined ? {} : { position: start.place.position }) } }),
    goals: start.intents.map((intent, index) => ({ ref: String(index), name: intent.name, description: intent.description, status: intent.status, priority: intent.priority })),
  }
}

/** The triggers of the world's file as the editor shows them, with what each names that the world does not have; or why the file cannot be shown. */
function triggersOf(parts: Parameters<typeof triggerProblemsOf>[0], scripted: Awaited<ReturnType<typeof loadTriggers>>): { triggers: WorldTrigger[]; triggersProblem?: string } {
  if (scripted.problems.length > 0) return { triggers: [], triggersProblem: scripted.problems.map(problem => problem.message).join('; ') }
  const view = (problems: ReadonlyMap<string, string[]>): WorldTrigger[] => scripted.triggers.map(definition => ({ key: definition.key, name: definition.name, when: definition.condition, effects: definition.effects, repeat: definition.repeat, priority: definition.priority, ...(definition.cooldownSeconds === undefined ? {} : { cooldownSeconds: definition.cooldownSeconds }), ...(definition.chance === undefined ? {} : { chance: definition.chance }), ...(definition.expires === undefined ? {} : { expires: definition.expires }), announced: definition.announce !== undefined, problems: problems.get(definition.key) ?? [] }))
  try {
    return { triggers: view(triggerProblemsOf(parts, scripted.triggers)) }
  } catch (error) {
    return { triggers: view(new Map()), triggersProblem: `what the triggers name could not be checked, because the rest of the world has a problem: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** The characters of a world as they start, and the places they can start in. */
export async function readWorldEditor(world: EditableWorld): Promise<WorldState> {
  const [{ characters }, { locations }, { factions }, { lore }, { plots }] = await Promise.all([loadCharacters(world.directory), loadLocations(world.directory), loadFactions(world.directory), loadLore(world.directory), loadPlots(world.directory)])
  const { items, slots } = await loadItems(world.directory, { characters: characters.map(character => character.id), locations })
  const scripted = await loadTriggers(world.directory)
  const declared = await loadVariables(world.directory)
  const { calendar } = await loadCalendar(world.directory)
  const { triggers, triggersProblem } = triggersOf({ characters, locations, items, slots, variables: declared.defs, calendar }, scripted)
  const names = new Map(locations.map(location => [location.id, location.name]))
  const characterNames = new Map(characters.map(character => [character.id, character.name]))
  const itemNames = new Map(items.map(item => [item.id, item.name]))
  const holder = (item: (typeof items)[number]): string => item.start.kind === 'location' ? names.get(item.start.location) ?? item.start.location : item.start.kind === 'inside' ? itemNames.get(item.start.item) ?? item.start.item : characterNames.get(item.start.character) ?? item.start.character
  const entity = (kind: RelationEntity['kind'], key: string, name: string): RelationEntity => ({ kind, key, name })
  const characterEntity = (key: string) => entity('character', key, characterNames.get(key) ?? key)
  const factionNames = new Map(factions.map(faction => [faction.id, faction.name]))
  const relations: WorldRelation[] = []
  for (const character of characters) {
    for (const relation of character.relationships ?? []) relations.push({ key: relationKey('character', character.id, relation.to), kind: 'character', from: characterEntity(character.id), to: characterEntity(relation.to), label: relation.label, summary: relation.summary, familiarity: relation.familiarity, trust: relation.trust, affinity: relation.affinity, tension: relation.tension })
    for (const location of character.knowledge?.locations ?? []) relations.push({ key: relationKey('knowledge', character.id, 'location', location), kind: 'knowledge', from: characterEntity(character.id), to: entity('location', location, names.get(location) ?? location), observed: false })
    for (const item of character.knowledge?.items ?? []) relations.push({ key: relationKey('knowledge', character.id, 'item', item), kind: 'knowledge', from: characterEntity(character.id), to: entity('item', item, itemNames.get(item) ?? item), observed: false })
    for (const exit of character.knowledge?.exits ?? []) relations.push({ key: relationKey('knowledge', character.id, 'exit', exit.from, exit.to), kind: 'knowledge', from: characterEntity(character.id), to: entity('exit', `${exit.from}>${exit.to}`, `${names.get(exit.from) ?? exit.from} → ${names.get(exit.to) ?? exit.to}`), observed: false })
  }
  for (const location of locations) for (const exit of location.exits) relations.push({ key: relationKey('exit', location.id, exit.to), kind: 'exit', from: entity('location', location.id, location.name), to: entity('location', exit.to, names.get(exit.to) ?? exit.to), description: exit.description, ...(exit.travelSeconds === undefined ? {} : { travelSeconds: exit.travelSeconds }), state: exit.state, note: exit.note, oneWay: exit.oneWay })
  for (const faction of factions) {
    for (const member of faction.members) relations.push({ key: relationKey('membership', faction.id, member.character), kind: 'membership', from: characterEntity(member.character), to: entity('faction', faction.id, faction.name), role: member.role, rank: member.rank, status: member.status, public: member.public, commitment: member.commitment })
    for (const relation of faction.relationships) {
      const targetName = relation.to.kind === 'faction' ? factionNames.get(relation.to.id) ?? relation.to.id : characterNames.get(relation.to.id) ?? relation.to.id
      relations.push({ key: relationKey('social', 'faction', faction.id, relation.to.kind, relation.to.id), kind: 'social', from: entity('faction', faction.id, faction.name), to: entity(relation.to.kind, relation.to.id, targetName), label: relation.label, summary: relation.summary ?? '', familiarity: relation.familiarity ?? 0, trust: relation.trust ?? 0, affinity: relation.affinity ?? 0, tension: relation.tension ?? 0 })
    }
  }
  const worldDocument = JSON.parse(await readFile(join(world.directory, 'world.json'), 'utf8')) as Json
  const narrationVoice = typeof worldDocument['narration_voice'] === 'string' ? worldDocument['narration_voice'] : undefined
  return {
    ...(narrationVoice === undefined ? {} : { narrationVoice }),
    characters: characters.map(character => stateOf(world, character, names)),
    places: locations.map(location => ({ key: location.id, name: location.name, description: location.description, ...imageOf(world, 'place', location.id, location.visualIdentity?.globalId), ...(location.parent === undefined ? {} : { parent: { key: location.parent, name: names.get(location.parent) ?? location.parent } }), features: location.features, ...(location.visualIdentity === undefined ? {} : { visualIdentity: location.visualIdentity }) })),
    things: items.map(item => ({ key: item.id, name: item.name, description: item.description, ...imageOf(world, 'thing', item.id, item.visualIdentity?.globalId), quantity: item.quantity, unique: item.unique, quality: item.quality, notable: item.notable, hidden: item.hidden, ...(item.wearable === undefined ? {} : { wearable: item.wearable }), ...(item.container === undefined ? {} : { containerState: item.container.state }), ...(item.owner === undefined ? {} : { owner: { key: item.owner, name: characterNames.get(item.owner) ?? item.owner } }), holder: holder(item), ...(item.visualIdentity === undefined ? {} : { visualIdentity: item.visualIdentity }) })),
    factions: factions.map(faction => ({ key: faction.id, name: faction.name, aliases: faction.aliases, summary: faction.summary, description: faction.description, values: faction.values, structure: faction.structure, state: { publicState: faction.start.publicState, innerState: faction.start.innerState }, goals: faction.start.goals.map((goal, index) => ({ ref: String(index), name: goal.name, description: goal.description, status: goal.status, priority: goal.priority })), members: faction.members.map(member => ({ ...member, name: characterNames.get(member.character) ?? member.character })), relationships: faction.relationships.map(relationship => ({ target: `${relationship.to.kind}:${relationship.to.id}`, label: relationship.label, summary: relationship.summary ?? '' })) })),
    lore: lore.map(entry => ({ key: entry.id, title: entry.title, kind: entry.kind, scope: entry.scope, knownBy: entry.knownBy, summary: entry.summary, body: entry.body, ...(entry.startsAt === undefined ? {} : { startsAt: entry.startsAt }), ...(entry.endsAt === undefined ? {} : { endsAt: entry.endsAt }), subjects: entry.subjects.map(subject => ({ kind: subject.kind, key: subject.id, name: subject.kind === 'character' ? characterNames.get(subject.id) ?? subject.id : subject.kind === 'faction' ? factionNames.get(subject.id) ?? subject.id : subject.kind === 'location' ? names.get(subject.id) ?? subject.id : subject.kind === 'item' ? itemNames.get(subject.id) ?? subject.id : lore.find(candidate => candidate.id === subject.id)?.title ?? subject.id })), related: entry.related.map(key => ({ key, title: lore.find(candidate => candidate.id === key)?.title ?? key })), sources: entry.sources })),
    triggers,
    ...(triggersProblem === undefined ? {} : { triggersProblem }),
    plots: plots.map(definition => ({ definition })),
    relations,
  }
}

export async function editWorldPlots(world: EditableWorld, edit: PlotsEdit, options: { dryRun?: boolean } = {}): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    const parsed = parsePlotsFile(JSON.stringify(edit.plots))
    if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
    const state = await readWorldEditor(world)
    const references = plotReferenceProblems(parsed.value, [...state.characters.map(entry => entry.key), ...state.factions.map(entry => entry.key), ...state.places.map(entry => entry.key), ...state.things.map(entry => entry.key), ...(state.lore ?? []).map(entry => entry.key)])
    if (references.length > 0) throw new InvalidEditProblems(references)
    if (options.dryRun === true) return state
    const document = parsed.value.map(plot => ({ ...plot, pacing: { quiet_turns: plot.pacing.quietTurns, cooldown_turns: plot.pacing.cooldownTurns, cooldown_days: plot.pacing.cooldownDays } }))
    await replaceFile(join(world.directory, PLOTS_FILE_NAME), JSON.stringify(document, null, 2) + '\n')
    return await readWorldEditor(world)
  })
}

export async function editWorldLore(world: EditableWorld, key: string, edit: LoreEdit): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    if (edit.knownBy !== undefined) {
      const { characters } = await loadCharacters(world.directory)
      const strangers = edit.knownBy.filter(name => !knowsCharacter(characters, name))
      if (strangers.length > 0) throw new InvalidEditProblems(strangers.map(name => `"${name}" is not a character of this world`))
    }
    return await editEntityFile(world, LORE_DIR, LORE_FILE_NAME, key, parseLoreFile, (document) => {
      if (edit.title !== undefined) document['title'] = edit.title
      if (edit.kind !== undefined) document['kind'] = edit.kind
      if (edit.scope !== undefined) {
        document['scope'] = edit.scope
        if (edit.scope === 'everyone' && edit.knownBy === undefined) delete document['known_by']
      }
      if (edit.knownBy !== undefined) { if (edit.knownBy.length === 0) delete document['known_by']; else document['known_by'] = edit.knownBy }
      if (edit.summary !== undefined) setOptional(document, 'summary', edit.summary)
      if (edit.body !== undefined) setOptional(document, 'body', edit.body)
      if (edit.sources !== undefined) document['sources'] = edit.sources
      if (edit.startsAt !== undefined) { if (edit.startsAt === null) delete document['starts_at']; else document['starts_at'] = new Date(edit.startsAt).toISOString() }
      if (edit.endsAt !== undefined) { if (edit.endsAt === null) delete document['ends_at']; else document['ends_at'] = new Date(edit.endsAt).toISOString() }
    })
  })
}

export async function editWorldNarrationVoice(world: EditableWorld, voice: string): Promise<WorldState> {
  await updateWorldFile(world.directory, document => {
    if (voice.trim() === '') delete document['narration_voice']
    else document['narration_voice'] = voice.trim()
  })
  return await readWorldEditor(world)
}

const relationKey = (...parts: string[]): string => parts.map(part => encodeURIComponent(part)).join(':')
const relationParts = (key: string): string[] => key.split(':').map(part => decodeURIComponent(part))

/** The folder of a character by its id: the id is the folder's name unless the file says another. */
async function folderOf(worldDirectory: string, key: string): Promise<string | undefined> {
  const root = join(worldDirectory, CHARACTERS_DIR)
  for (const folder of await subfolders(root)) {
    try {
      const parsed = parseCharacterFile(await readFile(join(root, folder, CHARACTER_FILE_NAME), 'utf8'), folder)
      if (parsed.ok && parsed.value.id === key) return folder
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return undefined
}

const object = (parent: Json, key: string): Json => {
  const found = parent[key]
  if (typeof found === 'object' && found !== null && !Array.isArray(found)) return found as Json
  const made: Json = {}
  parent[key] = made
  return made
}

/** A blank optional text is taken out of the file instead of being written empty. */
function setOptional(target: Json, key: string, value: string | undefined): void {
  if (value === undefined) return
  if (value.trim() === '') delete target[key]
  else target[key] = value.trim()
}

/** Puts the edit into the document of a character file; the fields it does not name, and every field the editor does not know, stay as they are. */
function apply(document: Json, edit: CharacterEdit, problems: string[]): void {
  if (edit.name !== undefined) document['name'] = edit.name
  if (edit.aliases !== undefined) document['aliases'] = edit.aliases.map(alias => alias.trim()).filter(alias => alias !== '')
  for (const key of ['age', 'gender', 'pronouns'] as const) setOptional(document, key, edit[key])
  for (const key of ['role', 'tier', 'kind', 'summary', 'personality', 'background', 'appearance'] as const) if (edit[key] !== undefined) document[key] = edit[key]
  if (edit.visualIdentity === null) delete document['visual_identity']
  else if (edit.visualIdentity !== undefined) document['visual_identity'] = { description: edit.visualIdentity.description, tags: edit.visualIdentity.tags, negative_tags: edit.visualIdentity.negativeTags, ...(edit.visualIdentity.globalId === undefined ? {} : { global_id: edit.visualIdentity.globalId }) }
  if (edit.speech !== undefined) {
    const speech = object(document, 'speech')
    if (edit.speech.style !== undefined) speech['style'] = edit.speech.style
    if (edit.speech.examples !== undefined) speech['examples'] = edit.speech.examples.map(example => example.trim()).filter(example => example !== '')
  }
  setOptional(document, 'voice', edit.voice)
  const start = object(document, 'start')
  if (edit.state !== undefined) {
    if (edit.state.publicState !== undefined) start['public_state'] = edit.state.publicState
    if (edit.state.innerState !== undefined) start['inner_state'] = edit.state.innerState
    if (edit.state.activity !== undefined) start['activity'] = edit.state.activity
  }
  if (edit.place !== undefined) {
    if (start['location'] !== edit.place.location) delete start['feature']
    start['location'] = edit.place.location
    setOptional(start, 'position', edit.place.position ?? '')
  }
  if (edit.goals !== undefined) {
    const intents = Array.isArray(start['intents']) ? start['intents'] as Json[] : []
    for (const goal of edit.goals) {
      const intent = intents[Number(goal.ref)]
      if (intent === undefined || typeof intent !== 'object' || intent === null) { problems.push(`there is no goal "${goal.ref}"`); continue }
      if (goal.name !== undefined) intent['name'] = goal.name
      if (goal.description !== undefined) intent['description'] = goal.description
      if (goal.status !== undefined) intent['status'] = goal.status
      if (goal.priority !== undefined) intent['priority'] = goal.priority
    }
  }
}

/** Written in one step, so an interruption cannot leave a character file half written. */
export const replaceFile = atomicWrite

/**
 * Change a character in a world's files: the file is read, changed and checked as a whole (it has to read as a valid character, and the place has to be a place of
 * the world) before it is written, so a refused edit changes nothing. Whatever the file holds that the editor does not know stays.
 * @throws {InvalidEditProblems} when the character is not there, or the result would not be a valid character.
 */
export async function editWorldCharacter(world: EditableWorld, key: string, edit: CharacterEdit): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    const folder = await folderOf(world.directory, key)
    if (folder === undefined) throw new InvalidEditProblems([`there is no character "${key}"`])
    const file = join(world.directory, CHARACTERS_DIR, folder, CHARACTER_FILE_NAME)
    const text = (await readFile(file, 'utf8')).replace(/^﻿/, '')
    const document = JSON.parse(text) as Json
    const problems: string[] = []
    if (edit.place !== undefined) {
      const { locations } = await loadLocations(world.directory)
      if (!locations.some(location => location.id === edit.place?.location)) problems.push(`there is no place "${edit.place.location}"`)
    }
    apply(document, edit, problems)
    const next = JSON.stringify(document, null, /^([ \t]+)"/m.exec(text)?.[1] ?? '  ') + (text.endsWith('\n') ? '\n' : '')
    const parsed = parseCharacterFile(next, folder)
    if (!parsed.ok) problems.push(...parsed.issues.map(formatIssue))
    if (problems.length > 0) throw new InvalidEditProblems(problems)
    await replaceFile(file, next)
    return await readWorldEditor(world)
  })
}

export async function entityFolder(worldDirectory: string, directory: string, fileName: string, key: string, parse: (text: string, fallback: string) => { ok: boolean; value?: { id: string } }): Promise<string | undefined> {
  for (const folder of await subfolders(join(worldDirectory, directory))) {
    try {
      const parsed = parse(await readFile(join(worldDirectory, directory, folder, fileName), 'utf8'), folder)
      if (parsed.ok && parsed.value?.id === key) return folder
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  return undefined
}

function setVisualIdentity(document: Json, identity: PlaceEdit['visualIdentity'] | ThingEdit['visualIdentity']): void {
  if (identity === null) delete document['visual_identity']
  else if (identity !== undefined) document['visual_identity'] = { description: identity.description, tags: identity.tags, negative_tags: identity.negativeTags, ...(identity.globalId === undefined ? {} : { global_id: identity.globalId }) }
}

async function editEntityFile(world: EditableWorld, directory: string, fileName: string, key: string, parse: (text: string, fallback: string) => { ok: boolean; issues?: readonly { path: string; message: string }[] }, mutate: (document: Json) => void): Promise<WorldState> {
  const folder = await entityFolder(world.directory, directory, fileName, key, parse as never)
  if (folder === undefined) throw new InvalidEditProblems([`there is no entity "${key}"`])
  const file = join(world.directory, directory, folder, fileName)
  const text = (await readFile(file, 'utf8')).replace(/^﻿/, '')
  const document = JSON.parse(text) as Json
  mutate(document)
  const next = JSON.stringify(document, null, /^([ \t]+)"/m.exec(text)?.[1] ?? '  ') + (text.endsWith('\n') ? '\n' : '')
  const parsed = parse(next, folder)
  if (!parsed.ok) throw new InvalidEditProblems((parsed.issues ?? []).map(formatIssue))
  await replaceFile(file, next)
  return await readWorldEditor(world)
}

export async function editWorldPlace(world: EditableWorld, key: string, edit: PlaceEdit): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    if (edit.parent !== undefined && edit.parent !== null) {
      const places = (await readWorldEditor(world)).places
      if (!places.some(place => place.key === edit.parent)) throw new InvalidEditProblems([`there is no place "${edit.parent}" to put it in`])
      const parents = new Map(places.map(place => [place.key, place.parent?.key]))
      for (let at: string | undefined = edit.parent; at !== undefined; at = parents.get(at)) {
        if (at === key) throw new InvalidEditProblems(['a place cannot be inside itself or a place within it'])
      }
    }
    return await editEntityFile(world, LOCATIONS_DIR, LOCATION_FILE_NAME, key, parseLocationFile, (document) => {
      if (edit.name !== undefined) document['name'] = edit.name
      if (edit.description !== undefined) document['description'] = edit.description
      if (edit.features !== undefined) document['features'] = edit.features.map(feature => ({ id: feature.key, name: feature.name, description: feature.description }))
      if (edit.parent === null) delete document['parent']
      else if (edit.parent !== undefined) document['parent'] = edit.parent
      setVisualIdentity(document, edit.visualIdentity)
    })
  })
}

export async function editWorldThing(world: EditableWorld, key: string, edit: ThingEdit): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    if (edit.owner !== undefined && edit.owner !== null && !(await readWorldEditor(world)).characters.some(character => character.key === edit.owner)) throw new InvalidEditProblems([`there is no character "${edit.owner}" to own it`])
    return await editEntityFile(world, ITEMS_DIR, ITEM_FILE_NAME, key, parseItemFile, (document) => {
      for (const field of ['name', 'description', 'quantity', 'quality', 'notable', 'hidden'] as const) if (edit[field] !== undefined) document[field] = edit[field]
      if (edit.containerState !== undefined) object(document, 'container')['state'] = edit.containerState
      if (edit.owner === null) delete document['owner']
      else if (edit.owner !== undefined) document['owner'] = edit.owner
      setVisualIdentity(document, edit.visualIdentity)
    })
  })
}

export async function editWorldFaction(world: EditableWorld, key: string, edit: FactionEdit): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    return await editEntityFile(world, FACTIONS_DIR, FACTION_FILE_NAME, key, parseFactionFile, (document) => {
      for (const field of ['name', 'aliases', 'summary', 'description', 'values', 'structure'] as const) if (edit[field] !== undefined) document[field] = edit[field]
      const start = object(document, 'start')
      if (edit.state?.publicState !== undefined) start['public_state'] = edit.state.publicState
      if (edit.state?.innerState !== undefined) start['inner_state'] = edit.state.innerState
      if (edit.goals !== undefined) {
        const goals = Array.isArray(start['goals']) ? start['goals'] as Json[] : []
        for (const goal of edit.goals) { const target = goals[Number(goal.ref)]; if (target === undefined) continue; for (const field of ['name', 'description', 'status', 'priority'] as const) if (goal[field] !== undefined) target[field] = goal[field] }
      }
    })
  })
}

async function createWorldRelation(world: EditableWorld, edit: NewRelationEdit): Promise<WorldState> {
  if (edit.kind === 'character' || edit.kind === 'knowledge') {
    return await editEntityFile(world, CHARACTERS_DIR, CHARACTER_FILE_NAME, edit.from, parseCharacterFile, document => {
      if (edit.kind === 'character') {
        const relationships = Array.isArray(document['relationships']) ? document['relationships'] as Json[] : []
        if (relationships.some(entry => entry?.['to'] === edit.to)) throw new InvalidEditProblems(['that relationship already exists: to change it send {kind, key, the fields to change}, with the key from list_relationships'])
        relationships.push({ to: edit.to, label: edit.label, summary: edit.summary ?? '', familiarity: edit.familiarity ?? 0, trust: edit.trust ?? 0, affinity: edit.affinity ?? 0, tension: edit.tension ?? 0 }); document['relationships'] = relationships
      } else {
        const knowledge = object(document, 'knowledge')
        const field = edit.toKind === 'location' ? 'locations' : edit.toKind === 'item' ? 'items' : 'exits'
        const entries = Array.isArray(knowledge[field]) ? knowledge[field] as unknown[] : []
        if (edit.toKind === 'exit') {
          const [from, to] = edit.to.split('>')
          if (from === undefined || to === undefined) throw new InvalidEditProblems(['the route key is invalid'])
          if (entries.some(entry => typeof entry === 'object' && entry !== null && (entry as Json)['from'] === from && (entry as Json)['to'] === to)) throw new InvalidEditProblems(['that knowledge relation already exists'])
          entries.push({ from, to })
        } else { if (entries.includes(edit.to)) throw new InvalidEditProblems(['that knowledge relation already exists']); entries.push(edit.to) }
        knowledge[field] = entries
      }
    })
  }
  if (edit.kind === 'exit') return await editEntityFile(world, LOCATIONS_DIR, LOCATION_FILE_NAME, edit.from, parseLocationFile, document => {
    const exits = Array.isArray(document['exits']) ? document['exits'] as Json[] : []
    if (exits.some(entry => entry?.['to'] === edit.to)) throw new InvalidEditProblems(['that route already exists: to change it send {kind, key, the fields to change}, with the key from list_relationships'])
    exits.push({ to: edit.to, description: edit.description, ...(edit.travelSeconds === undefined ? {} : { travel_time_seconds: edit.travelSeconds }), state: edit.state ?? 'open', note: edit.note ?? '' }); document['exits'] = exits
  })
  const faction = edit.kind === 'membership' ? edit.to : edit.from
  if (edit.kind === 'social' && edit.fromKind !== 'faction') throw new InvalidEditProblems(['authored social relationships must start from a faction'])
  return await editEntityFile(world, FACTIONS_DIR, FACTION_FILE_NAME, faction, parseFactionFile, document => {
    if (edit.kind === 'membership') {
      const members = Array.isArray(document['members']) ? document['members'] as Json[] : []
      if (members.some(entry => entry?.['character'] === edit.from)) throw new InvalidEditProblems(['that membership already exists: to change it send {kind, key, the fields to change}, with the key from list_relationships'])
      members.push({ character: edit.from, role: edit.role, rank: edit.rank ?? '', status: edit.status ?? 'active', public: edit.public ?? true, commitment: edit.commitment ?? 0.5 }); document['members'] = members
    } else {
      const relationships = Array.isArray(document['relationships']) ? document['relationships'] as Json[] : []
      if (relationships.some(entry => typeof entry?.['to'] === 'object' && entry['to'] !== null && (entry['to'] as Json)['kind'] === edit.toKind && (entry['to'] as Json)['id'] === edit.to)) throw new InvalidEditProblems(['that relationship already exists: to change it send {kind, key, the fields to change}, with the key from list_relationships'])
      relationships.push({ to: { kind: edit.toKind, id: edit.to }, label: edit.label, summary: edit.summary ?? '', familiarity: edit.familiarity ?? 0, trust: edit.trust ?? 0, affinity: edit.affinity ?? 0, tension: edit.tension ?? 0 }); document['relationships'] = relationships
    }
  })
}

const isNewRelation = (edit: RelationChange): edit is NewRelationEdit => 'create' in edit && edit.create === true

export async function editWorldRelation(world: EditableWorld, edit: RelationChange): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    if (isNewRelation(edit)) return await createWorldRelation(world, edit)
    const parts = relationParts(edit.key)
    if (parts[0] !== edit.kind) throw new InvalidEditProblems([`the relation key "${edit.key}" is not a ${edit.kind} key: copy it exactly from list_relationships ("${edit.kind}:..."), or to make a new one send create: true with from and to and no key`])
    if (edit.kind === 'character' || edit.kind === 'knowledge') {
      const character = parts[1]
      if (character === undefined) throw new InvalidEditProblems(['the relation key is invalid'])
      const folder = await folderOf(world.directory, character)
      if (folder === undefined) throw new InvalidEditProblems([`there is no character "${character}"`])
      return await editEntityFile(world, CHARACTERS_DIR, CHARACTER_FILE_NAME, character, parseCharacterFile, document => {
        if (edit.kind === 'character') {
          const target = parts[2]
          const relationships = Array.isArray(document['relationships']) ? document['relationships'] as Json[] : []
          const index = relationships.findIndex(entry => entry?.['to'] === target)
          if (index < 0) throw new InvalidEditProblems(['the relationship no longer exists: list_relationships shows the keys there are now'])
          if (edit.remove === true) relationships.splice(index, 1)
          else for (const field of ['label', 'summary', 'familiarity', 'trust', 'affinity', 'tension'] as const) if (edit[field] !== undefined) relationships[index]![field] = edit[field]
          document['relationships'] = relationships
        } else {
          const subjectKind = parts[2]; const one = parts[3]; const two = parts[4]
          const knowledge = object(document, 'knowledge')
          const field = subjectKind === 'location' ? 'locations' : subjectKind === 'item' ? 'items' : 'exits'
          const entries = Array.isArray(knowledge[field]) ? knowledge[field] as unknown[] : []
          const index = subjectKind === 'exit' ? entries.findIndex(entry => typeof entry === 'object' && entry !== null && (entry as Json)['from'] === one && (entry as Json)['to'] === two) : entries.indexOf(one)
          if (index < 0) throw new InvalidEditProblems(['the knowledge relation no longer exists: list_relationships shows the keys there are now'])
          entries.splice(index, 1); knowledge[field] = entries
        }
      })
    }
    if (edit.kind === 'exit') {
      const from = parts[1]; const to = parts[2]
      if (from === undefined || to === undefined) throw new InvalidEditProblems(['the exit key is invalid'])
      return await editEntityFile(world, LOCATIONS_DIR, LOCATION_FILE_NAME, from, parseLocationFile, document => {
        const exits = Array.isArray(document['exits']) ? document['exits'] as Json[] : []
        const index = exits.findIndex(entry => entry?.['to'] === to)
        if (index < 0) throw new InvalidEditProblems(['the exit no longer exists: list_relationships shows the keys there are now'])
        if (edit.remove === true) exits.splice(index, 1)
        else {
          for (const field of ['description', 'state', 'note'] as const) if (edit[field] !== undefined) exits[index]![field] = edit[field]
          if (edit.travelSeconds === null) delete exits[index]!['travel_time_seconds']
          else if (edit.travelSeconds !== undefined) exits[index]!['travel_time_seconds'] = edit.travelSeconds
        }
        document['exits'] = exits
      })
    }
    const faction = edit.kind === 'membership' ? parts[1] : parts[2]
    if (faction === undefined) throw new InvalidEditProblems(['the relation key is invalid'])
    return await editEntityFile(world, FACTIONS_DIR, FACTION_FILE_NAME, faction, parseFactionFile, document => {
      if (edit.kind === 'membership') {
        const character = parts[2]
        const members = Array.isArray(document['members']) ? document['members'] as Json[] : []
        const index = members.findIndex(entry => entry?.['character'] === character)
        if (index < 0) throw new InvalidEditProblems(['the membership no longer exists: list_relationships shows the keys there are now'])
        if (edit.remove === true) members.splice(index, 1)
        else for (const field of ['role', 'rank', 'status', 'public', 'commitment'] as const) if (edit[field] !== undefined) members[index]![field] = edit[field]
        document['members'] = members
      } else {
        const targetKind = parts[3]; const target = parts[4]
        const relationships = Array.isArray(document['relationships']) ? document['relationships'] as Json[] : []
        const index = relationships.findIndex(entry => typeof entry?.['to'] === 'object' && entry['to'] !== null && (entry['to'] as Json)['kind'] === targetKind && (entry['to'] as Json)['id'] === target)
        if (index < 0) throw new InvalidEditProblems(['the relationship no longer exists: list_relationships shows the keys there are now'])
        if (edit.remove === true) relationships.splice(index, 1)
        else for (const field of ['label', 'summary', 'familiarity', 'trust', 'affinity', 'tension'] as const) if (edit[field] !== undefined) relationships[index]![field] = edit[field]
        document['relationships'] = relationships
      }
    })
  })
}

async function characterOf(world: EditableWorld, key: string): Promise<CharacterDefinition> {
  const { characters } = await loadCharacters(world.directory)
  const character = characters.find(candidate => candidate.id === key)
  if (character === undefined) throw new InvalidEditProblems([`there is no character "${key}"`])
  return character
}

/** What kinds of things besides characters have a reference picture, and what the images call them. */
const IMAGE_SUBJECT = { place: 'location', thing: 'item' } as const
export type EntityImageKind = keyof typeof IMAGE_SUBJECT

function imageOf(world: EditableWorld, kind: EntityImageKind, id: string, globalId?: string): { image?: string } {
  const file = referenceImagePath(world.directory, { kind: IMAGE_SUBJECT[kind], localId: id, ...(globalId === undefined ? {} : { globalId }) })
  return existsSync(file) ? { image: `/${API_PREFIX}/worlds/state/${kind}/image/file?id=${encodeURIComponent(world.id)}&key=${encodeURIComponent(id)}&v=${statSync(file).mtimeMs}` } : {}
}

async function imageSubjectOf(world: EditableWorld, kind: EntityImageKind, key: string): Promise<{ id: string; name: string; identity?: VisualIdentityInput }> {
  if (kind === 'place') {
    const { locations } = await loadLocations(world.directory)
    const found = locations.find(candidate => candidate.id === key)
    if (found === undefined) throw new InvalidEditProblems([`there is no place "${key}"`])
    return { id: found.id, name: found.name, ...(found.visualIdentity === undefined ? {} : { identity: found.visualIdentity }) }
  }
  const { characters } = await loadCharacters(world.directory)
  const { locations } = await loadLocations(world.directory)
  const { items } = await loadItems(world.directory, { characters: characters.map(character => character.id), locations })
  const found = items.find(candidate => candidate.id === key)
  if (found === undefined) throw new InvalidEditProblems([`there is no thing "${key}"`])
  return { id: found.id, name: found.name, ...(found.visualIdentity === undefined ? {} : { identity: found.visualIdentity }) }
}

/** Generate or replace the reference picture of an authored place or thing from its visual identity. */
export async function generateWorldEntityImage(world: EditableWorld, kind: EntityImageKind, key: string, service: ImageGenerationService): Promise<WorldState> {
  const subject = await imageSubjectOf(world, kind, key)
  if (subject.identity === undefined) throw new InvalidEditProblems([`${subject.name} needs a visual identity before a picture can be generated`])
  await generateReferenceImage(service, {
    root: world.directory,
    subject: { kind: IMAGE_SUBJECT[kind], localId: subject.id, name: subject.name, ...(subject.identity.globalId === undefined ? {} : { globalId: subject.identity.globalId }) },
    identity: { ...subject.identity, subjectKind: IMAGE_SUBJECT[kind], subjectId: 0, version: 1, updatedAt: '' },
    ...worldRendering(world.directory, (await readWorldInfo(world.directory)).artDirection),
  })
  return await readWorldEditor(world)
}

/** The picture the author brought becomes the place's or thing's reference picture. */
export async function uploadWorldEntityImage(world: EditableWorld, kind: EntityImageKind, key: string, png: Uint8Array, originalName?: string): Promise<WorldState> {
  const subject = await imageSubjectOf(world, kind, key)
  try {
    await uploadReferenceImage({ root: world.directory, subject: { kind: IMAGE_SUBJECT[kind], localId: subject.id, name: subject.name, ...(subject.identity?.globalId === undefined ? {} : { globalId: subject.identity.globalId }) }, png, ...(originalName === undefined ? {} : { originalName }) })
  } catch (error) { throw new InvalidEditProblems([error instanceof Error ? error.message : String(error)]) }
  return await readWorldEditor(world)
}

/** Resolve the picture through authored data so request parameters cannot select arbitrary files. */
export async function worldEntityImageFile(world: EditableWorld, kind: EntityImageKind, key: string): Promise<{ file: string; size: number }> {
  const subject = await imageSubjectOf(world, kind, key)
  const file = referenceImagePath(world.directory, { kind: IMAGE_SUBJECT[kind], localId: subject.id, ...(subject.identity?.globalId === undefined ? {} : { globalId: subject.identity.globalId }) })
  return { file, size: (await stat(file)).size }
}

/** Generate or replace the authored character's stable reference portrait. */
export async function generateWorldCharacterPortrait(world: EditableWorld, key: string, service: ImageGenerationService): Promise<WorldState> {
  const character = await characterOf(world, key)
  const identity = character.visualIdentity
  if (identity === undefined) throw new InvalidEditProblems([`${character.name} needs a visual identity before a portrait can be generated`])
  await generateReferenceImage(service, {
    root: world.directory,
    subject: { kind: 'character', localId: character.id, name: character.name, ...(identity.globalId === undefined ? {} : { globalId: identity.globalId }) },
    identity: { ...identity, subjectKind: 'character', subjectId: 0, version: 1, updatedAt: '' },
    ...worldRendering(world.directory, (await readWorldInfo(world.directory)).artDirection),
  })
  return await readWorldEditor(world)
}

/** The picture the author brought becomes the character's portrait. */
export async function uploadWorldCharacterPortrait(world: EditableWorld, key: string, png: Uint8Array, originalName?: string): Promise<WorldState> {
  const character = await characterOf(world, key)
  try {
    await uploadReferenceImage({ root: world.directory, subject: { kind: 'character', localId: character.id, name: character.name, ...(character.visualIdentity?.globalId === undefined ? {} : { globalId: character.visualIdentity.globalId }) }, png, ...(originalName === undefined ? {} : { originalName }) })
  } catch (error) { throw new InvalidEditProblems([error instanceof Error ? error.message : String(error)]) }
  return await readWorldEditor(world)
}

/** Resolve a portrait through authored data so request parameters cannot select arbitrary files. */
export async function worldCharacterPortraitFile(world: EditableWorld, key: string): Promise<{ file: string; size: number }> {
  const character = await characterOf(world, key)
  const file = referenceImagePath(world.directory, { kind: 'character', localId: character.id, ...(character.visualIdentity?.globalId === undefined ? {} : { globalId: character.visualIdentity.globalId }) })
  return { file, size: (await stat(file)).size }
}

/** The document of one trigger as the world's file has it, for editing. */
export async function readWorldTrigger(world: EditableWorld, key: string): Promise<Record<string, unknown>> {
  const found = (await readTriggerDocuments(world.directory)).find(entry => entry['key'] === key)
  if (found === undefined) throw new InvalidEditProblems([`there is no trigger "${key}"`])
  return found
}

/** Makes or replaces one trigger from a complete document, checked as a story start checks it, and answers the world as it stands. */
export async function writeWorldTrigger(world: EditableWorld, key: string, document: unknown): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    await writeTriggerDocument(world.directory, await loadWorldParts(world.directory), key, document)
    return await readWorldEditor(world)
  })
}

/** Removes one trigger, keeping its document in the world's trash, and answers the world as it stands. */
export async function removeWorldTrigger(world: EditableWorld, key: string): Promise<WorldState> {
  return await serialized(world.directory, async () => {
    await deleteTriggerDocument(world.directory, key)
    return await readWorldEditor(world)
  })
}
