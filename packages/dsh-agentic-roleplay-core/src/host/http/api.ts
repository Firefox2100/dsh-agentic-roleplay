import type { ChapterPreview, ChapterRequest } from '../sessions/chapter.ts'
import type { ImageCopies } from '../images/copies.ts'
import type { AsideRequest, AsideStatus } from '../../shared/aside.ts'
import type { DoctorChat } from '../../shared/doctor-chat.ts'
import type { EditorClaims } from '../../shared/claims.ts'
import type { EditorHistory } from '../../shared/history.ts'
import type { PlaytestRequest, PlaytestStatus } from '../../shared/playtest.ts'
import type { StoryStatistics } from '../../shared/statistics.ts'
import type { StoryComparison } from '../../shared/compare.ts'
import type { ExternalTool } from '../../shared/tools.ts'
import type { WorldCheckpoints } from '../worlds/checkpoint-service.ts'
import { type CommandsDocument } from '../../shared/world-commands.ts'
import { type DiceDocument } from '../../shared/world-dice.ts'
import { type CalendarDocument, type VariableDeclaration, type WorldRoutines } from '../../shared/world-daily.ts'
import type { RoutineDefinition } from 'dsh-roleplay-model'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RunDetail } from '../../shared/activity.ts'
import type { PackProblem } from '../../shared/interface-pack.ts'
import type { Note } from '../../shared/notes.ts'
import type { TurnProgress } from '../../shared/progress.ts'
import type { Journal } from '../../shared/journal.ts'
import type { ReferenceReply } from '../../shared/reference.ts'
import type { DecisionsPayload } from '../../shared/decisions.ts'
import type { RecallPreview, RecallPreviewRequest } from '../../shared/recall-preview.ts'
import type { SceneImageStatus, ImageJobList } from '../../shared/images.ts'
import { type CharacterEdit, type FactionEdit, type LoreEdit, type PlaceEdit, type PlotsEdit, type RelationChange, type ThingEdit, type WorldState } from '../../shared/world-state.ts'
import type { TimelineView } from '../../shared/timeline.ts'
import type { SpeechAudio, SpeechPart } from '../speech/service.ts'
import type { TtsVoice } from '@dsh-ai-providers/core'
import type { SettingsPayload } from '../../shared/settings.ts'
import type { OpenedSession, SessionsPayload, StartedSession, StartSessionRequest, WorldCharactersPayload } from '../../shared/sessions.ts'
import { API_PREFIX } from '../../shared/worlds.ts'
import { type WorldInfo, type WorldInfoEdit } from '../../shared/world-info.ts'
import type { WorldPromptEntry } from '../prompts/world-prompts.ts'
import type { GalleryImage } from '../../shared/gallery.ts'
import type { ImageUpdate } from '../images/gallery.ts'
import type { WorldCatalog } from '../worlds/catalog.ts'
import type { Catalogue } from '../catalogue/service.ts'
import type { ImportChoices, ImportPreview, UpdateStatus } from '../../shared/import-card.ts'
import type { SelectionChoice, SelectionKind, SelectionPreview } from '../../shared/import-selection.ts'
import { HttpError, sendError } from './respond.ts'
import { presetRoutes } from '../presets/routes.ts'
import type { PresetApi } from '../presets/routes.ts'
import { lorebookRoutes } from '../lorebooks/routes.ts'
import { folderRoutes, type FoldersApi } from '../workspace/routes.ts'
import { promptRoutes, type PromptsApi } from '../prompts/routes.ts'
import { syncRoutes, type SyncApi } from '../sync/routes.ts'
import type { LorebookApi } from '../lorebooks/routes.ts'
import { FRAME_FILES, PACK_FILES, interfaceRoutes, sendPackFile, type InterfaceApi } from '../interface/routes.ts'
import type { DraftAction, DraftStatus } from '../import/draft.ts'
import type { Routes } from './routes/shared.ts'
import { speechRoutes } from './routes/speech.ts'
import { musicRoutes } from './routes/music.ts'
import type { MusicApi } from '../music/api.ts'
import { worldsRoutes } from './routes/worlds.ts'
import { catalogueRoutes } from './routes/catalogue.ts'
import { importsRoutes } from './routes/imports.ts'
import { worldFilesRoutes } from './routes/worldFiles.ts'
import { sessionsRoutes } from './routes/sessions.ts'
import { sessionWorldRoutes } from './routes/sessionWorld.ts'
import { workflowRoutes, type ChangePicture } from './routes/workflows.ts'
import type { ImageWorkflows } from '../images/workflow-service.ts'
import type { Calibrations } from '../calibration/calibration.ts'
import { calibrationRoutes } from './routes/calibration.ts'

