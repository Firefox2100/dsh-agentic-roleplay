import type { PromptStyle } from '../../shared/art-direction.ts'

/** One subject of a picture as the compiler sees it: its stable look and how it looks now. */
export interface CompiledSubject {
  kind: 'character' | 'location' | 'item'
  name: string
  description: string
  tags: readonly string[]
  /** A person's clothes in this picture, apart from its tags: kept as long as what tells people apart, since they place a person in the story's period. */
  attire?: readonly string[]
  /** What differs in this picture; empty for a reference. */
  transient?: string
  /** A person's gender and apparent age as the story records them, in its own words. */
  gender?: string
  age?: string
}

/** Where a scene happens, drawn behind its people. */
export interface PictureBackground { name: string; description: string; tags: readonly string[] }

export interface PictureParts {
  purpose: 'reference' | 'scene'
  quality: string
  style: string
  /** The period, place and culture the picture belongs to. */
  setting?: string
  /** The established moment of a scene; empty for a reference. */
  scene?: string
  subjects: readonly CompiledSubject[]
  /** The place behind the subjects of a scene, when none of them is a place. */
  place?: PictureBackground
  /** Framing and composition of this one picture. */
  composition?: string
  /** What the picture must not show, from the subjects and the art direction. */
  avoided: readonly string[]
}

export interface CompileOptions {
  style: PromptStyle
  /** Most tokens the prompt's tag list may hold, estimated; 0 = no limit. Natural sentences are never cut. */
  tokens: number
  /** The most parts the service can draw with prompts of their own; 0 or absent = one prompt for the whole picture. */
  regions?: number
}

/** A part of the picture with one person in it, as fractions of the picture from its top left; `subject` is the person's place in `PictureParts.subjects`. */
export interface CompiledRegion { prompt: string; subject: number; x: number; y: number; width: number; height: number }

export interface CompiledPrompt { prompt: string; negative: string; regions?: CompiledRegion[] }

/** How far neighbouring parts reach into each other, so that people who touch or face each other are drawn together. */
const REGION_OVERLAP = 0.1

const FULL_WIDTH: Record<string, string> = { '，': ',', '、': ',', '；': ',', '：': ':', '（': '(', '）': ')', '【': '[', '】': ']', '｛': '{', '｝': '}', '《': '<', '》': '>', '。': '.', '！': '!', '？': '?', '　': ' ' }
const OPEN = '([{<'
const CLOSE = ')]}>'

/** Full-width punctuation to ASCII, runs of spaces to one. */
export function cleanText(text: string): string {
  return [...text].map(char => FULL_WIDTH[char] ?? char).join('').replace(/[ \t]+/g, ' ').trim()
}

/** Splits a tag list at commas and line breaks, leaving weights `(tag:1.2)` and LoRA tokens `<lora:name:0.8>` whole. */
export function splitTags(text: string): string[] {
  const tags: string[] = []
  let depth = 0
  let current = ''
  for (const char of cleanText(text)) {
    if (OPEN.includes(char)) depth += 1
    else if (CLOSE.includes(char)) depth = Math.max(0, depth - 1)
    const sentenceEnd = (char === ' ' && /[.!?]$/.test(current))
    if (depth === 0 && (char === ',' || char === '\n' || char === ';' || sentenceEnd)) { tags.push(current); current = ''; continue }
    current += char
  }
  tags.push(current)
  return tags.map(tag => {
    const trimmed = tag.trim()
    let end = trimmed.length
    while (end > 0 && (trimmed[end - 1] === '.' || trimmed[end - 1] === '。')) end -= 1
    return trimmed.slice(0, end).trim()
  }).filter(tag => tag !== '')
}

/** A tag compared without case, weight brackets or spacing: `(Red Hair:1.2)` repeats `red hair`. */
function tagKey(tag: string): string {
  if (tag.startsWith('<') && tag.endsWith('>')) return tag.toLowerCase()
  let start = 0
  let end = tag.length
  while (start < end && '([{'.includes(tag[start]!)) start += 1
  while (end > start && ')]}'.includes(tag[end - 1]!)) end -= 1
  return tag.slice(start, end).replace(/:[\d.]+$/, '').replace(/[_\s]+/g, ' ').trim().toLowerCase()
}

