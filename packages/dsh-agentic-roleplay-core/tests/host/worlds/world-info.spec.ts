import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseWorldInfoEdit } from '../../../src/shared/world-info.ts'
import { editWorldInfo, readWorldInfo } from '../../../src/host/worlds/world-info.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function world(document: object): Promise<string> {
  const directory = join(tmpdir(), `world-info-${process.pid}-${Date.now()}-${Math.random()}`)
  roots.push(directory)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'world.json'), `${JSON.stringify(document, null, 4)}\n`)
  return directory
}

describe('the world going on while the player is away', () => {
  it('is read as off, switched on and off again by an edit that leaves the rest of the file alone, and refuses what is not true or false', async () => {
    const directory = await world({ id: 'w', name: 'W', description: 'd' })
    expect((await readWorldInfo(directory)).autonomy).toBe(false)
    expect((await editWorldInfo(directory, { autonomy: true })).autonomy).toBe(true)
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ id: 'w', name: 'W', description: 'd', autonomy: true })
    expect((await editWorldInfo(directory, { autonomy: false })).autonomy).toBe(false)
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('autonomy')
    expect(() => parseWorldInfoEdit({ autonomy: 'yes' })).toThrow(/true or false/)
  })
})

describe('the world\'s own fields', () => {
  it('carry the language the world is played in, set and cleared like any text field, and refuse what is no language tag', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour' })
    expect(await readWorldInfo(directory)).toMatchObject({ language: '' })
    expect(await editWorldInfo(directory, { language: 'ja' })).toMatchObject({ language: 'ja' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ language: 'ja' })
    await expect(editWorldInfo(directory, { language: 'japanese please' })).rejects.toThrow(/language/)
    expect(await editWorldInfo(directory, { language: '' })).toMatchObject({ language: '' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('language')
  })

  it('carry the preset the world suggests, set and cleared like any text field, and refuse a name that is no preset', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour' })
    expect(await readWorldInfo(directory)).toMatchObject({ preset: '' })
    expect(await editWorldInfo(directory, { preset: 'noir' })).toMatchObject({ preset: 'noir' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ preset: 'noir' })
    await expect(editWorldInfo(directory, { preset: 'not a name!' })).rejects.toThrow(/preset/)
    expect(await editWorldInfo(directory, { preset: '' })).toMatchObject({ preset: '' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('preset')
  })

  it('carry the world\'s art direction under the file\'s own names, and clear it as a whole', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', art_direction: { style: 'gouache', square_size: '512x512' } })
    expect(await readWorldInfo(directory)).toMatchObject({ artDirection: { style: 'gouache', squareSize: '512x512' } })
    expect(await editWorldInfo(directory, parseWorldInfoEdit({ artDirection: { negative: 'text', portraitSize: '768x1152' } }))).toMatchObject({ artDirection: { negative: 'text', portraitSize: '768x1152' } })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ art_direction: { negative: 'text', portrait_size: '768x1152' } })
    expect(() => parseWorldInfoEdit({ artDirection: { portraitSize: '32x32' } })).toThrow(/artDirection.portraitSize must have sides/)
    expect(await editWorldInfo(directory, { artDirection: {} })).toMatchObject({ artDirection: {} })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('art_direction')
  })

  it('carry the sampling the world suggests, set, replaced and cleared as a whole, and refuse values out of range or unknown', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', sampling: { master: 0.6, topP: 0.9 } })
    expect(await readWorldInfo(directory)).toMatchObject({ sampling: { master: 0.6, topP: 0.9 } })
    expect(await editWorldInfo(directory, { sampling: { characters: 1.1 } })).toMatchObject({ sampling: { characters: 1.1 } })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ sampling: { characters: 1.1 } })
    expect(() => parseWorldInfoEdit({ sampling: { master: 9, records: 1 } })).toThrow(/records is not something.*master must be a number from 0 to 2/s)
    expect(await editWorldInfo(directory, { sampling: {} })).toMatchObject({ sampling: {} })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('sampling')
  })

  it('carry the tools the world\'s agents have switched, with names this version does not know kept', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', tools: { gameMaster: { roll_dice: false, future_tool: true } } })
    expect(await readWorldInfo(directory)).toMatchObject({ tools: { gameMaster: { roll_dice: false, future_tool: true } } })
    expect(await editWorldInfo(directory, { tools: { gameMaster: { roll_check: false } } })).toMatchObject({ tools: { gameMaster: { roll_check: false } } })
    expect(await editWorldInfo(directory, { tools: {} })).toMatchObject({ tools: {} })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('tools')
    expect(() => parseWorldInfoEdit({ tools: { gameMaster: { roll_dice: 1 } } })).toThrow(/true or false/)
    expect(parseWorldInfoEdit({ tools: { gameMaster: { roll_dice: false } } })).toEqual({ tools: { gameMaster: { roll_dice: false } } })
  })

  it('are read, and changed without touching anything else in the file', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', description: 'Old.', metadata: { tags: ['a'], extra: 1 }, cover_media_id: 'cover', opening_message: 'It begins.', unknown: { keep: true } })
    expect(await readWorldInfo(directory)).toMatchObject({ name: 'Harbour', tags: ['a'], opening: 'It begins.', rules: [] })
    const info = await editWorldInfo(directory, { description: 'New.', tags: ['b', 'c'], rules: ['There is no magic.'], authorName: 'Someone', authorUrl: 'https://example.test', timeZone: 'Europe/London', startingTime: '1912-04-14T23:40:00', opening: '' })
    expect(info).toMatchObject({ description: 'New.', tags: ['b', 'c'], rules: ['There is no magic.'], authorName: 'Someone', opening: '' })
    const written = JSON.parse(await readFile(join(directory, 'world.json'), 'utf8')) as Record<string, unknown>
    expect(written).toMatchObject({ id: 'w1', cover_media_id: 'cover', unknown: { keep: true }, metadata: { tags: ['b', 'c'], extra: 1 }, author: { name: 'Someone', url: 'https://example.test' }, time_zone: 'Europe/London' })
    expect(written).not.toHaveProperty('opening_message')
    expect(await readFile(join(directory, 'world.json'), 'utf8')).toContain('\n    "name"')
  })

  it('are refused when the world would no longer be readable, and nothing is written', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour' })
    const before = await readFile(join(directory, 'world.json'), 'utf8')
    await expect(editWorldInfo(directory, { timeZone: 'Nowhere/Land' })).rejects.toThrow(/time zone/)
    await expect(editWorldInfo(directory, { rules: Array.from({ length: 31 }, (_, n) => `rule ${n}`) })).rejects.toThrow(/more than 30 rules/)
    expect(await readFile(join(directory, 'world.json'), 'utf8')).toBe(before)
  })

  it('carry the author\'s version label, which can be changed and cleared', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', version: '1.0' })
    expect(await readWorldInfo(directory)).toMatchObject({ version: '1.0' })
    expect(await editWorldInfo(directory, { version: '1.1' })).toMatchObject({ version: '1.1' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ version: '1.1' })
    expect(await editWorldInfo(directory, { version: '' })).toMatchObject({ version: '' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('version')
    expect(() => parseWorldInfoEdit({ version: 'x'.repeat(41) })).toThrow(/version is longer than 40/)
    await expect(editWorldInfo(await world({ id: 'w2', name: 'Bay', version: 'y'.repeat(41) }), { description: 'x' })).rejects.toThrow(/version/)
  })

  it('read an opening with lines spoken by characters, and change it as parts or as plain text', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', opening_message: [{ type: 'narration', text: 'Fog.' }, { type: 'utterance', character: 'mira', text: 'Hello.' }] })
    const info = await readWorldInfo(directory)
    expect(info.openingParts).toEqual([{ type: 'narration', text: 'Fog.' }, { type: 'utterance', character: 'mira', text: 'Hello.' }])
    expect(info.opening).toBe('Fog.\n\nHello.')
    expect(await editWorldInfo(directory, { description: 'Fine.' })).toMatchObject({ description: 'Fine.', openingParts: info.openingParts })
    const changed = await editWorldInfo(directory, { openingParts: [{ type: 'utterance', character: 'mira', text: 'Go.' }, { type: 'narration', text: 'She leaves.' }] })
    expect(changed.openingParts).toHaveLength(2)
    const plain = await editWorldInfo(directory, { opening: 'Fog and a bell.' })
    expect(plain.openingParts).toBeUndefined()
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8')).opening_message).toBe('Fog and a bell.')
  })

  it('keep alternate openings as parts or as plain text, each as it was given', async () => {
    const edit = parseWorldInfoEdit({ alternateOpenings: [{ title: 'Quarrel', parts: [{ type: 'utterance', character: 'mira', text: 'Out of my way.' }, { type: 'narration', text: 'She shoves past.' }] }, { title: 'Dawn', text: 'Gulls cry.' }] })
    const directory = await world({ id: 'w1', name: 'Harbour' })
    const info = await editWorldInfo(directory, edit)
    expect(info.alternateOpenings[0]).toMatchObject({ title: 'Quarrel', text: 'Out of my way.\n\nShe shoves past.', parts: [{ type: 'utterance' }, { type: 'narration' }] })
    expect(info.alternateOpenings[1]).toEqual({ title: 'Dawn', text: 'Gulls cry.' })
    const file = JSON.parse(await readFile(join(directory, 'world.json'), 'utf8')).alternate_openings
    expect(file[0]).not.toHaveProperty('text')
    expect(file[1]).not.toHaveProperty('parts')
    expect(() => parseWorldInfoEdit({ alternateOpenings: [{ text: 'a', parts: [] }] })).toThrow(/not both/)
    expect(() => parseWorldInfoEdit({ opening: 'a', openingParts: [] })).toThrow(/not both/)
    expect(() => parseWorldInfoEdit({ openingParts: [{ type: 'utterance', text: 'x' }] })).toThrow(/character is needed/)
  })

  it('ask start questions that are read, written in the file\'s own spelling and removed again', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', alternate_openings: [{ title: 'Dawn', text: 'Gulls cry.' }] })
    expect((await readWorldInfo(directory)).startQuestions).toEqual([])
    const questions = parseWorldInfoEdit({ startQuestions: [{ id: 'tone', text: 'How grim?', options: [
      { id: 'soft', label: 'Gentle', effect: { rules: ['No cruelty.'], clockMode: 'simulated' } },
      { id: 'dawn', label: 'At dawn', description: 'Start early', effect: { opening: 0, startingTime: '1887-10-05T07:00:00', plots: { feud: 'available' } } },
    ] }] }).startQuestions!
    const info = await editWorldInfo(directory, { startQuestions: questions })
    expect(info.startQuestions[0]!.options[1]).toMatchObject({ id: 'dawn', description: 'Start early', effect: { opening: 0, startingTime: '1887-10-05T07:00:00', plots: { feud: 'available' } } })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8')).start_questions[0].options[0]).toEqual({ id: 'soft', label: 'Gentle', effect: { rules: ['No cruelty.'], clock_mode: 'simulated' } })
    await expect(editWorldInfo(directory, { startQuestions: [{ id: 'q', text: 'Where?', options: [{ id: 'a', label: 'A', effect: { opening: 5 } }, { id: 'b', label: 'B', effect: {} }] }] })).rejects.toThrow(/alternate openings/)
    await editWorldInfo(directory, { startQuestions: [] })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('start_questions')
  })

  it('refuse start questions of the wrong shape before anything is written', () => {
    expect(() => parseWorldInfoEdit({ startQuestions: 'tone' })).toThrow(/list/)
    expect(() => parseWorldInfoEdit({ startQuestions: [{ id: 'q', text: 'Q', options: [{ id: 'a' }] }] })).toThrow(/answer needs/)
  })

  it('offer other openings that are read, replaced, and removed again', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', alternate_openings: [{ title: 'Dawn', text: 'Gulls cry.' }], unknown: 1 })
    expect((await readWorldInfo(directory)).alternateOpenings).toEqual([{ title: 'Dawn', text: 'Gulls cry.' }])
    const info = await editWorldInfo(directory, { alternateOpenings: [{ title: '', text: 'A bell rings over the quay.' }, { title: 'Night', text: 'Lamps gutter.' }] })
    expect(info.alternateOpenings.map(entry => entry.title)).toEqual(['A bell rings over the quay.', 'Night'])
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ unknown: 1, alternate_openings: [{ title: 'A bell rings over the quay.', text: 'A bell rings over the quay.' }, { title: 'Night', text: 'Lamps gutter.' }] })
    await editWorldInfo(directory, { alternateOpenings: [] })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('alternate_openings')
  })

  it('can be for one character, read, kept through an edit, and cleared by leaving the character out', async () => {
    const directory = await world({ id: 'w1', name: 'Harbour', alternate_openings: [{ title: 'Dawn', text: 'Gulls cry.', character: 'mira' }] })
    expect((await readWorldInfo(directory)).alternateOpenings).toEqual([{ title: 'Dawn', text: 'Gulls cry.', character: 'mira' }])
    expect(parseWorldInfoEdit({ alternateOpenings: [{ title: 'T', text: 'x', character: ' mira ' }, { text: 'y', character: ' ' }] })).toEqual({ alternateOpenings: [{ title: 'T', text: 'x', character: 'mira' }, { title: '', text: 'y' }] })
    await editWorldInfo(directory, { alternateOpenings: [{ title: 'Dawn', text: 'Gulls cry.' }] })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8')).alternate_openings).toEqual([{ title: 'Dawn', text: 'Gulls cry.' }])
  })

  it('come from the browser checked', () => {
    expect(parseWorldInfoEdit({ alternateOpenings: [{ title: ' T ', text: ' x ' }, { text: '  ' }] })).toEqual({ alternateOpenings: [{ title: 'T', text: 'x' }] })
    expect(() => parseWorldInfoEdit({ alternateOpenings: [{ title: 1, text: 'x' }] })).toThrow(/must be text/)
    expect(() => parseWorldInfoEdit({ alternateOpenings: [{ text: 'x'.repeat(20_001) }] })).toThrow(/longer than/)
    expect(parseWorldInfoEdit({ name: ' X ', tags: [' a ', ''] })).toEqual({ name: 'X', tags: ['a'] })
    expect(() => parseWorldInfoEdit({ name: '', nope: 1, rules: 'x' })).toThrow(/needs a name/)
  })
})

