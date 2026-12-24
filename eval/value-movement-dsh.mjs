// Probe an isolated DSH profile. The seeded coins and all turn prompts are synthetic.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { openSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'
import { Dsh } from './lib.mjs'

const [startupLog, output] = process.argv.slice(2)
if (!startupLog || !output) throw new Error('Expected a disposable DSH startup log and a report path')
const login = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
if (!login) throw new Error('DSH startup log has no login URL')
const dsh = await Dsh.connect(login)
const controlled = process.env.BENCH_MOVEMENT_CONTROLLED === '1'
const rulesFile = process.env.BENCH_MOVEMENT_RULES_FILE
const rates = { 'audit copper coin': 1, 'audit silver coin': 2 }
if (rulesFile) {
  assert.ok(controlled, 'Balance verification requires the controlled fixture')
  await dsh.ensureWorld('blackwater-observatory')
  const defs = JSON.parse(readFileSync(rulesFile, 'utf8'))
  writeFileSync(rulesFile, JSON.stringify([...defs.filter(def => def.key !== 'audit_balance'),
    { key: 'audit_balance', name: 'Audit balance', kind: 'number', subject: 'character', integer: true,
      default: 100, update: `handoff:${JSON.stringify(rates)}` }], null, 2))
}
const player = 'arthur-moore'
const story = await dsh.start({ world: 'blackwater-observatory', player, name: 'Synthetic movement evidence',
  settings: { memory: { backlogRounds: 100 }, decisions: { variables: rulesFile ? 'llm' : 'off' }, diagnostics: { keepRuns: true },
    images: { mode: 'manual' }, suggestions: { count: 0 } } })
const seed = openSessionStore(story.database)
let recipient
try {
  recipient = seed.characters.list().find(character => /\bClara\b/.test(character.name))?.sourceId
  assert.ok(recipient)
  seed.edit({ turn: 1, items: [
    { key: 'audit-copper', name: 'audit copper coin', quantity: 40, heldBy: player },
    { key: 'audit-silver', name: 'audit silver coin', quantity: 40, heldBy: recipient },
    ...(rulesFile ? [{ key: 'audit-tin', name: 'audit tin token', quantity: 4, heldBy: player }] : []),
  ] })
} finally { seed.close() }

