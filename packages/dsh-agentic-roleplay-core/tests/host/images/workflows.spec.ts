import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { ImageGenerationService, type ImageCapabilities, type ImageGenerationOptions, type ImageGenerationResult } from '@dsh-ai-providers/core'
import { afterEach, describe, expect, it } from 'vitest'
import { changeImage, generateTransientImage, remakeImage } from '../../../src/host/images/generator.ts'
import { boxesProblem, maskPng } from '../../../src/host/images/mask.ts'
import { readImageMetadata } from '../../../src/host/images/storage.ts'
import { ImageWorkflows } from '../../../src/host/images/workflow-service.ts'
import { chosenWorkflow, copyWorldWorkflows, findWorkflow, inheritWorkflows, listWorkflows, saveWorkflow, trashWorkflow, WorkflowError, type WorkflowSource } from '../../../src/host/images/workflows.ts'
import { artDirectionOf, artDirectionToFile, parseArtDirection } from '../../../src/shared/art-direction.ts'
import { parseWorkflowValues, workflowNameProblem } from '../../../src/shared/image-workflows.ts'
import { editWorldInfo, readWorldInfo } from '../../../src/host/worlds/world-info.ts'
import { readSettings, writeSettings } from '../../../src/host/sessions/settings.ts'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const FORMAT = 'test-graph/v1'
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

function root(): string {
  const value = join(tmpdir(), `roleplay-workflows-${process.pid}-${Date.now()}-${Math.random()}`)
  roots.push(value)
  return value
}

