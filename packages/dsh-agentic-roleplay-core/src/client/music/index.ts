import type { Context } from '@deepseek-ai/cordis'
import { MusicDock, musicInjected } from './MusicDock.tsx'
import { MUSIC_ID, MUSIC_KIND, MusicBody, MusicGuide } from './MusicTab.tsx'
import { registerMusicViews } from './register.ts'
import { IconMusic } from '../ui/icons.tsx'

/** Background music of a story: a strip above the input with the switch and the volume, and the page's one audio player. */
export function registerMusic(ctx: Context): void {
  registerMusicViews(ctx, { id: MUSIC_ID, kind: MUSIC_KIND, icon: IconMusic, dock: MusicDock, dockInjected: musicInjected as never, guide: MusicGuide, body: MusicBody })
}
