import type { ThinkValue } from '../shared/effort'
import type { VideoQuality } from '../shared/videoModel'
import type { ImageQuality } from '../shared/imageModel'
import type { DuelAdviceEffort, DuelAdviceModel, DuelCategory, DuelOutcome, DuelSide } from '../shared/duel'
import type { MachineView, RemoteMachineSettings } from '../shared/machine'
import type { ScheduledTasksView, TaskDraft } from '../shared/scheduledTasks'
import type { ShortcutKind } from '../shared/shortcuts'
import type { McpServerView } from '../shared/mcp'
import type { LanguageSetting } from '../shared/i18n/languages'
import type { CodeConversationsData, CodeRepoEntry } from '../shared/codeConversations'
import type {
  LanguageState,
  AppMode,
  DuelHistoryEntry,
  DuelPlan,
  DuelRankingView,
  DuelSessionView,
  DuelAdvice,
  ClaudeKeyStatus,
  DuelReviewView,
  DuelSummary,
  GithubDeviceCode,
  GithubRepoSummary,
  GithubStatus,
  RepoAgentResult,
  RepoCommitResult,
  RepoFileContent,
  RepoPreview,
  RepoView,
  AppVersionStatus,
  LaunchAtStartupStatus,
  PhoneAccessStatus,
  PhonePairing,
  AudioInputDevice,
  CapacityScanResult,
  ModelPullProgress,
  ChatMessage,
  WebActivity,
  ConversationEntry,
  ConversationList,
  CodeActivity,
  CodeGenProgress,
  CodeLiveWrite,
  CodeNarration,
  GeneratedApp,
  GeneratedAppSummary,
  ModelChoiceInfo,
  ModelChoiceMode,
  MyModelPicks,
  JarisEmotion,
  MemoryGraph,
  MicTestDonePayload,
  VoiceTestStartResult,
  MicTestLevelPayload,
  WakeAvailabilityPayload,
  WakeTestHeardPayload,
  ModelOverviewResult,
  ModelToTest,
  SpeedExportResult,
  SpeedTestEvent,
  SpeedTestModel,
  ModelsLocationStatus,
  OllamaVersionStatus,
  PickedImageFile,
  PickedChatDocument,
  PickedChatFile,
  SaveImageResult,
  DuelExportResult,
  TestResultsExportResult,
  GeneratedImageSummary,
  GeneratedVideoSummary,
  ImageStudioStatus,
  VideoStudioStatus,
  Profile,
  ShownImage,
  RuntimeSetupProgress,
  RuntimeSetupStatus,
  SoundCue,
  UpdateCheckResult,
  UpdateProgress,
  VoiceReplyPayload,
  VoiceSetupStatusPayload,
  StartupState,
  WidgetMode,
  WindowChrome
} from '../shared/ipc'

export {}

