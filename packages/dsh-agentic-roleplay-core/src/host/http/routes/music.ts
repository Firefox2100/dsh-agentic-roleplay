import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { MAX_TRACK_BYTES } from '../../music/files.ts'
import { MUSIC_SECONDS, parseTrackUpdate, type MusicTrackUpdate } from '../../../shared/music.ts'
import { readBinaryBody, readJsonBody } from '../body.ts'
import { HttpError, sendError, sendJson } from '../respond.ts'
import type { ApiDeps } from '../api.ts'
import type { Routes } from './shared.ts'

/** Sends an audio file with byte ranges, which a browser's audio element asks for to seek and to loop. */
export async function sendAudio(req: IncomingMessage, res: ServerResponse, audio: { file: string; mediaType: string; size: number }): Promise<void> {
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers['range'] ?? ''))
  res.setHeader('content-type', audio.mediaType)
  res.setHeader('accept-ranges', 'bytes')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('cache-control', 'private, no-cache')
  if (range === null) {
    res.statusCode = 200
    res.setHeader('content-length', audio.size)
    await pipeline(createReadStream(audio.file), res)
    return
  }
  const first = range[1] === '' ? Math.max(0, audio.size - Number(range[2])) : Number(range[1])
  const last = range[1] === '' || range[2] === '' ? audio.size - 1 : Math.min(Number(range[2]), audio.size - 1)
  if (!(first <= last) || first >= audio.size) {
    res.statusCode = 416
    res.setHeader('content-range', `bytes */${audio.size}`)
    res.end()
    return
  }
  res.statusCode = 206
  res.setHeader('content-range', `bytes ${first}-${last}/${audio.size}`)
  res.setHeader('content-length', last - first + 1)
  await pipeline(createReadStream(audio.file, { start: first, end: last }), res)
}

const sourceOf = (url: URL): 'world' | 'story' | undefined => { const value = url.searchParams.get('source'); return value === 'world' || value === 'story' ? value : undefined }
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

/** What a request to make a piece says, or what is wrong with it. */
function requestOf(body: Record<string, unknown>): { mood: string; style: string; seconds?: number; bpm?: number; key?: string; title?: string } | string {
  const mood = textOf(body['mood'])
  const style = textOf(body['style'])
  if (mood === '' || style === '') return 'say the mood and the style of the piece'
  const seconds = numberOf(body['seconds'])
  if (seconds !== undefined && (seconds < MUSIC_SECONDS.min || seconds > MUSIC_SECONDS.max)) return `seconds must be from ${MUSIC_SECONDS.min} to ${MUSIC_SECONDS.max}`
  const bpm = numberOf(body['bpm'])
  const key = textOf(body['key'])
  const title = textOf(body['title'])
  return { mood, style, ...seconds === undefined ? {} : { seconds }, ...bpm === undefined ? {} : { bpm }, ...key === '' ? {} : { key }, ...title === '' ? {} : { title } }
}

function failure(res: ServerResponse, error: unknown, status = 409): void {
  if (error instanceof HttpError) return sendError(res, error.status, error.message)
  sendError(res, /there is no|no world|not found/i.test(error instanceof Error ? error.message : '') ? 404 : status, error instanceof Error ? error.message : String(error))
}

/** The routes of the API for music: a story's player and a world's own pieces. */
export function musicRoutes({ music }: ApiDeps): Routes {
  const update = async (req: IncomingMessage, res: ServerResponse): Promise<MusicTrackUpdate | undefined> => {
    const parsed = parseTrackUpdate(await readJsonBody(req))
    if (Array.isArray(parsed)) { sendError(res, 422, parsed.join('; ')); return undefined }
    return parsed
  }
  return {
    '/sessions/music': {
      GET: async (_req, res, url) => { try { sendJson(res, 200, await music.status(url.searchParams.get('id') ?? '')) } catch (error) { failure(res, error) } },
      POST: async (req, res, url) => {
        const body = await readJsonBody(req)
        const id = url.searchParams.get('id') ?? ''
        try {
          if (typeof body['play'] === 'string') {
            const source = body['source'] === 'world' ? 'world' : 'story'
            await music.play(id, body['play'], source, numberOf(body['turn']) ?? 0)
            return sendJson(res, 200, await music.status(id))
          }
          const made = requestOf(body)
          if (typeof made === 'string') return sendError(res, 400, made)
          const target = body['target'] === 'world' ? 'world' : 'story'
          sendJson(res, 200, { id: await music.generate(id, { ...made, target }) })
        } catch (error) { failure(res, error) }
      },
      PATCH: async (req, res, url) => {
        const changes = await update(req, res)
        if (changes === undefined) return
        try { sendJson(res, 200, await music.change(url.searchParams.get('id') ?? '', sourceOf(url) ?? 'story', url.searchParams.get('track') ?? '', changes)) } catch (error) { failure(res, error) }
      },
      DELETE: async (_req, res, url) => { try { sendJson(res, 200, { removed: await music.remove(url.searchParams.get('id') ?? '', sourceOf(url) ?? 'story', url.searchParams.get('track') ?? '') }) } catch (error) { failure(res, error) } },
    },
    '/sessions/music/file': {
      GET: async (req, res, url) => {
        let audio
        try { audio = await music.file(url.searchParams.get('id') ?? '', url.searchParams.get('track') ?? '', sourceOf(url)) } catch (error) { return failure(res, error) }
        await sendAudio(req, res, audio)
      },
    },
    '/worlds/music': {
      GET: async (_req, res, url) => { try { sendJson(res, 200, await music.world.list(url.searchParams.get('id') ?? '')) } catch (error) { failure(res, error) } },
      POST: async (req, res, url) => {
        const id = url.searchParams.get('id') ?? ''
        const type = String(req.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
        try {
          if (type === 'application/json') {
            const made = requestOf(await readJsonBody(req))
            if (typeof made === 'string') return sendError(res, 400, made)
            return sendJson(res, 200, { id: await music.world.generate(id, made) })
          }
          const bytes = await readBinaryBody(req, MAX_TRACK_BYTES)
          const mood = textOf(url.searchParams.get('mood'))
          const title = textOf(url.searchParams.get('title'))
          if (mood === '' || title === '') return sendError(res, 400, 'say the title and the mood of the piece in the address')
          const seconds = numberOf(Number(url.searchParams.get('seconds') ?? ''))
          sendJson(res, 200, await music.world.add(id, bytes, { title, mood, description: textOf(url.searchParams.get('description')), mediaType: type, seconds: seconds ?? 0, loop: url.searchParams.get('loop') !== 'false', origin: url.searchParams.get('origin') === 'authored' ? 'authored' : 'uploaded' }))
        } catch (error) { failure(res, error, 422) }
      },
      PATCH: async (req, res, url) => {
        const changes = await update(req, res)
        if (changes === undefined) return
        try { sendJson(res, 200, await music.world.change(url.searchParams.get('id') ?? '', url.searchParams.get('track') ?? '', changes)) } catch (error) { failure(res, error) }
      },
      DELETE: async (_req, res, url) => { try { sendJson(res, 200, { removed: await music.world.remove(url.searchParams.get('id') ?? '', url.searchParams.get('track') ?? '') }) } catch (error) { failure(res, error) } },
    },
    '/worlds/music/file': {
      GET: async (req, res, url) => {
        let audio
        try { audio = await music.world.file(url.searchParams.get('id') ?? '', url.searchParams.get('track') ?? '') } catch (error) { return failure(res, error) }
        await sendAudio(req, res, audio)
      },
    },
  }
}