/** The files a sandboxed frame loads itself come without a login (it has no origin, so no cookie); their address holds a key only the page was given. Every other request is admitted by the web server. */
export function apiAuth(request: { readonly method?: string | undefined; readonly url: URL }): 'anonymous' | 'required' {
  const path = request.url.pathname.slice(`/${API_PREFIX}`.length)
  return request.method === 'GET' && path.startsWith(FRAME_FILES) ? 'anonymous' : 'required'
}

export interface ApiDeps {
  calibration: Calibrations
  /** The image workflow libraries and the choice of a world's or story's workflow. */
  imageWorkflows?: ImageWorkflows
  /** Changes a story's picture with a prompt, whole or in marked parts. */
  changePicture?: ChangePicture
  /** Smaller WebP copies of pictures, asked for with `?size=thumb|preview`; without it the original is always sent. */
  imageCopies?: ImageCopies
  /** Worlds held by the catalogues the person configured. */
  catalogue: Catalogue
  /** The tools other plugins make available to the roleplay presets, which a story can give to an agent. Reading them asks DSH's preset registry, whose scopes are asynchronous. */
  externalTools?(): Promise<ExternalTool[]> | ExternalTool[]
  /** The bundle layers of single packages selected beside the `all` layer. */
  redundantLayers?(): string[]
  worlds: WorldCatalog
  createWorld(input: { folder: string; name: string; preset?: string }): Promise<import('../../shared/worlds.ts').WorldSummary>
  /** The worlds the package ships, and adding one to the person's worlds. */
  starter: { list(): Promise<import('../../shared/starter.ts').StarterWorld[]>; add(folder: string): Promise<import('../../shared/worlds.ts').WorldSummary> }
  authorWorld(worldId: string, title: string, language?: string): Promise<{ chatSessionId: string }>
  /** Writes into a world's authoring chat as the person would, opening the chat first when it does not exist. */
  sayToAuthor(worldId: string, text: string, language?: string): Promise<{ chatSessionId: string }>
  /** Whether the world's authoring assistant is working, and how many of its turns have ended: a caller reads the count before it speaks and waits for it to grow and the assistant to be idle. */
  authoringStatus(worldId: string): Promise<{ chatSessionId: string; turns: number; running: boolean }>
  /** The settings of a world's authoring conversations; a change applies from the next step of a chat that is running. */
  authoringSettings: { get(worldId: string): Promise<import('../../shared/authoring-settings.ts').AuthoringSettings>; change(worldId: string, settings: Partial<import('../../shared/authoring-settings.ts').AuthoringSettings>): Promise<import('../../shared/authoring-settings.ts').AuthoringSettings> }
  /** The same for any authoring chat by its DSH id (a preset's or a lorebook's assistant). */
  chatStatus(chat: string): { chatSessionId: string; turns: number; running: boolean }
  /** Deletes a world's authoring chat and what it started, for good; the world itself stays. */
  forgetAuthoring(worldId: string): Promise<void>
  checkpoints: WorldCheckpoints
  translation: {
    language(worldId: string): Promise<'en' | 'zh' | undefined>
    /** The language the world's file declares for its stories, if it does. */
    declared(worldId: string): Promise<string | undefined>
    start(worldId: string, to: 'en' | 'zh', title: string, language: string): Promise<{ chatSessionId: string; started: boolean; failure?: string }>
  }
  worldCharacters(worldId: string): Promise<WorldCharactersPayload>
  /** Bounded test plays of a world: a few turns on a story that is removed afterwards. */
  playtest: {
    status(worldId: string): PlaytestStatus | undefined
    start(request: PlaytestRequest): PlaytestStatus
    stop(worldId: string): Promise<void>
  }
  /** The characters and places of a world's files, as the editor shows them. */
  /** Character cards uploaded to become worlds. */
  importer: {
    maxUploadBytes: number
    upload(file: Buffer, name: string): Promise<ImportPreview>
    /** Fetches a card from a web address (a catalogue's page for one included) and reads it like an upload. */
    fromAddress(address: string): Promise<ImportPreview>
    read(id: string): Promise<ImportPreview>
    choose(id: string, choices: ImportChoices): Promise<ImportPreview>
    discard(id: string): Promise<void>
    start(id: string, choices: ImportChoices, language?: string, update?: string): Promise<{ worldId: string; chatSessionId: string; started: boolean; failure?: string }>
    /** Imports the card without a model: its own character, lorebook and instructions as written, in a new world. */
    importStructure(id: string, choices: ImportChoices, language?: string): Promise<{ worldId: string; draft: boolean }>
    picture(id: string): Promise<{ file: string; size: number }>
    /** Whether the world is a draft (an import written but not yet able to start) and what is wrong with it. */
    draftStatus(worldId: string): Promise<DraftStatus>
    /** What the person decides about a draft: ask the assistant again, keep it, or discard it. */
    actOnDraft(worldId: string, action: DraftAction, language?: string): Promise<{ action: DraftAction; started?: { worldId: string; chatSessionId: string; started: boolean; failure?: string }; keptIn?: string }>
    /** Has the chat of a world whose import stopped carry on from the step it reached. */
    resume(worldId: string, language?: string): Promise<{ worldId: string; chatSessionId: string; started: boolean; failure?: string }>
    updateStatus(worldId: string): Promise<UpdateStatus>
    /** Returns the world to what it was before its last card update; the answer says where what it held is kept. */
    revertUpdate(worldId: string): Promise<{ keptIn: string }>
    uploadPreset(worldId: string, file: Buffer, name: string, language?: string): Promise<{ chatSessionId: string; preset: string; started: boolean; failure?: string }>
    /** Keeps a preset or a lorebook while the person chooses what of it is imported. */
    stage(kind: SelectionKind, file: Buffer, name: string): SelectionPreview
    discardStaged(id: string): void
    applyStagedVerbatim(worldId: string, choice: SelectionChoice): Promise<{ preset: string; replaced: boolean }>
    uploadStaged(worldId: string, choice: SelectionChoice, language?: string): Promise<{ chatSessionId: string; preset: string; started: boolean; failure?: string }>
  }
  avatars: {
    create(name: string): Promise<string>
    remove(key: string): Promise<void>
    addToWorld(worldId: string, keys: string[]): Promise<string[]>
  }
  /** What a world carries beside its cast: its own fields, its prompts and its pictures. */
  worldFiles: {
    cover(worldId: string, picture?: Uint8Array, clear?: boolean): Promise<{ version?: string }>
    info(worldId: string): Promise<WorldInfo>
    editInfo(worldId: string, edit: WorldInfoEdit): Promise<WorldInfo>
    routines(worldId: string): Promise<WorldRoutines>
    editRoutine(worldId: string, key: string, windows: RoutineDefinition[]): Promise<WorldRoutines>
    variables(worldId: string): Promise<VariableDeclaration[]>
    dice(worldId: string): Promise<DiceDocument>
    editDice(worldId: string, dice: DiceDocument): Promise<DiceDocument>
    commands(worldId: string): Promise<CommandsDocument>
    editCommands(worldId: string, commands: CommandsDocument): Promise<CommandsDocument>
    calendar(worldId: string): Promise<CalendarDocument>
    editCalendar(worldId: string, calendar: CalendarDocument): Promise<CalendarDocument>
    editVariables(worldId: string, declarations: VariableDeclaration[]): Promise<VariableDeclaration[]>
    prompts(worldId: string, language: string): Promise<WorldPromptEntry[]>
    readPrompt(worldId: string, language: string, prompt: string): Promise<{ id: string; language: string; carried: boolean; text: string }>
    writePrompt(worldId: string, language: string, prompt: string, text: string): Promise<void>
    deletePrompt(worldId: string, language: string, prompt: string): Promise<void>
    gallery(worldId: string): Promise<{ images: GalleryImage[]; failures: Record<string, string> }>
    galleryFile(worldId: string, path: string): Promise<{ file: string; size: number; mediaType: string }>
    /** Has a model that reads images describe one picture of the world's library, replacing what its file says. */
    describeImage(worldId: string, path: string): Promise<GalleryImage>
    uploadImage(worldId: string, name: string, bytes: Uint8Array): Promise<string>
    updateImage(worldId: string, path: string, update: ImageUpdate): Promise<GalleryImage>
  }
  worldEditor: {
    read(worldId: string): Promise<WorldState>
    editCharacter(worldId: string, key: string, edit: CharacterEdit): Promise<WorldState>
    editPlace(worldId: string, key: string, edit: PlaceEdit): Promise<WorldState>
    editThing(worldId: string, key: string, edit: ThingEdit): Promise<WorldState>
    editFaction(worldId: string, key: string, edit: FactionEdit): Promise<WorldState>
    editLore(worldId: string, key: string, edit: LoreEdit): Promise<WorldState>
    addLore(worldId: string, title: string): Promise<WorldState>
    removeLore(worldId: string, key: string): Promise<WorldState>
    readPackFile(worldId: string, pack: string, path: string): Promise<string>
    writePackFile(worldId: string, pack: string, path: string, text: string): Promise<PackProblem[]>
    deletePackFile(worldId: string, pack: string, path: string): Promise<PackProblem[]>
    createPack(worldId: string, pack: string, name: string): Promise<PackProblem[]>
    readTrigger(worldId: string, key: string): Promise<Record<string, unknown>>
    writeTrigger(worldId: string, key: string, document: unknown): Promise<WorldState>
    removeTrigger(worldId: string, key: string): Promise<WorldState>
    editPlots(worldId: string, edit: PlotsEdit): Promise<WorldState>
    editRelation(worldId: string, edit: RelationChange): Promise<WorldState>
    editNarrationVoice(worldId: string, voice: string): Promise<WorldState>
    generatePortrait(worldId: string, key: string): Promise<WorldState>
    portraitFile(worldId: string, key: string): Promise<{ file: string; size: number }>
    uploadPortrait(worldId: string, key: string, png: Uint8Array, originalName?: string): Promise<WorldState>
    generateEntityImage(worldId: string, kind: 'place' | 'thing', key: string): Promise<WorldState>
    entityImageFile(worldId: string, kind: 'place' | 'thing', key: string): Promise<{ file: string; size: number }>
    uploadEntityImage(worldId: string, kind: 'place' | 'thing', key: string, png: Uint8Array, originalName?: string): Promise<WorldState>
  }
  sessions: {
    list(): SessionsPayload
    start(request: StartSessionRequest): Promise<StartedSession>
    open(id: string, rebuild?: boolean): Promise<OpenedSession>
    /** Says something in a session's chat as the player would; scripts use it to play. */
    send(id: string, text: string): Promise<void>
    /** The images of a session with what their files say. */
    gallery(id: string): Promise<{ images: GalleryImage[]; failures: Record<string, string> }>
    galleryFile(id: string, path: string): Promise<{ file: string; size: number; mediaType: string }>
    /** Adds a picture the person brought to the session's library; it is described in the background. @returns its path. */
    uploadImage(id: string, name: string, bytes: Uint8Array): Promise<string>
    updateImage(id: string, path: string, update: ImageUpdate): Promise<GalleryImage>
    /** Makes a scene picture again beside the first, with its prompt or an edited one, its seed or a new one. @returns the new picture's path. */
    remakeImage(id: string, path: string, change: { prompt?: string; sameSeed: boolean }): Promise<string>
    /** `everywhere` also deletes the session from the sync remote, for every device. */
    delete(id: string, everywhere?: boolean): Promise<void>
    archive(id: string): Promise<void>
    restore(id: string): Promise<void>
    rename(id: string, name: string): Promise<void>
    /** What a new chapter of a story would open with. @throws {SessionNotFoundError} */
    chapterPreview(id: string): ChapterPreview
    /** The opening written as a recap by a model, from the same lines. @throws {SessionNotFoundError} @throws {AgentUnavailableError} */
    chapterRecap(id: string, signal: AbortSignal): Promise<{ text: string }>
    /** Makes a new story that continues another. @throws {SessionNotFoundError} @throws {InvalidStartError} @throws {AgentUnavailableError} */
    chapter(request: ChapterRequest): Promise<{ id: string; chatSessionId: string; name: string }>
    /** Gives the chat DSH forked from `parent` after the event `atSeq` its own session. @returns the new session's id. @throws {BranchError} @throws {AgentUnavailableError} */
    branch(chat: string, parent: string, atSeq: number): Promise<{ id: string }>
    /** What a helper run was told and did, when the session kept it. @throws {SessionNotFoundError} */
    activityRun(id: string, run: string): RunDetail | undefined
    /** Starts the characters sorting what they took in into what they believe; it runs in the background. @throws {SessionNotFoundError} @throws {ReflectionRefusedError} */
    reflect(id: string): Promise<void>
    /** Starts a look at the story's plan, made by a helper in the background. @throws {SessionNotFoundError} @throws {ReflectionRefusedError} */
    plan(id: string): Promise<void>
    /** Whether the story allows talking with characters outside it, and with whom. @throws {SessionNotFoundError} */
    asideStatus(id: string): AsideStatus
    /** One reply of a character outside the story; nothing is kept. @throws {SessionNotFoundError} @throws {AsideRefusedError} */
    aside(id: string, request: AsideRequest, signal: AbortSignal): Promise<string>
    recallPreview(id: string, request: RecallPreviewRequest, signal: AbortSignal): Promise<RecallPreview>
    doctor(id: string, title: string, language: string, fresh: boolean): Promise<{ chatSessionId: string }>
    /** The doctor's conversations of the session, oldest first. @throws {SessionNotFoundError} */
    doctors(id: string): DoctorChat[]
    /** Forgets the session's stored search vectors. */
    resetVectors(id: string): void
    world(id: string): WorldState
    editCharacter(id: string, key: string, edit: CharacterEdit): WorldState
    editPlace(id: string, key: string, edit: PlaceEdit): WorldState
    editThing(id: string, key: string, edit: ThingEdit): WorldState
    editFaction(id: string, key: string, edit: FactionEdit): WorldState
    editLore(id: string, key: string, edit: LoreEdit): WorldState
    editPlots(id: string, edit: PlotsEdit): WorldState
    /** What people assert in the story and what the events say of each, for the person who settles the proposed ones. @throws {SessionNotFoundError} */
    claims(id: string): EditorClaims
    /** Where a story's records came from. */
    history(id: string): EditorHistory
    /** @throws {SessionNotFoundError} @throws {ClaimNotFoundError} */
    setClaimStatus(id: string, claim: number, status: 'proposed' | 'confirmed'): EditorClaims
    /** @throws {SessionNotFoundError} @throws {ClaimNotFoundError} */
    removeClaim(id: string, claim: number): EditorClaims
    /** @throws {SessionNotFoundError} @throws {MemoryNotFoundError} @throws {MemoryError} */
    editMemory(id: string, memory: number, text: string): void
    /** @throws {SessionNotFoundError} @throws {MemoryNotFoundError} */
    forgetMemory(id: string, memory: number): void
    editRelation(id: string, edit: RelationChange): WorldState
    editNarrationVoice(id: string, voice: string): WorldState
    generatePortrait(id: string, key: string): Promise<WorldState>
    portraitFile(id: string, key: string): Promise<{ file: string; size: number }>
    uploadPortrait(id: string, key: string, png: Uint8Array, originalName?: string): Promise<WorldState>
    generateEntityImage(id: string, kind: 'place' | 'thing', key: string): Promise<WorldState>
    entityImageFile(id: string, kind: 'place' | 'thing', key: string): Promise<{ file: string; size: number }>
    uploadEntityImage(id: string, kind: 'place' | 'thing', key: string, png: Uint8Array, originalName?: string): Promise<WorldState>
    readSettings(id: string): SettingsPayload
    writeSettings(id: string, value: unknown): SettingsPayload
    notes(id: string, passive?: boolean): Note[]
    /** What the turn being played is waiting for besides the game master's writing, if anything. */
    progress(id: string): TurnProgress | null
    reference(id: string, section: string, character?: string): ReferenceReply
    readJournal(id: string): Promise<Journal>
    writeJournal(id: string, body: unknown): Promise<Journal>
    decisions(id: string): DecisionsPayload
    timeline(id: string): TimelineView
    moveTimeline(id: string, to: string): Promise<{ draft?: string }>
    /** Names a turn as a checkpoint with an optional note (its state is kept), or takes the name off when `label` is empty. */
    markCheckpoint(id: string, turn: string, label: string, note?: string): Promise<void>
    transcript(id: string, format: 'markdown' | 'json', scope: 'path' | 'all', annotated: boolean): { file: string; mediaType: string; text: string }
    /** The shape of the played story, counted from what is kept. */
    statistics(id: string): StoryStatistics
    /** What differs between two states of a story: `head`, `start` or a turn. */
    compare(id: string, a: string, b: string): StoryComparison
    /** The whole story as one ZIP, to be put back with `importArchive`. */
    exportArchive(id: string): { file: string; bytes: Buffer }
    importArchive(bytes: Buffer): Promise<{ id: string; name: string; worldAdded: boolean }>
    maxArchiveBytes: number
    imageStatus(id: string, node: string): Promise<SceneImageStatus>
    generateImage(id: string, node: string): Promise<SceneImageStatus>
    /** The picture a story is making and those it could not make. */
    imageJobs(id: string): ImageJobList
    /** Stops the picture being made. @returns whether one was. */
    stopImage(id: string): boolean
    /** Takes a picture that could not be made off the list. */
    dismissImage(id: string, node: string): void
    imageFile(id: string, node: string, serial: number): Promise<{ file: string; size: number }>
  }
  /** Interface packs: the pack a story uses, what it may be shown, and its files. */
  packs: InterfaceApi
  /** The preset library and the presets of stories. */
  presets: PresetApi
  /** The lorebook library. */
  lorebooks: LorebookApi
  /** The folders the file tools of a story may reach. */
  folders: FoldersApi
  /** The prompts of the roleplay root. */
  prompts: PromptsApi
  /** Syncing with other devices. */
  sync: SyncApi
  /** The unit a request touches while it is being synced, or nothing; only asked while some unit is locked. */
  locked?(url: URL): Promise<string | undefined>
  /** Whether any unit is locked. */
  anyLocked?(): boolean
  music: MusicApi
  speech: { voices(): Promise<TtsVoice[]>; speak(parts: SpeechPart[]): Promise<SpeechAudio>; streaming(): boolean; synthesis(): boolean; images(): boolean }
}