async function put(directory: string, name: string, document: Record<string, unknown>): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${name}.json`), JSON.stringify(document))
}

/** An image service that takes workflows of one format and changes of pictures, and says what it was asked. */
class Graphs extends ImageGenerationService {
  readonly provider = 'graphs'
  readonly model = 'graph-1'
  readonly asked: { prompt: string; options: ImageGenerationOptions & { edit?: { image: Blob; mask?: Blob; strength?: number } } }[] = []
  constructor(private readonly edit: 'repaint' | 'inpaint' | 'none' = 'inpaint') { super() }
  override capabilities(): ImageCapabilities { return { negativePrompt: true, seed: true, size: true, steps: true, references: 'none', maxCount: 1, formats: ['image/png'], workflows: { format: FORMAT }, ...(this.edit === 'none' ? {} : { edit: this.edit }) } as ImageCapabilities }
  async generate(prompt: string, options: ImageGenerationOptions = {}): Promise<ImageGenerationResult> {
    this.asked.push({ prompt, options })
    return { model: this.model, images: [{ data: new Blob([PNG], { type: 'image/png' }), mediaType: 'image/png' }] }
  }
  override async checkWorkflow(document: unknown, values: Readonly<Record<string, unknown>> = {}): Promise<{ document?: Record<string, unknown>; params: { name: string; type: 'integer'; default: number }[]; problems: string[]; notes: string[] }> {
    const doc = document as Record<string, unknown>
    const problems = doc['graph'] === undefined ? ['the workflow has no graph'] : []
    if (values['steps'] !== undefined && (typeof values['steps'] !== 'number' || values['steps'] > 50)) problems.push('steps must be at most 50')
    return { document: { format: FORMAT, ...doc }, params: [{ name: 'steps', type: 'integer', default: 20 }], problems, notes: [] }
  }
}

/** An image service that draws only its own way. */
class Plain extends ImageGenerationService {
  readonly provider = 'plain'
  readonly model = 'paint-1'
  async generate(): Promise<ImageGenerationResult> { return { model: this.model, images: [{ data: new Blob([PNG], { type: 'image/png' }), mediaType: 'image/png' }] } }
}

describe('the workflow library', () => {
  it('lists the layers with the later replacing the earlier, and finds the topmost of a name', async () => {
    const base = root()
    const sources: WorkflowSource[] = [{ layer: 'shipped', directory: join(base, 'shipped') }, { layer: 'root', directory: join(base, 'root') }, { layer: 'story', directory: join(base, 'story') }]
    await put(sources[0]!.directory, 'hires', { format: FORMAT, graph: { from: 'shipped' } })
    await put(sources[0]!.directory, 'lora', { format: FORMAT, graph: {} })
    await put(sources[2]!.directory, 'hires', { format: FORMAT, graph: { from: 'story' } })
    await writeFile(join(sources[2]!.directory, 'Bad Name.json'), '{}')
    expect(listWorkflows(sources)).toEqual([
      { name: 'hires', layer: 'story', format: FORMAT, replaces: ['shipped'] },
      { name: 'lora', layer: 'shipped', format: FORMAT, replaces: [] },
    ])
    expect(findWorkflow(sources, 'hires')?.document['graph']).toEqual({ from: 'story' })
    expect(findWorkflow(sources, '../hires')).toBeUndefined()
    expect(chosenWorkflow(sources, { workflow: '' })).toBeUndefined()
    expect(() => chosenWorkflow(sources, { workflow: 'gone' })).toThrow(/no image workflow "gone".*hires, lora/)
  })

  it('keeps a workflow only when the image service can read it, moving the older one of the name to the trash', async () => {
    const directory = join(root(), 'image-workflows')
    const service = new Graphs()
    await expect(saveWorkflow(service, directory, 'mine', { nodes: 1 })).rejects.toThrow(/no graph/)
    expect(existsSync(directory)).toBe(false)
    await expect(saveWorkflow(service, directory, 'Mine!', { graph: {} })).rejects.toBeInstanceOf(WorkflowError)
    await saveWorkflow(service, directory, 'mine', { graph: { first: true } })
    await saveWorkflow(service, directory, 'mine', { graph: { second: true } })
    expect(JSON.parse(await readFile(join(directory, 'mine.json'), 'utf8'))).toEqual({ format: FORMAT, graph: { second: true }, name: 'mine' })
    expect(await readdir(join(directory, '.trash'))).toHaveLength(1)
    await expect(saveWorkflow(new Plain(), directory, 'other', { graph: {} })).rejects.toThrow(/does not take workflows/)
    expect(trashWorkflow(directory, 'mine')).toBe(true)
    expect(trashWorkflow(directory, 'mine')).toBe(false)
  })

  it('gives a story its world\'s workflows and a branch the story\'s', async () => {
    const base = root()
    await put(join(base, 'world', 'image-workflows'), 'hires', { graph: {} })
    copyWorldWorkflows(join(base, 'world'), join(base, 'story'))
    inheritWorkflows(join(base, 'story'), join(base, 'branch'))
    expect(existsSync(join(base, 'branch', 'image-workflows', 'hires.json'))).toBe(true)
    copyWorldWorkflows(join(base, 'empty'), join(base, 'other'))
    expect(existsSync(join(base, 'other'))).toBe(false)
  })

  it('reads names and values strictly', () => {
    expect(workflowNameProblem('hires-2')).toBeUndefined()
    expect(workflowNameProblem('-x')).toBeDefined()
    const problems: string[] = []
    expect(parseWorkflowValues({ steps: 30, lora: 'a.safetensors', on: true }, 'params', problems)).toEqual({ steps: 30, lora: 'a.safetensors', on: true })
    parseWorkflowValues({ 'bad name': 1, list: [1] }, 'params', problems)
    expect(problems).toHaveLength(2)
  })
})

describe('art direction with a workflow', () => {
  it('reads and writes the workflow and its values, and leaves both out when unset', () => {
    const problems: string[] = []
    const direction = parseArtDirection({ workflow: 'hires', workflow_params: { steps: 30 } }, 'art_direction', problems)
    expect(problems).toEqual([])
    expect(direction).toMatchObject({ workflow: 'hires', workflowParams: { steps: 30 } })
    expect(artDirectionToFile(direction)).toMatchObject({ workflow: 'hires', workflow_params: { steps: 30 } })
    expect(artDirectionToFile({ workflow: '', workflowParams: {} })).toEqual({})
    expect(artDirectionOf({ ...DEFAULT_SETTINGS.images, workflow: 'hires', workflowParams: { steps: 9 } })).toMatchObject({ workflow: 'hires', workflowParams: { steps: 9 } })
  })

  it('keeps a world\'s workflow when the About page saves the rest of its look', async () => {
    const directory = root()
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'world.json'), JSON.stringify({ id: 'w', name: 'W', art_direction: { workflow: 'hires', workflow_params: { steps: 30 } } }))
    await editWorldInfo(directory, { artDirection: { style: 'ink' } })
    expect((await readWorldInfo(directory)).artDirection).toMatchObject({ style: 'ink', workflow: 'hires', workflowParams: { steps: 30 } })
  })
})

describe('drawing with a workflow', () => {
  const subjects = [{ kind: 'character' as const, localId: 1, name: 'Mira', identity: { subjectKind: 'character' as const, subjectId: 1, description: 'Grey eyes.', tags: [], negativeTags: [], version: 1, updatedAt: 'now' }, transient: '' }]

  it('sends the document and the chosen values, records the workflow, and refuses a service that takes none', async () => {
    const folder = root()
    const service = new Graphs()
    const workflow = { name: 'hires', layer: 'shipped' as const, document: { format: FORMAT, graph: {} } }
    const file = await generateTransientImage(service, { root: folder, timelineNode: 'n1', turn: 1, serial: 1, scene: 'Rain.', subjects, direction: { workflow: 'hires', workflowParams: { steps: 30 } }, workflow })
    expect(service.asked[0]?.options.extra).toEqual({ workflow: workflow.document, steps: 30 })
    expect(await readImageMetadata(file)).toMatchObject({ workflow: 'hires', workflowParams: { steps: 30 } })

    await generateTransientImage(service, { root: folder, timelineNode: 'n2', turn: 2, serial: 1, scene: 'Rain.', subjects, direction: { workflowParams: { steps: 12 } } })
    expect(service.asked[1]?.options.extra).toEqual({ steps: 12 })

    await expect(generateTransientImage(new Plain(), { root: folder, timelineNode: 'n3', turn: 3, serial: 1, scene: 'Rain.', subjects, workflow })).rejects.toThrow(/does not take workflows/)
  })

  it('makes a picture again with its workflow, and refuses when the library no longer has it', async () => {
    const folder = root()
    const service = new Graphs()
    const workflow = { name: 'hires', layer: 'story' as const, document: { format: FORMAT, graph: {} } }
    const file = await generateTransientImage(service, { root: folder, timelineNode: 'n1', turn: 1, serial: 1, scene: 'Rain.', subjects, direction: { workflow: 'hires', workflowParams: { steps: 30 } }, workflow })
    const from = (await readImageMetadata(file))!
    await remakeImage(service, { root: folder, from, sameSeed: true, workflow })
    expect(service.asked[1]?.options.extra).toEqual({ workflow: workflow.document, steps: 30 })
    await expect(remakeImage(service, { root: folder, from, sameSeed: true })).rejects.toThrow(/workflow "hires", which this story's library no longer has/)
  })

  it('changes a picture over itself, whole or where the mask is white, as a new picture that says where it came from', async () => {
    const folder = root()
    const service = new Graphs('inpaint')
    const file = await generateTransientImage(service, { root: folder, timelineNode: 'n1', turn: 1, serial: 1, scene: 'Rain.', subjects })
    const from = (await readImageMetadata(file))!
    const mask = new Blob([maskPng({ width: 1, height: 1 }, [{ x: 0, y: 0, width: 1, height: 1 }])], { type: 'image/png' })
    const changed = await changeImage(service, { root: folder, file, from, change: { prompt: 'Rain, a red umbrella.', strength: 0.5, mask } })
    expect(changed).not.toBe(file)
    expect(service.asked[1]?.prompt).toBe('Rain, a red umbrella.')
    expect(service.asked[1]?.options.edit).toMatchObject({ strength: 0.5 })
    expect(service.asked[1]?.options.edit?.mask).toBeInstanceOf(Blob)
    expect(await readImageMetadata(changed)).toMatchObject({ editedFrom: join('images', 'scenes', 'turn-n1-01.png'), editStrength: 0.5, purpose: 'transient' })
    expect(existsSync(file)).toBe(true)

    await expect(changeImage(new Graphs('repaint'), { root: folder, file, from, change: { prompt: 'x', strength: 0.5, mask } })).rejects.toThrow(/only change a whole picture/)
    await expect(changeImage(new Graphs('none'), { root: folder, file, from, change: { prompt: 'x', strength: 0.5 } })).rejects.toThrow(/cannot change a picture/)
    await expect(changeImage(service, { root: folder, file, from, change: { prompt: 'x', strength: 0 } })).rejects.toThrow(/strength/)
    await expect(changeImage(service, { root: folder, file, from, change: { prompt: ' ', strength: 0.5 } })).rejects.toThrow(/say what/)
  })
})

describe('marking parts of a picture', () => {
  it('makes a grey mask white inside the boxes', async () => {
    const { data, info } = await sharp(maskPng({ width: 40, height: 20 }, [{ x: 0.5, y: 0, width: 0.5, height: 0.5 }])).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number): number => data[(y * info.width + x) * info.channels]!
    expect([info.width, info.height]).toEqual([40, 20])
    expect([at(0, 0), at(39, 0), at(20, 9), at(19, 9), at(39, 10)]).toEqual([0, 255, 255, 0, 0])
  })

  it('refuses boxes that are not fractions of the picture', () => {
    expect(boxesProblem([{ x: 0, y: 0, width: 0.5, height: 0.5 }])).toBeUndefined()
    expect(boxesProblem([])).toBeDefined()
    expect(boxesProblem([{ x: 0, y: 0, width: 2, height: 0.5 }])).toBeDefined()
    expect(boxesProblem([{ x: 0, y: 0, width: 0, height: 0.5 }])).toBeDefined()
  })
})

describe('choosing a workflow', () => {
  it('checks the values with the image service and keeps the choice in the story\'s settings or the world\'s file', async () => {
    const base = root()
    const sessionsDir = join(base, 'sessions')
    const story = '11111111-1111-4111-8111-111111111111'
    const storyFolder = join(sessionsDir, story)
    await mkdir(storyFolder, { recursive: true })
    writeSettings(storyFolder, DEFAULT_SETTINGS)
    const world = join(base, 'worlds', 'w')
    await mkdir(world, { recursive: true })
    await writeFile(join(world, 'world.json'), JSON.stringify({ id: 'w', name: 'W' }))
    await put(join(base, 'image-workflows'), 'hires', { format: FORMAT, graph: {} })
    const service = new Graphs()
    const workflows = new ImageWorkflows({ root: () => base, sessionsDir: () => sessionsDir, worldDirectory: async () => world, service: () => service as never })

    await expect(workflows.choose({ kind: 'story', id: story }, { workflow: 'hires', params: { steps: 99 } })).rejects.toThrow(/steps must be at most 50/)
    await expect(workflows.choose({ kind: 'story', id: story }, { workflow: 'gone', params: {} })).rejects.toThrow(/no image workflow "gone"/)
    const view = await workflows.choose({ kind: 'story', id: story }, { workflow: 'hires', params: { steps: 30 } })
    expect(view.choice).toEqual({ workflow: 'hires', params: { steps: 30 } })
    expect(view.report?.params[0]).toMatchObject({ name: 'steps' })
    expect(readSettings(storyFolder).images).toMatchObject({ workflow: 'hires', workflowParams: { steps: 30 } })

    await workflows.choose({ kind: 'world', id: 'w' }, { workflow: 'hires', params: {} })
    expect((await readWorldInfo(world)).artDirection.workflow).toBe('hires')
    expect((await workflows.view({ kind: 'root' })).workflows.map(entry => entry.name)).toContain('hires')

    const plain = new ImageWorkflows({ root: () => base, sessionsDir: () => sessionsDir, worldDirectory: async () => world, service: () => new Plain() as never })
    await expect(plain.choose({ kind: 'story', id: story }, { workflow: '', params: { steps: 3 } })).rejects.toThrow(/takes no workflow values/)
  })
})
