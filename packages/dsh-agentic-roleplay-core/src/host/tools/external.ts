import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf, scopeParentOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import { createTools as stateTools, createDiceTools } from '@dsh-agentic-roleplay/state'
import { createTools as masterTools } from '../orchestration/tools.ts'
import { externalEnabled, type ExternalTool, type SwitchKind } from '../../shared/tools.ts'
import type { Switchboard } from '../../shared/settings.ts'

/** The part of DSH's tool registry this needs: what is registered for one scope (or, without one, for everyone). */
export interface ToolRegistry {
  getAll(scope?: ScopeKey): readonly { name: string; description: string }[]
}

/**
 * The presets the story's agents run under, whose tools the story's switches choose from. The authoring presets are not among them: the file
 * tools they mount are their own working tools and are not offered as tools of other plugins.
 */
export const STORY_PRESETS = ['roleplay', 'roleplay-helper'] as const

/** The part of DSH's preset registry that reads what a preset registers, without an agent of it. */
export interface PresetScopes {
  acquireScope(id?: string): Promise<{ key: ScopeKey } & AsyncDisposable>
}

/** The reserved transport DSH presents tools through; it is never a tool of its own to switch. */
const RESERVED = new Set(['run_code'])

let own: Set<string> | undefined

/** The names of every tool this plugin and the state plugin register themselves: the story's own, which are not for switching here. */
export function ownToolNames(): ReadonlySet<string> {
  own ??= new Set<string>([
    ...stateTools(() => undefined, { write: true, authoring: true }).map((tool: ToolDefinition) => tool.name),
    ...stateTools(() => undefined, { write: true }).map((tool: ToolDefinition) => tool.name),
    ...createDiceTools(() => undefined).map(tool => tool.name),
    ...masterTools({} as never).map(tool => tool.name),
  ])
  return own
}

/**
 * Notes tools this plugin builds as its own. The static list above cannot name the authoring, preset and lorebook tools, which exist only once their
 * preset runs; whoever builds one says so, and the switches then never offer it as a tool of another plugin.
 */
export function noteOwnTools(tools: Iterable<{ name: string }>): void {
  const mine = own ?? ownToolNames()
  for (const tool of tools) (mine as Set<string>).add(tool.name)
}

/** The tools other plugins registered for everyone (a file or shell tool, an MCP server's tools), which a story can give to an agent. */
export function externalTools(registry: ToolRegistry): ExternalTool[] {
  const mine = ownToolNames()
  return registry.getAll().filter(tool => !mine.has(tool.name) && !RESERVED.has(tool.name)).map(tool => ({ name: tool.name, description: tool.description })).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The tools other plugins offer the story's presets. DSH keeps a preset's tools in a scope of its own, so the unscoped view (what is
 * registered for everyone) does not show the file tools a preset mounts: a story's agents see those only through their preset's scope.
 * The union over the presets is the list the switches can offer; a preset this deployment does not have is left out. When none of them
 * resolves (a standalone core install without the bundle's preset rows), the unscoped view is all there is.
 */
export async function presetExternalTools(registry: ToolRegistry, presets: PresetScopes): Promise<ExternalTool[]> {
  const seen = new Map<string, { name: string; description: string }>()
  let found = 0
  for (const id of STORY_PRESETS) {
    let lease: { key: ScopeKey } & AsyncDisposable
    try { lease = await presets.acquireScope(id) } catch { continue }
    found++
    try {
      for (const tool of registry.getAll(lease.key)) seen.set(tool.name, { name: tool.name, description: tool.description })
    } finally {
      await lease[Symbol.asyncDispose]()
    }
  }
  if (found === 0) return externalTools(registry)
  return externalTools({ getAll: () => [...seen.values()] })
}

/**
 * The preset scope an agent runs in. DSH gives an agent a scope of its own and binds its parent to the preset revision the agent joined, so the
 * preset's tools (the file tools our presets mount) are the ones its scope chain leads to. An agent outside any preset scope has none.
 */
export function presetScopeOf(agent: { ctx: Context }): ScopeKey | undefined {
  const scope = scopeOf(agent.ctx)
  return scope === undefined ? undefined : scopeParentOf(scope)
}

/**
 * The tools other plugins registered where an agent sees them: those of the global layer and those the preset of `scope` mounts. Without a scope
 * (an agent outside a preset, such as in a bare test) that is the unscoped view, as it was before DSH gave presets scopes of their own.
 */
export function externalToolsInScope(registry: ToolRegistry, scope: ScopeKey | undefined): ExternalTool[] {
  return scope === undefined ? externalTools(registry) : externalTools({ getAll: () => registry.getAll(scope) })
}

/** The external tools that are registered now and that an agent of this kind has been given. */
export function externalGiven(registry: ToolRegistry, board: Switchboard, agent: SwitchKind, scope?: ScopeKey): string[] {
  return externalToolsInScope(registry, scope).map(tool => tool.name).filter(name => externalEnabled(board, agent, name))
}

/** The external tools that are registered now and that an agent of this kind has not been given: they are taken away from it. */
export function externalWithheld(registry: ToolRegistry, board: Switchboard, agent: SwitchKind, scope?: ScopeKey): string[] {
  return externalToolsInScope(registry, scope).map(tool => tool.name).filter(name => !externalEnabled(board, agent, name))
}

/** What a character may use besides its own look-ups: nothing while it is away, because nobody is playing to see what it does with a tool. */
export function charactersGiven(registry: ToolRegistry, board: Switchboard, away: boolean, scope?: ScopeKey): string[] {
  return away ? [] : externalGiven(registry, board, 'characters', scope)
}
