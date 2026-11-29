import { describe, expect, it } from 'vitest'
import { applyClaims, claimsBrief, spokenLines, CLAIMS_RESULT } from '../../../src/host/orchestration/claims-pass.ts'
import { CLAIMS_CASES } from '../../benchmark/claims-cases.ts'
import { jobOf } from '../../benchmark/claims.ts'

const made = (id: string) => CLAIMS_CASES.find(candidate => candidate.id === id)!

describe('the step that finds the claims people make', () => {
  it('reads only the lines said aloud, numbered, with the claims already recorded', () => {
    const { job, session } = jobOf(made('evidence-for'), 'en', 'pass')
    const lines = spokenLines(job)
    expect(lines.map(line => [line.number, line.entry.character])).toEqual([[1, 'pavel']])
    const brief = claimsBrief(job, lines)
    expect(brief).toContain('1. Pavel: "Yes, I took it from the study last night."')
    expect(brief).toMatch(/- 1, odile: Pavel took the ledger from the study\./)
    expect(brief).not.toContain('Mara saw Pavel carrying')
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

  it('asks for lists that may be empty, so a stretch with no claim costs nothing', () => {
    expect(CLAIMS_RESULT.required).toEqual(['claims', 'rivals'])
  })
})
