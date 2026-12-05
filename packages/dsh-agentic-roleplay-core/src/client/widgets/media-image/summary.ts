import type { GalleryImage } from '../../../shared/gallery.ts'

export interface MediaImageLabels {
  description: string
  prompt: string
  negative: string
  /** Labels of the size, seed and steps line. */
  seed: string
  steps: string
  subjects: string
  /** Shown when the image may be used again in a later scene, and when the person brought it. */
  reusable: string
  uploaded: string
  /** Accessible name of the full-size view. */
  dialog: string
  close: string
}

const MAX_PROMPT = 360

function renderLine(details: GalleryImage, labels: MediaImageLabels): string | undefined {
  const parts = [details.size, details.seed === undefined ? undefined : `${labels.seed} ${details.seed}`, details.steps === undefined ? undefined : `${labels.steps} ${details.steps}`].filter(part => part !== undefined)
  return parts.length === 0 ? undefined : parts.join(' · ')
}

/** What the tooltip of an image says: what it shows, who is in it, and the prompt it was made from. */
export function imageSummary(details: GalleryImage | undefined, labels: MediaImageLabels): string {
  if (details === undefined || details.unreadable === true) return ''
  const prompt = details.prompt === undefined ? undefined : details.prompt.length > MAX_PROMPT ? `${details.prompt.slice(0, MAX_PROMPT)}…` : details.prompt
  const flags = [details.origin === 'uploaded' ? labels.uploaded : undefined, details.reusable ? labels.reusable : undefined].filter(flag => flag !== undefined).join(' · ')
  return [
    flags === '' ? undefined : flags,
    details.description === undefined ? undefined : `${labels.description}: ${details.description}`,
    details.subjects.length === 0 ? undefined : `${labels.subjects}: ${details.subjects.map(subject => subject.name).join(', ')}`,
    prompt === undefined ? undefined : [`${labels.prompt}: ${prompt}`, ...(details.regions ?? []).map(region => `${Math.round(region.x * 100)}–${Math.round((region.x + region.width) * 100)}%: ${region.prompt}`)].join('\n'),
    details.negativePrompt === undefined ? undefined : `${labels.negative}: ${details.negativePrompt}`,
    renderLine(details, labels),
  ].filter(part => part !== undefined).join('\n\n')
}
