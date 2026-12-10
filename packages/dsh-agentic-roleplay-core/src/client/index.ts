import type { Context } from '@deepseek-ai/cordis'
import { registerPanel } from './panel/index.ts'
import { registerCataloguePage } from './pages/catalogue/index.ts'
import { registerAvatarsPage } from './pages/avatars/index.ts'
import { registerLorebooksPage } from './pages/lorebooks/index.ts'
import { registerPresetsPage } from './pages/presets/index.ts'
import { registerPromptsPage } from './pages/prompts/index.ts'
import { registerSessionsPage } from './pages/sessions/index.ts'
import { registerSyncPage } from './pages/sync/index.ts'
import { registerWorldsPage } from './pages/worlds/index.ts'
import { registerBranchNaming } from './branch/index.ts'
import { registerGallery } from './gallery/index.ts'
import { registerInterface } from './interface/index.ts'
import { registerMusic } from './music/index.ts'
import { registerAside } from './aside/index.ts'
import { registerRecall } from './recall/index.ts'
import { registerReference } from './reference/index.ts'
import { registerWorld } from './world/index.ts'
import { registerCard } from './card/index.ts'
import { registerChatSettings } from './chat-settings/index.ts'
import { registerSettings } from './settings/index.ts'
import { registerTranscript } from './transcript/index.ts'

/** Union of what every feature needs. */
export const inject = ['slots', 'locale', 'configForms']

export function apply(ctx: Context): void {
  registerSettings(ctx)
  registerPanel(ctx)
  registerWorldsPage(ctx)
  registerAvatarsPage(ctx)
  registerPresetsPage(ctx)
  registerLorebooksPage(ctx)
  registerPromptsPage(ctx)
  registerCataloguePage(ctx)
  registerSessionsPage(ctx)
  registerSyncPage(ctx)
  registerTranscript(ctx)
  registerChatSettings(ctx)
  registerWorld(ctx)
  registerCard(ctx)
  registerGallery(ctx)
  registerInterface(ctx)
  registerMusic(ctx)
  registerAside(ctx)
  registerRecall(ctx)
  registerReference(ctx)
  registerBranchNaming(ctx)
}
