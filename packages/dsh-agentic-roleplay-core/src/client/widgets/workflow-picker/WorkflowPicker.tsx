import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../ui/Button.tsx'
import type { WorkflowParamView, WorkflowReport, WorkflowValue, WorkflowValues } from '../../../shared/image-workflows.ts'
import { chooseWorkflow, inspectWorkflow, loadWorkflows, removeWorkflow, saveWorkflow, WorkflowRequestError, type WorkflowLibraryView, type WorkflowScope } from './workflows-api.ts'
import type { WorkflowPickerKey } from './locales.ts'
import css from './WorkflowPicker.module.css'

type Translate = (key: WorkflowPickerKey, values?: Record<string, string | number>) => string

const problemsOf = (error: unknown): string[] => (error instanceof WorkflowRequestError ? error.problems : [error instanceof Error ? error.message : String(error)])

/** A value as the form holds it: text for the inputs, a flag for a switch; empty text means the workflow's default. */
type Draft = Record<string, string | boolean>

function draftOf(params: readonly WorkflowParamView[], values: WorkflowValues): Draft {
  return Object.fromEntries(params.map(param => [param.name, param.type === 'boolean' ? (values[param.name] ?? param.default ?? false) === true : values[param.name] === undefined ? '' : String(values[param.name])]))
}

function valuesOf(params: readonly WorkflowParamView[], draft: Draft): WorkflowValues {
  const values: WorkflowValues = {}
  for (const param of params) {
    const entry = draft[param.name]
    if (entry === undefined) continue
    if (param.type === 'boolean') { if (entry !== (param.default ?? false)) values[param.name] = entry === true; continue }
    const text = String(entry).trim()
    if (text === '') continue
    const value: WorkflowValue = param.type === 'integer' || param.type === 'number' ? Number(text) : text
    values[param.name] = value
  }
  return values
}

/**
 * The workflow a world's or a story's pictures are drawn with and the values it sets, from the library the image service reads; and, for the
 * world and the root, adding a workflow file to that library. Each value is offered as the image service reads the workflow on this install,
 * so a model file can only be one that is installed.
 */
