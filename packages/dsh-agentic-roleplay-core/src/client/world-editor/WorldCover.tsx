import { useEffect, useState } from 'react'
import { API_PREFIX, worldCoverPath } from '../../shared/worlds.ts'
import { Button } from '../ui/Button.tsx'
import { PictureActions } from './PictureActions.tsx'
import type { Translate } from './WorldEditor.tsx'
import css from './CharactersPanel.module.css'

/** The image shown on the world's card. Changes are saved immediately. */
export function WorldCover({ t, worldId, onSaved }: { t: Translate; worldId: string; onSaved: () => void }) {
  const [version, setVersion] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const route = `${API_PREFIX}/worlds/cover/edit?id=${encodeURIComponent(worldId)}`
  useEffect(() => {
    const abort = new AbortController()
    fetch(route, { credentials: 'same-origin', signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error(response.statusText)
      const value = await response.json() as { version?: string }
      setVersion(value.version)
    }).catch((failure: unknown) => { if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure)) })
    return () => { abort.abort() }
  }, [route])
  const change = async (file?: File): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch(route, { method: file === undefined ? 'DELETE' : 'POST', credentials: 'same-origin', ...(file === undefined ? {} : { body: file }) })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { message?: string } | undefined
        throw new Error(body?.message ?? response.statusText)
      }
      setVersion((await response.json() as { version?: string }).version)
      onSaved()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  return <div className={css.field}>
    <span className={css.label}>{t('cover_title')}</span>
    {version !== undefined && <img src={worldCoverPath(worldId, version)} alt="" style={{ width: '100%', maxWidth: 320, maxHeight: 200, objectFit: 'contain' }} />}
    <span className={css.help}>{t('cover_help')}</span>
    <PictureActions t={t} disabled={busy} gallery={{ kind: 'worlds', id: worldId }} onFile={file => { void change(file) }} />
    {version !== undefined && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void change() }}>{t('cover_remove')}</Button>}
    {error !== undefined && <span className={css.error} role="alert">{t('imageFailed', { message: error })}</span>}
  </div>
}
