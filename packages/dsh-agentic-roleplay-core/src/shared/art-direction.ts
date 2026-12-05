import { parseWorkflowValues, workflowNameProblem, type WorkflowValues } from './image-workflows.ts'

/** How a world's or a story's pictures look, whatever the picture shows: kept once instead of being invented by the model at each picture. */
export interface ArtDirection {
  /** The art style, medium and palette every picture shares. */
  style: string
  /** The period, place and culture every picture belongs to, so that clothes, hair and things fit the world. */
  setting: string
  /** What no picture should show (bad anatomy, text, a style the world avoids), sent as the negative prompt where the image service has one. */
  negative: string
  /** Words a model family wants first (quality or score tags); empty for a model that reads plain sentences. */
  quality: string
  /** Sizes as `WIDTHxHEIGHT`: portrait for people, wide for places and scenes, square for things. */
  portraitSize: string
  wideSize: string
  squareSize: string
  /** Sampling steps; 0 leaves them to the image service. */
  steps: number
  /** How the prompt is written for the image model: sentences, a tag list, or the look as tags and the moment as sentences. */
  promptStyle: PromptStyle
  /** Most tokens a tag list may hold, estimated (77 for a CLIP encoder); 0 = no limit. */
  promptTokens: number
  /** The workflow of the image library the pictures are drawn with; empty is the image service's own. */
  workflow: string
  /** Values the workflow lets a picture set (a model file, a LoRA, sampler settings), by the names it declares. */
  workflowParams: WorkflowValues
}

export const PROMPT_STYLES = ['natural', 'tags', 'mixed'] as const
export type PromptStyle = typeof PROMPT_STYLES[number]
export const MAX_PROMPT_TOKENS = 1000

export type PictureShape = 'portrait' | 'wide' | 'square'

export const ART_DIRECTION_DEFAULTS: ArtDirection = { style: '', setting: '', negative: '', quality: '', portraitSize: '832x1216', wideSize: '1216x832', squareSize: '1024x1024', steps: 0, promptStyle: 'natural', promptTokens: 0, workflow: '', workflowParams: {} }

export const ART_TEXT_MAX = { style: 1000, setting: 300, negative: 1000, quality: 300 } as const
export const MAX_STEPS = 150
const SIZE = /^(\d{2,4})x(\d{2,4})$/
const SIDE = { min: 64, max: 4096 }

/** Why a size cannot be used, or nothing when it can. */
export function sizeProblem(size: string): string | undefined {
  const match = SIZE.exec(size)
  if (match === null) return 'must be written WIDTHxHEIGHT, for example 832x1216'
  const sides = [Number(match[1]), Number(match[2])]
  if (sides.some(side => side < SIDE.min || side > SIDE.max)) return `must have sides from ${SIDE.min} to ${SIDE.max} pixels`
  if (sides.some(side => side % 8 !== 0)) return 'must have sides that are multiples of 8'
  return undefined
}

/** The size a picture of a shape is asked for at. */
export function sizeFor(direction: Pick<ArtDirection, 'portraitSize' | 'wideSize' | 'squareSize'>, shape: PictureShape): string {
  return shape === 'portrait' ? direction.portraitSize : shape === 'wide' ? direction.wideSize : direction.squareSize
}

/** The art direction a story's settings hold. */
export function artDirectionOf(images: ArtDirection): ArtDirection {
  return { style: images.style, setting: images.setting, negative: images.negative, quality: images.quality, portraitSize: images.portraitSize, wideSize: images.wideSize, squareSize: images.squareSize, steps: images.steps, promptStyle: images.promptStyle, promptTokens: images.promptTokens, workflow: images.workflow, workflowParams: { ...images.workflowParams } }
}

