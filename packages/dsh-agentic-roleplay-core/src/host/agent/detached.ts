import { buildSessionHeader, checkSessionLog, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData, type SessionDataService } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

/** What a detached session's data would ask a service for (states, forks); nothing here is stored, so nothing may. */
const NO_SERVICE = new Proxy({}, {
  get(_target, property) { throw new Error(`a detached session has no session data service to answer ${String(property)}`) },
}) as SessionDataService

/** A session that only collects the events written into it, to be stored by whoever asked for them: it is not entered, announced or saved. */
export function detachedSession(id: string, dataService?: SessionDataService): Session {
  const sessionId = SessionId(id)
  const data = new ArraySessionData(checkSessionLog(sessionId, buildSessionHeader(sessionId), [], undefined, 'snapshot'), dataService ?? NO_SERVICE)
  return Session.fromData(data, { mode: 'create' })
}
