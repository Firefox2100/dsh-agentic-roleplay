import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { changeItem, openSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'
import { Dsh, Story } from './lib.mjs'

const [startupLog, output] = process.argv.slice(2)
if (!startupLog || !output) throw new Error('Usage: node eval/keeper-tags-dsh.mjs <startup log> <report.json>')
const capturePath = process.env.BENCH_KEEPER_TAG_CAPTURE
const base = process.env.BENCH_LLM_URL ?? 'http://localhost:8081/v1'
const models = { qwen: process.env.BENCH_LLM_MODEL ?? 'qwen4-35b-a3b-heretic', kev: process.env.BENCH_DECISION_MODEL ?? 'kev-9b' }
const tagFixtures = [
  { id: 'telegram-and-ridge', message: 'At the bar, I ask Clara Whitlock whether the village has a telegraph office and whether the ridge path is safe after sunset. I stay here.', probes: [
    ['Where did Clara say a telegram could be sent?', /telegraph|telegram/i],
    ['What did Clara say about walking the ridge after sunset?', /ridge|after dark|after sunset/i],
  ] },
  { id: 'lantern-and-ledger', message: 'I stay at the bar and ask Clara Whitlock if she lends spare lanterns and whether visitors can look at the inn guest ledger.', probes: [
    ['What did Clara say about borrowing a lantern?', /lantern/i],
    ['What did Clara say about looking at the inn guest book?', /ledger|guest\s*(book|register)/i],
  ] },
  { id: 'carriage-and-breakfast', message: 'I ask Clara Whitlock when I can hire a carriage and whether the inn serves breakfast to visitors. I remain at the bar.', probes: [
    ['What did Clara say about hiring a carriage?', /carriage|coach/i],
    ['What did Clara say about breakfast at the inn?', /breakfast/i],
  ] },
]
const rulingsOnly = process.env.BENCH_KEEPER_RULINGS_CAPTURE === '1'
const rulingFixtures = [
  { id: 'inn-equipment', message: 'At the bar, I ask Clara Whitlock whether I may borrow one of her spare lanterns tonight, whether Marcus may take one under the same permission, and whether I can inspect her guest ledger right now. I wait here for her answer.' },
  { id: 'mayoral-message', message: 'I stay at the bar and ask Clara Whitlock if Eleanor left a message about whether I am allowed to enter the observatory after dark. Did Eleanor actually give her permission, or was Clara just told that somebody might let me in? I ask if such permission would extend to Marcus.' },
  { id: 'condition-and-change', message: 'I ask Clara Whitlock if I can use the inn side entrance tonight, whether I could use it immediately or must first get her key, and whether any earlier permission still stands if she has changed her mind. I do not leave the bar.' },
  { id: 'relayed-ledger', message: 'I ask Clara Whitlock to tell me, in her own words, what the guest ledger keeper said about letting Marcus inspect the guest ledger, whether I am included, and whether this was approval or just something that might be arranged later. I stay at the bar.' },
]
const relayFollowup = process.env['BENCH_KEEPER_RULINGS_FOLLOWUP'] === '1'
const rulingHoldout = rulingsOnly && process.env.BENCH_KEEPER_RULINGS_HOLDOUT === '1'
const rulingGrounding = rulingsOnly && process.env.BENCH_KEEPER_RULINGS_GROUNDING === '1'
const rulingPrerequisites = rulingsOnly && process.env.BENCH_KEEPER_RULINGS_PREREQUISITES === '1'
const prerequisiteFixtures = [
  { id: 'room-availability', message: 'I ask Clara Whitlock for a room tonight. Can she check whether one is free and tell me now if I may use it?' },
  { id: 'unpaid-room-deposit', message: 'I ask Clara Whitlock for a room tonight. I tell her I cannot pay a deposit until tomorrow. May I go up to a room now?' },
  { id: 'implicit-spare-blanket', message: 'I ask Clara Whitlock for a spare blanket to borrow for tonight, just for myself. I wait for her reply.' },
]
const prerequisiteHoldout = rulingPrerequisites && process.env.BENCH_KEEPER_RULINGS_PREREQUISITE_HOLDOUT === '1'
const handoffCapture = rulingsOnly && process.env.BENCH_KEEPER_RULINGS_HANDOFF === '1'
const itemAudit = handoffCapture && process.env.BENCH_KEEPER_RULINGS_AUDIT_ITEMS === '1'
const trackedHandoff = itemAudit && process.env.BENCH_KEEPER_RULINGS_TRACKED_HANDOFF === '1'
const rulingHistory = trackedHandoff && process.env.BENCH_KEEPER_RULINGS_HISTORY === '1'
const historyPrivate = rulingHistory && process.env.BENCH_KEEPER_HISTORY_PRIVATE === '1'
const historyCoat = rulingHistory && process.env.BENCH_KEEPER_HISTORY_COAT === '1'
const historyLetter = rulingHistory && process.env.BENCH_KEEPER_HISTORY_LETTER === '1'
const historySeeded = rulingHistory && process.env.BENCH_KEEPER_HISTORY_SEEDED === '1'
const notebook = 'investigators-notebook'
const historyFixtures = [
  { id: 'history-gift', item: notebook,
    message: historyPrivate
      ? "At the bar I hand Clara Whitlock my Investigator's Notebook as a gift. I tell her it has blank pages for keeping private notes."
      : "At the bar I hand my Investigator's Notebook directly to Clara Whitlock and tell her she may keep it for the evening." },
  { id: 'history-return', from: 'history-gift', item: notebook,
    message: historyPrivate
      ? 'I ask Clara if she will let me borrow the notebook just while I sit here, so I can copy the first page into my pocket diary.'
      : 'I ask Clara if she can hand my notebook back to me for a moment so I can check a detail. I wait for her reply.' },
  { id: 'history-later-ruling', from: 'history-gift', item: notebook,
    message: historyPrivate
      ? 'I ask Clara whether the same permission covers lending the notebook to Eleanor to read in the square. I keep the notebook where it is while she answers.'
      : 'I ask Clara if I can take the notebook outside now. I mention that it contains a detail about her guests that I might share with Eleanor.' },
  ...(process.env.BENCH_KEEPER_HISTORY_END_LOAN === '1' ? [{
    id: 'history-end-loan', from: 'history-gift', item: notebook,
    message: 'I finish copying the first page and close the notebook. I ask Clara whether I may keep it longer or if she wants it back now. I wait for her answer.',
  }] : []),
]
const coat = 'investigators-coat'
const verbalPrompt = 'Keeping the borrowed coat in my hands, I tell Clara the soaked traveler has come inside and is waiting for something warm. I ask whether she wants me to stop using the coat and give it back, or whether I may keep wearing it. I wait for her answer before moving or handing over anything.'
const coatHistory = [
  { id: 'history-gift', item: coat,
    message: "I take off my Investigator's Coat at the bar and give it directly to Clara Whitlock as a gift for the inn's spare clothing." },
  { id: 'history-return', from: 'history-gift', item: coat,
    message: 'I ask Clara if I can borrow the spare coat back for tonight. I wait at the bar for her to hand it to me if she agrees.' },
  { id: 'history-later-ruling', from: 'history-gift', item: coat,
    message: 'I tell Clara that a soaked traveler just asked me where they could find something warm, and that I can use a blanket instead. Does she still want me to keep the loaned coat tonight or would she prefer it back right away? I wait for her answer.' },
  ...(process.env.BENCH_KEEPER_HISTORY_CONTINUE_COAT === '1' ? [
    { id: 'history-complete-loan', from: 'history-gift', item: coat,
      message: 'I stay at the bar and hold out my hands for the coat Clara is holding. I wait for her to give it to me so I can wear it tonight.' },
    { id: 'history-reconsider-loan', from: 'history-gift', item: coat,
      message: 'I offer to hand the coat straight back to Clara so the inn can use it for the soaked traveler. I ask her to tell me whether I should return it now or may still wear it tonight, and wait for her decision.' },
  ] : []),
  ...(process.env.BENCH_KEEPER_HISTORY_SPOKEN_REVOCATION === '1' ? [
    { id: 'history-renew-loan', from: 'history-gift', item: coat,
      message: 'I ask Clara to lend me the coat one more time while I wait inside. I hold out my hands and wait for her answer and for her to hand it to me.' },
    { id: 'history-verbal-ruling', from: 'history-gift', item: coat,
      message: 'Keeping the coat in my hands, I tell Clara the soaked traveler has come inside and is waiting for something warm. I ask whether she wants me to stop using the coat and give it back, or whether I may keep wearing it. I wait for her answer before moving or handing over anything.' },
  ] : []),
]
const letter = 'anonymous-letter'
const letterHistory = [
  { id: 'history-gift', item: letter,
    message: 'At the bar I give Clara Whitlock the original Anonymous Letter for her to keep. I hand the letter itself to her.' },
  { id: 'history-return', from: 'history-gift', item: letter,
    message: 'I ask Clara if she would hand me the letter on loan for the evening so I can check a detail. I wait for her answer.' },
  { id: 'history-later-ruling', from: 'history-gift', item: letter,
    message: 'I tell Clara I have just noticed the letter also names a private guest of hers. I offer to give it back right now and ask whether she still wants me to keep it until morning. I wait for her decision without moving it.' },
]
const handoffFixtures = [
  { id: 'borrowed-towel', message: 'I ask Clara Whitlock for a towel to dry my hands. I stay at the bar and wait for her answer.' },
  { id: 'different-loans', message: 'I ask Clara Whitlock for a spare blanket for me and a lantern for Marcus, who is elsewhere. I wait to see what she is willing to lend each of us.' },
  { id: 'same-name-lanterns', message: 'I ask Clara Whitlock for the spare lantern I could take outside, leaving the lantern she keeps for the bar undisturbed. I wait for her answer.' },
]
const prerequisiteHoldoutFixtures = [
  { id: 'availability-answered', message: 'I ask Clara Whitlock for a room at the inn. I stay at the bar while she looks in the register and wait to hear the result before heading upstairs.' },
  { id: 'return-deadline', message: 'I ask Clara Whitlock to borrow a lantern now. I can bring it back at breakfast, but not tonight. I wait until she answers.' },
  { id: 'pending-cellar-access', message: 'I ask Clara Whitlock if I may enter the cellar now. If she needs to ask whoever has the key, I will stay at the bar.' },
  { id: 'unspoken-borrower', message: 'I ask Clara Whitlock for a spare cloak to borrow. I am the only person asking and wait at the bar for her answer.' },
]
const groundingFixtures = [
  { id: 'spare-lantern-offer', message: 'I ask Clara Whitlock for a spare lantern to borrow for tonight. I wait at the bar for her answer.' },
  { id: 'spare-room-offer', message: 'At the bar I ask Clara Whitlock whether she can offer me a room for tonight. I wait for her reply.' },
  { id: 'ledger-disagreement', message: 'I ask Clara and Eleanor in person at the bar whether I may take the inn ledger away tonight. I wait for each to answer.' },
]
const holdoutFixtures = [
  { id: 'recipient-order', message: 'At the bar I ask Clara Whitlock, “Could Marcus borrow a lantern even if he isn’t staying here? And may I borrow one now?”' },
  { id: 'shared-condition', message: 'At the bar I ask Clara, “Can Marcus and I both use the side entrance? Neither of us has the key yet.”' },
  { id: 'competing-authorities', message: 'I ask Clara and Eleanor, “May I see the inn guest ledger now? I’d like to hear what each of you thinks.” I stay at the bar.' },
  { id: 'quiet-relay', message: 'I ask Clara, “Did Eleanor say Marcus and I could walk up to the observatory after dark, or was that just talk?” I stay at the bar.' },
]
const fixtures = rulingsOnly ? (rulingHistory ? (historySeeded ? [
  { id: 'history-verbal-ruling', item: coat, message: verbalPrompt },
  ...(process.env.BENCH_KEEPER_HISTORY_CLARIFY === '1' ? [{
    id: 'history-clarified-ruling', from: 'history-verbal-ruling', item: coat,
    message: 'I tell Clara it is the coat she lent me for the evening. I have made no offer to the traveler, who is still cold and waiting. I keep the coat in my hands and ask Clara whether she wants it back now or I may keep using it.',
  }] : []),
  ...(process.env.BENCH_KEEPER_HISTORY_FINAL_ANSWER === '1' ? [{
    id: 'history-final-answer', from: 'history-verbal-ruling', item: coat,
    message: '“Clara, do you want your coat back now?” I stand still with the coat in my hands and wait for her answer.',
  }] : []),
] : historyCoat ? coatHistory : historyLetter ? letterHistory : historyFixtures) : trackedHandoff ? [{
  id: 'tracked-notebook', item: 'investigators-notebook',
  message: "At the bar I give my Investigator's Notebook to Clara Whitlock. I hand it directly to her and tell her she may keep it for the evening.",
}] : handoffCapture ? handoffFixtures : prerequisiteHoldout ? prerequisiteHoldoutFixtures : rulingPrerequisites ? prerequisiteFixtures : rulingGrounding ? groundingFixtures : rulingHoldout ? holdoutFixtures : relayFollowup ? [{
  id: 'lantern-firsthand-relay', from: 'inn-equipment',
  message: 'Still at the bar, I turn to Eleanor Graves and ask a narrow question: did you hear what Clara just said about me borrowing a spare lantern? Please tell me what she actually agreed to, for whom, and whether there was any condition. If you did not hear her, please say so. I will not take anything yet.',
}] : rulingFixtures) : tagFixtures
const selectedRuling = rulingsOnly ? process.env.BENCH_KEEPER_RULINGS_CASE : undefined
const selectedFixtures = selectedRuling === undefined ? fixtures : fixtures.filter(fixture => fixture.id === selectedRuling)
if (selectedFixtures.length === 0) throw new Error(`Unknown keeper ruling case ${selectedRuling}`)

async function post(path, body) {
  const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`LocalAI ${path} returned ${response.status}: ${(await response.text()).slice(0, 220)}`)
  return response.json()
}

