import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CRITERIA, make, pairTurns, score, seeded } from './pairwise.mjs'

const run = (text) => ({ results: [{ row: 'r', turns: [{ say: 'Hello', segments: [{ type: 'narration', text }, { type: 'utterance', name: 'Ann', character: 'ann', text: `${text} words` }] }] }] })

test('pairs the same turns of two runs and leaves out turns whose player lines differ', () => {
  const a = run('one'); const b = run('two')
  assert.equal(pairTurns(a, b).length, 1)
  b.results[0].turns[0].say = 'Other'
  assert.equal(pairTurns(a, b).length, 0)
})

test('matches repeated rows by run number', () => {
  const a = { results: [{ ...run('one').results[0], run: 1 }, { ...run('two').results[0], run: 2 }] }
  const b = { results: [{ ...run('first').results[0], run: 1 }, { ...run('second').results[0], run: 2 }] }
  const pairs = pairTurns(a, b)
  assert.deepEqual(pairs.map(pair => [pair.a[0].text, pair.b[0].text]), [['one', 'first'], ['two', 'second']])
})

test('hides which run each text came from, and the key undoes the hiding', () => {
  const made = make(run('alpha'), run('beta'), { seed: 3 })
  assert.equal(made.key.length, 1)
  assert.ok(!made.sheet.includes('swapped'))
  const item = made.key[0]
  const firstIsA = made.sheet.indexOf('alpha') < made.sheet.indexOf('beta')
  assert.equal(firstIsA, !item.swapped)
})

test('masks speaker names when asked', () => {
  const made = make(run('alpha'), run('beta'), { mask: true })
  assert.ok(!made.sheet.includes('Ann:'))
  assert.ok(made.sheet.includes('SPEAKER:'))
})

test('tallies the choices per criterion against the key', () => {
  const key = [{ id: 1, swapped: false }, { id: 2, swapped: true }]
  const choices = { 1: Object.fromEntries(CRITERIA.map(([id]) => [id, 'X'])), 2: Object.fromEntries(CRITERIA.map(([id]) => [id, 'X'])) }
  choices[2].voice = '='
  choices[1].agency = ''
  const tally = score(key, choices)
  assert.deepEqual(tally.voice, { a: 1, b: 0, tie: 1, blank: 0 })
  assert.deepEqual(tally.choice, { a: 1, b: 1, tie: 0, blank: 0 })
  assert.deepEqual(tally.agency, { a: 0, b: 1, tie: 0, blank: 1 })
  assert.throws(() => score(key, { 1: { voice: 'Z' } }), /write X, Y or =/)
})

test('a seed gives the same sheet again', () => {
  const one = make(run('alpha'), run('beta'), { seed: 5 }).key
  const two = make(run('alpha'), run('beta'), { seed: 5 }).key
  assert.deepEqual(one, two)
  assert.equal(typeof seeded(1)(), 'number')
})

test('can review only later turns or the turns after the first successful fold', () => {
  const report = (fold) => ({ results: [{ row: 'r', compactions: fold === undefined ? [] : [{ turn: fold, succeeded: true }], turns: [1, 2, 3, 4].map(turn => ({ say: `Turn ${turn}`, segments: [{ type: 'narration', text: String(turn) }] })) }] })
  assert.deepEqual(pairTurns(report(), report(), undefined, 3).map(item => item.turn), [3, 4])
  assert.deepEqual(pairTurns(report(2), report(), undefined, 1, true).map(item => item.turn), [3, 4])
  assert.deepEqual(pairTurns(report(), report(), undefined, 1, true), [])
})
