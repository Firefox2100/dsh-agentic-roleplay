import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CHARACTER_CONTROLS, CHARACTER_KINDS, CHARACTER_ROLES, CHARACTER_TIERS,
  INTENT_HORIZONS, INTENT_STATUSES, INTENT_TYPES,
  SchemaError, createSessionStore, migrationBackupPath, nodeSqliteDriver, openSessionStore,
} from '../../src/index.ts'
import { inspect, migrate } from '../../src/sqlite/migrate.ts'
import { APPLICATION_ID, LATEST_VERSION, MIGRATIONS } from '../../src/sqlite/schema.ts'

let dir: string

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'state-migrate-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('migrate', () => {
  it('inherits only a participant’s transfer evidence when opening a database snapshot', () => {
    const story = createSessionStore(join(dir, 'live.sqlite'), {
      id: 'gift', name: 'Gift', world: { id: 'gift', name: 'Gift' },
    })
    const gift = { turn: 3, round: 1, ordinal: 1, giver: 'alice', recipient: 'bob', item: 'spare-lantern' }
    const snapshot = join(dir, 'snapshot.sqlite')
    try {
      story.transferEvidence.add(gift)
      story.transferEvidence.add(gift)
      expect(() => story.transaction(() => {
        story.transferEvidence.add({ ...gift, ordinal: 2, item: 'bar-lantern' })
        throw new Error('publication failed')
      })).toThrow('publication failed')
      story.snapshotTo(snapshot)
    } finally { story.close() }
    const restored = openSessionStore(snapshot)
    try {
      expect(restored.transferEvidence.forParticipant('alice', 3)).toEqual([gift])
      expect(restored.transferEvidence.forParticipant('bob', 3)).toEqual([gift])
      expect(restored.transferEvidence.forParticipant('carol', 3)).toEqual([])
      expect(restored.transferEvidence.forParticipant('alice', 2)).toEqual([])
    } finally { restored.close() }
  })

  it('builds the schema on an empty database and marks it as ours', () => {
    const db = nodeSqliteDriver.open(':memory:')
    migrate(db)
    expect(inspect(db)).toMatchObject({ version: LATEST_VERSION, applicationId: APPLICATION_ID, empty: false })
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    db.close()
  })

  it('keeps the released migrations as they were published', () => {
    const released: Record<number, string> = {
      1: '7fe43a969076c940ccc06f00a170800b59fae8108f4a6b3c26cc8c09e2c2941e',
      2: 'd4c45efd6a1262ea796bb1a291940e132f6fd281c53243474467e88a5346b53b',
      3: 'e475e2cb2785b71913ac24f2fce6a12aa86b5ec8af0a6ac6b4d0999fda4ddaa5',
      4: '9fdcd72cec06d5b81db418ea66c446660257103e8746b504e1b0e2d98ddb4dc7',
      5: '56d3b40c78d2010196563e64b72b501276ee87e70729690721b027c5abea7cdb',
      6: '50a6dbce0acfe194f2b11e09b58db626504f61681cb07ef26ac85f0ad5247cdf',
      7: '6f8bfc5b6c513dc9444ef65ba4a298df8243fe80fb47f2f148070d7f8817eda5',
      8: 'b911afaa49f5ecbf1f64f90a72fa39e69f0ba4db090b730d1357ff4e12fac255',
      9: '29ed6d37cfde558af259e4ae2c9e97c057547e79e295552365e21db3c1ef11c9',
      10: '96df4506f65a62be7669db4d5a363deacdb7e533f1b3ec21f60bf3f7b03a8844',
      11: '77fdb370a11df3420bbc64a99452561048237e57e55415751f3ca97faa00f48b',
      12: '3f1a57bf61304deb30d625f2e095408fefbd239879303563bb0f13613dbd38ed',
      13: '470b9ac889c6027f0e04108cd8e99b28db3e388d7a76d5a6335a06de8aa5fa2b',
      14: 'f84602e2cbbde34b912629c55059bd9e4108de8a797b1ade8246aca88eac0c26',
      15: '8b46b59e155ba544b47faf2e04af5e15dbbd30be04707893b9e38f5ef8882718',
      16: 'c1150ca67fbf30f61f03e6e680198706143ec61bff59637d7cd5c643b8dafafc',
    }
    for (const [version, hash] of Object.entries(released)) {
      const migration = MIGRATIONS.find(candidate => candidate.version === Number(version))
      expect(migration, `migration ${version} is missing`).toBeDefined()
      expect(createHash('sha256').update(migration!.sql).digest('hex'), `migration ${version} was edited after release; add a new migration instead`).toBe(hash)
    }
  })

  it('numbers its migrations consecutively from 1', () => {
    expect(MIGRATIONS.map(migration => migration.version)).toEqual(MIGRATIONS.map((_, index) => index + 1))
  })

  it('adds visual identities to an existing version 1 session', () => {
    const db = nodeSqliteDriver.open(':memory:')
    db.exec(MIGRATIONS[0]!.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 1')
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'visual_identities'")?.name).toBe('visual_identities')
    db.close()
  })

  it('adds entity knowledge to an existing version 2 session', () => {
    const db = nodeSqliteDriver.open(':memory:')
    db.exec(MIGRATIONS[0]!.sql)
    db.exec(MIGRATIONS[1]!.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 2')
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'entity_knowledge'")?.name).toBe('entity_knowledge')
    db.close()
  })

  it('adds factions to an existing version 3 session', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 3)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 3')
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'factions'")?.name).toBe('factions')
    expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'faction_memberships'")?.name).toBe('faction_memberships')
    db.close()
  })

  it('adds belief confidence and evidence to a version 6 session: its beliefs stay, as likely, and evidence goes with the belief or the perception', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 6)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 6')
    db.run("INSERT INTO characters (name, name_key, kind, tier, role, control, created_at) VALUES ('A', 'a', 'person', 'principal', 'npc', 'agent', 'now')")
    db.run("INSERT INTO memories (character_id, kind, text, importance, turn, created_at) VALUES (1, 'belief', 'The mayor is honest.', 3, 2, 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ confidence: string }>('SELECT confidence FROM memories WHERE id = 1')?.confidence).toBe('likely')
    expect(() => db.run("UPDATE memories SET confidence = 'certain' WHERE id = 1")).toThrow()
    db.run("INSERT INTO events (turn, round, text, importance, created_at) VALUES (3, 1, 'x', 2, 'now')")
    db.run("INSERT INTO perceptions (event_id, character_id, mode, content, gist, accuracy, created_at) VALUES (1, 1, 'witnessed', 'x', 'x', 'accurate', 'now')")
    db.run("INSERT INTO memory_evidence (memory_id, perception_id, relation, turn) VALUES (1, 1, 'contradicts', 3)")
    db.run('DELETE FROM perceptions WHERE id = 1')
    expect(db.get<{ count: number }>('SELECT count(*) AS count FROM memory_evidence')?.count).toBe(0)
    db.close()
  })

  it('adds dice checks and rolls to a version 7 session without touching what it has', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 7)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 7')
    db.run("INSERT INTO characters (name, name_key, kind, tier, role, control, created_at) VALUES ('A', 'a', 'person', 'principal', 'npc', 'agent', 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ count: number }>('SELECT count(*) AS count FROM characters')?.count).toBe(1)
    db.run("INSERT INTO dice_checks (key, name, use_text, definition) VALUES ('skill', 'Skill', 'x', '{}')")
    expect(() => db.run("INSERT INTO dice_checks (key, name, use_text, definition) VALUES ('skill', 'Skill', 'x', '{}')")).toThrow()
    expect(() => db.run("INSERT INTO dice_rolls (turn, expression, faces, kept, modifier, total, value, reason, by, at) VALUES (1, '1d6', '[3]', '[3]', 0, 3, 3, 'r', 'nobody', 'now')")).toThrow()
    db.close()
  })

  it('adds the scope of lore to a version 8 session: what it has stays listed', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 8)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 8')
    db.run("INSERT INTO lore (title, kind, created_at) VALUES ('Old', 'history', 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ scope: string }>('SELECT scope FROM lore')?.scope).toBe('listed')
    expect(() => db.run("INSERT INTO lore (title, kind, scope, created_at) VALUES ('X', 'history', 'nobody', 'now')")).toThrow()
    db.close()
  })

  it('adds what the player knows of a thread to a version 9 session: its threads stay secret', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 9)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 9')
    db.run("INSERT INTO story_threads (text, status, opened_turn, created_at) VALUES ('Old', 'open', 1, 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ player_knows: number }>('SELECT player_knows FROM story_threads')?.player_knows).toBe(0)
    expect(() => db.run("INSERT INTO story_threads (text, status, opened_turn, player_knows, created_at) VALUES ('X', 'open', 1, 2, 'now')")).toThrow()
    db.close()
  })

  it('adds claims, concealment and groups to a version 12 session without touching its events', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 12)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 12')
    db.run("INSERT INTO events (turn, round, text, importance, tags, created_at) VALUES (1, 1, 'Old', 3, '[]', 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ text: string }>('SELECT text FROM events')?.text).toBe('Old')
    for (const table of ['claims', 'claim_links', 'claim_questions', 'claim_question_members', 'event_concealment', 'character_members']) {
      expect(db.get<{ name: string }>('SELECT name FROM sqlite_master WHERE type = ? AND name = ?', ['table', table])?.name).toBe(table)
    }
    expect(() => db.run("INSERT INTO claims (text, status, created_turn, created_at) VALUES ('x', 'settled', 1, 'now')")).toThrow()
    db.close()
  })

  it('removes rows that name an item, a way or a piece of lore that is gone from a version 13 session, and keeps the rest', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 13)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 13')
    db.exec("INSERT INTO variable_defs (key, name, kind, subject, visibility, ordinal, default_value) VALUES ('dust', 'Dust', 'number', 'item', 'public', 1, '0')")
    db.run("INSERT INTO variable_values (variable, subject, subject_id, value, updated_turn) VALUES ('dust', 'item', 7, '1', 1)")
    db.run("INSERT INTO variable_values (variable, subject, subject_id, value, updated_turn) VALUES ('dust', 'world', 0, '1', 1)")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.all("SELECT subject FROM variable_values").map(row => (row as { subject: string }).subject)).toEqual(['world'])
    db.close()
  })

  it('gives a version 14 session event links for threads and knowledge and a log that starts from the relationships it has', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 14)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 14')
    db.exec('PRAGMA foreign_keys = OFF')
    db.run("INSERT INTO relationships (from_id, to_id, label, summary, familiarity, trust, affinity, tension, updated_turn, created_at) VALUES (1, 2, 'friend', '', 0.5, 0.2, 0.1, 0, 3, 'now')")
    db.run("INSERT INTO story_threads (text, status, opened_turn, player_knows, created_at) VALUES ('Old question', 'open', 1, 0, 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ label: string; turn: number; event_id: number | null }>('SELECT label, turn, event_id FROM relationship_log')).toEqual({ label: 'friend', turn: 3, event_id: null })
    expect(db.get<{ opened_event_id: number | null }>('SELECT opened_event_id FROM story_threads')?.opened_event_id).toBeNull()
    db.close()
  })

  it('adds a history of what characters used to believe to a version 15 session without touching its beliefs', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 15)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 15')
    db.exec('PRAGMA foreign_keys = OFF')
    db.run("INSERT INTO memories (character_id, kind, text, about, importance, turn, created_at) VALUES (1, 'belief', 'Old belief', '[]', 3, 1, 'now')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ text: string }>('SELECT text FROM memories')?.text).toBe('Old belief')
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM memory_history')?.n).toBe(0)
    db.close()
  })

  it('adds the update rule of a tracked value to a version 10 session: the values it declared have none', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 10)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 10')
    db.run("INSERT INTO variable_defs (key, ordinal, name, kind, subject, default_value, visibility) VALUES ('fatigue', 0, 'Fatigue', 'number', 'character', '0', 'public')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ update_rule: string }>("SELECT update_rule FROM variable_defs WHERE key = 'fatigue'")?.update_rule).toBe('')
    db.close()
  })

  it('adds the picture looks of a tracked value to a version 16 session: the values it declared have none', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 16)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 16')
    db.run("INSERT INTO variable_defs (key, ordinal, name, kind, subject, default_value, visibility) VALUES ('wet', 0, 'Wet', 'flag', 'character', 'false', 'public')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ looks: string }>("SELECT looks FROM variable_defs WHERE key = 'wet'")?.looks).toBe('[]')
    db.close()
  })

  it('adds sleep to the routine windows of a version 11 session: the windows it had are awake', () => {
    const db = nodeSqliteDriver.open(':memory:')
    for (const migration of MIGRATIONS.slice(0, 11)) db.exec(migration.sql)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec('PRAGMA user_version = 11')
    db.run("INSERT INTO characters (name, name_key, kind, tier, role, control, created_at) VALUES ('Ana', 'ana', 'person', 'principal', 'npc', 'agent', 'now')")
    db.run("INSERT INTO routine_windows (character_id, ordinal, start_minute, end_minute, activity) VALUES (1, 0, 600, 700, 'works')")
    migrate(db)
    expect(inspect(db).version).toBe(LATEST_VERSION)
    expect(db.get<{ sleep: number }>('SELECT sleep FROM routine_windows')?.sleep).toBe(0)
    db.close()
  })

  describe('before an upgrade', () => {
    function oldDatabase(version: number): string {
      const file = join(dir, 'session.sqlite')
      const db = nodeSqliteDriver.open(file)
      for (const migration of MIGRATIONS.slice(0, version)) db.exec(migration.sql)
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
      db.exec(`PRAGMA user_version = ${version}`)
      db.close()
      return file
    }

    it('keeps a copy of the database as it was, once per old version', () => {
      const file = oldDatabase(3)
      openSessionStore(file, { vectors: false }).close()
      const backup = migrationBackupPath(file, 3)
      expect(existsSync(backup)).toBe(true)
      const copy = nodeSqliteDriver.open(backup)
      expect(inspect(copy).version).toBe(3)
      copy.close()
      writeFileSync(backup, 'kept')
      openSessionStore(file, { vectors: false }).close()
      expect(readFileSync(backup, 'utf8')).toBe('kept')
    })

    it('makes no copy when the schema is current', () => {
      const file = oldDatabase(LATEST_VERSION)
      openSessionStore(file, { vectors: false }).close()
      expect(existsSync(migrationBackupPath(file, LATEST_VERSION))).toBe(false)
    })

    it('does not upgrade a database that fails its integrity check', () => {
      const file = oldDatabase(2)
      const bytes = readFileSync(file)
      for (let index = 4096; index < bytes.length; index += 97) bytes[index] = 0xff
      writeFileSync(file, bytes)
      expect(() => openSessionStore(file, { vectors: false })).toThrow()
      expect(existsSync(migrationBackupPath(file, 2))).toBe(false)
    })
  })

  it('refuses a database that holds something else', () => {
    const db = nodeSqliteDriver.open(':memory:')
    db.exec('CREATE TABLE other (x TEXT)')
    expect(() => migrate(db)).toThrow(SchemaError)
    db.close()
  })

  it('refuses a database from a newer version', () => {
    const db = nodeSqliteDriver.open(':memory:')
    migrate(db)
    db.exec(`PRAGMA user_version = ${LATEST_VERSION + 1}`)
    expect(() => migrate(db)).toThrow(/newer|understands up to/)
    db.close()
  })

  it('refuses a versioned database with a different application id', () => {
    const db = nodeSqliteDriver.open(':memory:')
    db.exec('CREATE TABLE other (x TEXT)')
    db.exec('PRAGMA user_version = 1')
    expect(() => migrate(db)).toThrow(SchemaError)
    db.close()
  })

  it('does not open an unrelated database file as a session', () => {
    const file = join(dir, 'other.sqlite')
    const other = nodeSqliteDriver.open(file)
    other.exec('CREATE TABLE notes (x TEXT)')
    other.close()
    expect(() => openSessionStore(file)).toThrow(SchemaError)
    const empty = join(dir, 'empty.sqlite')
    nodeSqliteDriver.open(empty).close()
    expect(() => openSessionStore(empty)).toThrow(SchemaError)
  })
})

