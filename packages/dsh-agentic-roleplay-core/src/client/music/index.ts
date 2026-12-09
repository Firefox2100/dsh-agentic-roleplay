import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { dictionaries, type MusicLocaleKey } from './locales.ts'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { MusicDock, musicInjected } from './MusicDock.tsx'
import { MUSIC_ID, MUSIC_KIND, MusicBody, MusicGuide } from './MusicTab.tsx'
import { IconMusic } from '../ui/icons.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'roleplay.music': MusicLocaleKey
  }
}
const NAMESPACE = 'roleplay.music'

/** Background music of a story: a strip above the input with the switch and the volume, and the page's one audio player. */
export function registerMusic(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NAMESPACE, dictionaries), 'roleplay: music dictionaries')
  ctx.inject(['uiConversation'], (scope) => {
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'roleplay-music',
      order: 4,
      locale: NAMESPACE,
      inject: (sessionId: string) => musicInjected(sessionId),
    }, MusicDock))
  })
  const t = ctx.locale.bind(NAMESPACE)
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (right) => {
    right.effect(() => right.sidebarRightTabs.register({
      id: MUSIC_ID,
      kind: MUSIC_KIND,
      keepMounted: true,
      title: () => t('tab'),
      guide: [{ id: 'music', order: 32, title: () => t('title'), description: () => t('description'), icon: IconMusic }],
    }), 'roleplay: music tab type')
    right.effect(() => right.slots.inject('sidebar.right.tab.guide.entry', () => right.slots.register({ name: 'sidebar.right.tab.guide.entry', key: MUSIC_ID, locale: NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, MusicGuide as never)), 'roleplay: music guide entry')
    right.effect(() => right.slots.inject('sidebar.right.pane.tab', () => right.slots.register({ name: 'sidebar.right.pane.tab', key: MUSIC_ID, locale: NAMESPACE, inject: (sessionId: string) => ({ sessionId }) }, MusicBody as never)), 'roleplay: music body')
  })
}
