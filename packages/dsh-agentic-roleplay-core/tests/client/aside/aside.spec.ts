import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoAnswerError, askAside, readAside } from '../../../src/client/aside/aside-api.ts'
import { registerAsideViews } from '../../../src/client/aside/register.ts'

const sent = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
beforeEach(() => { sent.mockReset(); vi.stubGlobal('fetch', sent) })
afterEach(() => { vi.unstubAllGlobals() })
const reply = (status: number, body: unknown = {}): Response => new Response(JSON.stringify(body), { status })

describe('the aside requests', () => {
  it('reads who can be talked with by the story\'s id, and nothing for a chat that is not a story', async () => {
    sent.mockResolvedValueOnce(reply(200, { enabled: true, awareness: 'story', characters: [] }))
    expect(await readAside('session-abc')).toEqual({ enabled: true, awareness: 'story', characters: [] })
    expect(sent.mock.calls[0]![0]).toBe('roleplay-api/sessions/aside?id=abc')
    sent.mockResolvedValueOnce(reply(404))
    expect(await readAside('plain')).toBeUndefined()
    sent.mockResolvedValueOnce(reply(500))
    await expect(readAside('x')).rejects.toThrow(/500/)
  })

  it('sends the whole conversation each time, returns the reply and says why a request failed', async () => {
    sent.mockResolvedValueOnce(reply(200, { reply: 'Hello.' }))
    expect(await askAside('session-abc', 'clara', 'hi', [{ from: 'player', text: 'a' }])).toBe('Hello.')
    expect(JSON.parse(sent.mock.calls[0]![1]!.body as string)).toEqual({ character: 'clara', say: 'hi', history: [{ from: 'player', text: 'a' }] })
    sent.mockResolvedValueOnce(reply(422, { message: 'switched off' }))
    await expect(askAside('abc', 'clara', 'hi', [])).rejects.toThrow('switched off')
    sent.mockResolvedValueOnce(reply(502, { message: 'the character did not answer' }))
    await expect(askAside('abc', 'clara', 'hi', [])).rejects.toBeInstanceOf(NoAnswerError)
    sent.mockResolvedValueOnce(new Response('oops', { status: 500, statusText: 'Internal Server Error' }))
    await expect(askAside('abc', 'clara', 'hi', [])).rejects.toThrow(/500/)
  })
})

describe('the aside registration', () => {
  it('registers a tab that is not kept mounted, so closing it drops the conversation', () => {
    const tabs: { keepMounted: boolean; kind: string }[] = []
    const slots: string[] = []
    const scope = {
      effect: (run: () => unknown) => run(),
      slots: { inject: (_name: string, run: () => unknown) => run(), register: (entry: { name: string }) => { slots.push(entry.name); return () => undefined } },
      sidebarRightTabs: { register: (tab: { keepMounted: boolean; kind: string }) => { tabs.push(tab); return () => undefined } },
    }
    const ctx = { effect: (run: () => unknown) => run(), locale: { bind: () => (key: string) => key, register: () => () => undefined }, inject: (_n: string[], run: (s: unknown) => void) => { run(scope) } }
    registerAsideViews(ctx as never, { id: 'id', kind: 'roleplay-aside', icon: 'i', guide: 'g', body: 'b' })
    expect(tabs).toEqual([expect.objectContaining({ kind: 'roleplay-aside', keepMounted: false })])
    expect(slots).toEqual(['sidebar.right.tab.guide.entry', 'sidebar.right.pane.tab'])
  })
})
