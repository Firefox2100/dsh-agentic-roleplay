import type { Context } from '@deepseek-ai/cordis'
import { limitAuthoringAgents } from './host/tools/authoring-tools.ts'
import { guardAuthoringTurns } from './host/authoring/turn-guard.ts'
import type {} from '@deepseek-ai/dsh-system-prompt'
// Type-only: declares `ctx.attachments`.
import type {} from '@deepseek-ai/dsh-attachment'
import { silenceHarnessDevContext, silenceRuntimeContext } from './host/prompts/dev-context.ts'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from './host/worlds/catalog.ts'
import { AuthoredWorldReader, authoredWorldReadTools } from './host/authoring/read-tools.ts'
import { authoredWorldWriteTools, authoringApproval, readAuthoredEntityDocument, validateMutation } from './host/authoring/write-tools.ts'
import type { AuthoredEntityKind } from './host/authoring/documents.ts'
import { trimOldResults } from './host/agent/history-trim.ts'
import type {} from '@deepseek-ai/dsh-token-meter'
import { registerWithVisibility } from './host/authoring/tool-visibility.ts'
import { registerPackJail } from './host/authoring/pack-jail.ts'
import { registerAuthoringSkills } from './host/authoring/skills.ts'
import { worldPackTools } from './host/authoring/pack-tools.ts'
import { worldPromptTools } from './host/authoring/prompt-tools.ts'
import { worldImageTools } from './host/authoring/image-tools.ts'
import { worldWorkflowTools } from './host/authoring/workflow-tools.ts'
import type { ImageGenerationService } from '@dsh-ai-providers/core'
import { MUSIC_MUTATION_TOOLS, worldMusicTools } from './host/authoring/music-tools.ts'
import type { MusicJobs } from './host/music/jobs.ts'
import type { WorkflowService } from './host/images/workflows.ts'
import { importHooks, importTools } from './host/import/tools.ts'
import { cardTools } from './host/import/card-tools.ts'
import { updateHooks, updateTools } from './host/import/update-tools.ts'
import { presetTools } from './host/import/preset-tools.ts'
import { openingTools } from './host/import/opening-tools.ts'
import { registerCheckpointTools } from './host/authoring/checkpoint-tools.ts'
import { isReviewing } from './host/import/run-import.ts'
import { checkTools } from './host/checks/tools.ts'
import { checkCommands } from './host/checks/commands.ts'
import { translateTools } from './host/translate/tools.ts'
import type {} from './host/import/service.ts'
import type {} from './host/prompts/library.ts'
import type {} from './host/worlds/authoring-language.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { authoredWorldOf } from './shared/authoring-chat.ts'
import { readWorldInfo } from './host/worlds/world-info.ts'
import type { WorldInfo } from './shared/world-info.ts'
import { FALLBACK_LANGUAGE } from './host/prompts/library.ts'

export const name = '@dsh-agentic-roleplay/core/authoring'
export const inject = ['roleplayWorlds', 'roleplayImport', 'roleplayPrompts', 'roleplayAuthoringLanguages', 'roleplayAuthoringTools', 'roleplayCheckpoints', 'tools', 'systemPrompt', 'agents']

