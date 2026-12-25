import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RoutineDefinition } from 'dsh-roleplay-model'
import type { DiceDocument } from '../../shared/world-dice.ts'
import type { CalendarDocument, VariableDeclaration, WorldRoutines } from '../../shared/world-daily.ts'
import { InvalidEditProblems } from '../../shared/world-state.ts'
import { CHARACTERS_DIR, loadCharacters } from '../characters/load.ts'
import { CHARACTER_FILE_NAME, parseCharacterFile } from '../characters/character-file.ts'
import { COMMANDS_FILE_NAME, commandVariable, loadCommands, parseCommandsFile } from '../commands/load.ts'
import type { CommandsDocument } from '../../shared/world-commands.ts'
import { DICE_FILE_NAME, loadDice, parseDiceFile } from '../dice/load.ts'
import { CALENDAR_FILE_NAME, loadCalendar, parseCalendarFile } from '../calendar/load.ts'
import { TRIGGERS_FILE_NAME } from '../triggers/load.ts'
import { loadItems } from '../items/load.ts'
import { loadLocations } from '../locations/load.ts'
import { routineProblems } from '../sessions/populate.ts'
import { loadVariables, parseVariablesFile, variableProblems, VARIABLES_FILE_NAME } from '../variables/load.ts'
import { formatIssue } from '../validation.ts'
import { parseWorldFile, WORLD_FILE_NAME } from './world-file.ts'
import { entityFolder, replaceFile, type EditableWorld } from './world-editor.ts'

type Json = Record<string, unknown>

/** `dryRun` reads and checks the document as a write would and writes nothing. */
export interface EditOptions { dryRun?: boolean }

/** The day each character lives, and the places its windows may name. */
export async function readRoutines(world: EditableWorld): Promise<WorldRoutines> {
  const [{ characters }, { locations }] = await Promise.all([loadCharacters(world.directory), loadLocations(world.directory)])
  return {
    characters: characters.map(character => ({ key: character.id, name: character.name, routine: character.routine ?? [] })),
    places: locations.map(place => ({ key: place.id, name: place.name, features: place.features.map(feature => ({ key: feature.key, name: feature.name })) })),
  }
}

/**
 * Replaces the day of one character in its file, keeping everything else in it. The times, days and places are checked as the world is read at a start.
 * @throws {InvalidEditProblems} when the character does not exist or a window is not acceptable; nothing is written.
 */
