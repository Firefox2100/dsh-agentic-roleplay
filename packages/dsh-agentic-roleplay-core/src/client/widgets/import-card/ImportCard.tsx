import { useState } from 'react'
import { Tooltip } from '../../ui/Tooltip.tsx'
import { Switch } from '../../ui/Switch.tsx'
import { Button } from '../../ui/Button.tsx'
import { Input } from '../../ui/Input.tsx'
import { Tag } from '../../ui/Tag.tsx'
import { pauseOf, type ImportChoices, type ImportPause, type ImportPreview, type OpeningChoice, type UpdateTarget } from '../../../shared/import-card.ts'
import { API_PREFIX } from '../../../shared/worlds.ts'
import type { ImportCardKey } from './locales.ts'
import { LanguageSelect, primaryLanguage } from '../language-select/LanguageSelect.tsx'
import css from './ImportCard.module.css'
import { sizedImage } from '../../image-size.ts'

type T = (key: ImportCardKey, values?: Record<string, string | number>) => string

export const pictureUrl = (id: string): string => `${API_PREFIX}/worlds/import/picture?id=${encodeURIComponent(id)}`

/** What the person is offered first: updating the world of that name nobody changed, otherwise a new world. */
const defaultTarget = (targets: readonly UpdateTarget[] | undefined): string | undefined => targets?.find(target => target.sameName && target.edited === 'no')?.worldId

const editedNote = (target: UpdateTarget, t: T): string => (target.edited === 'no' ? t('ic_targetClean') : target.edited === 'yes' ? t('ic_targetEdited', { files: target.changes.join(', ') }) : t('ic_targetUnknown'))

const same = (a: OpeningChoice, b: OpeningChoice): boolean => a.kind === b.kind && (a.kind !== 'alternate' || (b.kind === 'alternate' && a.index === b.index))

function Text({ label, text, t, note }: { label: string; text: string; t: T; note?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={css.field}>
      <button type="button" className={css.fieldHead} onClick={() => { setOpen(!open) }} aria-expanded={open}>
        <span className={css.fieldTitle}>{label}</span>
        <span className={css.fieldMeta}>{text.trim() === '' ? t('ic_empty') : `${text.length}`}</span>
      </button>
      {note !== undefined && <p className={css.note}>{note}</p>}
      {open && text.trim() !== '' && <pre className={css.text}>{text}</pre>}
    </div>
  )
}

/**
 * What a card holds, for the person to look through and decide what becomes of it: which lorebook entries are read at all, and which greeting opens the story.
 * The caller says what starting and cancelling do, because a card comes from a file or from a catalogue.
 */
