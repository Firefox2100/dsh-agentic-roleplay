// Use the built state package. This deterministic benchmark does not send any model requests.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { createSessionStore, createTools } from '../packages/dsh-roleplay-state/lib/index.js'

const [output] = process.argv.slice(2)
if (!output) throw new Error('Expected a report path')
const rows = []
const scope = { only: ['knowledge'] }
for (const count of [100, 500, 5000]) {
  const story = createSessionStore(':memory:', { id: 'stress', name: 'Stress', world: { id: 'world', name: 'World' } })
  try {
    const keys = ['crowded', 'thin-a', 'thin-b', 'thin-c']
    const actors = keys.map(sourceId => story.characters.add({
      sourceId, name: sourceId, aliases: [], kind: 'person', tier: 'principal', role: 'npc', control: 'agent',
      summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] },
    }))
    story.transaction(() => {
      for (let index = 0; index < count; index += 1) {
        const place = story.locations.add({ sourceId: `place-${index}`, name: `Place ${index}`, description: '', features: [] })
        story.knowledge.learn(actors[0].id, 'location', place.id, index, true)
        if (index < actors.length - 1) story.knowledge.learn(actors[index + 1].id, 'location', place.id, 1, true)
      }
    })
    const tool = createTools(() => ({ session: story, turn: count, policy: { flaky: false, recall: 1 } }), { write: false })
      .find(tool => tool.name === 'read_records')
    assert.ok(tool)
    const read = args => tool.execute({ sections: ['knowledge'], ...args }, { agent: { session: { id: 'stress' } } })
    const identity = row => `${row.character}/${row.kind}/${row.subject}`
    const decisive = [`crowded/location/place-${count - 1}`, ...keys.slice(1).map((key, index) => `${key}/location/place-${index}`)]
    const record = (route, view, ms) => {
      const selected = new Set(view.knowledge.map(identity))
      rows.push({ count, route, ms, shown: view.knowledge.length, characters: new Set(view.knowledge.map(row => row.character)).size,
        decisiveShown: decisive.filter(key => selected.has(key)).length, truncated: view.truncated?.knowledge,
        bytes: Buffer.byteLength(JSON.stringify(view)) })
    }
    for (let repeat = 0; repeat < 3; repeat += 1) {
      const start = performance.now()
      const legacy = story.records(scope)
      record('legacy', legacy, performance.now() - start)
      const began = performance.now()
      const first = await read({})
      record('fair', first, performance.now() - began)
      assert.equal(first.knowledge.filter(row => decisive.includes(identity(row))).length, decisive.length)
      const seen = new Set(first.knowledge.map(identity))
      for (let cursor = first.truncated?.knowledge?.next_offset; cursor !== undefined;) {
        const page = await read({ knowledge_offset: cursor })
        for (const row of page.knowledge) {
          assert.ok(!seen.has(identity(row)))
          seen.add(identity(row))
        }
        cursor = page.truncated?.knowledge?.next_offset
      }
      assert.equal(seen.size, count + actors.length - 1)
      const focused = await read({ knowledge_character: 'thin-c' })
      assert.deepEqual(focused.knowledge.map(identity), ['thin-c/location/place-2'])
      assert.equal(focused.truncated, undefined)
    }
  } finally { story.close() }
}
writeFileSync(output, JSON.stringify({ rows }, null, 2))
