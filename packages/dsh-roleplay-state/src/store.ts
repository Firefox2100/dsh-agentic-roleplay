import { forget, type Forgetting } from './sqlite/forget.ts'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CharacterId, Move, MovePlan, NewSession, StoryEvent, TriggerNote } from 'dsh-roleplay-model'
import { lapseNotes, runTriggers, type TriggerRun, type TriggerRunOptions } from './records/triggers.ts'
import { deliverNotes, type Delivery } from './records/deferred.ts'
import type { TriggerClock } from './records/trigger-rules.ts'
import { moveCharacter, planKnownMove, planMove } from './records/movement.ts'
import { systemClock, type Clock } from './clock.ts'
import { nodeSqliteDriver } from './driver/node-sqlite.ts'
import type { OpenOptions, SqlDatabase, SqlDriver } from './driver/types.ts'
import { ConflictError, CorruptDataError, NotFoundError, SchemaError } from './errors.ts'
import type {
  ClockRepository, VariableRepository, EngagementRepository, TriggerRepository, DiceRepository, RoutineRepository, CharacterRepository, CharacterStateRepository, EventRepository, IntentRepository, MemoryRepository, MetadataRepository,
  ConsolidationRepository, ItemRepository, KnowledgeRepository, LocationRepository, PendingCommitRepository, RelationshipRepository, PlacementRepository, RecallIndexRepository, SlotRepository, SummaryRepository, ThreadRepository, TransferEvidenceRepository, VectorSupport, VisualIdentityRepository,
  FactionRepository, FactionStateRepository, FactionMembershipRepository, FactionRelationshipRepository, FactionIntentRepository,
  LoreRepository, ClaimRepository, ConcealmentRepository, GroupRepository,
} from './repositories.ts'
import { denseScore, finishRecall, recall, recallCandidates, recallPool, type RecallPool, type MemoryPolicy, type RecallCandidate, type RecallEvidence, type RecallQuery, type Recalled } from './memory/recall.ts'
import { applyRecordsEdit, type EditResult, type RecordsEdit } from './records/edit.ts'
import { readRecords, type RecordsScope, type RecordsView } from './records/read.ts'
import { SqliteEventRepository } from './sqlite/event-repository.ts'
import { SqliteMemoryRepository } from './sqlite/memory-repository.ts'
import { SqliteClaimRepository, SqliteConcealmentRepository, SqliteGroupRepository } from './sqlite/claim-repositories.ts'
import { SqlitePendingCommitRepository, SqliteSummaryRepository, SqliteThreadRepository, SqliteTransferEvidenceRepository } from './sqlite/narrative-repositories.ts'
import { SqliteRecallIndex } from './sqlite/recall-index.ts'
import { SqliteEngagementRepository, SqliteRoutineRepository } from './sqlite/agenda-repositories.ts'
import { SqliteTriggerRepository } from './sqlite/trigger-repository.ts'
import { SqliteDiceRepository } from './sqlite/dice-repository.ts'
import { SqliteClockRepository } from './sqlite/clock-repository.ts'
import { SqliteVariableRepository } from './sqlite/variable-repository.ts'
import { SqliteItemRepository, SqliteSlotRepository } from './sqlite/item-repository.ts'
import { SqliteConsolidationRepository, SqliteRelationshipRepository } from './sqlite/relationship-repository.ts'
import { SqliteLocationRepository, SqlitePlacementRepository } from './sqlite/location-repository.ts'
import { vectorExtension } from './sqlite/vector-extension.ts'
import { SqliteCharacterRepository } from './sqlite/character-repository.ts'
import { SqliteIntentRepository } from './sqlite/intent-repository.ts'
import { SqliteMetadataRepository } from './sqlite/metadata-repository.ts'
import { inspect, migrate } from './sqlite/migrate.ts'
import { APPLICATION_ID, LATEST_VERSION } from './sqlite/schema.ts'
import { SqliteCharacterStateRepository } from './sqlite/state-repository.ts'
import { SqliteVisualIdentityRepository } from './sqlite/visual-identity-repository.ts'
import { SqliteKnowledgeRepository } from './sqlite/knowledge-repository.ts'
import { SqliteFactionIntentRepository, SqliteFactionMembershipRepository, SqliteFactionRelationshipRepository, SqliteFactionRepository, SqliteFactionStateRepository } from './sqlite/faction-repositories.ts'
import { SqliteLoreRepository } from './sqlite/lore-repository.ts'

