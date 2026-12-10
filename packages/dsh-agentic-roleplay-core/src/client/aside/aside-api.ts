import type { AsideLine, AsideStatus } from '../../shared/aside.ts'

const idOf = (sessionId: string): string => (sessionId.startsWith('session-') ? sessionId.slice(8) : sessionId)

/** Whether the story allows it and who can be talked with; nothing for a chat that is not a story. */
export async function readAside(sessionId: string, signal?: AbortSignal): Promise<AsideStatus | undefined> {
  const response = await fetch(`roleplay-api/sessions/aside?id=${encodeURIComponent(idOf(sessionId))}`, { signal: signal ?? null })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
  return await response.json() as AsideStatus
}

/** One reply of a character; the conversation so far is sent each time and never kept by the server. */
/** The character gave no reply; asking again may work. */
export class NoAnswerError extends Error {}

export async function askAside(sessionId: string, character: string, say: string, history: AsideLine[], signal?: AbortSignal): Promise<string> {
  const response = await fetch(`roleplay-api/sessions/aside?id=${encodeURIComponent(idOf(sessionId))}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ character, say, history }), signal: signal ?? null })
  const body = await response.json().catch(() => undefined) as { message?: unknown; reply?: unknown } | undefined
  if (response.status === 502) throw new NoAnswerError()
  if (!response.ok || typeof body?.reply !== 'string') throw new Error(typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`.trim())
  return body.reply
}
