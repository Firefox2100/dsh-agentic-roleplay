import { useEffect, useState } from 'react'
import { WorkflowPicker } from '../widgets/workflow-picker/WorkflowPicker.tsx'
import { Button } from '../ui/Button.tsx'
import type { AlternateOpeningText, WorldInfo, WorldInfoEdit } from '../../shared/world-info.ts'
import type { OpeningPart } from '../../shared/opening.ts'
import { OpeningEditor } from './OpeningEditor.tsx'
import { WorldCover } from './WorldCover.tsx'
import type { Translate } from './WorldEditor.tsx'
import type { PresetSummary } from '../../shared/presets.ts'
import type { LorebookSummary } from '../../shared/lorebooks.ts'
import { listLorebooks } from '../lorebooks-api.ts'
import { listPresets } from '../presets-api.ts'
import { SamplingFields, samplingOfTexts, samplingTexts, type SamplingTexts } from '../widgets/sampling-fields/SamplingFields.tsx'
import { draftOfQuestions, questionsOfDraft, type QuestionDraft } from './questions-draft.ts'
import { QuestionsEditor } from './QuestionsEditor.tsx'
import { loadCast, loadInfo, saveInfo } from './world-files-api.ts'
import css from './CharactersPanel.module.css'
import { ART_DIRECTION_DEFAULTS, MAX_PROMPT_TOKENS, MAX_STEPS, PROMPT_STYLES, sizeProblem, type ArtDirection } from '../../shared/art-direction.ts'

interface Draft { name: string; description: string; tags: string; rules: string; opening: string; openingParts?: OpeningPart[]; authorName: string; authorUrl: string; timeZone: string; startingTime: string; version: string; language: string; autonomy: boolean; preset: string; lorebooks: string[]; sampling: SamplingTexts; art: ArtTexts; alternates: AlternateOpeningText[]; questions: QuestionDraft[] }

const draftOf = (info: WorldInfo): Draft => ({ name: info.name, description: info.description, tags: info.tags.join(', '), rules: info.rules.join('\n'), opening: info.opening, ...(info.openingParts === undefined ? {} : { openingParts: info.openingParts }), authorName: info.authorName, authorUrl: info.authorUrl, timeZone: info.timeZone, startingTime: info.startingTime, version: info.version, language: info.language, autonomy: info.autonomy, preset: info.preset, lorebooks: info.lorebooks, sampling: samplingTexts(info.sampling), art: artTexts(info.artDirection), alternates: info.alternateOpenings, questions: draftOfQuestions(info.startQuestions) })
type ArtTexts = Record<keyof ArtDirection, string>
const ART_FIELDS = ['style', 'setting', 'negative', 'quality', 'promptStyle', 'promptTokens', 'portraitSize', 'wideSize', 'squareSize', 'steps'] as const
const COUNTS = { steps: MAX_STEPS, promptTokens: MAX_PROMPT_TOKENS } as const
const ART_LABELS = { style: 'infoArtStyle', setting: 'infoArtSetting', negative: 'infoArtNegative', quality: 'infoArtQuality', portraitSize: 'infoArtPortrait', wideSize: 'infoArtWide', squareSize: 'infoArtSquare', steps: 'infoArtSteps', promptStyle: 'infoArtPromptStyle', promptTokens: 'infoArtPromptTokens' } as const
const STYLE_LABELS = { natural: 'infoArtNatural', tags: 'infoArtTags', mixed: 'infoArtMixed' } as const
const artTexts = (direction: Partial<ArtDirection>): ArtTexts => Object.fromEntries(ART_FIELDS.map(field => [field, direction[field] === undefined ? '' : String(direction[field])])) as ArtTexts
/** What the file is given: an empty field is not chosen, so a story takes the default. */
const artOfTexts = (texts: ArtTexts): Partial<ArtDirection> => Object.fromEntries(ART_FIELDS.flatMap(field => (texts[field].trim() === '' ? [] : [[field, field in COUNTS ? Number(texts[field].trim()) : texts[field].trim()]]))) as Partial<ArtDirection>
const fieldInvalid = (texts: ArtTexts, field: keyof ArtTexts): boolean => {
  const text = texts[field].trim()
  if (text === '') return false
  if (field === 'steps' || field === 'promptTokens') return !/^\d{1,4}$/.test(text) || Number(text) > COUNTS[field]
  return (field === 'portraitSize' || field === 'wideSize' || field === 'squareSize') && sizeProblem(text) !== undefined
}
const artProblem = (texts: ArtTexts): boolean => ART_FIELDS.some(field => fieldInvalid(texts, field))
const lines = (value: string): string[] => value.split('\n').map(line => line.trim()).filter(line => line !== '')
const words = (value: string): string[] => value.split(/[,，]/).map(tag => tag.trim()).filter(tag => tag !== '')

