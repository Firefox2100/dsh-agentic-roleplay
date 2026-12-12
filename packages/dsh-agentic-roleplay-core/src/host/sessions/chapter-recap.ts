import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { sessionFolder, type RoleplayState } from '@dsh-agentic-roleplay/state'
import { chatSessionId } from '../../shared/chat.ts'
import { estimateAnswer } from '../agents/budget.ts'
import { childSampling, runChild } from '../agents/child.ts'
import { promptFor } from '../prompts/access.ts'
import { AgentUnavailableError } from './errors.ts'
import { check, languageAndZone, previouslyOf } from './chapter.ts'
import { readSettings } from './settings.ts'

/** The longest recap the model may write, in characters. */
export const MAX_RECAP = 1600

const RESULT: ObjectJsonSchema = {
  type: 'object',
  properties: { recap: { type: 'string', description: 'The recap, one to three paragraphs.' } },
  required: ['recap'],
  additionalProperties: false,
}

export interface RecapDeps {
  state: Pick<RoleplayState, 'openSession'>
  sessionsDir: () => string
  /** Makes sure the story's chat is loaded, so that a helper can work for it. */
  ensure: (id: string) => Promise<unknown>
  agentOf: (chat: string) => Agent | undefined
}

/**
 * "Previously" written as a short recap by a model, from the same lines the plain one tells and nothing else: what the player's character took in and the
 * matters it knows are open. A story with nothing of that kind gets the plain text. The time is added as written, not left to the model.
 * @throws {AgentUnavailableError} when the story's chat cannot be loaded for the helper.
 */
export async function recapChapter(deps: RecapDeps, id: string, signal: AbortSignal): Promise<{ text: string }> {
  const directory = check(deps, id)
  const { language, zone } = languageAndZone(sessionFolder(directory, id))
  const made = previouslyOf(deps.state.openSession(directory, id), language, zone)
  if (made.lines.length === 0) return { text: made.text }
  await deps.ensure(id)
  const parent = deps.agentOf(chatSessionId(id))
  if (parent === undefined) throw new AgentUnavailableError('the recap cannot be written: the chat of the story is not running')
  const settings = readSettings(sessionFolder(directory, id))
  const result = await runChild<{ recap: string }>({
    parent, signal, reasoningEffort: settings.reasoning.children,
    sampling: childSampling(settings, 'records', estimateAnswer([MAX_RECAP], settings.prompts.language), 'foreground'),
    persona: promptFor(parent, 'roleplay/chapter-recap', settings.prompts.language),
    prompt: made.lines.map(line => `- ${line}`).join('\n'),
    result: RESULT,
    structured: true,
    beforeSubmit: value => {
      const text = (value as { recap: string }).recap.trim()
      if (text === '') return 'the recap is empty'
      return text.length > MAX_RECAP ? `the recap is ${text.length} characters; keep it under ${MAX_RECAP}` : undefined
    },
    maxCalls: 3,
  })
  return { text: [result.recap.trim(), ...made.time === undefined ? [] : ['', made.time]].join('\n') }
}
