import type { CalibrationModel, CalibrationRequest, CalibrationStatus } from '../../shared/calibration.ts'
import { API_PREFIX } from '../../shared/worlds.ts'

async function answer<T>(response: Response): Promise<T> {
  const body = await response.json() as T | { message?: string }
  if (!response.ok) throw new Error('message' in (body as object) ? String((body as { message?: string }).message ?? response.statusText) : response.statusText)
  return body as T
}

export const calibrationModels = async (signal?: AbortSignal): Promise<CalibrationModel[]> => await answer(await fetch(`${API_PREFIX}/calibration/models`, { credentials: 'same-origin', ...(signal === undefined ? {} : { signal }) }))
export const calibrationStatus = async (signal?: AbortSignal): Promise<CalibrationStatus> => await answer(await fetch(`${API_PREFIX}/calibration`, { credentials: 'same-origin', ...(signal === undefined ? {} : { signal }) }))
export const startCalibration = async (request: CalibrationRequest): Promise<CalibrationStatus> => await answer(await fetch(`${API_PREFIX}/calibration`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) }))
export const stopCalibration = async (): Promise<CalibrationStatus> => await answer(await fetch(`${API_PREFIX}/calibration`, { method: 'DELETE', credentials: 'same-origin' }))

