import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintWorld } from '@dsh-agentic-roleplay/state'
import type { CharacterDefinition, LocationDefinition, LoreDefinition, VariableDefinitionInput } from 'dsh-roleplay-model'
import { readFile } from 'node:fs/promises'
import { Reader } from '../validation.ts'
import { subfolders } from '../folders.ts'
import { parseCharacterFile } from '../characters/character-file.ts'
import { parseFactionFile } from '../factions/faction-file.ts'
import { parseItemFile } from '../items/item-file.ts'
import { parseLocationFile } from '../locations/location-file.ts'
import { parseLoreFile } from '../lore/lore-file.ts'
import { ENTITY_FOLDERS } from '../worlds/entity-folders.ts'
import { copyWorldPrompts } from '../prompts/library.ts'
import { loadWorldParts } from '../triggers/parts.ts'
import { withScratchStory } from '../worlds/scratch.ts'
import { InvalidEditProblems } from '../../shared/world-state.ts'
import { norm } from '../import/run.ts'
import { CheckSkipped, foundBy, type Check, type Found } from './check.ts'
import { loaded } from './loaded.ts'

/** Words that name one thing a story tracks; a world that declares two of one group tracks it twice. */
const SYNONYMS: readonly (readonly string[])[] = [
  ['hp', 'health', 'hitpoints', 'healthpoints', 'life', 'vitality'],
  ['mp', 'mana', 'magicpoints', 'magicpower'],
  ['xp', 'exp', 'experience', 'experiencepoints'],
  ['gold', 'money', 'coins', 'cash', 'currency'],
  ['stamina', 'energy', 'endurance'],
  ['sanity', 'san'],
  ['level', 'lvl'],
]

/** The group of meaning a variable's key or name falls in: a synonym group, else the word itself. */
const meanings = (def: VariableDefinitionInput): Set<string> => {
  const found = new Set<string>()
  for (const word of [def.key, def.name].map(norm).filter(word => word !== '')) {
    const group = SYNONYMS.findIndex(names => names.includes(word))
    found.add(group < 0 ? word : `group:${group}`)
  }
  return found
}

export const overlapping = (a: VariableDefinitionInput, b: VariableDefinitionInput): boolean => {
  if (a.subject !== b.subject || a.kind !== b.kind) return false
  const left = a.only ?? []
  const right = b.only ?? []
  return left.length === 0 || right.length === 0 || left.some(key => right.includes(key))
}

/** Pairs of tracked values that mean the same thing for the same subjects. */
export function duplicateValues(defs: readonly VariableDefinitionInput[]): [VariableDefinitionInput, VariableDefinitionInput][] {
  const pairs: [VariableDefinitionInput, VariableDefinitionInput][] = []
  for (let i = 0; i < defs.length; i++) {
    const own = meanings(defs[i]!)
    for (let j = i + 1; j < defs.length; j++) {
      if (overlapping(defs[i]!, defs[j]!) && [...meanings(defs[j]!)].some(meaning => own.has(meaning))) pairs.push([defs[i]!, defs[j]!])
    }
  }
  return pairs
}

const FIELDS_LISTED = 6

/** What fixes a finding of the graph lint whose fix is the same every time. */
const GRAPH_HINTS: Readonly<Record<string, string>> = {
  'character-unplaced': 'Give the character a starting place in their own file (start.location); a relationship does not place anyone.',
  'location-no-exit': 'Add a way (an exit) between this place and one the story can reach.',
  'location-unreachable': 'Add a way from a place the story can reach to this one, or from the place the story starts in.',
}

const asSkip = (error: unknown): never => {
  if (error instanceof InvalidEditProblems) throw new CheckSkipped('other files of the world have problems that come first')
  throw error
}

