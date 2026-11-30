import { Modal } from '../../ui/Modal.tsx'
import { Button } from '../../ui/Button.tsx'
import { Input } from '../../ui/Input.tsx'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChapterState } from './sessions-controller.ts'
import css from './DeleteSessionDialog.module.css'

const LOAD = 'load:'
const RECAP = 'recap:'
const CARRIED = ['memory', 'positions', 'values', 'threads'] as const

/** Shows what a new chapter of a story would open with, lets the person name it and rewrite the opening, and starts it. */
export function ChapterDialog({ t, chapter, sourceName, onEdit, onRecap, onConfirm, onCancel }: {
  t: TranslateNS<'roleplay.sessions'>
  chapter: ChapterState
  sourceName: string
  onEdit: (fields: { name?: string; opening?: string; player?: string; carry?: Partial<ChapterState['carry']> }) => void
  onRecap: () => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const failedToLoad = chapter.error?.startsWith(LOAD) === true
  const failedToRecap = chapter.error?.startsWith(RECAP) === true
  const busy = chapter.working || chapter.recapping
  return (
    <Modal
      open
      onClose={onCancel}
      title={t('chapterTitle')}
      closeLabel={t('close')}
      footer={(
        <>
          <Button variant="ghost" data-modal-autofocus onClick={onCancel} disabled={chapter.working}>{t('cancel')}</Button>
          <Button variant="primary" onClick={onConfirm} disabled={busy || chapter.preview === undefined || chapter.name.trim() === ''}>
            {chapter.working ? t('chapterWorking') : t('chapterConfirm')}
          </Button>
        </>
      )}
    >
      <div className={css.body}>
        <p className={css.question}>{t('chapterQuestion', { name: sourceName })}</p>
        <p className={css.warning}>{t('chapterNote')}</p>
        {chapter.preview !== undefined && (
          <>
            <label className={css.warning}>{t('chapterName')}<Input value={chapter.name} maxLength={200} disabled={busy} onChange={(event) => { onEdit({ name: event.target.value }) }} /></label>
            {chapter.preview.players.length > 1 && (
              <label className={css.warning}>{t('chapterPlayer')}
                <select value={chapter.player ?? chapter.preview.players.find(entry => entry.current)?.id ?? ''} disabled={busy} onChange={(event) => { onEdit({ player: event.target.value }) }}>
                  {chapter.preview.players.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                </select>
              </label>
            )}
            <fieldset className={css.choice} disabled={busy}>
              <legend>{t('chapterCarry')}</legend>
              {CARRIED.map(part => (
                <label key={part}><input type="checkbox" checked={chapter.carry[part]} onChange={(event) => { onEdit({ carry: { [part]: event.target.checked } }) }} /> {t(`chapterCarry_${part}`)}</label>
              ))}
            </fieldset>
            <label className={css.warning}>{t('chapterOpening')}
              <textarea className={css.question} style={{ width: '100%', minHeight: 180 }} value={chapter.opening} disabled={busy} onChange={(event) => { onEdit({ opening: event.target.value }) }} />
            </label>
            <div><Button variant="ghost" size="sm" onClick={onRecap} disabled={busy}>{chapter.recapping ? t('chapterRecapping') : t('chapterRecap')}</Button></div>
            <p className={css.warning}>{t('chapterCounts', { count: chapter.preview.perceptions, threads: chapter.preview.threads })}</p>
          </>
        )}
        {chapter.error !== undefined && <p className={css.error} role="alert">{failedToLoad ? t('chapterLoadFailed', { message: chapter.error.slice(LOAD.length) }) : failedToRecap ? t('chapterRecapFailed', { message: chapter.error.slice(RECAP.length) }) : t('chapterFailed', { message: chapter.error })}</p>}
      </div>
    </Modal>
  )
}