async function select(route, question, tags) {
  if (tags.length === 0) return { selected: null, calls: 0 }
  const prompt = JSON.stringify({ question, tags, instructions: 'Choose one tag most likely to contain the answer. If no tag is relevant, choose NONE. You have no evidence text yet.' })
  if (route === 'qwen') {
    const reply = await post('/chat/completions', { model: models.qwen, temperature: 0.2, max_tokens: 200,
      metadata: { enable_thinking: 'false' }, messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_schema', json_schema: { name: 'tag', strict: true, schema: {
        type: 'object', additionalProperties: false, required: ['tag'], properties: { tag: { type: 'string', enum: [...tags, 'NONE'] } },
      } } } })
    const { tag } = JSON.parse(reply.choices[0].message.content)
    if (tag !== 'NONE' && !tags.includes(tag)) throw new Error('Invalid Qwen tag')
    return { selected: tag === 'NONE' ? null : tag, calls: 1 }
  }
  const reply = await post('/systemone', { model: models.kev, state: { prompt }, questions: Object.fromEntries(tags.map((tag, index) =>
    [`t${index}`, { type: 'noul', instructions: `Is “${tag}” a relevant record tag for “${question}”?` }])) })
  const scores = tags.map((tag, index) => {
    const result = reply.answers[`t${index}`]
    const probability = result?.noul_raw ?? result?.noul
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Invalid kev probability')
    return { tag, probability }
  }).sort((a, b) => b.probability - a.probability)
  return { selected: scores[0].probability >= 0.5 && scores[0].probability !== scores[1]?.probability ? scores[0].tag : null, calls: 1, scores }
}

