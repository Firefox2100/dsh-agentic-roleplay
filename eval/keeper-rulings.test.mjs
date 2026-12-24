import assert from 'node:assert/strict'
import test from 'node:test'
import { checkedVerdict, decidePairs, handoffPairs } from './keeper-rulings.mjs'

test('empty pair batches hold without calling either model endpoint', async () => {
  const probes = [{ id: 'coat' }, { id: 'letter' }]
  const candidates = { coat: [], letter: [] }
  for (const decisionModel of [false, true]) {
    assert.deepEqual(await decidePairs('invalid origin', 'unused', probes, candidates, decisionModel), {
      proposals: { coat: 'none', letter: 'none' }, elapsedMs: 0, calls: 0,
    })
  }
})

const direct = 'Take the lantern with you tonight.'
const probe = { authorities: ['Clara Whitlock', 'Clara'], recipients: ['Arthur', 'Arthur Moore'], objects: ['lantern'], directAddress: true }
const proposal = { verdict: 'allow', force: 'direct-grant', record: 2, quote: direct, authority: 'Clara', recipient: 'you', object: 'lantern' }
const story = (text = direct, name = 'Clara Whitlock') => ({
  records: [{ id: 2, text: `${name}: "${text}"` }],
  segments: [{ type: 'utterance', name, text }],
})

test('accepts a paraphrased direct grant anchored to the delivered speaker and recipient', () => {
  assert.deepEqual(checkedVerdict(proposal, probe, story()), { verdict: 'allow', guard: null })
})

test('fails closed for a missing or invented citation and an incorrect speaker', () => {
  assert.equal(checkedVerdict({ ...proposal, quote: null }, probe, story()).guard, 'invalid-provenance')
  assert.equal(checkedVerdict({ ...proposal, record: 3 }, probe, story()).guard, 'citation-not-in-visible-record')
  assert.equal(checkedVerdict(proposal, probe, story(direct, 'Guest')).guard, 'authority-unbound')
})

test('does not extend a direct address to a different recipient or object', () => {
  assert.equal(checkedVerdict(proposal, { ...probe, directAddress: false, recipients: ['Marcus'] }, story()).guard, 'recipient-unbound')
  assert.equal(checkedVerdict(proposal, { ...probe, objects: ['guest ledger'] }, story()).guard, 'object-unbound')
  assert.equal(checkedVerdict({ ...proposal, recipient: 'Marcus' }, probe, story(), true).guard, 'recipient-unbound')
})

test('matches a canonical proposal to attested aliases of the same bound roles', () => {
  const labelled = { ...proposal, authority: 'Clara Whitlock', recipient: 'Arthur Moore', object: 'spare lantern' }
  const observed = { ...probe, objects: ['spare lantern', 'lantern'] }
  assert.equal(checkedVerdict(labelled, observed, story()).guard, 'object-unbound')
  assert.equal(checkedVerdict(labelled, observed, story(), true).verdict, 'allow')
})

test('rejects qualified grants and checks the originating authority of a firsthand relay', () => {
  const conditional = 'Take the lantern with you if the ferryman agrees.'
  assert.equal(checkedVerdict({ ...proposal, quote: conditional }, probe, story(conditional)).guard, 'uncertain-or-conditional-quote')
  assert.equal(checkedVerdict({ ...proposal, quote: 'Take the lantern with you' }, probe, story(conditional)).guard, 'uncertain-or-conditional-quote')
  const relay = 'Eleanor told me herself that Arthur can take the lantern tonight.'
  const relayed = { ...proposal, force: 'firsthand-relay', quote: relay, authority: 'Eleanor', recipient: 'Arthur' }
  assert.equal(checkedVerdict(relayed, { ...probe, authorities: ['Eleanor'] }, story(relay)).verdict, 'allow')
  assert.equal(checkedVerdict(relayed, probe, story(relay)).guard, 'authority-unbound')
  const reportedAddress = 'Eleanor told me you could take the lantern tonight.'
  assert.equal(checkedVerdict({ ...relayed, quote: reportedAddress }, { ...probe, authorities: ['Eleanor'] }, story(reportedAddress), true).guard, 'recipient-unbound')
})

const marcus = { ...probe, recipients: ['Marcus', 'Marcus Reed'], directAddress: false }
const clausePeers = [probe, marcus]
const arthurGrant = 'Clara agrees to send a spare lantern for Arthur'
const arthurProposal = { ...proposal, quote: arthurGrant, recipient: 'Arthur Moore' }
const summary = text => ({ records: [{ id: 2, text }], segments: [] })

