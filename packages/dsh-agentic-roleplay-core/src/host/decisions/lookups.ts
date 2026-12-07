import type { DecisionService } from '@dsh-ai-providers/core'
import { MAX_TRACE_BACKGROUND, type BackgroundVerdicts } from '../../shared/trace.ts'
import { MAX_BACKGROUND } from '../orchestration/background.ts'
import type { BackgroundCheck, BackgroundVerdict } from '../orchestration/boundaries.ts'
import { noteExtra, reportOf } from './extras.ts'
import { askYesNo } from './route.ts'

const PROMPT = 'roleplay/check-lore'

/** The probability from which an entry is put into the character's brief; between the gate threshold and this it is left in doubt. Wrongly given costs a few words, wrongly left out costs the background itself. */
export const GIVE_AT = 0.8

/**
 * Asks the decision model, in one request, whether each entry of a character's background bears on the moment it answers. With `decisions.lookups` on, the entries it is sure of go into
 * the brief and the character is told to look only when some were in doubt; `shadow` asks and keeps the verdicts in the turn's trace and changes nothing.
 */
export function backgroundChecks(deps: { decisions?: () => DecisionService | undefined; problem?: (message: string) => void }): BackgroundCheck {
  const seen = new Map<string, string>()
  return {
    async check(job, signal): Promise<BackgroundVerdict | undefined> {
      const settings = job.store.settings()
      const mode = settings.decisions.lookups
      if (mode === 'off' || job.candidates.length === 0 || job.moment.trim() === '') return undefined
      const asks = job.candidates.map((entry, index) => ({ key: `lore${index}`, instructions: job.store.text(PROMPT, { entry: `${entry.title}: ${entry.summary}` }) }))
      const started = performance.now()
      let probabilities: Map<string, number>
      try {
        const service = deps.decisions?.()
        if (service === undefined) throw new Error('no decision service is selected, or the selected one is not loaded')
        probabilities = await askYesNo(service, { character: job.character, moment: job.moment }, asks, signal)
      } catch (error) {
        if (signal.aborted) throw error
        noteExtra('lookups', job.chat, job.store, reportOf(asks.length, Math.round(performance.now() - started), error instanceof Error ? error.message : String(error)), seen, deps.problem)
        return undefined
      }
      noteExtra('lookups', job.chat, job.store, reportOf(asks.length, Math.round(performance.now() - started)), seen, deps.problem)
      const rated = job.candidates.map((entry, index) => ({ entry, probability: probabilities.get(`lore${index}`) ?? 0 }))
      const sure = rated.filter(item => item.probability >= GIVE_AT).sort((a, b) => b.probability - a.probability).slice(0, MAX_BACKGROUND)
      const doubtful = rated.filter(item => item.probability >= settings.decisions.gateThreshold && item.probability < GIVE_AT)
      const trace: BackgroundVerdicts = {
        character: job.character, acted: mode === 'on',
        entries: rated.map(item => ({ title: item.entry.title, probability: Number(item.probability.toFixed(2)), outcome: sure.some(chosen => chosen.entry === item.entry) ? 'given' : doubtful.includes(item) ? 'unsure' : 'clear' })),
      }
      try { job.store.recordTrace?.(job.turn, {}, current => ({ background: [...(current.background ?? []), trace].slice(-MAX_TRACE_BACKGROUND) })) } catch { /* the trace only describes the turn */ }
      return mode === 'on' ? { give: sure.map(item => item.entry), unsure: doubtful.length > 0 } : undefined
    },
  }
}