/** The edit that turns the saved fields into the drafted ones: only what changed. */
function changes(saved: Draft, draft: Draft): WorldInfoEdit {
  const edit: Record<string, unknown> = {}
  for (const key of ['name', 'description', 'authorName', 'authorUrl', 'timeZone', 'startingTime', 'version', 'language', 'preset'] as const) if (draft[key].trim() !== saved[key].trim()) edit[key] = draft[key]
  if (draft.openingParts !== undefined) { if (JSON.stringify(draft.openingParts) !== JSON.stringify(saved.openingParts)) edit['openingParts'] = draft.openingParts }
  else if (saved.openingParts !== undefined || draft.opening.trim() !== saved.opening.trim()) edit['opening'] = draft.opening
  if (draft.autonomy !== saved.autonomy) edit['autonomy'] = draft.autonomy
  if (JSON.stringify(draft.lorebooks) !== JSON.stringify(saved.lorebooks)) edit['lorebooks'] = draft.lorebooks
  if (JSON.stringify(samplingOfTexts(draft.sampling)) !== JSON.stringify(samplingOfTexts(saved.sampling))) edit['sampling'] = samplingOfTexts(draft.sampling)
  if (JSON.stringify(artOfTexts(draft.art)) !== JSON.stringify(artOfTexts(saved.art))) edit['artDirection'] = artOfTexts(draft.art)
  if (JSON.stringify(words(draft.tags)) !== JSON.stringify(words(saved.tags))) edit['tags'] = words(draft.tags)
  if (JSON.stringify(lines(draft.rules)) !== JSON.stringify(lines(saved.rules))) edit['rules'] = lines(draft.rules)
  const cleaned = (list: Draft['alternates']) => list.map(entry => ({ title: entry.title.trim(), ...(entry.parts === undefined ? { text: entry.text.trim() } : { parts: entry.parts }), ...((entry.character ?? '') === '' ? {} : { character: entry.character }) })).filter(entry => ('text' in entry ? entry.text !== '' : entry.parts.some(part => part.type === 'image' || part.text.trim() !== '')))
  if (JSON.stringify(cleaned(draft.alternates)) !== JSON.stringify(cleaned(saved.alternates))) edit['alternateOpenings'] = cleaned(draft.alternates)
  if (JSON.stringify(questionsOfDraft(draft.questions)) !== JSON.stringify(questionsOfDraft(saved.questions))) edit['startQuestions'] = questionsOfDraft(draft.questions)
  return edit as WorldInfoEdit
}

