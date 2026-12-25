import { describe, expect, it, vi } from 'vitest'
import { generateCoverPicture, transientPrompt } from '../../../src/host/images/generator.ts'

const subject = (name: string, tags: string[], negativeTags: string[]) => ({
  kind: 'character' as const, name, transient: '', identity: { description: `${name} looks like themselves.`, tags, negativeTags },
}) as never

describe('world cover generation', () => {
  it('uses the world direction and returns the provider picture', async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const generate = vi.fn(async (_prompt: string, _options: unknown) => ({ model: 'test', images: [{ mediaType: 'image/png', data: new Blob([png]) }] }))
    const service = { provider: 'test', generate } as never
    const signal = new AbortController().signal
    expect(await generateCoverPicture(service, 'A lighthouse at dawn', { direction: { style: 'watercolor' } }, signal)).toEqual(png)
    expect(generate).toHaveBeenCalledOnce()
    expect(generate.mock.calls[0]?.[0]).toContain('lighthouse')
    expect(generate.mock.calls[0]?.[1]).toMatchObject({ signal })
  })

  it('rejects empty or oversized descriptions before calling the provider', async () => {
    const generate = vi.fn()
    for (const description of ['', ' '.repeat(4), 'x'.repeat(4001)]) {
      await expect(generateCoverPicture({ generate } as never, description, {})).rejects.toThrow(/cover description/)
    }
    expect(generate).not.toHaveBeenCalled()
  })
})

describe('the prompt of a scene image', () => {
  it('avoids what a subject must not look like, once', () => {
    const prompt = transientPrompt({ scene: 'A quiet bar.', subjects: [subject('Ann', ['tall'], ['bald', 'hat']), subject('Ben', ['short'], ['hat'])] })
    expect(prompt).toContain('Avoid: bald, hat.')
  })

  it('does not avoid a trait another subject of the same picture has', () => {
    const prompt = transientPrompt({ scene: 'A quiet bar.', subjects: [subject('Ann', ['welcoming smile', 'Barmaid'], ['sharp features']), subject('Ben', ['reserved'], ['Welcoming Smile', 'barmaid', 'scar'])] })
    expect(prompt).toContain('Avoid: sharp features, scar.')
    expect(prompt).not.toMatch(/Avoid:.*smile/i)
  })

  it('says nothing about avoiding when nothing is left to avoid', () => {
    expect(transientPrompt({ scene: 'A quiet bar.', subjects: [subject('Ann', ['red hair'], []), subject('Ben', ['smile'], ['red hair'])] })).not.toContain('Avoid')
  })
})
