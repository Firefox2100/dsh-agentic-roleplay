import { existsSync } from 'node:fs'
import { isSessionId, sessionDatabase, type RoleplayState, type Session } from '@dsh-agentic-roleplay/state'
import { SessionNotFoundError } from './errors.ts'

/** The longest correction the reference accepts for one belief; the memory itself stays a short sentence. */
export const MAX_MEMORY_TEXT = 2000

export interface MemoryEditorDeps {
  state: Pick<RoleplayState, 'openSession'>
  sessionsDir: () => string
}

function sessionOf(deps: MemoryEditorDeps, id: string): Session {
  const directory = deps.sessionsDir()
  if (!isSessionId(id) || !existsSync(sessionDatabase(directory, id))) throw new SessionNotFoundError(`no session "${id}"`)
  return deps.state.openSession(directory, id)
}

/** The player's own memory with this id, or undefined when it belongs to someone else or does not exist. */
function ownMemory(session: Session, id: number) {
  const player = session.characters.list().find(character => character.control === 'player')
  const memory = session.memories.get(id)
  return player === undefined || memory === undefined || memory.characterId !== player.id ? undefined : memory
}

/** Changes the text of one of the player's own memories; the previous wording stays in memory history. @throws {SessionNotFoundError} @throws {MemoryNotFoundError} */
export function editSessionMemory(deps: MemoryEditorDeps, id: string, memory: number, text: string): void {
  const session = sessionOf(deps, id)
  if (ownMemory(session, memory) === undefined) throw new MemoryNotFoundError(`no memory ${memory}`)
  const next = text.trim()
  if (next === '') throw new MemoryError('a memory cannot be empty')
  if (next.length > MAX_MEMORY_TEXT) throw new MemoryError(`a memory is at most ${MAX_MEMORY_TEXT} characters`)
  session.memories.update(memory, { text: next }, session.metadata.get().turns)
}

/** Removes one of the player's own memories from recall; the fact stays in memory history. @throws {SessionNotFoundError} @throws {MemoryNotFoundError} */
export function forgetSessionMemory(deps: MemoryEditorDeps, id: string, memory: number): void {
  const session = sessionOf(deps, id)
  if (ownMemory(session, memory) === undefined) throw new MemoryNotFoundError(`no memory ${memory}`)
  session.memories.remove(memory, session.metadata.get().turns)
}

export class MemoryNotFoundError extends Error {}

export class MemoryError extends Error {}
