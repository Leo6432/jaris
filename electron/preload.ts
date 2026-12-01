import type { ThinkValue } from '../shared/effort'
import type { VideoQuality } from '../shared/videoModel'
import type { ImageQuality } from '../shared/imageModel'
import type { DuelAdviceEffort, DuelAdviceModel, DuelCategory, DuelOutcome, DuelSide } from '../shared/duel'
import type { MachineView, RemoteMachineSettings } from '../shared/machine'
import type { ScheduledTasksView, TaskDraft } from '../shared/scheduledTasks'
import type { ShortcutKind } from '../shared/shortcuts'
import type { McpServerView } from '../shared/mcp'
import { contextBridge, ipcRenderer } from 'electron'
import { ipcErrorMessage } from '../shared/ipcError'
import type { ErrorReportsState } from '../shared/errorReports'
import {
  IPC_CHANNELS,
  type WebActivity,
  type GithubDeviceCode,
  type GithubRepoSummary,
  type GithubStatus,
  type RepoAgentResult,
  type RepoCommitResult,
  type RepoFileContent,
  type RepoPreview,
  type RepoView,
  type AppMode,
  type DuelHistoryEntry,
  type DuelPlan,
  type DuelRankingView,
  type DuelSessionView,
  type DuelAdvice,
  type ClaudeKeyStatus,
  type DuelReviewView,
  type DuelSummary,
  type AppVersionStatus,
  type LaunchAtStartupStatus,
  type PhoneAccessStatus,
  type PhonePairing,
  type AudioInputDevice,
  type CapacityScanResult,
  type ModelPullProgress,
  type ChatMessage,
  type ConversationEntry,
  type ConversationList,
  type CodeActivity,
  type CodeGenProgress,
  type CodeLiveWrite,
  type CodeNarration,
  type GeneratedApp,
  type GeneratedAppSummary,
  type MyModelPicks,
  type JarisEmotion,
  type MemoryGraph,
  type MicTestDonePayload,
  type VoiceTestStartResult,
  type MicTestLevelPayload,
  type WakeAvailabilityPayload,
  type WakeTestHeardPayload,
  type ModelOverviewResult,
  type ModelToTest,
  type SpeedExportResult,
  type SpeedTestEvent,
  type SpeedTestModel,
  type ModelsLocationStatus,
  type OllamaVersionStatus,
  type PickedImageFile,
  type PickedChatDocument,
  type PickedChatFile,
  type SaveImageResult,
  type DuelExportResult,
  type TestResultsExportResult,
  type GeneratedImageSummary,
  type GeneratedVideoSummary,
  type ImageStudioStatus,
  type VideoStudioStatus,
  type ModelChoiceInfo,
  type ModelChoiceMode,
  type Profile,
  type ShownImage,
  type RuntimeSetupProgress,
  type RuntimeSetupStatus,
  type SoundCue,
  type UpdateCheckResult,
  type UpdateProgress,
  type VoiceReplyPayload,
  type VoiceSetupStatusPayload,
  type StartupState,
  type WidgetMode,
  type WindowChrome,
  type LanguageState
} from '../shared/ipc'
import type { LanguageSetting } from '../shared/i18n/languages'
import type { CodeConversationsData, CodeRepoEntry } from '../shared/codeConversations'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * Étape 324 : Electron fait précéder toute erreur levée dans le main de « Error invoking remote method 'jaris:…':
 * Error: », en anglais et technique. Une trentaine d'écrans affichaient ce préfixe devant le vrai message (installation
 * du dessin, d'une vidéo, essai d'une voix…), parce que seuls quelques-uns le retiraient. Il est retiré ICI, une fois
 * pour tous les appels : chaque écran reçoit directement le message écrit pour Léo.
 */
function invoke(channel: string, ...args: unknown[]): Promise<any> {
  return ipcRenderer.invoke(channel, ...args).catch((err: unknown) => {
    throw new Error(ipcErrorMessage(err))
  })
}

