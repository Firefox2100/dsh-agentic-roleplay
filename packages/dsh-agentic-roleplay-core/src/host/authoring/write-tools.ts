import { lettersOf } from '../import/opening-parts.ts'
import { checkOpeningSpeakers } from './opening-speakers.ts'
import { defineTool, type PreToolDecision, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { authoredWorldOf } from '../../shared/authoring-chat.ts'
import { InvalidEditProblems, parseRelationEdit } from '../../shared/world-state.ts'
import { editWorldNarrationVoice, editWorldPlots, editWorldRelation, readWorldEditor } from '../worlds/world-editor.ts'
import { serialized } from '../worlds/world-file-io.ts'
import { editWorldInfo, readWorldInfo } from '../worlds/world-info.ts'
import { editRoutine, readRoutines } from '../worlds/daily-life.ts'
import { parseRoutineEdit } from '../../shared/world-daily.ts'
import { isReviewing } from '../import/run-import.ts'
import { parseWorldInfoEdit, type WorldInfo } from '../../shared/world-info.ts'
import { parsePlotsFile } from '../plots/load.ts'
import { deleteTriggerDocument, writeTriggerDocument } from '../triggers/files.ts'
import { loadWorldParts } from '../triggers/parts.ts'
import { checkWorld } from '../worlds/world-check.ts'
import { formatIssue } from '../validation.ts'
import { AUTHORED_ENTITY_KINDS, createAuthoredEntity, deleteAuthoredEntity, readAuthoredEntityDocument, replaceAuthoredEntity, updateAuthoredEntity, type AuthoredEntityKind } from './documents.ts'
import type { AuthoredWorldReader } from './read-tools.ts'
import { WORLD_FILE_KINDS, isWorldFileKind, writeWorldFile } from './world-files.ts'
import { PACK_MUTATION_TOOLS } from './pack-tools.ts'
import { PROMPT_MUTATION_TOOLS, PROSE_PROMPTS } from './prompt-tools.ts'
import { IMAGE_MUTATION_TOOLS } from './image-tools.ts'
import { WORKFLOW_MUTATION_TOOLS } from './workflow-tools.ts'
import { MUSIC_MUTATION_TOOLS } from './music-tools.ts'
import { updatePlot, updateTrigger, updateWorldFileEntry } from './partial.ts'
import { changedFields, createdFields, plain, sizeOf, type Summary } from './approval-summary.ts'

const output = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]
const jsonOutput = { schema: { type: 'json' as const }, render: (_args: unknown, value: unknown) => output(value) }
const kindParameter = { type: 'string' as const, required: true as const, enum: AUTHORED_ENTITY_KINDS }
const keyParameter = { type: 'string' as const, required: true as const, description: 'Stable entity key.' }
const approvedDocuments = new WeakMap<ToolExecution, { document: unknown }>()

/** The fields of `world.json` the assistant changes: what the world says about itself. The name, the preset, the lorebooks, the sampling and the tool switches are the person's choices and stay theirs. */
export const WORLD_INFO_FIELDS = ['description', 'tags', 'rules', 'opening', 'openingParts', 'alternateOpenings', 'startQuestions', 'startingTime', 'timeZone', 'version', 'authorName', 'authorUrl', 'name', 'preset', 'lorebooks', 'language', 'sampling', 'artDirection', 'tools', 'autonomy'] as const

export const AUTHORING_MUTATION_TOOLS = new Set(['import_preset', 'reshape_opening', 'edit_world_info', 'create_world_element', 'replace_world_element', 'update_world_element', 'delete_world_element', 'edit_world_relationship', 'replace_world_plots', 'update_world_plot', 'write_world_trigger', 'update_world_trigger', 'delete_world_trigger', 'write_world_file', 'update_world_file', ...PROMPT_MUTATION_TOOLS, ...PACK_MUTATION_TOOLS, ...IMAGE_MUTATION_TOOLS, ...WORKFLOW_MUTATION_TOOLS, ...MUSIC_MUTATION_TOOLS])
AUTHORING_MUTATION_TOOLS.add('set_world_routine')
AUTHORING_MUTATION_TOOLS.add('set_world_narration_voice')

