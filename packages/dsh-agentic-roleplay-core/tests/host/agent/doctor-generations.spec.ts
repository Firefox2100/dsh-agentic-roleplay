import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { doctorChatSessionId, doctorSessionOf } from '../../../src/shared/doctor-chat.ts'
import { allDoctorChatIds, doctorChats, nextDoctorGeneration, recordDoctor } from '../../../src/host/agent/doctor-generations.ts'

const SESSION = '3f2b8c1e-5a47-4d0e-9b36-7c1d2e4f5a60'
const folders: string[] = []
const folder = (): string => { const made = mkdtempSync(join(tmpdir(), 'doctors-')); folders.push(made); return made }
afterEach(() => { for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true }) })

describe('the doctor chat ids', () => {
  it('has no suffix for the first conversation and @n for later ones, and reads the session back from both', () => {
    expect(doctorChatSessionId(SESSION)).toBe(`doctor-${SESSION}`)
    expect(doctorChatSessionId(SESSION, 3)).toBe(`doctor-${SESSION}@3`)
    expect(doctorSessionOf(`doctor-${SESSION}`)).toBe(SESSION)
    expect(doctorSessionOf(`doctor-${SESSION}@3`)).toBe(SESSION)
    expect(doctorSessionOf(`doctor-${SESSION}@0`)).toBeUndefined()
    expect(doctorSessionOf('doctor-not-a-session@2')).toBeUndefined()
    expect(doctorSessionOf(`session-${SESSION}`)).toBeUndefined()
  })
})

describe('the doctor conversations of a session', () => {
  it('counts the first as implied, keeps earlier ones when a new one starts, and lists every chat id for deletion', () => {
    const where = folder()
    expect(doctorChats(where, SESSION)).toMatchObject([{ generation: 1, current: true, chatSessionId: `doctor-${SESSION}` }])
    expect(nextDoctorGeneration(where)).toBe(2)
    recordDoctor(where, 1, 'Doctor', new Date('2026-12-09T10:00:00Z'))
    recordDoctor(where, 1, 'Again', new Date())
    recordDoctor(where, 2, 'Doctor 2', new Date('2026-12-09T11:00:00Z'))
    const chats = doctorChats(where, SESSION)
    expect(chats.map(chat => [chat.generation, chat.title, chat.current])).toEqual([[1, 'Doctor', false], [2, 'Doctor 2', true]])
    expect(nextDoctorGeneration(where)).toBe(3)
    expect(allDoctorChatIds(where, SESSION)).toEqual([`doctor-${SESSION}`, `doctor-${SESSION}@2`])
  })
})
