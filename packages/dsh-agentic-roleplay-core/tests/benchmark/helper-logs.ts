import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** One row of a DSH session log. */
export interface LogRow {
  type: string
  time?: number
  data?: Record<string, unknown>
}

export interface CompactionRun {
  turn: number | null
  succeeded: boolean
  shadowedTokens?: number
  error?: string
}

/** Completed and failed compaction attempts in a chat log, in the order they started. */
export function compactionRuns(rows: readonly LogRow[]): CompactionRun[] {
  const summaries = new Map(rows.filter(row => row.type === 'compaction/summary').map(row => [String(row.data?.['compactionId']), row.data]))
  const ends = new Map(rows.filter(row => row.type === 'compaction/end').map(row => [String(row.data?.['compactionId']), row.data]))
  return rows.filter(row => row.type === 'compaction/start').map(row => {
    const id = String(row.data?.['compactionId'])
    const summary = summaries.get(id)
    const end = ends.get(id)
    const error = typeof end?.['error'] === 'string' ? end['error'] : end === undefined ? 'the compaction did not finish' : undefined
    return {
      turn: typeof row.data?.['turn'] === 'number' ? row.data['turn'] : null,
      succeeded: summary !== undefined && error === undefined,
      ...typeof summary?.['shadowedTokenCount'] === 'number' ? { shadowedTokens: summary['shadowedTokenCount'] } : {},
      ...error === undefined ? {} : { error },
    }
  })
}

/** What one helper (a character, the record keeper, the world author, a suggester ...) did, from its own session log: the whole story of one run, for finding why it failed. */
export interface HelperRun {
  id: string
  model?: string
  effort?: string
  maxTokens?: number
  tools: string[]
  /** The first words of its instructions: what kind of helper it was. */
  role: string
  persona: string
  brief: string
  /** Everything it said, in order: text, thinking and the calls it made with their results. */
  steps: { kind: 'text' | 'thinking' | 'call' | 'result'; text: string; name?: string; error?: boolean }[]
  /** How its last turn ended: `completed`, `never finished` (still running when the story was removed) or the reason it did not complete. */
  ended: string
  /** Provider stop on the last assistant message, independent of DSH's turn termination. */
  modelStop?: string
  /** Whether it handed back a result (`submit_result` was called and accepted). */
  submitted: boolean
  refusals: number
  ms: number
  /** When its first and last log rows were written, in epoch milliseconds: from the log, not from when the benchmark read it. */
  startedAt?: number
  endedAt?: number
  /** A sentence on what went wrong, when something did. */
  problem?: string
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {})
const textOf = (content: unknown): string => (Array.isArray(content) ? content.map(part => String(record(part)['text'] ?? '')).join('') : '')

/**
 * The length of the zstd frame at `start`. Node decodes one frame per call, while a DSH session log
 * is a sequence of frames; walking the frame headers finds each one without a `zstd` executable.
 */
function zstdFrameLength(data: Buffer, start: number): number {
  const magic = data.readUInt32LE(start)
  if ((magic & 0xFFFFFFF0) === 0x184D2A50) { const size = data.readUInt32LE(start + 4); return 8 + size }
  if (magic !== 0xFD2FB528) throw new Error(`not a zstd frame at byte ${start}`)
  let offset = start + 4
  const descriptor = data[offset++]!
  const contentSizeFlag = descriptor >> 6
  const singleSegment = (descriptor & 0x20) !== 0
  const dictionaryFlag = descriptor & 0x03
  if (!singleSegment) offset += 1
  offset += [0, 1, 2, 4][dictionaryFlag]!
  offset += contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : [0, 2, 4, 8][contentSizeFlag]!
  for (;;) {
    const header = data.readUIntLE(offset, 3)
    offset += 3
    const type = (header >> 1) & 0x03
    const size = header >> 3
    if (type === 3) throw new Error('reserved zstd block type')
    offset += type === 1 ? 1 : size
    if ((header & 0x01) === 1) break
  }
  if ((descriptor & 0x04) !== 0) offset += 4
  return offset - start
}

