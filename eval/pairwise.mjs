// Blinded pairwise review of recorded turns, for a person to judge what a model cannot judge for itself: voice, plausible choice, subtext, agency, restraint.
// `make` pairs the same turns of two result files (rows-*.json), hides which file each text came from, and writes a sheet to fill in; `score` reads the sheet and tallies wins per criterion.
//
//   node eval/pairwise.mjs make <rows-a.json> <rows-b.json> [--row id] [--from-turn n] [--after-fold] [--out dir] [--seed n] [--mask-names]
//   node eval/pairwise.mjs score <dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const CRITERIA = [
  ['voice', 'Which turn has characters that sound distinct from each other, and from a narrator?'],
  ['choice', 'Which turn has characters choose what they would plausibly choose from what they know, not the most cooperative thing?'],
  ['resistance', 'Which turn lets a character refuse, hesitate or want something else, where the moment allows it?'],
  ['initiative', 'Which turn has a character do something unprompted that moves the scene?'],
  ['subtext', 'Which turn leaves what is felt but not said unsaid, instead of explaining it?'],
  ['agency', 'Which turn leaves the player\'s character free: no words, thoughts or choices written for it?'],
  ['restraint', 'Which narration says less around the spoken lines and trusts them more?'],
]

/** A small seeded generator, so that a sheet can be made again and the key matches. */
export function seeded(seed) {
  let state = seed >>> 0 || 1
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
}

const textOf = (segments, mask) => segments.map((segment) => {
  if (segment.type === 'image') return ''
  if (segment.type === 'utterance') return `${mask ? 'SPEAKER' : segment.name}: "${segment.text}"`
  return segment.text
}).filter((line) => line !== '').join('\n')

/** The turns of two runs, matched by row and position. A turn that either run lacks is left out. */
export function pairTurns(a, b, only, fromTurn = 1, afterFold = false) {
  const pairs = []
  for (const left of a.results) {
    if (only !== undefined && left.row !== only) continue
    const right = b.results.find((candidate) => candidate.row === left.row && (left.run === undefined || candidate.run === left.run))
    if (right === undefined) continue
    const folds = [...(left.compactions ?? []), ...(right.compactions ?? [])].filter(entry => entry.succeeded && typeof entry.turn === 'number').map(entry => entry.turn)
    const first = afterFold ? Math.max(fromTurn, (folds.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...folds) + 1)) : fromTurn
    const count = Math.min(left.turns.length, right.turns.length)
    for (let index = 0; index < count; index += 1) {
      if (index + 1 < first) continue
      if (left.turns[index].say !== right.turns[index].say) continue
      pairs.push({ row: left.row, turn: index + 1, say: left.turns[index].say, a: left.turns[index].segments ?? [], b: right.turns[index].segments ?? [] })
    }
  }
  return pairs
}

export function make(a, b, { only, seed = 1, mask = false, fromTurn = 1, afterFold = false } = {}) {
  const random = seeded(seed)
  const items = pairTurns(a, b, only, fromTurn, afterFold).map((pair, index) => {
    const swap = random() < 0.5
    const first = swap ? pair.b : pair.a
    const second = swap ? pair.a : pair.b
    return { id: index + 1, row: pair.row, turn: pair.turn, say: pair.say, first: textOf(first, mask), second: textOf(second, mask), swapped: swap }
  })
  const sheet = items.map((item) => [
    `## Item ${item.id}`,
    `The player wrote: ${item.say}`,
    '', '### X', item.first, '', '### Y', item.second, '',
    ...CRITERIA.map(([id, question]) => `- ${id}: ${question}  (write X, Y or =)`),
    '',
  ].join('\n')).join('\n')
  const blank = Object.fromEntries(items.map((item) => [item.id, Object.fromEntries(CRITERIA.map(([id]) => [id, '']))]))
  return { sheet, key: items.map(({ id, row, turn, swapped }) => ({ id, row, turn, swapped })), blank }
}

/** Wins for the first file and for the second, per criterion, from the choices of the person (X, Y or =) and the key. */
export function score(key, choices) {
  const tally = Object.fromEntries(CRITERIA.map(([id]) => [id, { a: 0, b: 0, tie: 0, blank: 0 }]))
  for (const item of key) {
    for (const [id] of CRITERIA) {
      const said = String(choices[item.id]?.[id] ?? '').trim().toUpperCase()
      if (said === '') { tally[id].blank += 1; continue }
      if (said === '=') { tally[id].tie += 1; continue }
      if (said !== 'X' && said !== 'Y') throw new Error(`item ${item.id}, ${id}: write X, Y or =, not "${said}"`)
      const pickedFirst = said === 'X'
      const fileA = pickedFirst !== item.swapped
      tally[id][fileA ? 'a' : 'b'] += 1
    }
  }
  return tally
}

function main(argv) {
  const [command, ...rest] = argv
  const flag = (name) => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1] }
  if (command === 'make') {
    const [fileA, fileB] = rest
    if (fileA === undefined || fileB === undefined) throw new Error('give two result files')
    const out = resolve(flag('--out') ?? 'pairwise')
    const made = make(JSON.parse(readFileSync(fileA, 'utf8')), JSON.parse(readFileSync(fileB, 'utf8')), { only: flag('--row'), seed: Number(flag('--seed') ?? 1), mask: rest.includes('--mask-names'), fromTurn: Number(flag('--from-turn') ?? 1), afterFold: rest.includes('--after-fold') })
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'sheet.md'), made.sheet)
    writeFileSync(join(out, 'choices.json'), `${JSON.stringify(made.blank, null, 2)}\n`)
    writeFileSync(join(out, 'key.json'), `${JSON.stringify({ a: fileA, b: fileB, items: made.key }, null, 2)}\n`)
    console.log(`${made.key.length} items; read ${join(out, 'sheet.md')} and fill in ${join(out, 'choices.json')} (X, Y or =), then run: node eval/pairwise.mjs score ${out}`)
  } else if (command === 'score') {
    const dir = resolve(rest[0] ?? '')
    const { a, b, items } = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8'))
    const tally = score(items, JSON.parse(readFileSync(join(dir, 'choices.json'), 'utf8')))
    console.log(`first file (A): ${a}\nsecond file (B): ${b}`)
    for (const [id, counts] of Object.entries(tally)) console.log(`${id.padEnd(11)} A ${counts.a}  B ${counts.b}  tie ${counts.tie}  blank ${counts.blank}`)
  } else throw new Error('usage: pairwise.mjs make <a> <b> [--row id] [--from-turn n] [--after-fold] [--out dir] [--seed n] [--mask-names] | score <dir>')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === new URL(import.meta.url).pathname) main(process.argv.slice(2))
