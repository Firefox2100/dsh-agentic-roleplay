import { CommandRefusedError } from '../../commands/registry.ts'
import { UnknownStateError } from '../../sessions/compare-session.ts'
import { TimelineError } from '../../timeline/service.ts'
import { BranchError } from '../../timeline/branch.ts'
import { InvalidSettingsError } from '../../sessions/settings.ts'
import type { ChapterCarry } from '../../sessions/chapter.ts'
import { AgentUnavailableError, AsideFailedError, AsideRefusedError, ReflectionRefusedError, SessionArchivedError, InvalidStartError, InvalidWorldError, SessionNotFoundError, WorldNotFoundError } from '../../sessions/errors.ts'
import { InvalidArchiveError } from '../../sessions/session-archive.ts'
import { InvalidJournalError } from '../../reference/journal.ts'
import { UnknownSectionError } from '../../reference/reference.ts'
import { readBinaryBody, readJsonBody } from '../body.ts'
import { MAX_SITUATION } from '../../../shared/recall-preview.ts'
import { sendError, sendJson } from '../respond.ts'
import { RcloneError, SyncRefusedError } from '../../sync/errors.ts'
import { failure as syncFailure } from '../../sync/routes.ts'
import type { ApiDeps } from '../api.ts'
import { copySizeOf } from '../../images/copies.ts'
import { MAX_UPLOAD_BYTES, Routes, galleryAnswer, imageUpdateOf, languageField, sendImage } from './shared.ts'

