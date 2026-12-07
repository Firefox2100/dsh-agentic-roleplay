import { thinkingFields } from './live.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ImageCapabilities, ImageGenerationService } from '@dsh-ai-providers/core'
import { afterAll, describe, expect, it } from 'vitest'
import { generateTransientImage } from '../../src/host/images/generator.ts'
import { readImageMetadata } from '../../src/host/images/storage.ts'
import { ART_DIRECTION_DEFAULTS } from '../../src/shared/art-direction.ts'
import { PICTURE_CASES, scorePicture, type DescribedPerson, type PictureCase } from './picture-cases.ts'
import { openTrace, traceFolder, type Trace } from './trace.ts'

/**
 * Pictures of people, live: each invented scene is drawn through the product's own prompt compiler and the ComfyUI provider, then a vision model describes each person
 * it sees, and code scores each person meant: their own hair, eyes, clothes and action (held), another person's (crossed: a picture that mixes people's traits),
 * whether a grown person looks grown, and whether the picture has the right number of people. Modes: `flat` (one prompt for the picture), `regions` (a part of the picture per person), `faces` (parts plus each person's face from a reference portrait
 * drawn first; needs the provider's identity setting and its models). The same seed is used for a case and repeat in every mode. Runs only when asked:
 *
 *   BENCH_LIVE=1 BENCH_LABEL=pictures npx vitest run tests/benchmark/pictures.spec.ts
 *
 * Choices (environment): BENCH_COMFYUI_LIB (the provider's built lib/index.js), BENCH_COMFYUI_URL, BENCH_IMAGE_MODEL, BENCH_IMAGE_STYLE (anime or photo), BENCH_IMAGE_SIZE, BENCH_IMAGE_STEPS, BENCH_IDENTITY_WEIGHT, BENCH_IDENTITY_METHOD,
 * BENCH_PICTURE_MODES, BENCH_CASES, BENCH_REPEAT, BENCH_VISION_URL, BENCH_VISION_MODEL, BENCH_OUT. The server is asked to free its memory at the end.
 */
const live = process.env['BENCH_LIVE'] !== undefined
const env = (name: string, fallback: string): string => process.env[name] ?? fallback
const label = env('BENCH_LABEL', 'pictures')
const repeat = Number(env('BENCH_REPEAT', '1'))
const out = env('BENCH_OUT', join(import.meta.dirname, '..', '..', '..', '..', 'eval', 'results'))
const comfy = env('BENCH_COMFYUI_URL', 'http://127.0.0.1:7822')
const modes = env('BENCH_PICTURE_MODES', 'flat,regions').split(',') as Mode[]
const chosen = env('BENCH_CASES', '').split(',').filter(id => id !== '')
const cases = PICTURE_CASES.filter(made => chosen.length === 0 || chosen.includes(made.id))
const vision = { url: env('BENCH_VISION_URL', 'http://localhost:8081/v1'), model: env('BENCH_VISION_MODEL', 'qwen4-35b-a3b-heretic') }
const pictures = join(out, `pictures-${label}`)

type Mode = 'flat' | 'regions' | 'faces'
interface Row { id: string; mode: Mode; run: number; seed: number; file: string; ms: number; answers: { key: string; kind: string; truth: boolean; said: boolean | undefined }[]; seen?: DescribedPerson[] }
const rows: Row[] = []

async function service(mode: Mode): Promise<ImageGenerationService> {
  const lib = await import(pathToFileURL(env('BENCH_COMFYUI_LIB', join(process.env['HOME'] ?? '', 'workspace/dsh-ai-providers/packages/dsh-ai-comfyui/lib/index.js'))).href) as {
    ComfyUiClient: new (deps: unknown) => unknown
    resolveConnection: (config: unknown, id: string) => unknown
    ComfyUiImageService: new (deps: unknown) => ImageGenerationService
  }
  const field = <T>(value: T) => ({ get: () => value })
  const config = {
    connections: field([{ id: 'comfyui', name: 'ComfyUI', baseUrl: comfy, apiKeyRef: '' }]), imageConnection: field('comfyui'), imageModel: field(env('BENCH_IMAGE_MODEL', 'SDXL/Hassaku-XL-Illustrious.safetensors')),
    imageWorkflow: field('auto'), imageWorkflowFile: field(''), imageSize: field(env('BENCH_IMAGE_SIZE', '1216x832')), imageParams: field({}), freeAfter: field('never'), timeoutMs: field(600_000), pollMs: field(500),
    identity: field(mode === 'faces' ? 'pulid' : 'off'), identityWeight: field(Number(env('BENCH_IDENTITY_WEIGHT', '0.4'))), identityMethod: field(env('BENCH_IDENTITY_METHOD', 'style')), identityDevice: field('CUDA'),
  }
  const client = new lib.ComfyUiClient({ connection: () => lib.resolveConnection(config, 'comfyui'), credentials: () => undefined })
  const made = new lib.ComfyUiImageService({ config, client: () => client })
  if (mode !== 'flat') return made
  // the same service, said to draw no parts, so that the two modes differ only in that
  return new Proxy(made, { get: (target, key, receiver) => (key === 'capabilities' ? (): ImageCapabilities => { const { regions: _regions, identity: _identity, ...rest } = target.capabilities() as ImageCapabilities & { regions?: number; identity?: boolean }; return rest } : Reflect.get(target, key, receiver)) })
}