/** The names a world file writes the fields under. */
const FILE_KEYS: Record<keyof ArtDirection, string> = { style: 'style', setting: 'setting', negative: 'negative', quality: 'quality', portraitSize: 'portrait_size', wideSize: 'wide_size', squareSize: 'square_size', steps: 'steps', promptStyle: 'prompt_style', promptTokens: 'prompt_tokens', workflow: 'workflow', workflowParams: 'workflow_params' }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const SAME_KEYS = Object.fromEntries(Object.keys(FILE_KEYS).map(key => [key, key])) as Record<keyof ArtDirection, string>

/** Reads an art direction, by default as a world file's `art_direction` writes it, or with the program's own names (`names: 'program'`, as the editor sends it): what it leaves out is not chosen; every unknown name or unusable value is a problem, named with `where`. */
export function parseArtDirection(value: unknown, where: string, problems: string[], names: 'file' | 'program' = 'file'): Partial<ArtDirection> {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) { problems.push(`${where} must be an object`); return {} }
  return readFields(value, where, problems, names === 'file' ? FILE_KEYS : SAME_KEYS)
}

function readFields(value: Record<string, unknown>, where: string, problems: string[], keys: Record<keyof ArtDirection, string>): Partial<ArtDirection> {
  const direction: Partial<ArtDirection> = {}
  const known = new Set(Object.values(keys))
  for (const key of Object.keys(value)) if (!known.has(key)) problems.push(`${where}.${key} is not part of an art direction (${[...known].join(', ')})`)
  for (const field of ['style', 'setting', 'negative', 'quality'] as const) {
    const text = value[keys[field]]
    if (text === undefined) continue
    if (typeof text !== 'string' || text.length > ART_TEXT_MAX[field]) problems.push(`${where}.${keys[field]} must be text of at most ${ART_TEXT_MAX[field]} characters`)
    else direction[field] = text
  }
  for (const field of ['portraitSize', 'wideSize', 'squareSize'] as const) {
    const size = value[keys[field]]
    if (size === undefined) continue
    const problem = typeof size === 'string' ? sizeProblem(size) : 'must be text'
    if (problem !== undefined) problems.push(`${where}.${keys[field]} ${problem}`)
    else direction[field] = size as string
  }
  for (const [field, max] of [['steps', MAX_STEPS], ['promptTokens', MAX_PROMPT_TOKENS]] as const) {
    const count = value[keys[field]]
    if (count === undefined) continue
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > max) problems.push(`${where}.${keys[field]} must be a whole number from 0 to ${max}`)
    else direction[field] = count
  }
  const workflow = value[keys.workflow]
  if (workflow !== undefined) {
    const problem = workflow === '' ? undefined : workflowNameProblem(workflow)
    if (problem !== undefined) problems.push(`${where}.${keys.workflow}: ${problem}`)
    else direction.workflow = workflow as string
  }
  if (value[keys.workflowParams] !== undefined) direction.workflowParams = parseWorkflowValues(value[keys.workflowParams], `${where}.${keys.workflowParams}`, problems)
  const style = value[keys.promptStyle]
  if (style !== undefined) {
    if (typeof style !== 'string' || !(PROMPT_STYLES as readonly string[]).includes(style)) problems.push(`${where}.${keys.promptStyle} must be one of ${PROMPT_STYLES.join(', ')}`)
    else direction.promptStyle = style as PromptStyle
  }
  return direction
}

/** An art direction as a world file writes it, leaving out what is not chosen. */
export function artDirectionToFile(direction: Partial<ArtDirection>): Record<string, string | number | WorkflowValues> {
  const unset = (field: keyof ArtDirection): boolean => direction[field] === undefined || (field === 'workflow' && direction.workflow === '') || (field === 'workflowParams' && Object.keys(direction.workflowParams ?? {}).length === 0)
  return Object.fromEntries((Object.keys(FILE_KEYS) as (keyof ArtDirection)[]).flatMap(field => (unset(field) ? [] : [[FILE_KEYS[field], direction[field]] as const]))) as Record<string, string | number | WorkflowValues>
}
