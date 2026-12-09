import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { roleplaySessionOf } from '../../shared/chat.ts'
import type { MusicStatus } from '../../shared/music.ts'
import { Button } from '../ui/Button.tsx'
import { Input } from '../ui/Input.tsx'
import { Tag } from '../ui/Tag.tsx'
import { IconMusic } from '../ui/icons.tsx'
import { SidebarGuideEntry } from '../widgets/sidebar-guide/SidebarGuideEntry.tsx'
import { makeMusic, playMusic, readMusic, removeStoryMusic } from './music-api.ts'
import css from './MusicTab.module.css'

export const MUSIC_KIND = 'roleplay-music'
export const MUSIC_ID = '@dsh-agentic-roleplay/core/music-sidebar'

export type MusicBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'roleplay.music'> & InjectFace<Record<string, never>> & { sessionId: string }
export type MusicGuideProps = PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<'roleplay.music'> & { sessionId: string }

const REFRESH_MS = 10_000

/** The guide entry that opens the story's music list; only a roleplay chat has it. */
export function MusicGuide({ sessionId, useTabInfo, t }: MusicGuideProps): ReactNode {
  const { tab } = useTabInfo()
  if (roleplaySessionOf(sessionId) === undefined) return null
  return <SidebarGuideEntry kind={MUSIC_KIND} title={t('title')} description={t('description')} icon={IconMusic} onOpen={() => { tab.actions.openTab(MUSIC_KIND, { replaceTab: true }) }} />
}

/** The pieces a story can play (its world's and its own): play one now, delete the story's own, make another. */
export function MusicBody({ sessionId, useTabInfo, t }: MusicBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const [music, setMusic] = useState<MusicStatus | undefined>()
  const [problem, setProblem] = useState<string>()
  const [make, setMake] = useState({ mood: '', style: '' })
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => { readMusic(sessionId).then(setMusic, (error: unknown) => { setProblem(error instanceof Error ? error.message : String(error)) }) }, [sessionId])
  useEffect(() => {
    if (!tab.visible) return undefined
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    return () => { clearInterval(timer) }
  }, [refresh, tab.visible])

  const attempt = async (work: () => Promise<void>): Promise<void> => {
    setProblem(undefined)
    try { await work(); refresh() } catch (error) { setProblem(error instanceof Error ? error.message : String(error)) }
  }
  const last = music?.failures.at(-1)

  return (
    <div className={css.page} data-rp="music">
      <div className={css.bar}>
        <Button variant="ghost" size="sm" onClick={() => { tab.actions.openTab('guide', { replaceTab: true }) }}>← {t('back')}</Button>
        <span className={css.name}>{t('title')}</span>
      </div>
      <div className={css.body}>
        {music !== undefined && music.tracks.length === 0 && <p className={css.help}>{t('empty')}</p>}
        {music?.tracks.map(track => (
          <div key={`${track.source}:${track.id}`} className={css.row}>
            <strong>{track.title}</strong>
            <Tag>{track.mood}</Tag>
            <Tag>{track.source === 'world' ? t('fromWorld') : t('fromStory')}</Tag>
            {music.current?.id === track.id && music.current.source === track.source && <Tag>{t('playing', { mood: track.mood })}</Tag>}
            <Button size="sm" onClick={() => { void attempt(() => playMusic(sessionId, track.id, track.source)) }}>{t('playNow')}</Button>
            {track.source === 'story' && <Button size="sm" onClick={() => { if (globalThis.confirm(t('removeConfirm'))) void attempt(() => removeStoryMusic(sessionId, track.id)) }}>{t('remove')}</Button>}
          </div>
        ))}
        <div className={css.make}>
          <p className={css.help}>{music?.canGenerate === false ? t('noService') : t('makeHelp')}</p>
          <Input value={make.mood} placeholder={t('mood')} aria-label={t('mood')} onChange={(event) => { setMake({ ...make, mood: event.currentTarget.value }) }} />
          <Input value={make.style} placeholder={t('style')} aria-label={t('style')} onChange={(event) => { setMake({ ...make, style: event.currentTarget.value }) }} />
          <Button size="sm" disabled={busy || music?.canGenerate !== true || music.job !== undefined || make.mood.trim() === '' || make.style.trim() === ''} onClick={() => {
            setBusy(true)
            void attempt(async () => { await makeMusic(sessionId, make); setMake({ mood: '', style: '' }) }).finally(() => { setBusy(false) })
          }}>{music?.job !== undefined ? t('making', { mood: music.job.mood }) : t('make')}</Button>
        </div>
        {last !== undefined && <p className={css.help}>{t('failedLast', { message: last.message })}</p>}
        {problem !== undefined && <p className={css.error} role="alert">{problem}</p>}
      </div>
    </div>
  )
}