export async function editRoutine(world: EditableWorld, key: string, windows: readonly RoutineDefinition[], options: EditOptions = {}): Promise<WorldRoutines> {
  const folder = await entityFolder(world.directory, CHARACTERS_DIR, CHARACTER_FILE_NAME, key, parseCharacterFile as never)
  if (folder === undefined) throw new InvalidEditProblems([`there is no character "${key}"`])
  const file = join(world.directory, CHARACTERS_DIR, folder, CHARACTER_FILE_NAME)
  const text = (await readFile(file, 'utf8')).replace(/^﻿/, '')
  const document = JSON.parse(text) as Json
  if (windows.length === 0) delete document['routine']
  else document['routine'] = windows
  const next = JSON.stringify(document, null, /^([ \t]+)"/m.exec(text)?.[1] ?? '  ') + (text.endsWith('\n') ? '\n' : '')
  const parsed = parseCharacterFile(next, folder)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const { locations } = await loadLocations(world.directory)
  const { calendar } = await loadCalendar(world.directory)
  const places = routineProblems([parsed.value], locations, calendar)
  if (places.length > 0) throw new InvalidEditProblems(places)
  if (options.dryRun === true) return await readRoutines(world)
  await replaceFile(file, next)
  return await readRoutines(world)
}

/** The variables the world declares, as the file writes them. */
export async function readVariables(world: EditableWorld): Promise<VariableDeclaration[]> {
  try {
    const parsed = JSON.parse((await readFile(join(world.directory, VARIABLES_FILE_NAME), 'utf8')).replace(/^﻿/, '')) as unknown
    return Array.isArray(parsed) ? parsed as VariableDeclaration[] : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Replaces the world's declarations. They are read as the world is at a start and checked against everything that has a value for one: a variable a
 * character, item, place or the world still gives a value to cannot be removed, and a value must still fit its declaration.
 * @throws {InvalidEditProblems} naming each problem; nothing is written.
 */
export async function editVariables(world: EditableWorld, declarations: readonly VariableDeclaration[], options: EditOptions = {}): Promise<VariableDeclaration[]> {
  const text = `${JSON.stringify(declarations, null, 2)}\n`
  const parsed = parseVariablesFile(text)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const [{ characters }, { locations }] = await Promise.all([loadCharacters(world.directory), loadLocations(world.directory)])
  const { items } = await loadItems(world.directory, { characters: characters.map(character => character.id), locations })
  const worldFile = parseWorldFile(await readFile(join(world.directory, WORLD_FILE_NAME), 'utf8'))
  const problems = variableProblems({ defs: parsed.value, characters, items, locations, values: worldFile.ok ? worldFile.value.variables : undefined })
  if (problems.length > 0) throw new InvalidEditProblems(problems)
  if (options.dryRun === true) return [...declarations]
  if (declarations.length === 0) await rm(join(world.directory, VARIABLES_FILE_NAME), { force: true })
  else await replaceFileOrCreate(join(world.directory, VARIABLES_FILE_NAME), text)
  return await readVariables(world)
}

async function replaceFileOrCreate(file: string, text: string): Promise<void> {
  try { await replaceFile(file, text) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await writeFile(file, text, { flag: 'wx' })
  }
}


/** The calendar of the world as `calendar.json` writes it; a world without one has the northern seasons and no holidays. */
export async function readCalendarDocument(world: EditableWorld): Promise<CalendarDocument> {
  const { calendar } = await loadCalendar(world.directory)
  return { hemisphere: calendar.hemisphere, holidays: calendar.holidays.map(holiday => ({ id: holiday.id, name: holiday.name, on: [...holiday.on] })) }
}

/**
 * Replaces the calendar. The days are read as the file is at a start, and a holiday that a routine of a character or a trigger still names cannot be removed or renamed.
 * A calendar with no holidays and the northern seasons is no file at all.
 * @throws {InvalidEditProblems} naming each problem; nothing is written.
 */
export async function editCalendar(world: EditableWorld, calendar: CalendarDocument, options: EditOptions = {}): Promise<CalendarDocument> {
  const text = `${JSON.stringify(calendar, null, 2)}\n`
  const parsed = parseCalendarFile(text)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const [{ characters }, { locations }] = await Promise.all([loadCharacters(world.directory), loadLocations(world.directory)])
  const problems = routineProblems(characters, locations, parsed.value)
  const triggers = await readFile(join(world.directory, TRIGGERS_FILE_NAME), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error })
  const named = new Set(calendar.holidays.map(holiday => holiday.id))
  for (const id of new Set([...triggers.matchAll(/holiday:([\p{L}\p{N}_-]+)/gu)].map(match => match[1]!))) if (!named.has(id)) problems.push(`a trigger names the holiday "${id}", which the calendar does not have`)
  if (problems.length > 0) throw new InvalidEditProblems(problems)
  if (options.dryRun === true) return calendar
  if (calendar.holidays.length === 0 && calendar.hemisphere === 'north') await rm(join(world.directory, CALENDAR_FILE_NAME), { force: true })
  else await replaceFileOrCreate(join(world.directory, CALENDAR_FILE_NAME), text)
  return await readCalendarDocument(world)
}

/** The checks of a world as its `dice.json` has them; none without the file. */
export async function readDiceDocument(world: EditableWorld): Promise<DiceDocument> {
  const { checks } = await loadDice(world.directory)
  return { checks }
}

/**
 * Replaces the world's checks. They are read as a story start reads them, and a quality of the character that a check adds must be a number the world
 * declares for characters. No checks is no file at all.
 * @throws {InvalidEditProblems} naming each problem; nothing is written.
 */
export async function editDice(world: EditableWorld, dice: DiceDocument, options: EditOptions = {}): Promise<DiceDocument> {
  const written = dice.checks.map(({ reading, compare, ...check }) => ({ ...check, ...(reading === undefined || reading === 'total' ? {} : { reading }), ...(compare === undefined || compare === 'absolute' ? {} : { compare }) }))
  const text = `${JSON.stringify({ checks: written }, null, 2)}\n`
  const parsed = parseDiceFile(text)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const declared = await loadVariables(world.directory)
  const problems = parsed.value.flatMap((check) => {
    if (check.modifier === undefined) return []
    const variable = declared.defs.find(def => def.key === check.modifier)
    return variable === undefined || variable.kind !== 'number' || (variable.subject !== 'character') ? [`the check "${check.key}" adds "${check.modifier}", which the world does not declare as a number about characters (Tracked values)`] : []
  })
  if (problems.length > 0) throw new InvalidEditProblems(problems)
  if (options.dryRun === true) return dice
  if (dice.checks.length === 0) await rm(join(world.directory, DICE_FILE_NAME), { force: true })
  else await replaceFileOrCreate(join(world.directory, DICE_FILE_NAME), text)
  return await readDiceDocument(world)
}

/** The world's own slash commands as `commands.json` has them; none without the file. */
export async function readCommandsDocument(world: EditableWorld): Promise<CommandsDocument> {
  const { commands } = await loadCommands(world.directory)
  return { commands: commands.map(command => ({ word: command.word, description: command.description, key: command.key })) }
}

/**
 * Replaces the world's commands. They are read as a story start reads them, and the flag a command raises must not be a value the world declares itself.
 * No commands is no file at all.
 * @throws {InvalidEditProblems} naming each problem; nothing is written.
 */
export async function editCommands(world: EditableWorld, document: CommandsDocument, options: EditOptions = {}): Promise<CommandsDocument> {
  const written = document.commands.map(({ key, ...command }) => ({ ...command, ...(key === undefined || key === command.word ? {} : { key }) }))
  const text = `${JSON.stringify({ commands: written }, null, 2)}\n`
  const parsed = parseCommandsFile(text)
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  const declared = new Set((await loadVariables(world.directory)).defs.map(def => def.key))
  const problems = parsed.value.flatMap(command => (declared.has(commandVariable(command)) ? [`the command "/${command.word}" raises the flag "${commandVariable(command)}", which the world already declares as a tracked value`] : []))
  if (problems.length > 0) throw new InvalidEditProblems(problems)
  if (options.dryRun === true) return document
  if (document.commands.length === 0) await rm(join(world.directory, COMMANDS_FILE_NAME), { force: true })
  else await replaceFileOrCreate(join(world.directory, COMMANDS_FILE_NAME), text)
  return await readCommandsDocument(world)
}
