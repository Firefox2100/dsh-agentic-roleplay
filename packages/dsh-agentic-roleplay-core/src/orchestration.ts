import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
// Type-only: declares `ctx.attachments`.
import type {} from '@deepseek-ai/dsh-attachment'
import { silenceHarnessDevContext, silenceRuntimeContext } from './host/prompts/dev-context.ts'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@dsh-agentic-roleplay/state'
import type { DecisionService } from '@dsh-ai-providers/core'
import { languageOf, translator } from 'dsh-roleplay-model'
import { RESOURCE_HINT_SECTION, resourceHint } from './host/tools/resource-hint.ts'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { recordKeeper } from './host/orchestration/committer.ts'
import { Timelines } from './host/timeline/service.ts'
import { suggestionWriter } from './host/orchestration/suggester.ts'
import { triggerJudge } from './host/triggers/judge.ts'
import { outputGates } from './host/decisions/gates.ts'
import { variableTracker } from './host/variables/tracker.ts'
import { hookChecks, ruleChecks } from './host/decisions/extras.ts'
import { backgroundChecks } from './host/decisions/lookups.ts'
import { createTriggerTools } from './host/orchestration/trigger-tools.ts'
import { situationChecks } from './host/decisions/situation.ts'
import { errandChecks } from './host/decisions/errands.ts'
import { factionStrategist } from './host/factions/strategist.ts'
import { storyPlanner } from './host/plan/planner.ts'
import { memoryReflector } from './host/memory/reflection.ts'
import { worldAuthor } from './host/authoring/author-agent.ts'
import type {} from './host/tools/authoring-tools.ts'
import { installHooks } from './host/orchestration/hooks.ts'
import { readMetadata } from './host/storage/metadata.ts'
import { COMMANDS_CODEC } from './host/storage/story-meta.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { PERSONA_SECTION, PROTOCOL_SECTION } from './host/orchestration/prompt.ts'
import { chatSessionId, roleplaySessionOf } from './shared/chat.ts'
import { TurnTraces, sessionOfChat, tracerOf } from './host/observability/trace.ts'
import { liveSettings } from './host/sessions/settings.ts'
import { readProblems, recordProblem } from './host/sessions/problems.ts'
import type { ChatSettings } from './shared/settings.ts'
import { storesOf } from './host/orchestration/store.ts'
import { toolEnabled } from './shared/tools.ts'
import { describeChecks } from './host/dice/describe.ts'
import { RollReplay } from './host/dice/replay.ts'
import { createDiceTools, sessionFolder, type DiceLink } from '@dsh-agentic-roleplay/state'
import { noteOwnTools } from './host/tools/external.ts'
import { tickAutonomy } from './host/orchestration/autonomy.ts'
import { askAside, asideStatus } from './host/orchestration/aside.ts'
import { setChildDiscard } from './host/agents/child.ts'
import { registerFoldersJail } from './host/workspace/jail.ts'
import { storyRoots } from './host/workspace/service.ts'
import { workspaceOf } from './host/workspace/folders.ts'
import { FALLBACK_LANGUAGE, shippedText } from './host/prompts/library.ts'
import { commandFlagKey } from './shared/commands.ts'
import { STANDING_PROMPT } from './host/import/extract.ts'
import { currentTurn } from './host/orchestration/current-turn.ts'
import { createClaimTools } from './host/orchestration/claim-tools.ts'
import { createTools, PREVIEW_TOOL, type ToolDeps } from './host/orchestration/tools.ts'
import { characterRoom, concurrencyLimitOf, CharacterConcurrencyGovernor } from './host/orchestration/concurrency.ts'
import { createCheckNarrateTool } from './host/orchestration/check-tool.ts'
import { EmbeddingIndex, type Embedder } from './host/memory/embedding-index.ts'
import { rerankMemories } from './host/memory/rerank-memories.ts'
import { TurnEngine } from './host/orchestration/turn-engine.ts'
import { ImageJobs } from './host/images/jobs.ts'
import { MusicJobs } from './host/music/jobs.ts'
import { guarded } from './host/residency/guard.ts'
import { pictureReuse } from './host/images/reuse.ts'
import type {} from './host/orchestration/service.ts'
import type {} from './host/storage/roleplay-root.ts'
import { wordsOf } from './shared/narration.ts'

