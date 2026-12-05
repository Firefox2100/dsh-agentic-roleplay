import type { IncomingMessage, ServerResponse } from 'node:http'
import { MAX_WORKFLOW_BYTES, parseWorkflowValues } from '../../../shared/image-workflows.ts'
import { WorldNotFoundError } from '../../sessions/errors.ts'
import type { ImageWorkflows, WorkflowScope } from '../../images/workflow-service.ts'
import { WorkflowError } from '../../images/workflows.ts'
import { boxesProblem, type Box } from '../../images/mask.ts'
import { readBinaryBody, readJsonBody } from '../body.ts'
import { sendError, sendJson } from '../respond.ts'
import type { Routes } from './shared.ts'

/** A picture of a story changed with a prompt, the whole of it or the parts marked. @returns the new picture's path. */
export type ChangePicture = (id: string, path: string, change: { prompt: string; strength: number; boxes?: Box[] }) => Promise<string>

function failure(res: ServerResponse, error: unknown): void {
  if (error instanceof WorkflowError) return sendJson(res, 422, { message: error.message, problems: error.problems })
  if (error instanceof WorldNotFoundError) return sendError(res, 404, error.message)
  return sendError(res, 422, error instanceof Error ? error.message : String(error))
}

async function documentOf(req: IncomingMessage): Promise<unknown> {
  const text = (await readBinaryBody(req, MAX_WORKFLOW_BYTES)).toString('utf8')
  try { return JSON.parse(text) } catch { throw new WorkflowError('the workflow is not JSON') }
}

/** The routes of the image workflow libraries (root, world, story), choosing a world's or story's workflow, and changing a story's picture. */
export function workflowRoutes(workflows: ImageWorkflows | undefined, changePicture: ChangePicture | undefined): Routes {
  const scopes: [string, (url: URL) => WorkflowScope][] = [
    ['/image-workflows', () => ({ kind: 'root' })],
    ['/worlds/image-workflows', url => ({ kind: 'world', id: url.searchParams.get('id') ?? '' })],
    ['/sessions/image-workflows', url => ({ kind: 'story', id: url.searchParams.get('id') ?? '' })],
  ]
  const routes: Routes = {}
  const unavailable = (res: ServerResponse): void => { sendError(res, 503, 'image workflows are not available') }
  for (const [base, scopeOf] of scopes) {
    routes[base] = {
      GET: async (_req, res, url) => {
        if (workflows === undefined) return unavailable(res)
        try { sendJson(res, 200, await workflows.view(scopeOf(url))) } catch (error) { failure(res, error) }
      },
    }
    routes[`${base}/item`] = {
      GET: async (_req, res, url) => {
        if (workflows === undefined) return unavailable(res)
        const problems: string[] = []
        let values = {}
        try { values = parseWorkflowValues(JSON.parse(url.searchParams.get('values') ?? '{}'), 'values', problems) } catch { problems.push('values must be JSON') }
        if (problems.length > 0) return sendJson(res, 400, { message: problems.join('; '), problems })
        try { sendJson(res, 200, await workflows.inspect(scopeOf(url), url.searchParams.get('name') ?? '', values)) } catch (error) { failure(res, error) }
      },
      PUT: async (req, res, url) => {
        if (workflows === undefined) return unavailable(res)
        try { sendJson(res, 200, await workflows.save(scopeOf(url), url.searchParams.get('name') ?? '', await documentOf(req))) } catch (error) { failure(res, error) }
      },
      DELETE: async (_req, res, url) => {
        if (workflows === undefined) return unavailable(res)
        try { sendJson(res, 200, { removed: await workflows.remove(scopeOf(url), url.searchParams.get('name') ?? '') }) } catch (error) { failure(res, error) }
      },
    }
    if (base === '/image-workflows') continue
    routes[`${base}/choice`] = {
      PUT: async (req, res, url) => {
        if (workflows === undefined) return unavailable(res)
        const body = await readJsonBody(req)
        const problems: string[] = []
        if (typeof body['workflow'] !== 'string') problems.push('workflow must be text (empty for the image service\'s own)')
        const params = parseWorkflowValues(body['params'], 'params', problems)
        if (problems.length > 0) return sendJson(res, 400, { message: problems.join('; '), problems })
        try { sendJson(res, 200, await workflows.choose(scopeOf(url) as Exclude<WorkflowScope, { kind: 'root' }>, { workflow: body['workflow'] as string, params })) } catch (error) { failure(res, error) }
      },
    }
  }
  routes['/sessions/gallery/change'] = {
    POST: async (req, res, url) => {
      if (changePicture === undefined) return unavailable(res)
      const body = await readJsonBody(req)
      if (typeof body['prompt'] !== 'string' || typeof body['strength'] !== 'number') return sendError(res, 400, 'send { prompt: text, strength: 0 to 1, boxes?: [{ x, y, width, height }] }')
      const problem = body['boxes'] === undefined ? undefined : boxesProblem(body['boxes'])
      if (problem !== undefined) return sendError(res, 400, problem)
      try {
        sendJson(res, 201, { path: await changePicture(url.searchParams.get('id') ?? '', url.searchParams.get('path') ?? '', { prompt: body['prompt'], strength: body['strength'], ...(body['boxes'] === undefined ? {} : { boxes: body['boxes'] as Box[] }) }) })
      } catch (error) { failure(res, error) }
    },
  }
  return routes
}
