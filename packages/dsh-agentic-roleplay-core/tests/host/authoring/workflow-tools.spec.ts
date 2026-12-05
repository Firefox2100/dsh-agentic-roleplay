import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { worldWorkflowTools } from '../../../src/host/authoring/workflow-tools.ts'
import { authoringApproval } from '../../../src/host/authoring/write-tools.ts'
import { groupOf } from '../../../src/host/authoring/tool-visibility.ts'
import { authoringChatSessionId } from '../../../src/shared/authoring-chat.ts'
import { readWorldInfo } from '../../../src/host/worlds/world-info.ts'

let base: string
let world: string
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'world-workflows-'))
  world = join(base, 'worlds', 'harbor')
  await mkdir(join(world, 'image-workflows'), { recursive: true })
  await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'harbor', name: 'Harbor' }))
  await writeFile(join(world, 'image-workflows', 'ink.json'), JSON.stringify({ format: 'g/1', graph: {} }))
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const service = {
  capabilities: () => ({ workflows: { format: 'g/1' } }),
  checkWorkflow: (_document: unknown, values: Record<string, unknown> = {}) => Promise.resolve({ params: [{ name: 'steps', type: 'integer' as const, default: 20 }], problems: typeof values['steps'] === 'number' && values['steps'] > 50 ? ['steps must be at most 50'] : [], notes: [] }),
}
const reader = { read: () => Promise.resolve({ record: { directory: world, summary: { id: 'harbor' } } }) } as never
const call = (name: string, args: Record<string, unknown>, given: unknown = service) => {
  const tool = worldWorkflowTools(reader, () => given as never).find(candidate => candidate.name === name)!
  return (tool as unknown as { execute(args: unknown, exec: unknown): Promise<unknown> }).execute(args, { agent: { session: { id: 'x' } }, signal: new AbortController().signal })
}

describe('the workflow tools of world authoring', () => {
  it('list the world\'s workflows and read one\'s values as the image service sees them', async () => {
    const listed = await call('list_image_workflows', {}) as { workflows: { name: string; from: string }[]; chosen: { workflow: string }; imageServiceTakesWorkflows: boolean }
    expect(listed.workflows).toContainEqual({ name: 'ink', from: 'world' })
    expect(listed.chosen.workflow).toBe('')
    expect(listed.imageServiceTakesWorkflows).toBe(true)
    expect(await call('inspect_image_workflow', { name: 'ink' })).toMatchObject({ name: 'ink', params: [{ name: 'steps' }], problems: [] })
    await expect(call('inspect_image_workflow', { name: 'gone' })).rejects.toThrow(/no workflow "gone"/)
  })

  it('choose a workflow only with values the image service accepts, and refuse when it takes none', async () => {
    await expect(call('choose_image_workflow', { workflow: 'ink', params: { steps: 99 } })).rejects.toThrow(/steps must be at most 50/)
    await call('choose_image_workflow', { workflow: 'ink', params: { steps: 30 } })
    expect((await readWorldInfo(world)).artDirection).toMatchObject({ workflow: 'ink', workflowParams: { steps: 30 } })
    await expect(call('choose_image_workflow', { workflow: 'ink', params: {} }, { capabilities: () => ({}) })).rejects.toThrow(/takes no workflows/)
    await call('choose_image_workflow', { workflow: '', params: {} })
    expect((await readWorldInfo(world)).artDirection.workflow ?? '').toBe('')
  })

  it('ask the person before the choice is written, and hide it with the other writing tools', async () => {
    const asked = await authoringApproval({ name: 'choose_image_workflow', arguments: { workflow: 'ink', params: { steps: 30 } }, agent: { session: { id: authoringChatSessionId('harbor') } } } as never, () => Promise.resolve({ kind: 'allow' } as never))
    expect(asked).toMatchObject({ kind: 'ask' })
    expect(groupOf('choose_image_workflow')).toBe('write')
    expect(groupOf('list_image_workflows')).toBeUndefined()
  })
})