/** The log of a session file, decoded; every zstd frame in it is decompressed. */
export function readLog(file: string): LogRow[] {
  const data = readFileSync(file)
  const chunks: Buffer[] = []
  for (let offset = 0; offset < data.length;) {
    const length = zstdFrameLength(data, offset)
    chunks.push(zstdDecompressSync(data.subarray(offset, offset + length)))
    offset += length
  }
  return Buffer.concat(chunks).toString('utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as LogRow)
}

/** The ids of the helpers a session started, in order. */
export const childIds = (rows: readonly LogRow[]): string[] => rows.flatMap(row => (row.type === 'subagent/catalog' && typeof row.data?.['childId'] === 'string' ? [row.data['childId']] : []))

/** One helper run, from its log. */
export function summariseHelper(id: string, rows: readonly LogRow[]): HelperRun {
  const header = record(record(rows.find(row => row.type === 'request/header')?.data)['header'])
  const config = record(header['config'])
  const descriptor = record(rows.find(row => row.type === 'subagent/descriptor')?.data)
  const system = textOf(record(record(rows.find(row => row.type === 'system/message')?.data)['message'])['content'])
  const brief = textOf(rows.find(row => row.type === 'user/message')?.data?.['content'])
  const steps: HelperRun['steps'] = []
  let refusals = 0
  let submitted = false
  const pending = new Map<string, string>()
  for (const row of rows) {
    const data = record(row.data)
    if (row.type === 'assistant/message') {
      for (const part of Array.isArray(record(data['message'])['content']) ? record(data['message'])['content'] as unknown[] : []) {
        const entry = record(part)
        if (entry['type'] === 'reasoning') steps.push({ kind: 'thinking', text: String(entry['text'] ?? '') })
        else if (entry['type'] === 'text') steps.push({ kind: 'text', text: String(entry['text'] ?? '') })
      }
    } else if (row.type === 'tool/call') {
      const name = String(data['name'] ?? '')
      pending.set(String(data['callId']), name)
      steps.push({ kind: 'call', name, text: typeof data['arguments'] === 'string' ? data['arguments'] : JSON.stringify(data['arguments']) })
    } else if (row.type === 'tool/result') {
      const message = record(data['message'])
      const name = pending.get(String(message['toolCallId']))
      const error = message['isError'] === true
      if (error) refusals += 1
      else if (name === 'submit_result') submitted = true
      steps.push({ kind: 'result', ...name === undefined ? {} : { name }, error, text: textOf(message['content']) })
    }
  }
  const last = [...rows].reverse().find(row => row.type === 'turn/end')
  const reply = record(rows.findLast(row => row.type === 'assistant/message')?.data?.['message'])
  const replay = record(record(reply['source'])['replayState'])
  const modelStop = record(replay['response'])['stopReason']
  const reason = record(record(last?.data)['reason'])
  const ended = last === undefined ? 'never finished' : String(reason['kind'] ?? 'unknown')
  const times = rows.flatMap(row => (typeof row.time === 'number' && row.time > 0 ? [row.time] : []))
  const tools = (Array.isArray(header['tools']) ? header['tools'] as unknown[] : []).map(tool => String(record(tool)['name'] ?? ''))
  // a helper whose tools have no `submit_result` answers with a constrained reply: its last text is the result
  const structured = !tools.includes('submit_result')
  const problem = ended === 'never finished' ? undefined : ended !== 'completed' ? `ended: ${ended}` : !submitted && !structured ? 'finished without handing back a result' : undefined
  return {
    id, ...typeof config['model'] === 'string' ? { model: config['model'] } : typeof descriptor['agentModel'] === 'string' ? { model: descriptor['agentModel'] } : {},
    ...typeof config['reasoningEffort'] === 'string' ? { effort: config['reasoningEffort'] } : {},
    ...typeof config['maxTokens'] === 'number' ? { maxTokens: config['maxTokens'] } : {},
    tools, role: system.replace(/^You are an AI agent powered by DeepSeek Harness\.\s*/, '').split(/\n/)[0]!.slice(0, 120), persona: system, brief, steps, ended, submitted, refusals,
    ms: times.length < 2 ? 0 : Math.max(...times) - Math.min(...times),
    ...times.length === 0 ? {} : { startedAt: Math.min(...times), endedAt: Math.max(...times) },
    ...problem === undefined ? {} : { problem },
    ...typeof modelStop === 'string' ? { modelStop } : {},
  }
}

/** Where a session's folder is, whichever project it is filed under. */
export function findSessionLog(sessionsBase: string, id: string): string | undefined {
  if (!existsSync(sessionsBase)) return undefined
  for (const folder of readdirSync(sessionsBase)) {
    const file = join(sessionsBase, folder, id, 'session.v4.jsonl.zstd')
    if (existsSync(file)) return file
  }
  return undefined
}

/** Every helper the chat started: summarised, and each raw log copied to `keepTo` when given. */
export function collectHelpers(chatRows: readonly LogRow[], sessionsBase: string, keepTo?: string): HelperRun[] {
  const runs: HelperRun[] = []
  for (const id of childIds(chatRows)) {
    const file = findSessionLog(sessionsBase, id)
    if (file === undefined) continue
    runs.push(summariseHelper(id, readLog(file)))
    if (keepTo !== undefined) { mkdirSync(keepTo, { recursive: true }); copyFileSync(file, join(keepTo, `${id}.jsonl.zstd`)) }
  }
  return runs
}

/** What the helpers of a run add up to, for the results file. */
export function helperTotals(runs: readonly HelperRun[]): { count: number; failed: number; refusals: number; ms: number; byRole: Record<string, { count: number; failed: number }> } {
  const byRole: Record<string, { count: number; failed: number }> = {}
  for (const run of runs) {
    const entry = byRole[run.role] ??= { count: 0, failed: 0 }
    entry.count += 1
    if (run.problem !== undefined) entry.failed += 1
  }
  return { count: runs.length, failed: runs.filter(run => run.problem !== undefined).length, refusals: runs.reduce((sum, run) => sum + run.refusals, 0), ms: runs.reduce((sum, run) => sum + run.ms, 0), byRole }
}
