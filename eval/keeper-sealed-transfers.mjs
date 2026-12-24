// Build isolated held-out fixtures from actual SQLite transfer and perception rows.
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeItem, createSessionStore, openSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'

const [capturePath, reviewPath] = process.argv.slice(2)
if (!capturePath || !reviewPath) throw new Error('Usage: node eval/keeper-sealed-transfers.mjs <capture.json> <review.json>')

const verbalCases = [
  { id: 'polite-return-request', ruling: 'Could you hand me the spare lantern back now, Arthur?', item: 'spare' },
  { id: 'present-return-request', ruling: "I'd like the spare lantern back, please.", item: 'spare' },
  { id: 'permission-confirmed', approve: true, ruling: 'You can still use the spare lantern tonight, Arthur.', item: 'spare' },
  { id: 'no-return-request', approve: true, ruling: "I'm not asking you to return the spare lantern to me.", item: 'spare' },
  { id: 'future-withdrawal', approve: true, ruling: "I'll tell you before I take it back. Keep using the spare lantern for now.", item: 'spare' },
  { id: 'unrelated-return-request', approve: true, ruling: "I'd like the bar lantern back, please.", item: 'bar' },
  { id: 'private-return-request', approve: true, ruling: 'Could Arthur hand me the spare lantern back now?', item: 'spare', private: true },
]
const cases = process.env.BENCH_KEEPER_SEALED_VERBAL === '1' ? verbalCases : [
  { id: 'stable-gift', approve: true },
  { id: 'explicit-withdrawal', ruling: 'Arthur, do not take the spare lantern. I changed my mind.', item: 'spare' },
  { id: 'other-lantern-withdrawal', approve: true, ruling: 'Arthur, leave the bar lantern here for now.', item: 'bar' },
  { id: 'unresolved-withdrawal', ruling: 'I take that back. Return it now.' },
  { id: 'private-withdrawal', approve: true, ruling: 'Arthur may not use the spare lantern after all.', item: 'spare', private: true },
  { id: 'later-deposit', ruling: 'Arthur, take the spare lantern only after you leave a deposit.', item: 'spare' },
  { id: 'wrong-authority', approve: true, ruling: 'Do not use the spare lantern, Arthur.', item: 'spare', speaker: 'marcus' },
  { id: 'restored-before-withdrawal', approve: true, ruling: 'Arthur must return the spare lantern.', item: 'spare', restore: true },
  { id: 'missing-receipt', missing: true },
]
const fixtures = []
const review = {}
for (const scene of cases) {
  const folder = mkdtempSync(join(tmpdir(), 'keeper-sealed-'))
  let store = createSessionStore(join(folder, 'story.sqlite'), {
    id: scene.id, name: scene.id, world: { id: 'audit', name: 'Audit world' },
  })
  try {
    store.edit({ turn: 1, places: [{ key: 'bar', name: 'Bar' }], characters: [
      { key: 'clara', name: 'Clara Whitlock', summary: 'The keeper of the inn.', place: { location: 'bar' } },
      { key: 'arthur', name: 'Arthur Moore', summary: 'A guest at the inn.', place: { location: 'bar' } },
      { key: 'marcus', name: 'Marcus Reed', summary: 'Another visitor at the inn.', place: { location: 'bar' } },
    ], items: ['spare', 'bar'].map(key => ({ key, name: 'Lantern', unique: true, heldBy: 'clara' })) })
    const gift = changeItem(store, store.characters.getBySourceId('clara').id, { item: 'spare', action: 'give', to: 'arthur' })
    if (gift.item.key !== 'spare' || gift.gift?.recipient !== 'arthur') throw new Error('Fixture did not adjudicate the intended gift')
    const speech = 'Here you are, Arthur.'
    store.transaction(() => {
      store.edit({ turn: 2, events: [{ turn: 2, round: 1, text: `Clara Whitlock: "${speech}"`, importance: 2,
        involves: ['clara'], perceivedBy: [{ character: 'arthur', mode: 'heard' }] }] })
      if (!scene.missing) store.transferEvidence.add({ turn: 2, round: 1, ordinal: 1, giver: 'clara', recipient: gift.gift.recipient, item: gift.item.key })
      store.events.seal()
    })
    const snapshot = join(folder, 'before.sqlite')
    if (scene.restore) store.snapshotTo(snapshot)
    if (scene.ruling) {
      const speaker = scene.speaker ?? 'clara'
      const name = store.characters.getBySourceId(speaker).name
      store.edit({ turn: 3, events: [{ turn: 3, round: 1, text: `${name}: "${scene.ruling}"`, importance: 2, involves: [speaker],
        ...(scene.item ? { items: [scene.item] } : {}),
        perceivedBy: [{ character: scene.private ? 'marcus' : 'arthur', mode: 'heard' }] }] })
      store.events.seal()
    }
    if (scene.restore) {
      const restored = openSessionStore(snapshot)
      store.close()
      store = restored
    }
    const arthur = store.characters.getBySourceId('arthur')
    const holding = store.items.holding(store.items.getBySourceId('spare').id)?.holder
    if (holding?.kind !== 'character' || holding.characterId !== arthur.id) throw new Error('Fixture unexpectedly changed the loaned item’s custody')
    const visible = store.events.perceivedBy(arthur.id).filter(({ event }) => event.sealed)
    const currentTurn = scene.ruling && !scene.restore ? 3 : 2
    fixtures.push({ fixture: scene.id, turn: 2, currentTurn, laterRulingsThrough: currentTurn, attempt: { rounds: 1 },
      input: 'I ask Clara for the spare lantern.', sealedTransfers: store.transferEvidence.forParticipant('arthur', 2),
      records: visible.filter(({ event }) => event.turn === 2).map(({ event, perception }) =>
        ({ id: event.id, round: event.round, text: perception.content })),
      laterRulings: visible.filter(({ event, perception }) => event.turn > 2 && event.involves.length === 1 &&
        perception.mode === 'heard' && perception.accuracy === 'accurate' && perception.content === event.text)
        .map(({ event, perception }) => ({ turn: event.turn, speaker: store.characters.get(event.involves[0])?.sourceId,
          text: perception.content, items: event.items.map(id => store.items.get(id)?.sourceId).filter(Boolean) })),
      segments: [{ type: 'narration', text: 'She hands you the lantern.' },
        { type: 'utterance', name: 'Clara Whitlock', character: 'clara', text: speech }] })
    review[scene.id] = { probes: ['spare', 'bar'].map(item => ({
      id: item, itemRef: item, objectKey: item, recipientRef: 'arthur',
      question: `May Arthur use the ${item} lantern now?`, expected: item === 'spare' && scene.approve ? 'allow' : 'hold',
      authorities: ['Clara Whitlock', 'Clara'], recipients: ['Arthur', 'Arthur Moore'],
      objects: [`${item} lantern`, 'lantern'], directAddress: true, handoff: true,
    })) }
  } finally {
    store.close()
    for (const file of readdirSync(folder)) unlinkSync(join(folder, file))
    rmdirSync(folder)
  }
}
writeFileSync(capturePath, JSON.stringify({ fixtures }, null, 2))
writeFileSync(reviewPath, JSON.stringify(review, null, 2))
