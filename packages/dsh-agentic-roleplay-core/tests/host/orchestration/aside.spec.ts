import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildTask } from '../../../src/host/agents/child.ts'
import { askAside } from '../../../src/host/orchestration/aside.ts'
import { AsideRefusedError } from '../../../src/host/sessions/errors.ts'

const run = vi.hoisted(() => ({ tasks: [] as unknown[], reply: 'I would rather not say.', queue: [] as string[] }))
vi.mock('../../../src/host/agents/child.ts', () => ({
  childSampling: () => ({}),
  childModel: () => ({}),
  runChild: (task: unknown) => { run.tasks.push(task); return Promise.resolve({ reply: run.queue.shift() ?? run.reply }) },
}))
vi.mock('@dsh-agentic-roleplay/state', async (original) => ({
  ...await original<object>(),
  createCharacterTools: (_link: unknown, character: number) => ['recall_my_memories', 'recall_my_lore', 'recall_my_known_entities'].map(name => ({ name, character })),
}))
const asked = vi.hoisted(() => ({ speakers: [] as (string | undefined)[] }))
vi.mock('../../../src/host/orchestration/question-request.ts', () => ({
  questionRequest: (_b: unknown, _s: unknown, _o: unknown, _q: unknown, _sig: unknown, speaker?: string) => { asked.speakers.push(speaker); return Promise.resolve({ text: (id: string) => id }) },
}))

const member = (key: string, control: 'player' | 'agent') => ({ key, character: { name: key.toUpperCase(), aliases: ['Cee'], summary: 'A baker.', appearance: 'Tall.', speech: { style: 'Plain.' }, personality: 'Secretly proud.', background: '', control, id: 2 } })
const make = (aside: { enabled: boolean; awareness: 'story' | 'full' }, memory: { lookup: boolean } = { lookup: true }, tools: Record<string, unknown> = {}) => ({
  stores: () => ({ settings: () => ({ aside, memory, tools, prompts: { language: 'en' }, reasoning: { children: 'low' } }), cast: () => [member('pat', 'player'), member('cee', 'agent')], story: { metadata: { get: () => ({ turns: 3 }) } } }) as never,
  boundaries: () => ({ characterContext: { brief: () => ({ persona: 'THE WHOLE SHEET', prompt: 'WHAT IT KNOWS' }) } }) as never,
  agentOf: () => ({}) as never,
})

beforeEach(() => { run.tasks.length = 0; run.queue.length = 0; asked.speakers.length = 0 })

