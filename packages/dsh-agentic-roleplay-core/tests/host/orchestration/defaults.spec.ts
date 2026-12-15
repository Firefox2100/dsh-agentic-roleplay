import { describe, expect, it } from 'vitest'
import { translator } from 'dsh-roleplay-model'
import { describe as describeCharacter } from '../../../src/host/orchestration/defaults.ts'
import { member } from './fixtures.ts'

describe('the character description', () => {
  it('shows the lines the character says, after how they speak', () => {
    const character = member('clara', 'Clara').character
    const text = describeCharacter({ ...character, speech: { style: 'Speaks plainly.', examples: ['Evening.', '  What will it be?  '] } }, translator('en'))
    expect(text).toContain('How you speak: Speaks plainly.\n- Evening.\n- What will it be?')
  })

  it('leaves out empty examples and the voice section when there is nothing to say', () => {
    const character = member('clara', 'Clara').character
    expect(describeCharacter({ ...character, speech: { style: '  ', examples: ['  ', ''] } }, translator('en'))).not.toContain('How you speak')
  })
})