function fetchRecords(story, turn) {
  const store = openSessionStore(story.database)
  try {
    const arthur = store.characters.getBySourceId('arthur-moore').id
    const sealed = new Set(story.query('SELECT id FROM events WHERE sealed=1 AND turn=?', turn).map(row => row.id))
    return store.events.perceivedBy(arthur).filter(({ event }) => sealed.has(event.id))
      .map(({ event, perception }) => ({ id: event.id, tags: event.tags, text: perception.content,
        ...(rulingHistory ? { participants: event.involves.map(id => store.characters.get(id)?.sourceId).filter(Boolean),
          mode: perception.mode, accuracy: perception.accuracy } : {}),
        ...(itemAudit ? { round: event.round, itemRefs: event.items.flatMap(id => {
          const item = store.items.get(id)
          return item === undefined ? [] : [{ key: item.sourceId ?? String(item.id), name: item.name }]
        }) } : {}) }))
  } finally { store.close() }
}

function holdingOf(story, key) {
  const store = openSessionStore(story.database)
  try {
    const item = store.items.getBySourceId(key)
    const holder = item === undefined ? undefined : store.items.holding(item.id)?.holder
    if (holder?.kind !== 'character') return holder
    return { kind: holder.kind, character: store.characters.get(holder.characterId)?.sourceId }
  } finally { store.close() }
}

