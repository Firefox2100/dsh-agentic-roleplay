import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_WORKFLOW_BYTES, WORKFLOWS_FOLDER, workflowNameProblem, type WorkflowChoice, type WorkflowLayer, type WorkflowReport, type WorkflowSummary, type WorkflowValues } from '../../shared/image-workflows.ts'
import { atomicWrite } from '../atomic-write.ts'

/** A folder of workflows and the layer it is. */
export interface WorkflowSource { layer: WorkflowLayer; directory: string }

/** A workflow found by name, as its file holds it. */
export interface FoundWorkflow { name: string; layer: WorkflowLayer; document: Record<string, unknown> }

/** The part of an image service the library uses: whether it takes workflows, and what it makes of one. Typed here so that an older providers core still builds. */
/** What an image service says of workflows and edits; read through `workflowCapabilities`, since the provider contract this package builds against predates them. */
export interface WorkflowCapabilities { workflows?: { format: string }; edit?: 'repaint' | 'inpaint' }

export const workflowCapabilities = (service: { capabilities(): object }): WorkflowCapabilities => service.capabilities() as WorkflowCapabilities

export interface WorkflowService {
  capabilities(): object
  checkWorkflow?(document: unknown, values?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<{ document?: Record<string, unknown>; name?: string; params: WorkflowReport['params']; problems: string[]; notes: string[] }>
}

export class WorkflowError extends Error {
  constructor(message: string, readonly problems: string[] = [message]) { super(message); this.name = 'WorkflowError' }
}

/** The folder of the workflows that ship with the package, found from this module so that it works from source and from the build. */
export function shippedWorkflowsDirectory(from: string = dirname(fileURLToPath(import.meta.url))): string {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, WORKFLOWS_FOLDER)
    if (existsSync(join(directory, 'package.json')) && existsSync(candidate)) return candidate
    if (dirname(directory) === directory) throw new Error('the image workflows shipped with the package were not found')
  }
}

/** The layers a story draws from: shipped, the root's, then the story's own (which holds its world's, copied at the start). */
export function storyWorkflowSources(root: string, storyFolder: string, shipped: string = shippedWorkflowsDirectory()): WorkflowSource[] {
  return [{ layer: 'shipped', directory: shipped }, { layer: 'root', directory: join(root, WORKFLOWS_FOLDER) }, { layer: 'story', directory: join(storyFolder, WORKFLOWS_FOLDER) }]
}

/** The layers a world draws from while it is authored: shipped, the root's, then the world's own. */
export function worldWorkflowSources(root: string, worldDirectory: string, shipped: string = shippedWorkflowsDirectory()): WorkflowSource[] {
  return [{ layer: 'shipped', directory: shipped }, { layer: 'root', directory: join(root, WORKFLOWS_FOLDER) }, { layer: 'world', directory: join(worldDirectory, WORKFLOWS_FOLDER) }]
}

const namesIn = (directory: string): string[] => (existsSync(directory) ? readdirSync(directory).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).filter(name => workflowNameProblem(name) === undefined).sort((left, right) => left.localeCompare(right)) : [])

function readDocument(file: string): Record<string, unknown> {
  if (statSync(file).size > MAX_WORKFLOW_BYTES) throw new WorkflowError(`${file} is larger than ${MAX_WORKFLOW_BYTES} bytes`)
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new WorkflowError(`${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`) }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new WorkflowError(`${file} must hold a JSON object`)
  return parsed as Record<string, unknown>
}

