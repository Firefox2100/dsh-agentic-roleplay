import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { parseWorkflowValues, type WorkflowValues } from '../../shared/image-workflows.ts'
import { rootOfWorld } from '../images/rendering.ts'
import { checkWorkflow, findWorkflow, listWorkflows, workflowCapabilities, worldWorkflowSources, type WorkflowService } from '../images/workflows.ts'
import { editWorldInfo, readWorldInfo } from '../worlds/world-info.ts'
import type { AuthoredWorldReader } from './read-tools.ts'

export const WORKFLOW_MUTATION_TOOLS = ['choose_image_workflow'] as const

const output = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]
const jsonOutput = { schema: { type: 'json' as const }, render: (_args: unknown, value: unknown) => output(value) }

/** The image service as the tools read it; looked up on use, since a profile may have none. */
export type WorkflowServiceOf = () => WorkflowService | undefined

function serviceOf(of: WorkflowServiceOf): WorkflowService {
  const service = of()
  if (service === undefined) throw new Error('no image generation provider is selected, so workflows cannot be read')
  if (workflowCapabilities(service).workflows === undefined) throw new Error('the image service in use takes no workflows: its own way of drawing is the only one')
  return service
}

/**
 * How the world's pictures are drawn: the workflows of the image library (shipped, the root's and the world's own) and the values each lets a picture set, as the
 * image service reads them on this install. The assistant changes a workflow only through those values; the graph itself is the person's to replace.
 */
export function worldWorkflowTools(reader: AuthoredWorldReader, service: WorkflowServiceOf): ToolDefinition[] {
  return [
    defineTool({
      name: 'list_image_workflows',
      description: 'List the workflows the world\'s pictures can be drawn with (shipped ones, the library\'s and the world\'s own), which one the world uses and the values it sets. An empty workflow is the image service\'s own. Read one\'s values with inspect_image_workflow.',
      parameters: {},
      output: jsonOutput,
      isConcurrencySafe: () => true,
      async execute(_args, exec) {
        const { record } = await reader.read(exec)
        const direction = (await readWorldInfo(record.directory)).artDirection
        const found = service()
        const takes = found !== undefined && workflowCapabilities(found).workflows !== undefined
        return { chosen: { workflow: direction.workflow ?? '', params: direction.workflowParams ?? {} }, imageServiceTakesWorkflows: takes, workflows: listWorkflows(worldWorkflowSources(rootOfWorld(record.directory), record.directory)).map(entry => ({ name: entry.name, from: entry.layer })) } as never
      },
    }),
    defineTool({
      name: 'inspect_image_workflow',
      description: 'Read the values a workflow lets a picture set (model files, LoRA, sampler, steps, sizes of a second pass and the like), with the files installed for each choice and its default, and check values before choosing them.',
      parameters: { name: { type: 'string', required: true, description: 'The workflow\'s name, as list_image_workflows gives it.' }, params: { type: 'object', additionalProperties: true, description: 'Values to check, by the names the workflow declares.' } },
      output: jsonOutput,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const found = findWorkflow(worldWorkflowSources(rootOfWorld(record.directory), record.directory), args.name)
        if (found === undefined) throw new Error(`there is no workflow "${args.name}": list_image_workflows names them`)
        const problems: string[] = []
        const values = parseWorkflowValues(args.params, 'params', problems)
        if (problems.length > 0) throw new Error(problems.join('; '))
        const { document: _document, ...report } = await checkWorkflow(serviceOf(service), found.document, values, exec.signal)
        return { ...report, name: args.name } as never
      },
    }),
    defineTool({
      name: 'choose_image_workflow',
      description: 'Set the workflow the world\'s pictures are drawn with and the values it sets; values left out take the workflow\'s defaults. An empty workflow goes back to the image service\'s own. The values are checked against what is installed first. Requires user approval.',
      parameters: { workflow: { type: 'string', required: true, description: 'A name from list_image_workflows, or empty.' }, params: { type: 'object', additionalProperties: true, description: 'Values by the names inspect_image_workflow gives; replaces the values the world set.' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { record } = await reader.read(exec)
        const problems: string[] = []
        const params: WorkflowValues = parseWorkflowValues(args.params, 'params', problems)
        if (problems.length > 0) throw new Error(problems.join('; '))
        if (args.workflow !== '') {
          const found = findWorkflow(worldWorkflowSources(rootOfWorld(record.directory), record.directory), args.workflow)
          if (found === undefined) throw new Error(`there is no workflow "${args.workflow}": list_image_workflows names them`)
          const report = await checkWorkflow(serviceOf(service), found.document, params, exec.signal)
          if (report.problems.length > 0) throw new Error(`workflow "${args.workflow}" cannot be used so: ${report.problems.join('; ')}`)
        } else if (Object.keys(params).length > 0) serviceOf(service)
        const before = (await readWorldInfo(record.directory)).artDirection
        await editWorldInfo(record.directory, { artDirection: { ...before, workflow: args.workflow, workflowParams: params } })
        return { action: 'chosen', workflow: args.workflow, params } as never
      },
    }),
  ]
}
