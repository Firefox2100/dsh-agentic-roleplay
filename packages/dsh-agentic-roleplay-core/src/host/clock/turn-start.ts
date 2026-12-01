import type { ClockSettings, StoryTime } from './story-clock.ts'
import type { SceneAgenda } from './agenda.ts'
import { startTurn } from './passage.ts'
import { defineCodec, isFiniteNumber, isInteger, isRecord, readMetadata, writeMetadata, type MetadataCodec, type MetadataStore } from '../storage/metadata.ts'

/**
 * The start of the turn the story is in: the time it began at, how long the player was away, and
 * what the days of the characters made of it. It is kept with the story so that a turn whose first
 * step runs again (a request retried, a harness restarted) begins at the same moment instead of
 * moving the clock and catching routines up a second time.
 */
export const TURN_START_METADATA_KEY = 'roleplay.turn.start'

export interface StartedTurn {
  time: StoryTime
  away?: number
  agenda: SceneAgenda
}

export interface TurnStart {
  turn: number
  started: StartedTurn
}

type TurnStartSession = Parameters<typeof startTurn>[0] & { metadata: MetadataStore; transaction<T>(job: () => T): T }

const isStoryTime = (value: unknown): value is StoryTime =>
  isRecord(value)
  && (value.mode === 'real' || value.mode === 'simulated')
  && isFiniteNumber(value.now)
  && typeof value.zone === 'string'
  && (value.calendar === undefined || isRecord(value.calendar))

const isMove = (value: unknown): value is SceneAgenda['moved'][number] =>
  isRecord(value)
  && typeof value.character === 'string'
  && typeof value.name === 'string'
  && typeof value.to === 'string'
  && typeof value.activity === 'string'

const isHere = (value: unknown): value is SceneAgenda['here'][number] =>
  isRecord(value) && typeof value.name === 'string' && typeof value.note === 'string'

const isAsleep = (value: unknown): value is SceneAgenda['asleep'][number] =>
  isRecord(value)
  && typeof value.key === 'string'
  && typeof value.name === 'string'
  && isFiniteNumber(value.until)
  && (value.waiting === undefined || isInteger(value.waiting))

const isEngagement = (value: unknown): value is SceneAgenda['engagements'][number] =>
  isRecord(value)
  && typeof value.title === 'string'
  && isFiniteNumber(value.at)
  && (value.place === undefined || typeof value.place === 'string')
  && Array.isArray(value.with) && value.with.every(name => typeof name === 'string')
  && typeof value.overdue === 'boolean'

const isSceneAgenda = (value: unknown): value is SceneAgenda =>
  isRecord(value)
  && typeof value.zone === 'string'
  && Array.isArray(value.moved) && value.moved.every(isMove)
  && Array.isArray(value.here) && value.here.every(isHere)
  && Array.isArray(value.asleep) && value.asleep.every(isAsleep)
  && Array.isArray(value.engagements) && value.engagements.every(isEngagement)

export const TURN_START_CODEC: MetadataCodec<TurnStart> = defineCodec<TurnStart>(TURN_START_METADATA_KEY, (value) => {
  if (!isRecord(value) || !isInteger(value.turn) || !isRecord(value.started)) return undefined
  const { started } = value
  if (!isStoryTime(started.time) || !isSceneAgenda(started.agenda)) return undefined
  if (started.away !== undefined && !isFiniteNumber(started.away)) return undefined
  return { turn: value.turn, started: { time: started.time, ...(started.away === undefined ? {} : { away: started.away }), agenda: started.agenda } }
})

export function readTurnStart(session: { metadata: Pick<MetadataStore, 'getValue'> }): TurnStart | undefined {
  return readMetadata(session.metadata, TURN_START_CODEC)
}

/**
 * The start of a turn, computed once: the check, the clock and the routines that catch up with it
 * all happen in one transaction, and the result is kept. Running it again for the same turn returns
 * what the first run found and touches nothing.
 */
export function startTurnOnce(
  session: TurnStartSession,
  config: ClockSettings,
  turn: number,
  wall: number,
  scheduled: boolean,
  observe: () => void,
  finish: (started: StartedTurn) => StartedTurn = started => started,
): StartedTurn {
  const stored = readTurnStart(session)
  if (stored !== undefined && stored.turn === turn) return stored.started
  return session.transaction(() => {
    // The turn may have been begun by another writer between the read and the transaction.
    const again = readTurnStart(session)
    if (again !== undefined && again.turn === turn) return again.started
    observe()
    const started = finish(startTurn(session, config, turn, wall, scheduled))
    writeMetadata(session.metadata, TURN_START_CODEC, { turn, started })
    return started
  })
}
