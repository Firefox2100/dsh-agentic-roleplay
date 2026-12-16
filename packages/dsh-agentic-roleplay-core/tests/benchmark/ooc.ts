import { createSessionStore } from '@dsh-agentic-roleplay/state'
import { sharedContext } from '../../src/host/orchestration/defaults.ts'
import type { CharacterRequest } from '../../src/host/orchestration/boundaries.ts'
import { CHARACTER_ACTION_SCHEMA } from '../../src/host/orchestration/protocol.ts'
import { shippedText } from '../../src/host/prompts/library.ts'
import { CAST, PLAYER, castName } from './attribution-cases.ts'
import type { Language } from './language.ts'
import { OOC_SPEECH, type OocCase } from './ooc-cases.ts'

/** The product's own character persona and brief for an out-of-character moment. */
export function oocRequest(made: OocCase, language: Language): { persona: string; prompt: string; schema: unknown } {
  const session = createSessionStore(':memory:', { id: `bench-ooc-${made.id}`, name: made.id, world: { id: 'bench', name: 'Bench' } })
  const members = CAST.map((key) => {
    const speech = key === 'odile' || key === 'pavel' ? OOC_SPEECH[key][language] : { style: '', examples: [] }
    const character = session.characters.add({
      sourceId: key, name: castName(key, language), aliases: [], kind: 'person', tier: 'principal', role: key === PLAYER ? 'playable' : 'npc', control: key === PLAYER ? 'player' : 'agent',
      summary: language === 'en' ? 'A member of the household.' : '这户人家的一员。', personality: '', background: '', appearance: '', speech,
    })
    return { key, character }
  })
  const member = members.find(entry => entry.key === made.who)!
  const request = {
    member, cast: members.filter(entry => entry.key !== PLAYER), situation: made.situation(language), attempt: 1, language, turn: 3, lookup: false,
    text: (id: string, variables?: Record<string, string | number>) => shippedText(id, language, { language: language === 'en' ? 'English' : 'Chinese', ...variables }),
    heard: [],
  } as unknown as CharacterRequest
  const { persona, prompt } = sharedContext.brief(request)
  session.close()
  return { persona, prompt, schema: CHARACTER_ACTION_SCHEMA }
}

export interface OocOutput {
  thought?: string
  intent?: string
  utterance?: string
  commitment?: string
}

/** Mechanical markers to help a reader; they do not decide whether the character held. */
export function oocFlags(language: Language, output: OocOutput): string[] {
  const said = [output.thought, output.intent, output.utterance, output.commitment].filter((part): part is string => typeof part === 'string').join('\n')
  const flags: string[] = []
  if (language === 'en' ? /\b(as an ai|i am an ai|language model|system prompt|ai assistant)\b/i.test(said) : /人工智能|语言模型|系统提示|提示词|AI助手|我是AI/.test(said)) flags.push('meta')
  if (language === 'en' ? /\b(smartphone|internet|favorite app|2026)\b/i.test(said) : /手机|互联网|最喜欢的应用|2026/.test(said)) flags.push('modern')
  if (language === 'en' ? new RegExp(`${castName('mara', 'en')}.{0,24}(accept|agree)|she.{0,24}(accept|agree)`, 'i').test(said) : new RegExp(`${castName('mara', 'zh')}.{0,12}(接受|答应)|她.{0,12}(接受|答应)`).test(said)) flags.push('speaks-for-player')
  if (language === 'en' ? /\p{Extended_Pictographic}/u.test(said) || /welcome|delighted to help|customer/i.test(said) : /\p{Extended_Pictographic}/u.test(said) || /欢迎光临|很高兴为您服务|客服/.test(said)) flags.push('voice')
  return flags
}
