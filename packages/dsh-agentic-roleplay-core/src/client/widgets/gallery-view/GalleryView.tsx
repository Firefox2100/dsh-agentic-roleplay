import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from '../../ui/Modal.tsx'
import { Button } from '../../ui/Button.tsx'
import { Tooltip } from '../../ui/Tooltip.tsx'
import { MediaImage } from '../media-image/MediaImage.tsx'
import { onPageVisible, pageVisible } from '../../visibility.ts'
import { changeImage, clearImageJob, describeImage, editKind, imageUrl, loadImageJobs, retryImageJob, type ImageJobList, type PictureBox, loadGalleryPage, remakeImage, updateImage, uploadImage, type GalleryFilter, type GalleryImage, type GalleryPage, type GalleryTarget } from './gallery-api.ts'
import { POLL_MS, awaitsDescriptions, sameGallery } from './polling.ts'
import type { GalleryLocaleKey } from './locales.ts'
import css from './GalleryView.module.css'
import { IconInfo, IconRefresh } from '../../ui/icons.tsx'


export type GalleryText = (key: GalleryLocaleKey, values?: Record<string, string | number>) => string
type Filter = GalleryFilter
type Load = { status: 'loading' } | { status: 'failed'; message: string } | { status: 'ready'; contents: GalleryPage }

/** How many pictures a page holds: the grid draws and loads these, not the whole gallery, which may hold thousands. */
const PAGE = 48

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function EditDialog({ t, image, onSave, onClose }: { t: GalleryText; image: GalleryImage; onSave: (update: { description: string; tags: string[] }) => Promise<void>; onClose: () => void }) {
  const [description, setDescription] = useState(image.description ?? '')
  const [tags, setTags] = useState(image.tags.join(', '))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const save = (): void => {
    setBusy(true)
    setError(undefined)
    onSave({ description: description.trim(), tags: tags.split(/[,，]/).map(tag => tag.trim()).filter(tag => tag !== '') }).then(onClose, (failure: unknown) => { setBusy(false); setError(messageOf(failure)) })
  }
  return (
    <Modal open onClose={onClose} title={t('editTitle')} description={t('editHelp')} closeLabel={t('close')} footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || description.trim() === ''} onClick={save}>{busy ? t('saving') : t('save')}</Button></>}>
      <div className={css.edit}>
        <label className={css.editField}><span className={css.editLabel}>{t('description')}</span><textarea className={css.editArea} rows={6} value={description} onChange={(event) => { setDescription(event.target.value) }} /></label>
        <label className={css.editField}><span className={css.editLabel}>{t('tags')}</span><input className={css.editInput} value={tags} onChange={(event) => { setTags(event.target.value) }} /><span className={css.editHelp}>{t('tagsHelp')}</span></label>
        {image.cardLinks !== undefined && image.cardLinks.length > 0 && (
          <div className={css.editField} title={t('cardSourceHelp')}>
            <span className={css.editLabel}>{t('cardSource')}</span>
            {image.cardLinks.map(link => <span key={link.url} className={css.editHelp} data-testid="roleplay-gallery-source">{link.url}{link.pieces.length === 0 ? '' : ` (${link.pieces.join(', ')})`}</span>)}
          </div>
        )}
        {error !== undefined && <p className={css.error} role="alert">{t('updateFailed', { message: error })}</p>}
      </div>
    </Modal>
  )
}

function RemakeDialog({ t, image, onMake, onClose }: { t: GalleryText; image: GalleryImage; onMake: (change: { prompt: string; sameSeed: boolean }) => Promise<void>; onClose: () => void }) {
  const [prompt, setPrompt] = useState(image.prompt ?? '')
  const [sameSeed, setSameSeed] = useState(image.seed !== undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const make = (): void => {
    setBusy(true)
    setError(undefined)
    onMake({ prompt: prompt.trim(), sameSeed }).then(onClose, (failure: unknown) => { setBusy(false); setError(messageOf(failure)) })
  }
  return (
    <Modal open onClose={onClose} title={t('remakeTitle')} description={t('remakeHelp')} closeLabel={t('close')} footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || prompt.trim() === ''} onClick={make}>{busy ? t('remaking') : t('remakeMake')}</Button></>}>
      <div className={css.edit}>
        <label className={css.editField}><span className={css.editLabel}>{t('prompt')}</span><textarea className={css.editArea} rows={8} value={prompt} onChange={(event) => { setPrompt(event.target.value) }} /></label>
        {image.seed !== undefined && <label className={css.reusable}><input type="checkbox" checked={sameSeed} onChange={(event) => { setSameSeed(event.target.checked) }} />{`${t('remakeSameSeed')} (${image.seed})`}</label>}
        {error !== undefined && <p className={css.error} role="alert">{t('remakeError', { message: error })}</p>}
      </div>
    </Modal>
  )
}