export interface StoreOptions extends OpenOptions {
  /** Defaults to the driver on Node's built-in SQLite. */
  driver?: SqlDriver
  /** Supplies the time stamped on rows; defaults to the system clock. */
  clock?: Clock
  /** Whether to load the sqlite-vec extension for vector search. On by default; a session works without it when it is missing. */
  vectors?: boolean
}

/** One session: everything stored about it, reached through repositories. */
export interface SessionStore {
  readonly metadata: MetadataRepository
  readonly characters: CharacterRepository
  readonly characterStates: CharacterStateRepository
  readonly factions: FactionRepository
  readonly factionStates: FactionStateRepository
  readonly factionMemberships: FactionMembershipRepository
  readonly factionRelationships: FactionRelationshipRepository
  readonly factionIntents: FactionIntentRepository
  readonly lore: LoreRepository
  readonly intents: IntentRepository
  readonly events: EventRepository
  readonly memories: MemoryRepository
  readonly threads: ThreadRepository
  readonly claims: ClaimRepository
  readonly concealment: ConcealmentRepository
  readonly groups: GroupRepository
  readonly summaries: SummaryRepository
  readonly pendingCommits: PendingCommitRepository
  readonly transferEvidence: TransferEvidenceRepository
  readonly locations: LocationRepository
  readonly placements: PlacementRepository
  readonly relationships: RelationshipRepository
  readonly knowledge: KnowledgeRepository
  readonly consolidation: ConsolidationRepository
  readonly slots: SlotRepository
  readonly items: ItemRepository
  readonly visualIdentities: VisualIdentityRepository
  /** The story's own time. */
  readonly clock: ClockRepository
  /** What the story keeps track of: feelings, and whatever the world or the story declares. */
  readonly variables: VariableRepository
  /** The recurring day of each character. */
  readonly routines: RoutineRepository
  /** What characters have committed to, by date. */
  readonly engagements: EngagementRepository
  readonly triggers: TriggerRepository
  readonly dice: DiceRepository
  /** What the session can be searched by: its texts by words, and by meaning once vectors are stored. */
  readonly recallIndex: RecallIndexRepository
  /** Run `fn` atomically across the repositories; see {@link SqlDatabase.transaction}. */
  transaction<T>(fn: () => T): T
  /**
   * What a character is reminded of at this moment: what it took in and believes, chosen by what
   * the situation calls to mind and, with flaky memory, by how much of it is left.
   */
  recall(query: Omit<RecallQuery, 'characters'>, evidence?: RecallEvidence): Recalled[]
  /** The first stage of {@link SessionStore.recall}: retrieve by the cues, the words and the meaning of the moment, fuse, and over-retrieve. */
  recallPool(query: Omit<RecallQuery, 'characters'>, evidence?: Omit<RecallEvidence, 'rerank'>): RecallPool
  /** The last stage: choose the best of a pool, by a reranker's judgement when there is one, and count what is recalled. */
  finishRecall(pool: RecallPool, turn: number, rerank?: ReadonlyMap<string, number>, touch?: boolean): Recalled[]
  /**
   * What a character is reminded of, using the session's index as well as the cues: texts that match the
   * moment by words, and, when the vector of the moment is given (from the model that made the stored
   * vectors), texts that match it by meaning.
   * @throws {InvalidValueError} when the vector has other dimensions than the stored ones.
   */
  recallStored(query: Omit<RecallQuery, 'characters'>, options?: { queryVector?: readonly number[] }): Recalled[]
  /** What the session's index says about each candidate for a moment: by words, and by meaning when the vector of the moment is given. */
  storedEvidence(query: Omit<RecallQuery, 'characters'>, queryVector?: readonly number[]): Pick<RecallEvidence, 'lexical' | 'dense'>
  /**
   * Look up what happened (not what any character took in) by words and, with a vector, by meaning, best first.
   * The two searches are merged by reciprocal rank, so what ranks well in either comes first.
   */
  searchEvents(search: { text: string; vector?: readonly number[]; limit?: number; fromTurn?: number; toTurn?: number; minImportance?: number; locationId?: number; itemId?: number }): StoryEvent[]
  /** What a character could be reminded of, to be ranked by meaning before {@link recall}. */
  recallCandidates(query: Omit<RecallQuery, 'characters' | 'policy'>): RecallCandidate[]
  /**
   * Change the story's records (state, events and who took them in, beliefs, threads), together or not at all.
   * @throws {InvalidEditError} naming every problem; nothing was written then.
   */
  /** Whether a character can go there, and the way it would take. */
  planMove(characterId: CharacterId, move: Move): ReturnType<typeof planMove>
  /** Plan over only the places and directed exits this character knows. */
  planKnownMove(characterId: CharacterId, move: Move): ReturnType<typeof planMove>
  /** Move a character: its place changes, at the position or feature given. @throws {InvalidMoveError} naming every reason. */
  move(characterId: CharacterId, move: Move): MovePlan
  /** Apply an edit atomically; with `seal`, the events it adds are final at once (otherwise they stay drafts until sealed). */
  edit(edit: RecordsEdit, options?: { seal?: boolean }): EditResult
  /** Read the records back in the form models read them. */
  records(scope?: RecordsScope): RecordsView
  /** Fire the triggers whose conditions just came true, each together with its effects or not at all. */
  runTriggers(options: TriggerRunOptions): TriggerRun
  /** Let go of the beats and cues nobody took up in this many turns. */
  lapseNotes(turn: number, kept: { beats: number; cues: number }): TriggerNote[]
  /** Which of these notes are still to be told, and in what words as the story stands now; the others are withdrawn, with the reason. Nothing is changed. */
  deliverNotes(notes: readonly TriggerNote[], clock: TriggerClock): Delivery
  /** Write a consistent copy of the whole database to `path`, which must not exist. */
  snapshotTo(path: string): void
  /** Let go of parts of the story's records (its memory, tracked values, threads), together or not at all. */
  forget(parts: Forgetting): void
  close(): void
}

