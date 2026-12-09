import { useCallback, useEffect, useRef, useState } from 'react'
import { MUSIC_MODES, type MusicMode, type MusicTrack } from '../../shared/music.ts'
import { Button } from '../ui/Button.tsx'
import { Input } from '../ui/Input.tsx'
import { Tag } from '../ui/Tag.tsx'
import type { MusicEditorKey } from './music-locales.ts'
import { changeWorldMusic, generateWorldMusic, loadWorldMusic, musicFileAddress, removeWorldMusic, saveMusicDirection, uploadWorldMusic, type WorldMusicView } from './music-world-api.ts'
import type { Translate } from './WorldEditor.tsx'
import css from './CharactersPanel.module.css'

const MODE_LABEL = { off: 'modeOff', authored: 'modeAuthored', generated: 'modeGenerated', mixed: 'modeMixed' } as const satisfies Record<MusicMode, MusicEditorKey>
const ORIGIN_LABEL = { authored: 'originAuthored', uploaded: 'originUploaded', generated: 'originGenerated' } as const satisfies Record<MusicTrack['origin'], MusicEditorKey>
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The music a world carries: how it is handled, the pieces (played here, retagged, deleted), pieces brought from a file and pieces made with the music service. */
export function MusicPanel({ t, worldId, actions }: { t: Translate; worldId: string; actions: React.ReactNode }) {
  const say = useCallback((key: MusicEditorKey, values?: Record<string, string | number>): string => t(`mu_${key}`, values), [t])
  const [view, setView] = useState<WorldMusicView | { failed: string } | undefined>()
  const [reload, setReload] = useState(0)
  const [direction, setDirection] = useState<{ mode: MusicMode; style: string; avoid: string }>({ mode: 'off', style: '', avoid: '' })
  const [editing, setEditing] = useState<{ id: string; title: string; mood: string }>()
  const [upload, setUpload] = useState({ title: '', mood: '' })
  const [make, setMake] = useState({ mood: '', style: '', seconds: '60' })
  const [busy, setBusy] = useState<'upload' | 'make' | undefined>()
  const [problem, setProblem] = useState<string>()
  const [playing, setPlaying] = useState<string>()
  const audio = useRef<HTMLAudioElement | null>(null)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const abort = new AbortController()
    loadWorldMusic(worldId, abort.signal).then((loaded) => {
      setView(loaded)
      setDirection({ mode: loaded.direction.mode ?? 'off', style: loaded.direction.style ?? '', avoid: loaded.direction.avoid ?? '' })
    }, (failure: unknown) => { if (!abort.signal.aborted) setView({ failed: messageOf(failure) }) })
    return () => { abort.abort() }
  }, [worldId, reload])
  useEffect(() => () => { audio.current?.pause() }, [])

  const refresh = (): void => { setReload(count => count + 1) }
  const attempt = async (work: () => Promise<void>): Promise<void> => {
    setProblem(undefined)
    try { await work(); refresh() } catch (failure) { setProblem(say('failed', { message: messageOf(failure) })) }
  }
  const toggle = (id: string): void => {
    audio.current?.pause()
    if (playing === id) { setPlaying(undefined); return }
    const element = new Audio(musicFileAddress(worldId, id))
    element.addEventListener('ended', () => { setPlaying(undefined) })
    audio.current = element
    setPlaying(id)
    element.play().catch(() => { setPlaying(undefined) })
  }

  const ready = view !== undefined && !('failed' in view) ? view : undefined
  return (
    <div className={css.panel} data-testid="roleplay-world-music">
      <div className={css.tabs} role="tablist"><span className={css.tabsSpace} />{actions}</div>
      <div className={css.body}><article className={css.sheet}>
      <p>{say('help')}</p>
      {view === undefined && <p>{say('loading')}</p>}
      {view !== undefined && 'failed' in view && <p className={css.error} role="alert">{say('loadFailed', { message: view.failed })}</p>}
      {problem !== undefined && <p className={css.error} role="alert">{problem}</p>}
      {ready !== undefined && (
        <>
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{say('direction')}</h3>
            <div className={css.grid}>
              <label className={css.field}><span className={css.label}>{say('mode')}</span>
                <select value={direction.mode} onChange={(event) => { setDirection({ ...direction, mode: event.currentTarget.value as MusicMode }) }}>
                  {MUSIC_MODES.map(mode => <option key={mode} value={mode}>{say(MODE_LABEL[mode])}</option>)}
                </select>
              </label>
              <label className={css.field}><span className={css.label}>{say('style')}</span><Input value={direction.style} maxLength={400} onChange={(event) => { setDirection({ ...direction, style: event.currentTarget.value }) }} /></label>
              <label className={css.field}><span className={css.label}>{say('avoid')}</span><Input value={direction.avoid} maxLength={300} onChange={(event) => { setDirection({ ...direction, avoid: event.currentTarget.value }) }} /></label>
            </div>
            <div className={css.row}><Button size="sm" variant="outline" onClick={() => { void attempt(() => saveMusicDirection(worldId, direction)) }}>{say('saveDirection')}</Button></div>
          </section>
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{say('pieces')}{ready.job !== undefined && <> <Tag>{say('making')}</Tag></>}</h3>
            {ready.tracks.length === 0 && <p>{say('none')}</p>}
            {ready.tracks.map(track => (
              <div key={track.id} className={css.row} data-testid="roleplay-world-music-piece">
                {editing?.id === track.id
                  ? <>
                    <Input value={editing.title} aria-label={say('pieceTitle')} onChange={(event) => { setEditing({ ...editing, title: event.currentTarget.value }) }} />
                    <Input value={editing.mood} aria-label={say('mood')} onChange={(event) => { setEditing({ ...editing, mood: event.currentTarget.value }) }} />
                    <Button size="sm" variant="outline" onClick={() => { void attempt(async () => { await changeWorldMusic(worldId, track.id, { title: editing.title, mood: editing.mood }); setEditing(undefined) }) }}>{say('save')}</Button>
                    <Button size="sm" onClick={() => { setEditing(undefined) }}>{say('cancel')}</Button>
                  </>
                  : <>
                    <Button size="sm" onClick={() => { toggle(track.id) }}>{playing === track.id ? say('stop') : say('play')}</Button>
                    <strong>{track.title}</strong>
                    <Tag>{track.mood}</Tag>
                    <Tag>{say(ORIGIN_LABEL[track.origin])}</Tag>
                    <span className={css.help}>{Math.round(track.seconds)} s</span>
                    <label className={css.help}><input type="checkbox" checked={track.loop} onChange={(event) => { const loop = event.currentTarget.checked; void attempt(() => changeWorldMusic(worldId, track.id, { loop })) }} /> {say('loop')}</label>
                    <Button size="sm" onClick={() => { setEditing({ id: track.id, title: track.title, mood: track.mood }) }}>{say('edit')}</Button>
                    <Button size="sm" onClick={() => { if (globalThis.confirm(say('removeConfirm'))) void attempt(() => removeWorldMusic(worldId, track.id)) }}>{say('remove')}</Button>
                  </>}
              </div>
            ))}
          </section>
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{say('upload')}</h3>
            <p className={css.help}>{say('uploadHelp')}</p>
            <div className={css.row}>
              <Input value={upload.title} placeholder={say('pieceTitle')} aria-label={say('pieceTitle')} onChange={(event) => { setUpload({ ...upload, title: event.currentTarget.value }) }} />
              <Input value={upload.mood} placeholder={say('mood')} aria-label={say('mood')} onChange={(event) => { setUpload({ ...upload, mood: event.currentTarget.value }) }} />
              <input ref={file} type="file" accept="audio/*" aria-label={say('upload')} />
              <Button size="sm" variant="outline" disabled={busy !== undefined || upload.title.trim() === '' || upload.mood.trim() === ''} onClick={() => {
                const chosen = file.current?.files?.[0]
                if (chosen === undefined) return
                setBusy('upload')
                void attempt(async () => { await uploadWorldMusic(worldId, chosen, upload); setUpload({ title: '', mood: '' }); if (file.current !== null) file.current.value = '' }).finally(() => { setBusy(undefined) })
              }}>{say('upload')}</Button>
            </div>
          </section>
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{say('generate')}</h3>
            <p className={css.help}>{ready.canGenerate ? say('generateHelp') : say('noService')}</p>
            <div className={css.row}>
              <Input value={make.mood} placeholder={say('mood')} aria-label={say('mood')} onChange={(event) => { setMake({ ...make, mood: event.currentTarget.value }) }} />
              <Input value={make.style} placeholder={say('styleTags')} aria-label={say('styleTags')} onChange={(event) => { setMake({ ...make, style: event.currentTarget.value }) }} />
              <Input value={make.seconds} inputMode="numeric" aria-label={say('seconds')} onChange={(event) => { setMake({ ...make, seconds: event.currentTarget.value }) }} />
              <Button size="sm" variant="outline" disabled={!ready.canGenerate || busy !== undefined || ready.job !== undefined || make.mood.trim() === '' || make.style.trim() === ''} onClick={() => {
                setBusy('make')
                const seconds = Number(make.seconds)
                void attempt(async () => { await generateWorldMusic(worldId, { mood: make.mood, style: make.style, ...Number.isFinite(seconds) && seconds > 0 ? { seconds } : {} }); setMake({ ...make, mood: '', style: '' }) }).finally(() => { setBusy(undefined) })
              }}>{busy === 'make' ? say('making') : say('generate')}</Button>
            </div>
          </section>
        </>
      )}
      </article></div>
    </div>
  )
}
