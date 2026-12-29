import { join, relative } from 'node:path'
import { ImageWorkflows } from './host/images/workflow-service.ts'
import { setWorldCover } from './host/worlds/world-cover.ts'
import { roleplaySessionOf } from './shared/chat.ts'
import { authoredWorldOf, authoringChatSessionId } from './shared/authoring-chat.ts'
import { lorebookOfChat } from './shared/lorebook-chat.ts'
import { presetOfChat } from './shared/preset-chat.ts'
import { zoneOf } from './host/clock/story-clock.ts'
import { liveSettings, useChildReasoning } from './host/sessions/settings.ts'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
// Type-only: declares `ctx.attachments`.
import type {} from '@deepseek-ai/dsh-attachment'
import type { ImageGenerationService } from '@dsh-ai-providers/core'
import { offloadOf } from './shared/offload.ts'
import { guarded } from './host/residency/guard.ts'
import { ModelResidency } from './host/residency/residency.ts'
// Type-only: declares `ctx.roleplayState`.
import type {} from '@dsh-agentic-roleplay/state'
import { AgentSessions, agentServicesOf, retireChat } from './host/agent/agent-sessions.ts'
import { isPng, pictureOf, readCard } from './host/import/card.ts'
import { childSamplingOf, setChildDiscard } from './host/agents/child.ts'
import { PromptLibrary } from './host/prompts/library.ts'
import { PromptManager } from './host/prompts/manage.ts'
import { AuthoringLanguages } from './host/worlds/authoring-language.ts'
import { WorldCheckpoints } from './host/worlds/checkpoint-service.ts'
import { RoleplayImport } from './host/import/service.ts'
import { knownOutputCeiling } from './host/import/output-ceiling.ts'
import type { ImportChoices, ImportPreview } from './shared/import-card.ts'
import { actOnDraft, draftStatus } from './host/import/draft.ts'
import { statisticsOfSession } from './host/sessions/statistics.ts'
import { Playtests } from './host/playtest/playtest.ts'
import { runChecks } from './host/checks/run.ts'
import { compareSession } from './host/sessions/compare-session.ts'
import { importWithoutModel, resumeImport, startImport } from './host/import/start-import.ts'
import { findTargets, revertUpdate, startUpdate, updateStatus } from './host/import/update.ts'
import { startTranslation, worldLanguage } from './host/translate/service.ts'
import { ImportStore } from './host/import/store.ts'
import { applyPresetVerbatim, uploadPreset } from './host/import/upload-preset.ts'
import { ImportStaging } from './host/import/staging.ts'
import { AuthoringSessions } from './host/agent/authoring-sessions.ts'
import { PresetAuthoringSessions } from './host/agent/preset-authoring-sessions.ts'
import { LorebookAuthoringSessions } from './host/agent/lorebook-authoring-sessions.ts'
import { beginImport } from './host/import/begin.ts'
import { importTextFor } from './host/import/tools.ts'
import { lorebookImportMessage } from './host/authoring/lorebook-author-tools.ts'
import { Lorebooks } from './host/lorebooks/service.ts'
import { StoryFoldersService } from './host/workspace/service.ts'
import { grantStoryWritables, storyChatOf } from './host/workspace/grants.ts'
import { AutonomyTicker } from './host/autonomy/ticker.ts'
import { narrationImportMessage } from './host/authoring/preset-author-tools.ts'
import { DoctorSessions } from './host/agent/doctor-sessions.ts'
import { Config } from './host/config.ts'
import { RoleplayOrchestration } from './host/orchestration/service.ts'
import { registerApi } from './host/http/index.ts'
import { deleteSession } from './host/sessions/delete-session.ts'
import { branchSession } from './host/sessions/branch-session.ts'
import { previewChapter, startChapter } from './host/sessions/chapter.ts'
import { recapChapter } from './host/sessions/chapter-recap.ts'
import { discardOf, purgeOf } from './host/agent/purge-services.ts'
import { AuthoringTools } from './host/tools/authoring-tools.ts'
import { externalTools, presetExternalTools } from './host/tools/external.ts'
import { profileDirectory, redundantLayers, redundantLayersMessage, selectedBundles } from './host/setup/rows.ts'
import { editCalendar, editCommands, editDice, editRoutine, editVariables, readCalendarDocument, readCommandsDocument, readDiceDocument, readRoutines, readVariables } from './host/worlds/daily-life.ts'
import { addWorldLore, removeWorldLore } from './host/worlds/lore-entries.ts'
import { readSessionClaims, removeSessionClaim, setSessionClaimStatus } from './host/sessions/claims-editor.ts'
import { editSessionMemory, forgetSessionMemory } from './host/sessions/memory-editor.ts'
import { readSessionHistory } from './host/sessions/history-editor.ts'
import { editSessionNarrationVoice, editWorldCharacter as editSessionCharacter, editWorldFaction as editSessionFaction, editWorldLore as editSessionLore, editWorldPlots as editSessionPlots, editWorldPlace as editSessionPlace, editWorldRelation as editSessionRelation, editWorldThing as editSessionThing, generateSessionCharacterPortrait, generateSessionEntityImage, readWorldState, sessionCharacterPortraitFile, sessionEntityImageFile, uploadSessionCharacterPortrait, uploadSessionEntityImage } from './host/sessions/world-state.ts'
import { editWorldNarrationVoice, editWorldCharacter as editWorldFileCharacter, editWorldFaction as editWorldFileFaction, editWorldLore as editWorldFileLore, editWorldPlots as editWorldFilePlots, editWorldPlace as editWorldFilePlace, editWorldRelation as editWorldFileRelation, editWorldThing as editWorldFileThing, generateWorldCharacterPortrait, generateWorldEntityImage, readWorldEditor, readWorldTrigger, removeWorldTrigger, writeWorldTrigger, uploadWorldEntityImage, worldCharacterPortraitFile, worldEntityImageFile, uploadWorldCharacterPortrait } from './host/worlds/world-editor.ts'
import { addAvatarsToWorld, avatarsWorld, createAvatar, deleteAvatar } from './host/avatars/avatars.ts'
import { AVATARS_WORLD_ID } from './shared/avatars.ts'
import { galleryFile, listGallery, updateImage } from './host/images/gallery.ts'
import { describeWorldImage } from './host/images/world-describe.ts'
import { addToLibrary } from './host/images/library.ts'
import { deleteWorldPrompt, listWorldPrompts, readWorldPrompt, writeWorldPrompt } from './host/prompts/world-prompts.ts'
import { editWorldInfo, readWorldInfo } from './host/worlds/world-info.ts'
import { loadLocations } from './host/locations/load.ts'
import { renameSession } from './host/sessions/rename-session.ts'
import { archiveSession, restoreSession } from './host/sessions/archive-session.ts'
import { exportSession, importSession, type ArchiveDeps } from './host/sessions/session-archive.ts'
import { transcriptOfSession } from './host/sessions/transcript-session.ts'
import { readChatSettings, writeChatSettings } from './host/sessions/chat-settings.ts'
import { installFirstPartyPacks } from './host/interface/first-party.ts'
import { reflectionStatus } from './host/memory/reflection.ts'
import { resetVectors, vectorStatus } from './host/sessions/vectors.ts'
import { readActivity, readRunDetail } from './host/sessions/activity.ts'
import { readUsage } from './host/sessions/usage.ts'
import { readTraces } from './host/sessions/trace.ts'
import { createWorldPack, readWorldPackFile, writeWorldPackFile } from './host/authoring/pack-files.ts'
import { deleteWorldPackFile } from './host/interface/world-packs.ts'
import { readInterventions } from './host/sessions/interventions.ts'
import { readProblems } from './host/sessions/problems.ts'
import { InterfaceService } from './host/interface/service.ts'
import { Presets } from './host/presets/service.ts'
import { notesOfSession } from './host/sessions/notes.ts'
import { readJournal, writeJournal } from './host/reference/journal.ts'
import { referenceOfSession } from './host/reference/reference.ts'
import { decisionsOfSession } from './host/decisions/status.ts'
import { openSession } from './host/sessions/open-session.ts'
import { listSessions } from './host/sessions/list-sessions.ts'
import { startSession } from './host/sessions/start-session.ts'
import { createMusicApi } from './host/music/api.ts'
import { createWorld } from './host/worlds/create-world.ts'
import { addStarterWorld, listStarterWorlds } from './host/worlds/starter.ts'
import { worldCharacters } from './host/sessions/world-characters.ts'
import { RoleplayRoot } from './host/storage/roleplay-root.ts'
import { isSessionId, sessionDatabase, sessionFolder } from '@dsh-agentic-roleplay/state'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { chatSessionId } from './shared/chat.ts'
import { AsideFailedError, AsideRefusedError, SessionNotFoundError } from './host/sessions/errors.ts'
import { AgentUnavailableError } from './host/sessions/errors.ts'
import { matchPulledSession } from './host/sessions/pulled-session.ts'
import { TimelineError, type Timelines } from './host/timeline/service.ts'
import { WorldCatalog } from './host/worlds/catalog.ts'
import { Catalogue } from './host/catalogue/service.ts'
import { Sources, type CredentialStore } from './host/catalogue/sources.ts'
import { WorldNotFoundError } from './host/sessions/errors.ts'
import { sceneImagePath } from './host/images/storage.ts'
import { createSync } from './host/sync/wire.ts'
import { speakParts, voicesOf } from './host/speech/service.ts'
import { sharedSamplingOf, type SharedSamplingKey } from './shared/sampling.ts'
import { ImageCopies } from './host/images/copies.ts'
import { Calibrations } from './host/calibration/calibration.ts'
import { concurrencyLimitOf } from './host/orchestration/concurrency.ts'
import { DEFAULT_SETTINGS } from './shared/settings.ts'

