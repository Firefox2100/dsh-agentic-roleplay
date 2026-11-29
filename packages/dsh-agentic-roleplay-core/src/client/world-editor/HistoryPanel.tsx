import { useEffect, useState } from 'react'
import { Tag } from '../ui/Tag.tsx'
import type { EditorHistory } from '../../shared/history.ts'
import type { Translate } from './WorldEditor.tsx'
import css from './CharactersPanel.module.css'

/**
 * Where a story's records came from, read only: the event that opened and settled each thread, the states a relationship was in and what changed it, what characters used to believe, and what
 * they learned of a place or thing through. Only what the story recorded is here; a thing the keeper did not tie to an event shows only its turn.
 */
export function HistoryPanel({ t, api, actions }: { t: Translate; api: { read(signal: AbortSignal): Promise<EditorHistory> }; actions: React.ReactNode }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; data: EditorHistory } | { status: 'failed'; message: string }>({ status: 'loading' })
  useEffect(() => {
    const abort = new AbortController()
    api.read(abort.signal).then(
      (data) => { setState({ status: 'ready', data }) },
      (error: unknown) => { if (!abort.signal.aborted) setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { abort.abort() }
  }, [api])
  if (state.status === 'loading') return <p className={css.message}>{t('editorLoading')}</p>
  if (state.status === 'failed') return <p className={css.error} role="alert">{t('editorLoadFailed', { message: state.message })}</p>
  const { threads, relationships, pastBeliefs, learned } = state.data
  return (
    <div className={css.panel}>
      <div className={css.tabs}><span className={css.tabsSpace} />{actions}</div>
      <div className={css.body}>
        <article className={css.sheet}>
          <p>{t('hi_help')}</p>
          <section className={css.section} data-testid="roleplay-history-threads">
            <h3 className={css.sectionTitle}>{t('hi_threads')}</h3>
            {threads.length === 0 && <p>{t('hi_noThreads')}</p>}
            {threads.map(thread => (
              <p key={thread.id}>
                <strong>{thread.text}</strong> <Tag>{thread.status === 'open' ? t('hi_open') : t('hi_settled')}</Tag> {thread.playerKnows && <Tag>{t('hi_playerKnows')}</Tag>}
                <br />{thread.opened === undefined ? t('hi_openedTurn', { turn: thread.openedTurn }) : t('hi_openedBy', { turn: thread.openedTurn, text: thread.opened })}
                {thread.status === 'resolved' && <><br />{thread.resolved === undefined ? t('hi_settledTurn', { turn: thread.resolvedTurn ?? 0 }) : t('hi_settledBy', { turn: thread.resolvedTurn ?? 0, text: thread.resolved })}</>}
              </p>
            ))}
          </section>
          <section className={css.section} data-testid="roleplay-history-relationships">
            <h3 className={css.sectionTitle}>{t('hi_relationships')}</h3>
            {relationships.length === 0 && <p>{t('hi_noRelationships')}</p>}
            {relationships.map(pair => (
              <div key={`${pair.from}-${pair.to}`}>
                <p><strong>{t('hi_pair', { from: pair.from, to: pair.to })}</strong></p>
                <ul>{pair.changes.map((change, index) => <li key={index}>{t('hi_change', { turn: change.turn, label: change.label, trust: change.trust.toFixed(2), affinity: change.affinity.toFixed(2) })}{change.event === undefined ? '' : ` — ${change.event}`}</li>)}</ul>
              </div>
            ))}
          </section>
          <section className={css.section} data-testid="roleplay-history-beliefs">
            <h3 className={css.sectionTitle}>{t('hi_beliefs')}</h3>
            {pastBeliefs.length === 0 && <p>{t('hi_noBeliefs')}</p>}
            <ul>{pastBeliefs.map((belief, index) => <li key={index}>{t(belief.how === 'revised' ? 'hi_revised' : 'hi_retracted', { name: belief.character, text: belief.text, from: belief.formedTurn, to: belief.endedTurn ?? belief.formedTurn })}</li>)}</ul>
          </section>
          <section className={css.section} data-testid="roleplay-history-learned">
            <h3 className={css.sectionTitle}>{t('hi_learned')}</h3>
            {learned.length === 0 && <p>{t('hi_noLearned')}</p>}
            <ul>{learned.map((entry, index) => <li key={index}>{t('hi_learnedLine', { name: entry.character, subject: entry.subject, turn: entry.turn, text: entry.from })}</li>)}</ul>
          </section>
        </article>
      </div>
    </div>
  )
}
