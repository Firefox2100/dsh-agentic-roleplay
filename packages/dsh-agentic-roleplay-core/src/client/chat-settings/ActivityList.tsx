import { useState } from 'react'
import type { ActivityEntry, ActivityFailure, RunDetail, RunRecall } from '../../shared/activity.ts'
import { addTokens, totalTokens, type TokenCount, type TurnUsage } from '../../shared/usage.ts'
import type { RequestStat } from '../../shared/diagnostics.ts'
import { loadRun } from './settings-api.ts'
import type { ChatSettingsLocaleKey } from './locales.ts'
import { sizes } from './TraceList.tsx'
import { PART_IDS } from './trace-locales.ts'
import css from './ChatSettingsView.module.css'

type Translate = (key: ChatSettingsLocaleKey, values?: Record<string, string | number>) => string

/** How many of the latest runs are listed. */
const SHOWN = 20

const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`

const count = (value: number): string => value.toLocaleString()

function failureText(t: Translate, failure: string | ActivityFailure): string {
  if (typeof failure === 'string') return failure
  switch (failure.key) {
    case 'cancelled': return t('failureCancelled')
    case 'timeout': return t('failureTimeout', { minutes: failure.minutes })
    case 'tokenLimit': return failure.limit === undefined
      ? t('failureModelTokenLimit', { tool: failure.tool })
      : t('failureTokenLimit', { limit: failure.limit, tool: failure.tool })
    case 'answeredInThinking': return t('failureAnsweredInThinking')
    case 'resultRefused': return t('failureResultRefused', { count: failure.count, reason: failure.reason })
    case 'callLimit': {
      const reason = t('failureCallLimit', { budget: failure.budget })
      return failure.tool === undefined || failure.outcome === undefined
        ? reason
        : t('failureCallLimitLast', { reason, tool: failure.tool, outcome: failure.outcome })
    }
    case 'agentFailed': return t('failureAgent', { message: failure.message })
    case 'noResult': return t('failureNoResult', { calls: failure.calls })
    case 'unexpected': return t('failureUnexpected', { message: failure.message })
  }
}
/** Fresh input plus output, and beside it what came from the service's cache, or that the service does not say. */
const tokenText = (t: Translate, tokens: TokenCount): string => {
  const notes = [...tokens.cached > 0 ? [t('usageCached', { count: count(tokens.cached) })] : [], ...(tokens.unreported ?? 0) > 0 ? [t('usageUnreported')] : [], ...(tokens.unknown ?? 0) > 0 ? [t('usageUnknown', { count: tokens.unknown ?? 0 })] : []]
  return `${count(tokens.input + tokens.output)}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
}

/** One request on one line: what its prompt held, whether the service said how much of it came from its cache, how long the model took to start, and a stop that was not the ordinary end. */
const requestText = (t: Translate, request: RequestStat): string => [
  ...request.prompt === undefined ? [] : [t('reqPrompt', { count: count(request.prompt) })],
  ...request.parts === undefined ? [] : [`(${sizes(t, 'tracePart_', PART_IDS, [...request.parts].sort((a, b) => b.tokens - a.tokens))})`],
  ...request.cached !== undefined ? [t('usageCached', { count: count(request.cached) })] : request.prompt === undefined ? [] : [t('usageUnreported')],
  ...request.waitMs === undefined ? [] : [t('reqWait', { time: seconds(request.waitMs) })],
  ...request.ms === undefined ? [] : [t('reqTook', { time: seconds(request.ms) })],
  ...request.stop === 'max-tokens' ? [t('reqCutOff')] : request.stop === 'error' ? [t('reqError')] : [],
].join(' · ')

export function BriefList({ t, brief }: { t: Translate; brief: ActivityEntry['brief'] }) {
  if (brief === undefined || brief.length === 0) return null
  return (
    <details data-testid="roleplay-brief">
      <summary>{t('briefCount', { count: brief.length })}</summary>
      <ol className={css.reasons}>{[...brief].sort((a, b) => b.tokens - a.tokens).map((part, index) => <li key={index}>{`${part.title === '' ? t('briefOpening') : part.title}: ${t('briefTokens', { count: count(part.tokens) })}`}</li>)}</ol>
    </details>
  )
}

