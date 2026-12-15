import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listFiles, shippedLanguages, shippedPromptsDirectory } from '../../../src/host/prompts/library.ts'

/**
 * A rule that has to be in every prompt of a kind is checked in each shipped language: the prompts that carry it say so, and every other prompt is named with the reason it need not.
 * A prompt added later is in neither list, and the test fails until someone decides.
 */
interface Rule {
  name: string
  /** How each language says it. */
  says: Record<string, RegExp>
  carriers: readonly string[]
  /** Why each of the others need not. */
  exempt: Record<string, string>
}

const FRAGMENT = 'a part of another prompt or a notice, not an agent of its own'
const FRAGMENTS = ['record-keeper-claims', 'record-keeper-links', 'ask-question', 'character-decide', 'character-lookup', 'character-style', 'dice', 'director-note', 'dream', 'input-refused', 'ooc-command', 'ooc-empty', 'appeal', 'appeal-limit', 'persona', 'pins', 'plan', 'plot-hint', 'preview', 'rules', 'standing', 'style']
const CHRONICLE = 'the instruction of the chronicler, which carries the rule in its own prompt'
const TRACKED = 'answers about what a turn established with true or false, or with a value: it writes no prose'
const ANSWERED = 'a question for the decision model, which answers with a probability: nothing is written'

const exemptions = (...extra: [string, string][]): Record<string, string> => ({ ...Object.fromEntries(FRAGMENTS.map(id => [id, FRAGMENT])), ...Object.fromEntries(extra) })

const RULES: Rule[] = [
  {
    name: 'works only from what it was given, and adds nothing',
    says: {
      en: /only what (you are|is|the text)|use only what|never use anything|supported by the material|work only from|never (add|a fact)|do not invent|never make up|do not add facts/i,
      zh: /只根据|只依据|只使用|只用|只知道所给|仅凭|只凭|绝不使用其他|绝不添加|不要添加|不要编造|绝不编造|凭空/,
    },
    carriers: ['chapter-recap', 'gate-ledger', 'claims-pass', 'ask-answerer', 'aside-story', 'aside-full', 'character-rules', 'check-hook', 'check-lore', 'check-rule', 'chronicler', 'decide-instruction', 'decide-opening', 'decide-errand', 'decide-irrelevant', 'decide-message', 'decide-reflection', 'decide-trigger', 'faction-strategist', 'gate-agency', 'gate-refusal', 'gate-repeat', 'game-master', 'gate-secret', 'gate-situation', 'image-worth', 'music-director', 'plot-author', 'planner', 'record-keeper', 'reflection', 'reflection-check', 'suggester', 'trigger-judge'],
    exempt: exemptions(['decide-variable', ANSWERED], ['decide-reuse', ANSWERED], ['track-variables', TRACKED], ['track-values', TRACKED], ['chronicle-chapter', CHRONICLE], ['chronicle-condense', CHRONICLE], ['chronicle-digest', CHRONICLE], ['image-interpreter', 'an image prompt, covered in its own rule on what it sees'], ['image-presenter', 'an image prompt, covered in its own rule'], ['image-reuse', 'an image prompt, covered in its own rule']),
  },
  {
    name: 'writes in the language of the chat\'s prompts',
    says: { en: /\$\{language\}/, zh: /\$\{language\}/ },
    carriers: ['aside-story', 'aside-full', 'chapter-recap', 'claims-pass', 'chronicler', 'character-rules', 'game-master', 'music-director', 'planner', 'reflection', 'reflection-check', 'suggester'],
    exempt: exemptions(['decide-variable', ANSWERED], ['decide-reuse', ANSWERED], ['track-variables', TRACKED], ['track-values', TRACKED], ['decide-instruction', ANSWERED], ['decide-opening', ANSWERED], ['decide-irrelevant', ANSWERED], ['decide-message', ANSWERED], ['decide-errand', ANSWERED], ['decide-trigger', ANSWERED], ['decide-reflection', ANSWERED], ['gate-agency', ANSWERED], ['gate-ledger', ANSWERED], ['gate-situation', ANSWERED], ['gate-refusal', ANSWERED], ['gate-repeat', ANSWERED], ['gate-secret', ANSWERED], ['check-rule', ANSWERED], ['check-hook', ANSWERED], ['check-lore', ANSWERED], ['ask-answerer', 'answers in plain words; its language follows the chat'], ['faction-strategist', 'its text is a decision the engine records, written from what it is shown'], ['plot-author', 'its text is a scaffold the game master reads'], ['record-keeper', 'the records follow the language of the rounds it reads'], ['trigger-judge', 'a verdict with a short reason'], ['chronicle-chapter', CHRONICLE], ['chronicle-condense', CHRONICLE], ['chronicle-digest', CHRONICLE], ['image-interpreter', 'an image prompt'], ['image-presenter', 'an image prompt'], ['image-worth', ANSWERED], ['image-reuse', 'an image prompt']),
  },
]

const root = shippedPromptsDirectory()
const idsOf = (language: string): string[] => listFiles(join(root, language, 'roleplay')).map(file => file.replace(/\.md$/, ''))
const textOf = (language: string, id: string): string => readFileSync(join(root, language, 'roleplay', `${id}.md`), 'utf8')

describe('rules that prompts of a kind have to carry', () => {
  for (const rule of RULES) {
    describe(rule.name, () => {
      for (const language of Object.keys(rule.says).filter(language => shippedLanguages(root).includes(language))) {
        it(`is carried by the prompts that must, and every other prompt is named as exempt (${language})`, () => {
          const marker = rule.says[language]
          expect(marker, `no wording of the rule for ${language}`).toBeDefined()
          const ids = idsOf(language)
          const missing = rule.carriers.filter(id => !marker!.test(textOf(language, id)))
          expect(missing, `prompts that no longer carry the rule in ${language}`).toEqual([])
          const undecided = ids.filter(id => !rule.carriers.includes(id) && rule.exempt[id] === undefined)
          expect(undecided, 'prompts that neither carry the rule nor say why they need not').toEqual([])
          const stale = [...rule.carriers, ...Object.keys(rule.exempt)].filter(id => !ids.includes(id))
          expect(stale, 'prompts named in the test that are not shipped').toEqual([])
        })
      }
    })
  }
})
