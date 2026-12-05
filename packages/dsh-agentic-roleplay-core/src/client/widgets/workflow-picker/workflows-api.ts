import type { WorkflowChoice, WorkflowReport, WorkflowSummary, WorkflowValues } from '../../../shared/image-workflows.ts'
import { API_PREFIX } from '../../../shared/worlds.ts'

/** Whose library: a world's or a story's by id, or the root's. */
export type WorkflowScope = { kind: 'world' | 'story'; id: string } | { kind: 'root' }

export interface WorkflowLibraryView {
  workflows: WorkflowSummary[]
  choice?: WorkflowChoice
  report?: WorkflowReport
  service: { takesWorkflows: boolean; format?: string; edit?: 'repaint' | 'inpaint' }
}

/** A refusal of the host, with every problem it named. */
export class WorkflowRequestError extends Error {
  constructor(message: string, readonly problems: string[]) { super(message); this.name = 'WorkflowRequestError' }
}

async function reply<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { message?: unknown; problems?: unknown } | undefined
    const message = typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim()
    throw new WorkflowRequestError(message, Array.isArray(body?.problems) ? body.problems.filter((entry): entry is string => typeof entry === 'string') : [message])
  }
  return await response.json() as T
}

function base(scope: WorkflowScope, path = ''): string {
  if (scope.kind === 'root') return `${API_PREFIX}/image-workflows${path}?`
  return `${API_PREFIX}/${scope.kind === 'world' ? 'worlds' : 'sessions'}/image-workflows${path}?id=${encodeURIComponent(scope.id)}&`
}

export async function loadWorkflows(scope: WorkflowScope, signal: AbortSignal): Promise<WorkflowLibraryView> {
  return await reply(await fetch(base(scope), { credentials: 'same-origin', signal }))
}

/** What the image service makes of a workflow and values for it. */
export async function inspectWorkflow(scope: WorkflowScope, name: string, values: WorkflowValues, signal: AbortSignal): Promise<WorkflowReport> {
  return await reply(await fetch(`${base(scope, '/item')}name=${encodeURIComponent(name)}&values=${encodeURIComponent(JSON.stringify(values))}`, { credentials: 'same-origin', signal }))
}

export async function chooseWorkflow(scope: Exclude<WorkflowScope, { kind: 'root' }>, choice: WorkflowChoice, signal: AbortSignal): Promise<WorkflowLibraryView> {
  return await reply(await fetch(base(scope, '/choice'), { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(choice), signal }))
}

/** Keeps a workflow file (a document or an export of the image service's own editor) in the scope's library under a name. */
export async function saveWorkflow(scope: WorkflowScope, name: string, file: Blob, signal: AbortSignal): Promise<WorkflowReport> {
  return await reply(await fetch(`${base(scope, '/item')}name=${encodeURIComponent(name)}`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: file, signal }))
}

export async function removeWorkflow(scope: WorkflowScope, name: string, signal: AbortSignal): Promise<void> {
  await reply(await fetch(`${base(scope, '/item')}name=${encodeURIComponent(name)}`, { method: 'DELETE', credentials: 'same-origin', signal }))
}