/** How many hits of each search are weighed when recalling. */
const STORED_CANDIDATES = 50
/** Reciprocal rank fusion: how much the first places count against the later ones. */
const RANK_OFFSET = 60

class SqliteSessionStore implements SessionStore {
  readonly metadata: SqliteMetadataRepository
  readonly characters: CharacterRepository
  readonly characterStates: CharacterStateRepository
  readonly factions: FactionRepository
  readonly factionStates: FactionStateRepository
  readonly factionMemberships: FactionMembershipRepository
  readonly factionRelationships: FactionRelationshipRepository
  readonly factionIntents: FactionIntentRepository
  readonly lore: LoreRepository
  readonly intents: IntentRepository
  readonly events: EventRepository
  readonly memories: MemoryRepository
  readonly threads: ThreadRepository
  readonly claims: ClaimRepository
  readonly concealment: ConcealmentRepository
  readonly groups: GroupRepository
  readonly summaries: SummaryRepository
  readonly pendingCommits: PendingCommitRepository
  readonly transferEvidence: TransferEvidenceRepository
  readonly locations: LocationRepository
  readonly placements: PlacementRepository
  readonly relationships: RelationshipRepository
  readonly knowledge: KnowledgeRepository
  readonly consolidation: ConsolidationRepository
  readonly slots: SlotRepository
  readonly items: ItemRepository
  readonly visualIdentities: VisualIdentityRepository
  readonly clock: ClockRepository
  readonly variables: VariableRepository
  readonly routines: RoutineRepository
  readonly engagements: EngagementRepository
  readonly triggers: TriggerRepository
  readonly dice: DiceRepository
  readonly recallIndex: SqliteRecallIndex
  private readonly eventRepository: SqliteEventRepository