export { Config } from './host/config.ts'
export type * from './host/orchestration/boundaries.ts'
export type { CharacterAction, CharacterFailure, CharacterReport, Commitment, Outcome, Result } from './host/orchestration/protocol.ts'
export { RoleplayOrchestration } from './host/orchestration/service.ts'
export const name = '@dsh-agentic-roleplay/core'

/** Sessions are kept by the state plugin, which the bundle installs with this one. */
export const inject = ['roleplayState', 'llm']

/** The slice of the AI providers plugin's registry that sets the controls of model requests. */
interface RequestPolicies {
  policy(policy: (request: { options: { sessionId?: unknown } }) => (Partial<Record<SharedSamplingKey, number>> & { temperature?: number; toolChoice?: 'auto' | 'required'; maxTokens?: number; priority?: 'foreground' | 'background' }) | undefined): () => void
}
export function apply(ctx: Context, config: Config) {
  const layers = (): string[] => redundantLayers(selectedBundles(profileDirectory()))
  const repeated = layers()
  if (repeated.length > 0) ctx.logger.error(redundantLayersMessage(repeated))
  // The controls of the helper agents' requests are applied by the model service that serves them, when there is one.
  ctx.inject(['aiProviders' as never], (scope) => {
    const providers = Reflect.get(scope, 'aiProviders') as RequestPolicies
    scope.effect(() => providers.policy(({ options }) => {
      if (options.sessionId === undefined) return undefined
      const id = String(options.sessionId)
      const helper = childSamplingOf(id)
      if (helper !== undefined) {
        // the ceiling is this plugin's own note on the budget, not a control of the request
        const { ceiling: _ceiling, ...controls } = helper
        return controls
      }
      // an authoring assistant that thinks without end would otherwise write until the model's own limit, minutes of it
      if (authoredWorldOf(id) !== undefined || presetOfChat(id) !== undefined || lorebookOfChat(id) !== undefined) return { maxTokens: knownOutputCeiling(config.importMaxTokens.get()), priority: 'foreground' as const }
      const session = roleplaySessionOf(id)
      // The game master's own requests: the chat is its session.
      if (session === undefined) return undefined
      const { sampling } = liveSettings(sessionFolder(join(root.path, 'sessions'), session))
      return { temperature: sampling.master, ...sharedSamplingOf(sampling), maxTokens: orchestration.recovery.budget(id, sampling.masterMaxTokens), priority: 'foreground' as const }
    }), 'roleplay: request controls')
  })
  ctx.effect(() => useChildReasoning(() => config.childReasoning.get()), 'roleplay: helper thinking level')
  const root = new RoleplayRoot(ctx, config.rootPath)
  root.start()
  const orchestration = new RoleplayOrchestration(ctx)
  // Which models may not be loaded together is read at each use; the model administration belongs to the AI providers plugin and may be absent.
  orchestration.residency = new ModelResidency({
    config: () => offloadOf(config.offload.get()),
    admin: () => ctx.get('aiModels'),
    problem: message => { ctx.logger.warn(`roleplay: ${message}`) },
  })
  const worlds = new WorldCatalog(ctx, root)
  const prompts = new PromptLibrary(ctx, root)
  prompts.bootstrap()
  // An old copy of a shipped prompt cannot be told from an edit, so one that no longer fits is reported at once but does not stop the plugin; using it still fails with the same reason.
  const edited = prompts.problems()
  if (edited.length > 0) ctx.logger.error(`these prompt files in ${prompts.directory} cannot be used (fix them, or delete a file to restore the original):\n${edited.map(problem => `${problem.path}: ${problem.message}`).join('\n')}`)
  installFirstPartyPacks(root.path)
  const languages = new AuthoringLanguages(ctx, () => join(root.path, 'worlds'))
  const authoringTools = new AuthoringTools(ctx, () => config.authoringTools.get())
  const checkpoints = new WorldCheckpoints(ctx, () => config.worldCheckpointsKept.get(), message => { ctx.logger.warn(message) })
  const agent = new AgentSessions(agentServicesOf(ctx), () => root.path)
  const autonomy = new AutonomyTicker({
    sessions: () => listSessions({ state: ctx.roleplayState, sessionsDir: () => join(root.path, 'sessions') }).sessions.map(session => ({ id: session.id, name: session.name, archived: session.archivedAt !== undefined })),
    settings: id => liveSettings(sessionFolder(join(root.path, 'sessions'), id)),
    ensure: async (id, name) => await agent.load(id, name),
    tick: async (chat, signal) => await orchestration.autonomy(chat, signal),
    problem: (message) => { ctx.logger.warn(`roleplay: ${message}`) },
  })
  ctx.effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const later = (): void => {
      const seconds = config.autonomyTickSeconds.get()
      timer = setTimeout(() => { void (seconds === 0 ? Promise.resolve(0) : autonomy.run(controller.signal)).finally(later) }, Math.max(5, seconds === 0 ? 60 : seconds) * 1000)
      timer.unref()
    }
    later()
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }, 'roleplay: stories that go on while the player is away')
  const authoring = new AuthoringSessions(agentServicesOf(ctx), () => root.path, prompts, languages, (chat, request) => beginImport({ worlds: ctx.roleplayWorlds, text: importTextFor({ prompts: () => prompts, languages: () => languages }), state: ctx.roleplayImport.state }, chat, request))
  const presetAuthoring = new PresetAuthoringSessions(agentServicesOf(ctx), () => root.path, prompts, languages)
  const lorebookAuthoring = new LorebookAuthoringSessions(agentServicesOf(ctx), () => root.path, prompts, languages)
  const doctors = new DoctorSessions(agentServicesOf(ctx), () => root.path, prompts)
  const imports = new ImportStore(() => root.path)
  const roleplayImport = new RoleplayImport(ctx, () => ({
    get maxUploadBytes() { return config.importMaxUploadBytes.get() }, concurrency: config.importConcurrency.get(), reasoning: config.importReasoning.get() || config.childReasoning.get(), model: config.importModel.get(),
    maxTokens: config.importMaxTokens.get(), variablesPerRequest: config.importVariablesPerRequest.get(), structured: config.importStructuredOutput.get(), temperature: config.importTemperature.get(), timeoutMinutes: config.importTimeoutMinutes.get(),
    decisions: config.importDecisions.get() === 'decision' ? 'decision' : 'llm', confidence: config.importConfidence.get(),
    approval: config.authoringApproval.get() === 'auto' ? 'auto' : 'ask',
  }))
  const settingsDeps = {
    sessionsDir: () => join(root.path, 'sessions'),
    pendingRecords: (id: string) => ctx.roleplayState.openSession(join(root.path, 'sessions'), id).pendingCommits.list().length,
    clockMode: (id: string) => ctx.roleplayState.openSession(join(root.path, 'sessions'), id).clock.get()?.mode,
    pendingConsolidation: (id: string) => ctx.roleplayState.openSession(join(root.path, 'sessions'), id).consolidation.pending().length,
    vectors: (id: string) => vectorStatus(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
    reflection: (id: string) => reflectionStatus(ctx.roleplayState.openSession(join(root.path, 'sessions'), id), orchestration.reflecting(chatSessionId(id))),
    activity: (id: string) => readActivity(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
    usage: (id: string) => readUsage(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
    trace: (id: string) => readTraces(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
    interventions: (id: string) => readInterventions(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
    problems: (id: string) => readProblems(ctx.roleplayState.openSession(join(root.path, 'sessions'), id)),
  }
  const staging = new ImportStaging()
  const purgeChat = purgeOf(ctx, config.sessionStorePath)
  const discardChild = discardOf(ctx, config.sessionStorePath)
  const discardFailed = (child: string, error: unknown): void => { ctx.logger.warn(`roleplay: could not remove the transient helper ${child}: ${error instanceof Error ? error.message : String(error)}`) }
  ctx.effect(() => setChildDiscard(discardChild, discardFailed), 'roleplay: transient helpers')
  ctx.effect(() => { ctx.roleplayOrchestration.discardChild = discardChild; return () => { ctx.roleplayOrchestration.discardChild = () => Promise.resolve() } }, 'roleplay: transient helpers for the orchestration')
  const chatStatus = (chatSessionId: string) => {
    // Looked up rather than injected: a profile without the agent service still loads, and the registry is DSH's own.
    const live = ctx.get('agents')?.get(SessionId(chatSessionId))
    return { chatSessionId, turns: roleplayImport.turnsOf(chatSessionId), running: live !== undefined && live.status !== 'idle' }
  }
  const deps = {
    worlds, state: ctx.roleplayState, agent, sessionData: ctx.get('sessionData'), sessionsDir: () => join(root.path, 'sessions'), root: () => root.path, avatars: () => avatarsWorld(root.path), started: (chat: string) => { ctx.roleplayOrchestration.music?.startStarter(chat) },
    settingsDefaults: () => { const performance = config.performanceDefaults.get(); return { characterConcurrency: performance.characterConcurrency, context: { ...DEFAULT_SETTINGS.context, workingTokens: performance.workingTokens, retainRatio: performance.retainRatio } } },
  }
  const archiveDeps: ArchiveDeps = { state: ctx.roleplayState, sessionsDir: deps.sessionsDir, worldsDir: () => join(root.path, 'worlds'), worldDirectory: async id => (await worlds.find(id))?.directory, maxBytes: () => config.importMaxUploadBytes.get() * 4 }
  const presetLibrary = new Presets({ root: () => root.path, worldDirectory: async worldId => (await worlds.find(worldId))?.directory, authoring: presetAuthoring, importMessage: narrationImportMessage, get maxUploadBytes() { return config.importMaxUploadBytes.get() }, staging, playing: id => orchestration.playing(chatSessionId(id)) })
  const lorebookLibrary = new Lorebooks({ root: () => root.path, authoring: lorebookAuthoring, importMessage: lorebookImportMessage, get maxUploadBytes() { return config.importMaxUploadBytes.get() }, staging, session: id => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); return ctx.roleplayState.openSession(sessions, id) }, playing: id => orchestration.playing(chatSessionId(id)) })
  const withTargets = async (preview: ImportPreview): Promise<ImportPreview> => {
    const targets = await findTargets(worlds, preview.choices.name)
    return targets.length === 0 ? preview : { ...preview, targets }
  }
  const begin = async (id: string, choices: ImportChoices, language?: string, update?: string) => update === undefined ? await startImport({ store: imports, worlds, authoring }, id, choices, language) : await startUpdate({ store: imports, worlds, authoring }, id, choices, update, language)
  const catalogue = new Catalogue({
    sources: new Sources(() => config.catalogues.get(), () => ctx.get('credentials') as CredentialStore | undefined), worlds, maxBytes: () => config.catalogueMaxBytes.get(), maxCardBytes: () => config.importMaxUploadBytes.get(),
    trashDays: () => config.catalogueTrashDays.get(), problem: (message) => { ctx.logger.warn(message) },
    stage: (kind, file, name) => staging.stage(kind, file, name),
    importPreset: async (file, title, language) => await presetLibrary.importTitled(title, file, language),
    importLorebook: async (file, title, language) => await lorebookLibrary.importTitled(title, file, language),
    previewCard: async (file, name) => await withTargets(await imports.create(readCard(file, name), isPng(file) ? pictureOf(file) : undefined)),
    startCard: begin,
    importCard: async (file, name, language) => {
      const preview = await imports.create(readCard(file, name), isPng(file) ? pictureOf(file) : undefined)
      return await startImport({ store: imports, worlds, authoring }, preview.id, preview.choices, language)
    },
  })
  void catalogue.tidy()
  const purgeSavedChat = purgeOf(ctx, config.sessionStorePath, { detach: true })
  const removeSave = (id: string): Promise<void> => deleteSession({
    state: ctx.roleplayState,
    sessionsDir: deps.sessionsDir,
    purgeChat: async (chat) => {
      await retireChat(agentServicesOf(ctx)(), chat)
      await purgeSavedChat(chat)
    },
  }, id)
  const sync = createSync(ctx, {
    config: () => config.sync.get(), root: () => root.path, worlds, orchestration, state: ctx.roleplayState,
    remove: removeSave,
    rebuild: id => matchPulledSession({ agent, sessionsDir: deps.sessionsDir, rebuild: chat => openSession({ ...deps, replaceChat: (chatId, title, events) => agent.replace(chatId, title, events, purgeChat) }, chat, { rebuild: true }) }, id).then(() => undefined),
  })
  prompts.frozen = () => sync.gate.isLocked('prompts')
  const chapterDeps = { state: ctx.roleplayState, agent, sessionData: ctx.get('sessionData'), sessionsDir: deps.sessionsDir, playing: (chat: string) => orchestration.playing(chat), quiesce: (chat: string) => ctx.roleplayOrchestration.quiesce(chat) }
  const playtests = new Playtests({
    start: request => startSession(deps, request),
    firstPlayer: async worldId => (await worldCharacters(worlds, worldId)).characters.find(character => character.role === 'playable')?.id,
    send: (id, text) => agent.send(id, text),
    timeline: id => timelinesOf(ctx, deps.sessionsDir, id).view(id),
    playing: chat => orchestration.playing(chat),
    notes: id => notesOfSession({ sessionsDir: deps.sessionsDir, open: sessionId => ctx.roleplayState.openSession(deps.sessionsDir(), sessionId) }, id),
    story: id => ctx.roleplayState.openSession(deps.sessionsDir(), id),
    trace: id => readTraces(ctx.roleplayState.openSession(deps.sessionsDir(), id)),
    halt: chat => orchestration.halt(chat),
    remove: removeSave,
    check: async (worldId) => {
      const world = await worlds.find(worldId)
      if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
      return (await runChecks({ world }, { kits: ['consistency', 'quality', 'playability'] })).findings
    },
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    turnTimeoutMs: () => 20 * 60_000,
  })
  ctx.effect(() => () => playtests.dispose(), 'roleplay: playtests')
  const calibrations = new Calibrations(ctx.llm, () => join(root.path, '.calibration', 'latest.json'), undefined, route => concurrencyLimitOf(ctx.get('aiProviders'), route))
  void calibrations.load()
  ctx.effect(() => () => calibrations.dispose(), 'roleplay: deployment calibration')
  const imageCopies = new ImageCopies({
    directory: () => join(root.path, '.cache', 'images'),
    maxBytes: () => config.imageCacheBytes.get(),
    pixels: size => (size === 'thumb' ? config.imageThumbPixels.get() : config.imagePreviewPixels.get()),
    quality: () => config.imageCopyQuality.get(),
  }, message => { ctx.logger.warn(message) })
  const imageWorkflows = new ImageWorkflows({
    root: () => root.path,
    sessionsDir: () => join(root.path, 'sessions'),
    worldDirectory: async id => (await editableWorld(worlds, id, root.path)).directory,
    service: () => ctx.get('imageGeneration'),
  })
  const music = createMusicApi({
    jobs: () => { const jobs = ctx.roleplayOrchestration.music; if (jobs === undefined) throw new AgentUnavailableError('music is not running'); return jobs },
    sessionsDir: deps.sessionsDir,
    worldDirectory: async id => (await editableWorld(worlds, id, root.path)).directory,
    canGenerate: () => ctx.get('musicGeneration') !== undefined,
  })
  registerApi(ctx, {
    calibration: calibrations,
    music,
    imageCopies,
    imageWorkflows,
    changePicture: (id, path, change) => imagesOf(ctx, () => join(root.path, 'sessions'), id).change(id, path, change),
    playtest: { status: id => playtests.status(id), start: request => playtests.start(request), stop: id => playtests.stop(id) },
    sync: sync.api, locked: sync.locked, anyLocked: () => sync.gate.any,
    catalogue,
    presets: presetLibrary,
    lorebooks: lorebookLibrary,
    folders: new StoryFoldersService({
      root: () => root.path,
      sessionFolder: (id) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); return sessionFolder(sessions, id) },
      changed: async (id) => {
        for (const agent of ctx.get('agents')?.list() ?? []) if (storyChatOf(agent) === id) await grantStoryWritables(ctx, agent)
      },
    }),
    prompts: new PromptManager(prompts),
    packs: new InterfaceService({ open: id => ctx.roleplayState.openSession(deps.sessionsDir(), id), root: () => root.path, worldDirectory: async worldId => (await worlds.find(worldId))?.directory, world: worldId => worlds.find(worldId) }),
    speech: {
      voices: async () => await voicesOf(textToSpeechOf(ctx)),
      speak: async parts => await speakParts(textToSpeechOf(ctx), parts),
      streaming: () => streamingSpeechToTextOf(ctx) !== undefined,
      synthesis: () => ctx.get('apiTextToSpeech') !== undefined,
      images: () => ctx.get('imageGeneration') !== undefined,
    },
    worlds,
    createWorld: input => createWorld(worlds, input),
    starter: { list: () => listStarterWorlds(worlds), add: folder => addStarterWorld(worlds, folder) },
    authorWorld: async (worldId, title, language) => {
      const world = await worlds.find(worldId)
      if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
      return { chatSessionId: await authoring.ensure(world.summary.id, world.summary.name, title, language) }
    },
    sayToAuthor: async (worldId, text, language) => {
      const world = await worlds.find(worldId)
      if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
      const chatSessionId = await authoring.ensure(world.summary.id, world.summary.name, undefined, language)
      await authoring.send(chatSessionId, text)
      return { chatSessionId }
    },
    authoringStatus: async (worldId) => {
      const world = await worlds.find(worldId)
      if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
      return chatStatus(authoringChatSessionId(world.summary.id, languages.generation(world.summary.id)))
    },
    authoringSettings: {
      get: async (worldId) => {
        const world = await worlds.find(worldId)
        if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
        return languages.settings(world.summary.id)
      },
      change: async (worldId, settings) => {
        const world = await worlds.find(worldId)
        if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
        return languages.change(world.summary.id, settings)
      },
    },
    chatStatus,
    checkpoints,
    forgetAuthoring: async (worldId) => {
      const world = await worlds.find(worldId)
      if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
      const chat = authoringChatSessionId(world.summary.id, languages.generation(world.summary.id))
      await retireChat(agentServicesOf(ctx)(), chat)
      await purgeChat(chat)
      // DSH keeps the deleted chat's agent loaded under its id until it restarts, so the world's next conversation gets an id of its own
      languages.advance(world.summary.id)
    },
    translation: {
      language: id => worldLanguage(worlds, id),
      declared: async id => { const record = await worlds.find(id); if (record === undefined) throw new WorldNotFoundError(`there is no world with id "${id}"`); return record.language },
      start: (id, to, title, language) => startTranslation({ worlds, authoring, text: (key, lang, variables) => prompts.text(key, lang, variables) }, id, to, title, language),
    },
    importer: {
      get maxUploadBytes() { return config.importMaxUploadBytes.get() },
      upload: async (file, name) => { const card = readCard(file, name); return await withTargets(await imports.create(card, isPng(file) ? pictureOf(file) : undefined)) },
      fromAddress: async (address) => {
        const { body, name } = await catalogue.fetchCard(address)
        return await withTargets(await imports.create(readCard(body, name), isPng(body) ? pictureOf(body) : undefined))
      },
      read: async id => await withTargets(await imports.read(id)),
      choose: (id, choices) => imports.choose(id, choices),
      discard: id => imports.discard(id),
      start: begin,
      importStructure: async (id, choices, language) => { const done = await importWithoutModel({ store: imports, worlds }, id, choices, language); await worlds.list({ refresh: true }); return { worldId: done.worldId, draft: done.draft } },
      picture: id => imports.picture(id),
      resume: (worldId, language) => resumeImport({ worlds, authoring }, worldId, language),
      draftStatus: worldId => draftStatus(worlds, worldId),
      actOnDraft: (worldId, action, language) => actOnDraft({ worlds, authoring, root: () => root.path }, worldId, action, language),
      updateStatus: async worldId => await updateStatus((await editableWorld(worlds, worldId, root.path)).directory),
      revertUpdate: async worldId => {
        const directory = (await editableWorld(worlds, worldId, root.path)).directory
        const { keptIn } = await revertUpdate(directory)
        await worlds.list({ refresh: true })
        return { keptIn: relative(directory, keptIn) }
      },
      uploadPreset: (worldId, file, name, language) => uploadPreset({ worlds, authoring }, worldId, file, name, language),
      stage: (kind, file, name) => staging.stage(kind, file, name),
      discardStaged: id => { staging.discard(id) },
      applyStagedVerbatim: async (worldId, choice) => {
        const { file, name } = staging.choose('preset', choice)
        const applied = await applyPresetVerbatim({ worlds }, worldId, file, name)
        staging.discard(choice.id)
        return applied
      },
      uploadStaged: async (worldId, choice, language) => {
        const { file, name } = staging.choose('preset', choice)
        const uploaded = await uploadPreset({ worlds, authoring }, worldId, file, name, language)
        staging.discard(choice.id)
        return uploaded
      },
    },
    worldCharacters: worldId => worldCharacters(worlds, worldId),
    avatars: {
      create: async name => await createAvatar(await avatarsWorld(root.path), name),
      remove: async key => { await deleteAvatar(await avatarsWorld(root.path), key) },
      addToWorld: async (worldId, keys) => {
        const world = await editableWorld(worlds, worldId, root.path)
        const { locations } = await loadLocations(world.directory)
        return await addAvatarsToWorld(await avatarsWorld(root.path), world, keys, locations)
      },
    },
    redundantLayers: layers,
    externalTools: async () => {
      const registry = ctx.get('tools')
      if (registry === undefined) return []
      const presets = ctx.get('agentPresets')
      return presets === undefined ? externalTools(registry) : await presetExternalTools(registry, presets)
    },
    worldFiles: {
      cover: async (worldId, picture, clear) => {
        const world = await editableWorld(worlds, worldId, root.path)
        if (picture !== undefined || clear === true) await setWorldCover(world.directory, picture)
        const record = (await worlds.list({ refresh: picture !== undefined || clear === true })).worlds.find(entry => entry.id === worldId)
        return record?.coverVersion === undefined ? {} : { version: record.coverVersion }
      },
      info: async worldId => await readWorldInfo((await editableWorld(worlds, worldId, root.path)).directory),
      editInfo: async (worldId, edit) => { const info = await editWorldInfo((await editableWorld(worlds, worldId, root.path)).directory, edit); await worlds.list({ refresh: true }); return info },
      routines: async worldId => await readRoutines(await editableWorld(worlds, worldId, root.path)),
      editRoutine: async (worldId, key, windows) => await editRoutine(await editableWorld(worlds, worldId, root.path), key, windows),
      dice: async worldId => await readDiceDocument(await editableWorld(worlds, worldId, root.path)),
      editDice: async (worldId, dice) => await editDice(await editableWorld(worlds, worldId, root.path), dice),
      commands: async worldId => await readCommandsDocument(await editableWorld(worlds, worldId, root.path)),
      editCommands: async (worldId, commands) => await editCommands(await editableWorld(worlds, worldId, root.path), commands),
      calendar: async worldId => await readCalendarDocument(await editableWorld(worlds, worldId, root.path)),
      editCalendar: async (worldId, calendar) => await editCalendar(await editableWorld(worlds, worldId, root.path), calendar),
      variables: async worldId => await readVariables(await editableWorld(worlds, worldId, root.path)),
      editVariables: async (worldId, declarations) => await editVariables(await editableWorld(worlds, worldId, root.path), declarations),
      prompts: async (worldId, language) => listWorldPrompts((await editableWorld(worlds, worldId, root.path)).directory, language),
      readPrompt: async (worldId, language, prompt) => readWorldPrompt((await editableWorld(worlds, worldId, root.path)).directory, language, prompt),
      writePrompt: async (worldId, language, prompt, text) => { await writeWorldPrompt((await editableWorld(worlds, worldId, root.path)).directory, language, prompt, text) },
      deletePrompt: async (worldId, language, prompt) => { await deleteWorldPrompt((await editableWorld(worlds, worldId, root.path)).directory, language, prompt) },
      gallery: async worldId => ({ images: await listGallery((await editableWorld(worlds, worldId, root.path)).directory), failures: {} }),
      galleryFile: async (worldId, path) => await galleryFile((await editableWorld(worlds, worldId, root.path)).directory, path),
      uploadImage: async (worldId, name, bytes) => await addToLibrary((await editableWorld(worlds, worldId, root.path)).directory, bytes, name),
      updateImage: async (worldId, path, update) => await updateImage((await editableWorld(worlds, worldId, root.path)).directory, path, update),
      describeImage: async (worldId, path) => {
        const world = await editableWorld(worlds, worldId, root.path)
        const state = await readWorldEditor(world)
        const chat = await authoring.ensure(world.id, (await worlds.find(world.id))?.summary.name ?? world.id)
        return await describeWorldImage({
          directory: world.directory, parent: ctx.get('agents')?.get(SessionId(chat)), attachments: ctx.get('attachments'), language: languages.get(world.id),
          subjects: [...state.characters.map(entry => ({ kind: 'character' as const, name: entry.name })), ...state.places.map(entry => ({ kind: 'location' as const, name: entry.name })), ...state.things.map(entry => ({ kind: 'item' as const, name: entry.name }))],
        }, path)
      },
    },
    worldEditor: {
      read: async worldId => await readWorldEditor(await editableWorld(worlds, worldId, root.path)),
      editCharacter: async (worldId, key, edit) => await editWorldFileCharacter(await editableWorld(worlds, worldId, root.path), key, edit),
      editPlace: async (worldId, key, edit) => await editWorldFilePlace(await editableWorld(worlds, worldId, root.path), key, edit),
      editThing: async (worldId, key, edit) => await editWorldFileThing(await editableWorld(worlds, worldId, root.path), key, edit),
      editFaction: async (worldId, key, edit) => await editWorldFileFaction(await editableWorld(worlds, worldId, root.path), key, edit),
      editLore: async (worldId, key, edit) => await editWorldFileLore(await editableWorld(worlds, worldId, root.path), key, edit),
      addLore: async (worldId, title) => (await addWorldLore(await editableWorld(worlds, worldId, root.path), title)).state,
      removeLore: async (worldId, key) => await removeWorldLore(await editableWorld(worlds, worldId, root.path), key),
      readPackFile: async (worldId, pack, path) => await readWorldPackFile((await editableWorld(worlds, worldId, root.path)).directory, pack, path),
      writePackFile: async (worldId, pack, path, text) => await writeWorldPackFile((await editableWorld(worlds, worldId, root.path)).directory, pack, path, text),
      deletePackFile: async (worldId, pack, path) => (await deleteWorldPackFile((await editableWorld(worlds, worldId, root.path)).directory, pack, path)).problems,
      createPack: async (worldId, pack, name) => await createWorldPack((await editableWorld(worlds, worldId, root.path)).directory, pack, name),
      readTrigger: async (worldId, key) => await readWorldTrigger(await editableWorld(worlds, worldId, root.path), key),
      writeTrigger: async (worldId, key, document) => await writeWorldTrigger(await editableWorld(worlds, worldId, root.path), key, document),
      removeTrigger: async (worldId, key) => await removeWorldTrigger(await editableWorld(worlds, worldId, root.path), key),
      editPlots: async (worldId, edit) => await editWorldFilePlots(await editableWorld(worlds, worldId, root.path), edit),
      editRelation: async (worldId, edit) => await editWorldFileRelation(await editableWorld(worlds, worldId, root.path), edit),
      editNarrationVoice: async (worldId, voice) => await editWorldNarrationVoice(await editableWorld(worlds, worldId, root.path), voice),
      generatePortrait: async (worldId, key) => await generateWorldCharacterPortrait(await editableWorld(worlds, worldId, root.path), key, imageGenerationOf(ctx)),
      portraitFile: async (worldId, key) => await worldCharacterPortraitFile(await editableWorld(worlds, worldId, root.path), key),
      uploadPortrait: async (worldId, key, png, name) => await uploadWorldCharacterPortrait(await editableWorld(worlds, worldId, root.path), key, png, name),
      generateEntityImage: async (worldId, kind, key) => await generateWorldEntityImage(await editableWorld(worlds, worldId, root.path), kind, key, imageGenerationOf(ctx)),
      entityImageFile: async (worldId, kind, key) => await worldEntityImageFile(await editableWorld(worlds, worldId, root.path), kind, key),
      uploadEntityImage: async (worldId, kind, key, png, name) => await uploadWorldEntityImage(await editableWorld(worlds, worldId, root.path), kind, key, png, name),
    },
    sessions: { generateEntityImage: (id, kind, key) => generateSessionEntityImage({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, kind, key, imageGenerationOf(ctx)), entityImageFile: (id, kind, key) => sessionEntityImageFile({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, kind, key), uploadEntityImage: (id, kind, key, png, name) => uploadSessionEntityImage({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, kind, key, png, name), list: () => listSessions(deps), start: request => startSession(deps, request), open: (id, rebuild) => openSession({ ...deps, replaceChat: (id, title, events) => agent.replace(id, title, events, purgeChat) }, id, rebuild === true ? { rebuild } : {}), send: (id, text) => agent.send(id, text), gallery: id => imagesOf(ctx, deps.sessionsDir, id).gallery(id), galleryFile: (id, path) => galleryFile(galleryFolder(deps.sessionsDir(), id), path), uploadImage: (id, name, bytes) => imagesOf(ctx, deps.sessionsDir, id).upload(id, name, bytes), updateImage: (id, path, update) => imagesOf(ctx, deps.sessionsDir, id).update(id, path, update), remakeImage: (id, path, change) => imagesOf(ctx, deps.sessionsDir, id).remake(id, path, change), delete: async (id, everywhere) => {
      // The remote goes first: if it cannot be reached nothing is deleted, and the other devices only ever see a deletion that happened.
      if (everywhere === true) await sync.service.deleteRemote(`sessions/${id}`)
      await removeSave(id)
      if (everywhere !== true && config.sync.get().remote.trim() !== '') sync.service.forget(`sessions/${id}`)
    }, archive: id => archiveSession({ agent, sessionsDir: deps.sessionsDir }, id), restore: id => restoreSession({ agent, sessionsDir: deps.sessionsDir }, id), editCharacter: (id, key, edit) => editSessionCharacter({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, edit), editPlace: (id, key, edit) => editSessionPlace({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, edit), editThing: (id, key, edit) => editSessionThing({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, edit), editFaction: (id, key, edit) => editSessionFaction({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, edit), editLore: (id, key, edit) => editSessionLore({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, edit), editPlots: (id, edit) => editSessionPlots({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, edit), editRelation: (id, edit) => editSessionRelation({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, edit), history: id => readSessionHistory({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id), claims: id => readSessionClaims({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id), setClaimStatus: (id, claim, status) => setSessionClaimStatus({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, claim, status), removeClaim: (id, claim) => removeSessionClaim({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, claim), editMemory: (id, memory, text) => editSessionMemory({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, memory, text), forgetMemory: (id, memory) => forgetSessionMemory({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, memory), editNarrationVoice: (id, voice) => editSessionNarrationVoice({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, voice), generatePortrait: (id, key) => generateSessionCharacterPortrait({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, imageGenerationOf(ctx)), portraitFile: (id, key) => sessionCharacterPortraitFile({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key), uploadPortrait: (id, key, png, name) => uploadSessionCharacterPortrait({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, key, png, name), world: id => readWorldState({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id), rename: (id, name) => renameSession({ state: ctx.roleplayState, agent, sessionsDir: deps.sessionsDir }, id, name), readSettings: id => readChatSettings(settingsDeps, id), writeSettings: (id, value) => writeChatSettings(settingsDeps, id, value), timeline: id => timelinesOf(ctx, deps.sessionsDir, id).view(id), branch: async (chat, parent, atSeq) => {
      return await branchSession({ timelines: ctx.roleplayOrchestration.timelines, agentOf: chat => ctx.get('agents')?.get(SessionId(chat)), discard: purgeChat }, chat, parent, atSeq)
    }, chapterPreview: id => previewChapter(chapterDeps, id), chapterRecap: (id, signal) => recapChapter({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir, ensure: sessionId => agent.ensure(sessionId, ctx.roleplayState.openSession(deps.sessionsDir(), sessionId).metadata.get().name), agentOf: chat => ctx.get('agents')?.get(SessionId(chat)) }, id, signal), chapter: request => startChapter(chapterDeps, request), moveTimeline: (id, to) => timelinesOf(ctx, deps.sessionsDir, id).move(chatSessionId(id), to === 'start' ? null : to), markCheckpoint: (id, turn, label, note) => (label.trim() === '' ? timelinesOf(ctx, deps.sessionsDir, id).unmark(chatSessionId(id), turn) : timelinesOf(ctx, deps.sessionsDir, id).mark(chatSessionId(id), turn, label, note)), statistics: id => statisticsOfSession({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id), compare: (id, a, b) => compareSession({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, a, b), transcript: (id, format, scope, annotated) => transcriptOfSession({ state: ctx.roleplayState, sessionsDir: deps.sessionsDir }, id, format, { scope, annotated }), exportArchive: id => { if (orchestration.playing(chatSessionId(id))) throw new TimelineError('wait for the current turn to finish before exporting the whole story'); return exportSession(archiveDeps, id) }, importArchive: bytes => importSession(archiveDeps, bytes), get maxArchiveBytes() { return config.importMaxUploadBytes.get() }, activityRun: (id, run) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); return readRunDetail(sessionFolder(sessions, id), run) }, doctor: async (id, title, language, fresh) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); return { chatSessionId: await doctors.ensure({ id, name: ctx.roleplayState.openSession(sessions, id).metadata.get().name }, title, language, fresh) } }, doctors: (id) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); return doctors.list(id) }, reflect: async (id) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); await agent.ensure(id, ctx.roleplayState.openSession(sessions, id).metadata.get().name); await ctx.roleplayOrchestration.reflect(chatSessionId(id)) }, plan: async (id) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); await agent.ensure(id, ctx.roleplayState.openSession(sessions, id).metadata.get().name); await ctx.roleplayOrchestration.plan(chatSessionId(id)) }, asideStatus: (id) => { const sessions = join(root.path, 'sessions'); const status = isSessionId(id) && existsSync(sessionDatabase(sessions, id)) ? ctx.roleplayOrchestration.asideStatus(chatSessionId(id)) : undefined; if (status === undefined) throw new SessionNotFoundError(`no session "${id}"`); return status }, aside: async (id, request, signal) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); await agent.load(id, ctx.roleplayState.openSession(sessions, id).metadata.get().name); try { return await ctx.roleplayOrchestration.aside(chatSessionId(id), request, signal) } catch (error) { if (error instanceof AsideRefusedError || signal.aborted) throw error; ctx.logger.warn('an aside got no reply: %s', error instanceof Error ? error.message : String(error)); throw new AsideFailedError('the character did not answer') } }, recallPreview: async (id, request, signal) => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); await agent.ensure(id, ctx.roleplayState.openSession(sessions, id).metadata.get().name); return ctx.roleplayOrchestration.recallPreview(chatSessionId(id), request, signal) }, resetVectors: id => { const sessions = join(root.path, 'sessions'); if (!isSessionId(id) || !existsSync(sessionDatabase(sessions, id))) throw new SessionNotFoundError(`no session "${id}"`); resetVectors(ctx.roleplayState.openSession(sessions, id)); ctx.roleplayOrchestration.reindex(chatSessionId(id)) }, decisions: id => decisionsOfSession({ sessionsDir: deps.sessionsDir, service: () => ctx.get('decisions') }, id), progress: id => ctx.roleplayOrchestration.progressOf(chatSessionId(id)) ?? null, notes: (id, passive) => { if (!passive) ctx.roleplayOrchestration.wantSuggestions(chatSessionId(id)); return notesOfSession({ sessionsDir: deps.sessionsDir, open: sessionId => ctx.roleplayState.openSession(deps.sessionsDir(), sessionId) }, id) }, reference: (id, section, character) => referenceOfSession({ sessionsDir: deps.sessionsDir, open: sessionId => ctx.roleplayState.openSession(deps.sessionsDir(), sessionId), timing: sessionId => { const settings = liveSettings(sessionFolder(deps.sessionsDir(), sessionId)); return { zone: zoneOf(settings.clock), language: settings.prompts.language === 'zh' ? 'zh' : 'en' } } }, id, section, character === undefined ? {} : { character }), readJournal: id => readJournal(deps.sessionsDir(), id), writeJournal: (id, body) => writeJournal(deps.sessionsDir(), id, body), imageStatus: (id, node) => imagesOf(ctx, deps.sessionsDir, id).status(id, node), generateImage: (id, node) => imagesOf(ctx, deps.sessionsDir, id).generate(id, node), imageJobs: id => imagesOf(ctx, deps.sessionsDir, id).jobs(id), stopImage: id => imagesOf(ctx, deps.sessionsDir, id).stop(id), dismissImage: (id, node) => { imagesOf(ctx, deps.sessionsDir, id).dismiss(id, node) }, imageFile: async (id, node, serial) => { const images = imagesOf(ctx, deps.sessionsDir, id); await images.status(id, node); const file = sceneImagePath(sessionFolder(deps.sessionsDir(), id), node, serial); return { file, size: (await stat(file)).size } } },
  })
  return { orchestration, authoringTools, roleplayImport }
}

/** The folder of a session whose images are listed. @throws {SessionNotFoundError} when there is no such session. */
function galleryFolder(sessionsDir: string, id: string): string {
  if (!isSessionId(id) || !existsSync(sessionDatabase(sessionsDir, id))) throw new SessionNotFoundError(`there is no session "${id}"`)
  return sessionFolder(sessionsDir, id)
}

function imagesOf(ctx: Context, sessionsDir: () => string, id: string) {
  timelinesOf(ctx, sessionsDir, id)
  const images = ctx.roleplayOrchestration.images
  if (images === undefined) throw new AgentUnavailableError('image authoring is not running')
  return images
}

/** The world with that id, or why there is none. */
async function editableWorld(worlds: WorldCatalog, worldId: string, rootPath: string): Promise<{ id: string; directory: string }> {
  if (worldId === AVATARS_WORLD_ID) return await avatarsWorld(rootPath)
  const world = await worlds.find(worldId)
  if (world === undefined) throw new WorldNotFoundError(`there is no world with id "${worldId}"`)
  return { id: world.summary.id, directory: world.directory }
}

function imageGenerationOf(ctx: Context): ImageGenerationService {
  const service = guarded(ctx.roleplayOrchestration.residency, 'image', ctx.get('imageGeneration'), ['generate'])
  if (service === undefined) throw new AgentUnavailableError('no image generation provider is selected')
  return service
}

function textToSpeechOf(ctx: Context) {
  const service = guarded(ctx.roleplayOrchestration.residency, 'speech', ctx.get('apiTextToSpeech'), ['synthesize'])
  if (service === undefined) throw new AgentUnavailableError('no text-to-speech provider is selected')
  return service
}

function streamingSpeechToTextOf(ctx: Context): import('@dsh-ai-providers/core').StreamingSttService | undefined {
  return ctx.get('streamingSpeechToText')
}

/** The timelines of the sessions, which the orchestration keeps; a profile without it has none. */
function timelinesOf(ctx: Context, sessionsDir: () => string, id: string): Timelines {
  if (!isSessionId(id) || !existsSync(sessionDatabase(sessionsDir(), id))) throw new SessionNotFoundError(`no session "${id}"`)
  const timelines = ctx.roleplayOrchestration.timelines
  if (timelines === undefined) throw new AgentUnavailableError('the story cannot be taken back: the orchestration is not running')
  return timelines
}
