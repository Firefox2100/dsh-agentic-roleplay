import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiDeps } from '../../../src/host/http/api.ts'
import { HttpError, sendError } from '../../../src/host/http/respond.ts'
import { musicRoutes } from '../../../src/host/http/routes/music.ts'

let server: Server
let base: string
let folder: string
let missing = false
const bytes = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
const calls: unknown[][] = []
const record = (name: string, result: unknown = undefined) => vi.fn((...args: unknown[]) => { calls.push([name, ...args]); if (missing) return Promise.reject(new Error('there is no piece "x"')); return Promise.resolve(result) })

const music = {
  status: record('status', { mode: 'generate', tracks: [], failures: [], canGenerate: true }),
  file: record('file'),
  play: record('play'),
  generate: record('generate', 'made'),
  change: record('change', { id: 'a', mood: 'sad' }),
  remove: record('remove', true),
  world: { list: record('world.list', { tracks: [], direction: {}, canGenerate: true }), file: record('world.file'), add: record('world.add', { id: 'added' }), generate: record('world.generate', 'world-made'), change: record('world.change', { id: 'a' }), remove: record('world.remove', true) },
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'music-routes-'))
  await writeFile(join(folder, 'a.mp3'), bytes)
  const file = { file: join(folder, 'a.mp3'), mediaType: 'audio/mpeg', size: bytes.length }
  music.file.mockImplementation(() => missing ? Promise.reject(new Error('there is no piece "x"')) : Promise.resolve(file))
  music.world.file.mockImplementation(() => missing ? Promise.reject(new Error('there is no piece "x"')) : Promise.resolve(file))
  const routes = musicRoutes({ music } as unknown as ApiDeps)
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = routes[url.pathname]?.[req.method ?? '']
    if (route === undefined) { sendError(res, 404, 'no route'); return }
    route(req, res, url).catch((error: unknown) => { if (error instanceof HttpError) sendError(res, error.status, error.message); else sendError(res, 500, String(error)) })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.close(); await rm(folder, { recursive: true, force: true }) })
beforeEach(() => { missing = false; calls.length = 0 })

