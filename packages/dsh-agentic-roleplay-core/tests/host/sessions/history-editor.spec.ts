import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as statePlugin from '@dsh-agentic-roleplay/state'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSessionHistory } from '../../../src/host/sessions/history-editor.ts'
import { SessionNotFoundError } from '../../../src/host/sessions/errors.ts'

let base: string
let ctx: Context
let fiber: { dispose(): void }
const state = () => (ctx as unknown as { roleplayState: statePlugin.RoleplayState }).roleplayState
const sessionsDir = () => join(base, 'sessions')
const deps = () => ({ state: state(), sessionsDir })

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'history-editor-'))
  ctx = new Context()
  fiber = ctx.plugin(statePlugin as never, {} as never) as unknown as { dispose(): void }
  await new Promise(resolve => setTimeout(resolve, 20))
})
afterEach(async () => {
  fiber.dispose()
  await new Promise(resolve => setTimeout(resolve, 20))
  await rm(base, { recursive: true, force: true })
})

describe('where the records of a session came from, for the person who edits it', () => {
  it('shows the events that opened and settled a thread, the states of a relationship with what changed it, past beliefs and what a character learned of a place and through what', () => {
    const session = state().createSession(sessionsDir(), { name: 'Night', world: { id: 'w', name: 'W' } })
    const person = (key: string, name: string) => session.characters.add({ sourceId: key, name, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent', summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })
    const clara = person('clara', 'Clara')
    const dora = person('dora', 'Dora')
    const hall = session.locations.add({ sourceId: 'hall', name: 'The hall', description: '', features: [] })
    const said = session.events.add({ turn: 1, round: 1, text: 'Clara asks who locked the hall.', importance: 3, tags: [], involves: [] }, []).event.id
    const found = session.events.add({ turn: 3, round: 1, text: 'Dora admits she locked it.', importance: 3, tags: [], involves: [] }, []).event.id
    const thread = session.threads.open('Who locked the hall?', 1, false, said)
    session.threads.resolve(thread.id, 3, found)
    session.relationships.upsert(clara.id, dora.id, { label: 'stranger', trust: 0 }, 1)
    session.relationships.upsert(clara.id, dora.id, { label: 'ally', trust: 0.7 }, 3, found)
    const belief = session.memories.add({ characterId: clara.id, kind: 'belief', text: 'Dora is hiding something.', about: [dora.id], importance: 3, turn: 1 })
    session.memories.update(belief.id, { text: 'Dora hid nothing.' }, 3)
    session.knowledge.learn(clara.id, 'location', hall.id, 3, false, found)
    const history = readSessionHistory(deps(), session.metadata.get().id)
    expect(history.threads).toEqual([{ id: thread.id, text: 'Who locked the hall?', status: 'resolved', openedTurn: 1, resolvedTurn: 3, opened: 'Clara asks who locked the hall.', resolved: 'Dora admits she locked it.', playerKnows: false }])
    expect(history.relationships).toEqual([{ from: 'Clara', to: 'Dora', changes: [{ turn: 1, label: 'stranger', trust: 0, affinity: 0, tension: 0 }, { turn: 3, label: 'ally', trust: 0.7, affinity: 0, tension: 0, event: 'Dora admits she locked it.' }] }])
    expect(history.pastBeliefs).toEqual([{ character: 'Clara', text: 'Dora is hiding something.', how: 'revised', formedTurn: 1, endedTurn: 3 }])
    expect(history.learned).toEqual([{ character: 'Clara', subject: 'The hall', kind: 'location', turn: 3, from: 'Dora admits she locked it.' }])
  })

  it('shows the retained history of a relationship after its current profile is retracted', () => {
    const session = state().createSession(sessionsDir(), { name: 'Night', world: { id: 'w', name: 'W' } })
    const person = (key: string, name: string) => session.characters.add({ sourceId: key, name, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent', summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })
    const clara = person('clara', 'Clara')
    const dora = person('dora', 'Dora')
    session.relationships.upsert(clara.id, dora.id, { label: 'stranger' }, 1)
    session.relationships.upsert(clara.id, dora.id, { label: 'ally', trust: 0.7 }, 3)
    session.relationships.remove(clara.id, dora.id)
    expect(readSessionHistory(deps(), session.metadata.get().id).relationships).toEqual([{ from: 'Clara', to: 'Dora', changes: [
      { turn: 1, label: 'stranger', trust: 0, affinity: 0, tension: 0 },
      { turn: 3, label: 'ally', trust: 0.7, affinity: 0, tension: 0 },
    ] }])
  })

  it('is empty for a story with no provenance and refuses a session that is not there', () => {
    const session = state().createSession(sessionsDir(), { name: 'Quiet', world: { id: 'w', name: 'W' } })
    expect(readSessionHistory(deps(), session.metadata.get().id)).toEqual({ threads: [], relationships: [], pastBeliefs: [], learned: [] })
    expect(() => readSessionHistory(deps(), '11111111-1111-4111-8111-111111111111')).toThrow(SessionNotFoundError)
  })
})
