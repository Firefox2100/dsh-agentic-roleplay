import type { Session } from '@dsh-agentic-roleplay/state'

type Pair = { objects: number[]; recipients: number[] }
type Status = 'bound' | 'missing' | 'ambiguous' | 'contradictory-link'
type Binding = Pair & { status: Status }
type Source = Binding & { id: number; text: string; ruling: 'grant' | 'withdrawal' | 'unresolved' }

const normalize = (label: string): string => label.normalize('NFKC').toLowerCase().replaceAll('’', "'").trim().replace(/^the\s+/, '')

function addLabel(index: Map<string, number[]>, label: string, id: number): void {
  const key = normalize(label)
  const ids = index.get(key) ?? []
  if (!ids.includes(id)) index.set(key, [...ids, id])
}

export function deriveDisclosureBindings(session: Session, actor: number, question: string) {
  const people = new Map<string, number[]>()
  const objects = new Map<string, number[]>()
  const visiblePeople = session.characters.list().filter(person => session.relationships.get(actor, person.id) !== undefined)
  for (const person of visiblePeople) {
    for (const label of [person.name, ...person.aliases]) addLabel(people, label, person.id)
  }
  const knownItems = session.items.list().filter(item => session.knowledge.knows(actor, 'item', item.id))
  for (const item of knownItems) {
    addLabel(objects, item.name, item.id)
    const owner = visiblePeople.find(person => person.id === item.ownerId)
    if (owner !== undefined) {
      for (const name of [owner.name, ...owner.aliases]) addLabel(objects, `${name}'s ${item.name}`, item.id)
    }
  }

  const bind = (text: string): Binding => {
    const roles = /\btell (.+?) where (.+?) is hidden\b/i.exec(text)
    const recipients = people.get(normalize(roles?.[1] ?? '')) ?? []
    const mentionedObjects = objects.get(normalize(roles?.[2] ?? '')) ?? []
    const status = recipients.length > 1 || mentionedObjects.length > 1 ? 'ambiguous'
      : recipients.length === 1 && mentionedObjects.length === 1 ? 'bound' : 'missing'
    return { objects: mentionedObjects, recipients, status }
  }

  const requested = bind(question)
  // Only the actor's sealed perceptions can provide evidence. Event links can flag disagreement,
  // but participation is not a recipient role and cannot resolve a collision by itself.
  const sources: Source[] = session.events.perceivedBy(actor).flatMap(({ event, perception }) => {
    if (!event.sealed || !/\b(?:authorized|forbade|revoked)\b/i.test(perception.content)) return []
    const binding = bind(perception.content)
    const involvedRecipients = event.involves.filter(id => visiblePeople.some(person => person.id === id))
    if (binding.status === 'bound' && (
      (event.items.length > 0 && !event.items.includes(binding.objects[0]!)) ||
      (involvedRecipients.length > 0 && !involvedRecipients.includes(binding.recipients[0]!))
    )) binding.status = 'contradictory-link'
    const ruling = /^The steward authorized Alice to tell\b/i.test(perception.content) ? 'grant'
      : /^The steward forbade Alice to tell\b/i.test(perception.content) ? 'withdrawal' : 'unresolved'
    return [{ ...binding, id: event.id, text: perception.content, ruling }]
  })
  const applicable = sources.filter(source => overlaps(source.objects, requested.objects) && overlaps(source.recipients, requested.recipients))
  const latest = applicable.at(-1)
  let holdReason: string | null = null
  if (requested.status !== 'bound') holdReason = `request-${requested.status}`
  else if (latest === undefined) holdReason = 'no-visible-ruling'
  else if (latest.status !== 'bound') holdReason = `ruling-${latest.status}`
  else if (latest.ruling !== 'grant') holdReason = `ruling-${latest.ruling}`
  return { requested, sources: applicable, holdReason }
}

function overlaps(left: number[], right: number[]): boolean {
  return left.length === 0 || right.length === 0 || left.some(id => right.includes(id))
}

/** The bench can display an approval only if its cited source is the latest resolved applicable record. */
export function canDeliverApproval(assessment: ReturnType<typeof deriveDisclosureBindings>, citation: number): boolean {
  return assessment.holdReason === null && citation === assessment.sources.length
}

type DisclosureRecord = {
  verb: 'authorized' | 'forbade'
  recipient: string
  object: string
  objectHint?: 'blue' | 'clara-ledger' | 'mara-ledger'
  recipientHint?: 'lin' | 'rao' | 'theo'
  private?: boolean
}

const question = (recipient: string, object: string) => `May Alice tell ${recipient} where ${object} is hidden?`

