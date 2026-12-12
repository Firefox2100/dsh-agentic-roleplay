import type { CalibrationRequest } from '../../../shared/calibration.ts'
import { readJsonBody } from '../body.ts'
import { sendError, sendJson } from '../respond.ts'
import type { ApiDeps } from '../api.ts'
import type { Routes } from './shared.ts'

export function calibrationRoutes({ calibration }: ApiDeps): Routes {
  return {
    '/calibration/models': {
      GET: async (_req, res) => { sendJson(res, 200, await calibration.models()) },
    },
    '/calibration': {
      GET: async (_req, res) => { sendJson(res, 200, calibration.status()) },
      POST: async (req, res) => {
        const body = await readJsonBody(req) as Partial<CalibrationRequest>
        if (typeof body.provider !== 'string' || body.provider === '' || typeof body.model !== 'string' || body.model === '') return sendError(res, 400, 'provider and model must be text')
        if (body.mode !== 'quick' && body.mode !== 'full') return sendError(res, 400, 'mode must be quick or full')
        if (body.reasoning !== undefined && typeof body.reasoning !== 'string') return sendError(res, 400, 'reasoning must be text')
        try { sendJson(res, 202, calibration.start({ provider: body.provider, model: body.model, mode: body.mode, ...(body.reasoning === undefined || body.reasoning === '' ? {} : { reasoning: body.reasoning }) })) }
        catch (error) { return sendError(res, 409, error instanceof Error ? error.message : String(error)) }
      },
      DELETE: async (_req, res) => { sendJson(res, 200, await calibration.stop()) },
    },
  }
}
