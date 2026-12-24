// Prepare pre/post evidence from one natural DSH loan capture.
import { readFileSync, writeFileSync } from 'node:fs'

const [capturePath, output, ...followupPaths] = process.argv.slice(2)
if (!capturePath || !output) throw new Error('Usage: node eval/keeper-history-replay.mjs <live capture> <replay capture> [follow-up captures...]')
const source = JSON.parse(readFileSync(capturePath, 'utf8')).fixtures
const later = source.find(fixture => fixture.fixture === (process.env.BENCH_KEEPER_HISTORY_LATER ?? 'history-later-ruling'))
const first = source.find(fixture => fixture.fixture === (process.env.BENCH_KEEPER_HISTORY_FROM ?? 'history-return')) ?? later?.seededLoan
if (!first?.records?.length || !later?.records?.length) throw new Error('Both return and follow-up turns must have sealed records')
if (first.turn + 1 !== later.turn) throw new Error('The follow-up must be the next captured turn')
const prefix = process.env.BENCH_KEEPER_HISTORY_PREFIX ?? 'notebook'
const naturalHandoffs = process.env.BENCH_KEEPER_HISTORY_NATURAL_ACTION === '1'
function through(label, turns) {
  const current = turns.at(-1) ?? first
  const laterRulings = turns.flatMap(turn => turn.visibleRulings ?? [])
  const covered = turns.every(turn => {
    const spoken = turn.segments.filter(segment => segment.type === 'utterance')
    const matched = turn.visibleRulings ?? []
    return spoken.length === matched.length &&
      spoken.every(segment => matched.some(ruling => ruling.speaker === segment.character && ruling.text === segment.text))
  })
  return { ...first, fixture: `${prefix}-${label}`, naturalHandoffs, currentTurn: current.turn,
    laterRulingsThrough: covered ? current.turn : undefined, laterRulings,
    ...(current === first ? {} : { followup: { input: current.input, segments: current.segments, records: current.records,
      sealedTransfers: current.sealedTransfers, holdingAudit: current.holdingAudit } }) }
}
const fixtures = [through('before', []), through('after', [later])]
const followups = [later]
for (const [index, path] of followupPaths.entries()) {
  const candidates = JSON.parse(readFileSync(path, 'utf8')).fixtures
  const target = process.env.BENCH_KEEPER_HISTORY_END
  const turn = candidates.length === 1 ? candidates[0] : candidates.find(fixture => fixture.fixture === (target ?? 'history-end-loan'))
  if (!turn?.records?.length || turn.turn !== followups.at(-1).turn + 1) throw new Error('Follow-up captures must be consecutive and sealed')
  followups.push(turn)
  fixtures.push(through(index + 1 === followupPaths.length ? 'end' : `followup-${index + 1}`, followups))
}
writeFileSync(output, JSON.stringify({ fixtures }, null, 2))