const validity: Check = {
  id: 'world-valid',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Every file of the world reads and everything that refers to something refers to something that is there, as a story start checks it (it names the problems of the first part of the world that has any).',
  async run(input) {
    const check = await loaded.validity(input)
    const found: Found[] = check.problems.map(problem => ({ severity: 'error', code: 'invalid', where: problem.where, message: problem.message, hint: 'Fix it, then run the check again: the next part of the world may have problems of its own.' }))
    if (check.more > 0) found.push({ severity: 'error', code: 'invalid', where: '(the world)', message: `${check.more} more problems are not listed` })
    return foundBy('world-valid', found)
  },
}

const graph: Check = {
  id: 'world-graph',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Places no one can reach or leave, ways with no way back, a lock whose key does not exist, two characters, places or things with one name, characters nobody knows.',
  async run(input) {
    const { world } = input
    if (!(await loaded.validity(input)).ok) throw new CheckSkipped('the world has problems that come first (see world-valid)')
    const parts = await loadWorldParts(world.directory).catch(asSkip)
    return foundBy('world-graph', withScratchStory(parts, story => lintWorld(story).map((finding): Found => ({ severity: finding.severity, code: finding.code, where: `${finding.subject.kind}:${finding.subject.key}`, message: finding.message, ...(GRAPH_HINTS[finding.code] === undefined ? {} : { hint: GRAPH_HINTS[finding.code]! }) }))))
  },
}

const values: Check = {
  id: 'duplicate-values',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Tracked values that mean the same thing for the same subjects (health and hp), which the story would keep twice.',
  async run(input) {
    const { defs } = await loaded.variables(input)
    return foundBy('duplicate-values', duplicateValues(defs).map(([a, b]): Found => ({
      severity: 'warning',
      code: 'duplicate-value',
      where: 'variables.json',
      message: `${a.key} (${a.name}) and ${b.key} (${b.name}) look like the same tracked value for the same ${a.subject}s`,
      hint: 'Keep one and remove the other from variables.json and from the files that give it a starting value; which one is right is a choice.',
    })))
  },
}

const names: Check = {
  id: 'name-clashes',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'A character\'s alias that is another character\'s name or alias, two organisations or two lore entries with one name.',
  async run(input) {
    const [{ characters }, { factions }, { lore }] = await Promise.all([loaded.characters(input), loaded.factions(input), loaded.lore(input)])
    const found: Found[] = []
    const owners = new Map<string, string>()
    for (const character of characters) {
      const seen = new Set<string>()
      for (const label of [character.name, ...character.aliases]) {
        const word = norm(label)
        if (word === '' || seen.has(word)) continue
        seen.add(word)
        const other = owners.get(word)
        if (other !== undefined && other !== character.id) found.push({ severity: 'warning', code: 'alias-clash', where: `characters/${character.id}`, message: `"${label}" names both ${other} and ${character.id}, so a mention cannot be told apart`, hint: 'Give one of them a name or alias of its own.' })
        else owners.set(word, character.id)
      }
    }
    const twice = (kind: string, entries: readonly { id: string; label: string }[]): void => {
      const seen = new Map<string, string>()
      for (const entry of entries) {
        const word = norm(entry.label)
        const other = seen.get(word)
        if (word !== '' && other !== undefined) found.push({ severity: 'warning', code: 'name-twice', where: `${kind}/${entry.id}`, message: `${kind}/${other} and ${kind}/${entry.id} are both called "${entry.label}"` })
        else seen.set(word, entry.id)
      }
    }
    twice('factions', factions.map(entry => ({ id: entry.id, label: entry.name })))
    twice('lore', lore.map(entry => ({ id: entry.id, label: entry.title })))
    return foundBy('name-clashes', found)
  },
}

const NUMERALS = /[\p{N}一二三四五六七八九十零〇两百千]/u