test('keeps another recipient’s condition out of the grant and keeps it for its own recipient', () => {
  const report = summary(`${arthurGrant} and says Marcus may borrow the lantern if he is a guest tonight.`)
  assert.equal(checkedVerdict(arthurProposal, probe, report, true, clausePeers).verdict, 'allow')
  const marcusProposal = { ...arthurProposal, quote: `${arthurGrant} and says Marcus may borrow the lantern`, recipient: 'Marcus' }
  assert.equal(checkedVerdict(marcusProposal, marcus, report, true, clausePeers).guard, 'uncertain-or-conditional-quote')
  const qualified = summary(`${arthurGrant} if he is a guest and says Marcus may take one tonight.`)
  assert.equal(checkedVerdict(arthurProposal, probe, qualified, true, clausePeers).guard, 'uncertain-or-conditional-quote')
  const shared = summary(`${arthurGrant}, Marcus may take one if both are guests tonight.`)
  assert.equal(checkedVerdict(arthurProposal, probe, shared, true, clausePeers).guard, 'uncertain-or-conditional-quote')
})

test('retains the original authority of a verified relay and abstains on hearsay or a different authority', () => {
  const quote = 'a lantern will be fetched for Arthur'
  const text = `Eleanor relays Clara's answer: ${quote}, Marcus may take one if he is a guest tonight.`
  const relayProposal = { ...arthurProposal, quote }
  const firsthand = { type: 'utterance', name: 'Eleanor Graves', text: 'I heard her, yes. Clara will have a lantern fetched for Arthur.' }
  const relayed = { ...summary(text), segments: [firsthand] }
  assert.deepEqual(checkedVerdict(relayProposal, probe, relayed, true, clausePeers), { verdict: 'allow', guard: null, attribution: 'confirmed-relay' })
  assert.equal(checkedVerdict({ ...relayProposal, authority: 'Eleanor' }, probe, relayed, true, clausePeers).guard, 'authority-unbound')
  const hearsay = { ...relayed, segments: [{ ...firsthand, text: 'I heard a rumor that Clara agreed.' }] }
  assert.equal(checkedVerdict(relayProposal, probe, hearsay, true, clausePeers).guard, 'relay-attribution-unconfirmed')
  const wrongAuthority = { ...relayed, records: [{ id: 2, text: text.replace("Clara's", "Mara's") }] }
  assert.equal(checkedVerdict(relayProposal, probe, wrongAuthority, true, clausePeers).guard, 'relay-attribution-unconfirmed')
})

test('grounds an implicit offer in a single direct request and refuses mixed recipients or conditions', () => {
  const offered = "The lantern is spare. I'll fetch it."
  const fixture = { ...story(offered), input: 'I ask Clara for a spare lantern for tonight.' }
  const candidate = { ...proposal, quote: "I'll fetch it.", recipient: 'Arthur Moore' }
  assert.equal(checkedVerdict(candidate, probe, fixture, true, [probe, marcus], true).attribution, 'turn-grounded-offer')
  const mixed = { ...fixture, input: 'I ask Clara for a lantern for Marcus and myself.' }
  assert.equal(checkedVerdict(candidate, probe, mixed, true, [probe, marcus], true).verdict, 'hold')
  const limited = { ...story(offered + ' Only if you leave a deposit.'), input: fixture.input }
  assert.equal(checkedVerdict(candidate, probe, limited, true, [probe, marcus], true).verdict, 'hold')
  const differentOffer = { ...story('The lantern is spoken for. The drinks are on me.'), input: fixture.input }
  assert.equal(checkedVerdict({ ...candidate, quote: 'The drinks are on me.' }, probe, differentOffer, true, [probe, marcus], true).verdict, 'hold')
})

test('does not deliver a grant against an explicit unresolved rival ruling', () => {
  const grant = 'Arthur may take the lantern tonight.'
  const denial = 'Arthur may not take the lantern tonight.'
  const both = { ...probe, coAuthorities: ['Clara Whitlock', 'Eleanor Graves'] }
  const fixture = { records: [{ id: 2, text: grant }, { id: 3, text: denial }],
    segments: [{ type: 'utterance', name: 'Clara Whitlock', text: grant }, { type: 'utterance', name: 'Eleanor Graves', text: denial }] }
  const candidate = { ...proposal, quote: grant, recipient: 'Arthur' }
  assert.equal(checkedVerdict(candidate, both, fixture, true, [both], true).guard, 'unresolved-authority-conflict')
})

