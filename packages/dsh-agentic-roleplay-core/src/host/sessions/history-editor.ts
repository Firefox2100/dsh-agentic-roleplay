import { isSessionId, sessionDatabase } from '@dsh-agentic-roleplay/state'
import { existsSync } from 'node:fs'
import type { WorldStateDeps } from './world-state.ts'
import { SessionNotFoundError } from './errors.ts'
import type { EditorHistory } from '../../shared/history.ts'

const MAX_LEARNED = 100

/**
 * Where a story's records came from: the event that opened and settled each thread, every state a relationship was in with the event that changed it, what characters used to believe, and the event each
 * character learned of a place, thing, way or piece of lore through. Only what the story recorded is here; nothing is inferred. @throws {SessionNotFoundError}
 */
export function readSessionHistory(deps: WorldStateDeps, id: string): EditorHistory {
  const directory = deps.sessionsDir()
  if (!isSessionId(id) || !existsSync(sessionDatabase(directory, id))) throw new SessionNotFoundError(`no session "${id}"`)
  const session = deps.state.openSession(directory, id)
  const characters = session.characters.list()
  const name = (characterId: number): string => characters.find(character => character.id === characterId)?.name ?? String(characterId)
  const event = (eventId: number | undefined): string | undefined => (eventId === undefined ? undefined : session.events.get(eventId)?.text)
  const exits = new Map(session.locations.allExits().map(exit => [exit.id, `${session.locations.get(exit.fromId)?.name ?? exit.fromId} → ${session.locations.get(exit.toId)?.name ?? exit.toId}`]))
  const subject = (kind: string, subjectId: number): string => {
    switch (kind) {
      case 'location': return session.locations.get(subjectId)?.name ?? String(subjectId)
      case 'item': return session.items.get(subjectId)?.name ?? String(subjectId)
      case 'exit': return exits.get(subjectId) ?? String(subjectId)
      case 'lore': return session.lore.get(subjectId)?.title ?? String(subjectId)
      default: return String(subjectId)
    }
  }
  return {
    threads: session.threads.list().map(thread => ({
      id: thread.id, text: thread.text, status: thread.status, openedTurn: thread.openedTurn, ...(thread.resolvedTurn === undefined ? {} : { resolvedTurn: thread.resolvedTurn }),
      ...(event(thread.openedEventId) === undefined ? {} : { opened: event(thread.openedEventId)! }), ...(event(thread.resolvedEventId) === undefined ? {} : { resolved: event(thread.resolvedEventId)! }), playerKnows: thread.playerKnows,
    })),
    relationships: session.relationships.historyPairs().flatMap((relation) => {
      const changes = session.relationships.history(relation.fromId, relation.toId)
      if (changes.length < 2 && !changes.some(change => change.eventId !== undefined)) return []
      return [{ from: name(relation.fromId), to: name(relation.toId), changes: changes.map(change => ({ turn: change.turn, label: change.label, trust: change.trust, affinity: change.affinity, tension: change.tension, ...(event(change.eventId) === undefined ? {} : { event: event(change.eventId)! }) })) }]
    }),
    pastBeliefs: characters.flatMap(character => session.memories.past(character.id).map(past => ({ character: character.name, text: past.text, how: past.how, formedTurn: past.formedTurn, ...(past.endedTurn === undefined ? {} : { endedTurn: past.endedTurn }) }))),
    learned: characters.flatMap(character => session.knowledge.list(character.id).flatMap(known => (known.sourceEventId === undefined ? [] : [{ character: character.name, subject: subject(known.subjectKind, known.subjectId), kind: known.subjectKind, turn: known.learnedTurn, from: event(known.sourceEventId) ?? '' }]))).slice(-MAX_LEARNED),
  }
}