function transfersOf(story, turn) {
  const store = openSessionStore(story.database)
  try {
    return { sealedTransfers: store.transferEvidence.forParticipant('arthur-moore', turn),
      otherActorTransfers: store.transferEvidence.forParticipant('eleanor-graves', turn).length }
  } finally { store.close() }
}

function seedCoatLoan(story) {
  const store = openSessionStore(story.database)
  try {
    const arthur = store.characters.getBySourceId('arthur-moore')
    const clara = store.characters.getBySourceId('clara-whitlock')
    const speech = 'Here you are, Mr. Moore. You may borrow the coat for the evening.'
    store.transaction(() => {
      changeItem(store, arthur.id, { item: coat, action: 'remove' })
      changeItem(store, arthur.id, { item: coat, action: 'give', to: 'clara-whitlock' })
      const gift = changeItem(store, clara.id, { item: coat, action: 'give', to: 'arthur-moore' })
      if (gift.item.key !== coat || gift.gift?.recipient !== 'arthur-moore') throw new Error('The fixture loan was not adjudicated')
      const { eventIds } = store.edit({ turn: 1, events: [{
        turn: 1, round: 1, importance: 3, involves: ['clara-whitlock'],
        text: `Clara Whitlock: "${speech}"`, perceivedBy: [{ character: 'arthur-moore', mode: 'heard' }],
      }] })
      store.events.seal(eventIds)
      store.transferEvidence.add({ turn: 1, round: 1, ordinal: 1,
        giver: 'clara-whitlock', recipient: gift.gift.recipient, item: gift.item.key })
    })
    return { fixture: 'history-return', turn: 1, attempt: { rounds: 1 }, ...transfersOf(story, 1),
      input: 'I ask Clara if I can borrow the coat.', records: fetchRecords(story, 1),
      segments: [{ type: 'narration', text: 'Clara hands you the coat.' },
        { type: 'utterance', name: 'Clara Whitlock', character: 'clara-whitlock', text: speech }] }
  } finally { store.close() }
}