/** Build the request handler mounted at `/${API_PREFIX}`. */
export function createApiHandler(deps: ApiDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { packs, presets, lorebooks, sync, locked, anyLocked } = deps
  const routes: Routes = {
    ...calibrationRoutes(deps),
    ...speechRoutes(deps),
    ...musicRoutes(deps),
    ...worldsRoutes(deps),
    ...catalogueRoutes(deps),
    ...importsRoutes(deps),
    ...worldFilesRoutes(deps),
    ...sessionsRoutes(deps),
    ...sessionWorldRoutes(deps),
    ...interfaceRoutes(packs),
    ...presetRoutes(presets),
    ...lorebookRoutes(lorebooks),
    ...folderRoutes(deps.folders),
    ...promptRoutes(deps.prompts),
    ...syncRoutes(sync),
    ...workflowRoutes(deps.imageWorkflows, deps.changePicture),
  }

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.slice(`/${API_PREFIX}`.length) || '/'
    const framed = apiAuth({ method: req.method, url }) === 'anonymous'
    if ((path.startsWith(PACK_FILES) || framed) && req.method === 'GET') {
      try { await sendPackFile(packs, path, res) } catch (error) {
        if (res.headersSent) res.destroy()
        else sendError(res, 500, error instanceof Error ? error.message : 'internal error')
      }
      return
    }
    const methods = routes[path]
    if (methods === undefined) return sendError(res, 404, 'not found')
    if (anyLocked?.() === true && !path.startsWith('/sync/')) {
      const unit = await locked?.(url)
      if (unit !== undefined) return sendError(res, 423, `"${unit}" is being synced; try again when it is done`)
    }
    const route = methods[req.method ?? '']
    if (route === undefined) {
      res.setHeader('allow', Object.keys(methods).join(', '))
      return sendError(res, 405, 'method not allowed')
    }
    try {
      await route(req, res, url)
    } catch (error) {
      if (res.headersSent) res.destroy()
      else if (error instanceof HttpError) sendError(res, error.status, error.message)
      else sendError(res, 500, error instanceof Error ? error.message : 'internal error')
    }
  }
}
