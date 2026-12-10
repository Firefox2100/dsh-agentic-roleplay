import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { doctorChatSessionId, type DoctorChat } from '../../shared/doctor-chat.ts'

export const DOCTORS_FILE = 'doctors.json'

interface Stored { chats: { generation: number; title: string; createdAt: string }[] }

/** Beside the database, like the session's status: putting the story back never changes which doctor conversations exist. */
function read(folder: string): Stored {
  let text: string
  try { text = readFileSync(join(folder, DOCTORS_FILE), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { chats: [] }
    throw error
  }
  const value = JSON.parse(text) as Partial<Stored>
  if (!Array.isArray(value.chats) || value.chats.some(chat => typeof chat?.generation !== 'number' || typeof chat.title !== 'string' || typeof chat.createdAt !== 'string')) throw new Error(`${join(folder, DOCTORS_FILE)} is not a list of doctor conversations`)
  return value as Stored
}

function write(folder: string, stored: Stored): void {
  const target = join(folder, DOCTORS_FILE)
  writeFileSync(`${target}.writing`, JSON.stringify(stored, null, 2))
  renameSync(`${target}.writing`, target)
}

/** The doctor's conversations of a session, oldest first; the last one is current. The first is implied until something is recorded. */
export function doctorChats(folder: string, session: string): DoctorChat[] {
  const { chats } = read(folder)
  const last = chats.at(-1)?.generation ?? 1
  const listed = chats.length === 0 ? [{ generation: 1, title: '', createdAt: '' }] : chats
  return listed.map(chat => ({ ...chat, chatSessionId: doctorChatSessionId(session, chat.generation), current: chat.generation === last }))
}

/** Records the title the current conversation was made with, once; a conversation made before this record counts as the first. */
export function recordDoctor(folder: string, generation: number, title: string, now: Date): void {
  const stored = read(folder)
  if (stored.chats.some(chat => chat.generation === generation)) return
  write(folder, { chats: [...stored.chats, { generation, title, createdAt: now.toISOString() }].sort((a, b) => a.generation - b.generation) })
}

/** The generation a new conversation would have; the earlier ones are kept. */
export function nextDoctorGeneration(folder: string): number {
  const { chats } = read(folder)
  return (chats.at(-1)?.generation ?? 1) + 1
}

/** Every chat id the doctor has made for the session, for deleting them with it. */
export function allDoctorChatIds(folder: string, session: string): string[] {
  return doctorChats(folder, session).map(chat => chat.chatSessionId)
}
