import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { dictionaries, type MusicLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'roleplay.music': MusicLocaleKey
  }
}

export const MUSIC_NAMESPACE = 'roleplay.music'

/** What the music feature is made of, taken as arguments so the registration can be tested without React. */
export interface MusicViews {
  id: string
  kind: string
  icon: unknown
  dock: unknown
  dockInjected: (sessionId: string) => Record<string, unknown>
  guide: unknown
  body: unknown
}

export function registerMusicViews(ctx: Context, views: MusicViews): void {
  ctx.effect(() => ctx.locale.register(MUSIC_NAMESPACE, dictionaries), 'roleplay: music dictionaries')
  ctx.inject(['uiConversation'], (scope) => {
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'roleplay-music',
      order: 4,
      locale: MUSIC_NAMESPACE,
      inject: views.dockInjected,
    } as never, views.dock as never))
  })
  const t = ctx.locale.bind(MUSIC_NAMESPACE)
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (right) => {
    right.effect(() => right.sidebarRightTabs.register({
      id: views.id,
      kind: views.kind,
      keepMounted: true,
      title: () => t('tab'),
      guide: [{ id: 'music', order: 32, title: () => t('title'), description: () => t('description'), icon: views.icon as never }],
    }), 'roleplay: music tab type')
    right.effect(() => right.slots.inject('sidebar.right.tab.guide.entry', () => right.slots.register({ name: 'sidebar.right.tab.guide.entry', key: views.id, locale: MUSIC_NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, views.guide as never)), 'roleplay: music guide entry')
    right.effect(() => right.slots.inject('sidebar.right.pane.tab', () => right.slots.register({ name: 'sidebar.right.pane.tab', key: views.id, locale: MUSIC_NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, views.body as never)), 'roleplay: music body')
  })
}