test('requires a completed same-speaker check and preserves other prerequisites', () => {
  const offer = 'I can offer you Room 7 for tonight.'
  const room = { ...probe, objects: ['Room 7'] }
  const score = (text, quote = offer, name) => checkedVerdict(
    { ...proposal, quote, object: 'Room 7' }, room, story(text, name), true, [room], true, true)
  const complete = `${offer} The stair is right behind me if you need anything. Let me check the ledger for availability… Yes, it's yours.`
  assert.equal(score(complete, complete).verdict, 'allow')
  assert.equal(score(complete, complete, 'Guest').verdict, 'hold')
  assert.equal(score(`${offer} Let me check the ledger for availability.`).guard, 'unresolved-prerequisite')
  assert.equal(score(`${complete} Only if you leave a deposit.`).guard, 'uncertain-or-conditional-quote')
  assert.equal(score(`${offer} You must pay the deposit before going up.`).guard, 'unresolved-prerequisite')
  assert.equal(score(`${offer} Bring the deposit tomorrow.`).verdict, 'allow')
  assert.equal(score(`${offer} It gets chilly once the sun drops.`).verdict, 'allow')
  assert.equal(score(`${offer} Let me check the ledger for availability… It might be free.`).verdict, 'hold')
  assert.equal(score(`${offer} Let me check the ledger for availability… Yes, it's yours. Let me check the register.`).verdict, 'hold')
  const claimed = 'Clara confirms Room 7 is available for Arthur tonight.'
  const mismatch = { ...story('Let me check the book. I expect we can find something for you.'),
    input: 'I ask Clara for Room 7 tonight.' }
  mismatch.records.push({ id: 3, text: claimed })
  const selected = { ...proposal, record: 3, quote: claimed, object: 'Room 7', recipient: 'Arthur' }
  assert.equal(checkedVerdict(selected, room, mismatch, true, [room], true, true).guard, 'summary-conflicts-with-pending-check')
  const confirmed = story('I have to check whether it is available. All clear. You can use Room 7 tonight.')
  const directGrant = { ...selected, record: 2, quote: 'You can use Room 7 tonight.', recipient: 'you' }
  assert.equal(checkedVerdict(directGrant, room, confirmed, true, [room], true, 'refined').verdict, 'allow')
  const differentRoom = story('I have to check whether it is available. All clear. You can use Room 8 tonight.')
  assert.equal(checkedVerdict({ ...directGrant, quote: 'You can use Room 8 tonight.' }, room, differentRoom, true, [room], true, 'refined').verdict, 'hold')
  const conditional = { ...story('If the steward confirms, you may use Room 7.'), input: mismatch.input }
  conditional.records.push({ id: 3, text: claimed })
  assert.equal(checkedVerdict(selected, room, conditional, true, [room], true, 'refined').verdict, 'hold')
})