/** Keeps the first of each tag. */
export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  return tags.filter(tag => {
    const key = tagKey(tag)
    if (key === '' || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** An estimate of a CLIP text encoder's tokens: a word, a number or a punctuation mark is about one, a CJK character about one. */
export function estimateTokens(text: string): number {
  return (text.match(/[A-Za-z]+|\d+|[^\sA-Za-z\d]/gu) ?? []).length
}

const isLora = (tag: string): boolean => /^<lora:/i.test(tag)

/**
 * How late a tag is cut when the prompt is over its budget, highest last: the framing goes first, then the lesser details of the
 * setting and the place, then the lesser traits of the people, then the moment; what tells the people apart, how many there are,
 * the style and the quality words stay longest.
 */
const RANK = { framing: 1, detail: 2, trait: 3, moment: 4, core: 5, kept: 6 } as const
type Ranked = { tag: string; rank: number }

const ranked = (tags: readonly string[], rank: number, first = 0, firstRank = rank): Ranked[] =>
  tags.map((tag, index) => ({ tag, rank: isLora(tag) ? RANK.kept : index < first ? firstRank : rank }))

/** Keeps the first mention of each tag, then drops the lowest-ranked tags, the last written first, until the prompt fits. */
function fitTags(entries: readonly Ranked[], budget: number): string[] {
  const seen = new Set<string>()
  const kept = entries.filter(entry => {
    const key = tagKey(entry.tag)
    if (key === '' || seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (budget <= 0) return kept.map(entry => entry.tag)
  const cost = (): number => estimateTokens(kept.map(entry => entry.tag).join(', '))
  while (cost() > budget) {
    let at = -1
    kept.forEach((entry, index) => { if (entry.rank < RANK.kept && (at < 0 || entry.rank <= kept[at]!.rank)) at = index })
    if (at < 0) break
    kept.splice(at, 1)
  }
  return kept.map(entry => entry.tag)
}

const MALE = new Set(['male', 'man', 'boy', 'm', 'he', 'masculine'])
const FEMALE = new Set(['female', 'woman', 'girl', 'f', 'she', 'feminine'])

/** Whether a recorded gender, in English or Chinese, reads as a man or a woman; undefined when it says neither. */
export function genderClass(gender: string | undefined): 'boy' | 'girl' | undefined {
  const text = (gender ?? '').trim().toLowerCase()
  if (text === '') return undefined
  if (/^(男|少年)/u.test(text)) return 'boy'
  if (/^(女|少女)/u.test(text)) return 'girl'
  const word = text.split(/[^a-z]+/).find(part => part !== '') ?? ''
  return MALE.has(word) ? 'boy' : FEMALE.has(word) ? 'girl' : undefined
}

/** The people-count tags a tag model is trained on (`1boy`, `2girls`, `6+boys`), from the people of the picture whose gender is known. */
export function countTags(subjects: readonly CompiledSubject[]): string[] {
  const counts = { boy: 0, girl: 0 }
  for (const subject of subjects) {
    const kind = subject.kind === 'character' ? genderClass(subject.gender) : undefined
    if (kind !== undefined) counts[kind] += 1
  }
  return (['girl', 'boy'] as const).filter(kind => counts[kind] > 0).map(kind => (counts[kind] === 1 ? `1${kind}` : counts[kind] > 5 ? `6+${kind}s` : `${counts[kind]}${kind}s`))
}

/**
 * The age tag a tag model knows for a person's recorded age: models trained on tags draw "1girl" or "1boy" young unless told
 * otherwise, so a grown person is named as one. Nothing when the record has no number or the person is under twenty.
 */
export function ageTagOf(subject: Pick<CompiledSubject, 'age' | 'gender'>): string | undefined {
  const years = /\d{1,3}/.exec(subject.age ?? '')
  if (years === null) return undefined
  const age = Number(years[0])
  const kind = genderClass(subject.gender)
  if (age < 20) return undefined
  if (age < 35) return 'adult'
  if (age < 60) return kind === 'boy' ? 'mature male' : kind === 'girl' ? 'mature female' : 'adult'
  return kind === 'boy' ? 'old man' : kind === 'girl' ? 'old woman' : 'elderly'
}

/** People drawn with their whole look in a tag list; a tag model cannot keep more apart, so the others get only their first trait. */
export const DETAILED_PEOPLE = 2
/** The traits of a person that tell them apart (their look lists them first), kept the longest. */
const DISTINGUISHING = 3

/** What a reference picture of one kind of subject is framed as, in words most image models know. */
const REFERENCE_FRAMING: Record<CompiledSubject['kind'], string[]> = {
  character: ['solo', 'full body', 'simple background'],
  location: ['scenery', 'no humans'],
  item: ['still life', 'simple background', 'no humans'],
}

const subjectTraits = (subject: CompiledSubject): string[] => (subject.tags.length > 0 ? [...subject.tags] : splitTags(subject.description))

/** The look of each subject, people beyond the detailed ones cut to their first trait. */
function looks(parts: PictureParts): Ranked[] {
  let people = 0
  return parts.subjects.flatMap(subject => {
    const traits = subjectTraits(subject)
    if (subject.kind !== 'character') return ranked(traits, RANK.trait, DISTINGUISHING, RANK.core)
    people += 1
    const age = ageTagOf(subject)
    const aged = (kept: string[]): string[] => [...(age === undefined ? [] : [age]), ...kept]
    const attire = [...(subject.attire ?? [])]
    return people > DETAILED_PEOPLE
      ? ranked([...aged(traits.slice(0, 1)), ...attire.slice(0, 1)], RANK.core)
      : [...ranked(aged(traits), RANK.trait, DISTINGUISHING + (age === undefined ? 0 : 1), RANK.core), ...ranked(attire, RANK.core)]
  })
}

const backgroundTags = (place: PictureBackground | undefined): string[] => (place === undefined ? [] : place.tags.length > 0 ? [...place.tags] : [place.name])

/** The look of a picture as ranked tags: quality, style, how many people, the setting, each subject, then the place behind them. */
function lookEntries(parts: PictureParts): Ranked[] {
  return [
    ...ranked(splitTags(parts.quality), RANK.kept), ...ranked(splitTags(parts.style), RANK.core), ...ranked(countTags(parts.subjects), RANK.core),
    ...ranked(splitTags(parts.setting ?? ''), RANK.detail, 2, RANK.core), ...looks(parts),
  ]
}

function tagEntries(parts: PictureParts): Ranked[] {
  const states = parts.subjects.flatMap(subject => ranked(splitTags(subject.transient ?? ''), RANK.moment))
  const framing = parts.purpose === 'reference' && parts.subjects[0] !== undefined ? REFERENCE_FRAMING[parts.subjects[0].kind] : []
  return [...lookEntries(parts), ...states, ...ranked(splitTags(parts.scene ?? ''), RANK.moment), ...ranked(backgroundTags(parts.place), RANK.detail, 2, RANK.moment), ...ranked(framing, RANK.moment), ...ranked(splitTags(parts.composition ?? ''), RANK.framing)]
}

function sentence(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean === '' || /[.!?。！？]$/u.test(clean) ? clean : `${clean}.`
}

/** A person's gender and apparent age in words, for a model that reads sentences. */
function personOf(subject: CompiledSubject): string {
  return subject.kind === 'character' ? [subject.gender, subject.age === undefined || subject.age === '' ? undefined : `age ${subject.age}`].filter(text => text !== undefined && text.trim() !== '').join(', ') : ''
}

function naturalLines(parts: PictureParts): string[] {
  const head = parts.purpose === 'reference'
    ? parts.subjects.map(subject => `Create a canonical reference image of the ${subject.kind} ${subject.name}.`)
    : [`Illustrate this established story moment: ${parts.scene ?? ''}`]
  const subjects = parts.subjects.map(subject => [
    parts.purpose === 'reference' ? [personOf(subject), subject.description].filter(text => text !== '').join(' ') : `${subject.kind} ${subject.name}${personOf(subject) === '' ? '' : ` (${personOf(subject)})`}: ${subject.description}`,
    subject.tags.length === 0 && (subject.attire ?? []).length === 0 ? '' : `Stable visual traits: ${[...subject.tags, ...(subject.attire ?? [])].join(', ')}.`,
    (subject.transient ?? '') === '' ? '' : `Current visible state: ${subject.transient ?? ''}`,
  ].filter(line => line !== '').join('\n'))
  const close = parts.purpose === 'reference'
    ? 'Show the subject clearly and neutrally. Do not add story events or temporary changes.'
    : 'Preserve every canonical identity. Depict only the stated subjects, state and action; do not invent story facts.'
  const place = parts.place === undefined ? '' : `Place: ${parts.place.name}. ${[sentence(parts.place.description), parts.place.tags.length === 0 ? '' : `Visual traits: ${parts.place.tags.join(', ')}.`].filter(text => text !== '').join(' ')}`.trim()
  return [parts.quality, parts.style, (parts.setting ?? '').trim() === '' ? '' : `Setting: ${sentence(parts.setting ?? '')}`, parts.composition ?? '', ...head, ...subjects, place, close].filter(line => line.trim() !== '')
}

/**
 * Puts a picture's prompt together for the kind of model that reads it: sentences for a model with a language encoder,
 * a tag list for one trained on tags (weights and LoRA tokens kept, repeats dropped, cut to the budget), or the tags of the look
 * followed by sentences for the moment. The negative is always a tag list.
 */
export function compilePrompt(parts: PictureParts, options: CompileOptions): CompiledPrompt {
  const wanted = new Set(parts.subjects.flatMap(subject => [...subject.tags, ...(subject.attire ?? [])].map(tagKey)))
  const negative = uniqueTags(parts.avoided.flatMap(splitTags)).filter(tag => !wanted.has(tagKey(tag))).join(', ')
  if (options.style === 'natural') return { prompt: naturalLines(parts).join('\n'), negative }
  const split = regionsOf(parts, options)
  if (split !== undefined) return { ...split, negative }
  if (options.style === 'tags') return { prompt: fitTags(tagEntries(parts), options.tokens).join(', '), negative }
  const framing = parts.purpose === 'reference' && parts.subjects[0] !== undefined ? REFERENCE_FRAMING[parts.subjects[0].kind] : []
  const look = fitTags([...lookEntries(parts), ...ranked(backgroundTags(parts.place), RANK.detail, 2, RANK.moment), ...ranked(framing, RANK.moment)], options.tokens)
  const moment = [
    parts.purpose === 'scene' ? sentence(cleanText(parts.scene ?? '')) : '',
    ...parts.subjects.map(subject => ((subject.transient ?? '').trim() === '' ? '' : `${subject.name}: ${sentence(cleanText(subject.transient ?? ''))}`)),
    sentence(cleanText(parts.composition ?? '')),
  ].filter(line => line !== '')
  return { prompt: [look.join(', '), ...moment].filter(line => line !== '').join('\n'), negative }
}

/** A person's own tags in a part of the picture: who they are, their look and clothes, then how they are now. */
function personEntries(subject: CompiledSubject): Ranked[] {
  const kind = genderClass(subject.gender)
  const age = ageTagOf(subject)
  return [
    ...ranked(kind === undefined ? [] : [`1${kind}`], RANK.kept), ...ranked(age === undefined ? [] : [age], RANK.core),
    ...ranked(subjectTraits(subject), RANK.trait, DISTINGUISHING, RANK.core), ...ranked([...(subject.attire ?? [])], RANK.core),
    ...ranked(splitTags(subject.transient ?? ''), RANK.moment),
  ]
}

/**
 * A scene of two or more people for a service that draws parts apart: each person in a part of their own, side by side in the order given, with their whole look
 * and moment, and the main prompt holding what the picture shares (style, how many people, the setting, the scene and the place). Every part has its own budget,
 * so no one is cut for another.
 */
function regionsOf(parts: PictureParts, options: CompileOptions): { prompt: string; regions: CompiledRegion[] } | undefined {
  const people = parts.subjects.flatMap((subject, index) => (subject.kind === 'character' ? [{ subject, index }] : []))
  if (parts.purpose !== 'scene' || people.length < 2 || people.length > (options.regions ?? 0)) return undefined
  const others: PictureParts = { ...parts, subjects: parts.subjects.filter(subject => subject.kind !== 'character') }
  const shared = [
    ...ranked(splitTags(parts.quality), RANK.kept), ...ranked(splitTags(parts.style), RANK.core), ...ranked(countTags(parts.subjects), RANK.kept),
    ...ranked(splitTags(parts.setting ?? ''), RANK.detail, 2, RANK.core), ...looks(others),
    ...others.subjects.flatMap(subject => ranked(splitTags(subject.transient ?? ''), RANK.moment)),
    ...ranked(splitTags(parts.scene ?? ''), RANK.moment), ...ranked(backgroundTags(parts.place), RANK.detail, 2, RANK.moment), ...ranked(splitTags(parts.composition ?? ''), RANK.framing),
  ]
  const share = 1 / people.length
  const width = Math.min(1, share + REGION_OVERLAP)
  const regions = people.map(({ subject, index }, place) => {
    const x = Math.min(1 - width, Math.max(0, place * share - REGION_OVERLAP / 2))
    return { prompt: fitTags(personEntries(subject), options.tokens).join(', '), subject: index, x: Math.round(x * 100) / 100, y: 0, width: Math.round(width * 100) / 100, height: 1 }
  })
  return { prompt: fitTags(shared, options.tokens).join(', '), regions }
}
