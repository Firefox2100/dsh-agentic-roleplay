import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CheckSkipped, type Check } from '../../../src/host/checks/check.ts'
import { duplicateValues, knowledgeCoverage } from '../../../src/host/checks/consistency.ts'
import { CHECKS_FOLDER } from '../../../src/host/checks/results.ts'
import { CHECKS, runChecks } from '../../../src/host/checks/run.ts'
import { judging } from '../../support/checks.ts'
import { presentReport } from '../../../src/host/checks/present.ts'
import { checkTools } from '../../../src/host/checks/tools.ts'
import { AuthoredWorldReader } from '../../../src/host/authoring/read-tools.ts'
import { authoringChatSessionId } from '../../../src/shared/authoring-chat.ts'
import type { WorldCatalog } from '../../../src/host/worlds/catalog.ts'

let directory: string
const write = async (path: string, value: unknown) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, `${JSON.stringify(value)}\n`) }
const summary = { id: 'harbor', name: 'Harbor', description: 'A fogbound port.', tags: [] }
const world = () => ({ directory, summary }) as never

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'checks-'))
  await write(join(directory, 'world.json'), { id: 'harbor', name: 'Harbor', description: 'A fogbound port.' })
  await write(join(directory, 'locations', 'inn', 'location.json'), { name: 'The Inn', exits: [{ to: 'dock', description: 'a wet lane' }] })
  await write(join(directory, 'locations', 'dock', 'location.json'), { name: 'The Dock', exits: [{ to: 'inn', description: 'back' }] })
  await write(join(directory, 'characters', 'clara', 'character.json'), { name: 'Clara', role: 'playable', summary: 'Innkeeper.', start: { location: 'inn' } })
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

const ofCheck = (report: { findings: { check: string }[] }, id: string) => report.findings.filter(finding => finding.check === id)

