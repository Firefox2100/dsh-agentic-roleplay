import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import * as compaction from '@deepseek-ai/dsh-compaction-basic'
import { parseCommand } from '@deepseek-ai/dsh-commands'
import * as tools from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { describe, expect, it } from 'vitest'
import { DSH_RELEASES } from '../../../../scripts/dsh-compat.mjs'
import { SCROLL_BODY } from '../../src/client/interface/conversation-body.ts'

/**
 * The bundle builds its children (characters, record keeper) below DSH's sub-agent API, from the
 * helpers DSH exports for sub-agent providers. This fails when DSH changes what they rely on,
 * so that an upgrade is a deliberate piece of work (see docs/dsh-api-usage.md) and not a surprise.
 */
const require = createRequire(import.meta.url)

/** Reads a declaration file out of an installed DSH package, so an upgrade fails here instead of at run time. */
const declaration = (name: string, file = join('lib', 'types', 'index.d.ts')): string =>
  readFileSync(join(dirname(require.resolve(`@deepseek-ai/${name}/package.json`)), file), 'utf8')

/** The packages whose behaviour the bundle builds on, all published together with the runtime. */
const DSH_PACKAGES = [
  'dsh-subagent',
  'dsh-tools',
  'dsh-agent',
  'dsh-session',
  'dsh-session-data',
  'dsh-session-store',
  'dsh-host-webserver',
  'dsh-tool-registry-native',
  'dsh-compaction-basic',
  'dsh-sandbox-policy',
]

/**
 * The 0.3.0 interfaces this bundle builds on, read out of the installed declarations. Each entry names
 * the code that depends on it, so an upgrade failure says what moved and where it is used.
 */
