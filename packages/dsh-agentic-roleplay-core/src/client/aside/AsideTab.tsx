import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { roleplaySessionOf } from '../../shared/chat.ts'
import { MAX_ASIDE_SAY, type AsideLine, type AsideStatus } from '../../shared/aside.ts'
import { Button } from '../ui/Button.tsx'
import { Input } from '../ui/Input.tsx'
import { IconChat } from '../ui/icons.tsx'
import { SidebarGuideEntry } from '../widgets/sidebar-guide/SidebarGuideEntry.tsx'
import { NoAnswerError, askAside, readAside } from './aside-api.ts'
import css from './AsideTab.module.css'

export const ASIDE_KIND = 'roleplay-aside'
export const ASIDE_ID = '@dsh-agentic-roleplay/core/aside-sidebar'

export type AsideBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'roleplay.aside'> & InjectFace<Record<string, never>> & { sessionId: string }
export type AsideGuideProps = PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<'roleplay.aside'> & { sessionId: string }

/** The guide entry that opens the side conversation; only a roleplay chat has it. */
export function AsideGuide({ sessionId, useTabInfo, t }: AsideGuideProps): ReactNode {
  const { tab } = useTabInfo()
  if (roleplaySessionOf(sessionId) === undefined) return null
  return <SidebarGuideEntry kind={ASIDE_KIND} title={t('title')} description={t('description')} icon={IconChat} onOpen={() => { tab.actions.openTab(ASIDE_KIND, { replaceTab: true }) }} />
}

/** A conversation with a character outside the story. The lines live in this component alone: the tab is not kept mounted, so closing it clears them. */
export function AsideBody({ sessionId, useTabInfo, t }: AsideBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const [status, setStatus] = useState<AsideStatus | undefined>()
  const [character, setCharacter] = useState('')
  const [lines, setLines] = useState<AsideLine[]>([])
  const [say, setSay] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const abort = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    readAside(sessionId, controller.signal).then((read) => { setStatus(read); setCharacter(previous => previous || read?.characters[0]?.key || '') }, () => undefined)
    return () => { controller.abort(); abort.current?.abort() }
  }, [sessionId])

  const send = useCallback(async () => {
    const text = say.trim()
    if (text === '' || character === '' || busy) return
    const history = lines
    setLines([...history, { from: 'player', text }])
    setSay('')
    setBusy(true)
    setProblem(undefined)
    abort.current = new AbortController()
    try {
      const reply = await askAside(sessionId, character, text, history, abort.current.signal)
      setLines(current => [...current, { from: 'character', text: reply }])
    } catch (error) {
      if (!abort.current.signal.aborted) {
        setLines(history)
        setSay(text)
        setProblem(error instanceof NoAnswerError ? t('noAnswer') : t('failed', { message: error instanceof Error ? error.message : String(error) }))
      }
    } finally { setBusy(false) }
  }, [say, character, busy, lines, sessionId, t])

  const pick = (key: string): void => { abort.current?.abort(); setCharacter(key); setLines([]); setProblem(undefined) }
  const speaker = status?.characters.find(entry => entry.key === character)?.name ?? ''

  return (
    <div className={css.page} data-rp="aside">
      <div className={css.bar}>
        <Button variant="ghost" size="sm" onClick={() => { tab.actions.openTab('guide', { replaceTab: true }) }}>← {t('back')}</Button>
        <span className={css.name}>{t('title')}</span>
      </div>
      <div className={css.body}>
        {status !== undefined && !status.enabled && <p className={css.help}>{t('off')}</p>}
        {status?.enabled === true && status.characters.length === 0 && <p className={css.help}>{t('nobody')}</p>}
        {status?.enabled === true && status.characters.length > 0 && (
          <>
            <div className={css.pick}>
              <label htmlFor="aside-character">{t('pick')}</label>
              <select id="aside-character" value={character} onChange={(event) => { pick(event.currentTarget.value) }}>
                {status.characters.map(entry => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
              </select>
              <Button size="sm" disabled={lines.length === 0} onClick={() => { pick(character) }}>{t('clear')}</Button>
            </div>
            <p className={css.help}>{t('note')}</p>
            <div className={css.lines} aria-live="polite">
              {lines.map((line, index) => <p key={index} className={css.line}><span className={css.who}>{line.from === 'player' ? t('you') : speaker}</span>{line.text}</p>)}
              {busy && <p className={css.help}>{t('waiting')}</p>}
            </div>
            {problem !== undefined && <p className={css.error} role="alert">{problem}</p>}
            <div className={css.compose}>
              <Input value={say} maxLength={MAX_ASIDE_SAY} placeholder={t('placeholder')} aria-label={t('placeholder')} onChange={(event) => { setSay(event.currentTarget.value) }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
              <Button size="sm" disabled={busy || say.trim() === ''} onClick={() => { void send() }}>{t('send')}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
