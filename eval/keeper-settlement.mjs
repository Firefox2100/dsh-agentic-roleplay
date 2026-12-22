// Run with Node 24+ and --experimental-transform-types after building the state package.
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { stageKeeper, KeeperSnapshotConflict } from '../packages/dsh-agentic-roleplay-core/src/host/orchestration/keeper-stage.ts'
import { createSessionStore } from '../packages/dsh-roleplay-state/lib/index.js'
import { readRecords } from '../packages/dsh-roleplay-state/src/records/read.ts'

const output = process.argv[2]
if (!output) throw new Error('Usage: node --experimental-transform-types eval/keeper-settlement.mjs <report.json>')
const rows = []
for (const count of [100, 5000]) {
  for (let repeat = 1; repeat <= 3; repeat++) {
    for (const concurrent of ['none', 'unrelated', 'overlap']) {
      const folder = mkdtempSync(join(tmpdir(), 'keeper-settlement-'))
      const story = createSessionStore(join(folder, 'story.sqlite'), {
        id: 'benchmark', name: 'Keeper settlement benchmark', world: { id: 'benchmark', name: 'Synthetic world' },
      })
      try {
        story.transaction(() => {
          for (let turn = 1; turn <= count; turn++) {
            story.edit({ turn, events: [{ turn, round: 1, text: `Story event ${turn}`, importance: 2 }] })
          }
        })
        const newest = story.events.list({ fromTurn: count }).at(-1)
        const oldest = story.events.list({ fromTurn: 1, toTurn: 1 })[0]
        assert.ok(newest && oldest)
        const fullStart = performance.now()
        const full = readRecords(story)
        const fullReadMs = performance.now() - fullStart
        const scopeStart = performance.now()
        const scoped = readRecords(story, { only: ['events'], rounds: [{ turn: count, round: 1 }] })
        const scopedReadMs = performance.now() - scopeStart
        assert.deepEqual(scoped.events, full.events.filter(event => event.turn === count && event.round === 1))
        const start = performance.now()
        const draft = stageKeeper({ store: { story } })
        const stageMs = performance.now() - start
        let result = 'published'
        let publishMs
        try {
          draft.job.store.story.edit({ turn: count, eventEdits: [{ id: newest.id, importance: 3 }] })
          if (concurrent !== 'none') {
            story.edit({ turn: count, eventEdits: [{ id: concurrent === 'overlap' ? newest.id : oldest.id, importance: 4 }] })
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
          assert.equal(result, concurrent === 'none' ? 'published' : 'conflict')
          assert.equal(story.events.get(newest.id)?.sealed, concurrent === 'none')
          assert.equal(story.events.get(newest.id)?.importance, concurrent === 'none' ? 3 : concurrent === 'overlap' ? 4 : 2)
          if (concurrent === 'unrelated') assert.equal(story.events.get(oldest.id)?.importance, 4)
        } finally { draft.close() }
        const path = join(folder, 'snapshot.sqlite')
        const snapshot = performance.now()
        story.snapshotTo(path)
        const snapshotMs = performance.now() - snapshot
        const pack = performance.now()
        const compressed = gzipSync(readFileSync(path))
        const gzipMs = performance.now() - pack
        rows.push({ count, repeat, concurrent, result, fullReadMs, scopedReadMs, stageMs, publishMs, snapshotMs, gzipMs, bytes: compressed.length })
      } finally {
        story.close()
        for (const file of readdirSync(folder)) unlinkSync(join(folder, file))
        rmdirSync(folder)
      }
    }
  }
}
writeFileSync(output, JSON.stringify({ rows }, null, 2))