export function WorkflowPicker({ scope, t, disabled }: { scope: WorkflowScope; t: Translate; disabled?: boolean }) {
  const [view, setView] = useState<WorkflowLibraryView>()
  const [workflow, setWorkflow] = useState('')
  const [report, setReport] = useState<WorkflowReport>()
  const [draft, setDraft] = useState<Draft>({})
  const [problems, setProblems] = useState<string[]>([])
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const [name, setName] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const key = scope.kind === 'root' ? 'root' : `${scope.kind}:${scope.id}`

  useEffect(() => {
    const abort = new AbortController()
    loadWorkflows(scope, abort.signal).then(
      (next) => { setView(next); setWorkflow(next.choice?.workflow ?? ''); setProblems([]) },
      (error: unknown) => { if (!abort.signal.aborted) setProblems(problemsOf(error)) },
    )
    return () => { abort.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version])

  useEffect(() => {
    setReport(undefined)
    setProblems([])
    if (view === undefined || workflow === '' || !view.service.takesWorkflows) return
    const abort = new AbortController()
    const chosen = view.choice?.workflow === workflow ? view.choice.params : {}
    inspectWorkflow(scope, workflow, chosen, abort.signal).then(
      (next) => { setReport(next); setDraft(draftOf(next.params, chosen)); setProblems(next.problems) },
      (error: unknown) => { if (!abort.signal.aborted) setProblems(problemsOf(error)) },
    )
    return () => { abort.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, workflow])

  const values = useMemo(() => (report === undefined ? {} : valuesOf(report.params, draft)), [report, draft])
  if (view === undefined) return problems.length === 0 ? null : <p className={css.error} role="alert">{t('wf_loadFailed', { message: problems.join('; ') })}</p>

  const run = (work: Promise<unknown>, done: string): void => {
    setBusy(true); setStatus(undefined)
    work.then(
      () => { setStatus(done); setProblems([]); setVersion(number => number + 1) },
      (error: unknown) => { setProblems(problemsOf(error)) },
    ).finally(() => { setBusy(false) })
  }
  const save = (): void => {
    if (scope.kind === 'root') return
    run(chooseWorkflow(scope, { workflow, params: values }, new AbortController().signal), t('wf_saved'))
  }
  const add = (): void => {
    const chosen = file.current?.files?.[0]
    if (chosen === undefined || name.trim() === '') return
    run(saveWorkflow(scope, name.trim(), chosen, new AbortController().signal).then(() => { setName(''); if (file.current !== null) file.current.value = '' }), t('wf_added', { name: name.trim() }))
  }
  const own = scope.kind === 'root' ? 'root' : scope.kind

  return (
    <section className={css.root} data-testid="roleplay-workflow-picker">
      <h3 className={css.title}>{t('wf_title')}</h3>
      <p className={css.help}>{scope.kind === 'root' ? t('wf_helpRoot') : t('wf_help')}</p>
      {!view.service.takesWorkflows && <p className={css.note}>{t('wf_noService')}</p>}
      {scope.kind !== 'root' && (
        <>
          <label className={css.field}>
            <span className={css.label}>{t('wf_choose')}</span>
            <select className={css.control} value={workflow} disabled={disabled === true || busy} onChange={(event) => { setWorkflow(event.target.value); setStatus(undefined) }}>
              <option value="">{t('wf_serviceOwn')}</option>
              {view.workflows.map(entry => <option key={entry.name} value={entry.name} disabled={!view.service.takesWorkflows || (view.service.format !== undefined && entry.format !== '' && entry.format !== view.service.format)}>{entry.name} · {t(`wf_layer_${entry.layer}`)}</option>)}
            </select>
          </label>
          {report !== undefined && report.params.length > 0 && (
            <div className={css.params}>
              {report.params.map(param => (
                param.type === 'boolean'
                  ? <label key={param.name} className={css.check}><input type="checkbox" checked={draft[param.name] === true} disabled={disabled === true || busy} onChange={(event) => { setDraft({ ...draft, [param.name]: event.target.checked }) }} />{param.label ?? param.name}</label>
                  : (
                      <label key={param.name} className={css.field}>
                        <span className={css.label}>{param.label ?? param.name}</span>
                        {param.choices !== undefined
                          ? (
                              <select className={css.control} value={String(draft[param.name] ?? '')} disabled={disabled === true || busy} onChange={(event) => { setDraft({ ...draft, [param.name]: event.target.value }) }}>
                                <option value="">{t('wf_default', { value: param.default === null ? '—' : String(param.default) })}</option>
                                {param.choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
                              </select>
                            )
                          : <input className={css.control} type={param.type === 'string' ? 'text' : 'number'} step={param.type === 'integer' ? 1 : 'any'} min={param.min} max={param.max} placeholder={t('wf_default', { value: param.default === null ? '—' : String(param.default) })} value={String(draft[param.name] ?? '')} disabled={disabled === true || busy} onChange={(event) => { setDraft({ ...draft, [param.name]: event.target.value }) }} />}
                      </label>
                    )
              ))}
            </div>
          )}
          {report !== undefined && report.notes.map(note => <p key={note} className={css.note}>{note}</p>)}
          <div className={css.actions}>
            <Button variant="outline" size="sm" disabled={disabled === true || busy} onClick={save}>{t('wf_save')}</Button>
          </div>
        </>
      )}
      {scope.kind !== 'story' && (
        <>
          <ul className={css.list} aria-label={t('wf_library')}>
            {view.workflows.map(entry => (
              <li key={entry.name}>
                <span>{entry.name}</span>
                <span className={css.layer}>{t(`wf_layer_${entry.layer}`)}{entry.replaces.length > 0 ? ` · ${t('wf_replaces', { layers: entry.replaces.map(layer => t(`wf_layer_${layer}`)).join(', ') })}` : ''}</span>
                {entry.layer === own && <Button variant="ghost" size="sm" disabled={disabled === true || busy} onClick={() => { run(removeWorkflow(scope, entry.name, new AbortController().signal), t('wf_removed', { name: entry.name })) }}>{t('wf_remove')}</Button>}
              </li>
            ))}
          </ul>
          {view.service.takesWorkflows && (
            <div className={css.actions}>
              <input className={css.control} style={{ width: 180 }} aria-label={t('wf_name')} placeholder={t('wf_name')} value={name} disabled={disabled === true || busy} onChange={(event) => { setName(event.target.value) }} />
              <input ref={file} type="file" accept=".json,application/json" aria-label={t('wf_file')} disabled={disabled === true || busy} />
              <Button variant="outline" size="sm" disabled={disabled === true || busy || name.trim() === ''} onClick={add}>{t('wf_add')}</Button>
            </div>
          )}
          {view.service.takesWorkflows && <p className={css.help}>{t('wf_addHelp')}</p>}
        </>
      )}
      {status !== undefined && <p className={css.note} role="status">{status}</p>}
      {problems.length > 0 && <p className={css.error} role="alert">{t('wf_failed', { message: problems.join('; ') })}</p>}
    </section>
  )
}