export function apply(ctx: Context): void {
  silenceHarnessDevContext(ctx)
  silenceRuntimeContext(ctx)
  const prompting = { prompts: () => ctx.roleplayPrompts, languages: () => ctx.roleplayAuthoringLanguages }
  const languageOf = (context: object): string => {
    const chat = (context as { agent?: Agent }).agent?.session.id
    const world = chat === undefined ? undefined : authoredWorldOf(chat)
    return world === undefined ? FALLBACK_LANGUAGE : ctx.roleplayAuthoringLanguages.get(world)
  }
  const reader = new AuthoredWorldReader(ctx.roleplayWorlds)
  for (const tool of authoredWorldReadTools(reader)) ctx.tools.register(tool)
  for (const tool of worldPromptTools(reader)) ctx.tools.register(tool)
  for (const tool of worldPackTools(reader)) ctx.tools.register(tool)
  for (const tool of worldImageTools(reader, { language: world => ctx.roleplayAuthoringLanguages.get(world), attachments: () => ctx.get('attachments') })) ctx.tools.register(tool)
  const workflowTools = worldWorkflowTools(reader, () => (ctx as Context & { get(name: 'imageGeneration'): WorkflowService | undefined }).get('imageGeneration') as never)
  for (const tool of workflowTools.filter(tool => tool.name !== 'choose_image_workflow')) ctx.tools.register(tool)
  const musicTools = worldMusicTools(reader, {
    jobs: () => (ctx as Context & { get(name: 'roleplayOrchestration'): { music: MusicJobs | undefined } | undefined }).get('roleplayOrchestration')?.music,
    canGenerate: () => (ctx as Context & { get(name: 'musicGeneration'): unknown }).get('musicGeneration') !== undefined,
    images: () => (ctx as Context & { get(name: 'imageGeneration'): ImageGenerationService | undefined }).get('imageGeneration'),
  })
  for (const tool of musicTools.filter(tool => !(MUSIC_MUTATION_TOOLS as readonly string[]).includes(tool.name))) ctx.tools.register(tool)
  const writeTools = [...authoredWorldWriteTools(reader), ...workflowTools.filter(tool => tool.name === 'choose_image_workflow'), ...musicTools.filter(tool => (MUSIC_MUTATION_TOOLS as readonly string[]).includes(tool.name))]
  const stagedTools = importTools(ctx.roleplayWorlds, () => ctx.roleplayImport.settings, prompting)
  const sourceTools = cardTools(ctx.roleplayWorlds)
  const newerCardTools = updateTools(ctx.roleplayWorlds)
  const presetKitTools = presetTools(ctx.roleplayWorlds, () => ctx.roleplayImport.settings, prompting)
  const offered = registerWithVisibility(ctx, [...writeTools, ...stagedTools, ...sourceTools, ...newerCardTools, ...presetKitTools], { worldDirectory: async world => (await ctx.roleplayWorlds.find(world))?.directory, hiding: world => ctx.roleplayAuthoringLanguages.toolHiding(world) })
  for (const tool of openingTools(ctx.roleplayWorlds, () => ctx.roleplayImport.settings, prompting)) ctx.tools.register(tool)
  for (const tool of translateTools(ctx.roleplayWorlds, () => ctx.roleplayImport.settings, prompting)) ctx.tools.register(tool)
  for (const tool of checkTools(reader, { settings: () => ctx.roleplayImport.settings, prompting })) ctx.tools.register(tool)
  registerCheckpointTools(ctx)
  importHooks(ctx, ctx.roleplayWorlds, prompting, ctx.roleplayImport.state)
  checkCommands(ctx, prompting)
  updateHooks(ctx, ctx.roleplayWorlds, world => ctx.roleplayAuthoringLanguages.get(world))
  const reviewing = async (chat: string): Promise<boolean> => {
    const id = authoredWorldOf(chat)
    const record = id === undefined ? undefined : await ctx.roleplayWorlds.find(id)
    return record !== undefined && await isReviewing(record.directory)
  }
  const worldDirectory = async (chat: string): Promise<string | undefined> => {
    const id = authoredWorldOf(chat)
    return id === undefined ? undefined : (await ctx.roleplayWorlds.find(id))?.directory
  }
  registerPackJail(ctx, { worldDirectory, reviewing })
  registerAuthoringSkills(ctx)
  limitAuthoringAgents(ctx, chat => (authoredWorldOf(chat) === undefined ? undefined : 'worldAuthoring'))
  guardAuthoringTurns(ctx, () => ctx.roleplayPrompts, (chat) => { const world = authoredWorldOf(chat); return world === undefined ? undefined : ctx.roleplayAuthoringLanguages.get(world) }, () => ctx.roleplayImport.settings.reasoning)
  const current = async (chat: string, kind: AuthoredEntityKind, key: string): Promise<unknown> => {
    const id = authoredWorldOf(chat)
    const record = id === undefined ? undefined : await ctx.roleplayWorlds.find(id)
    return record === undefined ? undefined : await readAuthoredEntityDocument({ id: record.summary.id, directory: record.directory }, kind, key)
  }
  const info = async (chat: string): Promise<WorldInfo | undefined> => {
    const directory = await worldDirectory(chat)
    return directory === undefined ? undefined : await readWorldInfo(directory)
  }
  // The tools a step may call are fixed before its hooks run, so what a world now holds decides the next step's: asked when the chat starts, after each tool, before each step and when a turn ends.
  const renewOffer = async (agent: Agent | undefined): Promise<void> => { if (agent !== undefined) await offered.update(agent) }
  ctx.on('agent/created', async ({ agent }) => { await renewOffer(agent) })
  for (const agent of ctx.agents.list()) renewOffer(agent).catch((error: unknown) => { ctx.logger.warn(`roleplay: the tools of ${agent.id} could not be renewed: ${error instanceof Error ? error.message : String(error)}`) })
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const downstream = await next()
    await renewOffer(exec.agent)
    return downstream
  })
  ctx.on('agent/pre-step', async (payload, next) => { // NOSONAR -- middleware must preserve the downstream step decision after trimming its session context.
    await renewOffer(payload.agent)
    const decision = await next()
    if (decision.kind !== 'enter' || payload.step !== 1 || payload.agent.session.header.origin === 'subagent') return decision
    const world = authoredWorldOf(payload.agent.session.id)
    if (world === undefined) return decision
    const meter = ctx.get('tokenMeter')
    trimOldResults(payload.agent.session, payload.turn, ctx.roleplayAuthoringLanguages.keepResultTurns(world), meter === undefined ? undefined : message => meter.estimateMessage(message))
    return decision
  })
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' || session.header.origin === 'subagent' || authoredWorldOf(session.id) === undefined) return
    ctx.roleplayImport.turnEnded(session.id)
    renewOffer(ctx.agents.get(session.id)).catch((error: unknown) => { ctx.logger.warn(`roleplay: the tools of ${session.id} could not be renewed: ${error instanceof Error ? error.message : String(error)}`) })
  })
  ctx.on('tools/pre-execute', (exec, next) => authoringApproval(exec, next, reviewing, { auto: () => ctx.roleplayImport.settings.approval === 'auto', validate: exec => validateMutation(reader, exec), current, info }))
  for (const [name, order, id] of [
    ['WORLD_AUTHORING_PERSONA', ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), 'world/persona'],
    ['WORLD_AUTHORING_PROCEDURE', ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'), 'world/procedure'],
  ] as const) {
    ctx.systemPrompt.section({ name, order, interpolate: false, text: context => ctx.roleplayPrompts.text(id, languageOf(context)) })
  }
}