  constructor(private readonly db: SqlDatabase, clock: Clock, vectors: VectorSupport) {
    this.metadata = new SqliteMetadataRepository(db, clock)
    this.recallIndex = new SqliteRecallIndex(db, this.metadata, vectors)
    this.characters = new SqliteCharacterRepository(db, clock)
    this.characterStates = new SqliteCharacterStateRepository(db, clock)
    this.factions = new SqliteFactionRepository(db, clock)
    this.factionStates = new SqliteFactionStateRepository(db, clock)
    this.factionMemberships = new SqliteFactionMembershipRepository(db)
    this.factionRelationships = new SqliteFactionRelationshipRepository(db, clock)
    this.factionIntents = new SqliteFactionIntentRepository(db, clock)
    this.lore = new SqliteLoreRepository(db, () => clock().toISOString())
    this.intents = new SqliteIntentRepository(db, clock)
    this.locations = new SqliteLocationRepository(db, clock, id => { this.eventRepository.reindexPlace(id) })
    this.placements = new SqlitePlacementRepository(db, this.locations)
    this.relationships = new SqliteRelationshipRepository(db, clock)
    this.knowledge = new SqliteKnowledgeRepository(db)
    this.consolidation = new SqliteConsolidationRepository(db)
    this.slots = new SqliteSlotRepository(db)
    this.items = new SqliteItemRepository(db, clock)
    this.visualIdentities = new SqliteVisualIdentityRepository(db, clock, (kind, id) => (
      kind === 'character' ? this.characters.get(id) !== undefined : kind === 'location' ? this.locations.get(id) !== undefined : this.items.get(id) !== undefined
    ))
    this.clock = new SqliteClockRepository(db)
    this.variables = new SqliteVariableRepository(db)
    this.routines = new SqliteRoutineRepository(db)
    this.engagements = new SqliteEngagementRepository(db)
    this.triggers = new SqliteTriggerRepository(db)
    this.dice = new SqliteDiceRepository(db, clock)
    this.eventRepository = new SqliteEventRepository(db, clock, this.recallIndex, id => this.locations.get(id)?.name, id => this.items.get(id)?.name)
    this.events = this.eventRepository
    this.memories = new SqliteMemoryRepository(db, clock, this.recallIndex)
    this.threads = new SqliteThreadRepository(db, clock)
    this.claims = new SqliteClaimRepository(db, clock)
    this.concealment = new SqliteConcealmentRepository(db)
    this.groups = new SqliteGroupRepository(db)
    this.summaries = new SqliteSummaryRepository(db, clock)
    this.pendingCommits = new SqlitePendingCommitRepository(db, clock)
    this.transferEvidence = new SqliteTransferEvidenceRepository(db)
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)
  }

  recallCandidates(query: Omit<RecallQuery, 'characters' | 'policy'>): RecallCandidate[] {
    return recallCandidates(this, { ...query, characters: this.characters.list() })
  }

  recall(query: Omit<RecallQuery, 'characters'>, evidence?: RecallEvidence): Recalled[] {
    return this.finishRecall(this.recallPool(query, evidence), query.turn, evidence?.rerank)
  }

  recallPool(query: Omit<RecallQuery, 'characters'>, evidence?: Omit<RecallEvidence, 'rerank'>): RecallPool {
    return recallPool(this, { ...query, characters: this.characters.list() }, evidence)
  }

  /** `touch: false` looks without remembering: what was brought back is not counted as recalled, so a look changes nothing the story keeps. */
  finishRecall(pool: RecallPool, turn: number, rerank?: ReadonlyMap<string, number>, touch = true): Recalled[] {
    const found = finishRecall(pool, rerank)
    if (!touch) return found
    this.events.touchPerceptions(found.flatMap(entry => (entry.source.kind === 'perception' ? [entry.source.id] : [])), turn)
    this.memories.touch(found.flatMap(entry => (entry.source.kind === 'memory' ? [entry.source.id] : [])), turn)
    return found
  }

  storedEvidence(query: Omit<RecallQuery, 'characters'>, queryVector?: readonly number[]): Pick<RecallEvidence, 'lexical' | 'dense'> {
    const found = (hits: { key: string; score: number }[], map: (score: number) => number = score => score): ReadonlyMap<string, number> =>
      new Map(hits.map(hit => [hit.key, map(hit.score)]))
    const lexical = found(this.recallIndex.lexical({ text: query.situation, characterId: query.characterId, kinds: ['perception', 'memory'], limit: STORED_CANDIDATES }))
    const dense = queryVector === undefined ? undefined : found(this.recallIndex.vector({ vector: queryVector, characterId: query.characterId, limit: STORED_CANDIDATES }), denseScore)
    return { lexical, ...(dense === undefined ? {} : { dense }) }
  }

  recallStored(query: Omit<RecallQuery, 'characters'>, options: { queryVector?: readonly number[] } = {}): Recalled[] {
    return this.recall(query, this.storedEvidence(query, options.queryVector))
  }

  searchEvents({ text, vector, limit = 10, fromTurn, toTurn, minImportance, locationId, itemId }: { text: string; vector?: readonly number[]; limit?: number; fromTurn?: number; toTurn?: number; minImportance?: number; locationId?: number; itemId?: number }): StoryEvent[] {
    const lexical = this.recallIndex.lexical({ text, kinds: ['event'], limit: STORED_CANDIDATES })
    const dense = vector === undefined ? [] : this.recallIndex.vector({ vector, characterId: 0, limit: STORED_CANDIDATES })
    const scores = new Map<number, number>()
    for (const hits of [lexical, dense]) hits.forEach((hit, rank) => { scores.set(hit.refId, (scores.get(hit.refId) ?? 0) + 1 / (RANK_OFFSET + rank)) })
    return [...scores].sort((a, b) => b[1] - a[1]).flatMap(([id]) => {
      const event = this.events.get(id)
      if (event === undefined) return []
      if ((fromTurn !== undefined && event.turn < fromTurn) || (toTurn !== undefined && event.turn > toTurn) || (minImportance !== undefined && event.importance < minImportance) || (locationId !== undefined && event.locationId !== locationId) || (itemId !== undefined && !event.items.includes(itemId))) return []
      return [event]
    }).slice(0, limit)
  }

  planMove(characterId: CharacterId, move: Move): ReturnType<typeof planMove> {
    return planMove(this, characterId, move)
  }

  planKnownMove(characterId: CharacterId, move: Move): ReturnType<typeof planMove> {
    return planKnownMove(this, characterId, move)
  }

  move(characterId: CharacterId, move: Move): MovePlan {
    return this.transaction(() => moveCharacter(this, characterId, move))
  }

  edit(edit: RecordsEdit, options: { seal?: boolean } = {}): EditResult {
    return this.transaction(() => {
      const result = applyRecordsEdit(this, edit)
      if (options.seal === true) this.events.seal(result.eventIds)
      return result
    })
  }

  records(scope?: RecordsScope): RecordsView {
    return readRecords(this, scope)
  }

  runTriggers(options: TriggerRunOptions): TriggerRun {
    return runTriggers(this, options)
  }

  deliverNotes(notes: readonly TriggerNote[], clock: TriggerClock): Delivery {
    return deliverNotes(this, notes, clock)
  }

  lapseNotes(turn: number, kept: { beats: number; cues: number }): TriggerNote[] {
    return this.transaction(() => lapseNotes(this, turn, kept))
  }

  forget(parts: Forgetting): void {
    forget(this.db, parts, () => { this.recallIndex.reset() })
  }

  /** Write a consistent copy of the whole database to `path`, which must not exist (`VACUUM INTO`). */
  snapshotTo(path: string): void {
    this.db.run('VACUUM INTO ?', [path])
  }

  close(): void {
    this.db.close()
  }
}