/** Whether two names differ in exactly one place: a letter changed, added, left out, or two neighbours swapped. A difference in a number (Room 3, Room 4) is a pattern, not a slip. */
export function oneApart(a: string, b: string): boolean {
  const x = [...a]
  const y = [...b]
  if (Math.abs(x.length - y.length) > 1 || a === b) return false
  let start = 0
  while (start < x.length && start < y.length && x[start] === y[start]) start += 1
  let endX = x.length
  let endY = y.length
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX -= 1; endY -= 1 }
  const left = x.slice(start, endX)
  const right = y.slice(start, endY)
  const swapped = left.length === 2 && right.length === 2 && left[0] === right[1] && left[1] === right[0]
  if (!(left.length <= 1 && right.length <= 1) && !swapped) return false
  return ![...left, ...right].some(char => NUMERALS.test(char))
}

/** The shortest name that is compared: a very short one differs from many others by one letter. */
const MIN_CONFUSABLE = 4

const confusable: Check = {
  id: 'name-confusable',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Two characters, places or organisations whose names differ by one letter (Mara and Mira): readers and the models mix them up, though they are two. Numbered names (Room 3, Room 4) are not reported.',
  async run(input) {
    const [{ characters }, { locations }, { factions }] = await Promise.all([loaded.characters(input), loaded.locations(input), loaded.factions(input)])
    const kinds: [string, { id: string; name: string }[]][] = [['characters', characters], ['locations', locations], ['factions', factions]]
    const found: Found[] = []
    for (const [kind, entries] of kinds) {
      const names = entries.map(entry => ({ id: entry.id, name: norm(entry.name) })).filter(entry => [...entry.name].length >= (/[\u3400-\u9fff]/u.test(entry.name) ? 2 : MIN_CONFUSABLE))
      for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) {
        if (!oneApart(names[a]!.name, names[b]!.name)) continue
        const first = entries.find(entry => entry.id === names[a]!.id)!
        const second = entries.find(entry => entry.id === names[b]!.id)!
        found.push({ severity: 'info', code: 'confusable-names', where: `${kind}/${second.id}`, message: `${kind}/${first.id} ("${first.name}") and ${kind}/${second.id} ("${second.name}") differ by one letter, so they are easy to mix up`, hint: 'If they are two, give one a clearly different name; if they are one, keep one and point everything that names the other at it.' })
      }
    }
    return foundBy('name-confusable', found)
  },
}

