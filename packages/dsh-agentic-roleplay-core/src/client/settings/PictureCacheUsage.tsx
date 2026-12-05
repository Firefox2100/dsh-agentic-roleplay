import { useEffect, useState } from 'react'
import { Button } from '../ui/Button.tsx'
import type { SettingsLocaleKey } from './locales.ts'
import { pictureCache, type PictureCache } from './setup-api.ts'
import css from './CatalogueSettings.module.css'

const megabytes = (bytes: number): string => (bytes / 1_048_576).toFixed(1)

/** How much the picture copies take, with a way to remove them; shown with the limits. */
export function PictureCacheUsage({ t }: { t: (key: SettingsLocaleKey, values?: Record<string, string | number>) => string }) {
  const [cache, setCache] = useState<PictureCache>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    pictureCache(abort.signal).then(setCache, () => undefined)
    return () => { abort.abort() }
  }, [])
  if (cache === undefined) return null
  const clear = (): void => {
    setBusy(true)
    pictureCache(new AbortController().signal, true).then(setCache, () => undefined).finally(() => { setBusy(false) })
  }
  return (
    <div className={css.hint} data-testid="roleplay-picture-cache">
      {cache.available
        ? t('pictureCacheUsage', { files: cache.files, used: megabytes(cache.bytes), limit: megabytes(cache.limit) })
        : t('pictureCacheUnavailable')}
      {' '}
      {cache.files > 0 && <Button size="sm" disabled={busy} onClick={clear}>{t('pictureCacheClear')}</Button>}
    </div>
  )
}
