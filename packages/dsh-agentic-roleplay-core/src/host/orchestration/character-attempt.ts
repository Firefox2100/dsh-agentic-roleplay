import { isDeepStrictEqual } from 'node:util'
import { accessOf } from '../diagnostics/access.ts'
import { MAX_TRACE_ACCESS } from '../../shared/trace.ts'
import { toolEnabled } from '../../shared/tools.ts'
import type { Boundaries, CastMember, CharacterRequest, TurnStore } from './boundaries.ts'
import type { CharacterFailure, CharacterReport } from './protocol.ts'
import type { Attempt, TurnState } from './turn-state.ts'
import type { RunCharacter, TurnOwner } from './turn-engine.ts'
import { knownLore } from './background.ts'
import { characterRoom } from './concurrency.ts'
import { cuesOf, knownRelationships, reactions } from './turn-rules.ts'

/** What asking the characters needs from the engine that runs the turn. */
export interface AskDeps {
  boundaries: Boundaries
  /** The chat's store, when it has one. */
  store: TurnStore | undefined
  storeOf: (owner: TurnOwner) => TurnStore
  problem: (message: string, chat?: string) => void
  /** The most calls the provider's concurrency groups let run at once for this chat's route; undefined when not known. */
  room?: (chat: string) => number | undefined
  /** How long each character that answered this wave took, in milliseconds. */
  timed?: (chat: string, durations: readonly number[]) => void
}

async function mapConcurrent<T, R>(values: readonly T[], concurrency: number, work: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      results[index] = await work(values[index]!)
    }
  }))
  return results
}