describe('the consistency kit', () => {
  it('finds nothing in a sound world', async () => {
    const report = await runChecks({ world: world() }, { kits: ['consistency'] })
    expect(report.findings).toEqual([])
    expect(report.ran).toEqual(['world-valid', 'world-graph', 'duplicate-values', 'name-clashes', 'name-confusable', 'world-prompts', 'unread-fields', 'knowledge-coverage'])
    expect(report.skipped.map(entry => entry.check)).toEqual(['duplicate-values-meaning', 'name-near', 'lore-conflict'])
  })

  it('names fields written under a name the format does not have', async () => {
    await write(join(directory, 'characters', 'clara', 'character.json'), { name: 'Clara', role: 'playable', summary: 'Innkeeper.', start: { location: 'inn' }, starting_location: 'inn', notes: 'Keeps the keys.' })
    expect(ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'unread-fields')).toEqual([expect.objectContaining({ code: 'field-unread', where: 'characters/clara', message: expect.stringContaining('starting_location, notes'), hint: expect.stringContaining('summary') })])
  })

  it('names what a story start would refuse, and skips the checks that depend on a readable world', async () => {
    await write(join(directory, 'characters', 'tam', 'character.json'), { name: 'Tam', role: 'npc', summary: 'Fisher.', start: { location: 'nowhere' } })
    const report = await runChecks({ world: world() }, { kits: ['consistency'] })
    expect(ofCheck(report, 'world-valid')).toEqual([expect.objectContaining({ severity: 'error', code: 'invalid', message: expect.stringMatching(/nowhere/) })])
    expect(report.skipped.filter(entry => entry.check === 'world-graph')).toEqual([{ check: 'world-graph', reason: expect.stringMatching(/problems that come first/) }])
  })

  it('names a trigger that waits for a place the world does not have, as the start would refuse it', async () => {
    await write(join(directory, 'triggers.json'), [{ key: 'knock', name: 'Knock', when: { type: 'place', character: 'clara', location: 'moon' }, effects: [{ type: 'beat', text: 'Someone knocks.' }] }])
    expect(ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'world-valid')).toEqual([expect.objectContaining({ severity: 'error', code: 'invalid', message: expect.stringContaining('there is no place "moon"') })])
  })

  it('counts a Chinese description by what it says, not by its characters, when it asks for a place with nothing in it', async () => {
    await write(join(directory, 'locations', 'well', 'location.json'), { name: '水井', description: '围墙小院里的一口石井，早已干涸。', exits: [{ to: 'inn', description: 'x' }] })
    await write(join(directory, 'locations', 'shed', 'location.json'), { name: 'Shed', description: 'A shed.', exits: [{ to: 'inn', description: 'x' }] })
    const found = (await runChecks({ world: world() }, { kits: ['quality'] })).findings.filter(finding => finding.check === 'quality-places').map(finding => finding.where)
    expect(found).toContain('locations/shed')
    expect(found).not.toContain('locations/well')
  })

  it('reports a place nobody can leave', async () => {
    await write(join(directory, 'locations', 'cellar', 'location.json'), { name: 'Cellar' })
    const report = await runChecks({ world: world() }, { kits: ['consistency'] })
    expect(ofCheck(report, 'world-graph')).toEqual([expect.objectContaining({ code: 'location-no-exit', where: 'location:cellar' })])
  })

  it('warns when a player character knows only the place they start in', async () => {
    await write(join(directory, 'locations', 'inn', 'location.json'), { name: 'The Inn' })
    await write(join(directory, 'locations', 'dock', 'location.json'), { name: 'The Dock', exits: [{ to: 'inn', description: 'back', one_way: true }] })
    expect(ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'knowledge-coverage')).toEqual([expect.objectContaining({ severity: 'warning', code: 'knowledge-only-start', where: 'characters/clara' })])
  })

  it('warns when a routine takes someone somewhere they do not know exists', async () => {
    await write(join(directory, 'locations', 'cellar', 'location.json'), { name: 'The Cellar', exits: [{ to: 'inn', description: 'up', one_way: true }] })
    await write(join(directory, 'characters', 'clara', 'character.json'), { name: 'Clara', role: 'playable', summary: 'Innkeeper.', start: { location: 'inn' }, routine: [{ days: ['mon'], from: '09:00', to: '17:00', activity: 'counts bottles', location: 'cellar', interruptible: true }] })
    expect(ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'knowledge-coverage')).toEqual([expect.objectContaining({ severity: 'warning', code: 'knowledge-routine-unknown', where: 'characters/clara', message: expect.stringContaining('The Cellar') })])
  })

  it('warns about listed lore that no character knows, but not common knowledge', async () => {
    const lore = { kind: 'history', summary: 'What happened.', body: 'What happened, at length.', subjects: [], related: [] }
    await write(join(directory, 'lore', 'secret', 'lore.json'), { ...lore, id: 'secret', title: 'A secret', scope: 'listed', known_by: [] })
    await write(join(directory, 'lore', 'common', 'lore.json'), { ...lore, id: 'common', title: 'Common knowledge', scope: 'everyone', known_by: [] })
    expect(ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'knowledge-coverage')).toEqual([expect.objectContaining({ severity: 'warning', code: 'lore-known-by-nobody', where: 'lore/secret' })])
  })

  it('counts the places a character knows from their file and from where they start', () => {
    const characters = [{ id: 'clara', name: 'Clara', role: 'playable', tier: 'principal', start: { place: { location: 'inn' } }, knowledge: { locations: ['tower'], items: [], exits: [] } }] as unknown as Parameters<typeof knowledgeCoverage>[0]
    const locations = [{ id: 'inn', name: 'The Inn', exits: [] }, { id: 'tower', name: 'The Tower', exits: [] }] as unknown as Parameters<typeof knowledgeCoverage>[1]
    expect(knowledgeCoverage(characters, locations, [])).toEqual([])
  })

  it('reports tracked values that are one thing twice, but not different subjects', async () => {
    await write(join(directory, 'variables.json'), [
      { key: 'hp', name: 'Hit points', kind: 'number', subject: 'character' },
      { key: 'health', name: 'Health', kind: 'number', subject: 'character' },
      { key: 'durability', name: 'Health', kind: 'number', subject: 'item' },
    ])
    const found = ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'duplicate-values')
    expect(found).toEqual([expect.objectContaining({ severity: 'warning', code: 'duplicate-value', message: expect.stringMatching(/hp .*health/) })])
  })

  it('does not call two values the same when they apply to different characters', () => {
    expect(duplicateValues([
      { key: 'hp', name: 'HP', kind: 'number', subject: 'character', only: ['a'] },
      { key: 'health', name: 'Health', kind: 'number', subject: 'character', only: ['b'] },
    ])).toEqual([])
  })

  it('reports an alias that is another character\'s name', async () => {
    await write(join(directory, 'characters', 'tam', 'character.json'), { name: 'Tam', aliases: ['Clara'], role: 'npc', summary: 'Fisher.', start: { location: 'dock' } })
    const found = ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'name-clashes')
    expect(found).toEqual([expect.objectContaining({ code: 'alias-clash' })])
  })

  it('reports a prompt the world carries that the story could not use', async () => {
    await mkdir(join(directory, 'prompts', 'en', 'roleplay'), { recursive: true })
    await writeFile(join(directory, 'prompts', 'en', 'roleplay', 'persona.md'), 'Hello ${nobody}')
    const found = ofCheck(await runChecks({ world: world() }, { kits: ['consistency'] }), 'world-prompts')
    expect(found).toEqual([expect.objectContaining({ severity: 'error', code: 'prompt', where: join('prompts', 'en', 'roleplay', 'persona.md') })])
  })
})

