import { createSessionStore, type SessionStore } from '@dsh-agentic-roleplay/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { castSummary, sharedContext } from '../../../src/host/orchestration/defaults.ts'
import { describePrompt } from '../../../src/host/orchestration/committer.ts'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'
import { alice, arthur, withRanking } from './fixtures.ts'
import { CLAIMS_CASES } from '../../benchmark/claims-cases.ts'
import { jobOf } from '../../benchmark/claims.ts'

/**
 * A system a story does not use costs it nothing: no section, no heading and no sentence about dice, tracked values, triggers, claims, days, places or news in what a model is told. Every optional section of
 * the scene and of a character's brief is listed here with a recognisable phrase, so that one added without being guarded by what it needs fails here.
 */
const OPTIONAL_PHRASES = [
  'What the story keeps track of', 'How you are (what you can tell of yourself)', 'What you can tell of the others here', 'Your day and what you are after', 'What you know is coming', 'Just now you notice',
  'What you have heard said', 'What you have on you', 'How you stand with people', 'Your affiliations', 'You are asleep and dreaming', 'Where you are', 'What you know exists',
  'claims the record keeper proposed wait', 'The world acts', 'Still waiting to be woven in', 'pinned', 'OUT-OF-CHARACTER',
]

let story: SessionStore
beforeEach(() => { story = createSessionStore(':memory:', { id: 's', name: 'S', world: { id: 'w', name: 'W' } }) })
afterEach(() => { story.close() })

describe('what a story that uses nothing optional is told', () => {
  it('has a scene with no section of any optional system', () => {
    const scene = castSummary.scene({ cast: [arthur, alice], turn: 2, input: 'I wait.', story: withRanking(story) })
    for (const phrase of OPTIONAL_PHRASES) expect(scene, phrase).not.toContain(phrase)
  })

  it('has a character brief with no section of any optional system', () => {
    const request = { member: alice, cast: [arthur, alice], situation: 'Arthur waits.', attempt: 1, language: 'en', turn: 2, lookup: false, text: () => '' } as never
    const { prompt } = sharedContext.brief(request)
    for (const phrase of OPTIONAL_PHRASES.filter(phrase => phrase !== 'Where you are')) expect(prompt, phrase).not.toContain(phrase)
  })

  it('has a keeper brief that does not ask for claims when another step writes them or none does', () => {
    const made = CLAIMS_CASES.find(candidate => candidate.id === 'theory')!
    const asked = (mode: 'pass' | 'keeper' | 'off') => {
      const { job, session } = jobOf(made, 'en', 'keeper')
      const prompt = describePrompt(job, { ...DEFAULT_SETTINGS.memory, claims: mode })
      session.close()
      return prompt
    }
    expect(asked('keeper')).toContain('Before you submit')
    expect(asked('pass')).not.toContain('Before you submit')
    expect(asked('off')).not.toContain('Before you submit')
  })

  it('names the assertion event so the keeper cannot mistake it for evidence', () => {
    const evidence = CLAIMS_CASES.find(candidate => candidate.id === 'evidence-for')!
    const { job, session } = jobOf(evidence, 'en', 'keeper')
    expect(describePrompt(job, { ...DEFAULT_SETTINGS.memory, claims: 'keeper' })).toContain('id 1, odile: Pavel took the ledger from the study. [unresolved, proposed; asserted in event 1; linked: none]')
    session.close()
  })

  it('keeps the same brief when it reads only the sections it uses', () => {
    const evidence = CLAIMS_CASES.find(candidate => candidate.id === 'evidence-for')!
    const { job, session } = jobOf(evidence, 'en', 'keeper')
    const records = job.store.story.records.bind(job.store.story)
    const read = vi.spyOn(job.store.story, 'records')
    try {
      const memory = { ...DEFAULT_SETTINGS.memory, claims: 'keeper' as const }
      const scoped = describePrompt(job, memory)
      expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        only: ['characters', 'engagements', 'variables', 'open_threads', 'claims'],
      }))
      read.mockImplementationOnce(options => records(options?.timeZone === undefined ? {} : { timeZone: options.timeZone }))
      expect(scoped).toBe(describePrompt(job, memory))
    } finally {
      session.close()
    }
  })
})