/** What the world says about itself: its name, description, tags, rules, opening, author and the start of its story clock. */
export function InfoPanel({ t, worldId, onSaved, actions }: { t: Translate; worldId: string; onSaved: () => void; actions: React.ReactNode }) {
  const [info, setInfo] = useState<WorldInfo>()
  const [saved, setSaved] = useState<Draft>()
  const [draft, setDraft] = useState<Draft>()
  const [status, setStatus] = useState<{ state: 'idle' | 'saving' | 'saved' | 'failed'; message?: string }>({ state: 'idle' })
  const [playable, setPlayable] = useState<{ id: string; name: string }[]>([])
  const [cast, setCast] = useState<{ id: string; name: string }[]>([])
  const [presets, setPresets] = useState<PresetSummary[]>([])
  const [books, setBooks] = useState<LorebookSummary[]>([])
  useEffect(() => {
    const abort = new AbortController()
    listPresets(abort.signal).then(setPresets, () => undefined)
    listLorebooks(abort.signal).then(setBooks, () => undefined)
    return () => { abort.abort() }
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    loadCast(worldId, abort.signal).then((people) => { setCast(people.map(({ id, name }) => ({ id, name }))); setPlayable(people.filter(person => person.playable).map(({ id, name }) => ({ id, name }))) }, () => undefined)
    return () => { abort.abort() }
  }, [worldId])

  useEffect(() => {
    const abort = new AbortController()
    loadInfo(worldId, abort.signal).then((value) => { setInfo(value); setSaved(draftOf(value)); setDraft(draftOf(value)) }, (failure: unknown) => { if (!abort.signal.aborted) setStatus({ state: 'failed', message: failure instanceof Error ? failure.message : String(failure) }) })
    return () => { abort.abort() }
  }, [worldId])

  if (info === undefined || saved === undefined || draft === undefined) return <p className={css.empty} role={status.state === 'failed' ? 'alert' : undefined}>{status.state === 'failed' ? t('saveFailed', { message: status.message ?? '' }) : t('editorLoading')}</p>

  const edit = changes(saved, draft)
  const dirty = Object.keys(edit).length > 0
  const setBooksDraft = (lorebooks: string[]): void => { setDraft({ ...draft, lorebooks }); setStatus({ state: 'idle' }) }
  const set = (key: Exclude<keyof Draft, 'openingParts' | 'alternates' | 'lorebooks' | 'sampling' | 'art' | 'questions' | 'autonomy'>, value: string): void => { setDraft({ ...draft, [key]: value }); setStatus({ state: 'idle' }) }
  const setAlternates = (alternates: Draft['alternates']): void => { setDraft({ ...draft, alternates }); setStatus({ state: 'idle' }) }
  const save = (): void => {
    setStatus({ state: 'saving' })
    saveInfo(worldId, edit, new AbortController().signal).then((value) => { setInfo(value); setSaved(draftOf(value)); setDraft(draftOf(value)); setStatus({ state: 'saved' }); onSaved() }, (failure: unknown) => { setStatus({ state: 'failed', message: failure instanceof Error ? failure.message : String(failure) }) })
  }
  const field = (key: Exclude<keyof Draft, 'openingParts' | 'alternates' | 'lorebooks' | 'sampling' | 'art' | 'questions' | 'autonomy'>, label: Parameters<Translate>[0], help?: Parameters<Translate>[0], options: { rows?: number; wide?: boolean; placeholder?: string; disabled?: boolean } = {}) => (
    <label className={`${css.field} ${options.wide === true || options.rows !== undefined ? css.wide : ''}`}>
      <span className={css.label}>{t(label)}</span>
      {options.rows === undefined
        ? <input className={css.nameInput} value={draft[key]} placeholder={options.placeholder} disabled={options.disabled} onChange={(event) => { set(key, event.target.value) }} />
        : <textarea className={css.area} rows={options.rows} value={draft[key]} disabled={options.disabled} onChange={(event) => { set(key, event.target.value) }} />}
      {help !== undefined && <span className={css.help}>{t(help)}</span>}
    </label>
  )
  return (
    <div className={css.panel} data-testid="roleplay-world-info">
      <div className={css.tabs}><span className={css.tabsSpace} />{actions}</div>
      {(dirty || status.state !== 'idle') && (
        <div className={css.bar} role="status">
          <span className={status.state === 'failed' ? css.error : css.barText}>{status.state === 'failed' ? t('saveFailed', { message: status.message ?? '' }) : dirty ? t('unsaved') : t('saved')}</span>
          {dirty && <Button variant="ghost" size="sm" onClick={() => { setDraft(saved); setStatus({ state: 'idle' }) }}>{t('reset')}</Button>}
          {dirty && <Button variant="primary" size="sm" disabled={status.state === 'saving' || draft.name.trim() === '' || artProblem(draft.art)} onClick={save}>{status.state === 'saving' ? t('saving') : t('save')}</Button>}
        </div>
      )}
      <div className={css.body}>
        <article className={css.sheet}>
          <section className={css.section}>
            <div className={css.grid}>
              {field('name', 'name')}
              {field('tags', 'infoTags', 'infoTagsHelp')}
              <WorldCover t={t} worldId={worldId} onSaved={onSaved} />
              {field('description', 'description', undefined, { rows: 5 })}
              {field('rules', 'infoRules', 'infoRulesHelp', { rows: 5 })}
              <div className={`${css.field} ${css.wide}`}>
                <span className={css.label}>{t('infoOpening')}</span>
                <OpeningEditor t={t} characters={cast} worldId={worldId} rows={8} value={{ text: draft.opening, ...(draft.openingParts === undefined ? {} : { parts: draft.openingParts }) }} onChange={(value) => { const { openingParts: _dropped, ...rest } = draft; setDraft({ ...rest, opening: value.text, ...(value.parts === undefined ? {} : { openingParts: value.parts }) }); setStatus({ state: 'idle' }) }} />
                <span className={css.help}>{t('infoOpeningHelp')}</span>
              </div>
            </div>
          </section>
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{t('infoAlternates')}</h3>
            <span className={css.help}>{t('infoAlternatesHelp')}</span>
            {draft.alternates.map((entry, index) => (
              <div className={css.grid} key={index} data-testid="roleplay-alternate-opening">
                <label className={css.field}>
                  <span className={css.label}>{t('infoAlternateTitle')}</span>
                  <input className={css.nameInput} value={entry.title} onChange={(event) => { setAlternates(draft.alternates.map((item, at) => (at === index ? { ...item, title: event.target.value } : item))) }} />
                </label>
                <div className={`${css.field} ${css.wide}`}>
                  <span className={css.label}>{t('infoAlternateText')}</span>
                  <OpeningEditor t={t} characters={cast} worldId={worldId} rows={5} value={{ text: entry.text, ...(entry.parts === undefined ? {} : { parts: entry.parts }) }} onChange={(value) => { setAlternates(draft.alternates.map((item, at) => (at === index ? { title: item.title, text: value.text, ...(value.parts === undefined ? {} : { parts: value.parts }), ...(item.character === undefined ? {} : { character: item.character }) } : item))) }} />
                </div>
                <label className={css.field}>
                  <span className={css.label}>{t('infoAlternateFor')}</span>
                  <select className={css.select} value={entry.character ?? ''} onChange={(event) => { setAlternates(draft.alternates.map((item, at) => (at === index ? { ...item, character: event.target.value } : item))) }}>
                    <option value="">{t('infoAlternateAny')}</option>
                    {playable.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                    {entry.character !== undefined && entry.character !== '' && !playable.some(character => character.id === entry.character) && <option value={entry.character}>{entry.character}</option>}
                  </select>
                </label>
                <Button variant="ghost" size="sm" onClick={() => { setAlternates(draft.alternates.filter((_, at) => at !== index)) }}>{t('infoAlternateRemove')}</Button>
              </div>
            ))}
            <Button variant="ghost" size="sm" onClick={() => { setAlternates([...draft.alternates, { title: '', text: '' }]) }}>{t('infoAlternateAdd')}</Button>
          </section>
          <QuestionsEditor t={t} questions={draft.questions} openings={draft.alternates} onChange={(questions) => { setDraft({ ...draft, questions }); setStatus({ state: 'idle' }) }} />
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{t('infoStory')}</h3>
            <div className={css.grid}>
              {field('authorName', 'infoAuthor')}
              {field('version', 'infoVersion', 'infoVersionHelp', { placeholder: '1.0' })}
              {field('authorUrl', 'infoAuthorUrl', undefined, { placeholder: 'https://' })}
              {field('language', 'infoLanguage', 'infoLanguageHelp', { placeholder: 'en, zh, ja' })}
              {field('timeZone', 'infoTimeZone', 'infoTimeZoneHelp', { placeholder: 'Europe/London' })}
              {field('startingTime', 'infoStartingTime', 'infoStartingTimeHelp', { placeholder: '1912-04-14T23:40:00' })}
              <label className={css.field}>
                <span className={css.label}>{t('infoAutonomy')}</span>
                <input type="checkbox" checked={draft.autonomy} data-testid="roleplay-world-autonomy" onChange={(event) => { setDraft({ ...draft, autonomy: event.target.checked }); setStatus({ state: 'idle' }) }} />
                <span className={css.help}>{t('infoAutonomyHelp')}</span>
              </label>
              <label className={css.field}>
                <span className={css.label}>{t('infoPreset')}</span>
                <select className={css.select} value={draft.preset} data-testid="roleplay-world-preset" onChange={(event) => { set('preset', event.target.value) }}>
                  <option value="">{t('infoPresetNone')}</option>
                  {presets.map(entry => <option key={entry.name} value={entry.name} disabled={entry.problems.length > 0}>{entry.title}</option>)}
                  {draft.preset !== '' && !presets.some(entry => entry.name === draft.preset) && <option value={draft.preset}>{t('infoPresetMissing', { name: draft.preset })}</option>}
                </select>
                <span className={css.help}>{t('infoPresetHelp')}</span>
              </label>
              <fieldset className={css.field} data-testid="roleplay-world-lorebooks">
                <legend className={css.label}>{t('infoLorebooks')}</legend>
                {books.map(entry => (
                  <label key={entry.name}>
                    <input type="checkbox" checked={draft.lorebooks.includes(entry.name)} disabled={entry.problems.length > 0} onChange={(event) => { setBooksDraft(event.target.checked ? [...draft.lorebooks, entry.name] : draft.lorebooks.filter(name => name !== entry.name)) }} />
                    {' '}{entry.title}
                  </label>
                ))}
                {draft.lorebooks.filter(name => !books.some(entry => entry.name === name)).map(name => <span key={name} className={css.help}>{t('infoLorebookMissing', { name })}</span>)}
                <span className={css.help}>{t('infoLorebooksHelp')}</span>
              </fieldset>
            </div>
            <div className={css.field} data-testid="roleplay-world-sampling">
              <span className={css.label}>{t('infoSampling')}</span>
              <SamplingFields texts={draft.sampling} t={t} onChange={(sampling) => { setDraft({ ...draft, sampling }); setStatus({ state: 'idle' }) }} />
            </div>
            <div className={`${css.field} ${css.wide}`} data-testid="roleplay-world-art">
              <span className={css.label}>{t('infoArt')}</span>
              {ART_FIELDS.map(field => (
                <label key={field} className={css.field}>
                  <span className={css.label}>{t(ART_LABELS[field])}</span>
                  {field === 'promptStyle'
                    ? <select className={css.select} value={draft.art.promptStyle} onChange={(event) => { setDraft({ ...draft, art: { ...draft.art, promptStyle: event.target.value } }); setStatus({ state: 'idle' }) }}>
                        <option value="">{t('infoArtStyleDefault')}</option>
                        {PROMPT_STYLES.map(style => <option key={style} value={style}>{t(STYLE_LABELS[style])}</option>)}
                      </select>
                    : field === 'style' || field === 'negative'
                    ? <textarea className={css.area} rows={2} value={draft.art[field]} onChange={(event) => { setDraft({ ...draft, art: { ...draft.art, [field]: event.target.value } }); setStatus({ state: 'idle' }) }} />
                    : <input className={css.nameInput} aria-invalid={fieldInvalid(draft.art, field)} value={draft.art[field]} placeholder={field === 'steps' || field === 'promptTokens' ? '0' : field.endsWith('Size') ? ART_DIRECTION_DEFAULTS[field] : ''} onChange={(event) => { setDraft({ ...draft, art: { ...draft.art, [field]: event.target.value } }); setStatus({ state: 'idle' }) }} />}
                  {fieldInvalid(draft.art, field) && <span className={css.error}>{t(field === 'steps' ? 'infoArtStepsInvalid' : field === 'promptTokens' ? 'infoArtTokensInvalid' : 'infoArtSizeInvalid')}</span>}
                </label>
              ))}
              <span className={css.help}>{t('infoArtHelp')}</span>
            </div>
            <div className={`${css.field} ${css.wide}`}>
              <WorkflowPicker scope={{ kind: 'world', id: worldId }} t={t} />
            </div>
          </section>
        </article>
      </div>
    </div>
  )
}