/** Every character acts at the same time; one that fails or answers badly is reported, not fatal. */
export async function askCharacters(deps: AskDeps, owner: TurnOwner, number: 1 | 2, keys: readonly string[], cast: readonly CastMember[], state: TurnState, run: RunCharacter, signal: AbortSignal, away = false): Promise<Attempt> {
  const { store, boundaries } = deps
  const { outputValidator } = boundaries
  const reaction = number === 2 ? reactions(state) : undefined
  // One vector of the moment serves every character; the search of what each remembers is its own.
  const queryVector = number === 1 && store !== undefined ? await store.queryVector(state.situation, signal) : undefined
  const time = store?.time(owner.turn)
  const wanted = store?.settings().characterConcurrency ?? 1
  // The chat's calibrated number may be larger than the provider's own limit for this route; asking more than that
  // only puts the extra requests in the provider's queue, behind the ones the player is waiting for.
  const concurrency = characterRoom(wanted, deps.room?.(owner.chat))
  const durations: number[] = []
  const answers = await mapConcurrent(keys, concurrency, async (key): Promise<CharacterReport | CharacterFailure> => {
    const member = cast.find(candidate => candidate.key === key)
    if (member === undefined) return { character: key, name: key, reason: 'no such character' }
    const previous = number === 2 ? state.first?.reports.find(report => report.character === key) : undefined
    const memories = number === 1 && store !== undefined
      ? await boundaries.recaller.recall({ member, situation: state.situation, turn: owner.turn, policy: store.settings().memory, ...(store.settings().diagnostics.keepRuns ? { explain: true } : {}), ...(queryVector === undefined ? {} : { queryVector }) }, store.story, signal)
      : state.recalled.get(key) ?? []
    if (number === 1 && memories.length > 0) state.recalled.set(key, memories)
    const place = member.place === undefined ? undefined : store?.place(member.place.location.id)
    const relationships = store === undefined ? [] : knownRelationships(member, place === undefined ? cast : place.here, state.situation, cast, store)
    const carrying = store === undefined ? [] : store.carried(member.character.id)
    const knowledge = store?.knowledge(member.character.id, owner.turn, (place === undefined ? cast : place.here).map(entry => entry.character.id))
    const candidates = store === undefined ? [] : knownLore(store.story, member.character.id)
    const previousBackground = number === 2 ? state.backgroundVerdicts.get(key) : undefined
    const reusable = previousBackground !== undefined && previousBackground.moment === state.situation && isDeepStrictEqual(previousBackground.candidates, candidates)
    const verdict = reusable ? previousBackground.verdict
      : store === undefined || candidates.length === 0 ? undefined
      : await boundaries.backgroundCheck.check({ chat: owner.chat, turn: owner.turn, store, character: member.character.name, moment: state.situation, candidates }, signal)
    if (number === 1) {
      if (verdict === undefined) state.backgroundVerdicts.delete(key)
      else state.backgroundVerdicts.set(key, { moment: state.situation, candidates, verdict })
    }
    const background = verdict?.give ?? []
    const affiliations = store?.affiliations(member.character.id) ?? []
    const agenda = store?.agenda(owner.turn, member.character.id)
    const cues = cuesOf(state, key, member, store, number)
    const upcoming = store?.upcomingFor(member.character.id, owner.turn) ?? []
    const tracked = store?.trackedFor(member.character.id, (place === undefined ? cast : place.here).map(entry => entry.character.id))
    const heard = store?.heardBy?.(member.character.id, state.situation, (place === undefined ? cast : place.here).map(entry => entry.character.id)) ?? []
    const request: CharacterRequest = {
      member, cast, situation: state.situation, attempt: number, language: store?.settings().prompts.language ?? 'en', turn: owner.turn, ...(away ? { away: true as const } : {}), lookup: store === undefined ? false : store.settings().memory.lookup && toolEnabled(store.settings().tools, 'characters', 'recall_my_memories'), text: (id, variables) => deps.storeOf(owner).text(id, variables),
      ...(store === undefined ? {} : { briefSectionTokens: store.settings().context.briefSectionTokens }),
      ...(time === undefined ? {} : { time }),
      ...(agenda === undefined ? {} : { agenda }),
      ...(state.dreaming === key ? { dreaming: true as const } : {}),
      ...(cues.length === 0 ? {} : { cues }),
      ...(state.reaches?.get(key) === undefined ? {} : { reach: state.reaches.get(key)! }),
      ...(upcoming.length === 0 ? {} : { upcoming }),
      ...(tracked === undefined || (tracked.self === '' && tracked.others.length === 0) ? {} : { tracked }),
      ...(heard.length === 0 ? {} : { heard }),
      ...(place === undefined ? {} : { place }),
      ...(relationships.length === 0 ? {} : { relationships }),
      ...(carrying.length === 0 ? {} : { carrying }),
      ...(knowledge === undefined ? {} : { knowledge }),
      ...(background.length === 0 ? {} : { background }),
      ...(verdict === undefined ? {} : { backgroundChecked: verdict.unsure ? 'unsure' as const : 'sure' as const }),
      ...(affiliations.length === 0 ? {} : { affiliations }),
      ...(memories.length === 0 ? {} : { memories }),
      ...(state.history.length === 0 ? {} : { earlier: [...state.history] }),
      ...(reaction === undefined ? {} : { reaction }),
      ...(previous === undefined ? {} : { previous: { intent: previous.intent, commitment: previous.commitment } }),
    }
    // the trace only describes the turn: when it cannot be made, the story goes on and the reason is reported
    if (store !== undefined) {
      try {
        const access = accessOf(store.story, request, store.settings().diagnostics.keepRuns)
        store.recordTrace?.(owner.turn, {}, current => ({ access: [...(current.access ?? []), access].slice(-MAX_TRACE_ACCESS) }))
      } catch (error) {
        deps.problem(`what ${member.character.name} was given could not be traced: ${error instanceof Error ? error.message : String(error)}`, owner.chat)
      }
    }
    try {
      const started = Date.now()
      const action = await run(request, signal)
      durations.push(Date.now() - started)
      const verdict = outputValidator.validate(action, request)
      if (!verdict.ok) return { character: key, name: member.character.name, reason: verdict.reason }
      return { character: key, name: member.character.name, ...action }
    } catch (error) {
      if (signal.aborted) throw error
      const reason = error instanceof Error ? error.message : String(error)
      deps.problem(`${member.character.name} could not act: ${reason}`, owner.chat)
      return { character: key, name: member.character.name, reason, technical: true }
    }
  })
  if (durations.length > 0) deps.timed?.(owner.chat, durations)
  return {
    reports: answers.filter((answer): answer is CharacterReport => 'intent' in answer),
    failures: answers.filter((answer): answer is CharacterFailure => 'reason' in answer),
  }
}