export function ImportCard({ t, language, preview, initialUpdate, start: begin, startPlain, discard, onCancelled, onStarted, onImportedPlain }: {
  t: T
  /** The interface language (a tag such as `zh-CN`): the language of the prompts the import starts out with. */
  language: string
  preview: ImportPreview
  /** The world the person chose to update before the card was read, which then starts out selected. */
  initialUpdate?: string
  /** Makes the world with the choices, or updates the world named by `update`; rejects with the reason when it cannot. */
  start: (choices: ImportChoices, update: string | undefined, promptLanguage: string) => Promise<{ chatSessionId: string; started: boolean }>
  /** Imports the card into a new world without a model; when it is not given, the choice is not offered. Rejects with the reason when it cannot. */
  startPlain?: (choices: ImportChoices, promptLanguage: string) => Promise<{ worldId: string; draft: boolean }>
  onImportedPlain?: (worldId: string, draft: boolean) => void
  /** Lets the host forget the card; called before `onCancelled`. */
  discard: () => Promise<void>
  onCancelled: () => void
  onStarted: (chatSessionId: string, started: boolean) => void
}) {
  const { card } = preview
  const entries = card.book?.entries ?? []
  const dialect = preview.dialect
  const dialectParts = dialect === undefined ? [] : [
    ...dialect.macros.length > 0 ? [t('ic_dialectMacros', { names: dialect.macros.join(', ') })] : [],
    ...dialect.tags.length > 0 ? [t('ic_dialectTags', { names: dialect.tags.join(', ') })] : [],
  ]
  const [name, setName] = useState(preview.choices.name)
  const [off, setOff] = useState(() => new Set(preview.choices.disabledEntries))
  const [opening, setOpening] = useState<OpeningChoice>(preview.choices.opening)
  const [fetchPictures, setFetchPictures] = useState(preview.choices.fetchPictures !== false)
  const [pause, setPause] = useState<ImportPause>(() => pauseOf(preview.choices, entries.length))
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [update, setUpdate] = useState<string | undefined>(() => initialUpdate ?? defaultTarget(preview.targets))
  const [promptLanguage, setPromptLanguage] = useState(() => primaryLanguage(language))
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string>()
  const others = (preview.targets ?? []).filter(target => !target.sameName)
  const chosenOther = others.find(target => target.worldId === update)
  const greetings: { choice: OpeningChoice; label: string; text: string }[] = [
    ...(card.firstMessage.trim() === '' ? [] : [{ choice: { kind: 'first' } as OpeningChoice, label: t('ic_openingFirst'), text: card.firstMessage }]),
    ...card.alternateGreetings.flatMap((text, index) => (text.trim() === '' ? [] : [{ choice: { kind: 'alternate', index } as OpeningChoice, label: t('ic_openingAlternate', { number: index + 1 }), text }])),
  ]
  const toggle = (id: string, on: boolean): void => { const next = new Set(off); if (on) next.delete(id); else next.add(id); setOff(next) }
  const toggleOpen = (id: string): void => { const next = new Set(open); if (next.has(id)) next.delete(id); else next.add(id); setOpen(next) }
  const choices = (): ImportChoices => ({ name: name.trim(), disabledEntries: [...off], opening, pause, ...(fetchPictures ? {} : { fetchPictures: false }) })

  const start = (): void => {
    if (name.trim() === '' || starting) return
    setStarting(true)
    setError(undefined)
    begin(choices(), update, promptLanguage).then(
      (started) => { onStarted(started.chatSessionId, started.started) },
      (failure: unknown) => { setStarting(false); setError(failure instanceof Error ? failure.message : String(failure)) },
    )
  }
  const startWithoutModel = (): void => {
    if (name.trim() === '' || starting || startPlain === undefined) return
    setStarting(true)
    setError(undefined)
    startPlain(choices(), promptLanguage).then(
      (done) => { onImportedPlain?.(done.worldId, done.draft) },
      (failure: unknown) => { setStarting(false); setError(failure instanceof Error ? failure.message : String(failure)) },
    )
  }
  const cancel = (): void => { void discard().finally(onCancelled) }
  const on = entries.length - off.size

  return (
    <div className={css.page} data-testid="roleplay-import">
      <div className={css.header}>
        <span className={css.title}>{update === undefined ? t('ic_title') : t('ic_updateTitle')}</span>
        <span className={css.space} />
        <Button variant="ghost" size="sm" disabled={starting} onClick={cancel}>{t('ic_cancel')}</Button>
        {startPlain !== undefined && update === undefined && <Tooltip label={t('ic_startPlainHelp')} portal><Button variant="ghost" size="sm" disabled={name.trim() === '' || starting} onClick={startWithoutModel}>{t('ic_startPlain')}</Button></Tooltip>}
        <Button variant="primary" size="sm" disabled={name.trim() === '' || starting} onClick={start}>{starting ? t('ic_starting') : update === undefined ? t('ic_start') : t('ic_update')}</Button>
      </div>
      {error !== undefined && <p className={css.error} role="alert">{t('ic_startFailed', { message: error })}</p>}
      <div className={css.body}>
        <section className={css.top}>
          {preview.hasAvatar
            ? <img className={css.picture} src={sizedImage(pictureUrl(preview.id), 'preview')} alt="" loading="lazy" decoding="async" />
            : <div className={`${css.picture} ${css.noPicture}`}>{t('ic_noPicture')}</div>}
          <div className={css.about}>
            <label className={css.label}>
              <span>{t('ic_worldName')}</span>
              <Input value={name} maxLength={200} disabled={update !== undefined} onChange={(event) => { setName(event.target.value) }} />
            </label>
            <label className={css.label}>
              <span>{t('ic_promptLanguage')}</span>
              <LanguageSelect value={promptLanguage} onChange={setPromptLanguage} interfaceLanguage={language} label={t('ic_promptLanguage')} disabled={starting} testId="roleplay-import-language" />
              <span className={css.note}>{t('ic_promptLanguageHelp')}</span>
            </label>
            <p className={css.note}>{t('ic_source', { spec: card.sourceSpec === 'chara_card_v2' ? 'V2' : 'V3', converted: card.sourceSpec === 'chara_card_v2' ? ' (read as V3)' : '' })}{card.creator === '' ? '' : ` ${t('ic_creator')}: ${card.creator}.`}</p>
            {card.tags.length > 0 && <div className={css.tags}>{card.tags.map(tag => <Tag key={tag}>{tag}</Tag>)}</div>}
            {card.ignored.scripts > 0 && <p className={css.note}>{t('ic_scripts', { count: card.ignored.scripts })}</p>}
            {dialectParts.length > 0 && <p className={css.note} data-testid="roleplay-import-dialect">{t('ic_dialect', { parts: dialectParts.join('; ') })}</p>}
          </div>
        </section>

        {preview.targets !== undefined && preview.targets.length > 0 && (
          <section className={css.section}>
            <h3 className={css.heading}>{t('ic_target')}</h3>
            <p className={css.note}>{t('ic_targetHelp')}</p>
            {preview.targets.filter(target => target.sameName).map(target => (
              <label key={target.worldId} className={css.choice}>
                <input type="radio" name="target" aria-label={t('ic_targetUpdate', { name: target.name })} checked={update === target.worldId} onChange={() => { setUpdate(target.worldId) }} />
                <span className={css.choiceText}>
                  <span className={css.fieldTitle}>{t('ic_targetUpdate', { name: target.name })}</span>
                  <span className={css.preview}>{editedNote(target, t)}</span>
                </span>
              </label>
            ))}
            {others.length > 0 && (
              <label className={css.choice}>
                <input type="radio" name="target" aria-label={t('ic_targetOther')} checked={chosenOther !== undefined} onChange={() => { setUpdate(others[0]?.worldId) }} />
                <span className={css.choiceText}>
                  <span className={css.fieldTitle}>{t('ic_targetOther')}</span>
                  <select aria-label={t('ic_targetOtherChoose')} data-testid="roleplay-import-other" disabled={chosenOther === undefined} value={chosenOther?.worldId ?? ''} onChange={(event) => { setUpdate(event.target.value) }}>
                    {chosenOther === undefined && <option value="">{t('ic_targetOtherChoose')}</option>}
                    {others.map(target => <option key={target.worldId} value={target.worldId}>{target.name}</option>)}
                  </select>
                  {chosenOther !== undefined && <span className={css.preview}>{t('ic_targetKeepsName')} {editedNote(chosenOther, t)}</span>}
                </span>
              </label>
            )}
            <label className={css.choice}>
              <input type="radio" name="target" aria-label={t('ic_targetNew')} checked={update === undefined} onChange={() => { setUpdate(undefined) }} />
              <span className={css.choiceText}><span className={css.fieldTitle}>{t('ic_targetNew')}</span></span>
            </label>
          </section>
        )}

        <section className={css.section}>
          <h3 className={css.heading}>{t('ic_fields')}</h3>
          <Text label={t('ic_fieldDescription')} text={card.description} t={t} />
          <Text label={t('ic_fieldPersonality')} text={card.personality} t={t} />
          <Text label={t('ic_fieldScenario')} text={card.scenario} t={t} />
          <Text label={t('ic_fieldExamples')} text={card.messageExample} t={t} />
          <Text label={t('ic_fieldNotes')} text={card.creatorNotes} t={t} />
          <Text label={t('ic_fieldInstructions')} text={[card.systemPrompt, card.postHistoryInstructions].filter(text => text.trim() !== '').join('\n\n')} t={t} note={t('ic_notCarried')} />
        </section>

        <section className={css.section}>
          <h3 className={css.heading}>{t('ic_opening')}</h3>
          <p className={css.note}>{t('ic_openingHelp')}</p>
          {greetings.map(greeting => (
            <label key={greeting.label} className={css.choice}>
              <input type="radio" name="opening" aria-label={greeting.label} checked={same(opening, greeting.choice)} onChange={() => { setOpening(greeting.choice) }} />
              <span className={css.choiceText}><span className={css.fieldTitle}>{greeting.label}</span><span className={css.preview}>{greeting.text.trim().slice(0, 600)}</span></span>
            </label>
          ))}
          <label className={css.choice}>
            <input type="radio" name="opening" aria-label={t('ic_openingNone')} checked={opening.kind === 'none'} onChange={() => { setOpening({ kind: 'none' }) }} />
            <span className={css.choiceText}><span className={css.fieldTitle}>{t('ic_openingNone')}</span></span>
          </label>
        </section>

        <section className={css.section} data-testid="roleplay-import-pause">
          <h3 className={css.heading}>{t('ic_pause')}</h3>
          <p className={css.note}>{t('ic_pauseHelp')}</p>
          <select className={css.select} aria-label={t('ic_pause')} value={pause} disabled={starting} onChange={(event) => { setPause(event.target.value as ImportPause) }}>
            <option value="never">{t('ic_pauseNever')}</option>
            <option value="survey">{t('ic_pauseSurvey')}</option>
            <option value="stages">{t('ic_pauseStages')}</option>
          </select>
        </section>

        {(card.urls ?? []).length > 0 && (
          <section className={css.section} data-testid="roleplay-import-links">
            <h3 className={css.heading}>{t('ic_links')}</h3>
            <p className={css.note}>{t('ic_linksHelp', { count: (card.urls ?? []).length })}</p>
            <label className={css.choice}>
              <input type="checkbox" aria-label={t('ic_fetchPictures')} checked={fetchPictures} disabled={starting} onChange={(event) => { setFetchPictures(event.target.checked) }} />
              <span className={css.choiceText}><span className={css.fieldTitle}>{t('ic_fetchPictures')}</span></span>
            </label>
            <details>
              <summary className={css.note}>{t('ic_linksShow')}</summary>
              <ul className={`${css.note} ${css.links}`}>{(card.urls ?? []).map(url => <li key={url}>{url}</li>)}</ul>
            </details>
          </section>
        )}

        {entries.length > 0 && (
          <section className={css.section}>
            <div className={css.row}>
              <h3 className={css.heading}>{t('ic_lorebook')}</h3>
              <span className={css.fieldMeta}>{t('ic_entryCount', { on, total: entries.length })}</span>
              <span className={css.space} />
              <Button variant="ghost" size="sm" onClick={() => { setOff(new Set()) }}>{t('ic_enableAll')}</Button>
              <Button variant="ghost" size="sm" onClick={() => { setOff(new Set(entries.map(entry => entry.id))) }}>{t('ic_disableAll')}</Button>
            </div>
            <p className={css.note}>{t('ic_lorebookHelp')}</p>
            {entries.map(entry => (
              <div key={entry.id} className={`${css.entry} ${off.has(entry.id) ? css.entryOff : ''}`}>
                <div className={css.entryHead}>
                  <Switch checked={!off.has(entry.id)} label={entry.title || entry.id} onChange={(next) => { toggle(entry.id, next) }} />
                  <button type="button" className={css.entryTitle} onClick={() => { toggleOpen(entry.id) }} aria-expanded={open.has(entry.id)}>{entry.title === '' ? entry.id : entry.title}</button>
                  {entry.constant && <Tag>{t('ic_constant')}</Tag>}
                  <span className={css.fieldMeta}>{entry.content.length}</span>
                </div>
                {open.has(entry.id) && (
                  <>
                    <p className={css.note}>{entry.keys.length === 0 ? t('ic_noKeys') : t('ic_keys', { keys: entry.keys.join(', ') })}</p>
                    <pre className={css.text}>{entry.content}</pre>
                  </>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  )
}
