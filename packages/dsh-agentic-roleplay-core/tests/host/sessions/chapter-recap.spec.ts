import { Context } from '@deepseek-ai/cordis'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RoleplayState, sessionFolder, type Session } from '@dsh-agentic-roleplay/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatSessionId } from '../../../src/shared/chat.ts'
import { AgentUnavailableError, SessionNotFoundError } from '../../../src/host/sessions/errors.ts'
import { languageAndZone, previouslyOf } from '../../../src/host/sessions/chapter.ts'
import { MAX_RECAP, recapChapter, type RecapDeps } from '../../../src/host/sessions/chapter-recap.ts'
import { removeTemp } from '../../support/temp.ts'

const child = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  answer: { recap: 'Recap words.' },
}))

vi.mock('../../../src/host/agents/child.ts', async original => ({
  ...(await original<Record<string, unknown>>()),
  childSampling: () => ({ temperature: 0.2 }),
  runChild: async (request: Record<string, unknown>) => {
    child.calls.push(request)
    return child.answer
  },
}))

let root: string
let state: RoleplayState
let story: Session
let id: string
let ensured: string[]
const sessions = () => join(root, 'sessions')
const signal = new AbortController().signal

const person = (sourceId: string, name: string, control: 'player' | 'agent') =>
  story.characters.add({ sourceId, name, aliases: [], kind: 'person', tier: 'principal', role: control === 'player' ? 'playable' : 'npc', control, summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })

/** The agent the recap is written through: only what the prompt and the session id are read from. */
const agent = () => ({
  session: { id: chatSessionId(id) },
  ctx: { get: (name: string) => (name === 'roleplayPrompts' ? { text: (promptId: string) => `persona for ${promptId}` } : undefined) },
}) as never

const deps = (made?: ReturnType<typeof agent>): RecapDeps => ({
  state,
  sessionsDir: sessions,
  ensure: (sessionId: string) => { ensured.push(sessionId); return Promise.resolve() },
  agentOf: () => made,
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chapter-recap-'))
  state = new RoleplayState(new Context(), { journalMode: 'delete' })
  child.calls = []
  child.answer = { recap: 'Recap words.' }
  ensured = []
  story = state.createSession(sessions(), { name: 'Night one', world: { id: 'w', name: 'W' } })
  id = story.metadata.get().id
})

afterEach(async () => { await removeTemp(root, state) })

describe('recapChapter', () => {
  it('tells the plain "Previously" and asks nobody when the story has nothing to recall', async () => {
    const made = await recapChapter(deps(agent()), id, signal)
    expect(made.text).toBe('The story goes on.')
    expect(child.calls).toEqual([])
    expect(ensured).toEqual([])
  })

  it('writes the recap from exactly the lines "Previously" tells, and adds the time as written', async () => {
    const arthur = person('arthur', 'Arthur', 'player')
    story.characterStates.create(arthur.id, { publicState: '', innerState: '', activity: 'idle' })
    story.events.add({ turn: 2, round: 1, text: 'Arthur sees the vault sealed.', importance: 3, tags: [], involves: [arthur.id] }, [
      { characterId: arthur.id, mode: 'witnessed', content: 'The vault door was sealed in front of me.', gist: 'the vault was sealed', accuracy: 'accurate' },
    ])
    story.threads.open('Find out who sealed the vault', 2, true)
    story.clock.start('simulated', Date.UTC(1912, 8, 21, 8))
    const folder = sessionFolder(sessions(), id)
    const { language, zone } = languageAndZone(folder)
    const told = previouslyOf(state.openSession(sessions(), id), language, zone)
    const made = await recapChapter(deps(agent()), id, signal)
    expect(made.text).toBe(`Recap words.\n\n${told.time}`)
    expect(told.time).toContain('It is now')
    const asked = child.calls[0]!
    expect(asked).toMatchObject({ prompt: told.lines.map(line => `- ${line}`).join('\n'), structured: true, maxCalls: 3, signal })
    expect(asked.persona).toBe('persona for roleplay/chapter-recap')
    const check = asked.beforeSubmit as (value: unknown) => string | undefined
    expect(check({ recap: '   ' })).toBe('the recap is empty')
    expect(check({ recap: 'x'.repeat(MAX_RECAP + 1) })).toBe(`the recap is ${MAX_RECAP + 1} characters; keep it under ${MAX_RECAP}`)
    expect(check({ recap: 'x'.repeat(MAX_RECAP) })).toBeUndefined()
  })

  it('says the chat is not running when the story cannot be loaded for the helper', async () => {
    const arthur = person('arthur', 'Arthur', 'player')
    story.characterStates.create(arthur.id, { publicState: '', innerState: '', activity: 'idle' })
    story.events.add({ turn: 2, round: 1, text: 'Arthur sees the vault sealed.', importance: 3, tags: [], involves: [arthur.id] }, [
      { characterId: arthur.id, mode: 'witnessed', content: 'The vault door was sealed in front of me.', gist: 'the vault was sealed', accuracy: 'accurate' },
    ])
    await expect(recapChapter(deps(undefined), id, signal)).rejects.toThrow(AgentUnavailableError)
    await expect(recapChapter(deps(undefined), id, signal)).rejects.toThrow('the recap cannot be written: the chat of the story is not running')
    expect(ensured).toEqual([id, id])
    expect(child.calls).toEqual([])
  })

  it('refuses a story that is not there', async () => {
    await expect(recapChapter(deps(agent()), '3f1c1d6e-6f6b-4f55-9d0f-0d6a1c2b3a4d', signal)).rejects.toThrow(SessionNotFoundError)
  })
})
