import { describe, expect, it } from 'vitest'
import { BACKGROUND_CHECK, submitGate, withoutRepeat } from '../../../src/host/orchestration/character-runner.ts'

const answer = { thought: 'Hm.', intent: 'I nod.', utterance: 'Yes.' }

describe('the check before a character answers', () => {
  it('refuses the first answer of a character with background to read, once, and then lets it through', () => {
    const gate = submitGate('en', true)
    expect(gate(answer)).toBe(BACKGROUND_CHECK)
    expect(gate(answer)).toBeUndefined()
    expect(gate(answer)).toBeUndefined()
  })

  it('does not ask a character that has no background to read', () => {
    expect(submitGate('en', false)(answer)).toBeUndefined()
  })

  it('keeps the other checks after the question: the answer is still refused in the wrong language', () => {
    const gate = submitGate('zh', true)
    gate(answer)
    expect(gate({ thought: 'He is testing me, I will answer plainly.', intent: 'I look at him calmly and answer.', utterance: 'I am good at first aid and other practical things.' })).toContain('Chinese')
  })
})

describe('a character that repeats its own words', () => {
  const answer = (utterance: string) => ({ intent: 'greets', utterance, commitment: 'low' })

  it('is told once that it said exactly this before, in the chat\'s language, and then let be', () => {
    const gate = submitGate('en', false, ['Evening. You are out late.'])
    expect(gate(answer('Evening.  You are out late. '))).toContain('you already said exactly this earlier in the story: "Evening.  You are out late. "')
    expect(gate(answer('Evening. You are out late.'))).toBeUndefined()
    expect(submitGate('zh', false, ['晚上好。'])(answer('晚上好。'))).toContain('一字不差')
  })

  it('may say new words, or nothing', () => {
    const gate = submitGate('en', false, ['Evening.'])
    expect(gate(answer('Still up, then?'))).toBeUndefined()
    expect(gate({ intent: 'listens', commitment: 'low' })).toBeUndefined()
  })
})

describe('a line a character already said', () => {
  const said = ['We shall keep the matter quiet until the bell rings.']

  it('is dropped, and only the line: the intent and the commitment stand', () => {
    const action = { intent: 'He glances at the door.', utterance: '"We shall keep the matter quiet until the bell rings."', commitment: 'low' as const }
    expect(withoutRepeat({ ...action, utterance: 'We shall keep the matter quiet until the bell rings.' }, said)).toEqual({ intent: 'He glances at the door.', commitment: 'low' })
  })

  it('is kept when it is new, and a character with nothing said before is never touched', () => {
    const action = { intent: 'He nods.', utterance: 'Understood.', commitment: 'low' as const }
    expect(withoutRepeat(action, said)).toBe(action)
    expect(withoutRepeat(action, [])).toBe(action)
    const silent = { intent: 'He waits.', commitment: 'low' as const }
    expect(withoutRepeat(silent, said)).toEqual({ intent: 'He waits.', commitment: 'low' })
  })
})
