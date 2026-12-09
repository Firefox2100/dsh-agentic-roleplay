import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrackView } from '../../../src/shared/music.ts'

const run = vi.fn()
vi.mock('../../../src/host/agents/child.ts', () => ({ runChild: (job: unknown) => run(job) }))
vi.mock('../../../src/host/prompts/access.ts', () => ({ promptFor: (_agent: unknown, id: string, language: string) => `${id}/${language}` }))
const { directMusic } = await import('../../../src/host/music/director.ts')

const piece = (id: string, mood: string): MusicTrackView => ({ id, title: id, mood, description: '', file: `${id}.mp3`, mediaType: 'audio/mpeg', seconds: 60, origin: 'generated', loop: true, createdAt: 'now', source: 'story' })
const job = { parent: {} as never, signal: new AbortController().signal, language: 'en', scene: 'The door opens.', place: '', time: '', pieces: [piece('a', 'calm'), piece('b', 'tense')], canMake: true }

beforeEach(() => { run.mockReset() })

describe('asking the director', () => {
  it('runs a helper with no tools of its own on the shipped prompt and gives back what its answer chooses', async () => {
    run.mockResolvedValue({ reason: 'r', action: 'switch', feeling: 'tense', piece: 'b' })
    const choice = await directMusic({ ...job, current: { id: 'a', mood: 'calm' } })
    expect(choice).toMatchObject({ action: 'switch', piece: { id: 'b' } })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ persona: 'roleplay/music-director/en', maxCalls: 2, unenforced: ['feeling'], prompt: expect.stringContaining('The door opens.') }))
    expect(run.mock.calls[0]![0]).not.toHaveProperty('reasoningEffort')
    expect(run.mock.calls[0]![0]).not.toHaveProperty('sampling')
  })

  it('hands on the thinking level and the sampling it was given', async () => {
    run.mockResolvedValue({ reason: 'r', action: 'keep', feeling: 'calm' })
    expect(await directMusic({ ...job, reasoningEffort: 'low', sampling: { temperature: 0.2 } as never })).toEqual({ action: 'keep' })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ reasoningEffort: 'low', sampling: { temperature: 0.2 } }))
  })
})