const api = {
  onEmotion: (cb: (emotion: JarisEmotion) => void) => subscribe(IPC_CHANNELS.emotion, cb),
  onTranscript: (cb: (text: string) => void) => subscribe(IPC_CHANNELS.transcript, cb),
  onVoiceActivity: (cb: (text: string | null) => void) => subscribe(IPC_CHANNELS.voiceActivity, cb),
  onReply: (cb: (payload: VoiceReplyPayload) => void) => subscribe(IPC_CHANNELS.reply, cb),
  onLog: (cb: (message: string) => void) => subscribe(IPC_CHANNELS.log, cb),
  onChatStreamToken: (cb: (delta: string) => void) => subscribe(IPC_CHANNELS.chatStreamToken, cb),
  onChatWebActivity: (cb: (activity: WebActivity) => void) => subscribe(IPC_CHANNELS.chatWebActivity, cb),
  onSetupStatus: (cb: (status: VoiceSetupStatusPayload) => void) => subscribe(IPC_CHANNELS.setupStatus, cb),
  getSetupStatus: (): Promise<VoiceSetupStatusPayload> => invoke(IPC_CHANNELS.setupStatus),
  /** Étape 294 : où en est le démarrage (écran d'accueil animé). */
  getStartupState: (): Promise<StartupState> => invoke(IPC_CHANNELS.getStartupState),
  onStartupState: (cb: (state: StartupState) => void) => subscribe(IPC_CHANNELS.startupState, cb),
  triggerWake: (): void => ipcRenderer.send(IPC_CHANNELS.triggerWake),
  /** Étape 325 : pourquoi l'écoute ne peut pas démarrer maintenant (affiché près de « Parler à Jaris »). */
  onWakeAvailability: (cb: (payload: WakeAvailabilityPayload) => void) => subscribe(IPC_CHANNELS.wakeAvailability, cb),
  notifyAudioEnded: (): void => ipcRenderer.send(IPC_CHANNELS.audioEnded),
  /**
   * Langue au chargement de la page, lue de façon SYNCHRONE : le premier rendu est déjà dans la bonne langue. `null`
   * si le processus principal ne répond pas (jamais attendu) : l'écran reste alors en français.
   */
  getLanguageState: (): LanguageState | null => {
    try {
      return ipcRenderer.sendSync(IPC_CHANNELS.languageState) as LanguageState
    } catch {
      return null
    }
  },
  setLanguage: (setting: LanguageSetting): Promise<LanguageState> => invoke(IPC_CHANNELS.setLanguage, setting),
  onLanguageChanged: (cb: (state: LanguageState) => void) => subscribe(IPC_CHANNELS.languageChanged, cb),
  getProfile: (): Promise<Profile | null> => invoke(IPC_CHANNELS.getProfile),
  saveProfile: (profile: Profile): Promise<void> => invoke(IPC_CHANNELS.saveProfile, profile),
  patchProfile: (change: Partial<Profile>): Promise<Profile | null> => invoke(IPC_CHANNELS.patchProfile, change),
  openMemoryFolder: (): Promise<void> => invoke(IPC_CHANNELS.openMemoryFolder),
  getMemoryGraph: (): Promise<MemoryGraph> => invoke(IPC_CHANNELS.getMemoryGraph),
  getMemoryNoteContent: (title: string): Promise<string | null> => invoke(IPC_CHANNELS.getMemoryNoteContent, title),
  previewVoice: (voice: string): Promise<ArrayBuffer> => invoke(IPC_CHANNELS.previewVoice, voice),
  readAloud: (text: string): Promise<ArrayBuffer> => invoke(IPC_CHANNELS.readAloud, text),
  notifyOnboardingFinished: (): void => ipcRenderer.send(IPC_CHANNELS.onboardingFinished),
  openSettings: (): void => ipcRenderer.send(IPC_CHANNELS.openSettings),
  getConversationHistory: (): Promise<ConversationEntry[]> => invoke(IPC_CHANNELS.getConversationHistory),
  clearConversationHistory: (): Promise<void> => invoke(IPC_CHANNELS.clearConversationHistory),
  openConversationHistoryFile: (): Promise<void> => invoke(IPC_CHANNELS.openConversationHistoryFile),
  openRequestJournal: (reveal: boolean): Promise<void> => invoke(IPC_CHANNELS.openRequestJournal, reveal),
  getModelOverview: (): Promise<ModelOverviewResult> => invoke(IPC_CHANNELS.getModelOverview),
  getOllamaVersionStatus: (): Promise<OllamaVersionStatus | null> => invoke(IPC_CHANNELS.getOllamaVersionStatus),
  updateOllama: (): Promise<{ success: boolean; message: string }> =>
    invoke(IPC_CHANNELS.updateOllama),
  onOllamaVersionStatus: (cb: (status: OllamaVersionStatus) => void) => subscribe(IPC_CHANNELS.ollamaVersionStatusChanged, cb),
  getAppVersionStatus: (): Promise<AppVersionStatus | null> => invoke(IPC_CHANNELS.getAppVersionStatus),
  updateApp: (): Promise<{ success: boolean; message: string }> => invoke(IPC_CHANNELS.updateApp),
  onUpdateProgress: (cb: (progress: UpdateProgress) => void) => subscribe(IPC_CHANNELS.updateProgress, cb),
  getAppVersion: (): Promise<string> => invoke(IPC_CHANNELS.getAppVersion),
  checkForUpdate: (): Promise<UpdateCheckResult> => invoke(IPC_CHANNELS.checkForUpdate),
  getModelsLocationStatus: (): Promise<ModelsLocationStatus> => invoke(IPC_CHANNELS.getModelsLocationStatus),
  chooseModelsLocation: (): Promise<{ success: boolean; message: string }> => invoke(IPC_CHANNELS.chooseModelsLocation),
  onModelsLocationProgress: (cb: (message: string) => void) => subscribe(IPC_CHANNELS.modelsLocationProgress, cb),
  getRuntimeSetupStatus: (): Promise<RuntimeSetupStatus> => invoke(IPC_CHANNELS.getRuntimeSetupStatus),
  runRuntimeSetup: (): Promise<RuntimeSetupStatus> => invoke(IPC_CHANNELS.runRuntimeSetup),
  onRuntimeSetupProgress: (cb: (progress: RuntimeSetupProgress) => void) => subscribe(IPC_CHANNELS.runtimeSetupProgress, cb),
  getMyModelPicks: (): Promise<MyModelPicks> => invoke(IPC_CHANNELS.getMyModelPicks),
  deleteUnusedModel: (model: string): Promise<void> => invoke(IPC_CHANNELS.deleteUnusedModel, model),
  getModelChoice: (mode: ModelChoiceMode): Promise<ModelChoiceInfo> => invoke(IPC_CHANNELS.getModelChoice, mode),
  setThinkChoice: (mode: ModelChoiceMode, think: ThinkValue | null): Promise<void> =>
    invoke(IPC_CHANNELS.setThinkChoice, mode, think),
  setModelChoice: (mode: ModelChoiceMode, model: string | null): Promise<void> =>
    invoke(IPC_CHANNELS.setModelChoice, mode, model),
  runQuickSetup: (): Promise<CapacityScanResult> => invoke(IPC_CHANNELS.runQuickSetup),
  getUnscoredModels: (): Promise<ModelToTest[]> => invoke(IPC_CHANNELS.getUnscoredModels),
  testUnscoredModels: (models?: string[]): Promise<{ models: string[]; resultsPath: string; stopped?: boolean }> =>
    invoke(IPC_CHANNELS.testUnscoredModels, models),
  stopUnscoredTest: (): Promise<void> => invoke(IPC_CHANNELS.stopUnscoredTest),
  showUnscoredResults: (): Promise<void> => invoke(IPC_CHANNELS.showUnscoredResults),
  onModelBenchmarkLine: (cb: (line: string) => void) => subscribe(IPC_CHANNELS.modelBenchmarkLine, cb),
  // Étape 514 : test de vitesse.
  getSpeedTestModels: (): Promise<SpeedTestModel[]> => invoke(IPC_CHANNELS.getSpeedTestModels),
  runSpeedTest: (models: string[]): Promise<{ tested: number; stopped?: boolean }> => invoke(IPC_CHANNELS.runSpeedTest, models),
  stopSpeedTest: (): Promise<void> => invoke(IPC_CHANNELS.stopSpeedTest),
  exportSpeedResults: (): Promise<SpeedExportResult> => invoke(IPC_CHANNELS.exportSpeedResults),
  onSpeedTestEvent: (cb: (event: SpeedTestEvent) => void) => subscribe(IPC_CHANNELS.speedTestEvent, cb),
  onModelPullProgress: (cb: (progress: ModelPullProgress | null) => void) => subscribe(IPC_CHANNELS.modelPullProgress, cb),
  getNewModels: (): Promise<string[]> => invoke(IPC_CHANNELS.getNewModels),
  acknowledgeNewModels: (): Promise<void> => invoke(IPC_CHANNELS.acknowledgeNewModels),
  // imageBase64 (étape 91) : image jointe, déjà réduite côté renderer (voir src/lib/imageAttachment.ts) et
  // sans le préfixe "data:image/...;base64,". Traitée par le modèle de VISION, pas par celui de conversation.
  sendChatMessage: (prompt: string, imageBase64?: string, documentId?: string): Promise<ChatMessage> =>
    invoke(IPC_CHANNELS.sendChatMessage, prompt, imageBase64, documentId),
  pickChatFile: (): Promise<PickedChatFile | null> => invoke(IPC_CHANNELS.pickChatFile),
  readChatDocument: (name: string, bytes: ArrayBuffer): Promise<PickedChatDocument> => invoke(IPC_CHANNELS.readChatDocument, name, bytes),
  cancelChat: (): void => ipcRenderer.send(IPC_CHANNELS.cancelChat),
  transcribeDictation: (wav: Uint8Array): Promise<string> => invoke(IPC_CHANNELS.transcribeDictation, wav),
  getChatHistory: (): Promise<ChatMessage[]> => invoke(IPC_CHANNELS.getChatHistory),
  getChatBusy: (): Promise<boolean> => invoke(IPC_CHANNELS.getChatBusy),
  // Conversations du Chat (étape 96) : les trois canaux qui modifient la liste la renvoient à jour, pour
  // éviter un second aller-retour juste pour la relire.
  listConversations: (): Promise<ConversationList> => invoke(IPC_CHANNELS.listConversations),
  createConversation: (): Promise<ConversationList> => invoke(IPC_CHANNELS.createConversation),
  selectConversation: (id: string): Promise<ConversationList> => invoke(IPC_CHANNELS.selectConversation, id),
  deleteConversation: (id: string): Promise<ConversationList> => invoke(IPC_CHANNELS.deleteConversation, id),
  // Sélecteur d'image ouvert par le MAIN process (étape 93) et pas par un <input type="file"> : seul le main
  // peut encadrer le dialogue natif du garde `dialogOpen`, sans lequel Jaris se replie en widget dès que ce
  // dialogue prend le focus. Renvoie null si l'utilisateur annule.
  pickImageFile: (): Promise<PickedImageFile | null> => invoke(IPC_CHANNELS.pickImageFile),
  saveGeneratedImage: (dataUrl: string): Promise<SaveImageResult> => invoke(IPC_CHANNELS.saveGeneratedImage, dataUrl),
  // Mode Image (étape 200) : seuls des NOMS de fichiers voyagent, jamais un chemin.
  getImageStudioStatus: (): Promise<ImageStudioStatus> => invoke(IPC_CHANNELS.getImageStudioStatus),
  installImageStudio: (quality: ImageQuality): Promise<void> => invoke(IPC_CHANNELS.installImageStudio, quality),
  onImageStudioLog: (cb: (message: string) => void) => subscribe(IPC_CHANNELS.imageStudioLog, cb),
  generateStudioImage: (prompt: string, quality: ImageQuality): Promise<GeneratedImageSummary> =>
    invoke(IPC_CHANNELS.generateStudioImage, prompt, quality),
  cancelStudioImage: (): void => ipcRenderer.send(IPC_CHANNELS.cancelStudioImage),
  listGeneratedImages: (): Promise<GeneratedImageSummary[]> => invoke(IPC_CHANNELS.listGeneratedImages),
  readGeneratedImage: (fileName: string): Promise<string | null> => invoke(IPC_CHANNELS.readGeneratedImage, fileName),
  deleteGeneratedImage: (fileName: string): Promise<void> => invoke(IPC_CHANNELS.deleteGeneratedImage, fileName),
  openGeneratedImages: (fileName?: string): Promise<void> => invoke(IPC_CHANNELS.openGeneratedImages, fileName),
  // Mode Vidéo (étape 203) : même principe, seuls des NOMS de fichiers voyagent.
  getVideoStudioStatus: (): Promise<VideoStudioStatus> => invoke(IPC_CHANNELS.getVideoStudioStatus),
  installVideoStudio: (quality: VideoQuality): Promise<void> => invoke(IPC_CHANNELS.installVideoStudio, quality),
  onVideoStudioLog: (cb: (message: string) => void) => subscribe(IPC_CHANNELS.videoStudioLog, cb),
  generateStudioVideo: (
    prompt: string,
    image?: { base64: string; mimeType?: string } | null,
    seconds?: number,
    quality?: VideoQuality
  ): Promise<GeneratedVideoSummary> => invoke(IPC_CHANNELS.generateStudioVideo, prompt, image ?? null, seconds, quality),
  cancelStudioVideo: (): void => ipcRenderer.send(IPC_CHANNELS.cancelStudioVideo),
  listGeneratedVideos: (): Promise<GeneratedVideoSummary[]> => invoke(IPC_CHANNELS.listGeneratedVideos),
  readGeneratedVideo: (fileName: string): Promise<Uint8Array> => invoke(IPC_CHANNELS.readGeneratedVideo, fileName),
  deleteGeneratedVideo: (fileName: string): Promise<void> => invoke(IPC_CHANNELS.deleteGeneratedVideo, fileName),
  saveGeneratedVideo: (fileName: string): Promise<SaveImageResult> => invoke(IPC_CHANNELS.saveGeneratedVideo, fileName),
  openGeneratedVideos: (fileName?: string): Promise<void> => invoke(IPC_CHANNELS.openGeneratedVideos, fileName),
  generateApp: (description: string, currentHtml?: string, imageBase64?: string): Promise<GeneratedApp> =>
    invoke(IPC_CHANNELS.generateApp, description, currentHtml, imageBase64),
  onCodeGenStatus: (cb: (message: string) => void) => subscribe(IPC_CHANNELS.codeGenStatus, cb),
  // Étape 99 : avancement en direct de l'étape en cours, et arrêt d'une génération partie.
  onCodeGenProgress: (cb: (progress: CodeGenProgress) => void) => subscribe(IPC_CHANNELS.codeGenProgress, cb),
  onCodeGenActivity: (cb: (activity: CodeActivity) => void) => subscribe(IPC_CHANNELS.codeGenActivity, cb),
  onCodeGenNarration: (cb: (narration: CodeNarration) => void) => subscribe(IPC_CHANNELS.codeGenNarration, cb),
  onCodeGenLive: (cb: (live: CodeLiveWrite | null) => void) => subscribe(IPC_CHANNELS.codeGenLive, cb),
  cancelCodeGen: (): void => ipcRenderer.send(IPC_CHANNELS.cancelCodeGen),
  codeGenWriteNow: (): void => ipcRenderer.send(IPC_CHANNELS.codeGenWriteNow),
  // Étape 277 : GitHub dans le mode Code. L'arrêt d'un travail en cours passe par cancelCodeGen.
  githubStatus: (): Promise<GithubStatus> => invoke(IPC_CHANNELS.githubStatus),
  githubStartLogin: (): Promise<GithubDeviceCode> => invoke(IPC_CHANNELS.githubStartLogin),
  githubFinishLogin: (): Promise<GithubStatus | { cancelled: true }> => invoke(IPC_CHANNELS.githubFinishLogin),
  githubCancelLogin: (): void => ipcRenderer.send(IPC_CHANNELS.githubCancelLogin),
  githubLogout: (): Promise<void> => invoke(IPC_CHANNELS.githubLogout),
  githubListRepos: (): Promise<GithubRepoSummary[]> => invoke(IPC_CHANNELS.githubListRepos),
  githubListBranches: (fullName: string): Promise<string[]> => invoke(IPC_CHANNELS.githubListBranches, fullName),
  githubOpenRepo: (fullName: string, branch?: string): Promise<RepoView> => invoke(IPC_CHANNELS.githubOpenRepo, fullName, branch),
  githubRunAgent: (fullName: string, request: string, imageBase64?: string): Promise<RepoAgentResult> =>
    invoke(IPC_CHANNELS.githubRunAgent, fullName, request, imageBase64),
  githubDiscardChanges: (fullName: string, path?: string): Promise<RepoView> =>
    invoke(IPC_CHANNELS.githubDiscardChanges, fullName, path),
  githubPreview: (fullName: string): Promise<RepoPreview> => invoke(IPC_CHANNELS.githubPreview, fullName),
  githubListFiles: (fullName: string): Promise<string[]> => invoke(IPC_CHANNELS.githubListFiles, fullName),
  githubReadFile: (fullName: string, path: string): Promise<RepoFileContent> =>
    invoke(IPC_CHANNELS.githubReadFile, fullName, path),
  githubCommit: (fullName: string, message: string): Promise<RepoCommitResult> => invoke(IPC_CHANNELS.githubCommit, fullName, message),
  openGeneratedApp: (path?: string): Promise<void> => invoke(IPC_CHANNELS.openGeneratedApp, path),
  getGeneratedApps: (): Promise<GeneratedAppSummary[]> => invoke(IPC_CHANNELS.getGeneratedApps),
  loadGeneratedApp: (path: string): Promise<GeneratedApp> => invoke(IPC_CHANNELS.loadGeneratedApp, path),
  deleteGeneratedApp: (path: string): Promise<void> => invoke(IPC_CHANNELS.deleteGeneratedApp, path),
  /**
   * Conversations du mode Code, lues de façon SYNCHRONE une seule fois (codeConversations.ts garde ensuite sa copie
   * en mémoire) : l'écran les affiche dès son premier rendu, comme avant. `null` si le main ne répond pas.
   */
  loadCodeConversations: (): CodeConversationsData | null => {
    try {
      return (ipcRenderer.sendSync(IPC_CHANNELS.loadCodeConversations) as CodeConversationsData | null) ?? null
    } catch {
      return null
    }
  },
  saveCodeConversation: (key: string, turns: unknown[] | null): Promise<void> =>
    invoke(IPC_CHANNELS.saveCodeConversation, key, turns),
  saveCodeRepos: (repos: CodeRepoEntry[]): Promise<void> => invoke(IPC_CHANNELS.saveCodeRepos, repos),
  importCodeConversations: (data: CodeConversationsData): Promise<void> => invoke(IPC_CHANNELS.importCodeConversations, data),
  listAudioInputDevices: (): Promise<AudioInputDevice[]> => invoke(IPC_CHANNELS.listAudioInputDevices),
  setAudioInputDevice: (deviceIndex: number | null): Promise<void> =>
    invoke(IPC_CHANNELS.setAudioInputDevice, deviceIndex),
  setWakewordEnabled: (enabled: boolean): Promise<void> => invoke(IPC_CHANNELS.setWakewordEnabled, enabled),
  testMicrophone: (): Promise<VoiceTestStartResult> => invoke(IPC_CHANNELS.testMicrophone),
  stopTestMicrophone: (): void => ipcRenderer.send(IPC_CHANNELS.stopTestMicrophone),
  testWakeWord: (): Promise<VoiceTestStartResult> => invoke(IPC_CHANNELS.testWakeWord),
  stopTestWakeWord: (): void => ipcRenderer.send(IPC_CHANNELS.stopTestWakeWord),
  onWakeTestHeard: (cb: (payload: WakeTestHeardPayload) => void) => subscribe(IPC_CHANNELS.wakeTestHeard, cb),
  setActiveMode: (mode: AppMode): void => ipcRenderer.send(IPC_CHANNELS.setActiveMode, mode),
  // Étape 355 — le Duel.
  duelPlan: (category: DuelCategory): Promise<DuelPlan> => invoke(IPC_CHANNELS.duelPlan, category),
  duelStart: (category: DuelCategory, pick: number | string[], series?: number, judged?: number, judgeScreens?: boolean, spoken?: boolean): Promise<DuelSessionView> =>
    invoke(IPC_CHANNELS.duelStart, category, pick, series ?? null, judged ?? null, judgeScreens === true, spoken === true),
  claudeKeyStatus: (): Promise<ClaudeKeyStatus> => invoke(IPC_CHANNELS.claudeKeyStatus),
  claudeKeySave: (key: string): Promise<ClaudeKeyStatus> => invoke(IPC_CHANNELS.claudeKeySave, key),
  claudeKeyClear: (): Promise<ClaudeKeyStatus> => invoke(IPC_CHANNELS.claudeKeyClear),
  duelReviews: (): Promise<DuelReviewView[]> => invoke(IPC_CHANNELS.duelReviews),
  duelReviewDecide: (id: string, accept: boolean): Promise<DuelReviewView[]> => invoke(IPC_CHANNELS.duelReviewDecide, id, accept),
  duelAsk: (prompt: string): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelAsk, prompt),
  duelAskImage: (image: string): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelAskImage, image),
  duelVisionSamples: (): Promise<PickedImageFile[]> => invoke(IPC_CHANNELS.duelVisionSamples),
  duelAdvice: (model: DuelAdviceModel, effort: DuelAdviceEffort): Promise<DuelAdvice> => invoke(IPC_CHANNELS.duelAdvice, model, effort),
  duelAutoVote: (model: DuelAdviceModel, effort: DuelAdviceEffort): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelAutoVote, model, effort),
  duelAutoVoteStop: (): Promise<DuelSessionView | null> => invoke(IPC_CHANNELS.duelAutoVoteStop),
  duelRunB: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelRunB),
  duelFollowUp: (message: string): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelFollowUp, message),
  duelStop: (): Promise<void> => invoke(IPC_CHANNELS.duelStop),
  duelVote: (outcome: DuelOutcome): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelVote, outcome),
  duelEnd: (force?: boolean): Promise<DuelSummary> => invoke(IPC_CHANNELS.duelEnd, force === true),
  duelSeriesMove: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelSeriesMove),
  duelClose: (): Promise<void> => invoke(IPC_CHANNELS.duelClose),
  duelState: (): Promise<DuelSessionView | null> => invoke(IPC_CHANNELS.duelState),
  duelAudio: (side: DuelSide): Promise<Uint8Array | null> => invoke(IPC_CHANNELS.duelAudio, side),
  duelDeleteModels: (models: string[]): Promise<{ deleted: string[]; failed: { model: string; error: string }[] }> =>
    invoke(IPC_CHANNELS.duelDeleteModels, models),
  duelRankings: (): Promise<DuelRankingView[]> => invoke(IPC_CHANNELS.duelRankings),
  duelHistory: (): Promise<DuelHistoryEntry[]> => invoke(IPC_CHANNELS.duelHistory),
  duelHistoryDelete: (which: string[] | 'all'): Promise<DuelHistoryEntry[]> => invoke(IPC_CHANNELS.duelHistoryDelete, which),
  duelExportVotes: (): Promise<DuelExportResult> => invoke(IPC_CHANNELS.duelExportVotes),
  exportTestResults: (): Promise<TestResultsExportResult> => invoke(IPC_CHANNELS.exportTestResults),
  machineGet: (): Promise<MachineView> => invoke(IPC_CHANNELS.machineGet),
  machineConnect: (settings: RemoteMachineSettings): Promise<MachineView> => invoke(IPC_CHANNELS.machineConnect, settings),
  machineDisconnect: (): Promise<MachineView> => invoke(IPC_CHANNELS.machineDisconnect),
  onMachineChanged: (cb: (view: MachineView) => void) => subscribe(IPC_CHANNELS.machineChanged, cb),
  // Étape 541 : tâches planifiées.
  scheduledTasksList: (): Promise<ScheduledTasksView> => invoke(IPC_CHANNELS.scheduledTasksList),
  scheduledTasksSave: (draft: TaskDraft): Promise<ScheduledTasksView> => invoke(IPC_CHANNELS.scheduledTasksSave, draft),
  scheduledTasksDelete: (id: string): Promise<ScheduledTasksView> => invoke(IPC_CHANNELS.scheduledTasksDelete, id),
  scheduledTasksRunNow: (id: string): Promise<ScheduledTasksView> => invoke(IPC_CHANNELS.scheduledTasksRunNow, id),
  onScheduledTasksChanged: (cb: (view: ScheduledTasksView) => void) => subscribe(IPC_CHANNELS.scheduledTasksChanged, cb),
  onOpenChatConversation: (cb: () => void) => subscribe(IPC_CHANNELS.openChatConversation, cb),
  // Étape 542 : raccourcis réglables et « Montrer à Jaris ».
  setShortcut: (kind: ShortcutKind, accelerator: string | null): Promise<Profile | null> => invoke(IPC_CHANNELS.setShortcut, kind, accelerator),
  setShortcutRecording: (recording: boolean): void => ipcRenderer.send(IPC_CHANNELS.shortcutRecording, recording),
  getCircleFrame: (): Promise<string | null> => invoke(IPC_CHANNELS.circleFrame),
  circleDone: (points: Array<[number, number]>, viewport: { width: number; height: number }): void =>
    ipcRenderer.send(IPC_CHANNELS.circleDone, points, viewport),
  circleCancel: (): void => ipcRenderer.send(IPC_CHANNELS.circleCancel),
  onShownImage: (cb: (image: ShownImage | null) => void) => subscribe(IPC_CHANNELS.shownImage, cb),
  clearShownImage: (): void => ipcRenderer.send(IPC_CHANNELS.clearShownImage),
  duelHistoryApp: (voteId: string, side: DuelSide): Promise<string | null> => invoke(IPC_CHANNELS.duelHistoryApp, voteId, side),
  duelHistoryCode: (voteId: string, side: DuelSide): Promise<string | null> => invoke(IPC_CHANNELS.duelHistoryCode, voteId, side),
  duelExport: (voteId?: string): Promise<DuelExportResult> => invoke(IPC_CHANNELS.duelExport, voteId),
  duelSideCode: (side: DuelSide): Promise<string | null> => invoke(IPC_CHANNELS.duelSideCode, side),
  duelRetry: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelRetry),
  duelSwapModel: (side: DuelSide): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelSwapModel, side),
  duelWriteNow: (side: DuelSide): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelWriteNow, side),
  duelSkip: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelSkip),
  duelNext: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelNext),
  duelBatchStart: (prompts: string[]): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelBatchStart, prompts),
  duelBatchOpen: (number: number): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelBatchOpen, number),
  duelBatchClose: (): Promise<DuelSessionView> => invoke(IPC_CHANNELS.duelBatchClose),
  onDuelChanged: (cb: (view: DuelSessionView | null) => void) => subscribe(IPC_CHANNELS.duelChanged, cb),
  setOptionsOpen: (open: boolean): void => ipcRenderer.send(IPC_CHANNELS.setOptionsOpen, open),
  setShownEmotion: (emotion: string): void => ipcRenderer.send(IPC_CHANNELS.setShownEmotion, emotion),
  getWindowChrome: (): Promise<WindowChrome> => invoke(IPC_CHANNELS.getWindowChrome),
  getLaunchAtStartup: (): Promise<LaunchAtStartupStatus> => invoke(IPC_CHANNELS.getLaunchAtStartup),
  // Étape 491 : version Microsoft Store (paquet MSIX) — mises à jour par le Store, démarrage réglé dans Windows.
  storeBuild: process.windowsStore === true,
  openStartupSettings: (): Promise<void> => invoke(IPC_CHANNELS.openStartupSettings),
  openStoreUpdates: (): Promise<void> => invoke(IPC_CHANNELS.openStoreUpdates),
  setLaunchAtStartup: (enabled: boolean): Promise<LaunchAtStartupStatus> =>
    invoke(IPC_CHANNELS.setLaunchAtStartup, enabled),
  // Étape 527 : rapports d'erreurs anonymes, seulement avec l'accord.
  getErrorReports: (): Promise<ErrorReportsState> => invoke(IPC_CHANNELS.getErrorReports),
  setErrorReports: (enabled: boolean): Promise<ErrorReportsState> => invoke(IPC_CHANNELS.setErrorReports, enabled),
  getWidgetMode: (): Promise<WidgetMode> => invoke(IPC_CHANNELS.getWidgetMode),
  onWidgetMode: (cb: (mode: WidgetMode) => void) => subscribe(IPC_CHANNELS.widgetMode, cb),
  setChatWidgetHeight: (height: number | null): void =>
    ipcRenderer.send(IPC_CHANNELS.setChatWidgetHeight, height),
  setChatWidgetKeepOpen: (keepOpen: boolean): void =>
    ipcRenderer.send(IPC_CHANNELS.setChatWidgetKeepOpen, keepOpen),
  armChatWidgetPointer: (): void => ipcRenderer.send(IPC_CHANNELS.armChatWidgetPointer),
  openChatWidgetForDrop: (): void => ipcRenderer.send(IPC_CHANNELS.openChatWidgetForDrop),
  collapseChatWidget: (): void => ipcRenderer.send(IPC_CHANNELS.collapseChatWidget),
  onMicTestLevel: (cb: (payload: MicTestLevelPayload) => void) => subscribe(IPC_CHANNELS.micTestLevel, cb),
  onCaptureLevel: (cb: (level: number) => void) => subscribe(IPC_CHANNELS.captureLevel, cb),
  onMicTestDone: (cb: (payload: MicTestDonePayload) => void) => subscribe(IPC_CHANNELS.micTestDone, cb),
  onSoundCue: (cb: (cue: SoundCue) => void) => subscribe(IPC_CHANNELS.soundCue, cb),
  // Téléphone (étape 214)
  getPhoneAccess: (): Promise<PhoneAccessStatus> => invoke(IPC_CHANNELS.getPhoneAccess),
  setPhoneAccessEnabled: (enabled: boolean): Promise<PhoneAccessStatus> => invoke(IPC_CHANNELS.setPhoneAccessEnabled, enabled),
  createPhonePairing: (): Promise<PhonePairing> => invoke(IPC_CHANNELS.createPhonePairing),
  removePhoneDevice: (id: string): Promise<PhoneAccessStatus> => invoke(IPC_CHANNELS.removePhoneDevice, id),
  logoutPhoneAccess: (): Promise<PhoneAccessStatus> => invoke(IPC_CHANNELS.logoutPhoneAccess),
  openPhoneAccessLink: (): Promise<void> => invoke(IPC_CHANNELS.openPhoneAccessLink),
  onPhoneAccessChanged: (cb: (status: PhoneAccessStatus) => void) => subscribe(IPC_CHANNELS.phoneAccessChanged, cb),
  // Étape 418 : serveurs MCP.
  mcpList: (): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpList),
  mcpAdd: (pasted: string, name?: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpAdd, pasted, name),
  mcpRemove: (id: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpRemove, id),
  mcpSetEnabled: (id: string, enabled: boolean): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpSetEnabled, id, enabled),
  mcpSetToolEnabled: (id: string, tool: string, enabled: boolean): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpSetToolEnabled, id, tool, enabled),
  mcpRestart: (id: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpRestart, id),
  mcpCatalogAdd: (id: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpCatalogAdd, id),
  mcpSignIn: (id: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpSignIn, id),
  mcpCancelSignIn: (id: string): Promise<McpServerView[]> => invoke(IPC_CHANNELS.mcpCancelSignIn, id),
  onMcpChanged: (cb: (servers: McpServerView[]) => void) => subscribe(IPC_CHANNELS.mcpChanged, cb),
  onChatHistoryChanged: (cb: () => void) => subscribe(IPC_CHANNELS.chatHistoryChanged, cb),
  onChatBusy: (cb: (busy: boolean) => void) => subscribe<boolean>(IPC_CHANNELS.chatBusy, cb),
  onStudioGalleryChanged: (cb: () => void) => subscribe(IPC_CHANNELS.studioGalleryChanged, cb),
  onModelChoiceChanged: (cb: () => void) => subscribe(IPC_CHANNELS.modelChoiceChanged, cb)
}

export type JarisApi = typeof api

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('jaris', api)
} else {
  // @ts-expect-error (define in dts)
  window.jaris = api
}