describe('pictures in an opening', () => {
  it('are read as parts, written back with the rest of the opening, and refused when the path leaves the copied folders', async () => {
    const directory = await world({ id: 'w', name: 'W', opening_message: [{ type: 'narration', text: 'Fog.' }, { type: 'image', path: 'library/dock.png' }] })
    const info = await readWorldInfo(directory)
    expect(info.openingParts).toEqual([{ type: 'narration', text: 'Fog.' }, { type: 'image', path: 'library/dock.png' }])
    expect(info.opening).toBe('Fog.')
    const edited = await editWorldInfo(directory, { openingParts: [{ type: 'image', path: 'library/gate.png' }, { type: 'narration', text: 'Rain.' }] })
    expect(edited.openingParts).toEqual([{ type: 'image', path: 'library/gate.png' }, { type: 'narration', text: 'Rain.' }])
    expect(() => parseWorldInfoEdit({ openingParts: [{ type: 'image', path: '../x.png' }] })).toThrow(/must name a picture of the library/)
    expect(parseWorldInfoEdit({ alternateOpenings: [{ title: 'A', parts: [{ type: 'image', path: 'library/a.png' }, { type: 'narration', text: 'Hi.' }] }] })).toMatchObject({ alternateOpenings: [{ parts: [{ type: 'image', path: 'library/a.png' }, { type: 'narration', text: 'Hi.' }] }] })
  })
})