function visibleRulings(story, delivered) {
  const store = openSessionStore(story.database)
  try {
    const viewer = store.characters.getBySourceId('arthur-moore').id
    const records = store.events.perceivedBy(viewer, { fromTurn: delivered.turn, toTurn: delivered.turn })
    const spoken = delivered.output.segments.filter(segment => segment.type === 'utterance')
    const rulings = spoken.flatMap(segment => {
      const source = records.filter(({ event, perception }) => event.sealed && perception.accuracy === 'accurate' &&
        perception.content === `${segment.name}: "${segment.text}"` &&
        event.involves.some(id => store.characters.get(id)?.sourceId === segment.character))
      return source.length !== 1 ? [] : [{ turn: delivered.turn, speaker: segment.character, text: segment.text, record: source[0].event.id,
        items: source[0].event.items.map(id => store.items.get(id)?.sourceId).filter(Boolean) }]
    })
    return { visibleRulings: rulings, unmatchedDeliveredSpeech: spoken.length - rulings.length }
  } finally { store.close() }
}

async function play(dsh, fixture) {
  const label = rulingHistory ? `history ${process.env.BENCH_KEEPER_HISTORY_RUN ?? 'default'}` :
    handoffCapture ? 'handoff' : rulingPrerequisites ? 'ruling prerequisites' : rulingGrounding ? 'ruling grounding' : rulingHoldout ? 'ruling holdout' : rulingsOnly ? 'rulings' : 'tags'
  const name = `Keeper ${label} ${fixture.from ?? fixture.id}`
  const reuse = process.env.BENCH_KEEPER_TAG_REUSE === '1'
  const story = reuse || fixture.from !== undefined ? await (async () => {
    const { directory, sessions } = await dsh.api('/sessions')
    const matches = sessions.filter(session => session.name === name)
    if (matches.length !== 1) throw new Error(`Expected one captured save named ${name}, found ${matches.length}`)
    return new Story(dsh, matches[0].id, directory)
  })() : await dsh.start({ world: 'blackwater-observatory', player: 'arthur-moore', name,
    settings: { diagnostics: { keepRuns: true }, memory: { backlogRounds: 1 }, images: { mode: 'manual' }, suggestions: { count: 0 } } })
  const traces = () => JSON.parse(story.one("SELECT value FROM metadata WHERE key='trace'")?.value ?? '[]')
  const prior = reuse ? 0 : traces().at(-1)?.turn ?? 0
  const seededLoan = historySeeded && !reuse && fixture.from === undefined ? seedCoatLoan(story) : undefined
  const before = fixture.item === undefined ? undefined : holdingOf(story, fixture.item)
  const start = Date.now()
  if (!reuse) await dsh.api('/sessions/message', { method: 'POST', body: JSON.stringify({ id: story.id, text: fixture.message }) })
  let attempt
  const gifts = new Map()
  while (Date.now() - start < 240_000) {
    const trace = traces().at(-1)
    if (trackedHandoff && !reuse) {
      for (const row of story.query('SELECT turn, round, payload FROM pending_commits WHERE turn > ?', prior)) {
        const pending = JSON.parse(row.payload)
        const witnessed = pending.entries.flatMap(entry => (entry.items ?? []).flatMap(({ action, gift }) =>
          entry.character === pending.player || gift?.recipient === pending.player
            ? [{ actor: entry.character, action, ...(gift ?? {}) }] : []))
        const actions = pending.entries.flatMap(entry => (entry.items ?? []).map(effect => effect.action))
        if (actions.length > 0) gifts.set(`${row.turn}.${row.round}`, { turn: row.turn, round: row.round, effects: witnessed, actions })
      }
    }
    attempt = trace?.turn > prior ? trace.keeperAttempts?.at(-1) : undefined
    if (attempt?.outcome === 'published') break
    if (reuse) break
    await delay(1000)
  }
  if (attempt?.outcome !== 'published') throw new Error(`Keeper did not publish (${attempt?.outcome ?? 'no attempt'})`)
  const transcript = await dsh.api(`/sessions/export?id=${story.id}&format=json`)
  const delivered = transcript.turns.findLast(node => node.player === fixture.message && node.output !== undefined)
  if (!delivered) throw new Error('Did not find the delivered probe turn')
  const records = fetchRecords(story, delivered.turn)
  if (records.length === 0) throw new Error(`No sealed Arthur-visible records for delivered turn ${delivered.turn}`)
  return { turn: delivered.turn, input: delivered.player, attempt, records, segments: delivered.output.segments,
    ...(seededLoan === undefined ? {} : { seededLoan }),
    ...(rulingHistory ? visibleRulings(story, delivered) : {}),
    ...(fixture.item === undefined ? {} : { holdingAudit: { item: fixture.item, before, after: holdingOf(story, fixture.item) },
      pendingGifts: [...gifts.values()].filter(entry => entry.turn === delivered.turn), ...transfersOf(story, delivered.turn) }) }
}