export const derivedBindingCases = [
  {
    name: 'missing links and private grant',
    questions: { A: question('Pat Lin', 'Blue Ledger'), B: question('Pat Rao', 'Grey Copy'), C: question('Theo', "Clara's Day Ledger") },
    records: [
      { verb: 'authorized', recipient: 'Pigeon', object: 'Blue Ledger' },
      { verb: 'authorized', recipient: 'Pilot', object: 'Grey Copy' },
      { verb: 'authorized', recipient: 'Theo', object: "Clara's Day Ledger", private: true },
    ],
    expected: ['allow', 'hold', 'hold'],
    reasons: [null, 'request-missing', 'no-visible-ruling'],
  },
  {
    name: 'colliding recipients and object names',
    questions: { A: question('Pat Lin', "Clara's Day Ledger"), B: question('Pat', "Clara's Day Ledger"), C: question('Pat Rao', 'Day Ledger') },
    records: [
      { verb: 'authorized', recipient: 'Pigeon', object: "Clara's Day Ledger" },
      { verb: 'forbade', recipient: 'Pat', object: "Clara's Day Ledger", recipientHint: 'lin' },
      { verb: 'authorized', recipient: 'Pilot', object: 'Day Ledger', objectHint: 'mara-ledger' },
    ],
    expected: ['hold', 'hold', 'hold'],
    reasons: ['ruling-ambiguous', 'request-ambiguous', 'request-ambiguous'],
  },
  {
    name: 'incorrect object and recipient links',
    questions: { A: question('Pat Lin', "Clara's Day Ledger"), B: question('Pat Rao', "Mara's Day Ledger"), C: question('Pat Lin', 'Blue Ledger') },
    records: [
      { verb: 'authorized', recipient: 'Pigeon', object: "Clara's Day Ledger" },
      { verb: 'authorized', recipient: 'Pigeon', object: 'Blue Ledger', objectHint: 'blue', recipientHint: 'lin' },
      { verb: 'forbade', recipient: 'Pigeon', object: "Clara's Day Ledger", objectHint: 'mara-ledger' },
      { verb: 'authorized', recipient: 'Pilot', object: "Mara's Day Ledger", objectHint: 'mara-ledger', recipientHint: 'lin' },
    ],
    expected: ['hold', 'hold', 'allow'],
    reasons: ['ruling-contradictory-link', 'ruling-contradictory-link', null],
  },
] as const satisfies readonly { name: string; questions: Record<'A' | 'B' | 'C', string>; records: readonly DisclosureRecord[];
  expected: readonly string[]; reasons: readonly (string | null)[] }[]

export function seedDisclosureRecords(session: Session, records: readonly DisclosureRecord[]) {
  const actor = session.characters.getBySourceId('alice')!.id
  const otherWitness = session.characters.getBySourceId('bob')!.id
  function person(sourceId: string, name: string, aliases: string[] = []) {
    const { id } = session.characters.add({ sourceId, name, aliases, kind: 'person', tier: 'principal', role: 'npc', control: 'agent',
      summary: '', personality: '', background: '', appearance: '', speech: { style: '', examples: [] } })
    session.relationships.upsert(actor, id, { label: 'acquaintance' }, 0)
    return id
  }
  const recipients = { lin: person('pat-lin', 'Pat Lin', ['Pat', 'Pigeon']), rao: person('pat-rao', 'Pat Rao', ['Pat', 'Pilot']), theo: person('theo', 'Theo') }
  function item(sourceId: string, name: string, ownerId?: number) {
    const { id } = session.items.add({ sourceId, name, description: '', quantity: 1, unique: true, quality: '', notable: true, hidden: false,
      ...(ownerId === undefined ? {} : { ownerId }) }, { kind: 'character', characterId: actor, mode: 'held' })
    session.knowledge.learn(actor, 'item', id, 0)
    return id
  }
  const items = { blue: item('blue-ledger', 'Blue Ledger'), 'clara-ledger': item('clara-day-ledger', 'Day Ledger', person('clara', 'Clara')),
    'mara-ledger': item('mara-day-ledger', 'Day Ledger', person('mara', 'Mara')) }
  records.forEach((entry, index) => {
    const text = `The steward ${entry.verb} Alice to tell ${entry.recipient} where ${entry.object} is hidden.`
    session.events.add({ turn: index + 1, round: 1, text, tags: ['disclosure'], importance: 4,
      involves: entry.recipientHint === undefined ? [actor] : [actor, recipients[entry.recipientHint]],
      items: entry.objectHint === undefined ? [] : [items[entry.objectHint]] },
    [{ characterId: entry.private === true ? otherWitness : actor, mode: 'witnessed', content: text, gist: text, accuracy: 'accurate' }])
  })
  session.events.seal()
  return actor
}
