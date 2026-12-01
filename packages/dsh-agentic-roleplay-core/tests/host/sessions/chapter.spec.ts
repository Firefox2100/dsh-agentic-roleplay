import { Context } from '@deepseek-ai/cordis'
import { mkdtemp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RoleplayState, sessionFolder, type Session } from '@dsh-agentic-roleplay/state'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readChapter, readOpening } from '../../../src/host/agent/history.ts'
import { InvalidStartError, SessionNotFoundError } from '../../../src/host/sessions/errors.ts'
import { previewChapter, startChapter, type ChapterDeps } from '../../../src/host/sessions/chapter.ts'
import { readTimeline, writeTimeline } from '../../../src/host/timeline/file.ts'
import { removeTemp } from '../../support/temp.ts'

let root: string
let state: RoleplayState
let story: Session
let id: string
let ensured: { id: string; title: string; opening: unknown; events: readonly SessionEvent[] | undefined }[]
let retired: string[]
let playing = false
let failEnsure = false
const sessions = () => join(root, 'sessions')

const deps = (): ChapterDeps => ({
  state,
  agent: {
    ensure: (sessionId: string, title: string, opening?: unknown, events?: readonly SessionEvent[]) => {
      if (failEnsure) return Promise.reject(new Error('no chat'))
      ensured.push({ id: sessionId, title, opening, events })
      return Promise.resolve(`session-${sessionId}`)
    },
    retire: (sessionId: string) => { retired.push(sessionId); return Promise.resolve() },
  } as ChapterDeps['agent'],
  sessionsDir: sessions,
  playing: () => playing,
  quiesce: () => Promise.resolve(),
})

const person = (sourceId: string, name: string, control: 'player' | 'agent', role: 'playable' | 'npc' = control === 'player' ? 'playable' : 'npc') =>
  story.characters.add({ sourceId, name, aliases: [], kind: 'person', tier: 'principal', role, control, summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chapter-'))
  state = new RoleplayState(new Context(), { journalMode: 'delete' })
  ensured = []
  retired = []
  playing = false
  failEnsure = false
  story = state.createSession(sessions(), { name: 'Night one', world: { id: 'w', name: 'W' } })
  id = story.metadata.get().id
  const arthur = person('arthur', 'Arthur', 'player')
  const clara = person('clara', 'Clara', 'agent')
  const dora = person('dora', 'Dora', 'agent', 'playable')
  for (const character of [arthur, clara, dora]) story.characterStates.create(character.id, { publicState: '', innerState: '', activity: 'idle' })
  story.events.add({ turn: 2, round: 1, text: 'Arthur sees the vault sealed.', importance: 3, tags: [], involves: [arthur.id, clara.id] }, [
    { characterId: arthur.id, mode: 'witnessed', content: 'The vault door was sealed in front of me.', gist: 'the vault was sealed', accuracy: 'accurate' },
    { characterId: clara.id, mode: 'witnessed', content: 'SECRET: Clara sealed it herself.', gist: 'SECRET', accuracy: 'accurate' },
  ])
  story.events.add({ turn: 3, round: 1, text: 'Clara burns a letter.', importance: 3, tags: [], involves: [clara.id] }, [{ characterId: clara.id, mode: 'witnessed', content: 'SECRET: I burned the letter.', gist: 'SECRET', accuracy: 'accurate' }])
  story.threads.open('Find out who sealed the vault', 2, true)
  story.threads.open('SECRET: the letter had a name in it', 3, false)
  story.metadata.setValue('notes', [{ kind: 'pins', turn: 3, lines: ['x'] }])
  story.metadata.setValue('roleplay.plan', { turn: 3 })
  story.metadata.setValue('rules', ['No magic.'])
  story.pendingCommits.enqueue(3, 1, { entries: [] } as never)
  writeTimeline(sessionFolder(sessions(), id), { version: 1, head: 'n2', next: 3, nodes: [
    { id: 'n1', parent: null, turn: 2, userSeq: 1, player: 'I look.', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'n2', parent: 'n1', turn: 3, userSeq: 2, player: 'I wait.', createdAt: '2026-01-01T00:00:00Z' },
  ] })
})
afterEach(async () => { await removeTemp(root, state) })

describe('previewChapter', () => {
  it('tells only what the player\'s character took in and the matters it knows of', () => {
    const preview = previewChapter(deps(), id)
    expect(preview.opening).toContain('The vault door was sealed in front of me.')
    expect(preview.opening).toContain('Find out who sealed the vault')
    expect(preview.opening).not.toContain('SECRET')
    expect(preview).toMatchObject({ name: 'Night one (2)', perceptions: 1, threads: 1 })
    expect(preview.players).toEqual([{ id: 'arthur', name: 'Arthur', current: true }, { id: 'dora', name: 'Dora', current: false }])
  })

  it('refuses an id that names no story', () => {
    expect(() => previewChapter(deps(), '3f1c1d6e-6f6b-4f55-9d0f-0d6a1c2b3a4d')).toThrow(SessionNotFoundError)
  })

  it('tells the latest perceptions in the order they happened', () => {
    const arthur = story.characters.list().find(character => character.control === 'player')!
    story.events.add({ turn: 1, round: 1, text: 'Earlier.', importance: 2, tags: [], involves: [arthur.id] }, [
      { characterId: arthur.id, mode: 'witnessed', content: 'The lamp was already lit.', gist: 'the lamp', accuracy: 'accurate' },
    ])
    const lines = previewChapter(deps(), id).opening.split('\n')
    expect(lines.indexOf('- The lamp was already lit.')).toBeLessThan(lines.indexOf('- The vault door was sealed in front of me.'))
    expect(previewChapter(deps(), id).perceptions).toBe(2)
  })
})