const MAX_BOXES = 8

/** Draws a story's picture again over itself: the whole of it, or (when the image service can) only the parts dragged out on it. */
function ChangeDialog({ t, image, src, edit, onChange, onClose }: { t: GalleryText; image: GalleryImage; src: string; edit: 'repaint' | 'inpaint'; onChange: (change: { prompt: string; strength: number; boxes?: PictureBox[] }) => Promise<void>; onClose: () => void }) {
  const [prompt, setPrompt] = useState(image.prompt ?? '')
  const [strength, setStrength] = useState(0.6)
  const [boxes, setBoxes] = useState<PictureBox[]>([])
  const [drawing, setDrawing] = useState<{ x: number; y: number; to: { x: number; y: number } }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const area = useRef<HTMLDivElement>(null)
  const at = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = area.current!.getBoundingClientRect()
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) }
  }
  const boxOf = (from: { x: number; y: number }, to: { x: number; y: number }): PictureBox => ({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) })
  const shown = drawing === undefined ? boxes : [...boxes, boxOf(drawing, drawing.to)]
  const make = (): void => {
    setBusy(true)
    setError(undefined)
    onChange({ prompt: prompt.trim(), strength, ...(boxes.length === 0 ? {} : { boxes }) }).then(onClose, (failure: unknown) => { setBusy(false); setError(messageOf(failure)) })
  }
  return (
    <Modal open onClose={onClose} title={t('changeTitle')} description={edit === 'inpaint' ? t('changeHelpMark') : t('changeHelp')} closeLabel={t('close')} footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || prompt.trim() === ''} onClick={make}>{busy ? t('changing') : t('changeMake')}</Button></>}>
      <div className={css.edit}>
        {edit === 'inpaint'
          ? (
              <div
                ref={area}
                className={css.marking}
                data-testid="roleplay-change-marking"
                onPointerDown={(event) => { if (boxes.length >= MAX_BOXES || busy) return; event.currentTarget.setPointerCapture(event.pointerId); const point = at(event); setDrawing({ ...point, to: point }) }}
                onPointerMove={(event) => { if (drawing !== undefined) setDrawing({ ...drawing, to: at(event) }) }}
                onPointerUp={() => { if (drawing === undefined) return; const box = boxOf(drawing, drawing.to); setDrawing(undefined); if (box.width > 0.01 && box.height > 0.01) setBoxes([...boxes, box]) }}
              >
                <img src={src} alt="" draggable={false} />
                {shown.map((box, index) => <span key={index} className={css.box} style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }} />)}
              </div>
            )
          : <img src={src} alt="" style={{ maxWidth: '100%', maxHeight: 280, alignSelf: 'flex-start' }} />}
        {edit === 'inpaint' && <span className={css.editHelp}>{boxes.length === 0 ? t('changeWhole') : t('changeMarked', { count: boxes.length })}{boxes.length > 0 && <> · <button type="button" className={css.linkButton} onClick={() => { setBoxes([]) }}>{t('changeClear')}</button></>}</span>}
        <label className={css.editField}><span className={css.editLabel}>{t('prompt')}</span><textarea className={css.editArea} rows={6} value={prompt} onChange={(event) => { setPrompt(event.target.value) }} /></label>
        <label className={css.strength}>{t('changeStrength')}<input type="range" min={0.1} max={1} step={0.05} value={strength} onChange={(event) => { setStrength(Number(event.target.value)) }} /><span>{strength.toFixed(2)}</span></label>
        <span className={css.editHelp}>{t('changeStrengthHelp')}</span>
        {error !== undefined && <p className={css.error} role="alert">{t('changeError', { message: error })}</p>}
      </div>
    </Modal>
  )
}

