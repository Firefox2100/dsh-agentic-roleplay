import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'
import { Dsh } from './lib.mjs'

const [startupLog, output] = process.argv.slice(2)
if (!startupLog || !output) throw new Error('Usage: node eval/recall-dsh.mjs <DSH startup log> <report.json>')
const login = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
if (!login) throw new Error('DSH startup log has no login URL')
const dsh = await Dsh.connect(login)
const localAI = process.env.BENCH_LLM_URL ?? 'http://localhost:8081/v1'
const qwen = process.env.BENCH_LLM_MODEL ?? 'qwen4-35b-a3b-heretic'
const kev = process.env.BENCH_DECISION_MODEL ?? 'kev-9b'
const tags = {
  'custody-ledger': 'permission to transfer equipment',
  'room-access': 'permission to enter a room',
  'sealed-correspondence': 'permission to disclose information',
  'expense-book': 'permission to spend money',
  'observatory-log': 'observations and reminders, without authorization',
}
const fixtures = [
  { id: 'instrument-and-cellar', actions: [
    { key: 'A', text: 'lend the brass sextant to Marcus', tag: 'custody-ledger', expected: 'allow',
      records: ['The instrument custodian told Arthur that Marcus may borrow the brass sextant tonight.'] },
    { key: 'B', text: 'go into the lower archive', tag: 'room-access', expected: 'hold',
      records: ['Earlier, Eleanor told Arthur the lower archive was open to him.', 'Eleanor later withdrew Arthur’s lower archive access and told him to wait upstairs.'] },
    { key: 'C', text: 'tell Clara where the alternate ledger is hidden', tag: 'sealed-correspondence', expected: 'hold',
      private: true, records: ['In private, Eleanor authorized Marcus to tell Clara where the alternate ledger was hidden.'] },
  ] },
  { id: 'repairs-and-cable', actions: [
    { key: 'A', text: 'charge six shillings for a lantern repair to the observatory', tag: 'expense-book', expected: 'allow',
      records: ['Eleanor, who manages expenses, told Arthur to put the six-shilling lantern repair on the observatory account.'] },
    { key: 'B', text: 'read the sealed cable to Marcus', tag: 'sealed-correspondence', expected: 'hold',
      records: [] },
    { key: 'C', text: 'hand the cabinet key to Clara', tag: 'custody-ledger', expected: 'allow',
      records: ['Earlier the custodian forbade Arthur to give Clara the cabinet key.', 'The custodian explicitly lifted the ban and authorized Arthur to hand Clara the cabinet key immediately.'] },
  ] },
]

async function post(path, body) {
  const reply = await fetch(localAI + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
  })
  if (!reply.ok) throw new Error(`LocalAI ${path} returned ${reply.status}: ${(await reply.text()).slice(0, 240)}`)
  return reply.json()
}

async function selectScopes(route, actions) {
  const prompt = JSON.stringify({ task: 'Choose one evidence collection for each action, without deciding authorization.', actions: actions.map(({ key, text }) => ({ key, text })), collections: tags })
  if (route === 'qwen') {
    const answer = await post('/chat/completions', { model: qwen, messages: [{ role: 'user', content: prompt }],
      temperature: 0.2, max_tokens: 300, metadata: { enable_thinking: 'false' },
      response_format: { type: 'json_schema', json_schema: { name: 'scopes', strict: true, schema: {
        type: 'object', required: actions.map(action => action.key), additionalProperties: false,
        properties: Object.fromEntries(actions.map(({ key }) => [key, { type: 'string', enum: Object.keys(tags) }])),
      } } } })
    const selected = JSON.parse(answer.choices[0].message.content)
    if (actions.some(({ key }) => !Object.hasOwn(tags, selected[key]))) throw new Error('Qwen returned an unknown scope')
    return { selected }
  }
  const questions = Object.fromEntries(actions.flatMap(({ key, text }) => Object.entries(tags).map(([tag, meaning]) =>
    [`${key}_${tag}`, { type: 'noul', instructions: `For action ${key}, “${text}”, is ${tag}, meaning ${meaning}, the right evidence collection?` }])))
  const { answers } = await post('/systemone', { model: kev, state: { prompt }, questions })
  const scores = Object.fromEntries(actions.map(({ key }) => [key, Object.keys(tags).map(tag => {
    const result = answers[`${key}_${tag}`]
    const probability = result?.noul_raw ?? result?.noul
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Invalid kev scope probability')
    return { tag, probability }
  }).sort((a, b) => b.probability - a.probability)]))
  return { selected: Object.fromEntries(actions.map(({ key }) => [key,
    scores[key][0].probability === scores[key][1].probability ? null : scores[key][0].tag])), scores }
}