/** Open the database, with the vector extension when there is one; without it the session still works, minus vector search. */
function connect(location: string, options: StoreOptions): { db: SqlDatabase; vectors: VectorSupport } {
  const { driver = nodeSqliteDriver, clock: _clock, vectors: wanted = true, ...open } = options
  if (!wanted) return { db: driver.open(location, open), vectors: { available: false, error: 'switched off' } }
  const extension = vectorExtension()
  if ('error' in extension) return { db: driver.open(location, open), vectors: { available: false, error: extension.error } }
  try {
    return { db: driver.open(location, { ...open, extensions: [extension.path] }), vectors: { available: true } }
  } catch (error) {
    return { db: driver.open(location, open), vectors: { available: false, error: error instanceof Error ? error.message : String(error) } }
  }
}

/**
 * Create the database of a new session at `location` (the file must not hold a
 * session yet, and its folder must exist).
 * @throws {ConflictError} when the location already holds a session database.
 */
export function createSessionStore(location: string, session: NewSession, options: StoreOptions = {}): SessionStore {
  const { db, vectors } = connect(location, options)
  try {
    if (inspect(db).version > 0) throw new ConflictError(`${location} already holds a session database`)
    migrate(db)
    const store = new SqliteSessionStore(db, options.clock ?? systemClock, vectors)
    store.metadata.create(session)
    store.slots.ensureDefaults()
    store.variables.ensureDefaults()
    return store
  } catch (error) {
    db.close()
    throw error
  }
}

