import type { JsonValue, PlotProgress } from 'dsh-roleplay-model'
import { describe, expect, it } from 'vitest'
import { readTurnStart } from '../../../src/host/clock/turn-start.ts'
import { plotProgressOf, PLOT_PROGRESS_CODEC } from '../../../src/host/pacing/director.ts'
import { clearMetadata, readMetadata, writeMetadata, type MetadataStore } from '../../../src/host/storage/metadata.ts'

class Memory implements MetadataStore {
  readonly values = new Map<string, JsonValue>()
  getValue(key: string): JsonValue | undefined { return this.values.get(key) }
  setValue(key: string, value: JsonValue): void { this.values.set(key, value) }
  deleteValue(key: string): boolean { return this.values.delete(key) }
}

const progress = (id: string): PlotProgress => ({
  plot: {
    id,
    name: id,
    premise: 'a premise',
    themes: [],
    hooks: [],
    developments: [],
    stakes: [],
    resolutions: [],
    participants: [],
    start: 'dormant',
    pacing: { quietTurns: 1, cooldownTurns: 1, cooldownDays: 1 },
  },
  status: 'available',
  introduced: [],
  rejected: [],
  lastNudgeTurn: 0,
})

describe('a story value kept in metadata', () => {
  it('round-trips through its codec and is cleared on request', () => {
    const metadata = new Memory()
    expect(readMetadata(metadata, PLOT_PROGRESS_CODEC)).toBeUndefined()
    writeMetadata(metadata, PLOT_PROGRESS_CODEC, [progress('a')])
    expect(readMetadata(metadata, PLOT_PROGRESS_CODEC)).toEqual([progress('a')])
    clearMetadata(metadata, PLOT_PROGRESS_CODEC)
    expect(metadata.getValue('roleplay.pacing.plots')).toBeUndefined()
  })

  it('drops a corrupt plot instead of breaking the turn that reads it', () => {
    const metadata = new Memory()
    metadata.setValue('roleplay.pacing.plots', [progress('kept'), { plot: { id: 'broken' } }, null, 'text'] as unknown as JsonValue)
    expect(plotProgressOf(metadata).map(entry => entry.plot.id)).toEqual(['kept'])
  })

  it('treats a stored turn start of the wrong shape as no start at all', () => {
    const metadata = new Memory()
    metadata.setValue('roleplay.turn.start', { turn: 'three', started: {} } as unknown as JsonValue)
    expect(readTurnStart({ metadata })).toBeUndefined()
  })
})