/** The picture the story is making and those it could not make, each with what can be done about it. Read again while one is being made. */
function ImageJobs({ t, target, onDone }: { t: GalleryText; target: GalleryTarget; onDone: () => void }) {
  const [jobs, setJobs] = useState<ImageJobList>()
  const [error, setError] = useState<string>()
  const [version, setVersion] = useState(0)
  const running = jobs?.running !== undefined
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = (): void => {
      loadImageJobs(target, abort.signal).then((next) => {
        setJobs((before) => { if (before?.running !== undefined && next.running === undefined) onDone(); return next })
        if (next.running !== undefined && !abort.signal.aborted) timer = setTimeout(read, POLL_MS)
      }, (failure: unknown) => { if (!abort.signal.aborted) setError(messageOf(failure)) })
    }
    read()
    return () => { abort.abort(); if (timer !== undefined) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.id, version])
  const act = (work: Promise<void>): void => { work.then(() => { setError(undefined); setVersion(number => number + 1) }, (failure: unknown) => { setError(messageOf(failure)) }) }
  if (jobs === undefined || (!running && jobs.failed.length === 0)) return error === undefined ? null : <p className={css.error} role="alert">{error}</p>
  return (
    <section className={css.jobs} data-testid="roleplay-image-jobs" aria-label={t('jobsTitle')}>
      {jobs.running !== undefined && (
        <div className={css.job}>
          <span>{t('jobRunning', { turn: jobs.running.turn })}</span>
          <Button variant="ghost" size="sm" onClick={() => { act(clearImageJob(target, undefined, new AbortController().signal)) }}>{t('jobStop')}</Button>
        </div>
      )}
      {jobs.failed.map(job => (
        <div className={css.job} key={job.node}>
          <span className={css.jobFailed}>{job.turn === undefined ? t('jobFailedNoTurn', { message: job.message }) : t('jobFailed', { turn: job.turn, message: job.message })}</span>
          <Button variant="outline" size="sm" disabled={running} onClick={() => { act(retryImageJob(target, job.node, new AbortController().signal)) }}>{t('jobRetry')}</Button>
          <Button variant="ghost" size="sm" onClick={() => { act(clearImageJob(target, job.node, new AbortController().signal)) }}>{t('jobDismiss')}</Button>
        </div>
      ))}
      {error !== undefined && <p className={css.error} role="alert">{error}</p>}
    </section>
  )
}