declare global {
  interface Window {
    jaris: {
      onEmotion: (cb: (emotion: JarisEmotion) => void) => () => void
      onTranscript: (cb: (text: string) => void) => () => void
      onVoiceActivity: (cb: (text: string | null) => void) => () => void
      onReply: (cb: (payload: VoiceReplyPayload) => void) => () => void
      onLog: (cb: (message: string) => void) => () => void
      onChatStreamToken: (cb: (delta: string) => void) => () => void
      onChatWebActivity: (cb: (activity: WebActivity) => void) => () => void
      onSetupStatus: (cb: (status: VoiceSetupStatusPayload) => void) => () => void
      getSetupStatus: () => Promise<VoiceSetupStatusPayload>
      getStartupState: () => Promise<StartupState>
      onStartupState: (cb: (state: StartupState) => void) => () => void
      triggerWake: () => void
      onWakeAvailability: (cb: (payload: WakeAvailabilityPayload) => void) => () => void
      notifyAudioEnded: () => void
      /** Langue au chargement (synchrone), `null` si indisponible. Optionnel : absent des faux ponts des tests. */
      getLanguageState?: () => LanguageState | null
      setLanguage: (setting: LanguageSetting) => Promise<LanguageState>
      onLanguageChanged?: (cb: (state: LanguageState) => void) => () => void
      getProfile: () => Promise<Profile | null>
      saveProfile: (profile: Profile) => Promise<void>
      /** Change seulement ces champs, sur le profil relu côté main (étape 328) ; null sans profil. */
      patchProfile: (change: Partial<Profile>) => Promise<Profile | null>
      openMemoryFolder: () => Promise<void>
      getMemoryGraph: () => Promise<MemoryGraph>
      /** null : aucune note à ce titre exact (étape 328). */
      getMemoryNoteContent: (title: string) => Promise<string | null>
      previewVoice: (voice: string) => Promise<ArrayBuffer>
      readAloud: (text: string) => Promise<ArrayBuffer>
      notifyOnboardingFinished: () => void
      openSettings: () => void
      getConversationHistory: () => Promise<ConversationEntry[]>
      clearConversationHistory: () => Promise<void>
      openConversationHistoryFile: () => Promise<void>
      openRequestJournal: (reveal: boolean) => Promise<void>
      getModelOverview: () => Promise<ModelOverviewResult>
      getOllamaVersionStatus: () => Promise<OllamaVersionStatus | null>
      updateOllama: () => Promise<{ success: boolean; message: string }>
      onOllamaVersionStatus: (cb: (status: OllamaVersionStatus) => void) => () => void
      getAppVersionStatus: () => Promise<AppVersionStatus | null>
      updateApp: () => Promise<{ success: boolean; message: string }>
      // Étape 98 : avancement du téléchargement de l'installeur, sans lequel le bouton "Mettre à jour"
      // restait figé plusieurs minutes sans rien dire ("on ne sait pas quand c'est terminé", Léo).
      onUpdateProgress: (cb: (progress: UpdateProgress) => void) => () => void
      getAppVersion: () => Promise<string>
      checkForUpdate: () => Promise<UpdateCheckResult>
      getModelsLocationStatus: () => Promise<ModelsLocationStatus>
      chooseModelsLocation: () => Promise<{ success: boolean; message: string }>
      onModelsLocationProgress: (cb: (message: string) => void) => () => void
      getRuntimeSetupStatus: () => Promise<RuntimeSetupStatus>
      runRuntimeSetup: () => Promise<RuntimeSetupStatus>
      onRuntimeSetupProgress: (cb: (progress: RuntimeSetupProgress) => void) => () => void
      getMyModelPicks: () => Promise<MyModelPicks>
      deleteUnusedModel: (model: string) => Promise<void>
      getModelChoice: (mode: ModelChoiceMode) => Promise<ModelChoiceInfo>
      setThinkChoice: (mode: ModelChoiceMode, think: ThinkValue | null) => Promise<void>
      setModelChoice: (mode: ModelChoiceMode, model: string | null) => Promise<void>
      runQuickSetup: () => Promise<CapacityScanResult>
      getUnscoredModels: () => Promise<ModelToTest[]>
      /** `stopped` : arrêté par « Arrêter le test » (une fin voulue, pas une panne). */
      testUnscoredModels: (models?: string[]) => Promise<{ models: string[]; resultsPath: string; stopped?: boolean }>
      stopUnscoredTest: () => Promise<void>
      showUnscoredResults: () => Promise<void>
      onModelBenchmarkLine: (cb: (line: string) => void) => () => void
      getSpeedTestModels: () => Promise<SpeedTestModel[]>
      runSpeedTest: (models: string[]) => Promise<{ tested: number; stopped?: boolean }>
      stopSpeedTest: () => Promise<void>
      exportSpeedResults: () => Promise<SpeedExportResult>
      onSpeedTestEvent: (cb: (event: SpeedTestEvent) => void) => () => void
      onModelPullProgress: (cb: (progress: ModelPullProgress | null) => void) => () => void
      getNewModels: () => Promise<string[]>
      acknowledgeNewModels: () => Promise<void>
      // imageBase64 (étape 91) : image déjà réduite et encodée par src/lib/imageAttachment.ts, sans le
      // préfixe "data:...;base64,". Lue par le modèle de vision, jamais par celui de conversation/de code.
      sendChatMessage: (prompt: string, imageBase64?: string, documentId?: string) => Promise<ChatMessage>
      pickChatFile: () => Promise<PickedChatFile | null>
      readChatDocument: (name: string, bytes: ArrayBuffer) => Promise<PickedChatDocument>
      cancelChat: () => void
      transcribeDictation: (wav: Uint8Array) => Promise<string>
      getChatHistory: () => Promise<ChatMessage[]>
      getChatBusy: () => Promise<boolean>
      listConversations: () => Promise<ConversationList>
      createConversation: () => Promise<ConversationList>
      selectConversation: (id: string) => Promise<ConversationList>
      deleteConversation: (id: string) => Promise<ConversationList>
      // Étape 93 : sélecteur d'image ouvert par le main process (jamais un <input type="file">, qui repliait
      // Jaris en widget en prenant le focus). null si l'utilisateur annule.
      pickImageFile: () => Promise<PickedImageFile | null>
      saveGeneratedImage: (dataUrl: string) => Promise<SaveImageResult>
      getImageStudioStatus: () => Promise<ImageStudioStatus>
      installImageStudio: (quality: ImageQuality) => Promise<void>
      onImageStudioLog: (cb: (message: string) => void) => () => void
      generateStudioImage: (prompt: string, quality: ImageQuality) => Promise<GeneratedImageSummary>
      cancelStudioImage: () => void
      listGeneratedImages: () => Promise<GeneratedImageSummary[]>
      readGeneratedImage: (fileName: string) => Promise<string | null>
      deleteGeneratedImage: (fileName: string) => Promise<void>
      openGeneratedImages: (fileName?: string) => Promise<void>
      getVideoStudioStatus: () => Promise<VideoStudioStatus>
      installVideoStudio: (quality: VideoQuality) => Promise<void>
      onVideoStudioLog: (cb: (message: string) => void) => () => void
      generateStudioVideo: (
        prompt: string,
        image?: { base64: string; mimeType?: string } | null,
        seconds?: number,
        quality?: VideoQuality
      ) => Promise<GeneratedVideoSummary>
      cancelStudioVideo: () => void
      listGeneratedVideos: () => Promise<GeneratedVideoSummary[]>
      readGeneratedVideo: (fileName: string) => Promise<Uint8Array>
      deleteGeneratedVideo: (fileName: string) => Promise<void>
      saveGeneratedVideo: (fileName: string) => Promise<SaveImageResult>
      openGeneratedVideos: (fileName?: string) => Promise<void>
      generateApp: (description: string, currentHtml?: string, imageBase64?: string) => Promise<GeneratedApp>
      onCodeGenStatus: (cb: (message: string) => void) => () => void
      // Étape 99 : avancement en direct pendant une génération (l'étape en cours, les caractères déjà
      // écrits, le temps depuis le dernier signe de vie) et arrêt d'une génération déjà partie.
      onCodeGenProgress: (cb: (progress: CodeGenProgress) => void) => () => void
      onCodeGenActivity: (cb: (activity: CodeActivity) => void) => () => void
      onCodeGenNarration: (cb: (narration: CodeNarration) => void) => () => void
      onCodeGenLive: (cb: (live: CodeLiveWrite | null) => void) => () => void
      cancelCodeGen: () => void
      codeGenWriteNow: () => void
      // Étape 277 : GitHub dans le mode Code (le jeton ne quitte jamais le main).
      githubStatus: () => Promise<GithubStatus>
      githubStartLogin: () => Promise<GithubDeviceCode>
      /** `{ cancelled: true }` : connexion annulée (« Annuler », ou remplacée par une nouvelle) — rien à afficher. */
      githubFinishLogin: () => Promise<GithubStatus | { cancelled: true }>
      githubCancelLogin: () => void
      githubLogout: () => Promise<void>
      githubListRepos: () => Promise<GithubRepoSummary[]>
      githubListBranches: (fullName: string) => Promise<string[]>
      githubOpenRepo: (fullName: string, branch?: string) => Promise<RepoView>
      githubRunAgent: (fullName: string, request: string, imageBase64?: string) => Promise<RepoAgentResult>
      githubDiscardChanges: (fullName: string, path?: string) => Promise<RepoView>
      githubPreview: (fullName: string) => Promise<RepoPreview>
      githubListFiles: (fullName: string) => Promise<string[]>
      githubReadFile: (fullName: string, path: string) => Promise<RepoFileContent>
      githubCommit: (fullName: string, message: string) => Promise<RepoCommitResult>
      openGeneratedApp: (path?: string) => Promise<void>
      getGeneratedApps: () => Promise<GeneratedAppSummary[]>
      loadGeneratedApp: (path: string) => Promise<GeneratedApp>
      deleteGeneratedApp: (path: string) => Promise<void>
      /** Conversations du mode Code, lues une fois de façon synchrone (code-conversations.json). */
      loadCodeConversations: () => CodeConversationsData | null
      saveCodeConversation: (key: string, turns: unknown[] | null) => Promise<void>
      saveCodeRepos: (repos: CodeRepoEntry[]) => Promise<void>
      importCodeConversations: (data: CodeConversationsData) => Promise<void>
      listAudioInputDevices: () => Promise<AudioInputDevice[]>
      setAudioInputDevice: (deviceIndex: number | null) => Promise<void>
      setWakewordEnabled: (enabled: boolean) => Promise<void>
      testMicrophone: () => Promise<VoiceTestStartResult>
      stopTestMicrophone: () => void
      testWakeWord: () => Promise<VoiceTestStartResult>
      stopTestWakeWord: () => void
      onWakeTestHeard: (cb: (payload: WakeTestHeardPayload) => void) => () => void
      setActiveMode: (mode: AppMode) => void
      duelPlan: (category: DuelCategory) => Promise<DuelPlan>
      duelStart: (category: DuelCategory, pick: number | string[], series?: number, judged?: number, judgeScreens?: boolean, spoken?: boolean) => Promise<DuelSessionView>
      claudeKeyStatus: () => Promise<ClaudeKeyStatus>
      claudeKeySave: (key: string) => Promise<ClaudeKeyStatus>
      claudeKeyClear: () => Promise<ClaudeKeyStatus>
      duelReviews: () => Promise<DuelReviewView[]>
      duelReviewDecide: (id: string, accept: boolean) => Promise<DuelReviewView[]>
      duelAsk: (prompt: string) => Promise<DuelSessionView>
      /** Étape 475 : l'image d'un Duel Vision (base64, sans en-tête). */
      duelAskImage: (image: string) => Promise<DuelSessionView>
      duelVisionSamples: () => Promise<PickedImageFile[]>
      duelAdvice: (model: DuelAdviceModel, effort: DuelAdviceEffort) => Promise<DuelAdvice>
      duelAutoVote: (model: DuelAdviceModel, effort: DuelAdviceEffort) => Promise<DuelSessionView>
      /** Étape 491 : version Microsoft Store. Absent dans les faux ponts des tests = version habituelle. */
      storeBuild?: boolean
      openStartupSettings: () => Promise<void>
      openStoreUpdates: () => Promise<void>
      duelAutoVoteStop: () => Promise<DuelSessionView | null>
      duelRunB: () => Promise<DuelSessionView>
      duelFollowUp: (message: string) => Promise<DuelSessionView>
      duelStop: () => Promise<void>
      duelVote: (outcome: DuelOutcome) => Promise<DuelSessionView>
      duelEnd: (force?: boolean) => Promise<DuelSummary>
      duelSeriesMove: () => Promise<DuelSessionView>
      duelClose: () => Promise<void>
      duelState: () => Promise<DuelSessionView | null>
      duelAudio: (side: DuelSide) => Promise<Uint8Array | null>
      duelDeleteModels: (models: string[]) => Promise<{ deleted: string[]; failed: { model: string; error: string }[] }>
      duelRankings: () => Promise<DuelRankingView[]>
      duelHistory: () => Promise<DuelHistoryEntry[]>
      duelHistoryDelete: (which: string[] | 'all') => Promise<DuelHistoryEntry[]>
      duelExportVotes: () => Promise<DuelExportResult>
      exportTestResults: () => Promise<TestResultsExportResult>
      machineGet: () => Promise<MachineView>
      machineConnect: (settings: RemoteMachineSettings) => Promise<MachineView>
      machineDisconnect: () => Promise<MachineView>
      onMachineChanged: (cb: (view: MachineView) => void) => () => void
      scheduledTasksList: () => Promise<ScheduledTasksView>
      scheduledTasksSave: (draft: TaskDraft) => Promise<ScheduledTasksView>
      scheduledTasksDelete: (id: string) => Promise<ScheduledTasksView>
      scheduledTasksRunNow: (id: string) => Promise<ScheduledTasksView>
      onScheduledTasksChanged: (cb: (view: ScheduledTasksView) => void) => () => void
      onOpenChatConversation: (cb: () => void) => () => void
      setShortcut: (kind: ShortcutKind, accelerator: string | null) => Promise<Profile | null>
      setShortcutRecording: (recording: boolean) => void
      getCircleFrame: () => Promise<string | null>
      circleDone: (points: Array<[number, number]>, viewport: { width: number; height: number }) => void
      circleCancel: () => void
      onShownImage: (cb: (image: ShownImage | null) => void) => () => void
      clearShownImage: () => void
      duelHistoryApp: (voteId: string, side: DuelSide) => Promise<string | null>
      duelHistoryCode: (voteId: string, side: DuelSide) => Promise<string | null>
      duelExport: (voteId?: string) => Promise<DuelExportResult>
      duelSideCode: (side: DuelSide) => Promise<string | null>
      duelRetry: () => Promise<DuelSessionView>
      duelSwapModel: (side: DuelSide) => Promise<DuelSessionView>
      duelWriteNow: (side: DuelSide) => Promise<DuelSessionView>
      duelSkip: () => Promise<DuelSessionView>
      duelNext: () => Promise<DuelSessionView>
      duelBatchStart: (prompts: string[]) => Promise<DuelSessionView>
      duelBatchOpen: (number: number) => Promise<DuelSessionView>
      duelBatchClose: () => Promise<DuelSessionView>
      onDuelChanged: (cb: (view: DuelSessionView | null) => void) => () => void
      setOptionsOpen: (open: boolean) => void
      setShownEmotion: (emotion: string) => void
      getWindowChrome: () => Promise<WindowChrome>
      getLaunchAtStartup: () => Promise<LaunchAtStartupStatus>
      setLaunchAtStartup: (enabled: boolean) => Promise<LaunchAtStartupStatus>
      getErrorReports: () => Promise<import('../shared/errorReports').ErrorReportsState>
      setErrorReports: (enabled: boolean) => Promise<import('../shared/errorReports').ErrorReportsState>
      getWidgetMode: () => Promise<WidgetMode>
      onWidgetMode: (cb: (mode: WidgetMode) => void) => () => void
      setChatWidgetHeight: (height: number | null) => void
      setChatWidgetKeepOpen: (keepOpen: boolean) => void
      armChatWidgetPointer: () => void
      openChatWidgetForDrop: () => void
      collapseChatWidget: () => void
      onMicTestLevel: (cb: (payload: MicTestLevelPayload) => void) => () => void
      onCaptureLevel: (cb: (level: number) => void) => () => void
      onMicTestDone: (cb: (payload: MicTestDonePayload) => void) => () => void
      onSoundCue: (cb: (cue: SoundCue) => void) => () => void
      getPhoneAccess: () => Promise<PhoneAccessStatus>
      setPhoneAccessEnabled: (enabled: boolean) => Promise<PhoneAccessStatus>
      createPhonePairing: () => Promise<PhonePairing>
      removePhoneDevice: (id: string) => Promise<PhoneAccessStatus>
      logoutPhoneAccess: () => Promise<PhoneAccessStatus>
      /** Ouvre dans le navigateur la page Tailscale à visiter (connexion ou autorisation), jamais une autre. */
      openPhoneAccessLink: () => Promise<void>
      onPhoneAccessChanged: (cb: (status: PhoneAccessStatus) => void) => () => void
      mcpList: () => Promise<McpServerView[]>
      mcpAdd: (pasted: string, name?: string) => Promise<McpServerView[]>
      mcpRemove: (id: string) => Promise<McpServerView[]>
      mcpSetEnabled: (id: string, enabled: boolean) => Promise<McpServerView[]>
      mcpSetToolEnabled: (id: string, tool: string, enabled: boolean) => Promise<McpServerView[]>
      mcpRestart: (id: string) => Promise<McpServerView[]>
      mcpCatalogAdd: (id: string) => Promise<McpServerView[]>
      mcpSignIn: (id: string) => Promise<McpServerView[]>
      mcpCancelSignIn: (id: string) => Promise<McpServerView[]>
      onMcpChanged: (cb: (servers: McpServerView[]) => void) => () => void
      onChatHistoryChanged: (cb: () => void) => () => void
      onChatBusy: (cb: (busy: boolean) => void) => () => void
      onStudioGalleryChanged?: (cb: () => void) => () => void
      onModelChoiceChanged?: (cb: () => void) => () => void
    }
  }
}