function RequestList({ t, requests }: { t: Translate; requests: readonly RequestStat[] | undefined }) {
  if (requests === undefined || requests.length === 0) return null
  return (
    <details data-testid="roleplay-requests">
      <summary>{t('reqCount', { count: requests.length })}</summary>
      <ol className={css.reasons}>{requests.map((request, index) => <li key={index}>{`${request.step}: ${requestText(t, request)}`}</li>)}</ol>
    </details>
  )
}

/** What each turn used, newest first: the game master, its helpers, and the sum. */
export function UsageTable({ t, usage }: { t: Translate; usage: readonly TurnUsage[] }) {
  const shown = usage.slice(-SHOWN).reverse()
  return (
    <details className={css.activity} data-testid="roleplay-usage">
      <summary>{t('usageTitle')}</summary>
      <p className={css.description}>{t('usageHelp')}</p>
      {shown.length === 0
        ? <p className={css.description}>{t('usageEmpty')}</p>
        : (
          <table className={css.table}>
            <thead><tr><th>{t('usageTurn')}</th><th>{t('usageMaster')}</th><th>{t('usageHelpers')}</th><th>{t('usageMasterTime')}</th><th>{t('usageRuns')}</th><th>{t('usageTotal')}</th></tr></thead>
            <tbody>
              {shown.map(entry => (
                <tr key={entry.turn}>
                  <td>{entry.turn}</td>
                  <td>{tokenText(t, entry.master)}</td>
                  <td>{tokenText(t, entry.helpers)}</td>
                  <td>{entry.masterMs === undefined ? '' : seconds(entry.masterMs)}</td>
                  <td>{entry.runs}</td>
                  <td>{count(totalTokens(addTokens(entry.master, entry.helpers)))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </details>
  )
}

/** What the story's helper agents did lately and how long it took, newest first, to see where a slow turn went or why a helper gave up. */
export function ActivityList({ t, session, entries, onRefresh }: { t: Translate; session: string; entries: readonly ActivityEntry[]; onRefresh: () => void }) {
  const shown = entries.slice(-SHOWN).reverse()
  const [open, setOpen] = useState<{ run: string; detail: RunDetail | 'gone' | 'loading' | { error: string } } | undefined>()

  const toggle = (run: string): void => {
    if (open?.run === run) { setOpen(undefined); return }
    setOpen({ run, detail: 'loading' })
    loadRun(session, run, new AbortController().signal).then(
      (detail) => { setOpen(current => (current?.run === run ? { run, detail: detail ?? 'gone' } : current)) },
      (failure: unknown) => { setOpen(current => (current?.run === run ? { run, detail: { error: failure instanceof Error ? failure.message : String(failure) } } : current)) },
    )
  }

  return (
    <details className={css.activity} data-testid="roleplay-activity">
      <summary>{t('activityTitle')}</summary>
      <p className={css.description}>{t('activityHelp')}</p>
      <button type="button" className={css.link} onClick={onRefresh}>{t('activityRefresh')}</button>
      {shown.length === 0
        ? <p className={css.description}>{t('activityEmpty')}</p>
        : (
          <table className={css.table}>
            <thead><tr><th>{t('activityWhen')}</th><th>{t('activityHelper')}</th><th>{t('activityModel')}</th><th>{t('activityTook')}</th><th>{t('activityCalls')}</th><th>{t('activityTokens')}</th><th>{t('activityResult')}</th><th /></tr></thead>
            <tbody>
              {shown.flatMap(entry => [
                <tr key={`${entry.at}-${entry.label}`}>
                  <td>{new Date(entry.at).toLocaleTimeString()}</td>
                  <td>{entry.label}{entry.cause === undefined ? null : ` (${entry.cause === 'off stage' ? t('causeOffStage') : entry.cause})`}</td>
                  <td>{entry.model === '' ? t('activityOwnModel') : entry.model}</td>
                  <td>{seconds(entry.ms)}</td>
                  <td>{entry.calls}</td>
                  <td>{entry.tokens === undefined ? '' : tokenText(t, entry.tokens)}<RequestList t={t} requests={entry.requests} /><BriefList t={t} brief={entry.brief} /></td>
                  <td className={entry.error === undefined ? undefined : css.error} title={entry.error === undefined ? undefined : failureText(t, entry.error)}>{entry.error === undefined ? t('activityDone') : t('activityFailed', { reason: failureText(t, entry.error) })}</td>
                  <td>{entry.run === undefined ? null : <button type="button" className={css.link} onClick={() => { toggle(entry.run as string) }}>{open?.run === entry.run ? t('runHide') : t('runShow')}</button>}</td>
                </tr>,
                ...(entry.run !== undefined && open?.run === entry.run
                  ? [<tr key={`${entry.at}-${entry.label}-run`}><td colSpan={8}><RunView t={t} detail={open.detail} /></td></tr>]
                  : []),
              ])}
            </tbody>
          </table>
        )}
    </details>
  )
}

function RunView({ t, detail }: { t: Translate; detail: RunDetail | 'gone' | 'loading' | { error: string } }) {
  if (detail === 'loading') return <p className={css.description}>{t('loading')}</p>
  if (detail === 'gone') return <p className={css.description}>{t('runGone')}</p>
  if ('error' in detail) return <p className={css.description} role="alert">{t('runFailed', { message: detail.error })}</p>
  return (
    <div className={css.run} data-testid="roleplay-run">
      <details><summary>{t('runPersona')}</summary><pre className={css.pre}>{detail.persona}</pre></details>
      <details open><summary>{t('runPrompt')}</summary><pre className={css.pre}>{detail.prompt}</pre></details>
      {detail.recalled !== undefined && detail.recalled.length > 0 && (
        <details>
          <summary>{t('runRecalled')}</summary>
          <ul className={css.reasons} data-testid="roleplay-run-recalled">
            {detail.recalled.map((memory, index) => <li key={index}>{`${memory.clarity}, turn ${memory.turn}: ${memory.text}`}<br />{whyText(t, memory.why)}</li>)}
          </ul>
        </details>
      )}
      {detail.calls.map((call, index) => (
        <details key={index}>
          <summary className={call.failed ? css.error : undefined}>{`${index + 1}. ${call.tool}${call.failed ? ` (${t('runRefused')})` : ''}`}</summary>
          <pre className={css.pre}>{call.args}</pre>
          <pre className={css.pre}>{call.outcome}</pre>
        </details>
      ))}
      <details><summary>{t('runResult')}</summary><pre className={css.pre}>{detail.result ?? t('runNoResult')}</pre></details>
    </div>
  )
}

const figure = (value: number): string => (Math.round(value * 100) / 100).toString()

/** The reasons a thing came back, one short line. */
function whyText(t: Translate, why: RunRecall['why']): string {
  if (why === undefined) return ''
  return [
    t('whyCues', { people: figure(why.cues.people), words: figure(why.cues.words), place: figure(why.cues.place) }),
    ...(why.lexical === undefined ? [] : [t('whyIndex', { value: figure(why.lexical) })]),
    ...(why.dense === undefined ? [] : [t('whyMeaning', { value: figure(why.dense) })]),
    ...(why.rerank === undefined ? [] : [t('whyRerank', { value: figure(why.rerank) })]),
    t('whyMatters', { value: why.importance }),
    t('whyAge', { value: figure(why.ageDays) }),
    ...(why.retention === undefined ? [] : [t('whyKept', { value: figure(why.retention) })]),
    t('whyScore', { value: figure(why.score) }),
    ...(why.linked === undefined ? [] : [t('whyLinked', { people: why.linked.people, tags: why.linked.tags, place: why.linked.place ? t('whyLinkedPlace') : '' })]),
  ].join(' · ')
}

/** A link that shows exactly what a helper's run was told and did, when the chat kept it. */
export function RunToggle({ t, session, run }: { t: Translate; session: string; run: string }) {
  const [detail, setDetail] = useState<RunDetail | 'gone' | 'loading' | { error: string } | undefined>()
  const toggle = (): void => {
    if (detail !== undefined) { setDetail(undefined); return }
    setDetail('loading')
    loadRun(session, run, new AbortController().signal).then(
      (found) => { setDetail(found ?? 'gone') },
      (failure: unknown) => { setDetail({ error: failure instanceof Error ? failure.message : String(failure) }) },
    )
  }
  return (
    <>
      <button type="button" className={css.link} onClick={toggle}>{detail === undefined ? t('runShow') : t('runHide')}</button>
      {detail !== undefined && <RunView t={t} detail={detail} />}
    </>
  )
}