/** Every workflow of the layers, the later replacing the earlier of the same name. */
export function listWorkflows(sources: readonly WorkflowSource[]): WorkflowSummary[] {
  const found = new Map<string, WorkflowSummary>()
  for (const source of sources) {
    for (const name of namesIn(source.directory)) {
      let format = ''
      try { const value = readDocument(join(source.directory, `${name}.json`))['format']; format = typeof value === 'string' ? value : '' } catch { format = '' }
      const earlier = found.get(name)
      found.set(name, { name, layer: source.layer, format, replaces: earlier === undefined ? [] : [...earlier.replaces, earlier.layer] })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The workflow of that name in the topmost layer that has it. */
export function findWorkflow(sources: readonly WorkflowSource[], name: string): FoundWorkflow | undefined {
  if (workflowNameProblem(name) !== undefined) return undefined
  for (const source of [...sources].reverse()) {
    const file = join(source.directory, `${name}.json`)
    if (existsSync(file)) return { name, layer: source.layer, document: readDocument(file) }
  }
  return undefined
}

/**
 * The workflow a picture is drawn with: nothing when the choice is the image service's own, else the document found by name.
 * @throws {WorkflowError} when the name is in no layer, so that a picture is not drawn with something else in silence.
 */
export function chosenWorkflow(sources: readonly WorkflowSource[], choice: Pick<WorkflowChoice, 'workflow'>): FoundWorkflow | undefined {
  if (choice.workflow === '') return undefined
  const found = findWorkflow(sources, choice.workflow)
  if (found === undefined) throw new WorkflowError(`there is no image workflow "${choice.workflow}" in the library (${listWorkflows(sources).map(entry => entry.name).join(', ') || 'none'})`)
  return found
}

/** Whether the image service takes workflows, and of this one's format. */
export function workflowProblem(service: WorkflowService, document: Record<string, unknown>): string | undefined {
  const format = workflowCapabilities(service).workflows?.format
  if (format === undefined || typeof service.checkWorkflow !== 'function') return 'the image service in use does not take workflows; choose another image service or no workflow'
  return document['format'] === format || document['format'] === undefined ? undefined : `this workflow is written for "${String(document['format'])}" and the image service takes "${format}"`
}

/** What the image service makes of a workflow and values for it: its parameters as installed here, and every problem. */
export async function checkWorkflow(service: WorkflowService, document: unknown, values: WorkflowValues = {}, signal?: AbortSignal): Promise<WorkflowReport & { document?: Record<string, unknown> }> {
  if (typeof document === 'object' && document !== null && !Array.isArray(document)) {
    const problem = workflowProblem(service, document as Record<string, unknown>)
    if (problem !== undefined) return { name: '', params: [], problems: [problem], notes: [] }
  }
  const check = await service.checkWorkflow!(document, values, signal)
  return { name: check.name ?? '', params: check.params.map(param => ({ ...param })), problems: check.problems, notes: check.notes, ...(check.document === undefined ? {} : { document: check.document }) }
}

/**
 * Keeps a workflow in a library folder under a name, after the image service has read it: an export of the service's own editor is kept as the document the service
 * made of it. A workflow of that name there is moved to `.trash` first.
 * @throws {WorkflowError} with every problem the service found.
 */
export async function saveWorkflow(service: WorkflowService, directory: string, name: string, given: unknown, signal?: AbortSignal): Promise<WorkflowReport> {
  const problem = workflowNameProblem(name)
  if (problem !== undefined) throw new WorkflowError(problem)
  if (Buffer.byteLength(JSON.stringify(given) ?? '') > MAX_WORKFLOW_BYTES) throw new WorkflowError(`a workflow may be at most ${MAX_WORKFLOW_BYTES} bytes`)
  const report = await checkWorkflow(service, given, { name } as unknown as WorkflowValues, signal)
  if (report.problems.length > 0 || report.document === undefined) throw new WorkflowError(`the workflow cannot be used: ${report.problems.join('; ') || 'the image service gave nothing back'}`, report.problems)
  const file = join(directory, `${name}.json`)
  if (existsSync(file)) trashWorkflow(directory, name)
  await atomicWrite(file, `${JSON.stringify({ ...report.document, name }, null, 2)}\n`, { createDirectory: true })
  const { document: _document, ...rest } = report
  return { ...rest, name }
}

/** Moves a workflow out of a library folder into its `.trash`, from where it can be put back by hand. */
export function trashWorkflow(directory: string, name: string): boolean {
  const file = join(directory, `${name}.json`)
  if (workflowNameProblem(name) !== undefined || !existsSync(file)) return false
  const trash = join(directory, '.trash')
  mkdirSync(trash, { recursive: true })
  renameSync(file, join(trash, `${name}-${new Date().toISOString().replace(/[^0-9]/g, '')}.json`))
  return true
}

/** A story starts with its world's workflows, so that later changes to the world do not change how its pictures are drawn. */
export function copyWorldWorkflows(worldDirectory: string, storyFolder: string): void {
  copyFolder(join(worldDirectory, WORKFLOWS_FOLDER), join(storyFolder, WORKFLOWS_FOLDER))
}

/** A branch or chapter draws with the workflows of the story it came from. */
export function inheritWorkflows(from: string, to: string): void {
  copyFolder(join(from, WORKFLOWS_FOLDER), join(to, WORKFLOWS_FOLDER))
}

function copyFolder(from: string, to: string): void {
  if (!existsSync(from)) return
  mkdirSync(to, { recursive: true })
  for (const name of namesIn(from)) cpSync(join(from, `${name}.json`), join(to, `${name}.json`))
}