/**
 * Open the database of an existing session, bringing an older schema up to date.
 * @throws {NotFoundError} when there is no file at `location`.
 * @throws {SchemaError} when the file is not a session database, or is from a newer version.
 */
export function openSessionStore(location: string, options: StoreOptions = {}): SessionStore {
  if (location !== ':memory:' && !existsSync(location)) throw new NotFoundError(`no session database at ${location}`)
  const { db, vectors } = connect(location, options)
  try {
    const state = inspect(db)
    if (state.version === 0 || state.applicationId !== APPLICATION_ID) throw new SchemaError(`${location} is not a session database`)
    if (state.version < LATEST_VERSION && location !== ':memory:') backUpBeforeMigrating(db, location, state.version)
    migrate(db)
    return new SqliteSessionStore(db, options.clock ?? systemClock, vectors)
  } catch (error) {
    db.close()
    throw error
  }
}

/** Folder, beside the database, holding the copies made before a schema upgrade. */
export const MIGRATION_BACKUP_FOLDER = 'migration-backups'

/** Where the copy of a database as it was at schema `version` is kept. */
export function migrationBackupPath(location: string, version: number): string {
  return join(dirname(location), MIGRATION_BACKUP_FOLDER, `schema-${version}.sqlite`)
}

/**
 * A released session cannot be rebuilt, so an upgrade starts from a copy that passed the integrity check; one copy per old version is kept.
 * @throws {CorruptDataError} when the database is damaged, before anything is changed.
 */
function backUpBeforeMigrating(db: SqlDatabase, location: string, version: number): void {
  const check = db.get<{ quick_check: string }>('PRAGMA quick_check')?.quick_check
  if (check !== 'ok') throw new CorruptDataError(`${location} failed its integrity check, so it was not upgraded: ${check ?? 'no result'}`)
  const target = migrationBackupPath(location, version)
  if (existsSync(target)) return
  mkdirSync(dirname(target), { recursive: true })
  db.run('VACUUM INTO ?', [target])
}

export { LATEST_VERSION as SCHEMA_VERSION }
export type { MemoryPolicy }
