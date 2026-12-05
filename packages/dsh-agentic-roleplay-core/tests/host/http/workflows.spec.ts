import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { workflowRoutes } from '../../../src/host/http/routes/workflows.ts'
import { WorldNotFoundError } from '../../../src/host/sessions/errors.ts'
import { WorkflowError } from '../../../src/host/images/workflows.ts'

function respond() {
  const out: { status: number; body: string } = { status: 0, body: '' }
  const res = {
    set statusCode(status: number) { out.status = status },
    setHeader: () => undefined,
    end(body?: string) { out.body = body ?? '' },
  } as unknown as ServerResponse
  return { res, out }
}

function request(body: unknown, json = true): IncomingMessage {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return Object.assign(Readable.from([Buffer.from(text)]), { headers: json ? { 'content-type': 'application/json' } : {} }) as unknown as IncomingMessage
}

async function call(routes: ReturnType<typeof workflowRoutes>, path: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE', url = `http://x${path}`, body: unknown = {}) {
  const { res, out } = respond()
  await routes[path]![method]!(request(body, method !== 'PUT' || path.endsWith('/choice')), res, new URL(url))
  return { status: out.status, body: JSON.parse(out.body) as Record<string, unknown> }
}

function library(overrides: Record<string, unknown> = {}) {
  return {
    view: vi.fn(async (scope: unknown) => ({ scope, workflows: [] })),
    inspect: vi.fn(async (scope: unknown, name: string, values: unknown) => ({ scope, name, values })),
    save: vi.fn(async (_scope: unknown, name: string, document: unknown) => ({ name, document })),
    remove: vi.fn(async () => true),
    choose: vi.fn(async (_scope: unknown, choice: unknown) => ({ choice })),
    ...overrides,
  }
}

describe('image workflow routes', () => {
  it('reports an unavailable workflow library and picture editor', async () => {
    const routes = workflowRoutes(undefined, undefined)
    await expect(call(routes, '/image-workflows', 'GET')).resolves.toMatchObject({ status: 503 })
    await expect(call(routes, '/sessions/gallery/change', 'POST')).resolves.toMatchObject({ status: 503 })
  })

  it('lists, inspects, saves and removes workflows in each scope', async () => {
    const workflows = library()
    const routes = workflowRoutes(workflows as never, undefined)
    await expect(call(routes, '/image-workflows', 'GET')).resolves.toMatchObject({ status: 200, body: { scope: { kind: 'root' } } })
    await expect(call(routes, '/worlds/image-workflows', 'GET', 'http://x/worlds/image-workflows?id=harbor')).resolves.toMatchObject({ body: { scope: { kind: 'world', id: 'harbor' } } })
    await expect(call(routes, '/sessions/image-workflows/item', 'GET', 'http://x/sessions/image-workflows/item?id=story&name=paint&values=%7B%22steps%22%3A20%7D')).resolves.toMatchObject({ body: { scope: { kind: 'story', id: 'story' }, name: 'paint', values: { steps: 20 } } })
    await expect(call(routes, '/image-workflows/item', 'PUT', 'http://x/image-workflows/item?name=paint', '{"format":"graph/v1"}')).resolves.toMatchObject({ status: 200, body: { name: 'paint', document: { format: 'graph/v1' } } })
    await expect(call(routes, '/image-workflows/item', 'DELETE', 'http://x/image-workflows/item?name=paint')).resolves.toMatchObject({ body: { removed: true } })
  })

  it('refuses malformed workflow values and documents', async () => {
    const routes = workflowRoutes(library() as never, undefined)
    await expect(call(routes, '/image-workflows/item', 'GET', 'http://x/image-workflows/item?values=no')).resolves.toMatchObject({ status: 400 })
    await expect(call(routes, '/image-workflows/item', 'GET', 'http://x/image-workflows/item?values=%7B%22bad%20name%22%3A1%7D')).resolves.toMatchObject({ status: 400 })
    await expect(call(routes, '/image-workflows/item', 'PUT', 'http://x/image-workflows/item?name=paint', 'no')).resolves.toMatchObject({ status: 422, body: { message: 'the workflow is not JSON' } })
  })

  it('validates and saves a world or story choice', async () => {
    const workflows = library()
    const routes = workflowRoutes(workflows as never, undefined)
    await expect(call(routes, '/worlds/image-workflows/choice', 'PUT', 'http://x/worlds/image-workflows/choice?id=harbor', { workflow: 'paint', params: { steps: 20 } })).resolves.toMatchObject({ status: 200, body: { choice: { workflow: 'paint', params: { steps: 20 } } } })
    await expect(call(routes, '/sessions/image-workflows/choice', 'PUT', 'http://x/sessions/image-workflows/choice', { workflow: 1, params: [] })).resolves.toMatchObject({ status: 400 })
  })

  it('changes a whole picture or selected boxes and validates the request', async () => {
    const change = vi.fn(async () => 'images/changed.png')
    const routes = workflowRoutes(library() as never, change)
    await expect(call(routes, '/sessions/gallery/change', 'POST', 'http://x/sessions/gallery/change?id=story&path=images/old.png', { prompt: 'Add rain.', strength: 0.5 })).resolves.toMatchObject({ status: 201, body: { path: 'images/changed.png' } })
    await expect(call(routes, '/sessions/gallery/change', 'POST', 'http://x/sessions/gallery/change?id=story&path=images/old.png', { prompt: 'Add rain.', strength: 0.5, boxes: [{ x: 0, y: 0, width: 1, height: 1 }] })).resolves.toMatchObject({ status: 201 })
    expect(change).toHaveBeenLastCalledWith('story', 'images/old.png', { prompt: 'Add rain.', strength: 0.5, boxes: [{ x: 0, y: 0, width: 1, height: 1 }] })
    await expect(call(routes, '/sessions/gallery/change', 'POST', undefined, { prompt: 1, strength: 'high' })).resolves.toMatchObject({ status: 400 })
    await expect(call(routes, '/sessions/gallery/change', 'POST', undefined, { prompt: 'x', strength: 1, boxes: [] })).resolves.toMatchObject({ status: 400 })
  })

  it('maps workflow, missing-world and ordinary failures', async () => {
    for (const [error, status] of [[new WorkflowError('bad graph', ['node 1']), 422], [new WorldNotFoundError('missing'), 404], [new Error('broken'), 422], ['broken', 422]] as const) {
      const routes = workflowRoutes(library({ view: async () => { throw error } }) as never, undefined)
      await expect(call(routes, '/image-workflows', 'GET')).resolves.toMatchObject({ status })
    }
  })
})