describe('running and remembering', () => {
  const dull: Check = { id: 'dull', kit: 'quality', mode: 'judged', needs: ['model'], description: 'x', run: () => Promise.resolve([]) }
  const odd: Check = { id: 'odd', kit: 'quality', mode: 'code', needs: [], description: 'x', run: () => Promise.reject(new CheckSkipped('not now')) }

  it('lists a check that lacks what it needs or cannot run as skipped, with the reason', async () => {
    const report = await runChecks({ world: world() }, { kits: ['quality'], deep: true }, [dull, odd])
    expect(report.ran).toEqual([])
    expect(report.skipped).toEqual([{ check: 'dull', reason: 'no model is available to judge' }, { check: 'odd', reason: 'not now' }])
  })

  it('keeps the checks a model judges for a deep run, and says so', async () => {
    const report = await runChecks({ world: world() }, { kits: ['quality'] }, [dull, odd])
    expect(report.skipped).toEqual([{ check: 'dull', reason: 'judged by a model: ask for a deep check to run it' }, { check: 'odd', reason: 'not now' }])
  })

  it('stores findings in a hidden folder and says what is new and what is gone next time', async () => {
    await write(join(directory, 'variables.json'), [{ key: 'hp', name: 'HP', kind: 'number', subject: 'character' }, { key: 'health', name: 'Health', kind: 'number', subject: 'character' }])
    const first = await runChecks({ world: world() }, { kits: ['consistency'] })
    expect(first.changes).toBeUndefined()
    expect((await stat(join(directory, CHECKS_FOLDER, 'results.json'))).isFile()).toBe(true)
    await write(join(directory, 'variables.json'), [{ key: 'hp', name: 'HP', kind: 'number', subject: 'character' }])
    const second = await runChecks({ world: world() }, { kits: ['consistency'] })
    expect(second.findings).toEqual([])
    expect(second.changes).toMatchObject({ added: 0, resolved: [expect.objectContaining({ code: 'duplicate-value' })] })
  })

  it('keeps the stored result of checks that did not run', async () => {
    await runChecks({ world: world() }, { kits: ['consistency'] })
    await runChecks({ world: world() }, { ids: ['world-valid'] })
    const stored = JSON.parse(await readFile(join(directory, CHECKS_FOLDER, 'results.json'), 'utf8')) as { checks: Record<string, unknown> }
    expect(Object.keys(stored.checks).sort()).toEqual(CHECKS.filter(check => check.kit === 'consistency' && check.mode === 'code').map(check => check.id).sort())
  })

  it('presents counts and the worst findings first', () => {
    const report = presentReport({ at: 'now', kits: ['consistency'], ran: ['a'], skipped: [], findings: [{ check: 'a', severity: 'error', code: 'c', where: 'w', message: 'm' }, { check: 'a', severity: 'info', code: 'c', where: 'w', message: 'n' }] })
    expect(report).toMatchObject({ ok: false, counts: { error: 1, warning: 0, info: 1 }, more: 0 })
  })
})

describe('the tools', () => {
  const catalog = { find: (id: string) => Promise.resolve(id === 'harbor' ? { folder: 'harbor', directory, summary } : undefined) } as unknown as WorldCatalog
  const tools = () => checkTools(new AuthoredWorldReader(catalog), judging())
  const exec = { agent: { session: { id: authoringChatSessionId('harbor') } }, signal: new AbortController().signal } as never

  it('run the kit for the world of the chat', async () => {
    expect(tools().map(tool => tool.name)).toEqual(['check_world', 'check_card', 'check_quality', 'check_play', 'check_list'])
    expect(await tools()[0]!.execute({} as never, exec)).toMatchObject({ ok: true, counts: { error: 0 } })
  })

  it('list the checks with their kit, mode and needs', async () => {
    const listed = await tools()[4]!.execute({} as never, exec) as unknown as { id: string; kit: string; mode: string; needs: string[] }[]
    expect(listed.map(check => check.id)).toEqual(CHECKS.map(check => check.id))
    expect(listed.filter(check => check.kit === 'fidelity').every(check => check.needs.includes('card'))).toBe(true)
    expect(listed.filter(check => check.kit === 'consistency').every(check => (check.mode === 'code' && check.needs.length === 0) || (check.mode === 'decision' && check.needs.join() === 'model'))).toBe(true)
  })

  it('work only in a world authoring chat', async () => {
    await expect(tools()[0]!.execute({} as never, { agent: { session: { id: 'session-x' } }, signal: new AbortController().signal } as never)).rejects.toThrow(/only in a world authoring chat/)
  })
})

describe('names that differ by one letter', () => {
  it('are told from the same name written twice, from numbered names and from names too short to compare', async () => {
    const { oneApart } = await import('../../../src/host/checks/consistency.ts')
    expect([oneApart('mara venn', 'mira venn'), oneApart('tomas', 'toma'), oneApart('anna', 'anan'), oneApart('阿昭', '阿照'), oneApart('基特·奥尔德', '基特·奥尔得'), oneApart('mara venn', 'maria venn')]).toEqual([true, true, true, true, true, true])
    expect([oneApart('room 3', 'room 4'), oneApart('四号客房', '三号客房'), oneApart('mara', 'mara'), oneApart('mara', 'clara'), oneApart('mara venn', 'mario venn x')]).toEqual([false, false, false, false, false])
  })
})
