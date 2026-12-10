const PREFIX = 'doctor-'
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const WITH_GENERATION = /^(.+?)(?:@([1-9][0-9]{0,3}))?$/

/** Stable DSH chat identity for one conversation of the session doctor of a roleplay session; the first has no suffix, later ones `@<number>`. */
export function doctorChatSessionId(sessionId: string, generation = 1): string {
  return `${PREFIX}${sessionId}${generation > 1 ? `@${generation}` : ''}`
}

/** The roleplay session a session doctor chat looks after. */
export function doctorSessionOf(chat: string): string | undefined {
  if (!chat.startsWith(PREFIX)) return undefined
  const id = WITH_GENERATION.exec(chat.slice(PREFIX.length))?.[1]
  return id !== undefined && UUID_V4.test(id) ? id : undefined
}

/** One conversation of the doctor, as listed to the person. */
export interface DoctorChat {
  generation: number
  chatSessionId: string
  title: string
  createdAt: string
  current: boolean
}
