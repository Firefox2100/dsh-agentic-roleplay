import { describe, expect, it } from 'vitest'
import { registerMusicViews } from '../../../src/client/music/register.ts'

interface Slot { name: string; id?: string; key?: string; locale: string; inject: (sessionId: string) => unknown; body: unknown }

const fake = () => {
  const dictionaries: string[] = []
  const slots: Slot[] = []
  const tabs: { id: string; kind: string; keepMounted: boolean; title: () => string; guide: { id: string; order: number; title: () => string; description: () => string; icon: unknown }[] }[] = []
  const scope = {
    effect: (run: () => unknown) => run(),
    slots: { inject: (_name: string, run: () => unknown) => run(), register: (entry: Omit<Slot, 'body'>, body: unknown) => { slots.push({ ...entry, body }); return () => undefined } },
    sidebarRightTabs: { register: (tab: (typeof tabs)[number]) => { tabs.push(tab); return () => undefined } },
  }
  const ctx = {
    effect: (run: () => unknown) => run(),
    locale: { bind: (namespace: string) => (key: string) => `${namespace}:${key}`, register: (namespace: string) => { dictionaries.push(namespace); return () => undefined } },
    inject: (_names: string[], run: (scope: unknown) => void) => { run(scope) },
  }
  return { ctx, dictionaries, slots, tabs }
}

describe('the music feature\'s registration', () => {
  it('registers its words, the strip above the input, and a right-sidebar tab with its guide entry and page', () => {
    const { ctx, dictionaries, slots, tabs } = fake()
    registerMusicViews(ctx as never, { id: 'music-id', kind: 'roleplay-music', icon: 'icon', dock: 'dock', dockInjected: sessionId => ({ session: sessionId }), guide: 'guide', body: 'body' })
    expect(dictionaries).toEqual(['roleplay.music'])
    expect(slots.map(slot => [slot.name, slot.id ?? slot.key, slot.locale, slot.body])).toEqual([
      ['conversation.input.dock', 'roleplay-music', 'roleplay.music', 'dock'],
      ['sidebar.right.tab.guide.entry', 'music-id', 'roleplay.music', 'guide'],
      ['sidebar.right.pane.tab', 'music-id', 'roleplay.music', 'body'],
    ])
    expect(slots.map(slot => slot.inject('s'))).toEqual([{ session: 's' }, { sessionId: 's' }, { sessionId: 's' }])
    expect(tabs[0]).toMatchObject({ id: 'music-id', kind: 'roleplay-music', keepMounted: true })
    expect(tabs[0]!.title()).toBe('roleplay.music:tab')
    expect([tabs[0]!.guide[0]!.title(), tabs[0]!.guide[0]!.description(), tabs[0]!.guide[0]!.icon]).toEqual(['roleplay.music:title', 'roleplay.music:description', 'icon'])
  })
})