const DSH_030_CONTRACTS: { package: string; file?: string; pattern: RegExp; usedBy: string }[] = [
  { package: 'dsh-tools', pattern: /export type \{ AgentToolRegistry \}/, usedBy: 'the root exposes AgentToolRegistry as a type only, which is why its value comes from the pipeline subpath' },
  { package: 'dsh-tools', file: join('lib', 'types', 'agent-tools.d.ts'), pattern: /set\(agent: Agent, names: readonly string\[\]\): void/, usedBy: 'AgentTools.update replaces one agent\'s set with set(agent, names)' },
  { package: 'dsh-tools', pattern: /include\(registry:/, usedBy: 'AgentTools includes its registry' },
  { package: 'dsh-tools', pattern: /restrict\(filter:/, usedBy: 'host/orchestration/hooks.ts restricts the external-tool switchboard' },
  { package: 'dsh-tools', pattern: /getAll\(scope\?: ScopeKey\): readonly ToolDefinition\[\]/, usedBy: 'orchestration.ts reads the unscoped tool list' },
  { package: 'dsh-host-webserver', pattern: /register\(route: WebRoute \| WebResourceRoute\): \(\) => void/, usedBy: 'host/http/ registers its API' },
  { package: 'dsh-host-webserver', pattern: /auth\?: WebAuthenticationRule/, usedBy: 'host/http/ returns an auth policy for every route' },
  { package: 'dsh-host-webserver', pattern: /export type WebAuthPolicy = 'anonymous' \| 'required' \| 'deny'/, usedBy: 'host/http/ picks the route\'s auth policy' },
  { package: 'dsh-session-store', pattern: /static fromData\(data: SessionData, options: SessionConstructionOptions/, usedBy: 'host/agent/detached.ts constructs the opening Session' },
  { package: 'dsh-session-data', file: join('lib', 'types', 'data-array.d.ts'), pattern: /constructor\(log: CheckSessionLogResult, service: SessionDataService\)/, usedBy: 'ArraySessionData binds the session data service' },
  { package: 'dsh-session-data', file: join('lib', 'types', 'data.d.ts'), pattern: /\bsessionData: SessionDataService\b/, usedBy: 'ctx.sessionData is that service' },
]

describe('the DSH this bundle is built against', () => {
  it('is a DSH release whose contracts this bundle was tested against', () => {
    const installed = DSH_PACKAGES.map(name => (require(`@deepseek-ai/${name}/package.json`) as { version: string }).version)
    expect(new Set(installed).size, `the installed DSH packages disagree: ${installed.join(', ')}`).toBe(1)
    expect(DSH_RELEASES, `@deepseek-ai/dsh-*@${installed[0]} is not a tested release: verify it, fix what it changed, then add it to DSH_RELEASES in scripts/dsh-compat.mjs`).toContain(installed[0])
  })

  it('still exports what a helper\'s result is checked with', () => {
    expect(typeof tools.validateJsonSchemaValue).toBe('function')
    expect(typeof tools.ToolArgsError).toBe('function')
  })

  it('still exports the agent-scoped tool registry as a value from the pipeline subpath, not from the root', () => {
    expect(typeof AgentToolRegistry, 'host/tools/agent-tools.ts subclasses AgentToolRegistry').toBe('function')
    const root = declaration('dsh-tools')
    expect(root).not.toMatch(/export \{ AgentToolRegistry \}/)
  })

  it('still declares every 0.3.0 interface this bundle is built on', () => {
    for (const contract of DSH_030_CONTRACTS) {
      expect(declaration(contract.package, contract.file), contract.usedBy).toMatch(contract.pattern)
    }
  })

  it('still styles the conversation\'s scrolling body with a class the interface packs\' backdrop finds it by', () => {
    const client = readFileSync(join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')), 'lib', 'client.js'), 'utf8')
    expect(client).toMatch(new RegExp(`\\.[A-Za-z0-9]+${SCROLL_BODY}\\{`))
  })

  it('still renders the conversation input dock used by the short-screen layout', () => {
    const client = readFileSync(join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')), 'lib', 'client.js'), 'utf8')
    expect(client).toContain('conversation.input.dock')
  })
})
/**
 * The version-sensitive uses listed in docs/docs/specifications/dsh-api-contract.md. Each one is read
 * out of the installed declarations (or the runtime module) so that an upgrade which moves it fails
 * here, naming the thing that moved, instead of failing somewhere inside a turn.
 */
describe('the DSH interfaces this bundle is registered against', () => {
  it('still declares the sub-agent activation that starts each character and the record keeper', () => {
    expect(declaration('dsh-subagent'), 'ctx.subagents.startActivation() is what host/agents/child.ts starts children with').toMatch(/startActivation\(\s*spec:/)
  })

  it('still declares the token meter the compaction path reads', () => {
    expect(declaration('dsh-token-meter'), 'host/compaction/ reads ctx.tokenMeter').toMatch(/\btokenMeter:\s*TokenMeter\b/)
  })

  it('still lets a session surface report the nodes it is made of', () => {
    expect(declaration('dsh-session', join('lib', 'types', 'surface.d.ts')), 'host/compaction/ reads session.surface.nodes').toMatch(/readonly nodes:\s*readonly SessionSeq\[\]/)
  })

  it('still exports the compaction engine the story runs on', () => {
    expect(typeof compaction.BasicCompactionEngine, 'host/compaction/ constructs BasicCompactionEngine').toBe('function')
  })

  it('still takes its slot prop types from the store package this bundle keeps for types alone', () => {
    expect(
      declaration('dsh-client-ui-slots', join('lib', 'types', 'client', 'index.d.ts')),
      'the devDependency on @deepseek-ai/dsh-client-store in packages/dsh-agentic-roleplay-core/package.json exists only for this import; when it is gone the dependency is dead',
    ).toContain("from '@deepseek-ai/dsh-client-store'")
  })

  it('still takes commands the way the commands of a chat are registered: by name in DSH\'s own alphabet, with a hint, run by the registry', () => {
    const registry = declaration('dsh-commands')
    for (const member of ['register(', 'find(', 'list(', 'execute(']) expect(registry).toContain(member)
    const types = declaration('dsh-commands', join('lib', 'types', 'types.d.ts'))
    expect(types).toMatch(/readonly hint: string/)
    expect(registry).toMatch(/readonly handler:/)
    // a world's word in another script cannot be a command name: it is offered under the key of its flag
    expect(parseCommand('/zhaomu 找人')).toEqual({ name: 'zhaomu', rawInput: ' 找人' })
    expect(parseCommand('/招募')).toBeUndefined()
    expect(parseCommand('/Recruit')).toBeUndefined()
  })

  it('still exposes the scope an agent\'s registrations hang from, which is how a chat the web app started is unloaded', () => {
    expect(declaration('dsh-agent-loop', join('lib', 'types', 'agent.d.ts')), 'host/agent/agent-sessions.ts reads live.scope to unload a chat before replacing it').toMatch(/readonly scope: Scope/)
    const loop = declaration('dsh-agent-loop', join('lib', 'index.js'))
    expect(loop).toContain('agentLoop.scope(${id})')
    expect(loop).toContain('yield created.scope.rawDispose')
    const scope = declaration('dsh-scope')
    expect(scope, 'the unloader races rawDispose, which unwinds exactly what the agent registered').toContain('rawDispose')
    expect(scope, 'and falls back to dispose()').toMatch(/dispose\(\): Promise<void>/)
  })

  it('still lets a plugin tell the sandbox that one session may write in a folder outside its working folder', () => {
    const sandbox = declaration('dsh-sandbox-policy')
    expect(sandbox, 'host/workspace/grants.ts grants the story\'s writable folders to each agent\'s session').toMatch(/registerWritableRoot\(session: Session, directory: string\): \(\) => void/)
    expect(sandbox, 'ctx.sandboxPolicy is the service it is called on').toMatch(/\bsandboxPolicy:\s*SandboxPolicyService\b/)
  })
})
