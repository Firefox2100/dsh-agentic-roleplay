import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareReports } from './ablation.mjs'

const run = (row, score, seconds, helperCount, fold = false) => ({
  row, run: 1, data: `data-${row}`, seconds: seconds * 2,
  verdicts: [{ held: score, expectation: { type: 'x' }, where: 'turn 1' }],
  turns: [{ say: 'one', seconds, segments: [], continuity: { beliefs: 1, relationships: 1, openThreads: 1, threads: 1, digest: 'a' } }],
  helpers: { count: helperCount, failed: 0, refusals: 0, ms: helperCount * 10, byRole: {} },
  compactions: fold ? [{ turn: 1, succeeded: true, shadowedTokens: 100 }] : [],
})

test('compares matching row runs across quality, latency, helpers and folds', () => {
  const report = compareReports(
    { summary: { label: 'base' }, results: [run('a', true, 10, 2), run('b', false, 20, 1)] },
    { summary: { label: 'changed' }, results: [run('a', true, 8, 1, true), run('b', true, 18, 1)] },
  )
  assert.equal(report.matched, 2)
  assert.deepEqual(report.totals.delta, { quality: 0.5, medianTurnSeconds: -2, wallSeconds: -8, helperCount: -1, helperMs: -10 })
  assert.deepEqual(report.totals.variant.compactions, { succeeded: 1, failed: 0, shadowedTokens: 100 })
  assert.equal(report.rows[0].row, 'a')
})

test('refuses to compare a row whose benchmark inputs changed', () => {
  const before = run('a', true, 1, 0)
  const after = { ...run('a', true, 1, 0), data: 'different' }
  assert.throws(() => compareReports({ results: [before] }, { results: [after] }), /benchmark data changed/)
})