describe('schema', () => {
  /** The migration spells its enumerations out, so this keeps them equal to the model's. */
  it('allows exactly the values of the model enumerations', () => {
    const db = nodeSqliteDriver.open(':memory:')
    migrate(db)
    const sql = db.get<{ sql: string }>("SELECT group_concat(sql, ' ') AS sql FROM sqlite_master WHERE type = 'table'")?.sql ?? ''
    const listed = (column: string): string[] => {
      const match = new RegExp(`${column} TEXT NOT NULL CHECK \\(${column} IN \\(([^)]*)\\)\\)`).exec(sql)
      return (match?.[1] ?? '').split(',').map(value => value.trim().replaceAll("'", ''))
    }
    expect(listed('kind')).toEqual([...CHARACTER_KINDS])
    expect(listed('tier')).toEqual([...CHARACTER_TIERS])
    expect(listed('role')).toEqual([...CHARACTER_ROLES])
    expect(listed('control')).toEqual([...CHARACTER_CONTROLS])
    expect(listed('type')).toEqual([...INTENT_TYPES])
    expect(listed('status')).toEqual([...INTENT_STATUSES])
    expect(listed('horizon')).toEqual([...INTENT_HORIZONS])
    db.close()
  })

  it('removes a character\'s rows with it', () => {
    const db = nodeSqliteDriver.open(':memory:')
    migrate(db)
    db.run(
      `INSERT INTO characters (name, name_key, kind, tier, role, control, created_at)
       VALUES ('A', 'a', 'person', 'principal', 'npc', 'agent', 'now')`,
    )
    db.run("INSERT INTO character_aliases (character_id, position, alias, alias_key) VALUES (1, 0, 'x', 'x')")
    db.run("INSERT INTO character_state (character_id, updated_at) VALUES (1, 'now')")
    db.run(
      `INSERT INTO intents (character_id, type, name, status, horizon, priority, urgency, created_at, updated_at)
       VALUES (1, 'need', 'n', 'active', 'short', 0.5, 0.5, 'now', 'now')`,
    )
    db.run('DELETE FROM characters WHERE id = 1')
    for (const table of ['character_aliases', 'character_state', 'intents']) {
      expect(db.get<{ count: number }>(`SELECT count(*) AS count FROM ${table}`)?.count, table).toBe(0)
    }
    db.close()
  })
})