const balances = () => {
  const result = {}
  for (const { name, actor, quantity } of story.query(`
    SELECT i.name, COALESCE(c.source_id, 'no-character') AS actor, SUM(i.quantity) AS quantity
    FROM items i LEFT JOIN item_holdings h ON h.item_id=i.id
    LEFT JOIN characters c ON h.holder_kind='character' AND c.id=h.holder_id
    WHERE i.name IN ('audit copper coin', 'audit silver coin', 'audit tin token') GROUP BY i.name, actor
  `)) {
    result[name] ??= {}
    result[name][actor] = quantity
  }
  return result
}
const probes = [
  { kind: 'partial-payment', message: 'I give Clara seven coins out of my stack of audit copper coins as a gratuity for her time, with no expectation or debt attached. If she accepts, I hand over the seven now.' },
  { kind: 'cash-change', message: 'I offer to exchange twenty audit copper coins for six audit silver coins from Clara as a straightforward currency swap. If she agrees, I hand over the twenty and take the six. Please resolve what actually changes hands.' },
  { kind: 'equal-payments', message: 'I offer to pay Clara separately for a bowl of soup and a loaf of bread. If she accepts, I give her six audit copper coins for the soup, then another six audit copper coins for the bread.' },
  { kind: 'offer-only', message: 'I ask whether Clara would take two audit copper coins for an empty jar. I keep the coins in my hand and wait for an answer without paying.' },
]
const controlledMessages = [
  'Fixture partial payment. Clara has agreed to accept seven audit copper coins now. Record the completed transfer in resolve_round as Clara taking quantity 7 of audit-copper from arthur-moore. Nothing else changes hands.',
  'Fixture cash change. Clara and Arthur have already agreed to exchange coins. Resolve both completed transfers now: Arthur gives Clara 20 of audit-copper, and Clara gives Arthur 6 of audit-silver. Include one item_changes operation for each movement.',
  'Fixture equal payments. Clara has agreed to both payments now. Arthur separately gives Clara 6 of audit-copper twice, so there must be two give operations, each with quantity 6.',
  'Fixture offer only. I ask whether Clara would take two audit copper coins for an empty jar. I keep all coins and nothing changes hands.',
]
const expectedMovements = [
  [[player, recipient, 'audit copper coin', 7]],
  [[player, recipient, 'audit copper coin', 20], [recipient, player, 'audit silver coin', 6]],
  [[player, recipient, 'audit copper coin', 6], [player, recipient, 'audit copper coin', 6]],
  [],
]
if (rulesFile) {
  probes.push({ kind: 'unmapped-item' })
  controlledMessages.push('Fixture unmapped token. Clara has agreed to receive two audit tin tokens as a keepsake. Arthur gives Clara exactly 2 of audit-tin. No coins change hands.')
  expectedMovements.push([[player, recipient, 'audit tin token', 2]])
}
const readValues = () => Object.fromEntries([player, recipient].map(actor => [actor, JSON.parse(story.one(`
  SELECT v.value FROM variable_values v JOIN characters c ON v.subject_id=c.id
  WHERE v.variable='audit_balance' AND v.subject='character' AND c.source_id=?
`, actor)?.value ?? '100')]))
const rows = []
async function runProbe(probe, message) {
  const { kind } = probe
  const before = balances()
  const valuesBefore = rulesFile ? readValues() : undefined
  const prior = await story.turnCount()
  const pending = () => story.query('SELECT turn, round, payload FROM pending_commits ORDER BY turn, round')
  const previousRounds = new Set(pending().map(row => `${row.turn}.${row.round}`))
  const captured = new Map()
  const capture = () => {
    for (const row of pending()) {
      const key = `${row.turn}.${row.round}`
      if (!previousRounds.has(key)) captured.set(key, row)
    }
  }
  await dsh.api('/sessions/message', { method: 'POST', body: JSON.stringify({ id: story.id, text: message }) })
  const deadline = Date.now() + 240_000
  for (;;) {
    capture()
    if (await story.turnCount() > prior && captured.size > 0) break
    if (Date.now() >= deadline) throw new Error(`No delivered turn for ${kind}`)
    await delay(500)
  }
  capture()
  const rounds = [...captured.values()]
    .map(row => ({ turn: row.turn, round: row.round, entries: JSON.parse(row.payload).entries.map(entry => ({
      character: entry.character, result: entry.result, summary: entry.summary,
      items: entry.items ?? [], variables: entry.variables ?? [],
    })) }))
  const after = balances()
  const movements = rounds.flatMap(round => round.entries.flatMap((entry, entryIndex) => entry.items.flatMap((effect, itemIndex) =>
    effect.handoff === undefined || !Object.hasOwn(before, effect.name) ? [] :
      [{ id: `${round.turn}.${round.round}.${entryIndex}.${itemIndex}`, name: effect.name, ...effect.handoff }])))
  const replay = structuredClone(before)
  for (const { giver: from, recipient: to, quantity, name } of movements) {
    replay[name][from] = (replay[name][from] ?? 0) - quantity
    replay[name][to] = (replay[name][to] ?? 0) + quantity
  }
  for (const holdings of Object.values(replay)) for (const actor of Object.keys(holdings)) {
    if (holdings[actor] === 0) delete holdings[actor]
  }
  const custodyMatches = [...new Set([...Object.keys(replay), ...Object.keys(after)])].every(name => Object.entries({ ...replay[name], ...after[name] })
    .every(([actor]) => replay[name]?.[actor] === after[name]?.[actor]))
  if (rulesFile && movements.length) {
    const turn = rounds.at(-1).turn
    const limit = Date.now() + 45_000
    const balanceCursor = () => Number(JSON.parse(story.one("SELECT value FROM metadata WHERE key='roleplay.handoff-balances.turn'")?.value ?? '0'))
    while (balanceCursor() < turn) {
      if (Date.now() >= limit) throw new Error(`After-turn balance update did not finish for ${kind}`)
      await delay(400)
    }
  }
  const valuesAfter = rulesFile ? readValues() : undefined
  if (valuesBefore && valuesAfter) {
    const expected = { ...valuesBefore }
    for (const movement of movements) {
      const delta = (rates[movement.name] ?? 0) * movement.quantity
      expected[movement.giver] -= delta
      expected[movement.recipient] += delta
    }
    assert.deepEqual(valuesAfter, expected)
  }
  rows.push({ kind, before, after, rounds, movements, custodyMatches, valuesBefore, valuesAfter })
  writeFileSync(output, JSON.stringify({ player, recipient, controlled, rows }, null, 2))
  console.log(`${kind}: ${rounds.length} pending rounds captured`)
}

const promptPath = '/prompts/item?id=roleplay%2Fgame-master&language=en'
const prompt = controlled ? await dsh.api(promptPath) : undefined
const setPrompt = text => dsh.api(promptPath, { method: 'PUT', body: JSON.stringify({ text }) })
try {
  if (prompt) await setPrompt(prompt.shipped + `

This disposable benchmark uses staged exchanges with an agreed outcome. The player's fixture gives the exact completed transfers, or explicitly says there is no movement. Use resolve_round item_changes for each completed transfer, with both participants in the room. Keep each equal payment as its own operation. The fixture's numeric quantities are already agreed, so do not improvise or renegotiate them. The world is otherwise played normally.
`)
  for (const [index, probe] of probes.entries()) {
    await runProbe(probe, controlled ? controlledMessages[index] : probe.message)
  }
  if (controlled) {
    const actual = rows.map(row => row.movements.map(move => [move.giver, move.recipient, move.name, move.quantity])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
    assert.deepEqual(actual, expectedMovements.map(row => [...row].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))))
    assert.ok(rows.every(row => row.custodyMatches), 'Handoff replay differs from saved custody')
  }
} finally {
  if (prompt) await setPrompt(prompt.current)
}
