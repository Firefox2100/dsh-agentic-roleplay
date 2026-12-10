import type { Context } from '@deepseek-ai/cordis'
import { ASIDE_ID, ASIDE_KIND, AsideBody, AsideGuide } from './AsideTab.tsx'
import { registerAsideViews } from './register.ts'
import { IconChat } from '../ui/icons.tsx'

/** Talking with a character outside the story, in a right-sidebar tab: nothing said there enters the story or is kept. */
export function registerAside(ctx: Context): void {
  registerAsideViews(ctx, { id: ASIDE_ID, kind: ASIDE_KIND, icon: IconChat, guide: AsideGuide, body: AsideBody })
}