const STYLES = {
  anime: { quality: 'masterpiece, best quality, very aesthetic', style: 'anime coloring', negative: 'lowres, bad anatomy, text, watermark, child, loli' },
  photo: { quality: 'best quality, high detail, sharp focus', style: 'photo, photorealistic, natural lighting', negative: 'lowres, bad anatomy, text, watermark, child, anime, cartoon, drawing, painting' },
}
const look = env('BENCH_IMAGE_STYLE', 'anime')
if (!(look in STYLES)) throw new Error(`BENCH_IMAGE_STYLE must be one of ${Object.keys(STYLES).join(', ')}`)
const direction = { ...ART_DIRECTION_DEFAULTS, promptStyle: 'tags' as const, ...STYLES[look as keyof typeof STYLES], steps: Number(env('BENCH_IMAGE_STEPS', '28')) }

function subjects(made: PictureCase) {
  return made.people.map((who, index) => ({
    kind: 'character' as const, localId: index + 1, name: who.key,
    identity: { subjectKind: 'character' as const, subjectId: index + 1, description: '', tags: who.traits, negativeTags: [], version: 1, updatedAt: '' },
    transient: who.transient, attire: [who.attire], person: { gender: who.gender, age: who.age },
  }))
}

async function portrait(images: ImageGenerationService, made: PictureCase, index: number, seed: number, root: string, trace: Trace): Promise<Blob> {
  const [subject] = subjects({ ...made, people: [made.people[index]!] })
  const file = await generateTransientImage(images, { root, timelineNode: `portrait-${made.id}-${index}`, turn: 0, serial: 1, scene: 'portrait, upper body, looking at viewer, simple background', subjects: [subject!], direction, seed })
  trace.state('portrait', { person: made.people[index]!.key, file })
  return new Blob([readFileSync(file)], { type: 'image/png' })
}

