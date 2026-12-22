// Run with a disposable DSH instance. This probe does not wait for quiet between turns.
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Dsh } from './lib.mjs'

const [startupLog, output] = process.argv.slice(2)
if (!startupLog || !output) throw new Error('Usage: node eval/keeper-cadence.mjs <DSH startup log> <report.json>')
const login = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
if (!login) throw new Error('DSH startup log has no login URL')
const dsh = await Dsh.connect(login)
const story = await dsh.start({ world: 'blackwater-observatory', player: 'arthur-moore', name: 'Keeper cadence benchmark',
  settings: { diagnostics: { keepRuns: true }, images: { mode: 'manual' }, suggestions: { count: 0 } } })
const rows = []
const traces = () => JSON.parse(story.one("SELECT value FROM metadata WHERE key='trace'")?.value ?? '[]')
const pending = () => story.one('SELECT count(*) AS n FROM pending_commits').n
const record = () => writeFileSync(output, JSON.stringify({ rows, traces: traces(), pending: pending(),
  sealed: story.one('SELECT count(*) AS n FROM events WHERE sealed=1').n }, null, 2))
for (const message of [
  'I stay at the bar and look around.',
  'I ask Clara what time the festival begins.',
  'I ask who is playing music outside.',
  'I ask whether the inn serves tea.',
  'I ask where the quieter corner of the inn is.',
  'I ask whether breakfast is served here.',
  'I thank Clara and stay at the bar.',
]) {
  const before = await story.turnCount()
  const sent = Date.now()
  await dsh.api('/sessions/message', { method: 'POST', body: JSON.stringify({ id: story.id, text: message }) })
  while (await story.turnCount() <= before) {
    if (Date.now() - sent > 240_000) throw new Error(`Turn after ${before} did not finish`)
    await delay(1000)
  }
  rows.push({ turn: before + 1, deliveredMs: Date.now() - sent, pendingAtDelivery: pending() })
  record()
  console.log(`Delivered cadence probe ${rows.length}/7`)
}
const deadline = Date.now() + 180_000
while (!traces().some(trace => trace.keeperAttempts?.some(attempt => attempt.outcome === 'published')) && Date.now() < deadline) {
  await delay(1000)
}
record()
if (!traces().some(trace => trace.keeperAttempts?.some(attempt => attempt.outcome === 'published'))) {
  throw new Error('Keeper did not publish at normal backlog cadence')
}
