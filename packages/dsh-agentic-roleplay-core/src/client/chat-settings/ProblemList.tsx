import type { StoryProblem } from '../../shared/problems.ts'
import type { ChatSettingsLocaleKey } from './locales.ts'
import css from './ChatSettingsView.module.css'

type Translate = (key: ChatSettingsLocaleKey, values?: Record<string, string | number>) => string

/** What the story's turns could not do lately, newest first: the failures that used to stay in the log. */
export function ProblemList({ t, entries }: { t: Translate; entries: readonly StoryProblem[] }) {
  const shown = [...entries].reverse()
  return (
    <details className={css.activity} data-testid="roleplay-problems">
      <summary>{t('problemsTitle')}</summary>
      <p className={css.description}>{t('problemsHelp')}</p>
      {shown.length === 0
        ? <p className={css.description}>{t('problemsEmpty')}</p>
        : (
          <ul className={css.reasons} data-testid="roleplay-problem-list">
            {shown.map(entry => (
              <li key={`${entry.at}-${entry.message}`}>
                <span className={css.description}>{new Date(entry.at).toLocaleTimeString()}{entry.turn === undefined ? '' : ` · #${entry.turn}`}</span>{' '}
                {entry.message}
              </li>
            ))}
          </ul>
        )}
    </details>
  )
}
