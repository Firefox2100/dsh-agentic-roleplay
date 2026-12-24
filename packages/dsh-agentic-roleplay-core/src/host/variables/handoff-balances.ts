import { isDeepStrictEqual } from 'node:util'
import { handoffRates } from 'dsh-roleplay-model'
import { characterKey } from '@dsh-agentic-roleplay/state'
import type { TrackJob, TurnHandoff } from '../orchestration/boundaries.ts'
import { defineCodec, readMetadata, writeMetadata } from '../storage/metadata.ts'

const APPLIED_TURN = 'roleplay.handoff-balances.turn'
const APPLIED_TURN_CODEC = defineCodec<number>(APPLIED_TURN, value => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('Invalid handoff turn cursor')
  const turn = Number(value)
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error('Invalid handoff turn cursor')
  return turn
}, String)

/** The after-turn queue submits a complete batch in turn order. A rewind restores this cursor with the balances. */
export function applyHandoffBalances(job: TrackJob): number {
  if (!job.handoffs?.length) return 0
  const { story } = job.store
  const rules = story.variables.defs().flatMap(def => {
    const rates = handoffRates(def.update)
    return rates === undefined ? [] : [{ def, rates }]
  })
  if (rules.length === 0) return 0
  const receipts = new Map<string, TurnHandoff>()
  for (const receipt of job.handoffs) {
    const previous = receipts.get(receipt.id)
    if (previous !== undefined && !isDeepStrictEqual(previous, receipt)) throw new Error(`Conflicting handoff receipt ${receipt.id}`)
    receipts.set(receipt.id, receipt)
  }
  return story.transaction(() => {
    const applied = readMetadata(story.metadata, APPLIED_TURN_CODEC) ?? -1
    if (job.turn <= applied) return 0
    const actors = new Map(story.characters.list().map(character => [characterKey(character), character.id]))
    let written = 0
    for (const { def, rates } of rules) {
      const delta = new Map<string, number>()
      for (const { name, quantity, giver, recipient } of receipts.values()) {
        const rate = rates.get(name)
        if (rate === undefined) continue
        const amount = quantity * rate
        if (!Number.isSafeInteger(amount) || amount <= 0 || giver === recipient) throw new Error(`Invalid handoff for ${def.key}`)
        for (const [actor, signed] of [[giver, -amount], [recipient, amount]] as const) {
          const next = (delta.get(actor) ?? 0) + signed
          if (!Number.isSafeInteger(next)) throw new Error(`Handoff total is out of range for ${actor}`)
          delta.set(actor, next)
        }
      }
      for (const [actor, change] of delta) {
        const id = actors.get(actor)
        if (id === undefined) throw new Error(`Cannot apply handoff balance for ${actor}`)
        if (change === 0) continue
        const from = story.variables.value(def.key, 'character', id)
        if (typeof from !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(from + change)) {
          throw new Error(`Invalid handoff balance for ${actor}`)
        }
        // The repository rejects out-of-bounds results, so one side of a movement cannot be silently clamped.
        story.variables.set(def.key, 'character', id, { value: from + change }, job.turn)
        written += 1
      }
    }
    writeMetadata(story.metadata, APPLIED_TURN_CODEC, job.turn)
    return written
  })
}