export const name = '@dsh-agentic-roleplay/core/orchestration'

/**
 * Mounted by the `roleplay` agent preset, so it applies to roleplay chats only.
 * One instance serves every chat of the preset: state is kept per chat.
 */
export const inject = ['roleplayOrchestration', 'roleplayState', 'roleplayRoot', 'roleplayPrompts', 'tools', 'subagents', 'systemPrompt', 'agents']

export function apply(ctx: Context): void {
  silenceHarnessDevContext(ctx)
  const boundaries = () => ctx.roleplayOrchestration.boundaries
  const sessionsDir = () => join(ctx.roleplayRoot.path, 'sessions')
  /**
   * What the runtime could not do. It is logged, and kept in the story when the caller names the chat, so
   * that the player can see a keeper or a trigger that failed instead of the turn quietly going on.
   */
  const problem = (message: string, chat?: string): void => {
    ctx.logger.warn(`roleplay: ${message}`)
    if (chat === undefined) return
    const id = roleplaySessionOf(chat)
    if (id === undefined) return
    try {
      recordProblem(ctx.roleplayState.openSession(sessionsDir(), id), message)
    } catch {
      // The story is already in trouble; the name it was logged under is still there.
    }
  }
  // The decision service is optional: a site set to use it falls back to the language model without it.
  const residency = () => ctx.roleplayOrchestration.residency
  const decisions = (): DecisionService | undefined => guarded(residency(), 'decision', ctx.get('decisions'), ['decide'])
  const embeddings = (): Embedder | undefined => guarded(residency(), 'embedding', ctx.get('embeddings'), ['embed'])
  // The embedding plugin is optional: without it, or while it fails, memory is searched by words alone.
  const index = new EmbeddingIndex({
    embedder: embeddings,
    story: (chat) => {
      const id = roleplaySessionOf(chat)
      if (id === undefined) return undefined
      const folder = sessionFolder(sessionsDir(), id)
      return { story: ctx.roleplayState.openSession(sessionsDir(), id), options: () => liveSettings(folder, problem).embedding.options }
    },
    problem,
  })
  const stores = storesOf(ctx.roleplayState, sessionsDir, problem, (chat, text, signal) => index.queryVector(chat, text, signal), undefined, (language, id, variables, session) => ctx.roleplayPrompts.text(id, language, variables, session))
  // The provider's concurrency groups may allow fewer calls than the chat's calibrated character count, and the
  // last waves of character answers on a route may have shown that asking all of those at once makes it queue.
  const governor = new CharacterConcurrencyGovernor()
  const routeOf = (chat: string): string | undefined => ctx.agents.get(SessionId(chat))?.model.current()?.provider
  const ceilingFor = (chat: string): number => characterRoom(stores(chat)?.settings().characterConcurrency ?? 1, concurrencyLimitOf(ctx.get('aiProviders'), routeOf(chat)))
  const roomFor = (chat: string): number | undefined => governor.limit(routeOf(chat), ceilingFor(chat))
  const timed = (chat: string, durations: readonly number[]): void => { governor.observe(routeOf(chat), ceilingFor(chat), durations) }
  const engine = new TurnEngine(boundaries, stores, problem, chat => { index.schedule(chat) }, roomFor, timed)

  // The ranker exists while a reranking service does, so that it never stands in the way of another plugin's ranker.
  ctx.inject(['rerankers'], (scope) => {
    scope.effect(() => ctx.roleplayState.rankMemories(rerankMemories({ reranker: () => guarded(residency(), 'reranker', scope.rerankers, ['rerank']), problem })), 'roleplay: rerank memories')
  })
  ctx.effect(() => ctx.roleplayOrchestration.replace({ committer: recordKeeper({ agentOf: chat => ctx.agents.get(SessionId(chat)) }) }), 'roleplay: record keeper')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ judge: triggerJudge({ agentOf: chat => ctx.agents.get(SessionId(chat)), decisions, problem }) }), 'roleplay: trigger judge')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ outputGate: outputGates({ agentOf: chat => ctx.agents.get(SessionId(chat)), decisions, earlier: (chat, count) => timelines.narrationBefore(chat, count), problem }) }), 'roleplay: output gates')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ ruleCheck: ruleChecks({ decisions, problem }) }), 'roleplay: rule check')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ hookCheck: hookChecks({ decisions, problem }) }), 'roleplay: hook check')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ backgroundCheck: backgroundChecks({ decisions, problem }) }), 'roleplay: background check')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ situationGate: situationChecks({ agentOf: chat => ctx.agents.get(SessionId(chat)), decisions, problem }) }), 'roleplay: situation check')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ strategist: factionStrategist({ agentOf: chat => ctx.agents.get(SessionId(chat)) }) }), 'roleplay: faction strategist')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ planKeeper: storyPlanner({ agentOf: chat => ctx.agents.get(SessionId(chat)) }) }), 'roleplay: story plan')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ reflector: memoryReflector({ agentOf: chat => ctx.agents.get(SessionId(chat)), decisions, problem }) }), 'roleplay: reflection')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ author: worldAuthor({ agentOf: chat => ctx.agents.get(SessionId(chat)), external: parent => ctx.get('roleplayAuthoringTools')?.given(parent.ctx.tools, 'worldAuthor') ?? [] }) }), 'roleplay: world author')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ errandKeeper: errandChecks({ decisions, problem }) }), 'roleplay: errands')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ variableTracker: variableTracker({ agentOf: chat => ctx.agents.get(SessionId(chat)), decisions, problem }) }), 'roleplay: tracked values')
  ctx.effect(() => ctx.roleplayOrchestration.replace({ suggester: suggestionWriter({ agentOf: chat => ctx.agents.get(SessionId(chat)) }) }), 'roleplay: suggestions')
  ctx.effect(() => ctx.roleplayState.bind((agentSessionId) => {
    const id = roleplaySessionOf(agentSessionId)
    const agent = ctx.agents.get(SessionId(agentSessionId))
    if (id === undefined || agent === undefined) return undefined
    const session = ctx.roleplayState.openSession(sessionsDir(), id)
    return {
      session,
      turn: currentTurn(agent),
      policy: liveSettings(sessionFolder(sessionsDir(), id)).memory,
      queryVector: (text, signal) => index.queryVector(agentSessionId, text, signal),
      engineVariables: () => (readMetadata(session.metadata, COMMANDS_CODEC) ?? []).map(commandFlagKey),
    }
  }), 'roleplay: state tools')
  const settingsOf = (context: object): { session: string; settings: ChatSettings } | undefined => {
    const chat = (context as { agent?: Agent }).agent?.session.id
    const session = chat === undefined ? undefined : roleplaySessionOf(chat)
    return session === undefined ? undefined : { session, settings: liveSettings(sessionFolder(sessionsDir(), session), problem) }
  }
  /** What the game master is told of the dice, when it has a dice tool; nothing when it has none. */
  const diceSection = (context: object, chat: { session: string; settings: ChatSettings } | undefined, language: string): string => {
    const chatId = (context as { agent?: Agent }).agent?.session.id
    const store = chatId === undefined ? undefined : stores(chatId)
    if (chat === undefined || store === undefined) return ''
    const on = ['roll_check', 'roll_dice', 'list_checks'].filter(tool => toolEnabled(chat.settings.tools, 'gameMaster', tool))
    if (on.length === 0) return ''
    const checks = on.includes('roll_check') ? describeChecks(store.story.dice.checks(), translator(languageOf(language))) : ''
    return ctx.roleplayPrompts.text('roleplay/dice', language, { tools: on.join(', '), checks }, chat.session)
  }
  /** What the world carries as standing rules (the card's always-on rules), with a line that says what they are; nothing for a world that has none. */
  const standingSection = (text: string, language: string): string => {
    if (text.trim() === shippedText(STANDING_PROMPT, language).trim()) return ''
    const tr = translator(languageOf(language))
    return `${tr('The standing rules of this world. Apply them on every turn:')}\n\n${text}`
  }
  for (const [name, order, id] of [
    [PERSONA_SECTION, ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), 'roleplay/persona'],
    [PROTOCOL_SECTION, ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'), 'roleplay/game-master'],
  ] as const) {
    ctx.systemPrompt.section({
      name,
      order,
      interpolate: false,
      text: (context) => {
        const chat = settingsOf(context)
        const language = chat?.settings.prompts.language ?? FALLBACK_LANGUAGE
        // A chat that shows no preview is not told about one.
        const part = (name: string): string => ctx.roleplayPrompts.text(name, language, {}, chat?.session)
        const variables = id === 'roleplay/game-master' ? { preview: chat?.settings.preview.enabled === false ? '' : part('roleplay/preview'), dice: diceSection(context, chat, language), standing: standingSection(part(STANDING_PROMPT), language) } : id === 'roleplay/persona' ? { style: part('roleplay/style') } : {}
        return ctx.roleplayPrompts.text(id, language, variables, chat?.session)
      },
    })
  }
  ctx.systemPrompt.section({
    name: RESOURCE_HINT_SECTION,
    order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
    interpolate: false,
    text: (context) => {
      const chat = settingsOf(context)
      return resourceHint(ctx.tools.getAll(context.scope).map(tool => tool.name), ctx.tools.getAll().map(tool => tool.name), translator(languageOf(chat?.settings.prompts.language ?? FALLBACK_LANGUAGE)))
    },
  })
  // The story has no files and no wall clock of its own: the directory line and DSH's runtime facts would tell a character about the machine and this session instead of the scene.
  silenceRuntimeContext(ctx)
  const rolls = new RollReplay(chat => stores(chat)?.settings().rewind.rolls ?? 'reroll')
  const turnTraces = new TurnTraces(() => tracerOf(ctx))
  const toolDeps: ToolDeps = { engine, boundaries, stores, turnOf: currentTurn, roller: chat => rolls.roller(chat), delivered: (chat, output) => { turnTraces.output(chat, wordsOf(output.segments, segment => `${segment.name}: ${segment.text}`).join('\n\n')); const node = timelines.delivered(chat, output); if (node !== undefined) { images.afterDelivery(chat, node, output); musicJobs?.afterDelivery(chat, output) } return node } }
  const [previewTool, ...tools] = [...createTools(toolDeps)].sort((a, b) => Number(b.name === PREVIEW_TOOL) - Number(a.name === PREVIEW_TOOL))
  noteOwnTools(tools)
  if (previewTool !== undefined) noteOwnTools([previewTool])
  for (const tool of tools) ctx.tools.register(tool)
  ctx.effect(() => { ctx.roleplayOrchestration.reflect = chat => engine.reflect(chat); ctx.roleplayOrchestration.plan = chat => engine.plan(chat); ctx.roleplayOrchestration.reflecting = chat => engine.reflecting(chat); ctx.roleplayOrchestration.playing = chat => engine.playing(chat); ctx.roleplayOrchestration.progressOf = chat => engine.progressOf(chat); ctx.roleplayOrchestration.recallPreview = (chat, request, signal) => engine.recallPreview(chat, request, signal); ctx.roleplayOrchestration.wantSuggestions = chat => engine.wantSuggestions(chat); return () => { ctx.roleplayOrchestration.wantSuggestions = () => undefined; ctx.roleplayOrchestration.recallPreview = () => Promise.reject(new Error('the orchestration is not running')); ctx.roleplayOrchestration.reflect = () => Promise.reject(new Error('the orchestration is not running')); ctx.roleplayOrchestration.plan = () => Promise.reject(new Error('the orchestration is not running')); ctx.roleplayOrchestration.reflecting = () => false; ctx.roleplayOrchestration.playing = () => false; ctx.roleplayOrchestration.progressOf = () => undefined } }, 'roleplay: reflection control')
  ctx.effect(() => setChildDiscard((child, cwd, session) => ctx.roleplayOrchestration.discardChild(child, cwd, session), (child, error) => { ctx.logger.warn(`roleplay: could not remove the transient helper ${child}: ${error instanceof Error ? error.message : String(error)}`) }), 'roleplay: transient helpers')
  ctx.effect(() => { ctx.roleplayOrchestration.aside = (chat, request, signal) => askAside({ stores, boundaries, agentOf: id => ctx.agents.get(SessionId(id)) }, chat, request, signal); ctx.roleplayOrchestration.asideStatus = chat => asideStatus({ stores }, chat); return () => { ctx.roleplayOrchestration.asideStatus = () => undefined; ctx.roleplayOrchestration.aside = () => Promise.reject(new Error('the orchestration is not running')) } }, 'roleplay: aside')
  ctx.effect(() => { ctx.roleplayOrchestration.autonomy = async (chat, signal) => { const started = Date.now(); const run = await tickAutonomy({ engine, stores, boundaries, agentOf: id => ctx.agents.get(SessionId(id)), wall: Date.now, problem, decisions }, chat, signal); stores(chat)?.autonomy?.looked?.(run.outcome, Date.now()); const tracer = tracerOf(ctx); if (tracer !== undefined && (run.moved > 0 || run.outcome === 'wrote' || run.outcome === 'declined')) tracer.start({ name: 'autonomy look', kind: 'span', metadata: { outcome: run.outcome, moved: run.moved, seconds: (Date.now() - started) / 1000 }, trace: { name: 'autonomy look', sessionId: sessionOfChat(chat), tags: ['roleplay', 'autonomy'] } }).end({ output: run }); return run }; return () => { ctx.roleplayOrchestration.autonomy = () => Promise.resolve({ outcome: 'off', moved: 0 }) } }, 'roleplay: autonomy')
  ctx.effect(() => { ctx.roleplayOrchestration.settle = chat => engine.idle(chat); return () => { ctx.roleplayOrchestration.settle = () => Promise.resolve() } }, 'roleplay: settle records')
  let imageJobs: ImageJobs | undefined
  let musicJobs: MusicJobs | undefined
  const timelines = new Timelines({
    state: ctx.roleplayState,
    sessionsDir,
    engine,
    agentOf: chat => Promise.resolve(ctx.agents.get(SessionId(chat))),
    keepSnapshots: id => liveSettings(sessionFolder(sessionsDir(), id), problem).rewind.keepSnapshots,
    cancel: chat => { imageJobs?.cancel(chat); musicJobs?.cancel(chat) },
    problems: id => {
      try {
        return readProblems(ctx.roleplayState.openSession(sessionsDir(), id))
      } catch {
        // The session can be gone while its view is being built; the turns are what matter then.
        return []
      }
    },
  })
  const images = new ImageJobs({
    state: ctx.roleplayState,
    sessionsDir,
    timelines,
    service: () => guarded(residency(), 'image', ctx.get('imageGeneration'), ['generate']),
    turnStore: chat => stores(chat),
    reuseExisting: pictureReuse({ decisions, embedder: embeddings, problem }),
    // a picture is made while the story's own model may still be writing its records, and making it unloads that model
    beforeGeneration: async (chat, signal) => { if (residency()?.conflicts('image', 'main') === true) await Promise.race([engine.quiesce(chat), new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })]) },
    agentOf: chat => ctx.agents.get(SessionId(chat)),
    settings: id => liveSettings(sessionFolder(sessionsDir(), id), problem),
    attachments: () => ctx.get('attachments'),
    embedder: embeddings,
    problem,
  })
  imageJobs = images
  const music = new MusicJobs({
    sessionsDir,
    service: () => guarded(residency(), 'music', ctx.get('musicGeneration'), ['generate']),
    agentOf: chat => ctx.agents.get(SessionId(chat)),
    settings: id => liveSettings(sessionFolder(sessionsDir(), id), problem),
    // a piece made on this machine may unload the story's model, so it waits for the story's own work
    beforeGeneration: async (chat, signal) => { if (residency()?.conflicts('music', 'main') === true) await Promise.race([engine.quiesce(chat), new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })]) },
    turnOf: id => { const agent = ctx.agents.get(SessionId(chatSessionId(id))); return agent === undefined ? 0 : currentTurn(agent) },
    problem,
  })
  musicJobs = music
  ctx.effect(() => {
    ctx.roleplayOrchestration.halt = async (chat) => { images.cancel(chat); music.cancel(chat); engine.stop(chat); await engine.quiesce(chat); engine.forget(chat) }
    ctx.roleplayOrchestration.quiesce = chat => engine.quiesce(chat)
    ctx.roleplayOrchestration.reindex = (chat) => { index.schedule(chat) }
    // The agent services this plugin depends on unload after it does, and a helper still starting then would wait for them forever.
    return async () => {
      ctx.roleplayOrchestration.halt = () => Promise.resolve()
      ctx.roleplayOrchestration.quiesce = () => Promise.resolve()
      ctx.roleplayOrchestration.reindex = () => undefined
      images.cancelAll()
      music.cancelAll()
      engine.stopAll()
      await engine.quiesceAll()
    }
  }, 'roleplay: halt')
  ctx.effect(() => { ctx.roleplayOrchestration.timelines = timelines; return () => { ctx.roleplayOrchestration.timelines = undefined } }, 'roleplay: timelines')
  ctx.effect(() => { ctx.roleplayOrchestration.music = music; return () => { ctx.roleplayOrchestration.music = undefined } }, 'roleplay: music')
  ctx.effect(() => { ctx.roleplayOrchestration.images = images; return () => { ctx.roleplayOrchestration.images = undefined } }, 'roleplay: images')
  const diceLink = (chat: string): DiceLink | undefined => {
    const store = stores(chat)
    const agent = ctx.agents.get(SessionId(chat))
    return store === undefined || agent === undefined ? undefined : { session: store.story, turn: currentTurn(agent) }
  }
  registerFoldersJail(ctx, { roots: async session => await storyRoots(ctx.roleplayRoot.path, sessionFolder(sessionsDir(), session)), workspace: () => workspaceOf(ctx.roleplayRoot.path) })
  installHooks(ctx, { picture: async (chat) => { const session = roleplaySessionOf(chat); if (session === undefined) throw new Error('this chat is not a story'); await images.generateLatest(session) }, received: (chat, pictures, signal) => { const session = roleplaySessionOf(chat); return session === undefined ? Promise.resolve([]) : images.receive(session, pictures, signal) }, traces: turnTraces, engine, boundaries, stores, timelines, rolls, folders: async chat => { const session = roleplaySessionOf(chat); return session === undefined ? undefined : await storyRoots(ctx.roleplayRoot.path, sessionFolder(sessionsDir(), session)) }, previewTool: previewTool!, optionalTools: [...createDiceTools(diceLink, { rollerFor: chat => rolls.roller(chat) }), createCheckNarrateTool(toolDeps), ...createTriggerTools(toolDeps), ...createClaimTools(toolDeps)] })
}
