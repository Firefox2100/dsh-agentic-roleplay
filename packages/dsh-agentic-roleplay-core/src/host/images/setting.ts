import { dirname, resolve, sep } from 'node:path'
import type { Session } from '@dsh-agentic-roleplay/state'
import { readWorldInfo } from '../worlds/world-info.ts'
import { readSettings, writeSettings } from '../sessions/settings.ts'

/** The most of a world's description the image agent is given to choose a setting from: the period and place are stated near its start. */
const DESCRIPTION_CHARS = 1500

/** What the world says of itself and when the story stands, for choosing the setting of its pictures; the world's name alone when its files are gone. */
export async function settingFacts(story: Pick<Session, 'metadata' | 'clock'>, sessionsDir: string): Promise<{ world: string; date?: string }> {
  const world = story.metadata.get().world
  const root = dirname(resolve(sessionsDir))
  const folder = world.source === undefined ? undefined : resolve(root, world.source)
  const description = folder === undefined || !folder.startsWith(`${root}${sep}`)
    ? ''
    : await readWorldInfo(folder).then(info => info.description, () => '')
  const clock = story.clock.get()
  return {
    world: [`World: ${world.name}.`, description.slice(0, DESCRIPTION_CHARS)].filter(Boolean).join('\n'),
    ...(clock === undefined ? {} : { date: new Date(clock.now).toISOString().slice(0, 10) }),
  }
}

/** Keeps the setting the image agent chose in the story's settings, where the person sees and can change it. */
export function saveSetting(folder: string, setting: string): void {
  const settings = readSettings(folder)
  writeSettings(folder, { ...settings, images: { ...settings.images, setting } })
}