function result(action: string, kind: string, key: string, state: Awaited<ReturnType<typeof readWorldEditor>>, extra: Record<string, unknown> = {}): unknown {
  return { action, kind, key, counts: { characters: state.characters.length, locations: state.places.length, items: state.things.length, factions: state.factions.length, lore: state.lore?.length ?? 0, plots: state.plots.length, relationships: state.relations.length }, ...extra }
}

function fileKind(value: unknown) {
  if (!isWorldFileKind(value)) throw new InvalidEditProblems([`kind must be one of ${WORLD_FILE_KINDS.join(', ')}`])
  return value
}

function plotDocument(value: unknown) {
  const parsed = parsePlotsFile(JSON.stringify([value]))
  if (!parsed.ok) throw new InvalidEditProblems(parsed.issues.map(formatIssue))
  return parsed.value[0]!
}

/** Checks a write the way its tool will, and writes nothing: a change the tool would refuse is not put to the person. @throws {InvalidEditProblems} */
export async function validateMutation(reader: AuthoredWorldReader, exec: ToolExecution): Promise<void> {
  const args = exec.arguments as Record<string, unknown>
  if (exec.name === 'set_world_routine') {
    const { record } = await reader.read(exec)
    await editRoutine({ id: record.summary.id, directory: record.directory }, String(args['key']), parseRoutineEdit({ windows: args['windows'] }), { dryRun: true })
    return
  }
  if (exec.name === 'edit_world_info') { const { record } = await reader.read(exec); await checkOpeningSpeakers(record.directory, parseWorldInfoEdit(args['changes'])); return }
  if (!['create_world_element', 'replace_world_element', 'update_world_element', 'write_world_trigger', 'update_world_trigger', 'write_world_file', 'update_world_file', 'update_world_plot'].includes(exec.name)) return
  const { record } = await reader.read(exec)
  if (exec.name === 'update_world_plot') { await updatePlot({ id: record.summary.id, directory: record.directory }, String(args['key']), args['changes'], { dryRun: true }); return }
  if (exec.name === 'update_world_trigger') { await updateTrigger(record.directory, await loadWorldParts(record.directory), String(args['key']), args['changes'], { dryRun: true }); return }
  if (exec.name === 'update_world_file') { await updateWorldFileEntry({ id: record.summary.id, directory: record.directory }, fileKind(args['kind']), String(args['key']), args['changes'], { dryRun: true }); return }
  if (exec.name === 'write_world_file') { await writeWorldFile({ id: record.summary.id, directory: record.directory }, fileKind(args['kind']), args['document'], { dryRun: true }); return }
  const world = { id: record.summary.id, directory: record.directory }
  const key = String(args['key'])
  if (exec.name === 'write_world_trigger') { await writeTriggerDocument(record.directory, await loadWorldParts(record.directory), key, args['document'], { dryRun: true }); return }
  if (exec.name === 'update_world_element') { await updateAuthoredEntity(world, args['kind'] as AuthoredEntityKind, key, args['changes'], { refuseUnread: true, dryRun: true }); return }
  const write = exec.name === 'create_world_element' ? createAuthoredEntity : replaceAuthoredEntity
  await write(world, args['kind'] as AuthoredEntityKind, key, args['document'], { refuseUnread: true, dryRun: true })
}

/** Which openings (the world's own, or an alternate by position) hold other words than before, ignoring quotation marks and spacing: a change of form alone must not change them. */
function openingWordsChanged(before: WorldInfo, after: WorldInfo): string[] {
  const changed: string[] = []
  if (lettersOf(before.opening) !== lettersOf(after.opening)) changed.push('opening')
  after.alternateOpenings.forEach((entry, index) => { const was = before.alternateOpenings[index]; if (was !== undefined && lettersOf(was.text) !== lettersOf(entry.text)) changed.push(`alternate:${index}`) })
  return changed
}

/** The most problems a write reports back; `check_world` lists the rest. */
const REPORTED_PROBLEMS = 8

/**
 * A write is allowed to leave the world unfinished (a character first, its place next), so the check is advice, not a refusal: the assistant sees at once what its edit
 * left open instead of finding out when a story is started.
 */
