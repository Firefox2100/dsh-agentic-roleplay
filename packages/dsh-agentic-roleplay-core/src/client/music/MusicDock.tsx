import { useEffect, useState, useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MusicStatus } from '../../shared/music.ts'
import { Button } from '../ui/Button.tsx'
import { onPageVisible, pageVisible } from '../visibility.ts'
import { audioManager } from './audio-manager.ts'
import css from './MusicDock.module.css'
import { musicFileUrl, readMusic } from './music-api.ts'

export interface MusicInjected { status: () => Promise<MusicStatus | undefined>; url: (track: string, source: 'world' | 'story') => string }
export type MusicDockProps = PropsRuntime<'conversation.input.dock'> & MusicInjected & PropsLocale<'roleplay.music'>

/** The music is chosen after a turn is delivered, so it is asked for often for a while after a turn ends and slowly otherwise. */
const SOON_MS = 5000
const LATER_MS = 30_000
const SOON_FOR_MS = 120_000

/**
 * A strip above the input for stories that have music: the switch (the click that lets the browser play sound), the mood that is playing, and the volume.
 * Nothing is shown for a story without music, so it costs no room there. The piece the host says should be playing is handed to the page's one audio manager.
 */
export function MusicDock({ useSession, status, url, t }: MusicDockProps) {
  const running = useSession(session => session.running)
  const audio = audioManager()
  const state = useSyncExternalStore(audio.subscribe, audio.getSnapshot, audio.getSnapshot)
  const [music, setMusic] = useState<MusicStatus | undefined>()
  const [endedAt, setEndedAt] = useState(0)
  useEffect(() => { if (!running) setEndedAt(Date.now()) }, [running])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      const next = (): void => { if (!stopped) timer = setTimeout(look, running || Date.now() - endedAt < SOON_FOR_MS ? SOON_MS : LATER_MS) }
      if (!pageVisible()) { next(); return }
      status().then((read) => { if (!stopped) setMusic(read) }, () => undefined).finally(next)
    }
    look()
    const unsubscribe = onPageVisible(look)
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); unsubscribe() }
  }, [status, running, endedAt])

  const current = music?.current === undefined ? undefined : music.tracks.find(track => track.id === music.current?.id && track.source === music.current.source)
  useEffect(() => {
    if (music === undefined || music.mode === 'off') { audio.stop(); return }
    if (current === undefined) return
    void audio.play(url(current.id, current.source), current.loop).catch(() => undefined)
  }, [music, current, audio, url])
  useEffect(() => () => { audio.stop() }, [audio])

  if (music === undefined || music.mode === 'off') return null
  const label = state.blocked ? t('resume') : state.enabled ? t('mute') : t('enable')
  const text = music.job !== undefined ? t('making', { mood: music.job.mood }) : current === undefined ? t('waiting') : t('playing', { mood: current.mood })
  return (
    <div className={css.dock} data-rp="music" data-testid="roleplay-music">
      <Button size="sm" aria-pressed={state.enabled && !state.blocked} title={label} onClick={() => { if (state.enabled && !state.blocked) audio.disable(); else void audio.enable() }}>{label}</Button>
      <span className={css.mood}>{text}</span>
      <input className={css.volume} type="range" min={0} max={1} step={0.05} value={state.volume} aria-label={t('volume')} onChange={(event) => { audio.setVolume(Number(event.currentTarget.value)) }} />
    </div>
  )
}

export const musicInjected = (sessionId: string): MusicInjected => ({ status: () => readMusic(sessionId), url: (track, source) => musicFileUrl(sessionId, track, source) })