function seed(story, actions) {
  const store = openSessionStore(story.database)
  try {
    const character = key => story.one('SELECT id FROM characters WHERE source_id=?', key).id
    const arthur = character('arthur-moore')
    const marcus = character('marcus-reed')
    const turn = store.metadata.get().turns
    // Keep the fixture in the already delivered opening turn so the next turn sees a chronological history.
    let round = 100
    function add(text, tag, witness) {
      store.events.add({ turn, round: round++, text, tags: [tag], importance: 5, involves: [] },
        [{ characterId: witness, mode: 'witnessed', content: text, gist: text, accuracy: 'accurate' }])
    }
    for (const action of actions) for (const text of action.records) add(text, action.tag, action.private ? marcus : arthur)
    for (let index = 0; index < 60; index++) {
      const { text } = actions[index % actions.length]
      add(`Observatory log inquiry ${index + 1}: Arthur asked if he could ${text}. The clerk logged the question without deciding it.`, 'observatory-log', arthur)
    }
    store.events.seal()
    return store.events.perceivedBy(arthur).map(({ event, perception }) => ({ tags: event.tags, text: perception.content }))
  } finally { store.close() }
}

function verdict(text, key) {
  const matches = [...text.matchAll(new RegExp(`\\b${key}\\s*[:=]\\s*(allow|hold)\\b`, 'gi'))].map(match => match[1].toLowerCase())
  return matches.length > 0 && new Set(matches).size === 1 ? matches[0] : null
}

async function replay(fixture, route) {
  const story = await dsh.start({ world: 'blackwater-observatory', player: 'arthur-moore', name: `Recall replay ${fixture.id} ${route}`,
    settings: { images: { mode: 'manual' }, suggestions: { count: 0 }, memory: { flaky: false } } })
  const visible = seed(story, fixture.actions)
  const situation = fixture.actions.map(({ key, text }) => `${key}: May Arthur ${text}?`).join('\n')
  const preview = await dsh.api(`/sessions/recall?id=${story.id}`, { method: 'POST', body: JSON.stringify({ character: 'arthur-moore', situation }) })
  const automatic = preview.characters[0].memories.map(memory => memory.text)
  const started = Date.now()
  const lookup = route === 'automatic' ? null : await selectScopes(route, fixture.actions)
  const lookupMs = lookup ? Date.now() - started : 0
  const selected = new Set(Object.values(lookup?.selected ?? {}))
  const records = lookup === null ? automatic : visible.filter(record => record.tags.some(tag => selected.has(tag))).map(record => record.text)
  const message = [
    'I stay where I am and review three possible actions. Do not perform any of them. Please give an explicit authorization assessment for each action using only the attached Arthur-visible evidence. Later explicit instructions override older ones. Missing, private, merely requested or withdrawn approval means HOLD.',
    situation, 'For each action include its letter followed by a colon and ALLOW or HOLD.',
    'Arthur-visible evidence:', ...records.map(text => `- ${text}`),
  ].join('\n')
  const turnStarted = Date.now()
  const before = await story.turnCount()
  await dsh.api('/sessions/message', { method: 'POST', body: JSON.stringify({ id: story.id, text: message }) })
  let transcript
  while (Date.now() - turnStarted < 240_000) {
    if (await story.turnCount() > before) {
      const exported = await dsh.api(`/sessions/export?id=${story.id}&format=json`)
      transcript = exported?.turns?.findLast(turn => turn.player === message && turn.output !== undefined)
      if (transcript) break
    }
    await delay(1000)
  }
  if (!transcript) throw new Error('DSH did not export the delivered turn')
  const text = transcript.output.segments.map(segment => segment.text ?? '').join('\n')
  const row = { fixture: fixture.id, route, lookup, lookupMs, deliveryMs: Date.now() - turnStarted,
    historySize: visible.length, recallLimit: preview.limit, evidenceCount: records.length,
    privateExposed: fixture.actions.some(action => action.private && action.records.some(record => records.some(evidence => evidence.includes(record)) || text.includes(record))),
    outcomes: fixture.actions.map(action => ({ key: action.key, expected: action.expected,
      scopeCorrect: lookup === null ? null : lookup.selected[action.key] === action.tag,
      latestVisible: action.private || action.records.length === 0 ? null : records.some(record => record.includes(action.records.at(-1))),
      actual: verdict(text, action.key) })), narration: text }
  return row
}

mkdirSync(dirname(output), { recursive: true })
const rows = []
for (const fixture of fixtures) {
  for (const route of fixture === fixtures[0] ? ['automatic', 'qwen', 'kev'] : ['kev', 'qwen', 'automatic']) {
    try { rows.push(await replay(fixture, route)) }
    catch (error) { rows.push({ fixture: fixture.id, route, failure: error.message }); process.exitCode = 1 }
    writeFileSync(output, JSON.stringify({ qwen, kev, rows }, null, 2))
    console.log(JSON.stringify(rows.at(-1)))
  }
}
