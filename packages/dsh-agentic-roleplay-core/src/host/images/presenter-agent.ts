import { promptFor } from '../prompts/access.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import type { ImageGenerationService } from '@dsh-ai-providers/core'
import type { ArtDirection } from '../../shared/art-direction.ts'
import type { FoundWorkflow } from './workflows.ts'
import type { Session } from '@dsh-agentic-roleplay/state'
import { runChild, type ChildSampling, type ChildTask } from '../agents/child.ts'
import { imageTools, looklessNearPlayer } from './tools.ts'
import { canReadImages, type ImageAttachments } from './interpreter.ts'
import type { Embedder } from '../memory/embedding-index.ts'


export interface ImagePresenterJob {
  parent: Agent
  signal: AbortSignal
  service: ImageGenerationService
  story: Session
  /** World or session folder that owns images/. */
  root: string
  turn: number
  timelineNode: string
  request: string
  purpose: 'reference' | 'transient'
  /** Whether it may look in the library first: the picture was not asked for by the person, so a fitting one that exists is better than a new one. */
  reuse?: boolean
  /** Lets the agent be shown the pictures a search finds, when its model can see them. */
  attachments?: ImageAttachments
  /** Searching by meaning as well as words, when there is an embedding service. */
  embedder?: Embedder
  reasoningEffort?: string
  /** The language of the instructions the image author is given. */
  language: string
  sampling?: ChildSampling
  referenceMode?: 'text-only' | 'prefer-reference' | 'require-reference'
  /** How every picture of the story looks. */
  direction?: Partial<ArtDirection>
  /** The library workflow the direction names. */
  workflow?: FoundWorkflow
  /** What the world says of itself and the story's date, given when the pictures have no setting yet, with where the setting chosen from them is kept. */
  setting?: { world: string; date?: string; save: (setting: string) => void }
  /** Files the run in the story's record of what the helpers did, where the person can read what the agent was told and did. */
  trace?: NonNullable<ChildTask['trace']>
}

export interface ImagePresenterResult {
  summary: string
  images: string[]
}

const RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: { summary: { type: 'string', description: 'A brief factual description of the images the tools generated.' } },
  required: ['summary'],
  additionalProperties: false,
}

/**
 * One-shot image presentation agent, with its tools on its own scope. Asked for a picture of a moment, it either shows an image the session
 * already has (when `reuse` is on and the picture is not asked for outright) or has a new one generated.
 */
export async function runImagePresenter(job: ImagePresenterJob): Promise<ImagePresenterResult> {
  const generated: string[] = []
  // The agent judges a candidate by looking at it when its model can; otherwise by its description.
  const lookless = looklessNearPlayer(job.story)
  const sees = job.reuse === true && job.attachments !== undefined && await canReadImages(job.parent, '', job.signal)
  const result = await runChild<{ summary: string }>({
    parent: job.parent,
    signal: job.signal,
    ...(job.reasoningEffort === undefined ? {} : { reasoningEffort: job.reasoningEffort }),
    ...(job.sampling === undefined ? {} : { sampling: job.sampling }),
    persona: promptFor(job.parent, 'roleplay/image-presenter', job.language, { reuse: job.reuse === true ? promptFor(job.parent, 'roleplay/image-reuse', job.language) : '' }),
    prompt: [
      job.reuse === true ? 'Find or create the picture for this moment of the story.' : `Create ${job.purpose === 'reference' ? 'a canonical reference image' : 'a transient story illustration'} as requested.`,
      `Request: ${job.request}`,
      `This is turn ${job.turn}, timeline node ${job.timelineNode}.`,
      ...(job.setting === undefined ? [] : [
        'The story\'s pictures have no setting yet. Set it with set_visual_setting before generating, from what the world says of itself:',
        job.setting.world,
        ...(job.setting.date === undefined ? [] : [`The story's date: ${job.setting.date}.`]),
      ]),
      ...(lookless.length === 0 ? [] : [`These have no look of their own and are drawn from their names: ${lookless.map(entry => `${entry.kind} ${entry.key} (${entry.name})`).join(', ')}. Set the look of those this picture shows with set_visual_identity before generating.`]),
    ].join('\n'),
    tools: imageTools({ root: job.root, story: job.story, service: job.service, turn: job.turn, timelineNode: job.timelineNode, generated, signal: job.signal, ...(job.reuse === true ? { library: true, sees, ...(job.attachments === undefined ? {} : { attachments: job.attachments }), ...(job.embedder === undefined ? {} : { embedder: job.embedder }) } : {}), ...(job.referenceMode === undefined ? {} : { referenceMode: job.referenceMode }), ...(job.direction === undefined ? {} : { direction: job.direction }), ...(job.workflow === undefined ? {} : { workflow: job.workflow }), ...(job.setting === undefined ? {} : { setting: { save: job.setting.save } }) }),
    result: RESULT,
    beforeSubmit: () => generated.length === 0 ? 'you have not shown or generated an image: use the appropriate tool before finishing' : undefined,
    ...(job.trace === undefined ? {} : { trace: job.trace }),
    maxCalls: 16,
  })
  return { summary: result.summary, images: [...generated] }
}
