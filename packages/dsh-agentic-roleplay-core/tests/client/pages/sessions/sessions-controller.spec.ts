import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { SessionsController } = await import('../../../../src/client/pages/sessions/sessions-controller.ts')
const payload = { directory: '/sessions', sessions: [], problems: [] }
const settle = () => new Promise(resolve => setTimeout(resolve, 10))
let requests: string[]

beforeEach(() => {
  requests = []
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${url}`)
    if (url.endsWith('/sync/status')) return Promise.resolve(new Response(JSON.stringify({ running: false, units: [] })))
    if (url === 'roleplay-api/sessions') return Promise.resolve(new Response(JSON.stringify(payload)))
    return Promise.resolve(new Response(null, { status: 204 }))
  }))
})

afterEach(() => { vi.unstubAllGlobals() })

describe('deleting a synced session from the sessions page', () => {
  it('offers remote deletion when sync is configured and sends the choice to the host', async () => {
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.askRemoval('night/one', 'Night one')
    await settle()
    expect(controller.store.getSnapshot().removal).toMatchObject({ id: 'night/one', sync: true, deleting: false })
    face.setEverywhere(true)
    face.confirmRemoval()
    await settle()
    expect(requests).toContain('DELETE roleplay-api/sessions/item?id=night%2Fone&everywhere=true')
    expect(controller.store.getSnapshot().removal).toBeUndefined()
    expect(controller.store.getSnapshot().payload).toEqual(payload)
  })

  it('does not offer a remote choice when sync is off or its status cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ running: false, units: [], problem: 'sync is off' })))))
    const off = new SessionsController(() => undefined)
    off.inject().askRemoval('one', 'One')
    await settle()
    expect(off.store.getSnapshot().removal?.sync).toBeUndefined()

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    const unavailable = new SessionsController(() => undefined)
    unavailable.inject().askRemoval('two', 'Two')
    await settle()
    expect(unavailable.store.getSnapshot().removal?.sync).toBeUndefined()
  })

  it('does not apply a late sync result to a different deletion dialog', async () => {
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { answers.push(resolve) })))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.askRemoval('one', 'One')
    face.askRemoval('two', 'Two')
    answers[0]?.(new Response(JSON.stringify({ running: false, units: [] })))
    await settle()
    expect(controller.store.getSnapshot().removal).toEqual({ id: 'two', name: 'Two', deleting: false })
  })

  it('keeps the dialog open with the host error when remote deletion fails', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/sync/status')) return Promise.resolve(new Response(JSON.stringify({ running: false, units: [] })))
      if (init?.method === 'DELETE') return Promise.resolve(new Response(JSON.stringify({ message: 'remote unavailable' }), { status: 502 }))
      return Promise.resolve(new Response(JSON.stringify(payload)))
    }))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.askRemoval('one', 'One')
    await settle()
    face.setEverywhere(true)
    face.confirmRemoval()
    await settle()
    expect(controller.store.getSnapshot().removal).toMatchObject({ id: 'one', deleting: false, everywhere: true, error: 'remote unavailable' })
  })
})

const preview = {
  name: 'Night one (2)',
  opening: 'Previously, in the bar.',
  perceptions: 3,
  threads: 1,
  players: [{ id: 'arthur', name: 'Arthur', current: true }, { id: 'clara', name: 'Clara', current: false }],
}

/** Answers the chapter preview, then whatever `made` says for the other chapter calls. */
const chapterFetch = (made: (url: string, init?: RequestInit) => Response | Promise<Response>) =>
  vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('roleplay-api/sessions/chapter/preview')) return Promise.resolve(new Response(JSON.stringify(preview)))
    if (url.startsWith('roleplay-api/sessions/chapter')) return Promise.resolve(made(url, init))
    if (url === 'roleplay-api/sessions') return Promise.resolve(new Response(JSON.stringify(payload)))
    return Promise.resolve(new Response(null, { status: 204 }))
  })

describe('making a new chapter of a session', () => {
  it('shows what the chapter would open with, and why it could not be read', async () => {
    vi.stubGlobal('fetch', chapterFetch(() => new Response(null, { status: 204 })))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.askChapter('night/one')
    expect(controller.store.getSnapshot().chapter).toMatchObject({ id: 'night/one', name: '', opening: '', recapping: false, working: false })
    await settle()
    expect(controller.store.getSnapshot().chapter).toMatchObject({ name: preview.name, opening: preview.opening, preview })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ message: 'no such story' }), { status: 404 }))))
    const gone = new SessionsController(() => undefined)
    gone.inject().askChapter('gone')
    await settle()
    expect(gone.store.getSnapshot().chapter).toMatchObject({ id: 'gone', error: 'load:no such story' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 502, statusText: 'Bad Gateway' }))))
    const unreachable = new SessionsController(() => undefined)
    unreachable.inject().askChapter('two')
    await settle()
    expect(unreachable.store.getSnapshot().chapter?.error).toBe('load:502 Bad Gateway')
  })

  it('takes the name, the opening, who plays and what to carry, and closes unless it is being made', async () => {
    vi.stubGlobal('fetch', chapterFetch(() => new Response(null, { status: 204 })))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.editChapter({ name: 'ignored' })
    expect(controller.store.getSnapshot().chapter).toBeUndefined()
    face.askChapter('one')
    await settle()
    face.editChapter({ name: 'Chapter two', opening: 'New words', player: 'clara', carry: { memory: false, threads: false } })
    expect(controller.store.getSnapshot().chapter).toMatchObject({
      name: 'Chapter two', opening: 'New words', player: 'clara',
      carry: { memory: false, positions: true, values: true, threads: false },
    })
    face.cancelChapter()
    expect(controller.store.getSnapshot().chapter).toBeUndefined()
  })

  it('keeps the dialog while the chapter is being made, with the reason it failed', async () => {
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('roleplay-api/sessions/chapter/preview')) return Promise.resolve(new Response(JSON.stringify(preview)))
      return new Promise<Response>(resolve => { answers.push(resolve) })
    }))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.askChapter('one')
    await settle()
    face.confirmChapter()
    await settle()
    expect(controller.store.getSnapshot().chapter?.working).toBe(true)
    face.cancelChapter()
    expect(controller.store.getSnapshot().chapter).toBeDefined()
    answers[0]?.(new Response(null, { status: 500, statusText: 'Internal Server Error' }))
    await settle()
    expect(controller.store.getSnapshot().chapter).toMatchObject({ working: false, error: '500 Internal Server Error' })
  })

  it('makes the chapter with the person\'s choices and opens its chat', async () => {
    const opened: string[] = []
    const posted: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', chapterFetch((_url, init) => {
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response(JSON.stringify({ chatSessionId: 'session-9' }))
    }))
    const controller = new SessionsController((chat) => { opened.push(chat) })
    const face = controller.inject()
    face.askChapter('night/one')
    await settle()
    face.editChapter({ player: 'clara' })
    face.confirmChapter()
    await settle()
    face.askChapter('night/one')
    await settle()
    face.editChapter({ player: 'arthur' })
    face.confirmChapter()
    await settle()
    expect(posted[0]).toEqual({ from: 'night/one', name: preview.name, opening: preview.opening, carry: { memory: true, positions: true, values: true, threads: true }, playerCharacterId: 'clara' })
    expect(posted[1]).not.toHaveProperty('playerCharacterId')
    expect(opened).toEqual(['session-9', 'session-9'])
  })

  it('does nothing when there is nothing to confirm, and keeps the dialog with the host\'s reason', async () => {
    let attempt = 0
    vi.stubGlobal('fetch', chapterFetch(() => {
      attempt += 1
      return new Response(JSON.stringify({ message: 'a turn is being played' }), { status: 409 })
    }))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.confirmChapter()
    await settle()
    expect(attempt).toBe(0)
    face.askChapter('one')
    await settle()
    face.confirmChapter()
    await settle()
    expect(controller.store.getSnapshot().chapter).toMatchObject({ working: false, error: 'a turn is being played' })
  })

  it('writes the opening as a recap when asked, and keeps the reason when the model cannot', async () => {
    let answer: Response | undefined
    vi.stubGlobal('fetch', chapterFetch((url) => {
      if (!url.startsWith('roleplay-api/sessions/chapter/recap')) return new Response(null, { status: 204 })
      return answer ?? new Response(null, { status: 204 })
    }))
    const controller = new SessionsController(() => undefined)
    const face = controller.inject()
    face.recapChapter()
    await settle()
    expect(controller.store.getSnapshot().chapter).toBeUndefined()
    face.askChapter('one')
    await settle()
    answer = new Response(JSON.stringify({ text: 'Recap words.\n\nIt is now the second night.' }))
    face.recapChapter()
    await settle()
    expect(controller.store.getSnapshot().chapter).toMatchObject({ opening: 'Recap words.\n\nIt is now the second night.', recapping: false })
    answer = new Response(JSON.stringify({ message: 'the model is down' }), { status: 503 })
    face.recapChapter()
    await settle()
    expect(controller.store.getSnapshot().chapter).toMatchObject({ recapping: false, error: 'recap:the model is down' })
  })
})