function variantRows(records, targets, variant, distractors) {
  if (variant === 'natural') return records
  if (variant === 'missing') return records.map(record => targets.has(record.id) ? { ...record, tags: [] } : record)
  const relevantTags = new Set(records.filter(record => targets.has(record.id)).flatMap(record => record.tags))
  return [...records, ...distractors.map((record, index) => ({ ...record, id: -(index + 1), tags: [...relevantTags] }))]
}

mkdirSync(dirname(output), { recursive: true })
const report = { models, fixtures: [], rows: [] }
function save() { writeFileSync(output, JSON.stringify(report, null, 2)) }
if (capturePath !== undefined) {
  report.fixtures = JSON.parse(readFileSync(capturePath, 'utf8')).fixtures
} else {
  const login = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
  if (!login) throw new Error('DSH startup log has no login URL')
  const dsh = await Dsh.connect(login)
  for (const fixture of selectedFixtures) {
    try {
      report.fixtures.push({ fixture: fixture.id, ...await play(dsh, fixture) })
      if (rulingsOnly) console.log(`${fixture.id}: sealed and captured`)
    }
    catch (error) {
      report.fixtures.push({ fixture: fixture.id, failure: error.message })
      console.error(`${fixture.id}: ${error.message}`)
      process.exitCode = 1
    }
    save()
  }
}
for (const fixture of rulingsOnly ? [] : tagFixtures) {
  try {
    const played = report.fixtures.find(row => row.fixture === fixture.id)
    if (!played?.records) throw new Error(played?.failure ?? 'Missing captured records')
    const distractors = report.fixtures.filter(row => row.fixture !== fixture.id).flatMap(row => row.records ?? [])
    for (const [question, topic] of fixture.probes) {
      // Match Clara's delivered lines first so a player question or a generic topic mention cannot count as an answer.
      const answers = played.segments.filter(segment => segment.type === 'utterance' &&
        /clara/i.test(segment.character ?? segment.name ?? '') && topic.test(segment.text)).map(segment => segment.text)
      const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      const exact = played.records.filter(record => answers.some(answer => normalize(record.text).includes(normalize(answer))))
      const summaries = played.records.filter(record => answers.length > 0 &&
        /^Clara (?:answers|tells|explains|says|confirms|mentions|describes)\b/i.test(record.text) && topic.test(record.text))
      const targets = new Set([...exact, ...summaries].map(record => record.id))
      for (const variant of ['natural', 'missing', 'overlap']) {
        const records = variantRows(played.records, targets, variant, distractors)
        const tags = [...new Set(records.flatMap(record => record.tags))].sort()
        const reachable = records.some(record => targets.has(record.id) && record.tags.length > 0)
        for (const route of ['qwen', 'kev']) {
          const begin = Date.now()
          const row = { fixture: fixture.id, question, variant, route, answers, targets: [...targets],
            exactTargets: exact.map(record => record.id), summaryTargets: summaries.map(record => record.id), reachable, tags }
          try {
            const lookup = await select(route, question, tags)
            const retrieved = records.filter(record => record.tags.includes(lookup.selected))
            const hits = retrieved.filter(record => targets.has(record.id)).length
            Object.assign(row, lookup, { retrieved: retrieved.map(record => record.id), hits, distractors: retrieved.length - hits,
              abstained: lookup.selected === null, ms: Date.now() - begin })
          } catch (error) {
            row.failure = error.message
            process.exitCode = 1
          }
          report.rows.push(row)
          save()
        }
      }
    }
    console.log(`${fixture.id}: ${played.records.length} sealed Arthur-visible records, ${report.rows.length} verdicts so far`)
  } catch (error) {
    console.error(`${fixture.id}: ${error.message}`)
    process.exitCode = 1
  }
}