export function withWorldCheck(reader: AuthoredWorldReader, tool: ToolDefinition): ToolDefinition {
  const run = tool.execute as (args: unknown, exec: ToolExecution) => Promise<unknown>
  return {
    ...tool,
    async execute(args: never, exec: ToolExecution) {
      const done = await run(args, exec)
      if (done === null || typeof done !== 'object') return done as never
      const { record } = await reader.read(exec)
      const check = await checkWorld(record)
      if (check.ok) return { ...done, check_world: 'ok: a story could start from this world' } as never
      const shown = check.problems.slice(0, REPORTED_PROBLEMS).map(problem => `${problem.where}: ${problem.message}`)
      return { ...done, check_world: { ok: false, still_open: shown, more: check.problems.length - shown.length + check.more, note: 'Not an error of this edit; fix what the world still needs before the end of the turn (check_world lists all).' } } as never
    },
  } as ToolDefinition
}

export function authoredWorldWriteTools(reader: AuthoredWorldReader): ToolDefinition[] {
  return [
    defineTool({
      name: 'set_world_narration_voice',
      description: 'Set the voice ID used for narration in this world. An empty voice clears the setting and uses the default. Character voices are edited on their character documents.',
      parameters: { voice: { type: 'string', required: true, description: 'The speech provider voice ID, or empty for the default.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        await editWorldNarrationVoice({ id: record.summary.id, directory: record.directory }, args.voice)
        return { action: 'set', voice: args.voice.trim() } as never
      },
    }),
    defineTool({
      name: 'get_world_routines',
      description: 'Read the daily routines of each character and the places and features they can name.',
      parameters: {}, output: jsonOutput, isConcurrencySafe: () => true,
      async execute(_args, exec) {
        const { record } = await reader.read(exec)
        return await readRoutines({ id: record.summary.id, directory: record.directory }) as never
      },
    }),
    defineTool({
      name: 'set_world_routine',
      description: 'Replace one character’s daily routine with the complete list of windows. Each window has days, from, to, activity, interruptible, and optional on, location, feature, position and sleep. Use an empty list to clear it. Read get_world_routines for valid keys and examples.',
      parameters: { key: { type: 'string', required: true }, windows: { type: 'json', required: true, description: 'The complete list of routine windows for this character.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        await serialized(record.directory, () => editRoutine(world, args.key, parseRoutineEdit({ windows: args.windows })))
        return { action: 'set', character: args.key } as never
      },
    }),
    defineTool({
      name: 'create_world_element',
      description: 'Create a character, location, item, faction or lore entry from a complete authored JSON document. Load the skill for its kind first (world-characters, world-places, world-items, world-factions, world-lore): it lists the fields, their types and allowed values. The key becomes its stable id. A character that is somewhere in the story needs start.location, the key of an existing place (start: {"location": "<place key>"}); one without it is in no place. Requires user approval.',
      parameters: { kind: kindParameter, key: keyParameter, document: { type: 'json', required: true, description: 'Complete snake_case document in the world file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        await createAuthoredEntity(world, args.kind as AuthoredEntityKind, args.key, args.document, { refuseUnread: true })
        return result('created', args.kind, args.key, await readWorldEditor(world)) as never
      },
    }),
    defineTool({
      name: 'replace_world_element',
      description: 'Update a character, location, item, faction or lore entry by replacing its complete authored JSON document. Read its source first. The stable id cannot be changed. Requires user approval.',
      parameters: { kind: kindParameter, key: keyParameter, document: { type: 'json', required: true, description: 'Complete replacement snake_case document in the world file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        const expected = approvedDocuments.get(exec)
        await replaceAuthoredEntity(world, args.kind as AuthoredEntityKind, args.key, args.document, { refuseUnread: true, ...(expected === undefined ? {} : { expected }) })
        return result('replaced', args.kind, args.key, await readWorldEditor(world)) as never
      },
    }),
    defineTool({
      name: 'update_world_element',
      description: 'Change some fields of a character, location, item, faction or lore entry and leave everything else as it is: send only the fields that change, in the world file format (the same names the entry\'s source shows), and they are merged into the stored document. An object is merged field by field (start: {"location": "<place key>"} changes only the place); null removes a field; a list or a text replaces what was there whole, so a list you change must be sent complete. The stable id cannot be changed. Prefer this to replace_world_element for any change that is not a rewrite. Requires user approval.',
      parameters: { kind: kindParameter, key: keyParameter, changes: { type: 'json', required: true, description: 'The fields to change, as a snake_case object in the world file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        const expected = approvedDocuments.get(exec)
        await updateAuthoredEntity(world, args.kind as AuthoredEntityKind, args.key, args.changes, { refuseUnread: true, ...(expected === undefined ? {} : { expected }) })
        return result('updated', args.kind, args.key, await readWorldEditor(world)) as never
      },
    }),
    defineTool({
      name: 'delete_world_element',
      description: 'Delete a character, location, item, faction or lore entry. The folder is moved into the world’s .trash directory so it can be recovered. Requires user approval.',
      parameters: { kind: kindParameter, key: keyParameter },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        const recoveredFrom = await deleteAuthoredEntity(world, args.kind as AuthoredEntityKind, args.key, approvedDocuments.get(exec))
        return result('deleted', args.kind, args.key, await readWorldEditor(world), { recoverable: true, trashPath: recoveredFrom }) as never
      },
    }),
    defineTool({
      name: 'edit_world_info',
      description: `Change world.json fields: ${WORLD_INFO_FIELDS.join(', ')}. Read get_world_info first. Give only fields to change; lists and nested settings replace their previous values, so include everything to keep. Use choose_image_workflow for workflow and workflowParams, and set_world_music_direction for music. Load the world-info skill for opening formats. Use reshape_opening to change only an opening's form. Requires user approval.`,
      parameters: { changes: { type: 'json', required: true, description: 'The fields to change, with their new values.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const edit = parseWorldInfoEdit(args.changes)
        const refused = Object.keys(edit).filter(key => !(WORLD_INFO_FIELDS as readonly string[]).includes(key))
        if (refused.length > 0) throw new InvalidEditProblems([`${refused.join(', ')} cannot be changed here: ${WORLD_INFO_FIELDS.join(', ')} can`])
        if (await isReviewing(record.directory)) {
          const protectedFields = ['name', 'preset', 'lorebooks', 'language', 'sampling', 'artDirection', 'tools', 'autonomy']
          const changed = Object.keys(edit).filter(key => protectedFields.includes(key))
          if (changed.length > 0) throw new InvalidEditProblems([`${changed.join(', ')} are left to the person during card import`])
        }
        if (edit.artDirection?.workflow !== undefined || edit.artDirection?.workflowParams !== undefined) throw new InvalidEditProblems(['use choose_image_workflow to change the workflow'])
        await checkOpeningSpeakers(record.directory, edit)
        const before = await readWorldInfo(record.directory)
        const info = await editWorldInfo(record.directory, edit)
        await reader.refresh()
        const reworded = openingWordsChanged(before, info)
        return { action: 'edited', kind: 'world info', changed: Object.keys(edit), info, ...(reworded.length === 0 ? {} : { opening_words_changed: reworded, note: 'The words of these openings are not what they were. If you only meant to change their form (plain text or parts), put the original words back or use reshape_opening, which keeps every word.' }) } as never
      },
    }),
    defineTool({
      name: 'edit_world_relationship',
      description: 'Create, update or remove one authored character relationship, knowledge edge, faction membership, faction social tie or map exit. To create: {"create": true, "kind", "from", "to", and the fields the kind needs (label for character and social, role for membership, description for exit, toKind for knowledge)}, with no key. To change (the label and summary of a character or social relationship, the numbers, a role, the description of a route): {"kind", "key", the fields to change}, the key copied exactly from list_relationships; no from or to, and nothing is deleted or re-created, so nothing else changes. The ends of a relationship cannot be changed: remove it and create the new one. To remove: {"kind", "key", "remove": true}. Requires user approval.',
      parameters: { change: { type: 'json', required: true, description: 'Relationship change accepted by the world editor.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        const change = parseRelationEdit(args.change)
        const state = await editWorldRelation(world, change)
        return result('edited', 'relationship', 'key' in change ? change.key : `${change.from}->${change.to}`, state) as never
      },
    }),
    defineTool({
      name: 'replace_world_plots',
      description: 'Replace the complete authored plot list. Use list_plots first; this operation creates, updates and deletes plots together. Requires user approval.',
      parameters: { plots: { type: 'array', required: true, items: { type: 'json' }, description: 'Complete plot documents in the authored snake_case format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        const state = await editWorldPlots(world, { plots: args.plots.map(plotDocument) })
        return result('replaced', 'plots', '*', state) as never
      },
    }),
    defineTool({
      name: 'update_world_plot',
      description: 'Change some fields of one plot and leave the other fields and the other plots as they are: send only what changes, in the plot file format (see get_plot). An object is merged field by field, null removes a field, and a list (hooks, developments, participants) replaces what was there whole, so a changed list must be sent complete. The whole list is checked as replace_world_plots checks it. Prefer this to replace_world_plots for any change to one plot. Requires user approval.',
      parameters: { key: keyParameter, changes: { type: 'json', required: true, description: 'The fields to change, as a snake_case object in the plot file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const world = { id: record.summary.id, directory: record.directory }
        await updatePlot(world, args.key, args.changes)
        return result('updated', 'plot', args.key, await readWorldEditor(world)) as never
      },
    }),
    defineTool({
      name: 'write_world_trigger',
      description: 'Create or replace one trigger (something the world does by itself) in triggers.json, from a complete document in the file format, by its key. It is read as a story start reads it and refused, with every problem, when it is malformed or names a character, place, item, variable or trigger the world does not have; read get_world_trigger first when replacing. Requires user approval.',
      parameters: { key: keyParameter, document: { type: 'json', required: true, description: 'Complete snake_case trigger: name, when (condition), effects (one to six: edit, beat, cue), and optionally repeat, cooldown_seconds, chance, priority, expires, announce. A beat or cue may have a while condition and names such as {where:character}.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const action = await serialized(record.directory, async () => await writeTriggerDocument(record.directory, await loadWorldParts(record.directory), args.key, args.document))
        return result(action, 'trigger', args.key, await readWorldEditor({ id: record.summary.id, directory: record.directory })) as never
      },
    }),
    defineTool({
      name: 'update_world_trigger',
      description: 'Change some fields of one trigger and leave the rest as it is: send only what changes, in the trigger file format (see get_world_trigger). An object is merged field by field, null removes a field, and a list (effects) or a condition replaces what was there whole, so send a changed effects list complete. The result is checked as write_world_trigger checks it. Prefer this to write_world_trigger for any change that is not a rewrite. Requires user approval.',
      parameters: { key: keyParameter, changes: { type: 'json', required: true, description: 'The fields to change, as a snake_case object in the trigger file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        await serialized(record.directory, async () => await updateTrigger(record.directory, await loadWorldParts(record.directory), args.key, args.changes))
        return result('updated', 'trigger', args.key, await readWorldEditor({ id: record.summary.id, directory: record.directory })) as never
      },
    }),
    defineTool({
      name: 'update_world_file',
      description: 'Change some fields of one entry of a whole-world file and leave every other entry as it is: a tracked value (kind variables, by its key), a dice check (dice, by key), a slash command (commands, by key or word) or a holiday (calendar, by id). Send only what changes, in the format the guide of the kind shows; null removes a field, a list replaces whole. The whole file is checked as write_world_file checks it. The calendar\'s hemisphere is changed with write_world_file. Prefer this to write_world_file for a change to one entry. Requires user approval.',
      parameters: { kind: { type: 'string', required: true, enum: WORLD_FILE_KINDS }, key: { type: 'string', required: true, description: 'The key of the entry (the id of a holiday).' }, changes: { type: 'json', required: true, description: 'The fields to change, as a snake_case object in the file format.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        await updateWorldFileEntry({ id: record.summary.id, directory: record.directory }, fileKind(args.kind), args.key, args.changes)
        return result('updated', args.kind, args.key, await readWorldEditor({ id: record.summary.id, directory: record.directory })) as never
      },
    }),
    defineTool({
      name: 'write_world_file',
      description: `Replace one whole-world file with a complete document: variables (variables.json), dice (dice.json, {checks: [...]}), commands (commands.json, {commands: [...]}) or calendar (calendar.json, {hemisphere, holidays: [...]}). Load the guide of the kind first (world-variables, world-dice, world-commands, world-calendar) for its fields. Read the file with get_world_file first and send the whole document, since it replaces the file; an empty document removes the file. It is checked against the rest of the world as the editor does (a value a character still has, a holiday a trigger names) and refused with every problem. Requires user approval.`,
      parameters: { kind: { type: 'string', required: true, enum: WORLD_FILE_KINDS }, document: { type: 'json', required: true, description: 'The complete document in the file format: a list for variables, an object holding the list for the others.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        await writeWorldFile({ id: record.summary.id, directory: record.directory }, fileKind(args.kind), args.document)
        return result('written', args.kind, args.kind, await readWorldEditor({ id: record.summary.id, directory: record.directory })) as never
      },
    }),
    defineTool({
      name: 'delete_world_trigger',
      description: 'Remove one trigger from triggers.json. Its document is kept in the world’s .trash/triggers so it can be put back. A trigger that others wait for cannot be removed. Requires user approval.',
      parameters: { key: keyParameter },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const kept = await serialized(record.directory, async () => await deleteTriggerDocument(record.directory, args.key))
        return result('deleted', 'trigger', args.key, await readWorldEditor({ id: record.summary.id, directory: record.directory }), { recoverable: true, trashPath: kept }) as never
      },
    }),
  ].map(tool => withWorldCheck(reader, tool))
}

/**
 * Every change to the world files is put to the person, except in the turn that has just imported a card into the world: it reviews and corrects what it made.
 * @param reviewing - whether the authoring chat is in such a turn.
 * @param options - `auto` is whether the person chose to have changes made without asking; `current` reads the document a replacement is about to replace, so the question can show what changes.
 */
export async function authoringApproval(exec: ToolExecution, next: () => Promise<PreToolDecision>, reviewing: (chat: string) => Promise<boolean> = () => Promise.resolve(false), options: { auto?: () => boolean; validate?: (exec: ToolExecution) => Promise<void>; current?: (chat: string, kind: AuthoredEntityKind, key: string) => Promise<unknown>; info?: (chat: string) => Promise<WorldInfo | undefined> } = {}): Promise<PreToolDecision> {
  if (!AUTHORING_MUTATION_TOOLS.has(exec.name) || exec.agent === undefined || authoredWorldOf(exec.agent.session.id) === undefined) return await next()
  const args = exec.arguments as Record<string, unknown>
  const auto = options.auto?.() === true
  if (exec.name === 'import_preset' && exec.agent !== undefined && !auto) {
    return {
      kind: 'ask',
      reason: 'replace the authored world\'s narration and character-style prompts with ones made from the uploaded preset',
      displayReason: { en: 'Replace the world\'s narration and character-style prompts with ones made from the uploaded preset?', zh: '用上传的预设生成的提示词，替换世界的叙述与角色风格提示词？' },
    }
  }
  const prompt = (PROMPT_MUTATION_TOOLS as readonly string[]).includes(exec.name)
  const pack = (PACK_MUTATION_TOOLS as readonly string[]).includes(exec.name)
  const importing = await reviewing(exec.agent.session.id)
  if (importing && pack) return { kind: 'deny', reason: 'an import does not write interface packs; they are left to the person' }
  // The import may set the prose and the persona; the rules of the game are the person's to change.
  if (importing && prompt && !PROSE_PROMPTS.includes(String(args['id']))) return { kind: 'deny', reason: `an import may change only the prose prompts (${PROSE_PROMPTS.join(', ')}); "${String(args['id'])}" holds rules of the game and is left to the person` }
  if (importing || auto) return await next()
  // a change the tool would refuse is sent back to the assistant without asking the person to approve it (found live: three approvals in a row for calls that all failed at once)
  try {
    if (exec.name === 'edit_world_relationship') parseRelationEdit(args['change'])
    else await options.validate?.(exec)
  } catch (error) {
    if (error instanceof InvalidEditProblems) return { kind: 'deny', reason: error.message }
    throw error
  }
  if (exec.name === 'set_world_routine') {
    return { kind: 'ask', reason: 'change the authored character’s routine', displayReason: { en: `Replace the daily routine of “${String(args['key'])}”?`, zh: `替换“${String(args['key'])}”的日常安排？` } }
  }
  if (exec.name === 'set_world_narration_voice') {
    return { kind: 'ask', reason: 'change the authored world’s narration voice', displayReason: { en: 'Change the world’s narration voice?', zh: '修改世界的旁白语音？' } }
  }
  if (pack) {
    const target = `file “${String(args['path'])}” of interface pack “${String(args['pack'])}”`
    const remove = exec.name.startsWith('delete')
    return {
      kind: 'ask',
      reason: `${remove ? 'delete' : 'write'} authored world ${target}`,
      displayReason: { en: `${remove ? 'Delete' : 'Write'} ${target} in the world files?`, zh: `${remove ? '删除' : '写入'}世界文件中界面包“${String(args['pack'])}”的文件“${String(args['path'])}”？` },
    }
  }
  if (prompt) {
    const target = `prompt “${String(args['language'])}/${String(args['id'])}”`
    const remove = exec.name.startsWith('delete')
    return {
      kind: 'ask',
      reason: `${remove ? 'delete' : 'write'} authored world ${target}`,
      displayReason: withDetail({ en: `${remove ? 'Delete' : 'Write'} ${target} in the world files`, zh: `${remove ? '删除' : '写入'}世界文件中的${target}` }, remove ? undefined : sizeOf(args['text'])),
    }
  }
  if ((IMAGE_MUTATION_TOOLS as readonly string[]).includes(exec.name)) {
    const describing = exec.name === 'describe_world_image'
    const target = `picture “${String(args['path'])}”`
    return {
      kind: 'ask',
      reason: `${describing ? 'have a model describe' : 'change what is said about'} the authored world's ${target}`,
      displayReason: { en: `${describing ? 'Have a model describe' : 'Change the description, tags or subjects of'} the ${target}?`, zh: `${describing ? '让模型描述' : '修改'}${target.replace('picture', '图片')}${describing ? '' : '的描述、标签或主体'}？` },
    }
  }
  if ((MUSIC_MUTATION_TOOLS as readonly string[]).includes(exec.name)) {
    const label = String(args['mood'] ?? args['id'] ?? args['key'] ?? '')
    const what: Record<string, { en: string; zh: string }> = {
      generate_world_music: { en: `Make a piece of music “${label}” for the world (takes a minute or more)?`, zh: `为世界制作一首音乐“${label}”（需要一分钟或更久）？` },
      tag_world_music: { en: `Change the words of the piece “${label}”?`, zh: `修改曲子“${label}”的文字说明？` },
      delete_world_music: { en: `Delete the piece “${label}” and its file?`, zh: `删除曲子“${label}”及其文件？` },
      set_world_music_direction: { en: 'Change how the world\'s music is handled?', zh: '修改世界音乐的处理方式？' },
      generate_world_image: { en: `Make the picture of ${String(args['kind'])} “${label}”?`, zh: `为${String(args['kind'])}“${label}”生成图片？` },
      generate_world_cover: { en: 'Generate and set a new world cover?', zh: '生成并设置新的世界封面？' },
      set_world_cover: { en: args['remove'] === true ? 'Remove the world cover?' : `Set the world cover from “${String(args['path'])}”?`, zh: args['remove'] === true ? '移除世界封面？' : `使用“${String(args['path'])}”作为世界封面？` },
      set_world_reference_image: { en: `Set the picture of “${String(args['key'])}” from the gallery?`, zh: `从图库设置“${String(args['key'])}”的图片？` },
    }
    return { kind: 'ask', reason: `${exec.name.replaceAll('_', ' ')} for the authored world`, displayReason: what[exec.name]! }
  }
  if (exec.name === 'choose_image_workflow') {
    const workflow = String(args['workflow'] ?? '')
    const values = JSON.stringify(args['params'] ?? {})
    const named = workflow === '' ? { en: 'the image service\'s own workflow', zh: '图像服务自带的工作流' } : { en: `workflow “${workflow}”`, zh: `工作流“${workflow}”` }
    return { kind: 'ask', reason: `draw the authored world's pictures with ${named.en}`, displayReason: { en: `Draw the world's pictures with ${named.en}, setting ${values}?`, zh: `用${named.zh}绘制世界的图片，设置 ${values}？` } }
  }
  if (exec.name === 'reshape_opening') {
    const target = String(args['target'])
    return { kind: 'ask', reason: `change the form of the authored world's ${target}`, displayReason: { en: `Change the opening “${target}” to ${String(args['form']) === 'parts' ? 'parts (narration and spoken lines)' : 'plain text'}? Its words stay the same.`, zh: `把开场“${target}”改为${String(args['form']) === 'parts' ? '分段形式（叙述与台词）' : '纯文本'}？文字内容不变。` } }
  }
  if (exec.name === 'edit_world_info') {
    const detail = await infoDetail(args['changes'], await options.info?.(exec.agent.session.id).catch(() => undefined))
    return { kind: 'ask', reason: 'edit the authored world\'s description, tags, opening or other world.json fields', displayReason: withDetail({ en: 'Edit what the world says about itself', zh: '编辑世界对自身的描述' }, detail) }
  }
  const kind = typeof args['kind'] === 'string' ? args['kind'] : exec.name === 'edit_world_relationship' ? 'relationship' : exec.name.endsWith('trigger') ? 'trigger' : exec.name === 'write_world_file' ? 'file' : 'plots'
  const key = typeof args['key'] === 'string' ? args['key'] : ''
  const target = key === '' ? kind : `${kind} “${key}”`
  const action = exec.name.startsWith('create') ? 'Create' : exec.name.startsWith('delete') ? 'Delete' : exec.name === 'write_world_trigger' || exec.name === 'write_world_file' ? 'Write' : 'Edit'
  const existingEntity = exec.name === 'replace_world_element' || exec.name === 'update_world_element' || exec.name === 'delete_world_element'
  const before = existingEntity ? await options.current?.(exec.agent.session.id, kind as AuthoredEntityKind, key).catch(() => undefined) : undefined
  if (existingEntity && options.current !== undefined) approvedDocuments.set(exec, { document: before })
  const detail = detailOf(exec, before)
  return {
    kind: 'ask',
    reason: `${action.toLowerCase()} authored world ${target}`,
    displayReason: withDetail({ en: `${action} ${target} in the world files`, zh: `${action === 'Create' ? '创建' : action === 'Delete' ? '删除' : action === 'Write' ? '写入' : '编辑'}世界文件中的${target}` }, detail),
  }
}

/** The fields of world.json the edit changes, each from what it is now to what it becomes. */
async function infoDetail(changes: unknown, before: WorldInfo | undefined): Promise<Summary | undefined> {
  let edit: Record<string, unknown>
  try { edit = parseWorldInfoEdit(changes) as Record<string, unknown> } catch { return plain(changes) }
  return before === undefined ? plain(edit) : changedFields(before, { ...before, ...edit })
}

function fileDetail(document: unknown): Summary | undefined {
  const lists = Array.isArray(document) ? [document] : typeof document === 'object' && document !== null ? Object.values(document).filter(Array.isArray) : []
  const entries = lists.length === 0 ? undefined : lists.reduce((sum, list) => sum + list.length, 0)
  return entries === undefined ? undefined : { en: `${entries} entries`, zh: `${entries} 项` }
}

function withDetail(headline: Summary, detail: Summary | undefined): Summary {
  return detail === undefined || detail.en === '' ? { en: `${headline.en}?`, zh: `${headline.zh}？` } : { en: `${headline.en}: ${detail.en}`, zh: `${headline.zh}：${detail.zh}` }
}

/** What the change is, in a line the approval shows: the question is only useful if it says what is being decided. */
function detailOf(exec: ToolExecution, before: unknown): Summary | undefined {
  const args = exec.arguments as Record<string, unknown>
  switch (exec.name) {
    case 'create_world_element': return createdFields(args['document'])
    case 'replace_world_element': return before === undefined ? undefined : changedFields(before, args['document'])
    case 'update_world_element': case 'update_world_plot': case 'update_world_trigger': case 'update_world_file': return plain(args['changes'])
    case 'edit_world_relationship': return plain(args['change'])
    case 'replace_world_plots': return Array.isArray(args['plots']) ? { en: `${args['plots'].length} plots`, zh: `${args['plots'].length} 条剧情` } : undefined
    case 'write_world_trigger': return createdFields(args['document'])
    case 'write_world_file': return fileDetail(args['document'])
    default: return undefined
  }
}

export { readAuthoredEntityDocument }
