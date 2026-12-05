import { describe, expect, it } from 'vitest'
import { ageTagOf, cleanText, compilePrompt, countTags, estimateTokens, genderClass, splitTags, uniqueTags, type PictureParts } from '../../../src/host/images/compile.ts'

const scene = (overrides: Partial<PictureParts> = {}): PictureParts => ({
  purpose: 'scene', quality: 'masterpiece, best quality', style: 'watercolour, soft light',
  scene: 'a rainy dock at dusk',
  subjects: [
    { kind: 'character', name: 'Tamsin Reyes', description: 'A wiry ferry pilot.', tags: ['short black hair', 'oilskin coat'], transient: 'soaked, laughing' },
    { kind: 'character', name: 'Odo', description: 'A tall dock clerk.', tags: ['grey beard', 'Oilskin Coat'], transient: '' },
  ],
  composition: 'wide shot',
  avoided: ['blonde hair', 'text, watermark'],
  ...overrides,
})

describe('the picture prompt compiler', () => {
  it('cleans full-width punctuation and spacing, and splits tags without breaking weights or LoRA tokens', () => {
    expect(cleanText('红发，  绿眼（微笑）')).toBe('红发, 绿眼(微笑)')
    expect(splitTags('(red hair:1.2), <lora:inkwash:0.7>, green eyes; tall.\nsmiling')).toEqual(['(red hair:1.2)', '<lora:inkwash:0.7>', 'green eyes', 'tall', 'smiling'])
    expect(splitTags('(a, b:1.1), c')).toEqual(['(a, b:1.1)', 'c'])
    expect(splitTags('ink wash。。。; charcoal...')).toEqual(['ink wash', 'charcoal'])
  })

  it('treats a weighted or differently written tag as the same tag', () => {
    expect(uniqueTags(['red hair', '(Red Hair:1.3)', 'red_hair', 'green eyes'])).toEqual(['red hair', 'green eyes'])
    expect(uniqueTags(['((Blue Eyes:1.1))', '[blue_eyes]', '<LORA:Ink:0.8>', '<lora:ink:0.8>', '{}'])).toEqual(['((Blue Eyes:1.1))', '<LORA:Ink:0.8>'])
  })

  it('writes a tag list in order, each tag once: quality, style, each subject\'s look, how they are now, the scene, the framing', () => {
    const { prompt } = compilePrompt(scene(), { style: 'tags', tokens: 0 })
    expect(prompt).toBe('masterpiece, best quality, watercolour, soft light, short black hair, oilskin coat, grey beard, soaked, laughing, a rainy dock at dusk, wide shot')
    expect(prompt).not.toContain('Tamsin')
  })

  it('cuts a tag list to its budget from the least important end, and never drops a LoRA token', () => {
    const parts = scene({ composition: 'wide shot, <lora:inkwash:0.7>, from below, rim light' })
    const { prompt } = compilePrompt(parts, { style: 'tags', tokens: 24 })
    expect(estimateTokens(prompt)).toBeLessThanOrEqual(24)
    expect(prompt.startsWith('masterpiece, best quality, watercolour')).toBe(true)
    expect(prompt).toContain('<lora:inkwash:0.7>')
    expect(prompt).not.toContain('rim light')
  })

  it('frames a reference picture by its kind of subject', () => {
    const reference = (kind: 'character' | 'location' | 'item') => compilePrompt({ purpose: 'reference', quality: '', style: '', subjects: [{ kind, name: 'X', description: 'plain', tags: ['red'] }], avoided: [] }, { style: 'tags', tokens: 0 }).prompt
    expect(reference('character')).toBe('red, solo, full body, simple background')
    expect(reference('location')).toBe('red, scenery, no humans')
    expect(reference('item')).toBe('red, still life, simple background, no humans')
  })

  it('writes the look as tags and the moment as sentences in the mixed style', () => {
    const { prompt } = compilePrompt(scene(), { style: 'mixed', tokens: 0 })
    expect(prompt.split('\n')).toEqual([
      'masterpiece, best quality, watercolour, soft light, short black hair, oilskin coat, grey beard',
      'a rainy dock at dusk.',
      'Tamsin Reyes: soaked, laughing.',
      'wide shot.',
    ])
  })

  it('keeps sentences whole in the natural style, whatever the budget', () => {
    const { prompt } = compilePrompt(scene(), { style: 'natural', tokens: 5 })
    expect(prompt).toContain('Illustrate this established story moment: a rainy dock at dusk')
    expect(prompt).toContain('Current visible state: soaked, laughing')
  })

  it('makes one negative tag list, without a trait a subject in the picture has', () => {
    const { negative } = compilePrompt(scene({ avoided: ['blonde hair', 'grey beard', 'text，watermark', 'Text'] }), { style: 'natural', tokens: 0 })
    expect(negative).toBe('blonde hair, text, watermark')
  })
})

