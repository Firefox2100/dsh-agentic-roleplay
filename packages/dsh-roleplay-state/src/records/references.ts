import type { Session } from '../plugin.ts'
import type { LintFinding } from './lint.ts'

type Target = Pick<Session, 'characters' | 'locations' | 'items' | 'lore' | 'variables' | 'knowledge' | 'consolidation' | 'placements'> & Partial<Pick<Session, 'visualIdentities'>>

/**
 * Rows that name a place, a person, a thing, a way or a piece of lore by kind and id have no foreign key, so a removal or a failed write can leave one pointing at nothing. Each is reported
 * with where it is, so that it can be mended; nothing reads such a row, so it does no harm beyond clutter.
 */
export function danglingReferences(target: Target): LintFinding[] {
  const people = new Set(target.characters.list().map(character => character.id))
  const places = new Set(target.locations.list().map(place => place.id))
  const things = new Set(target.items.list().map(item => item.id))
  const ways = new Set(target.locations.allExits().map(exit => exit.id))
  const lore = new Set(target.lore.list().map(entry => entry.id))
  const exists = (kind: string, id: number): boolean => {
    switch (kind) {
      case 'character': return people.has(id)
      case 'location': return places.has(id)
      case 'item': return things.has(id)
      case 'exit': return ways.has(id)
      case 'lore': return lore.has(id)
      case 'world': return true
      default: return true
    }
  }
  const found: LintFinding[] = []
  const report = (where: string, kind: string, id: number): void => {
    if (exists(kind, id)) return
    found.push({ severity: 'warning', code: 'dangling-reference', subject: { kind: 'reference', key: `${where} ${kind} ${id}` }, message: `${where} names the ${kind} ${id}, which is gone` })
  }
  for (const value of target.variables.all()) report(`tracked value ${value.variable}`, value.subject, value.subjectId)
  for (const identity of target.visualIdentities?.list() ?? []) report('visual identity', identity.subjectKind, identity.subjectId)
  for (const item of target.consolidation.pending()) report('a made-up thing waiting to be fitted in', item.kind, item.subjectId)
  for (const entry of target.lore.list()) for (const subject of entry.subjects) report(`lore "${entry.title}"`, subject.kind, subject.id)
  for (const character of target.characters.list()) {
    for (const known of target.knowledge.list(character.id)) report(`what ${character.name} knows`, known.subjectKind, known.subjectId)
    const placement = target.placements.get('character', character.id)
    if (placement !== undefined) report(`where ${character.name} is`, 'location', placement.locationId)
  }
  for (const item of target.items.list()) {
    for (const key of target.items.openers({ kind: 'item', id: item.id })) report(`what opens ${item.name}`, 'item', key)
  }
  for (const exit of target.locations.allExits()) for (const key of target.items.openers({ kind: 'exit', id: exit.id })) report(`what opens way ${exit.id}`, 'item', key)
  return found
}