async function judge(file: string, trace: Trace): Promise<DescribedPerson[]> {
  const person = { type: 'object', additionalProperties: false, required: ['gender', 'hair', 'eyes', 'clothes', 'doing', 'adult'], properties: {
    gender: { type: 'string' }, hair: { type: 'string' }, eyes: { type: 'string' }, clothes: { type: 'string' }, doing: { type: 'string' }, adult: { type: 'boolean' },
  } }
  const schema = { type: 'object', additionalProperties: false, required: ['people'], properties: { people: { type: 'array', items: person } } }
  const body = {
    model: vision.model, temperature: 0, ...thinkingFields('off'), max_tokens: 1200,
    response_format: { type: 'json_schema', json_schema: { name: 'people', strict: true, schema } },
    messages: [{ role: 'user', content: [
      { type: 'text', text: 'List every person in the picture from left to right. For each, say only what the picture shows: gender, hair colour and length, eye colour (or "unseen"), the main clothes they wear, what they are doing with their hands and body, and whether they look like a grown adult. Do not guess from the setting.' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${readFileSync(file).toString('base64')}` } },
    ] }],
  }
  trace.event('request', { body: { ...body, messages: [{ role: 'user', content: [body.messages[0]!.content[0]!, { type: 'image_url', image_url: { url: file } }] }] } })
  for (let attempt = 1; ; attempt += 1) {
    const began = Date.now()
    const response = await fetch(`${vision.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer dummy' }, body: JSON.stringify(body) })
    const text = await response.text()
    trace.event('response', { status: response.status, text, ms: Date.now() - began })
    // The model server cools a model down after a failed load (the picture service shares its GPUs), so a 503 is waited out a few times.
    if (response.status === 503 && attempt < 6) { await new Promise(resolve => setTimeout(resolve, 30_000)); continue }
    if (!response.ok) throw new Error(`the vision model answered ${response.status}: ${text.slice(0, 300)}`)
    const content = (JSON.parse(text) as { choices: { message: { content: string } }[] }).choices[0]!.message.content
    return (JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)) as { people: DescribedPerson[] }).people
  }
}

function summarise(): Record<string, unknown> {
  const score = (selected: Row[]) => {
    const answers = selected.flatMap(row => row.answers)
    const share = (kind: string) => { const of = answers.filter(answer => answer.kind === kind); return of.length === 0 ? undefined : `${of.filter(answer => answer.said === answer.truth).length}/${of.length}` }
    return { pictures: selected.length, count: share('count'), held: share('held'), crossed: share('crossed'), grown: share('grown'), clean: `${selected.filter(row => row.answers.every(answer => answer.said === answer.truth)).length}/${selected.length}` }
  }
  return {
    label, vision: vision.model, style: look, identity: modes.includes('faces') ? `${env('BENCH_IDENTITY_METHOD', 'style')} ${env('BENCH_IDENTITY_WEIGHT', '0.4')}` : undefined, image: env('BENCH_IMAGE_MODEL', 'SDXL/Hassaku-XL-Illustrious.safetensors'),
    byMode: Object.fromEntries(modes.map(mode => [mode, score(rows.filter(row => row.mode === mode))])),
    byCase: Object.fromEntries(cases.map(made => [made.id, Object.fromEntries(modes.map(mode => [mode, score(rows.filter(row => row.id === made.id && row.mode === mode))]))])),
    wrong: rows.flatMap(row => row.answers.filter(answer => answer.said !== answer.truth).map(answer => `${row.mode} ${row.id}#${row.run} ${answer.key}: said ${String(answer.said)}`)),
  }
}

afterAll(async () => {
  if (!live) return
  await fetch(`${comfy}/free`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }).catch(() => undefined)
  if (rows.length === 0) return
  const file = join(out, `pictures-${label}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ summary: summarise(), rows }, null, 1)}\n`)
  console.log(`benchmark results: ${file}\n${JSON.stringify(summarise(), null, 1)}`)
})

describe('the picture cases', () => {
  it('ask about each person both what they have and what another person has', () => {
    expect(new Set(PICTURE_CASES.map(made => made.id)).size).toBe(PICTURE_CASES.length)
    for (const made of PICTURE_CASES) {
      const exact = made.people.map((who): DescribedPerson => ({ gender: who.gender, hair: `${who.hair} hair`, eyes: who.traits.find(trait => trait.endsWith(' eyes')) ?? 'unseen', clothes: who.attire, doing: who.transient, adult: true }))
      const answers = scorePicture(made, [...exact].reverse())
      expect(new Set(answers.map(answer => answer.key)).size).toBe(answers.length)
      expect(answers.every(answer => answer.said === answer.truth), `${made.id}: a picture that shows each person as meant is clean`).toBe(true)
      if (made.people.length > 1) {
        const swapped = exact.map((who, index) => ({ ...who, doing: exact[(index + 1) % exact.length]!.doing }))
        expect(scorePicture(made, swapped).some(answer => answer.kind === 'crossed' && answer.said), `${made.id}: swapped actions are found`).toBe(true)
      }
    }
  })
})

describe.skipIf(!live)(`the picture benchmark, live (${label})`, () => {
  for (const made of cases) {
    for (let run = 1; run <= repeat; run += 1) {
      for (const mode of modes) {
        it(`${mode} ${made.id}${repeat > 1 ? ` #${run}` : ''}`, async () => {
          const seed = 1000 * run + PICTURE_CASES.indexOf(made)
          const trace = openTrace(traceFolder(out, label), `${made.id}-${mode}-${run}`, { id: `${made.id}/${mode}`, label, run, options: { vision, seed, direction } })
          const images = await service(mode)
          const root = join(pictures, mode)
          const references = mode === 'faces' ? await Promise.all(made.people.map(async (_, index) => ({ data: await portrait(await service('flat'), made, index, seed + 7, join(pictures, 'portraits', String(run)), trace), subject: index }))) : undefined
          const began = Date.now()
          const file = await generateTransientImage(images, { root, timelineNode: `${made.id}-r${run}`, turn: 1, serial: 1, scene: made.scene, subjects: subjects(made), place: { name: made.place.name, description: '', tags: made.place.tags }, direction: { ...direction, setting: made.setting }, seed, ...(references === undefined ? {} : { references }) })
          const ms = Date.now() - began
          trace.state('picture', { file, metadata: await readImageMetadata(file) })
          const seen = await judge(file, trace)
          trace.state('described', { people: seen })
          const answers = scorePicture(made, seen)
          for (const answer of answers) trace.expect(answer.key, answer.said === answer.truth, { said: answer.said })
          rows.push({ id: made.id, mode, run, seed, file, ms, answers, seen })
        }, 1_200_000)
      }
    }
  }
})