describe('the world\'s music direction', () => {
  it('is read as not chosen, written as the world file names it, left out again when off, and refuses what it does not know', async () => {
    const directory = await world({ id: 'w', name: 'W', description: 'd' })
    expect((await readWorldInfo(directory)).musicDirection).toEqual({})
    const edited = await editWorldInfo(directory, { musicDirection: { mode: 'mixed', style: 'lute and fiddle', avoid: 'drums' } })
    expect(edited.musicDirection).toEqual({ mode: 'mixed', style: 'lute and fiddle', avoid: 'drums' })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ id: 'w', music_direction: { mode: 'mixed', style: 'lute and fiddle', avoid: 'drums' } })
    await editWorldInfo(directory, { musicDirection: { mode: 'off', style: '', avoid: '' } })
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('music_direction')
    expect(() => parseWorldInfoEdit({ musicDirection: { mode: 'loud' } })).toThrow(/one of off, authored, generated, mixed/)
    expect(parseWorldInfoEdit({ musicDirection: { mode: 'mixed' } })).toEqual({ musicDirection: { mode: 'mixed' } })
    expect(() => parseWorldInfoEdit({ musicDirection: { tempo: 3 } })).toThrow(/not part of a music direction/)
  })

  it('refuses a world file whose music direction is wrong, naming the field', async () => {
    const { parseWorldFile } = await import('../../../src/host/worlds/world-file.ts')
    const result = parseWorldFile(JSON.stringify({ id: 'w', name: 'W', music_direction: { mode: 'loud' } }))
    expect(result.ok).toBe(false)
  })
})
