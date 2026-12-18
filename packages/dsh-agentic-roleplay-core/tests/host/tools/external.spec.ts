import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { describe, expect, it } from 'vitest'
import { charactersGiven, externalGiven, externalTools, externalWithheld, ownToolNames, presetExternalTools, presetScopeOf, type PresetScopes, type ToolRegistry } from '../../../src/host/tools/external.ts'
import { externalToolLimit } from '../../../src/host/orchestration/hooks.ts'

const registry = (...names: string[]) => ({ getAll: () => names.map(name => ({ name, description: `the ${name} tool` })) })
const mixed = registry('bash', 'activate_characters', 'roll_dice', 'get_character', 'mcp__searx__search', 'run_code', 'preview_scene', 'fs_read')

describe('the tools other plugins registered for everyone', () => {
  it('are told apart from the story\'s own and from the reserved transport', () => {
    expect(ownToolNames().has('activate_characters')).toBe(true)
    expect(ownToolNames().has('roll_check')).toBe(true)
    expect(ownToolNames().has('get_character')).toBe(true)
    expect(externalTools(mixed).map(tool => tool.name)).toEqual(['bash', 'fs_read', 'mcp__searx__search'])
    expect(externalTools(mixed)[0]).toEqual({ name: 'bash', description: 'the bash tool' })
  })

  it('are given to the agents they were switched on for, and withheld from the rest', () => {
    const board = { gameMaster: { mcp__searx__search: true, gone_tool: true }, characters: { fs_read: true } }
    expect(externalGiven(mixed, board, 'gameMaster')).toEqual(['mcp__searx__search'])
    expect(externalGiven(mixed, board, 'characters')).toEqual(['fs_read'])
    expect(externalGiven(mixed, board, 'records')).toEqual([])
    expect(externalWithheld(mixed, board, 'gameMaster')).toEqual(['bash', 'fs_read'])
    expect(externalWithheld(mixed, {}, 'records')).toEqual(['bash', 'fs_read', 'mcp__searx__search'])
  })
})

describe('a character that is away', () => {
  it('has none of the tools another plugin registered, whatever the story switched on', () => {
    const board = { characters: { fs_read: true } }
    expect(charactersGiven(mixed, board, false)).toEqual(['fs_read'])
    expect(charactersGiven(mixed, board, true)).toEqual([])
  })
})

describe('what is taken away from an agent', () => {
  const agent = () => {
    const lifted: string[][] = []
    const active: string[][] = []
    return { agent: { ctx: { tools: { restrict: ({ deny }: { deny: string[] }) => { active.push(deny); return () => { lifted.push(deny) } } } } } as never, active, lifted }
  }

  it('is set once however often it is asked, changed when the settings change, and lifted when nothing is withheld', () => {
    const { agent: held, active, lifted } = agent()
    externalToolLimit(held, ['bash', 'fs_read'])
    externalToolLimit(held, ['fs_read', 'bash'])
    expect(active).toEqual([['bash', 'fs_read']])
    externalToolLimit(held, ['bash'])
    expect(active).toEqual([['bash', 'fs_read'], ['bash']])
    expect(lifted).toEqual([['bash', 'fs_read']])
    externalToolLimit(held, [])
    expect(lifted).toEqual([['bash', 'fs_read'], ['bash']])
    expect(active).toHaveLength(2)
  })
})

