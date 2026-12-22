// Run against a throwaway DSH profile configured for the model under test.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Dsh } from './lib.mjs'

const [startupLog, output] = process.argv.slice(2)
if (startupLog === undefined || output === undefined) throw new Error('Usage: node eval/keeper-live.mjs <DSH startup log> <report.json>')
const url = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
if (url === undefined) throw new Error('DSH startup log has no login URL')
const dsh = await Dsh.connect(url)
mkdirSync(dirname(output), { recursive: true })
const rows = []
const selected = process.env.BENCH_KEEPER_CASE
if (selected !== undefined && !['observation', 'conversation'].includes(selected)) throw new Error('BENCH_KEEPER_CASE must be observation or conversation')
for (const [fixture, text] of [
  ['observation', 'I stay at the bar and look around to see who is here.'],
  ['conversation', 'I stay at the bar, greet Clara Whitlock and ask whether she has heard about the missing director.'],
]) {
  if (selected !== undefined && selected !== fixture) continue
  const story = await dsh.start({ world: 'blackwater-observatory', player: 'arthur-moore', name: `Keeper verification benchmark ${fixture}`,
    settings: { diagnostics: { keepRuns: true }, images: { mode: 'manual' }, suggestions: { count: 0 }, memory: { backlogRounds: 1 } } })
  const began = Date.now()
  await dsh.api('/sessions/message', { method: 'POST', body: JSON.stringify({ id: story.id, text }) })
  let firstOutputMs
  let attempt
  while (Date.now() - began < 360_000) {
    const trace = JSON.parse(story.one("SELECT value FROM metadata WHERE key='trace'")?.value ?? '[]').at(-1)
    if (trace?.delivery?.outputMs !== undefined) firstOutputMs = trace.delivery.outputMs
    attempt = trace?.keeperAttempts?.at(-1)
    if (attempt !== undefined) break
    await delay(1200)
  }
  const keepers = []
  for (const entry of (await story.activity()).filter(entry => entry.label === 'record keeper')) {
    const details = entry.run === undefined ? undefined : await dsh.api(`/sessions/activity/run?id=${story.id}&run=${entry.run}`)
    keepers.push({ error: entry.error, requests: entry.requests?.length, tools: details?.calls.map(call => ({
      tool: call.tool, failed: call.failed, requestedReceipt: call.tool === 'edit_records' && /"read_back"\s*:\s*true/.test(call.args),
      returnedReceipt: call.tool === 'edit_records' && call.outcome.includes('"checked_revision"'),
    })) })
  }
  const row = { fixture, firstOutputMs, attempt, keepers,
    pending: story.one('SELECT count(*) AS n FROM pending_commits').n,
    sealed: story.one('SELECT count(*) AS n FROM events WHERE sealed=1').n,
    place: story.one("SELECT l.source_id AS place FROM placements p JOIN characters c ON c.id=p.entity_id JOIN locations l ON l.id=p.location_id WHERE p.kind='character' AND c.control='player'")?.place }
  rows.push(row)
  writeFileSync(output, JSON.stringify({ rows }, null, 2))
  console.log(JSON.stringify(row))
  if (attempt?.outcome !== 'published' || row.pending !== 0 || row.sealed === 0 || row.place !== 'iron-stag-bar') process.exitCode = 1
}
