import { languageOf, translator } from 'dsh-roleplay-model'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createCharacterTools } from '@dsh-agentic-roleplay/state'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { toolEnabled } from '../../shared/tools.ts'
import { MAX_ASIDE_HISTORY, MAX_ASIDE_REPLY, MAX_ASIDE_SAY, type AsideRequest, type AsideStatus } from '../../shared/aside.ts'
import { estimateAnswer } from '../agents/budget.ts'
import { childModel, childSampling, runChild } from '../agents/child.ts'
import type { Boundaries, TurnStore } from './boundaries.ts'
import { AsideRefusedError } from '../sessions/errors.ts'
import { describe } from './defaults.ts'
import { questionRequest } from './question-request.ts'
import { wrongLanguage } from '../translate/language.ts'

export interface AsideDeps {
  stores: (chat: string) => TurnStore | undefined
  boundaries: () => Boundaries
  agentOf: (chat: string) => Agent | undefined
}

const SCHEMA: ObjectJsonSchema = {
  type: 'object',
  properties: { reply: { type: 'string', description: 'What the character says to the player, in its own voice, a few sentences at most.' } },
  required: ['reply'],
  additionalProperties: false,
}

/**
 * One reply of a character to the player outside the story. Nothing of it is recorded: the story is read and never written, the helper's stored session is removed
 * when it ends, and the conversation so far is whatever the caller sends. With `story` awareness the character speaks from what the player's character could know plus
 * its public sheet; with `full` from its own knowledge.
 * @throws {AsideRefusedError} when the story does not allow it, the character is not one that can be spoken to, or the input is too long.
 */
export async function askAside(deps: AsideDeps, chat: string, asked: AsideRequest, signal: AbortSignal): Promise<string> {
  const store = deps.stores(chat)
  const parent = deps.agentOf(chat)
  if (store === undefined || parent === undefined) throw new AsideRefusedError('this story is not loaded')
  const settings = store.settings()
  if (!settings.aside.enabled) throw new AsideRefusedError('talking with characters outside the story is switched off for this story')
  const say = asked.say.trim()
  if (say === '' || say.length > MAX_ASIDE_SAY) throw new AsideRefusedError(`say something of at most ${MAX_ASIDE_SAY} characters`)
  const member = store.cast().find(candidate => candidate.key === asked.character)
  if (member === undefined || member.character.control === 'player') throw new AsideRefusedError('that is not a character the player can talk with')
  const full = settings.aside.awareness === 'full'
  const turn = store.story.metadata.get().turns
  const request = await questionRequest(deps.boundaries(), store, { chat, turn }, say, signal, full ? member.key : undefined)
  const brief = deps.boundaries().characterContext.brief(request)
  const { character } = member
  const publicSheet = [character.name, ...(character.aliases.length === 0 ? [] : [`(${character.aliases.join(', ')})`])].join(' ') + [character.summary, character.appearance, character.speech.style].filter(text => text.trim() !== '').map(text => `\n${text.trim()}`).join('')
  const lines = asked.history.slice(-MAX_ASIDE_HISTORY).map(line => `${line.from === 'player' ? 'Player' : character.name}: ${line.text.slice(0, MAX_ASIDE_REPLY)}`)
  // What the character knows beyond its sheet (its memories, its background, the people and places it knows) is read with the same look-ups it has in the story, and only at full awareness
  const tools = !full || !settings.memory.lookup ? [] : createCharacterTools(() => ({ session: store.story, turn, policy: settings.memory, queryVector: store.queryVector }), character.id).filter(tool => toolEnabled(settings.tools, 'characters', tool.name))
  const tr = translator(languageOf(settings.prompts.language))
  const ask = async (refused?: string): Promise<string> => (await runChild<{ reply: string }>({
    parent, signal, transient: true, structured: true, reasoningEffort: settings.reasoning.children,
    sampling: childSampling(settings, 'characters', estimateAnswer([MAX_ASIDE_REPLY], settings.prompts.language)),
    ...childModel(settings, 'characters'),
    persona: full
      ? `${request.text('roleplay/aside-full', { name: character.name })}\n\n${describe(character, translator(languageOf(request.language ?? 'en')))}`
      : `${request.text('roleplay/aside-story', { name: character.name })}\n\n${publicSheet}`,
    prompt: [brief.prompt, ...(lines.length === 0 ? [] : [lines.join('\n')]), `Player: ${say}`, ...(refused === undefined ? [] : [tr('Your first reply was sent back: {reason}. Answer again.', { reason: refused })])].join('\n\n'),
    tools, maxCalls: tools.length === 0 ? 3 : 8, result: SCHEMA,
  })).reply.trim()
  // Asked once more in the story's language, as a story turn is; the second answer stands, because the player is waiting for one
  const first = await ask()
  const wrong = wrongLanguage(settings.prompts.language, { reply: first }, { strays: true })
  const reply = wrong === undefined ? first : await ask(wrong)
  if (reply === '') throw new Error('the character had nothing to say')
  return reply.length > MAX_ASIDE_REPLY ? `${reply.slice(0, MAX_ASIDE_REPLY - 1)}…` : reply
}

/** Whether the story allows it, and the people the player's character knows: a person it has no knowledge of is not offered, so the list gives nothing away. */
export function asideStatus(deps: Pick<AsideDeps, 'stores'>, chat: string): AsideStatus | undefined {
  const store = deps.stores(chat)
  if (store === undefined) return undefined
  const { aside } = store.settings()
  const cast = store.cast()
  const player = cast.find(member => member.character.control === 'player')
  const known = player === undefined || !aside.enabled ? [] : cast.filter(member => member.character.control === 'agent' && member.character.kind === 'person' && store.story.relationships.get(player.character.id, member.character.id) !== undefined)
  return { enabled: aside.enabled, awareness: aside.awareness, characters: known.map(member => ({ key: member.key, name: member.character.name })) }
}