/** The routes of the API for sessions. */
export function sessionsRoutes({ imageCopies, sessions, externalTools, redundantLayers }: ApiDeps): Routes {
  return {
    '/sessions': {
      GET: async (_req, res) => { sendJson(res, 200, sessions.list()) },
      POST: async (req, res) => {
        const { worldId, playerCharacterId, playerAvatar, avatars: brought, name, settings, opening, startingTime, preset, lorebooks, answers } = await readJsonBody(req)
        if (typeof worldId !== 'string' || worldId.trim() === '') return sendError(res, 400, '"worldId" is required')
        if (playerCharacterId === undefined && playerAvatar === undefined) return sendError(res, 400, '"playerCharacterId" or "playerAvatar" is required')
        if (playerCharacterId !== undefined && (typeof playerCharacterId !== 'string' || playerCharacterId.trim() === '')) return sendError(res, 400, '"playerCharacterId" must be text')
        if (playerAvatar !== undefined && (typeof playerAvatar !== 'string' || playerAvatar.trim() === '')) return sendError(res, 400, '"playerAvatar" must be text')
        if (brought !== undefined && (!Array.isArray(brought) || !brought.every(key => typeof key === 'string'))) return sendError(res, 400, '"avatars" must be a list of keys')
        if (name !== undefined && typeof name !== 'string') return sendError(res, 400, '"name" must be a string')
        if (opening !== undefined && (typeof opening !== 'number' || !Number.isInteger(opening))) return sendError(res, 400, '"opening" must be a whole number')
        if (startingTime !== undefined && typeof startingTime !== 'string') return sendError(res, 400, '"startingTime" must be text')
        if (answers !== undefined && (typeof answers !== 'object' || answers === null || Array.isArray(answers) || !Object.values(answers).every(entry => typeof entry === 'string'))) return sendError(res, 400, '"answers" must map question ids to answer ids')
        if (preset !== undefined && typeof preset !== 'string') return sendError(res, 400, '"preset" must be text')
        if (lorebooks !== undefined && (!Array.isArray(lorebooks) || !lorebooks.every(entry => typeof entry === 'string'))) return sendError(res, 400, '"lorebooks" must be a list of lorebook names')
        try {
          sendJson(res, 201, await sessions.start({ ...(answers === undefined ? {} : { answers: answers as Record<string, string> }), ...(preset === undefined || preset === '' ? {} : { preset }), ...(lorebooks === undefined ? {} : { lorebooks: lorebooks as string[] }), ...(opening === undefined ? {} : { opening }), ...(startingTime === undefined ? {} : { startingTime }), worldId, ...(playerCharacterId === undefined ? {} : { playerCharacterId }), ...(playerAvatar === undefined ? {} : { playerAvatar }), ...(brought === undefined ? {} : { avatars: brought as string[] }), ...(name === undefined ? {} : { name }), ...(settings === undefined ? {} : { settings }) }))
        } catch (error) {
          if (error instanceof WorldNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof InvalidStartError) return sendError(res, 422, error.message)
          if (error instanceof InvalidWorldError) return sendJson(res, 422, { message: error.message, problems: error.problems })
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/message': {
      POST: async (req, res) => {
        const body = await readJsonBody(req) as { id?: unknown; text?: unknown }
        if (typeof body.id !== 'string' || typeof body.text !== 'string' || body.text.trim() === '') return sendError(res, 400, 'id and text must be text, and the text must not be empty')
        try {
          await sessions.open(body.id)
          await sessions.send(body.id, body.text)
          sendJson(res, 202, { sent: true })
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof SessionArchivedError) return sendError(res, 409, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          if (error instanceof CommandRefusedError) return sendError(res, 422, error.message)
          throw error
        }
      },
    },
    '/sessions/open': {
      POST: async (_req, res, url) => {
        try {
          sendJson(res, 200, await sessions.open(url.searchParams.get('id') ?? '', url.searchParams.get('rebuild') === '1'))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof SessionArchivedError) return sendError(res, 409, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/timeline': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.timeline(url.searchParams.get('id') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/branch': {
      POST: async (req, res) => {
        const body = await readJsonBody(req)
        const { chat, parent, atSeq } = typeof body === 'object' && body !== null ? body as { chat?: unknown; parent?: unknown; atSeq?: unknown } : {}
        if (typeof chat !== 'string' || typeof parent !== 'string' || typeof atSeq !== 'number' || !Number.isSafeInteger(atSeq) || atSeq < 0) return sendError(res, 400, 'the request needs "chat", "parent" and a whole number "atSeq"')
        try {
          sendJson(res, 200, await sessions.branch(chat, parent, atSeq))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof BranchError || error instanceof TimelineError) return sendError(res, 409, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/timeline/move': {
      POST: async (_req, res, url) => {
        try {
          sendJson(res, 200, await sessions.moveTimeline(url.searchParams.get('id') ?? '', url.searchParams.get('to') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          if (error instanceof TimelineError) return sendError(res, 409, error.message)
          throw error
        }
      },
    },
    '/sessions/timeline/checkpoint': {
      POST: async (req, res, url) => {
        const { label, note } = await readJsonBody(req)
        if (typeof label !== 'string') return sendError(res, 400, '"label" is required (empty takes the name off)')
        if (note !== undefined && typeof note !== 'string') return sendError(res, 400, '"note" must be text')
        try {
          await sessions.markCheckpoint(url.searchParams.get('id') ?? '', url.searchParams.get('turn') ?? '', label, note)
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          if (error instanceof TimelineError) return sendError(res, 409, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
    '/sessions/statistics': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, sessions.statistics(url.searchParams.get('id') ?? '')) } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
    },
    '/sessions/compare': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.compare(url.searchParams.get('id') ?? '', url.searchParams.get('a') ?? 'head', url.searchParams.get('b') ?? 'head'))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof UnknownStateError) return sendError(res, 409, error.message)
          throw error
        }
      },
    },
    '/sessions/export': {
      GET: async (_req, res, url) => {
        const id = url.searchParams.get('id') ?? ''
        const format = url.searchParams.get('format') ?? 'markdown'
        if (format !== 'markdown' && format !== 'json' && format !== 'archive') return sendError(res, 400, '"format" is markdown, json or archive')
        const scope = url.searchParams.get('scope') ?? 'path'
        if (scope !== 'path' && scope !== 'all') return sendError(res, 400, '"scope" is path or all')
        try {
          const file = format === 'archive' ? { ...sessions.exportArchive(id), mediaType: 'application/zip' } : (() => { const out = sessions.transcript(id, format, scope, url.searchParams.get('annotated') === '1'); return { file: out.file, mediaType: out.mediaType, bytes: Buffer.from(out.text, 'utf8') } })()
          res.statusCode = 200
          res.setHeader('content-type', file.mediaType)
          res.setHeader('content-length', file.bytes.length)
          res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.file)}`)
          res.setHeader('x-content-type-options', 'nosniff')
          res.end(file.bytes)
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof TimelineError) return sendError(res, 409, error.message)
          if (error instanceof RangeError) return sendError(res, 413, error.message)
          throw error
        }
      },
    },
    '/sessions/import': {
      POST: async (req, res) => {
        try { sendJson(res, 200, await sessions.importArchive(await readBinaryBody(req, sessions.maxArchiveBytes))) } catch (error) {
          if (error instanceof InvalidArchiveError) return sendError(res, 422, error.message)
          throw error
        }
      },
    },
    '/sessions/decisions': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.decisions(url.searchParams.get('id') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
    },
    '/sessions/progress': {
      GET: (_req, res, url) => Promise.resolve(sendJson(res, 200, sessions.progress(url.searchParams.get('id') ?? '') ?? {})),
    },
    '/sessions/notes': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.notes(url.searchParams.get('id') ?? '', url.searchParams.get('passive') === '1'))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
    },
    '/sessions/reference': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.reference(url.searchParams.get('id') ?? '', url.searchParams.get('section') ?? '', url.searchParams.get('character') ?? undefined))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof UnknownSectionError) return sendError(res, 400, error.message)
          throw error
        }
      },
    },
    '/sessions/journal': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, await sessions.readJournal(url.searchParams.get('id') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
      PUT: async (req, res, url) => {
        const body = await readJsonBody(req)
        try {
          sendJson(res, 200, await sessions.writeJournal(url.searchParams.get('id') ?? '', body))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof InvalidJournalError) return sendError(res, 422, error.message)
          throw error
        }
      },
    },
    '/sessions/images': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, await sessions.imageStatus(url.searchParams.get('id') ?? '', url.searchParams.get('node') ?? '')) }
        catch (error) { return sendError(res, 409, error instanceof Error ? error.message : String(error)) }
      },
      POST: async (_req, res, url) => {
        try { sendJson(res, 202, await sessions.generateImage(url.searchParams.get('id') ?? '', url.searchParams.get('node') ?? '')) }
        catch (error) { return sendError(res, 409, error instanceof Error ? error.message : String(error)) }
      },
    },
    '/sessions/images/jobs': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, sessions.imageJobs(url.searchParams.get('id') ?? '')) }
        catch (error) { return sendError(res, 404, error instanceof Error ? error.message : String(error)) }
      },
      DELETE: async (_req, res, url) => {
        const id = url.searchParams.get('id') ?? ''
        const node = url.searchParams.get('node')
        try {
          if (node === null) sendJson(res, 200, { stopped: sessions.stopImage(id) })
          else { sessions.dismissImage(id, node); sendJson(res, 200, { dismissed: true }) }
        } catch (error) { return sendError(res, 404, error instanceof Error ? error.message : String(error)) }
      },
    },
    '/sessions/gallery': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, galleryAnswer(url, await sessions.gallery(url.searchParams.get('id') ?? ''))) }
        catch (error) { return sendError(res, 409, error instanceof Error ? error.message : String(error)) }
      },
      PUT: async (req, res, url) => {
        const update = imageUpdateOf(await readJsonBody(req))
        if (typeof update === 'string') return sendError(res, 400, update)
        try { sendJson(res, 200, await sessions.updateImage(url.searchParams.get('id') ?? '', url.searchParams.get('path') ?? '', update)) }
        catch (error) { return sendError(res, 422, error instanceof Error ? error.message : String(error)) }
      },
    },
    '/sessions/gallery/upload': {
      POST: async (req, res, url) => {
        const name = decodeURIComponent(String(req.headers['x-file-name'] ?? url.searchParams.get('name') ?? 'image'))
        try { sendJson(res, 201, { path: await sessions.uploadImage(url.searchParams.get('id') ?? '', name, await readBinaryBody(req, MAX_UPLOAD_BYTES)) }) }
        catch (error) { return sendError(res, 422, error instanceof Error ? error.message : String(error)) }
      },
    },
    '/sessions/gallery/remake': {
      POST: async (req, res, url) => {
        const body = await readJsonBody(req) as { prompt?: unknown; sameSeed?: unknown } | undefined
        if (typeof body !== 'object' || body === null || typeof body.sameSeed !== 'boolean' || (body.prompt !== undefined && typeof body.prompt !== 'string')) return sendError(res, 400, 'send { sameSeed: true or false, prompt?: text }')
        try { sendJson(res, 201, { path: await sessions.remakeImage(url.searchParams.get('id') ?? '', url.searchParams.get('path') ?? '', { sameSeed: body.sameSeed, ...(body.prompt === undefined ? {} : { prompt: body.prompt }) }) }) }
        catch (error) { return sendError(res, 422, error instanceof Error ? error.message : String(error)) }
      },
    },
    '/sessions/gallery/file': {
      GET: async (_req, res, url) => {
        let image: { file: string; size: number }
        try { image = await sessions.galleryFile(url.searchParams.get('id') ?? '', url.searchParams.get('path') ?? '') }
        catch (error) { return sendError(res, 404, error instanceof Error ? error.message : String(error)) }
        await sendImage(res, image, { copies: imageCopies, size: copySizeOf(url.searchParams.get('size')) })
      },
    },
    '/sessions/images/file': {
      GET: async (_req, res, url) => {
        const serial = Number(url.searchParams.get('serial'))
        let image: { file: string; size: number }
        try { image = await sessions.imageFile(url.searchParams.get('id') ?? '', url.searchParams.get('node') ?? '', serial) }
        catch (error) { return sendError(res, 404, error instanceof Error ? error.message : String(error)) }
        await sendImage(res, image, { copies: imageCopies, size: copySizeOf(url.searchParams.get('size')) })
      },
    },
    '/setup': {
      GET: async (_req, res) => { sendJson(res, 200, { redundantLayers: redundantLayers?.() ?? [] }) },
    },
    '/images/cache': {
      GET: async (_req, res) => {
        if (imageCopies === undefined) return sendError(res, 503, 'smaller copies of pictures are not served here')
        sendJson(res, 200, await imageCopies.usage())
      },
      DELETE: async (_req, res) => {
        if (imageCopies === undefined) return sendError(res, 503, 'smaller copies of pictures are not served here')
        await imageCopies.clear()
        sendJson(res, 200, await imageCopies.usage())
      },
    },
    '/tools': {
      GET: async (_req, res) => { sendJson(res, 200, { tools: (await externalTools?.()) ?? [] }) },
    },
    '/sessions/settings': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.readSettings(url.searchParams.get('id') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof InvalidSettingsError) return sendJson(res, 422, { message: error.message, problems: error.problems })
          throw error
        }
      },
      PUT: async (req, res, url) => {
        const body = await readJsonBody(req)
        try {
          sendJson(res, 200, sessions.writeSettings(url.searchParams.get('id') ?? '', body))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof InvalidSettingsError) return sendJson(res, 422, { message: error.message, problems: error.problems })
          throw error
        }
      },
    },
    '/sessions/archive': {
      POST: async (_req, res, url) => {
        try {
          await sessions.archive(url.searchParams.get('id') ?? '')
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
    '/sessions/restore': {
      POST: async (_req, res, url) => {
        try {
          await sessions.restore(url.searchParams.get('id') ?? '')
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
    '/sessions/activity/run': {
      GET: async (_req, res, url) => {
        try {
          const detail = sessions.activityRun(url.searchParams.get('id') ?? '', url.searchParams.get('run') ?? '')
          if (detail === undefined) return sendError(res, 404, 'this run was not kept, or has been dropped to make room')
          sendJson(res, 200, detail)
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof RangeError) return sendError(res, 400, error.message)
          throw error
        }
      },
    },
    '/sessions/doctors': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, { chats: sessions.doctors(url.searchParams.get('id') ?? '') }) }
        catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
    },
    '/sessions/doctor': {
      POST: async (req, res, url) => {
        const body = await readJsonBody(req) as { title?: unknown; language?: unknown; fresh?: unknown }
        if (typeof body.title !== 'string' || body.title.trim() === '' || body.title.length > 300) return sendError(res, 400, 'the request needs a valid chat title')
        try { sendJson(res, 200, await sessions.doctor(url.searchParams.get('id') ?? '', body.title.trim(), languageField(body.language) ?? 'en', body.fresh === true)) }
        catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/reflect': {
      POST: async (_req, res, url) => {
        try {
          await sessions.reflect(url.searchParams.get('id') ?? '')
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof ReflectionRefusedError) return sendError(res, 409, error.message)
          throw error
        }
        res.statusCode = 202
        res.end()
      },
    },
    '/sessions/plan': {
      POST: async (_req, res, url) => {
        try {
          await sessions.plan(url.searchParams.get('id') ?? '')
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof ReflectionRefusedError) return sendError(res, 409, error.message)
          throw error
        }
        res.statusCode = 202
        res.end()
      },
    },
    '/sessions/aside': {
      GET: async (_req, res, url) => {
        try { sendJson(res, 200, sessions.asideStatus(url.searchParams.get('id') ?? '')) }
        catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
      },
      POST: async (req, res, url) => {
        const body = await readJsonBody(req) as { character?: unknown; say?: unknown; history?: unknown }
        if (typeof body.character !== 'string' || typeof body.say !== 'string') return sendError(res, 400, 'a character key and what to say are needed')
        const history = body.history === undefined ? [] : body.history
        if (!Array.isArray(history) || history.some(line => typeof line !== 'object' || line === null || !['player', 'character'].includes((line as { from?: unknown }).from as string) || typeof (line as { text?: unknown }).text !== 'string')) return sendError(res, 400, 'history must be a list of { from: player | character, text }')
        const abort = new AbortController()
        req.on('aborted', () => { abort.abort() })
        res.on('close', () => { if (!res.writableEnded) abort.abort() })
        try {
          sendJson(res, 200, { reply: await sessions.aside(url.searchParams.get('id') ?? '', { character: body.character, say: body.say, history: history as { from: 'player' | 'character'; text: string }[] }, abort.signal) })
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          if (error instanceof AsideRefusedError) return sendError(res, 422, error.message)
          if (error instanceof AsideFailedError) return sendError(res, 502, error.message)
          throw error
        }
      },
    },
    '/sessions/recall': {
      POST: async (req, res, url) => {
        const body = await readJsonBody(req) as { situation?: unknown; character?: unknown }
        if (typeof body.situation !== 'string' || body.situation.trim() === '') return sendError(res, 400, 'a situation is needed')
        if (body.situation.length > MAX_SITUATION) return sendError(res, 413, `the situation is longer than ${MAX_SITUATION} characters`)
        if (body.character !== undefined && typeof body.character !== 'string') return sendError(res, 400, 'character must be a key')
        const abort = new AbortController()
        req.on('aborted', () => { abort.abort() })
        res.on('close', () => { if (!res.writableEnded) abort.abort() })
        try {
          sendJson(res, 200, await sessions.recallPreview(url.searchParams.get('id') ?? '', { situation: body.situation, ...(body.character === undefined ? {} : { character: body.character }) }, abort.signal))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          if (error instanceof Error && /^no character /.test(error.message)) return sendError(res, 422, error.message)
          throw error
        }
      },
    },
    '/sessions/vectors/reset': {
      POST: async (_req, res, url) => {
        try {
          sessions.resetVectors(url.searchParams.get('id') ?? '')
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
    '/sessions/chapter/preview': {
      GET: async (_req, res, url) => {
        try {
          sendJson(res, 200, sessions.chapterPreview(url.searchParams.get('id') ?? ''))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof SessionArchivedError) return sendError(res, 409, error.message)
          throw error
        }
      },
    },
    '/sessions/chapter/recap': {
      POST: async (_req, res, url) => {
        const abort = new AbortController()
        res.on('close', () => { if (!res.writableEnded) abort.abort() })
        try {
          sendJson(res, 200, await sessions.chapterRecap(url.searchParams.get('id') ?? '', abort.signal))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof SessionArchivedError) return sendError(res, 409, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/chapter': {
      POST: async (req, res) => {
        const body = await readJsonBody(req)
        const fields = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
        if (typeof fields['from'] !== 'string') return sendError(res, 400, 'the request needs the "from" story')
        const carry = fields['carry']
        if (carry !== undefined && (typeof carry !== 'object' || carry === null || Array.isArray(carry) || Object.entries(carry).some(([key, value]) => !['memory', 'positions', 'values', 'threads'].includes(key) || typeof value !== 'boolean'))) return sendError(res, 400, '"carry" holds only true or false for memory, positions, values and threads')
        for (const key of ['name', 'playerCharacterId', 'opening']) if (fields[key] !== undefined && typeof fields[key] !== 'string') return sendError(res, 400, `"${key}" must be text`)
        try {
          sendJson(res, 200, await sessions.chapter({ from: fields['from'], ...typeof fields['name'] === 'string' ? { name: fields['name'] } : {}, ...typeof fields['playerCharacterId'] === 'string' ? { playerCharacterId: fields['playerCharacterId'] } : {}, ...typeof fields['opening'] === 'string' ? { opening: fields['opening'] } : {}, ...carry === undefined ? {} : { carry: carry as ChapterCarry } }))
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof SessionArchivedError) return sendError(res, 409, error.message)
          if (error instanceof InvalidStartError) return sendError(res, 422, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
      },
    },
    '/sessions/rename': {
      POST: async (req, res, url) => {
        const body = await readJsonBody(req)
        const name = typeof body === 'object' && body !== null ? (body as { name?: unknown }).name : undefined
        if (typeof name !== 'string') return sendError(res, 400, 'the request needs a "name"')
        try {
          await sessions.rename(url.searchParams.get('id') ?? '', name)
        } catch (error) {
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof InvalidStartError) return sendError(res, 422, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
    '/sessions/item': {
      DELETE: async (_req, res, url) => {
        try {
          await sessions.delete(url.searchParams.get('id') ?? '', url.searchParams.get('everywhere') === 'true')
        } catch (error) {
          if (error instanceof SyncRefusedError || error instanceof RcloneError) return syncFailure(res, error)
          if (error instanceof SessionNotFoundError) return sendError(res, 404, error.message)
          if (error instanceof AgentUnavailableError) return sendError(res, 503, error.message)
          throw error
        }
        res.statusCode = 204
        res.end()
      },
    },
  }
}