describe('the tools a preset mounts for its own agents', () => {
  /** A registry whose scopes see the names they were set up with; no scope sees the unscoped list. */
  const scopedRegistry = (byPreset: Record<string, readonly string[]>, global: readonly string[]) => {
    const byKey = new Map<object, readonly string[]>()
    const presets: PresetScopes = {
      acquireScope: async id => {
        const names = id === undefined ? undefined : byPreset[id]
        if (names === undefined) throw new Error(`Unknown agent preset: ${id}`)
        const key = {}
        byKey.set(key, names)
        return { key, async [Symbol.asyncDispose]() {} }
      },
    }
    const listed = (names: readonly string[]) => names.map(name => ({ name, description: `the ${name} tool` }))
    const registry: ToolRegistry = {
      getAll: scope => listed(scope === undefined ? global : (byKey.get(scope) ?? [])),
    }
    return { registry, presets }
  }

  it('offers the union of their scopes, not only the unscoped view', async () => {
    const { registry, presets } = scopedRegistry({
      roleplay: ['activate_characters', 'read', 'write', 'run_code'],
      'roleplay-helper': ['read', 'write'],
      'world-authoring': ['read', 'bash'],
      'lorebook-authoring': ['web_search'],
    }, ['global_only'])
    const offered = await presetExternalTools(registry, presets)
    expect(offered.map(tool => tool.name)).toEqual(['read', 'write'])
    expect(offered.find(tool => tool.name === 'read')).toEqual({ name: 'read', description: 'the read tool' })
  })

  it('leaves out a preset this deployment does not have, and falls back to the unscoped view when it has none of them', async () => {
    const { registry, presets } = scopedRegistry({ roleplay: ['read'] }, ['global_only'])
    expect((await presetExternalTools(registry, presets)).map(tool => tool.name)).toEqual(['read'])
    const empty = scopedRegistry({}, ['global_only'])
    expect((await presetExternalTools(empty.registry, empty.presets)).map(tool => tool.name)).toEqual(['global_only'])
  })

  it('lets go of each preset scope it read', async () => {
    const byPreset: Record<string, readonly string[]> = { roleplay: ['read'], 'roleplay-helper': ['write'] }
    const disposed: string[] = []
    const scopes = new Map<object, readonly string[]>()
    const presets: PresetScopes = {
      acquireScope: async id => {
        const names = id === undefined ? undefined : byPreset[id]
        if (names === undefined) throw new Error(`Unknown agent preset: ${id}`)
        const key = {}
        scopes.set(key, names)
        return { key, async [Symbol.asyncDispose]() { disposed.push(names.join()) } }
      },
    }
    const registry: ToolRegistry = { getAll: scope => (scope === undefined ? [] : (scopes.get(scope) ?? [])).map(name => ({ name, description: name })) }
    expect((await presetExternalTools(registry, presets)).map(tool => tool.name)).toEqual(['read', 'write'])
    expect(disposed.sort()).toEqual(['read', 'write'])
  })
})

describe('the tools an agent sees through its preset scope', () => {
  it('are read from the preset scope, not from the unscoped view', () => {
    const presetScope = {}
    const scoped: ToolRegistry = {
      getAll: scope => (scope === presetScope ? ['bash', 'read', 'write', 'activate_characters'] : ['global_only', 'read'])
        .map(name => ({ name, description: `the ${name} tool` })),
    }
    const board = { gameMaster: { read: true }, characters: { read: true, global_only: true } }
    expect(externalGiven(scoped, board, 'gameMaster', presetScope)).toEqual(['read'])
    expect(externalWithheld(scoped, board, 'gameMaster', presetScope)).toEqual(['bash', 'write'])
    expect(externalWithheld(scoped, board, 'gameMaster')).toEqual(['global_only'])
    expect(externalGiven(scoped, board, 'characters', presetScope)).toEqual(['read'])
    expect(charactersGiven(scoped, board, true, presetScope)).toEqual([])
  })

  it('is the parent of the scope DSH gives an agent, and opens no view for an agent outside any preset', async () => {
    const root = new Context()
    const presetKey = {}
    const agentKey = {}
    let agentCtx: Context | undefined
    await root.plugin({
      name: 'mint-scopes',
      apply: (ctx: Context) => {
        createScope(ctx, presetKey)
        agentCtx = createScope(ctx, agentKey, { parent: presetKey }).ctx
      },
    })
    expect(presetScopeOf({ ctx: agentCtx as Context })).toBe(presetKey)
    expect(presetScopeOf({ ctx: root })).toBeUndefined()
  })
})
