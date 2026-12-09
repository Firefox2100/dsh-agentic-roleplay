import { beforeEach, describe, expect, it, vi } from 'vitest'

const portrait = vi.fn(() => Promise.resolve())
const entity = vi.fn(() => Promise.resolve())
vi.mock('../../../src/host/worlds/world-editor.ts', () => ({ generateWorldCharacterPortrait: (...args: unknown[]) => portrait(...(args as [])), generateWorldEntityImage: (...args: unknown[]) => entity(...(args as [])) }))
const { worldMusicTools } = await import('../../../src/host/authoring/music-tools.ts')

const reader = { read: () => Promise.resolve({ record: { directory: '/worlds/harbor', summary: { id: 'harbor' } }, state: {} }) } as never
const service = { name: 'images' } as never
const tool = (name: string, images: () => never | undefined = () => service) => {
  const found = worldMusicTools(reader, { jobs: () => undefined, canGenerate: () => false, images }).find(candidate => candidate.name === name)!
  return found as unknown as { execute(args: unknown, exec: unknown): Promise<unknown>; isConcurrencySafe?: () => boolean; output: { render(args: unknown, value: unknown): { text: string }[] } }
}
beforeEach(() => { portrait.mockClear(); entity.mockClear() })

describe('the picture tool of world authoring', () => {
  it('makes a character\'s portrait and a place\'s or thing\'s picture with the selected image service', async () => {
    const make = tool('generate_world_image')
    expect(await make.execute({ kind: 'character', key: 'clara' }, {})).toEqual({ action: 'made', kind: 'character', key: 'clara' })
    expect(portrait).toHaveBeenCalledWith({ id: 'harbor', directory: '/worlds/harbor' }, 'clara', service)
    expect(await make.execute({ kind: 'place', key: 'dock' }, {})).toEqual({ action: 'made', kind: 'place', key: 'dock' })
    expect(entity).toHaveBeenCalledWith({ id: 'harbor', directory: '/worlds/harbor' }, 'place', 'dock', service)
  })

  it('refuses when no image provider is selected', async () => {
    await expect(tool('generate_world_image', () => undefined).execute({ kind: 'thing', key: 'lamp' }, {})).rejects.toThrow(/no image generation provider/)
    expect(portrait).not.toHaveBeenCalled()
  })

  it('show their answers as text', () => {
    const list = tool('list_world_music')
    expect(JSON.parse(list.output.render({}, { tracks: [] })[0]!.text)).toEqual({ tracks: [] })
  })
})
