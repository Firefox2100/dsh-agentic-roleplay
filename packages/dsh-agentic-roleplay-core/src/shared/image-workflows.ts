/** The folder an image workflow library is kept in, in the root, a world and a story. */
export const WORKFLOWS_FOLDER = 'image-workflows'

/** Where a workflow comes from; a later layer replaces a workflow of the same name in an earlier one. */
export const WORKFLOW_LAYERS = ['shipped', 'root', 'world', 'story'] as const
export type WorkflowLayer = typeof WORKFLOW_LAYERS[number]

/** A workflow's name is its file's name without `.json`. */
export const WORKFLOW_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** The largest workflow document kept. */
export const MAX_WORKFLOW_BYTES = 1_000_000
/** The most values one picture may set for its workflow. */
export const MAX_WORKFLOW_PARAMS = 20

export type WorkflowValue = string | number | boolean
export type WorkflowValues = Record<string, WorkflowValue>

export interface WorkflowSummary {
  name: string
  layer: WorkflowLayer
  /** The format the document declares, which an image service says whether it takes. */
  format: string
  /** Layers below this one that have a workflow of the same name, which this one replaces. */
  replaces: WorkflowLayer[]
}

/** One value a workflow lets a picture set, as the image service reads it on this install. */
export interface WorkflowParamView {
  name: string
  type: 'integer' | 'number' | 'string' | 'boolean' | 'choice'
  default: WorkflowValue | null
  label?: string
  min?: number
  max?: number
  choices?: readonly string[]
}

/** What the image service makes of a workflow and the values chosen for it. */
export interface WorkflowReport {
  name: string
  params: WorkflowParamView[]
  problems: string[]
  notes: string[]
}

/** The workflow a world or story draws with and the values it sets; `workflow` empty is the image service's own. */
export interface WorkflowChoice { workflow: string; params: WorkflowValues }

/** Why a name cannot be a workflow's, or nothing when it can. */
export function workflowNameProblem(name: unknown): string | undefined {
  return typeof name === 'string' && WORKFLOW_NAME.test(name) ? undefined : 'a workflow name is 1 to 64 lowercase letters, digits, - and _, starting with a letter or digit'
}

/** Reads the values chosen for a workflow, naming each problem with `where`. */
export function parseWorkflowValues(value: unknown, where: string, problems: string[]): WorkflowValues {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) { problems.push(`${where} must be an object of names and values`); return {} }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > MAX_WORKFLOW_PARAMS) problems.push(`${where} may set at most ${MAX_WORKFLOW_PARAMS} values`)
  const out: WorkflowValues = {}
  for (const [name, entry] of entries.slice(0, MAX_WORKFLOW_PARAMS)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) { problems.push(`${where}.${name} is not a name a workflow value may have`); continue }
    if (typeof entry === 'string' ? entry.length > 500 : typeof entry === 'number' ? !Number.isFinite(entry) : typeof entry !== 'boolean') { problems.push(`${where}.${name} must be text (at most 500 characters), a number or true/false`); continue }
    out[name] = entry as WorkflowValue
  }
  return out
}
