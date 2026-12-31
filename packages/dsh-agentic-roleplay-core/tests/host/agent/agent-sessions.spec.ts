import { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { native } from '../../support/native.ts'
import { describe, expect, it } from 'vitest'
import {
  AGENT_PRESET, AgentSessions, PROJECT_TITLE, agentServicesOf, chatSessionId, unloader,
  type AgentServices,
} from '../../../src/host/agent/agent-sessions.ts'
import { AgentUnavailableError } from '../../../src/host/sessions/errors.ts'
import { AUTHORING_AGENT_PRESET, AUTHORING_PROJECT_TITLE, AuthoringSessions } from '../../../src/host/agent/authoring-sessions.ts'
import type { PromptLibrary } from '../../../src/host/prompts/library.ts'
import type { AuthoringLanguages } from '../../../src/host/worlds/authoring-language.ts'
import { authoredWorldOf, authoringChatSessionId } from '../../../src/shared/authoring-chat.ts'

function fakes(known: string[] = [], stored: string[] = []) {
  const calls: unknown[][] = []
  const services: AgentServices = {
    persistence: {
      stat: (id) => { calls.push(['stat', id]); return Promise.resolve(stored.includes(id) ? {} : undefined) },
      create: (header) => {
        stored.push(header.id)
        calls.push(['store', header.id, header.cwd, header.agentPreset])
        return Promise.resolve({
          append: (events) => { calls.push(['store-events', events.map(event => event.type).join(',')]); return Promise.resolve() },
          flush: () => Promise.resolve(),
          close: () => Promise.resolve(),
        })
      },
    },
    registry: {
      create: (path, title) => { calls.push(['project', path, title]); return Promise.resolve({ id: 'project-1', defaultEnvironmentId: join(path, 'canonical'), sessionIds: known, attachSession: (id) => { calls.push(['attach', id]); return Promise.resolve() } }) },
      environments: { mainDirectory: (id: string) => id },
      archiveSession: (id, options) => { calls.push(['archive', id, options]); return Promise.resolve() },
      unarchiveSession: (id) => { calls.push(['unarchive', id]); return Promise.resolve() },
    },
    controller: {
      create: (request) => { calls.push(['session', request]); return Promise.resolve({ sessionId: request.sessionId }) },
      rename: (request) => { calls.push(['rename', request]); return Promise.resolve({}) },
      prompt: (request) => { calls.push(['prompt', request]); return Promise.resolve({ accepted: true }) },
    },
  }
  return { calls, services }
}

describe('chatSessionId', () => {
  it('is derived from the roleplay session id', () => {
    expect(chatSessionId('abc')).toBe('session-abc')
  })
})

describe('authoring chat identity', () => {
  it('round-trips arbitrary world ids without colliding with roleplay sessions', () => {
    const chat = authoringChatSessionId('港口 / night')
    expect(chat).toBe('world-author-%E6%B8%AF%E5%8F%A3%20%2F%20night')
    expect(authoredWorldOf(chat)).toBe('港口 / night')
    expect(authoredWorldOf('session-abc')).toBeUndefined()
    expect(authoredWorldOf('world-author-%zz')).toBeUndefined()
  })

  it('keeps the first conversation of a world on its old id and marks the later ones, whatever the world id holds', () => {
    expect(authoringChatSessionId('harbor', 1)).toBe(authoringChatSessionId('harbor'))
    expect(authoringChatSessionId('harbor', 3)).toBe('world-author-harbor@3')
    for (const world of ['harbor', '港口 / night', 'a@2', 'x@1@2', '12']) {
      for (const generation of [1, 2, 10]) expect(authoredWorldOf(authoringChatSessionId(world, generation)), `${world} ${generation}`).toBe(world)
    }
    expect(new Set([1, 2, 3].map(generation => authoringChatSessionId('a@2', generation))).size).toBe(3)
    expect(() => authoringChatSessionId('harbor', 0)).toThrow('generation')
  })
})

const authoringSessions = (services: AgentServices, root: string): AuthoringSessions => new AuthoringSessions(() => services, () => root, { text: () => 'Welcome' } as unknown as PromptLibrary, { get: () => 'en', set: () => undefined, generation: () => 1 } as unknown as AuthoringLanguages)

describe('AuthoringSessions', () => {
  it('creates one specially named preset chat in the shared authoring workspace', async () => {
    const { calls, services } = fakes()
    const authoring = authoringSessions(services, '/data/roleplay')

    expect(await authoring.ensure('harbor', 'Harbor')).toBe('world-author-harbor')
    expect(calls).toEqual([
      ['project', native('/data/roleplay/worlds'), AUTHORING_PROJECT_TITLE],
      ['stat', 'world-author-harbor'],
      ['store', 'world-author-harbor', native('/data/roleplay/worlds/canonical'), AUTHORING_AGENT_PRESET],
      ['store-events', 'approval/policy,turn/start,step/start,system/message,assistant/message,step/end,turn/end'],
      ['stat', 'world-author-harbor'],
      ['attach', 'world-author-harbor'],
      ['rename', { sessionId: 'world-author-harbor', title: 'Authoring Harbor' }],
    ])
  })

  it('reopens an existing authoring chat and applies the requested localized name', async () => {
    const { calls, services } = fakes(['world-author-harbor'], ['world-author-harbor'])
    await authoringSessions(services, '/data').ensure('harbor', 'New name')
    expect(calls).toEqual([
      ['project', native('/data/worlds'), AUTHORING_PROJECT_TITLE],
      ['stat', 'world-author-harbor'],
      ['rename', { sessionId: 'world-author-harbor', title: 'Authoring New name' }],
    ])
  })

  it('adopts a stored authoring chat that is not yet attached to the workspace', async () => {
    const { calls, services } = fakes([], ['world-author-harbor'])
    await authoringSessions(services, '/data').ensure('harbor', 'Harbor')
    expect(calls).toEqual([
      ['project', native('/data/worlds'), AUTHORING_PROJECT_TITLE],
      ['stat', 'world-author-harbor'],
      ['stat', 'world-author-harbor'],
      ['attach', 'world-author-harbor'],
      ['rename', { sessionId: 'world-author-harbor', title: 'Authoring Harbor' }],
    ])
  })

  it('refuses to make a new empty authoring chat when persistence is unavailable', async () => {
    const { services } = fakes()
    delete services.persistence
    await expect(authoringSessions(services, '/data').ensure('harbor', 'Harbor')).rejects.toThrow(AgentUnavailableError)
  })
})

describe('AgentSessions', () => {
  it('creates the chat in the one Roleplay project at the roleplay root', async () => {
    const { calls, services } = fakes()
    const agent = new AgentSessions(() => services, () => '/data/roleplay')
    expect(await agent.ensure('abc', 'Night one')).toBe('session-abc')
    expect(calls).toEqual([
      ['project', '/data/roleplay', PROJECT_TITLE],
      ['stat', 'session-abc'],
      ['session', { workspaceId: 'project-1', sessionId: 'session-abc', agentPreset: AGENT_PRESET }],
      ['rename', { sessionId: 'session-abc', title: 'Night one' }],
    ])
  })

  it('loads the agent of a chat that exists but is not live, by giving the chat its own title again, and leaves a live one alone', async () => {
    const { calls, services } = fakes(['session-abc'])
    let live = false
    services.live = () => live
    const agent = new AgentSessions(() => services, () => '/data/roleplay')
    await agent.load('abc', 'Night one')
    expect(calls.filter(call => call[0] === 'rename')).toEqual([['rename', { sessionId: 'session-abc', title: 'Night one' }]])
    live = true
    await agent.load('abc', 'Night one')
    expect(calls.filter(call => call[0] === 'rename')).toHaveLength(1)
  })

  it('stores the opening of a new chat before the chat is created, so the chat starts from it', async () => {
    const { calls, services } = fakes()
    await new AgentSessions(() => services, () => '/data/roleplay').ensure('abc', 'Night one', [{ type: 'narration', text: 'The lanterns sway.' }])
    expect(calls.map(call => call[0])).toEqual(['project', 'stat', 'store', 'store-events', 'stat', 'attach', 'rename'])
    expect(calls[2]).toEqual(['store', 'session-abc', native('/data/roleplay/canonical'), AGENT_PRESET])
    expect(calls[3]).toEqual(['store-events', 'turn/start,step/start,system/message,assistant/message,tool/call,tool/result,step/end,turn/end'])
  })

  it('unloads a stale live chat before replacing its missing stored log', async () => {
    const { calls, services } = fakes()
    services.unload = (chat) => { calls.push(['unload', chat]); return Promise.resolve() }
    await new AgentSessions(() => services, () => '/data').ensure('abc', 'Night one', [{ type: 'narration', text: 'Again.' }], [])
    expect(calls.map(call => call[0])).toEqual(['project', 'stat', 'unload', 'store', 'store-events', 'stat', 'attach', 'rename'])
    expect(calls[4]).toEqual(['store-events', ''])
  })

  it('leaves a chat that exists as it is, opening or not', async () => {
    const { calls, services } = fakes(['session-abc'])
    await new AgentSessions(() => services, () => '/data').ensure('abc', 'Night one', [{ type: 'narration', text: 'The lanterns sway.' }])
    expect(calls.map(call => call[0])).toEqual(['project'])
  })

  it('attaches a chat that is stored but not yet in the project, and never asks DSH to create it again', async () => {
    const { calls, services } = fakes([], ['session-abc'])
    await new AgentSessions(() => services, () => '/data').ensure('abc', 'Night one', [{ type: 'narration', text: 'The lanterns sway.' }])
    expect(calls.map(call => call[0])).toEqual(['project', 'stat', 'stat', 'attach', 'rename'])
  })

  it('refuses a chat DSH made under another id, so that no chat is left that cannot be found', async () => {
    const { services } = fakes()
    services.controller.create = () => Promise.resolve({ sessionId: 'session-other' })
    await expect(new AgentSessions(() => services, () => '/data').ensure('abc', 'x')).rejects.toThrow(/session-other/)
  })

  it('refuses an opening it cannot store, and does not need storage without one', async () => {
    const { calls, services } = fakes()
    delete services.persistence
    const agent = new AgentSessions(() => services, () => '/data')
    await expect(agent.ensure('abc', 'x', [{ type: 'narration', text: 'Opening.' }])).rejects.toThrow(AgentUnavailableError)
    expect(calls.map(call => call[0])).toEqual(['project'])
    await expect(agent.ensure('def', 'x')).resolves.toBe('session-def')
  })

  it('names a chat that is new after the session, and leaves the name of one that exists', async () => {
    const existing = fakes(['session-abc'])
    await new AgentSessions(() => existing.services, () => '/data').ensure('abc', 'Night one')
    expect(existing.calls.map(call => call[0])).toEqual(['project'])
  })

  it('follows a moved roleplay root', async () => {
    const { calls, services } = fakes()
    let root = '/one'
    const agent = new AgentSessions(() => services, () => root)
    await agent.ensure('abc', 'x')
    root = '/two'
    await agent.ensure('abc', 'x')
    expect(calls.filter(call => call[0] === 'project').map(call => call[1])).toEqual(['/one', '/two'])
  })

  it('finds chats already attached to the project or waiting in persistence', async () => {
    const attached = fakes(['session-abc'])
    await expect(new AgentSessions(() => attached.services, () => '/data').has('abc')).resolves.toBe(true)
    const stored = fakes([], ['session-abc'])
    await expect(new AgentSessions(() => stored.services, () => '/data').has('abc')).resolves.toBe(true)
    const missing = fakes()
    await expect(new AgentSessions(() => missing.services, () => '/data').has('abc')).resolves.toBe(false)
  })

  it('replaces a pulled session log after unloading and purging the old chat', async () => {
    const { calls, services } = fakes()
    services.unload = (chat) => { calls.push(['unload', chat]); return Promise.resolve() }
    const purge = (chat: string) => { calls.push(['purge', chat]); return Promise.resolve() }
    await new AgentSessions(() => services, () => '/data').replace('abc', 'From another device', [], purge)
    expect(calls).toEqual([
      ['project', '/data', PROJECT_TITLE],
      ['unload', 'session-abc'],
      ['purge', 'session-abc'],
      ['store', 'session-abc', native('/data/canonical'), AGENT_PRESET],
      ['store-events', ''],
      ['rename', { sessionId: 'session-abc', title: 'From another device' }],
    ])
  })

  it('refuses to replace a log when persistence is unavailable', async () => {
    const { services } = fakes()
    delete services.persistence
    await expect(new AgentSessions(() => services, () => '/data').replace('abc', 'x', [], async () => undefined)).rejects.toThrow(AgentUnavailableError)
  })

  it('archives the chat and stops its work when retiring', async () => {
    const { calls, services } = fakes()
    await new AgentSessions(() => services, () => '/data').retire('abc')
    expect(calls).toEqual([['archive', 'session-abc', { stopActivity: true }]])
  })

  it('treats a chat that was never created as already retired, but not other failures', async () => {
    const { services } = fakes()
    const unknown = Object.assign(new Error('unknown session'), { name: 'WorkspaceUnknownSessionError' })
    services.registry.archiveSession = () => Promise.reject(unknown)
    const agent = new AgentSessions(() => services, () => '/data')
    await expect(agent.retire('abc')).resolves.toBeUndefined()
    services.registry.archiveSession = () => Promise.reject(new Error('disk full'))
    await expect(agent.retire('abc')).rejects.toThrow('disk full')
  })

  it('propagates a failure to create the chat', async () => {
    const { services } = fakes()
    services.controller.create = () => Promise.reject(new Error('refused'))
    await expect(new AgentSessions(() => services, () => '/data').ensure('abc', 'x')).rejects.toThrow('refused')
  })
})

describe('agentServicesOf', () => {
  it('runs the exact RC5 composite teardown and leaves other chats alone', async () => {
    const ctx = new Context()
    const removed: string[] = []
    const live = { scope: { ctx: { fiber: { parent: ctx } }, rawDispose: () => { throw new Error('scope alone') } } }
    for (const id of ['session-abc2', 'session-abc']) {
      ctx.effect(() => () => {
        removed.push(id)
        ctx.emit('agent/disposed', { agent: { session: { id } } } as never)
      }, `agentLoop.scope(${id})`)
    }
    await unloader(ctx, { get: () => removed.length ? undefined : live as never })('session-abc')
    expect(removed).toEqual(['session-abc'])
  })

  it('reports a profile without the session services', () => {
    expect(() => agentServicesOf(new Context())()).toThrow(AgentUnavailableError)
  })

  it('unloads a live agent through its raw scope disposer and waits for deregistration', async () => {
    const ctx = new Context()
    ctx.provide('sessionController')
    ctx.provide('workspaceRegistry')
    ctx.provide('agents')
    ctx.set('sessionController', {} as never)
    ctx.set('workspaceRegistry', {} as never)
    let live: { scope: { rawDispose: () => void; dispose: () => void } } | undefined = {
      scope: {
        rawDispose: () => {
          live = undefined
          ctx.emit('agent/disposed', { agent: { session: { id: 'session-abc' } } } as never)
        },
        dispose: () => undefined,
      },
    }
    ctx.set('agents', { get: () => live } as never)
    await agentServicesOf(ctx)().unload?.('session-abc')
    expect(live).toBeUndefined()
  })

  it('does nothing when the chat has no live agent', async () => {
    const ctx = new Context()
    ctx.provide('sessionController')
    ctx.provide('workspaceRegistry')
    ctx.provide('agents')
    ctx.set('sessionController', {} as never)
    ctx.set('workspaceRegistry', {} as never)
    ctx.set('agents', { get: () => undefined } as never)
    await expect(agentServicesOf(ctx)().unload?.('session-abc')).resolves.toBeUndefined()
  })

  it('keeps the session data services a profile provides, and leaves out the agent helpers when there is no agent registry', () => {
    const ctx = new Context()
    ctx.provide('sessionController')
    ctx.provide('workspaceRegistry')
    ctx.provide('sessionPersistence')
    ctx.provide('sessionData')
    const persistence = { stat: async () => undefined }
    const sessionData = { name: 'session data' }
    ctx.set('sessionController', {} as never)
    ctx.set('workspaceRegistry', {} as never)
    ctx.set('sessionPersistence', persistence as never)
    ctx.set('sessionData', sessionData as never)
    const services = agentServicesOf(ctx)()
    expect(services.persistence).toBe(persistence)
    expect(services.sessionData).toBe(sessionData)
    expect(services.unload).toBeUndefined()
    expect(services.live).toBeUndefined()
    expect(services.command).toBeUndefined()
  })
})

describe('what a player says through the plugin', () => {
  const sessions = (command?: AgentServices['command']) => {
    const { calls, services } = fakes()
    return { calls, sessions: new AgentSessions(() => ({ ...services, ...(command === undefined ? {} : { command }) }), () => '/root') }
  }
  const prompted = (calls: unknown[][]) => calls.filter(call => call[0] === 'prompt').length

  it('runs a line that starts one of the chat\'s commands, and sends nothing to the model itself', async () => {
    const seen: string[] = []
    const { calls, sessions: made } = sessions(async (chat, line) => { seen.push(`${chat} ${line}`); return { kind: 'success' } })
    await made.send('abc', '/ooc make it rain')
    expect(seen).toEqual([`${chatSessionId('abc')} /ooc make it rain`])
    expect(prompted(calls)).toBe(0)
  })

  it('refuses with what the command says when it will not run, and sends nothing', async () => {
    const { calls, sessions: made } = sessions(async () => ({ kind: 'error', text: 'Say how long' }))
    await expect(made.send('abc', '/wait')).rejects.toThrow(/Say how long/)
    expect(prompted(calls)).toBe(0)
  })

  it('sends every other line as the player\'s move: a line no command of the chat starts, and a line that is no command', async () => {
    const asked: string[] = []
    const { calls, sessions: made } = sessions(async (_chat, line) => { asked.push(line); return undefined })
    await made.send('abc', '/unknown thing')
    await made.send('abc', 'I open the door.')
    expect(prompted(calls)).toBe(2)
    expect(asked).toEqual(['/unknown thing'])
  })
})

describe('what the person says in an authoring chat', () => {
  const authoring = (command?: AgentServices['command']) => {
    const { calls, services } = fakes()
    const prompts = {} as PromptLibrary
    const languages = {} as AuthoringLanguages
    return { calls, chat: new AuthoringSessions(() => ({ ...services, ...(command === undefined ? {} : { command }) }), () => '/root', prompts, languages) }
  }
  const prompted = (calls: unknown[][]) => calls.filter(call => call[0] === 'prompt').length

  it('runs a line that starts one of the chat\'s commands (/check-world) and sends it to nobody as a message', async () => {
    const seen: string[] = []
    const { calls, chat } = authoring(async (id, line) => { seen.push(`${id} ${line}`); return { kind: 'success' } })
    await chat.send(authoringChatSessionId('w1'), '/check-world')
    expect(seen).toEqual([`${authoringChatSessionId('w1')} /check-world`])
    expect(prompted(calls)).toBe(0)
  })

  it('refuses with what the command says, and sends every other line as the person\'s message', async () => {
    const refused = authoring(async () => ({ kind: 'error', text: 'runs in the authoring chat of a world' }))
    await expect(refused.chat.send('c', '/check')).rejects.toThrow(/authoring chat/)
    expect(prompted(refused.calls)).toBe(0)
    const plain = authoring(async () => undefined)
    await plain.chat.send('c', 'Add a tavern.')
    await plain.chat.send('c', '/not-a-command here')
    expect(prompted(plain.calls)).toBe(2)
  })
})
