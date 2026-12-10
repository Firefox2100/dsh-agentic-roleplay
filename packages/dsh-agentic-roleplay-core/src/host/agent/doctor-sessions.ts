import { join } from 'node:path'
import { doctorChatSessionId } from '../../shared/doctor-chat.ts'
import { doctorChats, nextDoctorGeneration, recordDoctor } from './doctor-generations.ts'
import type { PromptLibrary } from '../prompts/library.ts'
import type { AgentServices } from './agent-sessions.ts'
import { ensureAuthoringChat, type AuthoringKind } from './ensure-authoring-chat.ts'
import { DOCTOR_OPENING_SOURCE } from './opening.ts'

export const DOCTOR_PROJECT_TITLE = 'Session Doctor'
export const DOCTOR_AGENT_PRESET = 'session-doctor'
const KIND: AuthoringKind = { folder: 'sessions', projectTitle: DOCTOR_PROJECT_TITLE, agentPreset: DOCTOR_AGENT_PRESET, welcome: 'doctor/welcome', openingSource: DOCTOR_OPENING_SOURCE }

/** Creates or reopens the chat in which a bystander reads one session's records and proposes fixes. */
export class DoctorSessions {
  constructor(
    private readonly services: () => AgentServices,
    private readonly roleplayRoot: () => string,
    private readonly prompts: PromptLibrary,
  ) {}

  /** The current conversation of the doctor, or, with `fresh`, a new one that leaves the earlier ones as they are. */
  async ensure(session: { id: string; name: string }, title: string, language: string, fresh = false): Promise<string> {
    const folder = join(this.roleplayRoot(), 'sessions', session.id)
    const current = doctorChats(folder, session.id).find(chat => chat.current)!.generation
    const generation = fresh ? nextDoctorGeneration(folder) : current
    const chatId = await ensureAuthoringChat(this.services(), this.roleplayRoot(), this.prompts, undefined, KIND, {
      chatId: doctorChatSessionId(session.id, generation), title: generation > 1 ? `${title} ${generation}` : title, language, welcome: { session: session.name }, renameExisting: false,
    })
    recordDoctor(folder, generation, generation > 1 ? `${title} ${generation}` : title, new Date())
    return chatId
  }

  list(sessionId: string): ReturnType<typeof doctorChats> {
    return doctorChats(join(this.roleplayRoot(), 'sessions', sessionId), sessionId)
  }
}
