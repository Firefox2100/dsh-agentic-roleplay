import { describe, expect, it } from 'vitest'
import { artDirectionToFile, parseArtDirection, sizeFor, sizeProblem, ART_DIRECTION_DEFAULTS } from '../../src/shared/art-direction.ts'
import { DEFAULT_SETTINGS, parseSettings } from '../../src/shared/settings.ts'

describe('art direction', () => {
  it('reads a world file\'s art direction and writes it back the same way', () => {
    const problems: string[] = []
    const file = { style: 'woodcut, two colours', negative: 'photo', quality: '', portrait_size: '768x1152', steps: 20 }
    const direction = parseArtDirection(file, 'art_direction', problems)
    expect(problems).toEqual([])
    expect(direction).toEqual({ style: 'woodcut, two colours', negative: 'photo', quality: '', portraitSize: '768x1152', steps: 20 })
    expect(artDirectionToFile(direction)).toEqual(file)
  })

  it('reads the program\'s own names when the editor sends them', () => {
    const problems: string[] = []
    expect(parseArtDirection({ wideSize: '1024x576' }, 'artDirection', problems, 'program')).toEqual({ wideSize: '1024x576' })
    expect(problems).toEqual([])
  })

  it('names every unknown field and unusable value', () => {
    const problems: string[] = []
    parseArtDirection({ colour: 'red', square_size: '1002x1000', wide_size: '12x12', portrait_size: 'tall', steps: 2.5, style: 3 }, 'art_direction', problems)
    expect(problems).toEqual([
      expect.stringContaining('art_direction.colour is not part of an art direction'),
      'art_direction.style must be text of at most 1000 characters',
      'art_direction.portrait_size must be written WIDTHxHEIGHT, for example 832x1216',
      'art_direction.wide_size must have sides from 64 to 4096 pixels',
      'art_direction.square_size must have sides that are multiples of 8',
      'art_direction.steps must be a whole number from 0 to 150',
    ])
    expect(parseArtDirection('woodcut', 'art_direction', problems)).toEqual({})
    expect(problems.at(-1)).toBe('art_direction must be an object')
  })

  it('draws people upright, places and scenes wide, things square', () => {
    expect(sizeFor(ART_DIRECTION_DEFAULTS, 'portrait')).toBe('832x1216')
    expect(sizeFor(ART_DIRECTION_DEFAULTS, 'wide')).toBe('1216x832')
    expect(sizeFor(ART_DIRECTION_DEFAULTS, 'square')).toBe('1024x1024')
    expect(sizeProblem('512x768')).toBeUndefined()
  })

  it('is part of a story\'s settings, which refuse a size that cannot be used', () => {
    expect(DEFAULT_SETTINGS.images).toMatchObject({ style: '', negative: '', quality: '', portraitSize: '832x1216', steps: 0 })
    const parsed = parseSettings({ images: { wideSize: '1216x830' } })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.problems).toEqual(['"images.wideSize" must have sides that are multiples of 8'])
  })
})
