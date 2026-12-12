import { useEffect, useState } from 'react'
import type { CalibrationModel, CalibrationRequest, CalibrationStatus, PerformanceDefaults } from '../../shared/calibration.ts'
import { Button } from '../ui/Button.tsx'
import { Modal } from '../ui/Modal.tsx'
import { calibrationModels, calibrationStatus, startCalibration, stopCalibration } from './calibration-api.ts'
import type { CalibrationKey } from './calibration-locales.ts'

const POLL_MS = 2000

export function CalibrationCard({ text, current, writable, apply }: { text: (key: CalibrationKey, variables?: Record<string, string | number>) => string; current: PerformanceDefaults; writable: boolean; apply: (values: Partial<PerformanceDefaults>) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [models, setModels] = useState<CalibrationModel[]>([])
  const [chosen, setChosen] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [mode, setMode] = useState<CalibrationRequest['mode']>('quick')
  const [status, setStatus] = useState<CalibrationStatus>({ state: 'idle' })
  const [selected, setSelected] = useState({ characterConcurrency: true, workingTokens: true, retainRatio: true })
  const [applying, setApplying] = useState(false)
  const [message, setMessage] = useState('')

  const read = (): void => { void calibrationStatus().then(setStatus, error => { setStatus({ state: 'failed', error: error instanceof Error ? error.message : String(error) }) }) }
  useEffect(() => {
    if (!open) return undefined
    const abort = new AbortController()
    void Promise.all([calibrationModels(abort.signal), calibrationStatus(abort.signal)]).then(([found, state]) => { setModels(found); setStatus(state); if (chosen === '' && found[0] !== undefined) setChosen(`${found[0].provider}/${found[0].model}`) }, () => undefined)
    return () => { abort.abort() }
  }, [open])
  useEffect(() => {
    if (!open || status.state !== 'running') return undefined
    const timer = setInterval(read, POLL_MS)
    return () => { clearInterval(timer) }
  }, [open, status.state])

  const model = models.find(entry => `${entry.provider}/${entry.model}` === chosen)
  const report = status.state === 'done' ? status.report : status.state === 'idle' ? status.report : status.state === 'stopped' ? status.report : undefined
  const begin = (): void => {
    if (model === undefined) return
    setMessage('')
    void startCalibration({ provider: model.provider, model: model.model, mode, ...(reasoning === '' ? {} : { reasoning }) }).then(setStatus, error => { setStatus({ state: 'failed', error: error instanceof Error ? error.message : String(error) }) })
  }
  const applySelected = (): void => {
    if (report === undefined) return
    const suggested = report.recommendation.values
    const values: Partial<PerformanceDefaults> = {}
    if (selected.characterConcurrency) values.characterConcurrency = suggested.characterConcurrency
    if (selected.workingTokens) values.workingTokens = suggested.workingTokens
    if (selected.retainRatio) values.retainRatio = suggested.retainRatio
    setApplying(true); setMessage('')
    void apply(values).then(ok => { setApplying(false); setMessage(ok ? text('applied') : text('failed', { message: 'the configuration changed; review and try again' })) }, error => { setApplying(false); setMessage(text('failed', { message: error instanceof Error ? error.message : String(error) })) })
  }

  const row = (key: keyof typeof selected, label: CalibrationKey, now: string, suggested: string) => <tr><td><input type="checkbox" checked={selected[key]} onChange={event => { setSelected(value => ({ ...value, [key]: event.target.checked })) }} /></td><th>{text(label)}</th><td>{now}</td><td>{suggested}</td></tr>
  return <section>
    <h3>{text('title')}</h3><p>{text('help')}</p><Button variant="outline" disabled={!writable} onClick={() => { setOpen(true) }}>{text('start')}</Button>
    <Modal open={open} onClose={() => { setOpen(false) }} title={text('title')} closeLabel={text('close')} footer={status.state === 'running'
      ? <><Button variant="ghost" onClick={() => { setOpen(false) }}>{text('close')}</Button><Button variant="primary" onClick={() => { void stopCalibration().then(setStatus) }}>{text('stop')}</Button></>
      : <Button variant="ghost" onClick={() => { setOpen(false) }}>{text('close')}</Button>}>
      <p>{text('help')}</p>
      {status.state !== 'running' && <><label>{text('model')} <select value={chosen} onChange={event => { setChosen(event.target.value); setReasoning('') }}>{models.map(entry => <option key={`${entry.provider}/${entry.model}`} value={`${entry.provider}/${entry.model}`}>{entry.name}</option>)}</select></label> <label>{text('reasoning')} <select value={reasoning} onChange={event => { setReasoning(event.target.value) }}><option value="">{text('none')}</option>{model?.reasoning.map(level => <option key={level} value={level}>{level}</option>)}</select></label> <label><input type="radio" checked={mode === 'quick'} onChange={() => { setMode('quick') }} />{text('quick')}</label> <label><input type="radio" checked={mode === 'full'} onChange={() => { setMode('full') }} />{text('full')}</label> <Button variant="primary" disabled={model === undefined} onClick={begin}>{text('start')}</Button></>}
      {status.state === 'running' && <p role="status">{text('running', { completed: status.completed, total: status.total, step: status.step })}</p>}
      {status.state === 'failed' && <p role="alert">{text('failed', { message: status.error })}</p>}
      {report !== undefined && <section><h3>{text('result')}</h3><p>{text('futureStories')}</p><table><thead><tr><th /><th /><th>{text('current')}</th><th>{text('suggested')}</th></tr></thead><tbody>
        {row('characterConcurrency', 'characters', String(current.characterConcurrency), String(report.recommendation.values.characterConcurrency))}
        {row('workingTokens', 'working', String(current.workingTokens), String(report.recommendation.values.workingTokens))}
        {row('retainRatio', 'retain', `${Math.round(current.retainRatio * 100)}%`, `${Math.round(report.recommendation.values.retainRatio * 100)}%`)}
        <tr><td /><th>{text('background')}</th><td colSpan={2}>{report.recommendation.backgroundConcurrent === undefined ? '—' : String(report.recommendation.backgroundConcurrent)} · {text('backgroundAdvisory')}</td></tr>
      </tbody></table><Button variant="primary" disabled={applying || !Object.values(selected).some(Boolean)} onClick={applySelected}>{applying ? text('applying') : text('apply')}</Button></section>}
      {message !== '' && <p role="status">{message}</p>}
    </Modal>
  </section>
}
