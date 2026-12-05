import { join } from 'node:path'
import { ART_DIRECTION_DEFAULTS } from '../../shared/art-direction.ts'
import { WORKFLOWS_FOLDER, workflowNameProblem, type WorkflowChoice, type WorkflowReport, type WorkflowSummary, type WorkflowValues } from '../../shared/image-workflows.ts'
import { sessionFolder } from '@dsh-agentic-roleplay/state'
import { readSettings, writeSettings } from '../sessions/settings.ts'
import { editWorldInfo, readWorldInfo } from '../worlds/world-info.ts'
import { checkWorkflow, findWorkflow, listWorkflows, saveWorkflow, storyWorkflowSources, trashWorkflow, workflowCapabilities, WorkflowError, worldWorkflowSources, type WorkflowService, type WorkflowSource } from './workflows.ts'

/** Whose workflow library: the root's, a world's (by id) or a story's (by id). */
export type WorkflowScope = { kind: 'root' } | { kind: 'world'; id: string } | { kind: 'story'; id: string }

/** A library as the editor shows it: its workflows, the one chosen and what the image service makes of it, and what the service can do. */
export interface WorkflowLibraryView {
  workflows: WorkflowSummary[]
  /** None for the root, which chooses nothing. */
  choice?: WorkflowChoice
  /** What the image service makes of the chosen workflow, or of its own when none is chosen and it says. */
  report?: WorkflowReport
  service: { takesWorkflows: boolean; format?: string; edit?: 'repaint' | 'inpaint' }
}

export interface ImageWorkflowDeps {
  root(): string
  sessionsDir(): string
  /** The folder of a world the person may edit. @throws when there is none with that id. */
  worldDirectory(id: string): Promise<string>
  service(): WorkflowService | undefined
}

/** The image workflow libraries of the root, the worlds and the stories, and which workflow a world or story draws with. */
export class ImageWorkflows {
  constructor(private readonly deps: ImageWorkflowDeps) {}

  async view(scope: WorkflowScope, signal?: AbortSignal): Promise<WorkflowLibraryView> {
    const sources = await this.sources(scope)
    const service = this.deps.service()
    const capabilities = service === undefined ? undefined : workflowCapabilities(service)
    const choice = await this.choiceOf(scope)
    const view: WorkflowLibraryView = {
      workflows: listWorkflows(sources),
      service: { takesWorkflows: capabilities?.workflows !== undefined, ...(capabilities?.workflows === undefined ? {} : { format: capabilities.workflows.format }), ...(capabilities?.edit === undefined ? {} : { edit: capabilities.edit }) },
      ...(choice === undefined ? {} : { choice }),
    }
    if (choice !== undefined && choice.workflow !== '' && service !== undefined && capabilities?.workflows !== undefined) view.report = await this.inspect(scope, choice.workflow, choice.params, signal)
    return view
  }

  /** What the image service makes of one workflow of the library and values for it. */
  async inspect(scope: WorkflowScope, name: string, values: WorkflowValues = {}, signal?: AbortSignal): Promise<WorkflowReport> {
    const found = findWorkflow(await this.sources(scope), name)
    if (found === undefined) throw new WorkflowError(`there is no image workflow "${name}"`)
    const { document: _document, ...report } = await checkWorkflow(this.service(), found.document, values, signal)
    return { ...report, name }
  }

  /** Keeps a workflow (a document, or an export of the image service's own editor) in the scope's own library. */
  async save(scope: WorkflowScope, name: string, document: unknown, signal?: AbortSignal): Promise<WorkflowReport> {
    return await saveWorkflow(this.service(), await this.ownFolder(scope), name, document, signal)
  }

  async remove(scope: WorkflowScope, name: string): Promise<boolean> {
    return trashWorkflow(await this.ownFolder(scope), name)
  }

  /**
   * Chooses the workflow a world or a story draws with and the values it sets. The name must be in the library and, when the image service takes workflows,
   * the values must be ones it accepts; with no workflow the values go to the image service's own.
   * @throws {WorkflowError} with every problem.
   */
  async choose(scope: Exclude<WorkflowScope, { kind: 'root' }>, choice: WorkflowChoice, signal?: AbortSignal): Promise<WorkflowLibraryView> {
    const problem = choice.workflow === '' ? undefined : workflowNameProblem(choice.workflow)
    if (problem !== undefined) throw new WorkflowError(problem)
    const service = this.deps.service()
    if (choice.workflow !== '') {
      const report = await this.inspect(scope, choice.workflow, choice.params, signal)
      if (report.problems.length > 0) throw new WorkflowError(`workflow "${choice.workflow}" cannot be used: ${report.problems.join('; ')}`, report.problems)
    } else if (Object.keys(choice.params).length > 0 && (service === undefined || workflowCapabilities(service).workflows === undefined)) {
      throw new WorkflowError('the image service in use takes no workflow values')
    }
    if (scope.kind === 'world') {
      const directory = await this.deps.worldDirectory(scope.id)
      const before = (await readWorldInfo(directory)).artDirection
      await editWorldInfo(directory, { artDirection: { ...before, workflow: choice.workflow, workflowParams: choice.params } })
    } else {
      const folder = sessionFolder(this.deps.sessionsDir(), scope.id)
      const settings = readSettings(folder)
      writeSettings(folder, { ...settings, images: { ...settings.images, workflow: choice.workflow, workflowParams: choice.params } })
    }
    return await this.view(scope, signal)
  }

  private service(): WorkflowService {
    const service = this.deps.service()
    if (service === undefined) throw new WorkflowError('no image generation provider is selected, so a workflow cannot be read')
    return service
  }

  private async choiceOf(scope: WorkflowScope): Promise<WorkflowChoice | undefined> {
    if (scope.kind === 'root') return undefined
    if (scope.kind === 'world') {
      const direction = (await readWorldInfo(await this.deps.worldDirectory(scope.id))).artDirection
      return { workflow: direction.workflow ?? ART_DIRECTION_DEFAULTS.workflow, params: direction.workflowParams ?? {} }
    }
    const images = readSettings(sessionFolder(this.deps.sessionsDir(), scope.id)).images
    return { workflow: images.workflow, params: images.workflowParams }
  }

  private async sources(scope: WorkflowScope): Promise<WorkflowSource[]> {
    if (scope.kind === 'root') return storyWorkflowSources(this.deps.root(), join(this.deps.root(), '.none')).slice(0, 2)
    if (scope.kind === 'world') return worldWorkflowSources(this.deps.root(), await this.deps.worldDirectory(scope.id))
    return storyWorkflowSources(this.deps.root(), sessionFolder(this.deps.sessionsDir(), scope.id))
  }

  private async ownFolder(scope: WorkflowScope): Promise<string> {
    if (scope.kind === 'root') return join(this.deps.root(), WORKFLOWS_FOLDER)
    if (scope.kind === 'world') return join(await this.deps.worldDirectory(scope.id), WORKFLOWS_FOLDER)
    return join(sessionFolder(this.deps.sessionsDir(), scope.id), WORKFLOWS_FOLDER)
  }
}
