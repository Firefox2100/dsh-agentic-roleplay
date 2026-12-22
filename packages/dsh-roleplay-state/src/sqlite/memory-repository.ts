import { DEFAULT_CONFIDENCE, type CharacterMemory, type CharacterMemoryPatch, type EvidenceRelation, type MemoryEvidence, type MemoryId, type NewCharacterMemory, type PastBelief, type PerceptionId } from 'dsh-roleplay-model'
import type { Clock } from '../clock.ts'
import type { SqlDatabase } from '../driver/types.ts'
import { NotFoundError } from '../errors.ts'
import type { MemoryRepository } from '../repositories.ts'
import type { IndexWrites } from './event-repository.ts'
import { guard, parseNumberList, toJson } from './support.ts'

interface MemoryRow {
  id: number
  character_id: number
  kind: CharacterMemory['kind']
  text: string
  about: string
  importance: number
  confidence: CharacterMemory['confidence']
  turn: number
  recalls: number
  last_recalled_turn: number | null
  created_at: string
}

const toMemory = (row: MemoryRow): CharacterMemory => ({
  id: row.id,
  characterId: row.character_id,
  kind: row.kind,
  text: row.text,
  about: parseNumberList(row.about, 'memories.about'),
  importance: row.importance,
  confidence: row.confidence,
  turn: row.turn,
  recalls: row.recalls,
  ...(row.last_recalled_turn === null ? {} : { lastRecalledTurn: row.last_recalled_turn }),
  createdAt: row.created_at,
})

export class SqliteMemoryRepository implements MemoryRepository {
  constructor(private readonly db: SqlDatabase, private readonly clock: Clock, private readonly index: IndexWrites) {}

  add(memory: NewCharacterMemory): CharacterMemory {
    return guard(() => {
      const { lastInsertRowid } = this.db.run(
        'INSERT INTO memories (character_id, kind, text, about, importance, confidence, turn, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [memory.characterId, memory.kind, memory.text, toJson(memory.about), memory.importance, memory.confidence ?? DEFAULT_CONFIDENCE, memory.turn, this.clock().toISOString()],
      )
      const added = this.require(Number(lastInsertRowid))
      this.index.put({ kind: 'memory', refId: added.id, characterId: added.characterId, text: added.text })
      return added
    })
  }

  get(id: MemoryId): CharacterMemory | undefined {
    const row = this.db.get<MemoryRow>('SELECT * FROM memories WHERE id = ?', [id])
    return row === undefined ? undefined : toMemory(row)
  }

  list(characterId: number): CharacterMemory[] {
    return this.db.all<MemoryRow>('SELECT * FROM memories WHERE character_id = ? ORDER BY id', [characterId]).map(toMemory)
  }

  update(id: MemoryId, patch: CharacterMemoryPatch, turn?: number): CharacterMemory {
    return guard(() => {
      const current = this.require(id)
      const revised = (patch.text !== undefined && patch.text !== current.text) || (patch.confidence !== undefined && patch.confidence !== current.confidence)
      if (revised) this.keep(current, 'revised', turn)
      this.db.run('UPDATE memories SET text = ?, about = ?, importance = ?, confidence = ?, turn = ? WHERE id = ?', [
        patch.text ?? current.text, toJson(patch.about ?? current.about), patch.importance ?? current.importance, patch.confidence ?? current.confidence,
        revised && turn !== undefined ? turn : current.turn, id,
      ])
      const changed = this.require(id)
      this.index.put({ kind: 'memory', refId: id, characterId: changed.characterId, text: changed.text })
      return changed
    })
  }

  touch(ids: readonly MemoryId[], turn: number): void {
    this.db.transaction(() => {
      for (const id of ids) this.db.run('UPDATE memories SET recalls = recalls + 1, last_recalled_turn = ? WHERE id = ?', [turn, id])
    })
  }

  remove(id: MemoryId, turn?: number): boolean {
    const current = this.get(id)
    if (current !== undefined) this.keep(current, 'retracted', turn)
    this.index.remove('memory', id)
    return this.db.run('DELETE FROM memories WHERE id = ?', [id]).changes > 0
  }

  past(characterId: number): PastBelief[] {
    return this.db.all<{ id: number; memory_id: number | null; character_id: number; kind: PastBelief['kind']; text: string; about: string; importance: number; confidence: PastBelief['confidence']; formed_turn: number; ended_turn: number | null; how: PastBelief['how'] }>('SELECT * FROM memory_history WHERE character_id = ? ORDER BY id', [characterId]).map(row => ({
      id: row.id, ...(row.memory_id === null ? {} : { memoryId: row.memory_id }), characterId: row.character_id, kind: row.kind, text: row.text, about: parseNumberList(row.about, 'memory_history.about'),
      importance: row.importance, confidence: row.confidence, formedTurn: row.formed_turn, ...(row.ended_turn === null ? {} : { endedTurn: row.ended_turn }), how: row.how,
    }))
  }

  /** Writes what a belief said to the history before it changes or goes; the history is not searched and never reaches a character's recall. */
  private keep(memory: CharacterMemory, how: PastBelief['how'], turn: number | undefined): void {
    this.db.run('INSERT INTO memory_history (memory_id, character_id, kind, text, about, importance, confidence, formed_turn, ended_turn, how, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [how === 'revised' ? memory.id : null, memory.characterId, memory.kind, memory.text, toJson(memory.about), memory.importance, memory.confidence, memory.turn, turn ?? null, how, this.clock().toISOString()])
  }

  addEvidence(memoryId: MemoryId, perceptionId: PerceptionId, relation: EvidenceRelation, turn: number): void {
    this.require(memoryId)
    guard(() => this.db.run('INSERT INTO memory_evidence (memory_id, perception_id, relation, turn) VALUES (?, ?, ?, ?) ON CONFLICT (memory_id, perception_id) DO UPDATE SET relation = excluded.relation, turn = excluded.turn', [memoryId, perceptionId, relation, turn]))
  }

  evidenceOf(memoryId: MemoryId): MemoryEvidence[] {
    return this.db.all<{ memory_id: number; perception_id: number; relation: EvidenceRelation; turn: number }>('SELECT * FROM memory_evidence WHERE memory_id = ? ORDER BY perception_id', [memoryId])
      .map(row => ({ memoryId: row.memory_id, perceptionId: row.perception_id, relation: row.relation, turn: row.turn }))
  }

  evidenceIndex(characterId: number): { folded: Map<PerceptionId, MemoryId[]>; disputed: Set<MemoryId> } {
    const rows = this.db.all<{ memory_id: number; perception_id: number; relation: EvidenceRelation }>('SELECT e.memory_id, e.perception_id, e.relation FROM memory_evidence e JOIN memories m ON m.id = e.memory_id WHERE m.character_id = ? ORDER BY e.memory_id', [characterId])
    const folded = new Map<PerceptionId, MemoryId[]>()
    const disputed = new Set<MemoryId>()
    for (const row of rows) {
      if (row.relation === 'contradicts') disputed.add(row.memory_id)
      else if (row.relation === 'supports') folded.set(row.perception_id, [...(folded.get(row.perception_id) ?? []), row.memory_id])
    }
    return { folded, disputed }
  }

  private require(id: MemoryId): CharacterMemory {
    const memory = this.get(id)
    if (memory === undefined) throw new NotFoundError(`memory ${id} does not exist`)
    return memory
  }
}