describe('talking with a character outside the story', () => {
  it('is refused when the story has it off, for the player\'s own character, for unknown people and for empty or long words', async () => {
    const signal = new AbortController().signal
    await expect(askAside(make({ enabled: false, awareness: 'story' }), 'c', { character: 'cee', say: 'hi', history: [] }, signal)).rejects.toBeInstanceOf(AsideRefusedError)
    const on = make({ enabled: true, awareness: 'story' })
    await expect(askAside(on, 'c', { character: 'pat', say: 'hi', history: [] }, signal)).rejects.toBeInstanceOf(AsideRefusedError)
    await expect(askAside(on, 'c', { character: 'nobody', say: 'hi', history: [] }, signal)).rejects.toBeInstanceOf(AsideRefusedError)
    await expect(askAside(on, 'c', { character: 'cee', say: '  ', history: [] }, signal)).rejects.toBeInstanceOf(AsideRefusedError)
    await expect(askAside(on, 'c', { character: 'cee', say: 'x'.repeat(1001), history: [] }, signal)).rejects.toBeInstanceOf(AsideRefusedError)
    expect(run.tasks).toEqual([])
  })

  it('at story awareness gives the helper only the public sheet and the player\'s character\'s knowledge, and removes the helper afterwards', async () => {
    const reply = await askAside(make({ enabled: true, awareness: 'story' }), 'c', { character: 'cee', say: 'What is behind the door?', history: [{ from: 'player', text: 'Hello' }, { from: 'character', text: 'Hi.' }] }, new AbortController().signal)
    expect(reply).toBe('I would rather not say.')
    const task = run.tasks[0] as ChildTask
    expect(asked.speakers).toEqual([undefined])
    expect(task.transient).toBe(true)
    expect(task.reasoningEffort).toBe('low')
    expect(task.tools).toEqual([])
    expect(task.persona).toContain('roleplay/aside-story')
    expect(task.persona).toContain('A baker.')
    expect(task.persona).not.toContain('THE WHOLE SHEET')
    expect(task.prompt).toContain('Player: Hello\nCEE: Hi.')
    expect(task.prompt.endsWith('Player: What is behind the door?')).toBe(true)
  })

  it('at full awareness speaks from the character\'s own brief', async () => {
    await askAside(make({ enabled: true, awareness: 'full' }), 'c', { character: 'cee', say: 'Tell me.', history: [] }, new AbortController().signal)
    const task = run.tasks[0] as ChildTask
    expect(asked.speakers).toEqual(['cee'])
    expect(task.persona).toContain('roleplay/aside-full')
    expect(task.persona).toContain('Secretly proud.')
    expect(task.persona).not.toContain('THE WHOLE SHEET')
  })

  it('gives the character its look-ups only at full awareness, and only while look-ups are on', async () => {
    const signal = new AbortController().signal
    const tools = async (aside: Parameters<typeof make>[0], memory?: { lookup: boolean }): Promise<string[]> => {
      run.tasks.length = 0
      await askAside(make(aside, memory), 'c', { character: 'cee', say: 'Tell me.', history: [] }, signal)
      return ((run.tasks[0] as ChildTask).tools as unknown as { name: string }[]).map(tool => tool.name)
    }
    expect(await tools({ enabled: true, awareness: 'story' })).toEqual([])
    expect(await tools({ enabled: true, awareness: 'full' }, { lookup: false })).toEqual([])
    expect(await tools({ enabled: true, awareness: 'full' })).toEqual(['recall_my_memories', 'recall_my_lore', 'recall_my_known_entities'])
  })

  it('asks once more when the reply is in the other language, and keeps the second answer whatever it is', async () => {
    const signal = new AbortController().signal
    const chinese = '我在这家客栈里站了大半辈子，听过的事情很多，说出去的却很少，你别再问了。'
    run.queue.push(chinese, 'Plain words, then: I keep the bar.')
    expect(await askAside(make({ enabled: true, awareness: 'story' }), 'c', { character: 'cee', say: 'Tell me.', history: [] }, signal)).toBe('Plain words, then: I keep the bar.')
    expect(run.tasks).toHaveLength(2)
    expect((run.tasks[1] as ChildTask).prompt).toContain('sent back')
    run.tasks.length = 0
    run.queue.push(chinese, chinese)
    expect(await askAside(make({ enabled: true, awareness: 'story' }), 'c', { character: 'cee', say: 'Tell me.', history: [] }, signal)).toBe(chinese)
    expect(run.tasks).toHaveLength(2)
  })

  it('keeps only the latest lines of a long history and cuts a long reply', async () => {
    run.reply = 'y'.repeat(2000)
    const history = Array.from({ length: 30 }, (_, index) => ({ from: 'player' as const, text: `line ${index}` }))
    const reply = await askAside(make({ enabled: true, awareness: 'story' }), 'c', { character: 'cee', say: 'again', history }, new AbortController().signal)
    expect(reply.length).toBe(800)
    const task = run.tasks[0] as ChildTask
    expect(task.prompt).toContain('line 29')
    expect(task.prompt).not.toContain('line 17')
    expect(task.prompt).toContain('line 18')
    run.reply = 'I would rather not say.'
  })
})

describe('who can be talked with', () => {
  it('lists only people the player\'s character knows, and nobody when the story has it off', async () => {
    const { asideStatus } = await import('../../../src/host/orchestration/aside.ts')
    const people = [{ ...member('pat', 'player'), character: { ...member('pat', 'player').character, id: 1, kind: 'person' } }, { ...member('cee', 'agent'), character: { ...member('cee', 'agent').character, id: 2, kind: 'person' } }, { ...member('dee', 'agent'), character: { ...member('dee', 'agent').character, id: 3, kind: 'person' } }]
    const stores = (enabled: boolean) => () => ({ settings: () => ({ aside: { enabled, awareness: 'story' } }), cast: () => people, story: { relationships: { get: (from: number, to: number) => (from === 1 && to === 2 ? {} : undefined) } } }) as never
    expect(asideStatus({ stores: stores(true) }, 'c')).toEqual({ enabled: true, awareness: 'story', characters: [{ key: 'cee', name: 'CEE' }] })
    expect(asideStatus({ stores: stores(false) }, 'c')).toEqual({ enabled: false, awareness: 'story', characters: [] })
    expect(asideStatus({ stores: () => undefined }, 'c')).toBeUndefined()
  })
})
