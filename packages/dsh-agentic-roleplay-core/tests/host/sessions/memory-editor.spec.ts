import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as statePlugin from '@dsh-agentic-roleplay/state'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { editSessionMemory, forgetSessionMemory, MAX_MEMORY_TEXT, MemoryError, MemoryNotFoundError } from '../../../src/host/sessions/memory-editor.ts'
import { SessionNotFoundError } from '../../../src/host/sessions/errors.ts'

let base: string
let ctx: Context
let fiber: { dispose(): void }
const state = () => (ctx as unknown as { roleplayState: statePlugin.RoleplayState }).roleplayState
const sessionsDir = () => join(base, 'sessions')
const deps = () => ({ state: state(), sessionsDir })

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'memory-editor-'))
  ctx = new Context()
  fiber = ctx.plugin(statePlugin as never, {} as never) as unknown as { dispose(): void }
  await new Promise(resolve => setTimeout(resolve, 20))
})
afterEach(async () => {
  fiber.dispose()
  await new Promise(resolve => setTimeout(resolve, 20))
  await rm(base, { recursive: true, force: true })
})

describe('the player\'s own memories, for the person who reads them', () => {
  const story = () => {
    const session = state().createSession(sessionsDir(), { name: 'Night', world: { id: 'w', name: 'W' } })
    const player = session.characters.add({ sourceId: 'player', name: 'Arthur', aliases: [], kind: 'person', tier: 'principal', role: 'playable', control: 'player', summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })
    const other = session.characters.add({ sourceId: 'other', name: 'Clara', aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent', summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })
    const mine = session.memories.add({ characterId: player.id, kind: 'belief', text: 'The vault is sealed.', about: [], importance: 3, turn: 1 })
    const theirs = session.memories.add({ characterId: other.id, kind: 'belief', text: 'Clara knows the key.', about: [], importance: 3, turn: 1 })
    return { id: session.metadata.get().id, mine: mine.id, theirs: theirs.id, player: player.id }
  }

  it('changes one wording and keeps the old one in history', () => {
    const { id, mine, player } = story()
    editSessionMemory(deps(), id, mine, '  The vault is open.  ')
    const session = state().openSession(sessionsDir(), id)
    expect(session.memories.get(mine)?.text).toBe('The vault is open.')
    expect(session.memories.past(player)).toEqual([expect.objectContaining({ text: 'The vault is sealed.', how: 'revised', endedTurn: expect.any(Number) })])
  })

  it('forgets one memory and leaves the others alone', () => {
    const { id, mine, theirs, player } = story()
    forgetSessionMemory(deps(), id, mine)
    const session = state().openSession(sessionsDir(), id)
    expect(session.memories.get(mine)).toBeUndefined()
    expect(session.memories.get(theirs)).toBeDefined()
    expect(session.memories.past(player)).toEqual([expect.objectContaining({ text: 'The vault is sealed.', how: 'retracted' })])
  })

  it('refuses empty and overlong text, and never touches someone else\'s memory', () => {
    const { id, mine, theirs } = story()
    expect(() => editSessionMemory(deps(), id, mine, '   ')).toThrow(MemoryError)
    expect(() => editSessionMemory(deps(), id, mine, 'x'.repeat(MAX_MEMORY_TEXT + 1))).toThrow(MemoryError)
    expect(() => editSessionMemory(deps(), id, theirs, 'Changed.')).toThrow(MemoryNotFoundError)
    expect(() => forgetSessionMemory(deps(), id, theirs)).toThrow(MemoryNotFoundError)
  })

  it('says so when the session does not exist', () => {
    const { id, mine } = story()
    expect(() => editSessionMemory(deps(), 'f7a0cc4a-9a0e-4f5d-8f3e-000000000000', mine, 'Changed.')).toThrow(SessionNotFoundError)
    expect(() => forgetSessionMemory(deps(), id, 99)).toThrow(MemoryNotFoundError)
  })
})
