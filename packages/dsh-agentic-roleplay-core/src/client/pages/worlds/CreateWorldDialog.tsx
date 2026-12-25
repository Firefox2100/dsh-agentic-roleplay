import { useEffect, useId, useState } from 'react'
import { Modal } from '../../ui/Modal.tsx'
import { Button } from '../../ui/Button.tsx'
import { Input } from '../../ui/Input.tsx'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { PresetSummary } from '../../../shared/presets.ts'
import { listPresets } from '../../presets-api.ts'
import { API_PREFIX, type WorldSummary } from '../../../shared/worlds.ts'
import { worldNames } from '../../../shared/world-names.ts'
import css from './StartSessionDialog.module.css'

export function CreateWorldDialog({ t, onCreated, onClose }: { t: TranslateNS<'roleplay.worlds'>; onCreated: (world: WorldSummary) => void; onClose: () => void }) {
  const formId = useId()
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const [preset, setPreset] = useState('')
  const [presets, setPresets] = useState<PresetSummary[]>([])
  useEffect(() => {
    const abort = new AbortController()
    listPresets(abort.signal).then(setPresets, () => undefined)
    return () => { abort.abort() }
  }, [])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()
  const names = worldNames(name, folder)
  const missingName = names.name === ''
  const create = async (): Promise<void> => {
    if (missingName || submitting) return
    setSubmitting(true); setError(undefined)
    try {
      const response = await fetch(`${API_PREFIX}/worlds`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...names, ...(preset === '' ? {} : { preset }) }) })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: unknown; problems?: unknown } | undefined
        const detail = Array.isArray(body?.problems) ? body.problems.join('; ') : typeof body?.message === 'string' ? body.message : `${response.status} ${response.statusText}`
        throw new Error(detail)
      }
      onCreated(await response.json() as WorldSummary)
    } catch (failure) {
      setSubmitting(false); setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  return <Modal open onClose={onClose} title={t('createWorldTitle')} description={t('createWorldHelp')} closeLabel={t('close')} footer={<><Button variant="ghost" disabled={submitting} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" type="submit" form={formId} disabled={submitting || missingName}>{submitting ? t('creatingWorld') : t('createWorld')}</Button></>}><form id={formId} className={css.form} onSubmit={(event) => { event.preventDefault(); void create() }}><label className={css.field}><span className={css.label}>{t('worldName')}</span><Input data-modal-autofocus placeholder={folder.trim() || undefined} value={name} maxLength={200} onChange={event => { setName(event.target.value) }} /></label><label className={css.field}><span className={css.label}>{t('worldFolder')}</span><Input value={folder} maxLength={100} placeholder={name.trim() === '' ? undefined : worldNames(name, '').folder} onChange={event => { setFolder(event.target.value) }} /><span className={css.message}>{t('worldFolderHelp')}</span></label>{presets.length > 0 && <label className={css.field}><span className={css.label}>{t('worldPreset')}</span><select value={preset} data-testid="roleplay-create-preset" onChange={event => { setPreset(event.target.value) }}><option value="">{t('worldPresetNone')}</option>{presets.map(entry => <option key={entry.name} value={entry.name} disabled={entry.problems.length > 0}>{entry.title}</option>)}</select><span className={css.message}>{t('worldPresetHelp')}</span></label>}{error !== undefined && <p className={css.error} role="alert">{t('createWorldFailed', { message: error })}</p>}</form></Modal>
}