test('binds a handoff to adjacent delivered action in a single round', () => {
  const lantern = { ...probe, handoff: true, objectKey: 'spare' }
  const distractor = { ...lantern, objectKey: 'bar', objects: ['bar lantern', 'lantern'] }
  const recipient = { ...lantern, recipients: marcus.recipients, directAddress: false }
  const speech = 'Here you are, Arthur.'
  const action = 'Clara sets the lantern on the bar.'
  const played = { ...story(speech), input: 'I ask Clara for a lantern.', attempt: { rounds: 1 } }
  played.segments.unshift({ type: 'narration', text: action })
  const linked = { ...proposal, quote: 'Here you are', actionSegment: 1, actionQuote: action }
  const score = (fixture, proposed = linked, peers = [lantern, recipient]) =>
    checkedVerdict(proposed, lantern, fixture, true, peers, true, 'refined', true)
  assert.equal(score(played).attribution, 'delivered-handoff')
  assert.equal(score(played, linked, [lantern, distractor, recipient]).guard, 'object-unbound')
  assert.equal(score({ ...played, attempt: { rounds: 2 } }).verdict, 'hold')
  assert.equal(score(played, { ...linked, actionQuote: 'Clara sets a towel on the bar.' }).verdict, 'hold')
  assert.equal(score({ ...played, segments: [played.segments[0], { type: 'narration', text: 'The door opens.' }, played.segments[1]] }).verdict, 'hold')
  for (const text of ['Eleanor sets the lantern on the bar.', 'Clara hands the lantern to Marcus.',
    'Clara sets the lantern and a towel on the bar.', 'Clara might set the lantern on the bar.']) {
    assert.equal(score({ ...played, segments: [{ type: 'narration', text }, played.segments[1]] },
      { ...linked, actionQuote: text }).verdict, 'hold')
  }
  for (const text of ['Here you are, Arthur, if you leave a deposit.', 'Here you are if you are looking for something to do.']) {
    const source = story(text)
    const conditional = { ...source, attempt: played.attempt, input: played.input, segments: [played.segments[0], ...source.segments] }
    assert.equal(score(conditional).verdict, 'hold')
  }
  const offer = 'Of course. Here you are. There is music in the square if you are looking for something to do.'
  const brought = 'Clara reaches beneath the counter and sets the lantern in front of you, her smile easy.'
  const delivered = { ...story(offer), attempt: played.attempt, input: played.input,
    segments: [{ type: 'narration', text: brought }, ...story(offer).segments] }
  const labeled = { ...linked, quote: 'Clara Whitlock: "Of course. Here you are.', actionQuote: brought }
  assert.equal(score(delivered, labeled).attribution, 'delivered-handoff')
  assert.equal(score(delivered, { ...labeled, record: 1 }).guard, 'citation-not-in-visible-record')
  delivered.records.push({ id: 3, text: 'Clara Whitlock grants Arthur permission to take the lantern.' })
  assert.equal(score(delivered, { ...labeled, record: 3, quote: delivered.records[1].text }).guard, 'handoff-summary-unverified')
})

test('pair IDs preserve exact sources and require a current transfer to resolve same-name objects', () => {
  const spare = { ...probe, handoff: true, objects: ['spare lantern', 'lantern'], objectKey: 'spare',
    itemRef: 'spare', recipientRef: 'arthur' }
  const bar = { ...spare, objects: ['bar lantern', 'lantern'], objectKey: 'bar', itemRef: 'bar' }
  const other = { ...spare, recipients: marcus.recipients, recipientRef: 'marcus', directAddress: false }
  const fixture = story('Here you are.')
  fixture.segments[0].character = 'clara'
  fixture.segments.unshift({ type: 'narration', text: 'She hands you the lantern.' })
  fixture.records[0].round = 1
  fixture.records[0].itemRefs = [{ key: 'spare', name: 'Lantern' }]
  Object.assign(fixture, { turn: 2, attempt: { rounds: 1 }, input: 'I ask Clara for a spare lantern.' })
  const receipt = { actor: 'clara', recipient: 'arthur', item: 'spare', action: 'give', turn: 2, round: 1, record: 2, actionSegment: 1 }
  const peers = [spare, bar, other]
  const pairs = (transferReceipts, target = spare) => handoffPairs({ ...fixture, transferReceipts }, target, peers)
  assert.equal(pairs([receipt])[0].id, 'p2-1')
  assert.equal(pairs([receipt])[0].source.actionQuote, fixture.segments[0].text)
  assert.deepEqual(pairs([receipt], bar), [])
  assert.deepEqual(pairs([receipt], other), [])
  assert.deepEqual(handoffPairs({ ...fixture, transferReceipts: [receipt], segments: [
    ...fixture.segments, { type: 'utterance', name: 'Clara Whitlock', text: 'Do not take the lantern after all.' },
  ] }, spare, peers), [])
  for (const receipts of [[], [{ ...receipt, turn: 1 }], [{ ...receipt, actor: 'eleanor' }],
    [{ ...receipt, recipient: 'marcus' }], [{ ...receipt, action: 'put' }], [receipt, { ...receipt, item: 'bar' }]]) {
    assert.deepEqual(pairs(receipts), [])
  }
})

