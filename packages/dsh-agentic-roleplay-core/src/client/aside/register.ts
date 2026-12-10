import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { dictionaries, type AsideLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'roleplay.aside': AsideLocaleKey
  }
}

export const ASIDE_NAMESPACE = 'roleplay.aside'

/** What the aside feature is made of, taken as arguments so the registration can be tested without React. */
export interface AsideViews {
  id: string
  kind: string
  icon: unknown
  guide: unknown
  body: unknown
}

/** A right-sidebar tab, not kept mounted: closing it drops the conversation, which lives in the component alone. */
export function registerAsideViews(ctx: Context, views: AsideViews): void {
  ctx.effect(() => ctx.locale.register(ASIDE_NAMESPACE, dictionaries), 'roleplay: aside dictionaries')
  const t = ctx.locale.bind(ASIDE_NAMESPACE)
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (right) => {
    right.effect(() => right.sidebarRightTabs.register({
      id: views.id,
      kind: views.kind,
      keepMounted: false,
      title: () => t('tab'),
      guide: [{ id: 'aside', order: 34, title: () => t('title'), description: () => t('description'), icon: views.icon as never }],
    }), 'roleplay: aside tab type')
    right.effect(() => right.slots.inject('sidebar.right.tab.guide.entry', () => right.slots.register({ name: 'sidebar.right.tab.guide.entry', key: views.id, locale: ASIDE_NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, views.guide as never)), 'roleplay: aside guide entry')
    right.effect(() => right.slots.inject('sidebar.right.pane.tab', () => right.slots.register({ name: 'sidebar.right.pane.tab', key: views.id, locale: ASIDE_NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, views.body as never)), 'roleplay: aside body')
  })
}
