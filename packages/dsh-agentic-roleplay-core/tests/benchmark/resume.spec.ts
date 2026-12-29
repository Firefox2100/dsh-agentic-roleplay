import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadData } from './framework/index.ts'
import { readProgressFile, recoverFromTraces, resultFromTrace } from './resume.ts'
import { dataHash } from './rows-run.ts'
import { Trace, readTrace } from './trace.ts'

/**
 * A killed rows run can be picked up again: its traces are the record, so a row that reached its expectations is scored from them and a row killed halfway is run again.
 */
let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'bench-resume-')) })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

const data = loadData()
const row = data.rows.find(entry => entry.id === 'ashen-road-full-en')!

describe('a rows run picked up from its traces', () => {
  it('reads the expectations and narration of a completed trace', () => {
    const trace = Trace.open(folder, `${row.id}-1`, { id: row.id, label: 'test', language: row.language, run: 1 })
    trace.event('request', { service: 'story', say: 'hello', step: 1 })
    trace.event('response', { service: 'story', ms: 1500, raw: [{ type: 'narration', text: 'It is dark.' }] })
    trace.expect('story: narration-clean invented name', true)
    trace.expect('story: narration-lacks anachronism', false, 'phone')
    trace.note('the story could not be deleted: still loaded')
    trace.event('done')
    const result = resultFromTrace(readTrace(readFileSync(trace.file!, 'utf8')), row, data, 1, trace.file!)
    expect(result).toMatchObject({ row: row.id, language: row.language, run: 1, score: 0.5 })
    expect(result?.cleanupFailures).toEqual(['still loaded'])
    expect(result?.turns).toEqual([{ say: 'hello', seconds: 2, segments: [{ type: 'narration', text: 'It is dark.' }] }])
    expect(result?.verdicts.map(verdict => [verdict.where, verdict.expectation.type, verdict.held, verdict.found])).toEqual([
      ['story', 'narration-clean', true, undefined],
      ['story', 'narration-lacks', false, 'phone'],
    ])
  })

  it('rebuilds a step that has no response, such as a wait', () => {
    const trace = Trace.open(folder, `${row.id}-wait`, { id: row.id, label: 'test', language: row.language, run: 1 })
    trace.event('request', { service: 'story', action: 'wait', minutes: 5 })
    trace.expect('story: narration-clean text', true)
    trace.event('done')
    const result = resultFromTrace(readTrace(readFileSync(trace.file!, 'utf8')), row, data, 1, trace.file!)
    expect(result?.turns).toEqual([{ say: '(wait 5 minutes)', seconds: 300, segments: [] }])
  })

  it('keeps an aside and the next message as two separate turns', () => {
    const trace = Trace.open(folder, `${row.id}-aside`, { id: row.id, label: 'test', language: row.language, run: 1 })
    trace.event('request', { service: 'story', action: 'aside', character: 'Mara', say: 'Are you awake?' })
    trace.event('request', { service: 'story', say: 'I step outside.', step: 2 })
    trace.event('response', { service: 'story', ms: 1000, raw: [{ type: 'narration', text: 'The door closes.' }] })
    trace.expect('story: narration-clean text', true)
    trace.event('done')
    const result = resultFromTrace(readTrace(readFileSync(trace.file!, 'utf8')), row, data, 1, trace.file!)
    expect(result?.turns.map(turn => turn.say)).toEqual(['(aside to Mara) Are you awake?', 'I step outside.'])
  })

  it('ignores a trace that was killed before its expectations', () => {
    const trace = Trace.open(folder, `${row.id}-1`, { id: row.id, label: 'test', language: row.language, run: 1 })
    trace.note('the row is in progress')
    expect(resultFromTrace(readTrace(readFileSync(trace.file!, 'utf8')), row, data, 1, trace.file!)).toBeUndefined()
    expect(recoverFromTraces([row], data, folder, 1)).toEqual([])
  })

  it('resumes only traces with matching rig and row identities', () => {
    const save = (manifest: string, hash: string): void => {
      const trace = Trace.open(folder, `${row.id}-1`, { id: row.id, label: 'test', run: 1, manifest, data: hash })
      trace.event('done')
    }
    save('other-rig', dataHash(data, row))
    expect(recoverFromTraces([row], data, folder, 1, 'rig')).toEqual([])
    save('rig', 'old-fixture')
    expect(recoverFromTraces([row], data, folder, 1, 'rig')).toEqual([])
    save('rig', dataHash(data, row))
    expect(recoverFromTraces([row], data, folder, 1, 'rig')).toHaveLength(1)
  })

  it('rejects progress from another rig or from before manifests were recorded', () => {
    const file = join(folder, 'progress.json')
    writeFileSync(file, JSON.stringify({ results: [] }))
    expect(readProgressFile(file, 'rig')).toBeUndefined()
    writeFileSync(file, JSON.stringify({ manifest: 'rig', results: [] }))
    expect(readProgressFile(file, 'other-rig')).toBeUndefined()
    expect(readProgressFile(file, 'rig')).toEqual([])
  })

  it('recovers the completed rows in the order they were declared', () => {
    for (const entry of [row, data.rows.find(entry => entry.id === 'noodle-street-full-zh')!]) {
      const trace = Trace.open(folder, `${entry.id}-1`, { id: entry.id, label: 'test', language: entry.language, run: 1 })
      trace.expect('story: narration-clean text', true)
      trace.event('done')
    }
    expect(recoverFromTraces([row, data.rows.find(entry => entry.id === 'noodle-street-full-zh')!], data, folder, 1).map(result => result.row)).toEqual([row.id, 'noodle-street-full-zh'])
  })
})
