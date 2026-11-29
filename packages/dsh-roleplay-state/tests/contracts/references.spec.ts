import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodeSqliteDriver } from '../../src/driver/node-sqlite.ts'
import type { SessionStore } from '../../src/index.ts'
import { memoryStore, newCharacter } from '../helpers.ts'

/**
 * Rows that name their target by a kind and an id cannot have a database foreign key, so what keeps them honest is the repositories. Every such column is listed here with the table each kind
 * points at; a new polymorphic column must be added, and the scan fails for it when something it names was removed and the row stayed.
 */
const TABLE = { character: 'characters', location: 'locations', item: 'items', exit: 'exits', lore: 'lore', faction: 'factions', event: 'events' } as const
const REFERENCES: { table: string; kind: string; id: string; fixedKind?: keyof typeof TABLE }[] = [
  { table: 'variable_values', kind: 'subject', id: 'subject_id' },
  { table: 'placements', kind: 'kind', id: 'entity_id' },
  { table: 'consolidation_items', kind: 'kind', id: 'subject_id' },
  { table: 'item_holdings', kind: 'holder_kind', id: 'holder_id' },
  { table: 'openers', kind: 'target_kind', id: 'target_id' },
  { table: 'visual_identities', kind: 'subject_kind', id: 'subject_id' },
  { table: 'entity_knowledge', kind: 'subject_kind', id: 'subject_id' },
  { table: 'lore_subjects', kind: 'subject_kind', id: 'subject_id' },
]

let folder: string | undefined
afterEach(() => { if (folder !== undefined) rmSync(folder, { recursive: true, force: true }); folder = undefined })

/** Every row that names something that is not there. */
function orphans(store: SessionStore): string[] {
  folder = mkdtempSync(join(tmpdir(), 'references-'))
  const path = join(folder, 'copy.sqlite')
  store.snapshotTo(path)
  const db = nodeSqliteDriver.open(path)
  const found: string[] = []
  for (const reference of REFERENCES) {
    const rows = db.all<{ kind: string; id: number }>(`SELECT ${reference.kind} AS kind, ${reference.id} AS id FROM ${reference.table}`)
    for (const row of rows) {
      const target = row.kind === 'world' ? 'world' : TABLE[row.kind as keyof typeof TABLE]
      if (target === undefined) { found.push(`${reference.table}: unknown kind ${row.kind}`); continue }
      if (target === 'world') continue
      if (db.get(`SELECT 1 AS present FROM ${target} WHERE id = ?`, [row.id]) === undefined) found.push(`${reference.table} names ${row.kind} ${row.id}, which is gone`)
    }
  }
  db.close()
  return found
}

function story() {
  const store = memoryStore()
  const person = store.characters.add(newCharacter())
  const place = store.locations.add({ sourceId: 'hall', name: 'Hall', description: '', features: [] })
  const box = store.items.add({ sourceId: 'box', name: 'Box', description: '', quantity: 1, unique: true, quality: '', notable: false, hidden: false, container: { state: 'closed' } }, { kind: 'location', locationId: place.id })
  const key = store.items.add({ sourceId: 'key', name: 'Key', description: '', quantity: 1, unique: true, quality: '', notable: false, hidden: false }, { kind: 'character', characterId: person.id, mode: 'held' } as never)
  store.variables.define({ key: 'dust', name: 'Dust', kind: 'number', subject: 'item', min: 0, max: 5 })
  store.variables.set('dust', 'item', box.id, { value: 2 }, 1)
  store.visualIdentities.set('item', box.id, { description: 'A plain box.', tags: [], negativeTags: [] })
  store.knowledge.learn(person.id, 'item', box.id, 1)
  store.items.setOpeners({ kind: 'item', id: box.id }, [key.id])
  const lore = store.lore.add({ sourceId: 'box-lore', title: 'The box', kind: 'custom', summary: '', body: 'It is old.', subjects: [{ kind: 'item', id: box.id }], related: [], sources: [] })
  store.consolidation.enqueue({ kind: 'item', subjectId: box.id, note: 'made up', turn: 1 })
  return { store, person, place, box, key, lore }
}

describe('rows that name their target by kind and id', () => {
  it('start with none pointing at nothing', () => {
    const { store } = story()
    expect(orphans(store)).toEqual([])
  })

  it('leave nothing behind when an item is used up', () => {
    const { store, box } = story()
    expect(store.items.remove(box.id)).toBe(true)
    expect(orphans(store)).toEqual([])
  })

  it('leave nothing behind when a piece of lore is removed', () => {
    const { store, lore } = story()
    const about = store.lore.add({ sourceId: 'about-lore', title: 'About the box lore', kind: 'custom', summary: '', body: 'x', subjects: [{ kind: 'lore', id: lore.id }], related: [], sources: [] })
    store.knowledge.learn(store.characters.list()[0]!.id, 'lore', lore.id, 1)
    store.lore.remove(lore.id)
    expect(store.lore.get(about.id)).toBeDefined()
    expect(orphans(store)).toEqual([])
  })

  it('leave nothing behind when a way between places is removed', () => {
    const { store, place, key } = story()
    const yard = store.locations.add({ sourceId: 'yard', name: 'Yard', description: '', features: [] })
    const exit = store.locations.addExit({ fromId: place.id, toId: yard.id, description: 'a door', state: 'locked', note: '', travelSeconds: 5 } as never)
    store.items.setOpeners({ kind: 'exit', id: exit.id }, [key.id])
    store.knowledge.learn(store.characters.list()[0]!.id, 'exit', exit.id, 1)
    store.locations.removeExit(exit.id)
    expect(orphans(store)).toEqual([])
  })

  it('leave nothing behind when a draft event is removed after a claim, a concealment and a perception named it', () => {
    const { store, person } = story()
    const other = store.characters.add(newCharacter({ sourceId: 'second', name: 'Second' }))
    const made = store.edit({ turn: 1, events: [{ turn: 1, round: 1, text: 'Second says something.', importance: 2, perceivedBy: [{ character: 'eleanor-graves', mode: 'witnessed' }] }], claims: [{ text: 'A theory.', byCharacter: 'second', assertedInNew: 0 }] })
    const event = made.eventIds[0]!
    store.concealment.hide(event, other.id)
    void person
    expect(() => store.events.remove(event)).not.toThrow()
    const left = store.claims.list().filter(claim => claim.assertedEventId === event)
    expect(left).toEqual([])
  })
})

describe('finding rows that point at nothing in a session that already has them', () => {
  it('reports each one with where it is, and nothing for a clean session', async () => {
    const { danglingReferences } = await import('../../src/records/references.ts')
    const { store, box } = story()
    expect(danglingReferences(store)).toEqual([])
    folder = mkdtempSync(join(tmpdir(), 'references-'))
    const path = join(folder, 'copy.sqlite')
    store.snapshotTo(path)
    const db = nodeSqliteDriver.open(path)
    db.exec('PRAGMA foreign_keys = OFF')
    db.run('DELETE FROM items WHERE id = ?', [box.id])
    db.close()
    const { openSessionStore } = await import('../../src/index.ts')
    const reopened = openSessionStore(path)
    const found = danglingReferences(reopened)
    expect(found.map(finding => finding.code)).toEqual(expect.arrayContaining(['dangling-reference']))
    const said = found.map(finding => finding.message).join('\n')
    expect(said).toContain('tracked value dust names the item')
    expect(said).toContain('visual identity names the item')
    expect(said).toContain('lore "The box" names the item')
    reopened.close()
  })
})
