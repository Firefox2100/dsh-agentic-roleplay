import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { childIds, compactionRuns, helperTotals, readLog, summariseHelper, type LogRow } from './helper-logs.ts'

const rows = (ended: unknown, calls: { name: string; error?: boolean }[]): LogRow[] => [
  { type: 'subagent/descriptor', data: { agentModel: 'm1' } },
  { type: 'request/header', time: 10, data: { header: { config: { model: 'm1', maxTokens: 800, reasoningEffort: 'off' }, tools: [{ name: 'edit_records' }, { name: 'submit_result' }] } } },
  { type: 'system/message', data: { message: { content: [{ type: 'text', text: 'You are an AI agent powered by DeepSeek Harness.\n\nYou keep the story\'s records.\nMore.' }] } } },
  { type: 'user/message', data: { content: [{ type: 'text', text: 'Write down round 1.' }] } },
  { type: 'assistant/message', time: 20, data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'ok' }] } } },
  ...calls.flatMap((call, index): LogRow[] => [
    { type: 'tool/call', time: 30 + index, data: { callId: `c${index}`, name: call.name, arguments: '{"a":1}' } },
    { type: 'tool/result', time: 31 + index, data: { message: { toolCallId: `c${index}`, isError: call.error === true, content: [{ type: 'text', text: call.error === true ? 'refused' : 'done' }] } } },
  ]),
  ...ended === undefined ? [] : [{ type: 'turn/end', time: 100, data: { reason: ended } }],
]

describe('reading a helper from its own log', () => {
  it('reads a log split into several zstd frames without a zstd executable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'roleplay-helper-logs-'))
    try {
      const file = join(dir, 'session.jsonl.zstd')
      writeFileSync(file, Buffer.concat([
        zstdCompressSync(Buffer.from('{"type":"a"}\n')),
        zstdCompressSync(Buffer.from('{"type":"b"}\n')),
      ]))
      expect(readLog(file).map(row => row.type)).toEqual(['a', 'b'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('says what it was, what it did and whether it handed back a result', () => {
    const run = summariseHelper('h1', rows({ kind: 'completed' }, [{ name: 'edit_records', error: true }, { name: 'edit_records' }, { name: 'submit_result' }]))
    expect(run).toMatchObject({ id: 'h1', model: 'm1', effort: 'off', maxTokens: 800, tools: ['edit_records', 'submit_result'], role: 'You keep the story\'s records.', brief: 'Write down round 1.', ended: 'completed', submitted: true, refusals: 1, ms: 90 })
    expect(run.problem).toBeUndefined()
    expect(run.steps.map(step => step.kind)).toEqual(['thinking', 'text', 'call', 'result', 'call', 'result', 'call', 'result'])
  })

  it('distinguishes a truncated model reply from the parent ending the child', () => {
    const log = rows({ kind: 'aborted', reason: { kind: 'parent' } }, [])
    log.splice(-1, 0, { type: 'assistant/message', data: { message: { source: { replayState: { response: { stopReason: 'length' } } } } } })
    expect(summariseHelper('cut', log)).toMatchObject({ ended: 'aborted', modelStop: 'length', problem: 'ended: aborted' })
    log.splice(-1, 0, { type: 'assistant/message', data: { message: {} } })
    expect(summariseHelper('other', log).modelStop).toBeUndefined()
  })

  it('names the problem of a helper that ended badly or never handed back a result', () => {
    expect(summariseHelper('h2', rows({ kind: 'completed' }, [{ name: 'edit_records' }])).problem).toMatch(/without handing back a result/)
    expect(summariseHelper('h3', rows({ kind: 'max-tokens' }, [])).problem).toBe('ended: max-tokens')
    expect(summariseHelper('h4', rows(undefined, [])).problem).toBeUndefined()
    expect(summariseHelper('h4', rows(undefined, [])).ended).toBe('never finished')
  })

  it('does not hold a helper with a constrained reply (no submit_result tool) to handing back a result', () => {
    const structured = rows({ kind: 'completed' }, []).map(row => (row.type === 'request/header' ? { ...row, data: { header: { config: {}, tools: [] } } } : row))
    expect(summariseHelper('h5', structured).problem).toBeUndefined()
  })

  it('finds the helpers a chat started and adds them up by kind', () => {
    expect(childIds([{ type: 'subagent/catalog', data: { childId: 'a' } }, { type: 'user/message' }, { type: 'subagent/catalog', data: { childId: 'b' } }])).toEqual(['a', 'b'])
    const totals = helperTotals([summariseHelper('h1', rows({ kind: 'completed' }, [{ name: 'submit_result' }])), summariseHelper('h2', rows({ kind: 'max-tokens' }, []))])
    expect(totals).toMatchObject({ count: 2, failed: 1, ms: 180, byRole: { 'You keep the story\'s records.': { count: 2, failed: 1 } } })
  })

  it('lists successful, failed and unfinished compactions with their turn and size', () => {
    expect(compactionRuns([
      { type: 'compaction/start', data: { compactionId: 'a', turn: 4 } },
      { type: 'compaction/summary', data: { compactionId: 'a', shadowedTokenCount: 1200 } },
      { type: 'compaction/end', data: { compactionId: 'a', turn: 4 } },
      { type: 'compaction/start', data: { compactionId: 'b', turn: 7 } },
      { type: 'compaction/end', data: { compactionId: 'b', turn: 7, error: 'no summary' } },
      { type: 'compaction/start', data: { compactionId: 'c', turn: null } },
    ])).toEqual([
      { turn: 4, succeeded: true, shadowedTokens: 1200 },
      { turn: 7, succeeded: false, error: 'no summary' },
      { turn: null, succeeded: false, error: 'the compaction did not finish' },
    ])
  })
})