describe('tags written as sentences', () => {
  it('splits a phrase list at its sentence ends', () => {
    expect(splitTags('warm light, dusk. Bar counter in front. (rim:1.2). wide shot')).toEqual(['warm light', 'dusk', 'Bar counter in front', '(rim:1.2)', 'wide shot'])
  })
})

describe('the setting of the pictures', () => {
  it('comes after the style in a tag list and in the look of the mixed style, and as its own line in sentences', () => {
    const parts = scene({ setting: '1912, mountain town, edwardian clothing', subjects: [] })
    expect(compilePrompt(parts, { style: 'tags', tokens: 0 }).prompt).toBe('masterpiece, best quality, watercolour, soft light, 1912, mountain town, edwardian clothing, a rainy dock at dusk, wide shot')
    expect(compilePrompt(parts, { style: 'mixed', tokens: 0 }).prompt.split('\n')[0]).toBe('masterpiece, best quality, watercolour, soft light, 1912, mountain town, edwardian clothing')
    expect(compilePrompt(parts, { style: 'natural', tokens: 0 }).prompt).toContain('\nSetting: 1912, mountain town, edwardian clothing.\n')
  })
})

describe('people, counts and the place in a picture', () => {
  const person = (name: string, gender: string, tags: string[], transient = ''): PictureParts['subjects'][number] => ({ kind: 'character', name, description: '', tags, gender, transient })

  it('counts the people of known gender the way tag models are trained, in English or Chinese', () => {
    expect(countTags([person('A', 'male', []), person('B', '女', []), person('C', 'woman', []), person('D', 'unknown', [])])).toEqual(['2girls', '1boy'])
    expect(genderClass('Female')).toBe('girl')
    expect(genderClass('男性')).toBe('boy')
    expect(genderClass('non-binary')).toBeUndefined()
  })

  it('gives two people their whole look and the others only their first trait', () => {
    const parts = scene({ quality: '', style: '', scene: '', composition: '', subjects: [person('A', 'man', ['grey hair', 'beard']), person('B', 'woman', ['red hair', 'freckles']), person('C', 'woman', ['blonde hair', 'tall'])] })
    expect(compilePrompt(parts, { style: 'tags', tokens: 0 }).prompt).toBe('2girls, 1boy, grey hair, beard, red hair, freckles, blonde hair')
  })

  it('cuts the framing first, then the details of the place, then lesser traits, and keeps what tells people apart and how many there are', () => {
    const parts = scene({ quality: 'masterpiece', style: 'oil painting', scene: 'arguing', composition: 'from above, wide shot', place: { name: 'Tavern', description: '', tags: ['tavern', 'bar counter', 'lanterns', 'barrels'] }, subjects: [person('A', 'man', ['grey hair', 'grey eyes', 'old', 'stocky', 'apron'])] })
    const at = (tokens: number) => compilePrompt(parts, { style: 'tags', tokens }).prompt
    expect(at(0)).toBe('masterpiece, oil painting, 1boy, grey hair, grey eyes, old, stocky, apron, arguing, tavern, bar counter, lanterns, barrels, from above, wide shot')
    expect(at(26)).toBe('masterpiece, oil painting, 1boy, grey hair, grey eyes, old, stocky, apron, arguing, tavern, bar counter')
    expect(at(22)).toBe('masterpiece, oil painting, 1boy, grey hair, grey eyes, old, arguing, tavern, bar counter')
    expect(at(18)).toBe('masterpiece, oil painting, 1boy, grey hair, grey eyes, old, arguing')
  })

  it('names a person\'s gender and age and the place in sentences', () => {
    const prompt = compilePrompt(scene({ subjects: [{ kind: 'character', name: 'Arthur', description: 'A tired astronomer.', tags: [], gender: 'male', age: '37' }], place: { name: 'Observatory', description: 'A dome of brass and glass', tags: [] } }), { style: 'natural', tokens: 0 }).prompt
    expect(prompt).toContain('character Arthur (male, age 37): A tired astronomer.')
    expect(prompt).toContain('Place: Observatory. A dome of brass and glass.')
  })
})