describe('startChapter', () => {
  it('makes a story with the records of the old one, a chat that opens after its last turn and no turns of its own', async () => {
    const made = await startChapter(deps(), { from: id })
    const next = state.openSession(sessions(), made.id)
    expect(next.metadata.get().name).toBe('Night one (2)')
    expect(next.events.list().map(event => event.turn)).toEqual([2, 3])
    expect(next.threads.list('open')).toHaveLength(2)
    expect(next.metadata.getValue('rules')).toEqual(['No magic.'])
    const folder = sessionFolder(sessions(), made.id)
    expect(readChapter(folder)).toMatchObject({ openingTurn: 4, from: { id, name: 'Night one' } })
    expect(readOpening(folder)![0]).toMatchObject({ type: 'narration' })
    expect(readTimeline(folder).nodes).toEqual([])
    const opened = ensured[0]!.events!.filter(event => event.type === 'turn/start').map(event => (event.data as { turn: number }).turn)
    expect(opened).toEqual([1, 2, 3, 4])
  })

  it('drops what belongs to the turns played: the queue of rounds, waiting notes, the working keys; and leaves the old story as it was', async () => {
    const made = await startChapter(deps(), { from: id })
    const next = state.openSession(sessions(), made.id)
    expect(next.pendingCommits.list()).toEqual([])
    expect(next.metadata.getValue('notes')).toBeUndefined()
    expect(next.metadata.getValue('roleplay.plan')).toBeUndefined()
    expect(story.pendingCommits.list()).toHaveLength(1)
    expect(story.metadata.getValue('notes')).toBeDefined()
    expect(readTimeline(sessionFolder(sessions(), id)).nodes).toHaveLength(2)
  })

  it('makes a chapter of a chapter open after the first one\'s opening', async () => {
    const first = await startChapter(deps(), { from: id })
    const second = await startChapter(deps(), { from: first.id })
    expect(readChapter(sessionFolder(sessions(), second.id))!.openingTurn).toBe(5)
    expect(previewChapter(deps(), first.id).opening).not.toContain('SECRET')
    expect(previewChapter(deps(), first.id).name).toBe('Night one (3)')
  })

  it('lets the person choose who plays, from those the story can play, and refuses anyone else', async () => {
    const made = await startChapter(deps(), { from: id, playerCharacterId: 'dora' })
    const next = state.openSession(sessions(), made.id)
    expect(next.characters.list().filter(character => character.control === 'player').map(character => character.name)).toEqual(['Dora'])
    await expect(startChapter(deps(), { from: id, playerCharacterId: 'clara' })).rejects.toThrow(InvalidStartError)
    await expect(startChapter(deps(), { from: id, playerCharacterId: 'nobody' })).rejects.toThrow(InvalidStartError)
  })

  it('leaves behind what the person switched off, and only that', async () => {
    const memoryless = state.openSession(sessions(), (await startChapter(deps(), { from: id, carry: { memory: false } })).id)
    expect(memoryless.events.list()).toEqual([])
    expect(memoryless.threads.list('open')).toHaveLength(2)
    expect(memoryless.characters.list()).toHaveLength(3)
    const threadless = state.openSession(sessions(), (await startChapter(deps(), { from: id, carry: { threads: false } })).id)
    expect(threadless.threads.list()).toEqual([])
    expect(threadless.events.list()).toHaveLength(2)
  })

  it('puts everyone back where they began when the positions are not carried, from the state the story kept before its first turn', async () => {
    const hall = story.locations.add({ sourceId: 'hall', name: 'Hall', description: '', features: [] })
    const yard = story.locations.add({ sourceId: 'yard', name: 'Yard', description: '', features: [] })
    const claraId = story.characters.getBySourceId('clara')!.id
    story.placements.place('character', claraId, { locationId: hall.id })
    story.clock.start('simulated', Date.UTC(1912, 8, 21, 8))
    state.snapshot(sessions(), id, 'start')
    story.placements.place('character', claraId, { locationId: yard.id })
    story.clock.advance({ to: Date.UTC(1912, 8, 21, 20), turn: 3, round: 1, kind: 'elapsed' })
    const kept = state.openSession(sessions(), (await startChapter(deps(), { from: id })).id)
    expect(kept.locations.get(kept.placements.get('character', kept.characters.getBySourceId('clara')!.id)!.locationId)?.sourceId).toBe('yard')
    const reset = state.openSession(sessions(), (await startChapter(deps(), { from: id, carry: { positions: false } })).id)
    expect(reset.locations.get(reset.placements.get('character', reset.characters.getBySourceId('clara')!.id)!.locationId)?.sourceId).toBe('hall')
    expect(reset.clock.get()?.now).toBe(Date.UTC(1912, 8, 21, 8))
    expect(kept.clock.get()?.now).toBe(Date.UTC(1912, 8, 21, 20))
  })

  it('opens with the words the person wrote when they wrote some', async () => {
    const made = await startChapter(deps(), { from: id, opening: 'A year later.' })
    expect(readOpening(sessionFolder(sessions(), made.id))).toEqual([{ type: 'narration', text: 'A year later.' }])
  })

  it('is refused while a turn is being played, and leaves nothing behind when the chat cannot be made', async () => {
    playing = true
    await expect(startChapter(deps(), { from: id })).rejects.toThrow(InvalidStartError)
    playing = false
    failEnsure = true
    await expect(startChapter(deps(), { from: id })).rejects.toThrow('no chat')
    expect(retired).toHaveLength(1)
    expect(existsSync(sessionFolder(sessions(), retired[0]!))).toBe(false)
  })
})
