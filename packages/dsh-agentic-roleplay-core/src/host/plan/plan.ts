import { parsePlan, PLAN_KEY, type StoryPlan } from '../../shared/plan.ts'
import { defineCodec, readMetadata, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'
import type { TurnStore } from '../orchestration/boundaries.ts'

export type PlanReason = 'first' | 'changed' | 'periodic' | 'manual'

type PlanSession = Pick<TurnStore['story'], 'metadata' | 'triggers' | 'threads'>

const PLAN_CODEC: MetadataCodec<StoryPlan> = defineCodec(PLAN_KEY, value => parsePlan(value))

export const readPlan = (session: Pick<TurnStore['story'], 'metadata'>): StoryPlan | undefined => readMetadata(session.metadata, PLAN_CODEC)

export const writePlan = (session: Pick<TurnStore['story'], 'metadata'>, plan: StoryPlan): void => {
  writeMetadata(session.metadata, PLAN_CODEC, plan)
}

/**
 * Whether the plan needs another look, from what the records say and no model: the first plan once the story has begun, a trigger the plan made that is
 * no longer waiting, a thread settled since the plan was made, and, as the fallback, a number of turns without a look.
 */
export function planDue(session: PlanSession, turn: number, plan: { minTurns: number; everyTurns: number }): Exclude<PlanReason, 'manual'> | undefined {
  const current = readPlan(session)
  if (current === undefined) return turn >= plan.minTurns ? 'first' : undefined
  const keys = current.items.flatMap(item => item.triggers)
  if (keys.some(key => { const trigger = session.triggers.getByKey(key); return trigger !== undefined && trigger.status !== 'dormant' })) return 'changed'
  if (session.threads.list('resolved').some(thread => (thread.resolvedTurn ?? 0) > current.turn)) return 'changed'
  return turn - current.turn >= plan.everyTurns ? 'periodic' : undefined
}