const prompts: Check = {
  id: 'world-prompts',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'The prompts the world carries are prompts the product has, are not empty and use only the variables each is given: a world with a bad one cannot start a story.',
  async run({ world }) {
    const scratch = await mkdtemp(join(tmpdir(), 'world-prompts-'))
    try {
      return foundBy('world-prompts', copyWorldPrompts(world.directory, scratch).map((problem): Found => ({ severity: 'error', code: 'prompt', where: problem.path.slice(world.directory.length + 1) || problem.path, message: problem.message })))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  },
}

const PARSERS = { characters: parseCharacterFile, locations: parseLocationFile, factions: parseFactionFile, items: parseItemFile, lore: parseLoreFile } as const

const unread: Check = {
  id: 'unread-fields',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Fields in a character, place, organisation, thing or lore file that nothing reads, so what they say never reaches a story: usually a field written under a name the format does not have.',
  async run({ world }) {
    const found: Found[] = []
    for (const { key, directory, file } of ENTITY_FOLDERS) {
      for (const id of await subfolders(join(world.directory, directory)).catch(() => [] as string[])) {
        const text = await readFile(join(world.directory, directory, id, file), 'utf8').catch(() => undefined)
        if (text === undefined) continue
        let parsed = false
        const { unread: fields, read } = Reader.unreadBy(() => { parsed = PARSERS[key](text, id).ok })
        if (!parsed || fields.length === 0) continue
        found.push({ severity: 'warning', code: 'field-unread', where: `${directory}/${id}`, message: `${fields.slice(0, FIELDS_LISTED).join(', ')}${fields.length > FIELDS_LISTED ? ` and ${fields.length - FIELDS_LISTED} more` : ''} in ${file} ${fields.length === 1 ? 'is' : 'are'} not read by anything, so a story never sees ${fields.length === 1 ? 'it' : 'them'}`, hint: `Move the words to the field that holds them, and remove the one that is not read. The fields a ${file} reads: ${read.join(', ')}.` })
      }
    }
    return foundBy('unread-fields', found)
  },
}

/** The places a character knows exist when the story starts: what its file says, plus what it can see from where it starts (as `populateKnowledge` fills them). */
export function knownPlaces(character: CharacterDefinition, locations: readonly LocationDefinition[]): Set<string> {
  const places = new Map(locations.map(place => [place.id, place]))
  const known = new Set<string>(character.knowledge?.locations ?? [])
  for (const way of character.knowledge?.exits ?? []) {
    known.add(way.from)
    known.add(way.to)
  }
  const start = character.start.place?.location
  if (start === undefined) return known
  known.add(start)
  const here = places.get(start)
  for (const exit of here?.exits ?? []) known.add(exit.to)
  // A way back is made from the other side unless the file says one way.
  for (const other of locations) for (const exit of other.exits) if (exit.to === start && !exit.oneWay) known.add(other.id)
  return known
}

/**
 * What the world's authored knowledge does not cover: a player character who knows only the place they start in, a day that
 * takes someone somewhere they do not know exists, and lore that only characters who know it can recall but that nobody knows.
 * These are warnings, not errors: a character cut off on purpose is a choice, and the check says so in the hint.
 */
export function knowledgeCoverage(characters: readonly CharacterDefinition[], locations: readonly LocationDefinition[], lore: readonly LoreDefinition[]): Found[] {
  const names = new Map(locations.map(place => [place.id, place.name]))
  const found: Found[] = []
  for (const character of characters) {
    const known = knownPlaces(character, locations)
    if (character.role === 'playable' && locations.length > 1 && known.size <= 1) {
      found.push({
        severity: 'warning',
        code: 'knowledge-only-start',
        where: `characters/${character.id}`,
        message: `${character.name} knows ${known.size === 0 ? 'no place at all' : 'only the place they start in'}, though the world has ${locations.length} places`,
        hint: 'Add the places a person of this world would know (home, work, the settlement) to knowledge.locations. Ignore this if being cut off is the point.',
      })
    }
    for (const window of character.routine ?? []) {
      if (window.location === undefined || known.has(window.location)) continue
      found.push({
        severity: 'warning',
        code: 'knowledge-routine-unknown',
        where: `characters/${character.id}`,
        message: `${character.name}'s day takes them to ${names.get(window.location) ?? window.location}, which they do not know exists`,
        hint: `Add "${window.location}" to knowledge.locations, or change the routine.`,
      })
    }
  }
  for (const entry of lore) {
    if (entry.scope !== 'listed' || entry.knownBy.length > 0) continue
    found.push({
      severity: 'warning',
      code: 'lore-known-by-nobody',
      where: `lore/${entry.id}`,
      message: `"${entry.title}" is listed lore but no character knows it, so no character will ever recall it`,
      hint: 'Name who knows it in known_by, or set its scope to everyone if it is common knowledge.',
    })
  }
  return found
}

const knowledge: Check = {
  id: 'knowledge-coverage',
  kit: 'consistency',
  mode: 'code',
  needs: [],
  description: 'Authored knowledge that leaves a player character knowing only where they start, a routine that goes where the character does not know, or listed lore nobody knows so no character can recall it.',
  async run(input) {
    const [{ characters }, { locations }, { lore }] = await Promise.all([loaded.characters(input), loaded.locations(input), loaded.lore(input)])
    return foundBy('knowledge-coverage', knowledgeCoverage(characters, locations, lore))
  },
}

export const consistencyChecks: readonly Check[] = [validity, graph, values, names, confusable, prompts, unread, knowledge]
