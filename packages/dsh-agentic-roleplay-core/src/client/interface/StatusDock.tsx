import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { roleplaySessionOf } from '../../shared/chat.ts'
import { usePack, usePlayerView } from './hooks.ts'
import css from './StatusDock.module.css'

export type StatusDockProps = PropsRuntime<'conversation.input.dock'> & PropsLocale<'roleplay.interface'>

/**
 * A small status strip for stories without an interface pack that draws its own: the turn, the story's time, where the
 * player's character is, what it carries and the tracked values. A pack's `hud` or `dock` strip replaces it. It is
 * only the story as the player already sees it, and never waits for a turn.
 */
export function StatusDock({ sessionId, useSession, t }: StatusDockProps) {
  const session = roleplaySessionOf(sessionId)
  const running = useSession(state => state.running)
  const payload = usePack(session)
  const pack = payload?.pack ?? undefined
  const stripped = pack?.surfaces.hud !== undefined || pack?.surfaces.dock !== undefined
  const view = usePlayerView(session, session !== undefined && !stripped, running)
  if (session === undefined || payload === undefined || stripped || view === undefined) return null

  const variables = view.variables.slice(0, 3)
  const carried = view.carried.slice(0, 3)
  const time = view.time?.text
  const place = view.place?.name
  if (time === undefined && place === undefined && variables.length === 0 && carried.length === 0) return null
  return (
    <div className={css.dock} role="status" aria-label={t('defaultStatusTitle')} data-testid="roleplay-default-status">
      <span className={css.turn}>{t('defaultStatusTurn', { turn: String(view.story.turn) })}</span>
      {time !== undefined && <span>{time}</span>}
      {place !== undefined && <span>{place}</span>}
      {carried.length > 0 && <span>{t('defaultStatusCarried', { items: carried.map(item => (item.quantity === 1 ? item.name : `${item.name} ×${item.quantity}`)).join(', ') })}</span>}
      {variables.map(variable => <span key={`${variable.subject}/${variable.name}`} className={css.variable}>{variable.name}: {variable.value}</span>)}
    </div>
  )
}
