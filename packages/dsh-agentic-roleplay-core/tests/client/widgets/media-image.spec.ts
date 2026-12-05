import { describe, expect, it } from 'vitest'
import { imageSummary, type MediaImageLabels } from '../../../src/client/widgets/media-image/summary.ts'

const labels: MediaImageLabels = { description: 'Description', prompt: 'Prompt', negative: 'Negative prompt', seed: 'seed', steps: 'steps', subjects: 'Subjects', reusable: 'Reusable', uploaded: 'Uploaded', dialog: 'Picture', close: 'Close' }

describe('the summary of a picture', () => {
  it('says what it was made with, so that it can be made again', () => {
    const summary = imageSummary({ path: 'scenes/turn-n2-01.png', purpose: 'transient', origin: 'generated', reusable: false, createdAt: 'now', prompt: 'harbour, rain', negativePrompt: 'text', size: '1216x832', seed: 42, steps: 8, tags: [], subjects: [] }, labels)
    expect(summary.split('\n\n')).toEqual(['Prompt: harbour, rain', 'Negative prompt: text', '1216x832 · seed 42 · steps 8'])
  })

  it('lists the part of the picture each person was drawn in, with its own prompt', () => {
    const summary = imageSummary({ path: 'a.png', purpose: 'transient', origin: 'generated', reusable: false, createdAt: 'now', prompt: '2girls', regions: [{ prompt: '1girl, red hair', x: 0, y: 0, width: 0.6, height: 1 }, { prompt: '1girl, black hair', x: 0.4, y: 0, width: 0.6, height: 1 }], tags: [], subjects: [] }, labels)
    expect(summary).toBe('Prompt: 2girls\n0–60%: 1girl, red hair\n40–100%: 1girl, black hair')
  })

  it('leaves the line out for a picture from before these were recorded', () => {
    expect(imageSummary({ path: 'a.png', purpose: 'reference', origin: 'generated', reusable: true, createdAt: 'now', prompt: 'p', tags: [], subjects: [] }, labels)).toBe('Reusable\n\nPrompt: p')
  })
})