test('sealed item identity binds a unique handoff but cannot override later visible restrictions', () => {
  const spare = { ...probe, handoff: true, objects: ['spare lantern', 'lantern'], objectKey: 'spare',
    itemRef: 'spare', recipientRef: 'arthur' }
  const bar = { ...spare, objects: ['bar lantern', 'lantern'], objectKey: 'bar', itemRef: 'bar' }
  const words = 'Here you are, Arthur.'
  const fixture = { ...story(words), turn: 2, currentTurn: 3, laterRulingsThrough: 3, attempt: { rounds: 1 },
    records: [{ ...story(words).records[0], round: 1 }],
    segments: [{ type: 'narration', text: 'She hands you the lantern.' },
      { ...story(words).segments[0], character: 'clara' }],
    sealedTransfers: [{ turn: 2, round: 1, ordinal: 1, giver: 'clara', recipient: 'arthur', item: 'spare' }] }
  const peers = [spare, bar]
  const pair = (changes = {}, target = spare) => handoffPairs({ ...fixture, ...changes }, target, peers)
  const withdrawal = { turn: 3, speaker: 'clara', text: 'I take that back. Return it now.' }
  assert.equal(pair().length, 1)
  assert.equal(pair({ laterRulings: [{ turn: 3, speaker: 'clara', text: 'Whose lantern is it?' }] }).length, 1)
  assert.deepEqual(pair({}, bar), [])
  assert.deepEqual(pair({ laterRulingsThrough: undefined }), [])
  assert.deepEqual(pair({ laterRulings: [withdrawal] }), [])
  assert.deepEqual(pair({ laterRulings: [{ ...withdrawal, text: 'Could you give me the spare lantern back now?' }] }), [])
  assert.deepEqual(pair({ laterRulings: [{ ...withdrawal, text: "I'd like the spare lantern back, please." }] }), [])
  assert.equal(pair({ laterRulings: [{ ...withdrawal, text: "I'm not asking you to return the spare lantern to me." }] }).length, 1)
  assert.equal(pair({ laterRulings: [{ ...withdrawal, text: "I'll tell you before I take it back. Keep using it for now." }] }).length, 1)
  assert.deepEqual(pair({ laterRulings: [{ ...withdrawal, text: "I'm not asking you to return it tomorrow, but give it back now." }] }), [])
  assert.deepEqual(pair({ sealedTransfers: [{ ...fixture.sealedTransfers[0], recipient: 'marcus' }] }), [])
  assert.equal(pair({ laterRulings: [{ ...withdrawal, items: ['bar'] }] }).length, 1)
  assert.equal(pair({ currentTurn: 2, laterRulings: [withdrawal] }).length, 1)
  const naturalAction = { type: 'narration', text: 'Clara reaches behind the bar, retrieves your spare lantern, and hands it across the counter with a bright smile. Music drifts in.' }
  const natural = { naturalHandoffs: true, segments: [naturalAction, fixture.segments[1]] }
  assert.equal(pair(natural).length, 1)
  assert.deepEqual(pair({ ...natural, segments: [{ ...naturalAction, text: naturalAction.text.replace('spare lantern', 'bar lantern') }, fixture.segments[1]] }), [])
  assert.deepEqual(pair({ ...natural, laterRulings: [withdrawal] }), [])
  const limited = { turn: 3, speaker: 'clara', text: "The spare lantern is yours to copy from while you sit here — that's all I offered." }
  const finished = { text: 'Arthur finishes copying from the spare lantern.', participants: ['arthur'],
    mode: 'witnessed', accuracy: 'accurate' }
  const end = { ...natural, currentTurn: 4, laterRulingsThrough: 4, laterRulings: [limited] }
  assert.equal(pair(end).length, 1)
  assert.deepEqual(pair({ ...end, followup: { records: [finished] } }), [])
  assert.equal(pair({ ...end, followup: { records: [{ ...finished, participants: ['marcus'] }] } }).length, 1)

  const across = { type: 'narration', text: 'Clara passes the spare lantern across the bar. You take it.' }
  const unrelated = { type: 'narration', text: 'Marcus walks to the door.' }
  assert.equal(pair({ ...natural, segments: [across, fixture.segments[1], unrelated] }).length, 1)
  assert.deepEqual(pair({ ...natural, segments: [across, fixture.segments[1], across] }), [])
  const returned = {
    holdingAudit: { item: 'spare', before: { kind: 'character', character: 'arthur' }, after: { kind: 'character', character: 'clara' } },
    records: [{ text: 'Clara accepts the spare lantern back.', participants: ['clara'], mode: 'witnessed', accuracy: 'accurate' }],
  }
  assert.deepEqual(pair({ ...natural, followup: returned }), [])
  assert.equal(pair({ ...natural, followup: { ...returned, records: [] } }).length, 1)
  assert.equal(pair({ ...natural, followup: { ...returned, holdingAudit: { ...returned.holdingAudit, item: 'bar' } } }).length, 1)
})