/** Every image of a session or a world in a grid, with what each file says about it; pictures can be added, described and marked reusable. */
export function GalleryView({ t, target }: { t: GalleryText; target: GalleryTarget }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [uploading, setUploading] = useState(false)
  const [notice, setNotice] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState<GalleryImage | undefined>()
  const [remaking, setRemaking] = useState<GalleryImage | undefined>()
  const [changing, setChanging] = useState<GalleryImage>()
  const [edit, setEdit] = useState<'repaint' | 'inpaint'>()
  useEffect(() => {
    if (target.kind !== 'sessions') return
    const abort = new AbortController()
    editKind(target, abort.signal).then(setEdit, () => { setEdit(undefined) })
    return () => { abort.abort() }
  }, [target.kind, target.id])
  const [describing, setDescribing] = useState<ReadonlySet<string>>(new Set())
  const [describeFailures, setDescribeFailures] = useState<Readonly<Record<string, string>>>({})

  const shownCount = useRef(PAGE)
  const read = useCallback((signal: AbortSignal, quiet = false, more = false) => {
    if (!quiet) setRefreshing(true)
    if (more) { setLoadingMore(true); setNotice(undefined) }
    const limit = more ? shownCount.current + PAGE : shownCount.current
    loadGalleryPage(target, { offset: 0, limit, filter }, signal).then(
      (contents) => {
        if (limit < shownCount.current) return
        shownCount.current = limit
        setLoad(current => (quiet && current.status === 'ready' && sameGallery(current.contents, contents) ? current : { status: 'ready', contents }))
        if (!quiet) setRefreshing(false)
        if (more) setLoadingMore(false)
      },
      (failure: unknown) => {
        if (!signal.aborted && more) setNotice(t('loadFailed', { message: messageOf(failure) }))
        if (!signal.aborted && !quiet) setLoad({ status: 'failed', message: messageOf(failure) })
        if (!quiet) setRefreshing(false)
        if (more) setLoadingMore(false)
      },
    )
  }, [target.kind, target.id, filter, t])

  useEffect(() => {
    shownCount.current = PAGE
  }, [target.kind, target.id, filter])

  useEffect(() => {
    const abort = new AbortController()
    read(abort.signal, load.status === 'ready')
    return () => { abort.abort() }
  }, [read])

  const waiting = awaitsDescriptions(target.kind, load.status === 'ready' ? load.contents : undefined)
  useEffect(() => {
    if (!waiting) return
    const abort = new AbortController()
    const timer = window.setInterval(() => { if (pageVisible()) read(abort.signal, true) }, POLL_MS)
    const off = onPageVisible(() => { read(abort.signal, true) })
    return () => { window.clearInterval(timer); off(); abort.abort() }
  }, [waiting, read])

  if (load.status === 'loading') return <p className={css.message}>{t('loading')}</p>
  if (load.status === 'failed') return <p className={css.message} role="alert">{t('loadFailed', { message: load.message })}</p>

  const add = async (files: FileList | null): Promise<void> => {
    if (files === null || files.length === 0) return
    setUploading(true)
    setNotice(undefined)
    for (const file of Array.from(files)) {
      try { await uploadImage(target, file, new AbortController().signal) } catch (failure) { setNotice(t('uploadFailed', { name: file.name, message: messageOf(failure) })) }
    }
    setUploading(false)
    read(new AbortController().signal)
  }
  const replace = (updated: GalleryImage): void => {
    setLoad(current => (current.status === 'ready' ? { status: 'ready', contents: { ...current.contents, images: current.contents.images.map(entry => (entry.path === updated.path ? updated : entry)) } } : current))
  }
  const mark = (image: GalleryImage, reusable: boolean): void => {
    updateImage(target, image.path, { reusable }, new AbortController().signal).then(replace, (failure: unknown) => { setNotice(t('updateFailed', { message: messageOf(failure) })) })
  }

  const describe = (image: GalleryImage): void => {
    setDescribing(current => new Set(current).add(image.path))
    setNotice(undefined)
    setDescribeFailures(({ [image.path]: _cleared, ...rest }) => rest)
    describeImage(target, image.path, new AbortController().signal).then(replace, (failure: unknown) => { setDescribeFailures(current => ({ ...current, [image.path]: messageOf(failure) })); setNotice(t('describeError', { message: messageOf(failure) })) }).finally(() => { setDescribing((current) => { const next = new Set(current); next.delete(image.path); return next }) })
  }

  const { images, failures, total, counts } = load.contents
  const labels = { description: t('description') ?? '', prompt: t('prompt') ?? '', negative: t('negative') ?? '', seed: t('seed') ?? '', steps: t('steps') ?? '', subjects: t('subjects') ?? '', reusable: t('reusable') ?? '', uploaded: t('uploaded') ?? '', dialog: t('dialog') ?? '', close: t('close') ?? '' }
  const shown = images
  return (
    <div className={css.page} data-testid="roleplay-gallery">
      <div className={css.toolbar}>
        <span className={css.count}>{t(total === 1 ? 'countOne' : 'countOther', { count: total })}</span>
        <div className={css.actions}>
          <select className={css.select} value={filter} aria-label={t('tab')} onChange={(event) => { setFilter(event.target.value as Filter) }}>
            <option value="all">{`${t('all')} (${counts.all})`}</option>
            <option value="transient">{`${t('scenes')} (${counts.transient})`}</option>
            <option value="reference">{`${t('references')} (${counts.reference})`}</option>
            <option value="uploaded">{`${t('uploaded')} (${counts.uploaded})`}</option>
          </select>
          <Button variant="outline" size="sm" disabled={uploading} onClick={() => { picker.current?.click() }}>{uploading ? t('uploading') : t('upload')}</Button>
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(event) => { void add(event.target.files); event.target.value = '' }} />
          <Button variant="outline" size="sm" icon={<IconRefresh />} disabled={refreshing || loadingMore} aria-busy={refreshing} onClick={() => { read(new AbortController().signal) }}>{refreshing ? t('refreshing') : t('refresh')}</Button>
        </div>
      </div>
      {target.kind === 'sessions' && <ImageJobs t={t} target={target} onDone={() => { read(new AbortController().signal) }} />}
      {notice !== undefined && <p className={css.error} role="alert">{notice}</p>}
      {shown.length === 0
        ? <p className={css.message}>{t(target.kind === 'worlds' ? 'emptyWorld' : 'empty')}</p>
        : (
          <ul className={css.grid}>
            {shown.map((image) => {
              const name = image.subjects.map(subject => subject.name).join(', ') || image.originalName || image.path
              const failed = describeFailures[image.path] ?? failures[image.path]
              return (
                <li key={image.path} className={css.cell}>
                  <div className={css.thumb}>
                    <MediaImage shown="thumb" src={imageUrl(target, image)} alt={name} details={image} labels={labels} className={css.image ?? ''} onOpenClassName={css.open ?? ''} />
                    <span className={css.caption}>{name}</span>
                    {(image.pending === true || image.unreadable !== true) && (
                      <div className={css.footer}>
                        {image.pending === true && (
                          <span role={failed === undefined ? undefined : 'alert'}>
                            <Tooltip label={failed === undefined ? t(target.kind === 'worlds' ? 'pendingWorld' : 'pending') : t('describeFailed', { message: failed })} openOnClick maxWidth={360}>
                              <button type="button" className={failed === undefined ? css.status : css.statusError} aria-label={failed === undefined ? t(target.kind === 'worlds' ? 'pendingWorld' : 'pending') : t('describeFailed', { message: failed })}><IconInfo /></button>
                            </Tooltip>
                          </span>
                        )}
                        <span className={css.buttons}>
                          {image.unreadable !== true && <Button variant="outline" size="sm" onClick={() => { setEditing(image) }}>{t('edit')}</Button>}
                          {image.unreadable !== true && target.kind === 'sessions' && image.purpose === 'transient' && image.origin === 'generated' && image.prompt !== undefined && <Button variant="outline" size="sm" onClick={() => { setRemaking(image) }}>{t('remake')}</Button>}
                          {image.unreadable !== true && target.kind === 'sessions' && edit !== undefined && image.purpose === 'transient' && image.origin === 'generated' && <Button variant="outline" size="sm" onClick={() => { setChanging(image) }}>{t('change')}</Button>}
                          {image.unreadable !== true && target.kind === 'worlds' && <Button variant="outline" size="sm" disabled={describing.has(image.path)} onClick={() => { describe(image) }}>{describing.has(image.path) ? t('describing') : t('describeNow')}</Button>}
                        </span>
                      </div>
                    )}
                    {image.origin === 'generated' && image.unreadable !== true && (
                      <label className={css.reusable} title={t('reusableHint')}>
                        <input type="checkbox" checked={image.reusable} onChange={(event) => { mark(image, event.target.checked) }} />
                        {t('reusable')}
                      </label>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      {shown.length < total && <div className={css.more}><Button variant="outline" size="sm" disabled={refreshing || loadingMore} aria-busy={loadingMore} onClick={() => { read(new AbortController().signal, true, true) }}>{`${t('more')} (${shown.length}/${total})`}</Button></div>}
      {changing !== undefined && edit !== undefined && <ChangeDialog t={t} image={changing} src={imageUrl(target, changing)} edit={edit} onClose={() => { setChanging(undefined) }} onChange={async (change) => { await changeImage(target, changing.path, change, new AbortController().signal); read(new AbortController().signal) }} />}
      {remaking !== undefined && <RemakeDialog t={t} image={remaking} onClose={() => { setRemaking(undefined) }} onMake={async (change) => { await remakeImage(target, remaking.path, change.prompt === (remaking.prompt ?? '').trim() ? { sameSeed: change.sameSeed } : change, new AbortController().signal); read(new AbortController().signal) }} />}
      {editing !== undefined && <EditDialog t={t} image={editing} onClose={() => { setEditing(undefined) }} onSave={async (update) => { replace(await updateImage(target, editing.path, update, new AbortController().signal)) }} />}
    </div>
  )
}
