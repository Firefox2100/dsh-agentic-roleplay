import { dueReflection, recordFailure } from '../memory/reflection.ts'
import { planDue, type PlanReason } from '../plan/plan.ts'
import { AUTHORING_NEEDS, type Boundaries, type TurnStore } from './boundaries.ts'
import type { ReflectionReason } from '../../shared/reflection.ts'
import { ReflectionRefusedError } from '../sessions/errors.ts'

/** Something made up that has waited this many turns is fitted into the world even if few are waiting. */
const STALE_AFTER_TURNS = 4

export interface AfterTurnDeps {
  boundaries: () => Boundaries
  stores: (chat: string) => TurnStore | undefined
  /** Keeps a job among what the chat has in flight, so that a rewind or a halt waits for it. */
  track: (chat: string, job: Promise<unknown>, kind: string, optional?: boolean) => void
  problem: (message: string, chat?: string) => void
  /** Told when a job wrote to the story, so that what is new can be indexed. */
  written: (chat: string) => void
}

const PLAN_REASONS: Record<PlanReason, string> = {
  first: 'the story has begun and has no plan yet',
  changed: 'something the plan counted on has happened or been settled',
  periodic: 'a few turns have passed since the plan was last looked at',
  manual: 'the player asked for a look at the plan',
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * The background work that follows a delivered turn and writes to the story, none of which the turn waits for: fitting in what was made
 * up, the decisions of organisations, and the judging of the statements triggers wait on. Each runs one at a time per chat, within the
 * limits of the chat's settings, and a failure is reported and leaves the story as it was.
 */
export class AfterTurnJobs {
  private readonly consolidating = new Set<string>()
  private readonly strategizing = new Set<string>()
  private readonly judging = new Set<string>()
  private readonly reflecting = new Set<string>()
  private readonly casting = new Set<string>()
  private readonly tracking = new Set<string>()
  private readonly erranding = new Set<string>()
  private readonly planning = new Set<string>()
  private readonly reflectionRuns = new Map<string, { turn: number; cancel: AbortController }>()
  private readonly pendingReflections = new Map<string, { owner: { chat: string; turn: number }; reason: Exclude<ReflectionReason, 'manual'>; cancel: AbortSignal }>()
  private readonly planRuns = new Map<string, { turn: number; cancel: AbortController }>()
  private readonly pendingPlans = new Map<string, { owner: { chat: string; turn: number }; reason: Exclude<PlanReason, 'manual'>; cancel: AbortSignal }>()

  constructor(private readonly deps: AfterTurnDeps) {}

  /** Stops replaceable long-running work and drops anything queued behind it. */
  stop(chat: string): void {
    this.pendingReflections.delete(chat)
    this.pendingPlans.delete(chat)
    this.reflectionRuns.get(chat)?.cancel.abort()
    this.planRuns.get(chat)?.cancel.abort()
  }

  start(owner: { chat: string; turn: number }, cancel: AbortSignal, facts?: { input: string; deeds: string[]; narration: string }): void {
    if (facts !== undefined) this.trackVariables(owner, cancel, facts)
    if (facts !== undefined) this.keepErrands(owner, cancel, facts)
    this.consolidate(owner, cancel)
    this.strategize(owner, cancel)
    this.plan(owner, cancel)
    this.judge(owner, cancel)
    this.cast(owner, cancel)
    const reason = this.reflectionDue(owner)
    if (reason !== undefined) this.reflect(owner, reason, cancel)
  }

  /** The values the story tracks are looked at once the turn is over, and set when what happened changed them. */
  private trackVariables(owner: { chat: string; turn: number }, cancel: AbortSignal, facts: { input: string; deeds: string[]; narration: string }): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || store.settings().decisions.variables === 'off' || this.tracking.has(owner.chat)) return
    this.tracking.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().variableTracker.track({ chat: owner.chat, turn: owner.turn, store, ...facts }, cancel)
      .then((set) => { if (set > 0) this.deps.written(owner.chat) })
      .catch((error: unknown) => { if (!cancel.aborted) this.deps.problem(`the tracked values were not looked at: ${messageOf(error)}`, owner.chat) })
      .finally(() => { this.tracking.delete(owner.chat) }), 'variables')
  }

  /** Characters the story told or left to wait for the player are kept where they are until the player comes to them. */
  private keepErrands(owner: { chat: string; turn: number }, cancel: AbortSignal, facts: { input: string; deeds: string[]; narration: string }): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || store.settings().decisions.errands === 'off' || this.erranding.has(owner.chat)) return
    this.erranding.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().errandKeeper.keep({ chat: owner.chat, turn: owner.turn, store, ...facts }, cancel)
      .then((kept) => { if (kept > 0) this.deps.written(owner.chat) })
      .catch((error: unknown) => { if (!cancel.aborted) this.deps.problem(`who waits for the player was not looked at: ${messageOf(error)}`, owner.chat) })
      .finally(() => { this.erranding.delete(owner.chat) }), 'errands')
  }

  /** Whether a reflection is running for the chat. */
  isReflecting(chat: string): boolean {
    return this.reflecting.has(chat)
  }

  /** Starts a reflection the player asked for, without waiting for it. @throws {ReflectionRefusedError} when one is already running. */
  reflectNow(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    if (this.deps.stores(owner.chat) === undefined) throw new Error(`no story for chat ${owner.chat}`)
    if (this.reflecting.has(owner.chat)) throw new ReflectionRefusedError('a reflection is already running')
    this.reflect(owner, 'manual', cancel)
  }

  private reflectionDue(owner: { chat: string; turn: number }): Exclude<ReflectionReason, 'manual'> | undefined {
    const store = this.deps.stores(owner.chat)
    return store === undefined ? undefined : dueReflection(store, owner.turn)
  }

  /** The characters sort what they have taken in into what they believe. The one failure that matters to the player, a pass they asked for, is kept for the settings tab. */
  private reflect(owner: { chat: string; turn: number }, reason: ReflectionReason, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined) return
    const active = this.reflectionRuns.get(owner.chat)
    if (active !== undefined) {
      if (reason !== 'manual' && owner.turn > active.turn) {
        this.pendingReflections.set(owner.chat, { owner, reason, cancel })
      }
      return
    }
    const controller = new AbortController()
    this.reflectionRuns.set(owner.chat, { turn: owner.turn, cancel: controller })
    const signal = AbortSignal.any([cancel, controller.signal])
    this.reflecting.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().reflector.reflect({ chat: owner.chat, turn: owner.turn, store, reason }, signal)
      .then((report) => { if (report.characters.length > 0) this.deps.written(owner.chat) })
      .catch((error: unknown) => {
        if (signal.aborted) return
        recordFailure(store.story, messageOf(error))
        this.deps.problem(`what the characters believe was not sorted: ${messageOf(error)}`, owner.chat)
      })
      .finally(() => {
        if (this.reflectionRuns.get(owner.chat)?.cancel !== controller) return
        this.reflectionRuns.delete(owner.chat)
        this.reflecting.delete(owner.chat)
        const pending = this.pendingReflections.get(owner.chat)
        this.pendingReflections.delete(owner.chat)
        if (pending !== undefined && !pending.cancel.aborted) this.reflect(pending.owner, pending.reason, pending.cancel)
      }), 'reflection', true)
  }

  /** Fit what was made up into the rest of the world, when enough of it is waiting or some has waited long; with `idle` (the player is away and no turn will come to age it) whatever waits. */
  consolidate(owner: { chat: string; turn: number }, cancel: AbortSignal, idle = false): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || this.consolidating.has(owner.chat)) return
    const { authoring } = store.settings()
    const pending = store.story.consolidation.pending()
    if (!authoring.enabled || pending.length === 0) return
    if (!idle && pending.length < authoring.consolidateAfter && !pending.some(item => owner.turn - item.createdTurn >= STALE_AFTER_TURNS)) return
    this.consolidating.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().author.consolidate({ chat: owner.chat, turn: owner.turn, store }, cancel)
      .then(() => { this.deps.written(owner.chat) })
      .catch((error: unknown) => { if (!cancel.aborted) this.deps.problem(`made-up characters and places were not fitted into the world: ${messageOf(error)}`, owner.chat) })
      .finally(() => { this.consolidating.delete(owner.chat) }), 'consolidation')
  }

  /** The organisations whose time has come decide what they do; the strategist holds the limits. */
  private strategize(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || this.strategizing.has(owner.chat) || store.settings().factions.perTurn === 0) return
    this.strategizing.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().strategist.strategize({ chat: owner.chat, turn: owner.turn, store }, cancel)
      .then((report) => { if (report.acted.length > 0) this.deps.written(owner.chat) })
      .catch((error: unknown) => { if (!cancel.aborted) this.deps.problem(`organisations were not asked what they do: ${messageOf(error)}`, owner.chat) })
      .finally(() => { this.strategizing.delete(owner.chat) }), 'strategy')
  }

  /** What a trigger asked the world author to make (a beat with `dispatch: author`) is made now, one request after the other: the game master is never asked, so it cannot ignore it. */
  private cast(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || this.casting.has(owner.chat) || store.claimAuthorBeats === undefined || !store.settings().authoring.enabled) return
    const requests = store.claimAuthorBeats()
    if (requests.length === 0) return
    this.casting.add(owner.chat)
    this.deps.track(owner.chat, (async () => {
      for (const request of requests) {
        const need = AUTHORING_NEEDS.find(candidate => candidate === request.need)
        if (need === undefined) { this.deps.problem(`a trigger asked the world author for "${request.need}", which is not a reason to make something up`, owner.chat); continue }
        try {
          await this.deps.boundaries().author.create({ chat: owner.chat, turn: owner.turn, need, what: request.text, store, priority: 'background' }, cancel)
          this.deps.written(owner.chat)
        } catch (error) {
          if (!cancel.aborted) this.deps.problem(`the world author could not make what a trigger asked for: ${messageOf(error)}`, owner.chat)
        }
      }
    })().finally(() => { this.casting.delete(owner.chat) }), 'casting')
  }

  /** The story's plan is looked at when the records say it needs it (or every few turns), in the background: it only ever sets beats and cues. */
  private plan(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined) return
    const { plan } = store.settings()
    if (!plan.auto) return
    const reason = planDue(store.story, owner.turn, plan)
    if (reason === undefined) return
    this.look(owner, reason, cancel)
  }

  /** Starts a look at the plan the player asked for, without waiting for it. @throws {ReflectionRefusedError} when one is already running. */
  planNow(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    if (this.deps.stores(owner.chat) === undefined) throw new Error(`no story for chat ${owner.chat}`)
    if (this.planning.has(owner.chat)) throw new ReflectionRefusedError('the plan is already being looked at')
    this.look(owner, 'manual', cancel)
  }

  private look(owner: { chat: string; turn: number }, reason: PlanReason, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined) return
    const active = this.planRuns.get(owner.chat)
    if (active !== undefined) {
      if (reason !== 'manual' && owner.turn > active.turn) {
        this.pendingPlans.set(owner.chat, { owner, reason, cancel })
      }
      return
    }
    const controller = new AbortController()
    this.planRuns.set(owner.chat, { turn: owner.turn, cancel: controller })
    const signal = AbortSignal.any([cancel, controller.signal])
    this.planning.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().planKeeper.keep({ chat: owner.chat, turn: owner.turn, store, reason: PLAN_REASONS[reason] }, signal)
      .then((report) => {
        for (const failure of report.failed) this.deps.problem(`a trigger the plan asked for was not made: ${failure}`, owner.chat)
        if (report.changed || report.made.length > 0 || report.cancelled.length > 0) this.deps.written(owner.chat)
      })
      .catch((error: unknown) => { if (!signal.aborted) this.deps.problem(`the story's plan was not looked at: ${messageOf(error)}`, owner.chat) })
      .finally(() => {
        if (this.planRuns.get(owner.chat)?.cancel !== controller) return
        this.planRuns.delete(owner.chat)
        this.planning.delete(owner.chat)
        const pending = this.pendingPlans.get(owner.chat)
        this.pendingPlans.delete(owner.chat)
        if (pending !== undefined && !pending.cancel.aborted) this.look(pending.owner, pending.reason, pending.cancel)
      }), 'plan', true)
  }

  /** The statements that triggers wait on are judged; a trigger fires from the verdict at the next look. */
  private judge(owner: { chat: string; turn: number }, cancel: AbortSignal): void {
    const store = this.deps.stores(owner.chat)
    if (store === undefined || this.judging.has(owner.chat) || !store.settings().triggers.enabled || store.settings().triggers.judgedPerTurn === 0) return
    this.judging.add(owner.chat)
    this.deps.track(owner.chat, this.deps.boundaries().judge.judge({ chat: owner.chat, turn: owner.turn, store }, cancel)
      .catch((error: unknown) => { if (!cancel.aborted) this.deps.problem(`the statements triggers wait on were not judged: ${messageOf(error)}`, owner.chat) })
      .finally(() => { this.judging.delete(owner.chat) }), 'claims')
  }
}
