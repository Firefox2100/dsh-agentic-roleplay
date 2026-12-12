export type CalibrationMode = 'quick' | 'full'

export interface CalibrationModel {
  provider: string
  model: string
  name: string
  contextWindow?: number
  reasoning: readonly string[]
}

export interface CalibrationRequest {
  provider: string
  model: string
  reasoning?: string
  mode: CalibrationMode
}

export interface CalibrationSample {
  kind: 'cold' | 'warm' | 'concurrency'
  requestedContext: number
  requestedOutput: number
  concurrency: number
  wallMs: number
  ttftMs: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  error?: string
}

export interface PerformanceDefaults {
  characterConcurrency: number
  workingTokens: number
  retainRatio: number
}

export const DEFAULT_PERFORMANCE: PerformanceDefaults = { characterConcurrency: 1, workingTokens: 0, retainRatio: 0.5 }

export interface CalibrationRecommendation {
  values: PerformanceDefaults
  evidence: {
    characterConcurrency: 'measured' | 'fallback'
    workingTokens: 'measured' | 'fallback'
    retainRatio: 'measured'
  }
  backgroundConcurrent?: boolean
}

export interface CalibrationReport {
  schema: 1
  measuredAt: string
  request: CalibrationRequest
  samples: readonly CalibrationSample[]
  recommendation: CalibrationRecommendation
}

export type CalibrationStatus =
  | { state: 'idle'; report?: CalibrationReport }
  | { state: 'running'; completed: number; total: number; step: string; startedAt: string; request: CalibrationRequest }
  | { state: 'done'; report: CalibrationReport }
  | { state: 'stopped'; report?: CalibrationReport }
  | { state: 'failed'; error: string }

