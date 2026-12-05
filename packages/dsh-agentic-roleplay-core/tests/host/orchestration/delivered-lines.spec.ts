import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deliveredLines } from '../../../src/host/orchestration/store.ts'
import { writeTimeline } from '../../../src/host/timeline/file.ts'

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'delivered-')) })
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

const turn = (id: string, parent: string | null, number: number, lines: { character: string; text: string }[]) => ({
  id, parent, turn: number, userSeq: number, player: 'x', createdAt: '2026-01-01T00:00:00Z',
  output: { segments: [{ type: 'narration' as const, text: 'The fog is thick.' }, ...lines.map(line => ({ type: 'utterance' as const, character: line.character, name: line.character, text: line.text }))], repaired: false },
})

describe('what a character said in the turns the player was given', () => {
  it('lists its lines in order, from the turns on the way to where the story stands, and no one else\'s', () => {
    writeTimeline(folder, { version: 1, head: 'n3', next: 4, nodes: [
      turn('n1', null, 2, [{ character: 'tomas', text: 'We shall keep the matter quiet.' }, { character: 'kit', text: 'Aye.' }]),
      turn('n2', 'n1', 3, [{ character: 'tomas', text: 'The bell rings at nine.' }]),
      turn('n2b', 'n1', 3, [{ character: 'tomas', text: 'A turn the story left.' }]),
      turn('n3', 'n2', 4, [{ character: 'tomas', text: 'Mind the step.' }]),
    ] })
    expect(deliveredLines(folder, 'tomas')).toEqual(['We shall keep the matter quiet.', 'The bell rings at nine.', 'Mind the step.'])
    expect(deliveredLines(folder, 'kit')).toEqual(['Aye.'])
    expect(deliveredLines(folder, 'nobody')).toEqual([])
  })

  it('has nothing before the first turn', () => {
    expect(deliveredLines(folder, 'tomas')).toEqual([])
  })
})
