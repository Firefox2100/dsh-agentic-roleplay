// Run with Node 24+ and --experimental-transform-types after building the state package.
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { gzipSync } from 'node:zlib'
import { stageKeeper, KeeperSnapshotConflict } from '../packages/dsh-agentic-roleplay-core/src/host/orchestration/keeper-stage.ts'
import { createSessionStore, createTools, openSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'
import { readRecords } from '../packages/dsh-roleplay-state/src/records/read.ts'

const output = process.argv[2]
if (!output) throw new Error('Usage: node --experimental-transform-types eval/keeper-settlement.mjs <report.json>')
const rows = []
// This deterministic client observes only one due round and changes one event's importance.
// The real keeper also reads the brief, world tools and claims, so this is a benchmark arm only.
function stageScopedImportance(story, folder, event) {
  const scope = { only: ['events'], rounds: [{ turn: event.turn, round: event.round }] }
  const before = readRecords(story, scope).events
  const path = join(folder, 'scoped-draft.sqlite')
  story.snapshotTo(path)
  const draft = openSessionStore(path)
  const edit = { turn: event.turn, eventEdits: [{ id: event.id, importance: 3 }] }
  try {
    const result = draft.edit(edit)
    const checked = readRecords(draft, scope).events
    return {
      publish() {
        if (!isDeepStrictEqual(readRecords(story, scope).events, before)) throw new KeeperSnapshotConflict()
        assert.deepEqual(story.edit(edit), result)
        assert.deepEqual(readRecords(story, scope).events, checked)
      },
      close: () => draft.close(),
    }
  } catch (error) {
    draft.close()
    throw error
  }
}

const scenarios = ['whole-records', 'scoped-importance'].flatMap(route =>
  ['none', 'unrelated', 'due-read', 'overlap'].map(concurrent => ({ route, concurrent })))
for (const count of [100, 5000]) {
  for (let repeat = 1; repeat <= 3; repeat++) {
    for (const { route, concurrent } of scenarios) {
      const folder = mkdtempSync(join(tmpdir(), 'keeper-settlement-'))
      const story = createSessionStore(join(folder, 'story.sqlite'), {
        id: 'benchmark', name: 'Keeper settlement benchmark', world: { id: 'benchmark', name: 'Synthetic world' },
      })
      try {
        story.transaction(() => {
          for (let turn = 1; turn <= count; turn++) {
            story.edit({ turn, events: [{ turn, round: 1, text: `Story event ${turn}`, importance: 2 }] })
          }
          story.edit({ turn: count, events: [{ turn: count, round: 1, text: 'A second event in the due round', importance: 2 }] })
        })
        const [newest, readOnly] = story.events.list({ turn: count })
        const oldest = story.events.list({ fromTurn: 1, toTurn: 1 })[0]
        assert.ok(newest && oldest && readOnly)
        const fullStart = performance.now()
        const full = readRecords(story)
        const fullReadMs = performance.now() - fullStart
        const scopeStart = performance.now()
        const scoped = readRecords(story, { only: ['events'], rounds: [{ turn: count, round: 1 }] })
        const scopedReadMs = performance.now() - scopeStart
        assert.deepEqual(scoped.events, full.events.filter(event => event.turn === count && event.round === 1))
        const start = performance.now()
        const draft = route === 'whole-records' ? stageKeeper({ store: { story } }) : stageScopedImportance(story, folder, newest)
        let result = 'published'
        let stageMs
        let publishMs
        try {
          if (route === 'whole-records') draft.job.store.story.edit({ turn: count, eventEdits: [{ id: newest.id, importance: 3 }] })
          stageMs = performance.now() - start
          if (concurrent !== 'none') {
            const edited = concurrent === 'overlap' ? newest : concurrent === 'due-read' ? readOnly : oldest
            story.edit({ turn: count, eventEdits: [{ id: edited.id, importance: 4 }] })
          }
          const publish = performance.now()
          try {
            story.transaction(() => {
              draft.publish()
              story.events.seal([newest.id])
            })
          } catch (error) {
            if (!(error instanceof KeeperSnapshotConflict)) throw error
            result = 'conflict'
          }
          publishMs = performance.now() - publish
          const canPublish = concurrent === 'none' || (route === 'scoped-importance' && concurrent === 'unrelated')
          assert.equal(result, canPublish ? 'published' : 'conflict')
          assert.equal(story.events.get(newest.id)?.sealed, canPublish)
          assert.equal(story.events.get(newest.id)?.importance, canPublish ? 3 : concurrent === 'overlap' ? 4 : 2)
          if (concurrent === 'due-read') assert.equal(story.events.get(readOnly.id)?.importance, 4)
          if (concurrent === 'unrelated') assert.equal(story.events.get(oldest.id)?.importance, 4)
        } finally { draft.close() }
        const path = join(folder, 'snapshot.sqlite')
        const snapshot = performance.now()
        story.snapshotTo(path)
        const snapshotMs = performance.now() - snapshot
        const pack = performance.now()
        const compressed = gzipSync(readFileSync(path))
        const gzipMs = performance.now() - pack
        rows.push({ count, repeat, route, concurrent, result, fullReadMs, scopedReadMs, stageMs, publishMs, snapshotMs, gzipMs, bytes: compressed.length })
      } finally {
        story.close()
        for (const file of readdirSync(folder)) unlinkSync(join(folder, file))
        rmdirSync(folder)
      }
    }
  }
}
const coverage = []
for (const kind of ['omitted-item-field', 'item-beyond-view-limit', 'unrelated-item-field']) {
  const story = createSessionStore(':memory:', {
    id: 'coverage', name: 'Keeper settlement coverage', world: { id: 'benchmark', name: 'Synthetic world' },
  })
  try {
    story.edit({
      turn: 1,
      places: [{ key: 'room', name: 'Room' }],
      items: Array.from({ length: 101 }, (_, index) => ({
        key: `item-${index}`, name: `Item ${index}`, description: 'Original description', at: { location: 'room' },
      })),
    })
    const key = kind === 'item-beyond-view-limit' ? 'item-100' : 'item-0'
    const view = story.records()
    assert.equal(view.items.some(item => item.key === key), kind !== 'item-beyond-view-limit')
    const draft = stageKeeper({ store: { story } })
    try {
      const session = draft.job.store.story
      const lookup = createTools(() => ({ session, turn: 1, policy: { flaky: false, recall: 1 }, observeItem: draft.observeItem }), { write: false })
        .find(tool => tool.name === 'get_item')
      assert.ok(lookup)
      // A read after a draft write must see that same write during publication.
      session.edit({ turn: 1, itemEdits: [{ item: key, quality: 'Polished in the draft' }] })
      const observed = await lookup.execute({ item: key }, { agent: { session: { id: 'coverage' } } })
      assert.equal(observed?.quality, 'Polished in the draft')
      const changing = story.items.getBySourceId(kind === 'unrelated-item-field' ? 'item-1' : key)
      assert.ok(changing)
      // Change a field the earlier staged write does not replace.
      const patch = kind === 'item-beyond-view-limit' ? { quantity: 2 } : { description: 'Updated description' }
      story.items.update(changing.id, patch)
      session.edit({ turn: 1, events: [{ turn: 1, round: 1, text: `${observed.description}. Quantity: ${observed.quantity}.`, importance: 2 }] })
      assert.deepEqual(story.records(), view)
      let result = 'published'
      try { story.transaction(() => draft.publish()) } catch (error) {
        if (!(error instanceof KeeperSnapshotConflict)) throw error
        result = 'conflict'
      }
      assert.equal(result, kind === 'unrelated-item-field' ? 'published' : 'conflict')
      assert.equal(story.events.list().length, result === 'conflict' ? 0 : 1)
      assert.equal(story.items.getBySourceId(key)?.quality === 'Polished in the draft', result === 'published')
      assert.deepEqual(Object.fromEntries(Object.keys(patch).map(field => [field, story.items.get(changing.id)?.[field]])), patch)
      coverage.push({ kind, result })
    } finally { draft.close() }
  } finally { story.close() }
}
writeFileSync(output, JSON.stringify({ rows, coverage }, null, 2))
