import { describe, expect, it } from 'vitest'
import { applyClaims, claimsBrief, runClaimsPass, spokenLines, CLAIMS_RESULT } from '../../../src/host/orchestration/claims-pass.ts'
import { CLAIMS_CASES } from '../../benchmark/claims-cases.ts'
import { jobOf } from '../../benchmark/claims.ts'

const made = (id: string) => CLAIMS_CASES.find(candidate => candidate.id === id)!

describe('the step that maintains claims', () => {
  it('reads the lines, the events they belong to and the claims already recorded', () => {
    const { job, session } = jobOf(made('evidence-for'), 'en', 'pass')
    const current = job.rounds[0]!
    session.events.add({ turn: current.turn, round: current.round + 1, text: 'A different round was logged.', importance: 2, tags: [], involves: [] }, [])
    session.events.add({ turn: current.turn + 5, round: 1, text: 'A later turn was logged.', importance: 2, tags: [], involves: [] }, [])
    const lines = spokenLines(job)
    const speech = session.events.list().find(event => event.text.startsWith('Pavel:'))!
    expect(lines.map(line => [line.number, line.entry.character])).toEqual([[speech.id, 'pavel']])
    const brief = claimsBrief(job, lines)
    expect(brief).toContain(`${speech.id}. Pavel: "Yes, I took it from the study last night."`)
    expect(brief).toContain(`id ${speech.id}: (spoken line above)`)
    expect(brief).toContain('Mara saw Pavel carrying')
    expect(brief).not.toContain('A different round was logged.')
    expect(brief).not.toContain('A later turn was logged.')
    expect(brief).toMatch(/- 1, odile: Pavel took the ledger from the study\. \[asserted in event 1\]/)
    session.close()
  })

  it('writes a claim by the one who said it, in the event where it was said, and leaves a repeat out alone', () => {
    const { job, session } = jobOf(made('theory'), 'en', 'pass')
    const lines = spokenLines(job)
    const odile = lines.find(line => line.entry.character === 'odile')!
    const written = applyClaims(job, lines, { claims: [{ line: odile.number, text: 'Pavel took the ledger.' }, { line: odile.number, text: 'pavel took the ledger' }, { line: 99, text: 'Nobody said this.' }], rivals: [] })
    expect(written.claims).toHaveLength(1)
    expect(written.left).toHaveLength(2)
    const claim = session.claims.get(written.claims[0]!)!
    expect(claim).toMatchObject({ status: 'proposed', text: 'Pavel took the ledger.' })
    expect(session.characters.get(claim.byCharacterId!)?.sourceId).toBe('odile')
    expect(session.events.get(claim.assertedEventId!)?.text).toContain('Odile: "')
    session.close()
  })

  it('relates rival claims, recorded and new, and refuses a set that is not two to four', () => {
    const { job, session } = jobOf(made('rivals'), 'en', 'pass')
    const lines = spokenLines(job)
    const [first, second] = lines
    const written = applyClaims(job, lines, {
      claims: [{ line: first!.number, text: 'It was an accident.' }, { line: second!.number, text: 'It was done on purpose.' }],
      rivals: [{ text: 'How did it start?', claims: ['n1', 'n2'] }, { text: 'Too few', claims: ['n1'] }, { text: 'Unknown', claims: ['n1', 'n7'] }],
    })
    expect(written.claims).toHaveLength(2)
    expect(written.rivals).toBe(1)
    expect(session.claims.questions()[0]?.rivals).toEqual(written.claims)
    expect(written.left).toHaveLength(2)
    session.close()
  })

  it('keeps a valid evidence link when another proposal is the claim\'s own assertion', () => {
    const { job, session, priorClaims, roundEvents } = jobOf(made('evidence-for'), 'en', 'pass')
    const written = applyClaims(job, spokenLines(job), {
      claims: [], rivals: [],
      links: [
        { claim: String(priorClaims[0]), event: roundEvents[0]!, as: 'supports' },
        { claim: String(priorClaims[0]), event: 1, as: 'supports' },
      ],
    })
    expect(written.links).toBe(1)
    expect(written.left).toEqual(['event 1 is not in these rounds'])
    expect(session.claims.get(priorClaims[0]!)?.links).toMatchObject([{ eventId: roundEvents[0], bearing: 'supports' }])
    session.close()
  })

  it('asks for lists that may be empty, so a stretch with no claim costs nothing', () => {
    expect(CLAIMS_RESULT.required).toEqual(['claims', 'rivals', 'links'])
  })

  it('reports an unmatched spoken line without assigning its claim to another event', async () => {
    const { job, session } = jobOf(made('plain-fact'), 'en', 'pass')
    const round = job.rounds[0]!
    const unmatched = { ...job, rounds: [{ ...round, entries: [{ ...round.entries[0]!, spoken: true, utterance: 'This line is absent from the log.' }] }] }
    await expect(runClaimsPass(unmatched, {} as never, new AbortController().signal)).resolves.toEqual({
      claims: [], rivals: 0, links: 0, left: [`no stored speech event for ${round.entries[0]!.name} in ${round.turn}.${round.round}`],
    })
    expect(session.claims.list()).toEqual([])
    session.close()
  })

  it('asks about a stretch with no talk only while a claim is not yet settled by events', async () => {
    const { job, session, priorClaims, roundEvents } = jobOf(made('evidence-for'), 'en', 'pass')
    const silent = { ...job, rounds: job.rounds.map(round => ({ ...round, entries: round.entries.map(entry => ({ ...entry, spoken: false })) })) }
    const unused = {} as never
    await expect(runClaimsPass(silent, unused, new AbortController().signal)).rejects.toThrow()
    applyClaims(job, spokenLines(job), { claims: [], rivals: [], links: [{ claim: String(priorClaims[0]), event: roundEvents[0]!, as: 'confirms' }] })
    expect(claimsBrief(silent, [])).not.toMatch(/- 1, odile/)
    await expect(runClaimsPass(silent, unused, new AbortController().signal)).resolves.toEqual({ claims: [], rivals: 0, links: 0, left: [] })
    session.close()
  })
})