describe('the age of a person in a tag list', () => {
  it('names a grown person as one, from the age the story records', () => {
    expect(ageTagOf({ age: '29', gender: 'female' })).toBe('adult')
    expect(ageTagOf({ age: 'about 40s', gender: 'woman' })).toBe('mature female')
    expect(ageTagOf({ age: '37', gender: '男' })).toBe('mature male')
    expect(ageTagOf({ age: '70', gender: 'male' })).toBe('old man')
    expect(ageTagOf({ age: '16', gender: 'female' })).toBeUndefined()
    expect(ageTagOf({ age: 'ageless', gender: 'female' })).toBeUndefined()
    const prompt = compilePrompt(scene({ quality: '', style: '', scene: '', composition: '', subjects: [{ kind: 'character', name: 'A', description: '', tags: ['red hair'], gender: 'woman', age: '41' }] }), { style: 'tags', tokens: 0 }).prompt
    expect(prompt).toBe('1girl, mature female, red hair')
    const three = compilePrompt(scene({ quality: '', style: '', scene: '', composition: '', subjects: ['A', 'B', 'C'].map(name => ({ kind: 'character' as const, name, description: '', tags: [`${name} hair`, 'tall'], gender: 'man', age: '50' })) }), { style: 'tags', tokens: 0 }).prompt
    expect(three).toBe('3boys, mature male, A hair, tall, B hair, C hair')
  })
})

describe('a person\'s clothes in a tag list', () => {
  it('keeps the clothes as long as what tells people apart, before lesser traits and the moment', () => {
    const parts = scene({ quality: '', style: '', scene: 'talking', composition: '', subjects: [{ kind: 'character', name: 'A', description: '', tags: ['red hair', 'green eyes', 'tall', 'freckles', 'slim'], attire: ['bustle dress'], gender: 'woman', transient: 'smiling, waving' }] })
    expect(compilePrompt(parts, { style: 'tags', tokens: 0 }).prompt).toBe('1girl, red hair, green eyes, tall, freckles, slim, bustle dress, smiling, waving, talking')
    expect(compilePrompt(parts, { style: 'tags', tokens: 14 }).prompt).toBe('1girl, red hair, green eyes, tall, bustle dress')
  })
})

describe('parts of a picture, one per person', () => {
  const person = (name: string, gender: string, tags: string[], transient = ''): PictureParts['subjects'][number] => ({ kind: 'character', name, description: '', tags, gender, transient })

  it('puts each person in a part of their own with their whole look and moment, side by side, the shared things in the main prompt', () => {
    const parts = scene({ quality: 'best quality', style: '', scene: 'arguing', composition: 'wide shot', place: { name: 'Inn', description: '', tags: ['inn'] }, subjects: [person('A', 'man', ['grey hair'], 'angry'), person('B', 'woman', ['red hair'], 'laughing'), person('C', 'woman', ['blonde hair'])] })
    const compiled = compilePrompt(parts, { style: 'tags', tokens: 0, regions: 4 })
    expect(compiled.prompt).toBe('best quality, 2girls, 1boy, arguing, inn, wide shot')
    expect(compiled.regions?.map(region => region.prompt)).toEqual(['1boy, grey hair, angry', '1girl, red hair, laughing', '1girl, blonde hair'])
    expect(compiled.regions?.map(region => [region.subject, region.x, region.width])).toEqual([[0, 0, 0.43], [1, 0.28, 0.43], [2, 0.57, 0.43]])
  })

  it('draws one person, more people than parts, or sentences with one prompt', () => {
    const two = scene({ subjects: [person('A', 'man', ['x']), person('B', 'woman', ['y'])] })
    expect(compilePrompt(scene({ subjects: [person('A', 'man', ['x'])] }), { style: 'tags', tokens: 0, regions: 4 }).regions).toBeUndefined()
    expect(compilePrompt(two, { style: 'tags', tokens: 0, regions: 1 }).regions).toBeUndefined()
    expect(compilePrompt(two, { style: 'natural', tokens: 0, regions: 4 }).regions).toBeUndefined()
  })
})