const send = async (path: string, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${base}${path}`, { method, ...body === undefined ? {} : { body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body) }, headers })
  const text = await response.text()
  let parsed: unknown = text
  try { parsed = JSON.parse(text) } catch { /* plain text */ }
  return { status: response.status, body: parsed }
}
const json = { 'content-type': 'application/json' }

describe('the routes of a story\'s music', () => {
  it('reads the status, and answers 404 for a story it does not know and 409 for another failure', async () => {
    expect((await send('/sessions/music?id=s', 'GET')).body.mode).toBe('generate')
    missing = true
    expect((await send('/sessions/music?id=s', 'GET')).status).toBe(404)
    music.status.mockRejectedValueOnce(new Error('busy'))
    expect((await send('/sessions/music?id=s', 'GET')).status).toBe(409)
  })

  it('plays a piece by its source and turn, and makes one for the story or the world', async () => {
    expect((await send('/sessions/music?id=s', 'POST', { play: 'a', source: 'world', turn: 3 }, json)).status).toBe(200)
    expect(calls.find(call => call[0] === 'play')).toEqual(['play', 's', 'a', 'world', 3])
    await send('/sessions/music?id=s', 'POST', { play: 'b' }, json)
    expect(calls.filter(call => call[0] === 'play')[1]).toEqual(['play', 's', 'b', 'story', 0])
    expect((await send('/sessions/music?id=s', 'POST', { mood: ' tense ', style: 'drums', seconds: 40, bpm: 90, key: 'D minor', title: 'Chase' }, json)).body).toEqual({ id: 'made' })
    expect(calls.find(call => call[0] === 'generate')).toEqual(['generate', 's', { mood: 'tense', style: 'drums', seconds: 40, bpm: 90, key: 'D minor', title: 'Chase', target: 'story' }])
    await send('/sessions/music?id=s', 'POST', { mood: 'calm', style: 'x', target: 'world' }, json)
    expect(calls.filter(call => call[0] === 'generate')[1]).toEqual(['generate', 's', { mood: 'calm', style: 'x', target: 'world' }])
  })

  it('refuses a request without a mood or style, a length out of range, and a body that is not JSON', async () => {
    expect((await send('/sessions/music?id=s', 'POST', { mood: 'calm' }, json)).status).toBe(400)
    const long = await send('/sessions/music?id=s', 'POST', { mood: 'a', style: 'b', seconds: 5000 }, json)
    expect([long.status, long.body.message ?? long.body]).toEqual([400, expect.stringContaining('seconds must be')])
    expect((await send('/sessions/music?id=s', 'POST', 'x', { 'content-type': 'text/plain' })).status).toBe(415)
    missing = true
    expect((await send('/sessions/music?id=s', 'POST', { play: 'a' }, json)).status).toBe(404)
  })

  it('changes and removes a piece by its source, and refuses a change that is not allowed', async () => {
    expect((await send('/sessions/music?id=s&track=a&source=world', 'PATCH', { mood: 'sad' }, json)).body).toMatchObject({ mood: 'sad' })
    expect(calls.find(call => call[0] === 'change')).toEqual(['change', 's', 'world', 'a', { mood: 'sad' }])
    await send('/sessions/music?id=s&track=a', 'PATCH', { loop: false }, json)
    expect(calls.filter(call => call[0] === 'change')[1]).toEqual(['change', 's', 'story', 'a', { loop: false }])
    expect((await send('/sessions/music?id=s&track=a', 'PATCH', { file: 'x' }, json)).status).toBe(422)
    expect((await send('/sessions/music?id=s&track=a&source=story', 'DELETE')).body).toEqual({ removed: true })
    missing = true
    expect((await send('/sessions/music?id=s&track=a', 'DELETE')).status).toBe(404)
  })

  it('sends a piece, in ranges when asked, and answers 404 for one it has not got', async () => {
    const whole = await fetch(`${base}/sessions/music/file?id=s&track=a`)
    expect([whole.status, Buffer.from(await whole.arrayBuffer())]).toEqual([200, bytes])
    const part = await fetch(`${base}/sessions/music/file?id=s&track=a&source=world`, { headers: { range: 'bytes=2-3' } })
    expect([part.status, [...Buffer.from(await part.arrayBuffer())]]).toEqual([206, [3, 4]])
    missing = true
    expect((await send('/sessions/music/file?id=s&track=a', 'GET')).status).toBe(404)
  })
})

describe('the routes of a world\'s music', () => {
  it('lists the pieces and answers 404 for a world it does not know', async () => {
    expect((await send('/worlds/music?id=w', 'GET')).body.canGenerate).toBe(true)
    missing = true
    expect((await send('/worlds/music?id=w', 'GET')).status).toBe(404)
  })

  it('makes a piece from a JSON request and refuses an incomplete one', async () => {
    expect((await send('/worlds/music?id=w', 'POST', { mood: 'calm', style: 'strings' }, json)).body).toEqual({ id: 'world-made' })
    expect((await send('/worlds/music?id=w', 'POST', { mood: 'calm' }, json)).status).toBe(400)
  })

  it('takes a brought piece with its words in the address', async () => {
    const added = await send('/worlds/music?id=w&title=Theme&mood=calm&seconds=61&description=quiet&loop=false&origin=authored', 'POST', new Uint8Array([9, 9]), { 'content-type': 'audio/mpeg' })
    expect(added.body).toEqual({ id: 'added' })
    expect(calls.find(call => call[0] === 'world.add')).toEqual(['world.add', 'w', Buffer.from([9, 9]), { title: 'Theme', mood: 'calm', description: 'quiet', mediaType: 'audio/mpeg', seconds: 61, loop: false, origin: 'authored' }])
    await send('/worlds/music?id=w&title=Plain&mood=calm', 'POST', new Uint8Array([9]), { 'content-type': 'audio/ogg' })
    expect(calls.filter(call => call[0] === 'world.add')[1]).toEqual(['world.add', 'w', Buffer.from([9]), { title: 'Plain', mood: 'calm', description: '', mediaType: 'audio/ogg', seconds: 0, loop: true, origin: 'uploaded' }])
  })

  it('refuses a brought piece with no title or mood, an empty one, and one the world cannot take', async () => {
    expect((await send('/worlds/music?id=w&title=Theme', 'POST', new Uint8Array([9]), { 'content-type': 'audio/mpeg' })).status).toBe(400)
    expect((await send('/worlds/music?id=w&title=T&mood=m', 'POST', new Uint8Array(), { 'content-type': 'audio/mpeg' })).status).toBe(400)
    expect((await send('/worlds/music?id=w&title=T&mood=m', 'POST', 'not json', { 'content-type': 'application/json' })).status).toBe(400)
    music.world.add.mockRejectedValueOnce(new Error('not audio a browser plays'))
    expect((await send('/worlds/music?id=w&title=T&mood=m', 'POST', new Uint8Array([1]), { 'content-type': 'audio/midi' })).status).toBe(422)
  })

  it('changes, removes and sends a piece', async () => {
    expect((await send('/worlds/music?id=w&track=a', 'PATCH', { mood: 'tense' }, json)).body).toMatchObject({ id: 'a' })
    expect((await send('/worlds/music?id=w&track=a', 'PATCH', { bad: 1 }, json)).status).toBe(422)
    expect((await send('/worlds/music?id=w&track=a', 'DELETE')).body).toEqual({ removed: true })
    const file = await fetch(`${base}/worlds/music/file?id=w&track=a`)
    expect([file.status, Buffer.from(await file.arrayBuffer())]).toEqual([200, bytes])
    missing = true
    expect((await send('/worlds/music/file?id=w&track=a', 'GET')).status).toBe(404)
    expect((await send('/worlds/music?id=w&track=a', 'DELETE')).status).toBe(404)
    expect((await send('/worlds/music?id=w&track=a', 'PATCH', { mood: 'x' }, json)).status).toBe(404)
  })
})
