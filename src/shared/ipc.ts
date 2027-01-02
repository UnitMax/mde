import type { SandboxAvailability, SandboxDecision, SandboxDiskUsage, SandboxExportResult, SandboxModelProvider, SandboxRef, SandboxRule, SandboxSettingsView, SandboxSettingsUpdate, SandboxState, SandboxSummary } from './sandbox'
import type { QuitSettings } from './quit'
import type { EarlierPlace, OpenCodeData, StoredData, StoredDraftSize } from './stored-data'
import type { ToolReviewerSettings, ToolReviewerSettingsUpdate, ToolReviewerTestRequest, ToolReviewerTestResult } from './tool-reviewer'
import type { InboxTerminalConfiguration, InboxTerminalSettings } from './inbox-terminal'
import type { TaskbarAttentionRequest } from './taskbar-attention'
import type { DesktopToast } from './desktop-toasts'
import type { ShortcutOverrides } from './shortcuts'
import type { BrowserAction, BrowserBounds, BrowserHistoryEntry, BrowserState } from './browser'
import type { LiveActivity } from './live'
import type { ThreadAskDecision, ThreadLinkCancel, ThreadMessageSettings, ThreadMessageSettingsUpdate, ThreadReadsRevoke } from './thread-links'
import type { AutomationEnabledRequest, AutomationIdRequest, AutomationSaveRequest, InboxAutomation } from './automations'
import type {
  AgentTerminalClaim,
  AgentTerminalDecision,
  AgentTerminalOpenRequest,
  AgentTerminalRefusal,
  MdeMcpStatus,
  MdeMcpTerminalSettings,
  MdeMcpTerminalSettingsUpdate,
} from './mde-mcp'
import type {
  Distro,
  GitTerminalInfoResponse,
  HostPlatform,
  HostTarget,
  NewTodoProject,
  NewTodoTask,
  PathCheckResult,
  PathResolution,
  WslDirectoryListing,
  TodoProject,
  TodoTask,
  SessionKind,
  FileReadResponse,
  ImageReadResponse,
  FileTreeListResponse,
  PtyDataChunk,
  PtyDirectoryUpdate,
  PtyExitInfo,
  PtySize,
  PtyStatus,
  InboxAddFolderRequest,
  InboxComposerState,
  InboxFolder,
  InboxFoldersState,
  InboxGitInfo,
  InboxGitInfoRequest,
  InboxFolderStatus,
  InboxRemoveFolderRequest,
  InboxRemoveRequest,
  InboxSetArchivedRequest,
  InboxSetPinnedRequest,
  InboxPreviewsRequest,
  InboxSetSnoozedRequest,
  InboxSetCustomTitleRequest,
  InboxSetReadRequest,
  InboxThread,
  InboxUpdateFolderRequest,
  InboxWorktreeEntry,
  InboxWorktreeRemoveRequest,
  InboxWorktreeRemoveResult,
  ChatConfigureRequest,
  ChatDiscardPendingRequest,
  ChatCreateRequest,
  ChatPermissionModeRequest,
  ChatEvent,
  ChatFormReplyRequest,
  InboxChangesResponse,
  InboxChangesRequest,
  InboxChangeDiffRequest,
  InboxChangeDiff,
  GitFetchRequest,
  GitRootRequest,
  GitGraphRequest,
  InboxGitGraph,
  GitCommitRequest,
  GitCommitDiffRequest,
  InboxGitCommitDetails,
  InboxGitFetchResult,
  ChatMessagesPage,
  ChatMessagesRequest,
  ChatSearchRequest,
  ChatFileEntry,
  ChatFilesRequest,
  ChatFilesCheckRequest,
  ChatSearchResponse,
  ChatMcpRequest,
  ChatSavedPermissions,
  ChatSavedPermissionsRequest,
  ChatSavedPermissionRemoveRequest,
  ChatMcpSetRequest,
  ChatMcpState,
  ChatUsageHistory,
  ChatUsageHistoryRequest,
  ChatUsageRequest,
  ChatUsageState,
  ChatOptions,
  ChatOptionsRequest,
  ChatPermissionReplyRequest,
  ChatRequests,
  ChatRevert,
  ChatForkRequest,
  ChatForkResult,
  ChatRevertRequest,
  ChatPendingMessage,
  ChatSendRequest,
  ChatSetDeliveryRequest,
  ChatSideAskRequest,
  ChatSideRequest,
  ChatSideTurn,
  ChatSuggestRequest,
  ChatSuggestion,
  ChatGoal,
  ChatGoalRequest,
  ChatSubagentRequest,
  ChatThreadRequest,
  ChatBackgroundState,
  ChatDraft,
  ChatDraftRequest,
  ChatDraftKey,
  ChatDraftList
} from './types'
import type {
  OpenCodeConfigPreview,
  OpenCodeConfigPreviewRequest,
  OpenCodeConfigRequest,
  OpenCodeConfigSaveRequest,
  OpenCodeConfigSnapshot
} from './opencode-config'
import type {
  TerminalReadAnswer,
  TerminalReadRequest,
  TerminalReferenceCreated,
  TerminalReferenceCreateRequest
} from './terminal-references'
import type { WindowSetting, WindowSettings } from './window-settings'

export interface WorkspaceData {
  todoProjects: TodoProject[]
  todoTasks: TodoTask[]
}

/**
 * Every channel name lives here exactly once. Main registers handlers from
 * `IpcChannels`, preload invokes from `IpcChannels`; a typo cannot compile.
 */
export const IpcChannels = {
  workspaceList: 'workspace:list',

  todoProjectsCreate: 'todo-projects:create',
  todoProjectsUpdate: 'todo-projects:update',
  todoProjectsRemove: 'todo-projects:remove',

  todoTasksCreate: 'todo-tasks:create',
  todoTasksUpdate: 'todo-tasks:update',
  todoTasksMove: 'todo-tasks:move',
  todoTasksRemove: 'todo-tasks:remove',



  ptyEnsure: 'pty:ensure',
  ptyConfigureInbox: 'pty:configure-inbox',
  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',
  ptyPalette: 'pty:palette',
  ptyRestart: 'pty:restart',
  ptyDispose: 'pty:dispose',
  ptyStatuses: 'pty:statuses',
  ptyDirectories: 'pty:directories',
  ptyDropFiles: 'pty:drop-files',
  ptyStartInFolder: 'pty:start-in-folder',

  clipboardWriteText: 'clipboard:write-text',
  clipboardWriteImage: 'clipboard:write-image',
  clipboardPaste: 'clipboard:paste',

  wslAvailable: 'wsl:available',
  wslDistros: 'wsl:distros',
  wslResourcesWatch: 'wsl:resources-watch',

  pathBrowse: 'path:browse',
  pathResolve: 'path:resolve',
  pathValidate: 'path:validate',
  pathListWslDirectories: 'path:list-wsl-directories',
  pathRevealTerminal: 'path:reveal-terminal',
  pathOpenTerminalInVsCode: 'path:open-terminal-in-vscode',
  pathRevealInbox: 'path:reveal-inbox',
  pathOpenInboxInVsCode: 'path:open-inbox-in-vscode',
  pathRevealTreeFolder: 'path:reveal-tree-folder',

  gitTerminalInfo: 'git:terminal-info',
  gitGraph: 'git:graph',
  gitCommit: 'git:commit',
  gitFetch: 'git:fetch',
  gitChanges: 'git:changes',
  gitChangeDiff: 'git:change-diff',
  gitCommitDiff: 'git:commit-diff',

  filesList: 'files:list',
  filesRead: 'files:read',
  filesImage: 'files:image',

  inboxList: 'inbox:list',
  inboxSetRead: 'inbox:set-read',
  inboxSetArchived: 'inbox:set-archived',
  inboxSetPinned: 'inbox:set-pinned',
  inboxPreviews: 'inbox:previews',
  inboxSetSnoozed: 'inbox:set-snoozed',
  inboxSetCustomTitle: 'inbox:set-custom-title',
  inboxRemove: 'inbox:remove',
  inboxFolders: 'inbox:folders',
  inboxFoldersAdd: 'inbox:folders-add',
  inboxFoldersRemove: 'inbox:folders-remove',
  inboxFoldersUpdate: 'inbox:folders-update',
  inboxComposerSet: 'inbox:composer-set',
  inboxGitInfo: 'inbox:git-info',
  inboxFolderStatus: 'inbox:folder-status',
  inboxWorktrees: 'inbox:worktrees',
  inboxWorktreeRemove: 'inbox:worktree-remove',

  chatConfigure: 'chat:configure',
  chatOptions: 'chat:options',
  chatCreate: 'chat:create',
  inboxChanges: 'inbox:changes',
  inboxChangeDiff: 'inbox:change-diff',
  chatMessages: 'chat:messages',
  chatSearch: 'chat:search',
  chatFiles: 'chat:files',
  chatFilesCheck: 'chat:files-check',
  chatSend: 'chat:send',
  chatDiscardPending: 'chat:discard-pending',
  chatSetDelivery: 'chat:set-delivery',
  chatSideAsk: 'chat:side-ask',
  chatSideStop: 'chat:side-stop',
  chatSideTurns: 'chat:side-turns',
  chatSideDelete: 'chat:side-delete',
  chatSuggest: 'chat:suggest',
  chatMcp: 'chat:mcp',
  chatMcpSet: 'chat:mcp-set',
  chatUsage: 'chat:usage',
  chatUsageHistory: 'chat:usage-history',
  chatDraft: 'chat:draft',
  chatImage: 'chat:image',
  chatDrafts: 'chat:drafts',
  chatInterrupt: 'chat:interrupt',
  chatCompact: 'chat:compact',
  chatGoal: 'chat:goal',
  chatGoalSet: 'chat:goal-set',
  chatBackground: 'chat:background',
  chatBackgroundStop: 'chat:background-stop',
  chatRedo: 'chat:redo',
  chatRevert: 'chat:revert',
  chatFork: 'chat:fork',
  chatPermissionMode: 'chat:permission-mode',
  chatRegenerateTitle: 'chat:regenerate-title',
  chatRequests: 'chat:requests',
  chatPermissionReply: 'chat:permission-reply',
  chatSavedPermissions: 'chat:saved-permissions',
  chatSavedPermissionRemove: 'chat:saved-permission-remove',
  chatFormReply: 'chat:form-reply',
  chatSubscribe: 'chat:subscribe',
  chatUnsubscribe: 'chat:unsubscribe',
  chatWatchSubagent: 'chat:watch-subagent',
  chatUnwatchSubagent: 'chat:unwatch-subagent',
  chatStopSubagent: 'chat:stop-subagent',

  opencodeConfigRead: 'opencode-config:read',
  opencodeConfigPreview: 'opencode-config:preview',
  opencodeConfigSave: 'opencode-config:save',
  automationsList: 'automations:list',
  automationsSave: 'automations:save',
  automationsRemove: 'automations:remove',
  automationsSetEnabled: 'automations:set-enabled',
  automationsRun: 'automations:run',
  mdeMcpStatus: 'mde-mcp:status',
  mdeMcpInstall: 'mde-mcp:install',
  mdeMcpRemove: 'mde-mcp:remove',
  mdeMcpTerminalSettings: 'mde-mcp:terminal-settings',
  mdeMcpSetTerminalSettings: 'mde-mcp:set-terminal-settings',
  mdeMcpThreadSettings: 'mde-mcp:thread-settings',
  mdeMcpSetThreadSettings: 'mde-mcp:set-thread-settings',
  mdeMcpRevokeThreadReads: 'mde-mcp:revoke-thread-reads',
  chatDecideThreadAsk: 'chat:decide-thread-ask',
  chatCancelThreadLink: 'chat:cancel-thread-link',
  quitSettings: 'quit:settings',
  quitSettingsSave: 'quit:save',
  storedData: 'stored-data:read',
  storedDrafts: 'stored-data:drafts',
  storedOpenCode: 'stored-data:opencode',
  storedReveal: 'stored-data:reveal',
  storedOpenCodeReveal: 'stored-data:reveal-opencode',
  storedSideChatsClear: 'stored-data:clear-side-chats',
  storedDamagedRemove: 'stored-data:remove-damaged',
  storedEarlierRemove: 'stored-data:remove-earlier',
  toolReviewerSettings: 'tool-reviewer:settings',
  toolReviewerSave: 'tool-reviewer:save',
  toolReviewerTest: 'tool-reviewer:test',
  sandboxSettings: 'sandbox:settings',
  sandboxSave: 'sandbox:save',
  sandboxAvailability: 'sandbox:availability',
  sandboxState: 'sandbox:state',
  sandboxDecide: 'sandbox:decide',
  sandboxSetRules: 'sandbox:set-rules',
  sandboxSetDirectModel: 'sandbox:set-direct-model',
  sandboxExport: 'sandbox:export',
  sandboxStop: 'sandbox:stop',
  sandboxList: 'sandbox:list',
  sandboxDiskUsage: 'sandbox:disk-usage',
  sandboxModels: 'sandbox:models',
  sandboxUpdateModels: 'sandbox:update-models',
  sandboxStart: 'sandbox:start',
  sandboxRemove: 'sandbox:remove',
  agentTerminalClaim: 'agent-terminal:claim',
  agentTerminalRefuse: 'agent-terminal:refuse',
  agentTerminalDecide: 'agent-terminal:decide',
  terminalReferenceCreate: 'terminal-reference:create',
  terminalReferenceResolve: 'terminal-reference:resolve',
  terminalReferenceForget: 'terminal-reference:forget',
  terminalReadAnswer: 'terminal-read:answer',

  windowChromeSet: 'window-chrome:set',
  attentionUpdate: 'attention:update',
  attentionBeep: 'attention:beep',
  /** Whether toasts can go on the desktop here, and whether the window is the one in use now. */
  desktopToastsState: 'desktop-toasts:state',
  /** The toasts to show on the desktop now, all of them; an empty list takes them away. */
  desktopToastsUpdate: 'desktop-toasts:update',
  terminalKeyActive: 'terminal-key:active',
  /** The Inbox is on screen (or no longer is), so F9 should put the keyboard in its message box. */
  inboxComposerKeyActive: 'inbox-composer-key:active',
  /** The renderer is ready, so F6, F7 and F8 should open its sections. */
  todoKeyActive: 'todo-key:active',
  /** The live view was opened or closed. */
  liveWatch: 'live:watch',
  fileViewerOpen: 'file-viewer:open',
  shortcutsSet: 'shortcuts:set',
  windowSettingsSave: 'window-settings:save',
  shortcutsRecording: 'shortcuts:recording',

  browserState: 'browser:state',
  browserSetEnabled: 'browser:set-enabled',
  browserSetWebRTC: 'browser:set-webrtc',
  browserOpen: 'browser:open',
  browserNewTab: 'browser:new-tab',
  browserNavigate: 'browser:navigate',
  browserAction: 'browser:action',
  browserSelect: 'browser:select',
  browserClose: 'browser:close',
  browserBounds: 'browser:bounds',
  browserAllowHost: 'browser:allow-host',
  browserRemoveHost: 'browser:remove-host',
  browserClearData: 'browser:clear-data',
  browserHistory: 'browser:history',

  voiceModel: 'voice:model',
  voiceGpuStatus: 'voice:gpu-status',
  voiceDevices: 'voice:devices',
  voiceStart: 'voice:start',
  voiceLevel: 'voice:level',
  voiceStop: 'voice:stop',
  voiceCancel: 'voice:cancel',
  appInfo: 'app:info',
  platformInfo: 'platform:info'
} as const

/** Main -> renderer pushes. */
export const IpcEvents = {
  voiceInterrupted: 'voice:interrupted',
  ptyData: 'pty:data',
  ptyExit: 'pty:exit',
  ptyDirectory: 'pty:directory',
  inboxChanged: 'inbox:changed',
  /** The projects changed outside the window (an agent added one through the MDE MCP); read them again. */
  inboxFoldersChanged: 'inbox:folders-changed',
  chatEvent: 'chat:event',
  /** An agent began or ended a tool call, while the live view is open. */
  liveActivity: 'live:activity',
  /** A sandbox's network log, questions or status changed. */
  sandboxChanged: 'sandbox:changed',
  /** The automations changed: one was saved, removed, paused, or ran. Carries all of them. */
  automationsChanged: 'automations:changed',
  terminalKeyToggle: 'terminal-key:toggle',
  /** The window became the one in use, or stopped being it (another window, minimized). Carries which. */
  windowFocusChanged: 'window:focus-changed',
  /** A toast on the desktop was clicked: go where it leads. Carries its id. */
  desktopToastOpened: 'desktop-toast:opened',
  /** A toast on the desktop was dismissed or ran out of time. Carries its id. */
  desktopToastDismissed: 'desktop-toast:dismissed',
  /** A button on a desktop toast was pressed. Carries the toast's id and the button's. */
  desktopToastAnswered: 'desktop-toast:answered',
  /** F9 was pressed while the Inbox is on screen: put the keyboard in the message box. */
  inboxComposerFocus: 'inbox-composer:focus',
  inboxSidebarToggle: 'inbox-sidebar:toggle',
  /** F7 or F8 was pressed: open To Do or the Inbox. Carries the section. */
  todoKeyToggle: 'todo-key:toggle',
  /** Ctrl+W (Cmd+W) was pressed while a file viewer is open: close it. */
  fileViewerClose: 'file-viewer:close',
  /** An agent asked, through the MDE MCP, for a new pane in the Inbox terminal. */
  agentTerminalOpen: 'agent-terminal:open',
  /** An agent reads, through the MDE MCP, a pane of the Inbox terminal the person put into a message. */
  terminalRead: 'terminal-read:request',
  /** A reading of WSL's CPU and memory, while the meter is shown. */
  wslResources: 'wsl:resources',
  /** The MDE browser changed: a tab opened, loaded, was refused a host, or closed. Carries all of it. */
  browserChanged: 'browser:changed',
} as const

export interface DesktopToastsAvailability {
  /** Toasts can go on the desktop on this platform (Windows). */
  available: boolean
  /** The MDE window is the one in use. */
  focused: boolean
}

export interface DesktopToastsUpdate {
  toasts: DesktopToast[]
}

export interface PlatformInfo {
  platform: HostPlatform
  isWindows: boolean
}

/**
 * CPU and memory of WSL. All WSL 2 distros share one virtual machine, so the numbers are for WSL
 * as a whole. Loads are from 0 to 1, sizes are in bytes.
 */
export type WslResourceSample =
  /** Not Windows, so there is no WSL. */
  | { state: 'unavailable' }
  /** No WSL 2 distro is running. */
  | { state: 'stopped' }
  | {
      state: 'running'
      /** The distro the numbers were read in. */
      distro: string
      /** Null for the first reading: a load is the difference between two readings. */
      cpu: number | null
      /** The load of each logical processor; empty for the first reading. */
      cores: number[]
      coreCount: number
      memoryTotal: number
      /** Total minus available, so caches that can be given back do not count as used. */
      memoryUsed: number
      swapTotal: number
      swapUsed: number
    }

export interface AppInfo {
  name: string
  fullName: string
  version: string
}

export interface ResolvePathRequest {
  kind: SessionKind
  distro?: string
  /** Raw path as it came out of the picker or the text field. */
  rawPath: string
}

export interface ValidatePathRequest {
  kind: SessionKind
  distro?: string
  path: string
}

export interface ListWslDirectoriesRequest {
  distro: string
  /** An absolute Linux path in the distro. Omitted: the distro user's home directory. */
  path?: string
  /** Include folders whose names start with a dot. */
  hidden?: boolean
}

/** A live terminal root; directory is an expected value, never renderer-granted authority. */
export interface GitTerminalInfoRequest {
  terminalId: string
}

/** A folder of the Files tree: an Inbox thread's or project's ID, never a path of the renderer's own. */
export interface FilesListRequest {
  sessionId: string
  /** Directory relative to the root, '/'-separated; '' lists the root. */
  path: string
}

export interface FilesReadRequest {
  sessionId: string
  /** File relative to the root, '/'-separated. */
  path: string
}

export type FilesImageRequest = FilesReadRequest

/**
 * A picture of a conversation, in full: a file in an unsent draft, one the person sent with a message (`index`: its
 * place among the message's files), or one a tool gave the agent (`index`: its place in the tool's output).
 * `sessionId` names a subagent's conversation inside the thread.
 */
export type ChatImageRequest =
  | { kind: 'draft'; key: ChatDraftKey; attachmentId: string }
  | { kind: 'message'; threadId: string; sessionId?: string; messageId: string; index: number }
  | { kind: 'tool'; threadId: string; sessionId?: string; messageId: string; partId: string; index: number }

export interface EnsurePtyRequest {
  /** Runtime terminal identity, unique even when panes share a session. */
  terminalId: string
  /** The Inbox terminal's reserved identity, resolved by the main process. */
  sessionId: string
  size: PtySize
  palette: TerminalPalette
}

export type RestartPtyRequest = EnsurePtyRequest

/**
 * A pane of the Inbox terminal about to be created and the folder of the
 * Files tree its shell should start in: the tree's root and the folder relative to it, as for a listing.
 */
export interface StartTerminalInFolderRequest {
  terminalId: string
  sessionId: string
  folder: FilesListRequest
}

export interface TerminalPalette {
  foreground: string
  background: string
}

export interface ResizePtyRequest {
  terminalId: string
  size: PtySize
}

export interface WritePtyRequest {
  terminalId: string
  data: string
}

export type TerminalDropMode = 'shell' | 'tui'

export type TerminalDropRejectionCode =
  | 'path-unresolved'
  | 'invalid-path'
  | 'wrong-distro'
  | 'translation-failed'
  | 'inaccessible'
  | 'wsl-unavailable'
  | 'terminal-unavailable'

/** A file descriptor safe to send from preload to the main process. */
export interface DropPtyFile {
  name: string
  nativePath?: string
  fileUri?: string
}

/** A tree entry relative to its verified file root. */
export type FileTreeDropEntry = { sessionId: string; path: string }

/** Files resolved by preload from a renderer file drop. */
export interface DropPtyFilesRequest {
  terminalId: string
  files: DropPtyFile[]
  treeEntry?: FileTreeDropEntry
  mode: TerminalDropMode
}

export interface PtyDropRejection {
  name: string
  code: TerminalDropRejectionCode
  distro?: string
}

/** Result returned after the main process validates and formats a file drop. */
export interface PtyDropResult {
  /** One insertion per agent-TUI file, or one combined shell insertion. */
  insertions: string[]
  acceptedCount: number
  rejections: PtyDropRejection[]
  /**
   * How many paths were inserted shell-quoted despite TUI mode, because raw
   * text would have been live if a shell was what read it.
   */
  quotedForSafety?: number
}

/** Renderer-facing request; raw File objects never cross into the main process. */
export interface RendererDropPtyFilesRequest {
  terminalId: string
  files: File[]
  treeEntry?: FileTreeDropEntry
  /** File URLs supplied by the browser when Electron cannot resolve a File path. */
  uriList?: string[]
  mode: TerminalDropMode
}

export interface UpdatePtyPaletteRequest {
  terminalId: string
  palette: TerminalPalette
}

/** Hex colors for the native window buttons, so they match the theme. */
export interface WindowChromeColors {
  color: string
  symbolColor: string
}

export interface UpdateTodoProjectRequest {
  id: string
  patch: Partial<Pick<TodoProject, 'name'>>
}

export interface UpdateTodoTaskRequest {
  id: string
  /** `null` takes the thread or draft off the task. */
  patch: Partial<Pick<TodoTask, 'title' | 'description' | 'columnId'>> & { threadId?: string | null; draftId?: string | null }
}

export interface MoveTodoTaskRequest {
  id: string
  columnId: string
  /** Task to insert before in the destination column; null appends. */
  beforeId: string | null
}

/**
 * The complete surface exposed over `contextBridge`. Implemented in preload,
 * consumed in the renderer, and mirrored by the main-process handlers.
 */
export interface RendererApi {
  windowSettings: {
    /** All of them, as they were when the page was loaded. */
    initial: WindowSettings
    /** Keeps a changed one; null takes it back to never saved. */
    save(setting: WindowSetting, value: string | null): Promise<void>
  }
  voice: import('./voice').VoiceApi
  clipboard: {
    writeText(text: string): Promise<void>
    /** Puts a picture on the clipboard: PNG bytes, which the main process checks before decoding. */
    writeImage(png: Uint8Array): Promise<void>
    /**
     * Pastes the system clipboard into the focused field, as Ctrl/Cmd+V would. The page never
     * reads the clipboard itself; the content arrives as an ordinary paste event.
     */
    paste(): Promise<void>
  }
  app: {
    info(): Promise<AppInfo>
  }
  platform: {
    info(): Promise<PlatformInfo>
  }
  todoProjects: {
    create(input: NewTodoProject): Promise<TodoProject>
    update(req: UpdateTodoProjectRequest): Promise<TodoProject | null>
    remove(id: string): Promise<void>
  }
  todoTasks: {
    create(input: NewTodoTask): Promise<TodoTask>
    update(req: UpdateTodoTaskRequest): Promise<TodoTask | null>
    move(req: MoveTodoTaskRequest): Promise<TodoTask[] | null>
    remove(id: string): Promise<void>
  }
  workspace: {
    list(): Promise<WorkspaceData>
  }
  pty: {
    configureInbox(req: InboxTerminalSettings): Promise<InboxTerminalConfiguration>
    ensure(req: EnsurePtyRequest): Promise<PtyStatus>
    write(req: WritePtyRequest): Promise<void>
    resize(req: ResizePtyRequest): Promise<void>
    setPalette(req: UpdatePtyPaletteRequest): Promise<void>
    restart(req: RestartPtyRequest): Promise<PtyStatus>
    dispose(terminalId: string): Promise<void>
    statuses(): Promise<Record<string, PtyStatus>>
    directories(): Promise<Record<string, string>>
    dropFiles(req: RendererDropPtyFilesRequest): Promise<PtyDropResult>
    /** Makes a terminal that has not started yet open its shell in a folder of the Files tree. */
    startInFolder(req: StartTerminalInFolderRequest): Promise<void>
    onData(listener: (chunk: PtyDataChunk) => void): () => void
    onDirectory(listener: (update: PtyDirectoryUpdate) => void): () => void
    onExit(listener: (info: PtyExitInfo) => void): () => void
  }
  wsl: {
    available(): Promise<boolean>
    distros(): Promise<Distro[]>
    /** Starts or stops the readings behind the meter. */
    watchResources(enabled: boolean): Promise<void>
    onResources(listener: (sample: WslResourceSample) => void): () => void
  }
  paths: {
    browse(): Promise<string | null>
    resolve(req: ResolvePathRequest): Promise<PathResolution>
    validate(req: ValidatePathRequest): Promise<PathCheckResult>
    listWslDirectories(req: ListWslDirectoriesRequest): Promise<WslDirectoryListing>
    revealTerminal(terminalId: string): Promise<void>
    openTerminalInVsCode(terminalId: string): Promise<void>
    /** Opens the folder of an Inbox thread (`ses_…`) or project (`fld_…`) in the file manager. */
    revealInbox(id: string): Promise<void>
    /** Opens the folder of an Inbox thread or project in Windows VS Code; WSL folders on Windows only. */
    openInboxInVsCode(id: string): Promise<void>
    /** Opens a folder of the Files tree in the file manager; `path` is relative to the tree's root ('' for the root). */
    revealTreeFolder(req: FilesListRequest): Promise<void>
  }
  git: {
    terminalInfo(req: GitTerminalInfoRequest): Promise<GitTerminalInfoResponse | null>
    /** The commit graph of a thread's or a terminal's checkout. */
    graph(req: GitGraphRequest): Promise<InboxGitGraph>
    commit(req: GitCommitRequest): Promise<InboxGitCommitDetails>
    /** Fetches every remote of the checkout: the one Git call that may use the network. */
    fetch(req: GitFetchRequest): Promise<InboxGitFetchResult>
    /** The uncommitted changes of the checkout, with the file list. */
    changes(req: GitRootRequest): Promise<InboxChangesResponse>
    /** One uncommitted file's diff; the path must still be in the checkout's Git status. */
    changeDiff(req: GitRootRequest & { path: string }): Promise<InboxChangeDiff>
    /** One file's change in a commit, against its first parent. */
    commitDiff(req: GitCommitDiffRequest): Promise<InboxChangeDiff>
  }
  files: {
    list(req: FilesListRequest): Promise<FileTreeListResponse>
    read(req: FilesReadRequest): Promise<FileReadResponse>
    /** A picture in the folder, checked to be one MDE shows; at most 20 MiB. */
    image(req: FilesImageRequest): Promise<ImageReadResponse>
  }
  inbox: {
    changes(req: InboxChangesRequest): Promise<InboxChangesResponse>
    changeDiff(req: InboxChangeDiffRequest): Promise<InboxChangeDiff>
    list(): Promise<InboxThread[]>
    setRead(req: InboxSetReadRequest): Promise<InboxThread | null>
    setArchived(req: InboxSetArchivedRequest): Promise<InboxThread | null>
    setPinned(req: InboxSetPinnedRequest): Promise<InboxThread | null>
    /**
     * Says whether the preview line is on. On, the previews of the threads that have none yet are read in the
     * background and arrive through `onChanged`; off, every stored preview is deleted and no more are read.
     */
    previews(req: InboxPreviewsRequest): Promise<void>
    setSnoozed(req: InboxSetSnoozedRequest): Promise<InboxThread | null>
    setCustomTitle(req: InboxSetCustomTitleRequest): Promise<InboxThread | null>
    remove(req: InboxRemoveRequest): Promise<void>
    onChanged(listener: (thread: InboxThread) => void): () => void
    folders(): Promise<InboxFoldersState>
    onFoldersChanged(listener: () => void): () => void
    addFolder(req: InboxAddFolderRequest): Promise<InboxFolder>
    updateFolder(req: InboxUpdateFolderRequest): Promise<InboxFolder>
    removeFolder(req: InboxRemoveFolderRequest): Promise<void>
    setComposer(req: InboxComposerState): Promise<InboxComposerState>
    gitInfo(req: InboxGitInfoRequest): Promise<InboxGitInfo>
    folderStatus(req: InboxGitInfoRequest): Promise<InboxFolderStatus>
    worktrees(): Promise<InboxWorktreeEntry[]>
    removeWorktree(req: InboxWorktreeRemoveRequest): Promise<InboxWorktreeRemoveResult>
  }
  chat: {
    stopBackgroundTask(req: ChatThreadRequest & { taskId: string }): Promise<void>
    backgroundTasks(req: ChatThreadRequest): Promise<ChatBackgroundState>
    draft(req: ChatDraftRequest): Promise<ChatDraft>
    /** A picture of a draft or of the conversation, in full; checked like `files.image`. */
    image(req: ChatImageRequest): Promise<ImageReadResponse>
    /** The new-thread drafts that have something in them, most recently changed first, and the threads with an unsent message. */
    drafts(): Promise<ChatDraftList>
    configure(req: ChatConfigureRequest): Promise<void>
    options(req: ChatOptionsRequest): Promise<ChatOptions>
    create(req: ChatCreateRequest): Promise<InboxThread>
    messages(req: ChatMessagesRequest): Promise<ChatMessagesPage>
    /**
     * Looks for text in the messages of every thread. The threads are read in the background, newest first, and kept in
     * memory; the answer has what is read so far, so asking again while `indexed` is below `total` finds more.
     */
    search(req: ChatSearchRequest): Promise<ChatSearchResponse>
    /** The files and folders the `@` picker offers for what was typed. */
    files(req: ChatFilesRequest): Promise<ChatFileEntry[]>
    /** Which of the `@` paths a message writes are in the project, so they can be marked as mentions. */
    checkFiles(req: ChatFilesCheckRequest): Promise<ChatFileEntry[]>
    /**
     * Sends a message. When the agent was busy, OpenCode holds it instead of showing it in the conversation;
     * the answer is that held message, or null when OpenCode's answer could not be read.
     */
    send(req: ChatSendRequest): Promise<ChatPendingMessage | null>
    /** Takes back a message OpenCode still holds for the agent. One it has already delivered stays. */
    discardPending(req: ChatDiscardPendingRequest): Promise<void>
    /** Changes a held message between steering (read at the agent's next step) and queued (sent when it is done). */
    setDelivery(req: ChatSetDeliveryRequest): Promise<void>
    /**
     * Asks a question in a side chat of a thread (`/btw`). The answer comes from the conversation as it stands and what
     * was said in the side chat before, and is not added to the conversation; the agent is neither interrupted nor told.
     * Null when it was stopped.
     */
    askSideChat(req: ChatSideAskRequest): Promise<ChatSideTurn | null>
    /** Stops the answer a side chat is waiting for. */
    stopSideChat(req: ChatSideRequest): Promise<void>
    /** The answered questions of a thread's side chats, oldest first. */
    sideTurns(req: ChatThreadRequest): Promise<ChatSideTurn[]>
    /** Deletes a side chat. */
    deleteSideChat(req: ChatSideRequest): Promise<void>
    /** Guesses the message the person would most likely send next in a thread; nothing is added to the conversation. */
    suggest(req: ChatSuggestRequest): Promise<ChatSuggestion>
    /** The MCP servers OpenCode has for a folder or thread, with how each stands. Never cached. */
    mcp(req: ChatMcpRequest): Promise<ChatMcpState>
    /** Connects or disconnects one MCP server for the running OpenCode; its configuration is not changed. */
    setMcp(req: ChatMcpSetRequest): Promise<void>
    /** OpenCode's usage overview (tokens, cost, activity, models, tools) from the service a folder's threads run in. */
    usage(req: ChatUsageRequest): Promise<ChatUsageState>
    /** The same, for each of a few spans of time: what the overview's graph splits by model. */
    usageHistory(req: ChatUsageHistoryRequest): Promise<ChatUsageHistory>
    interrupt(req: ChatThreadRequest): Promise<void>
    /**
     * Summarizes the conversation to free up context. OpenCode does it in the background and writes the
     * result into the conversation; a request while the agent is busy waits for it to finish.
     */
    compact(req: ChatThreadRequest): Promise<void>
    /** The goal OpenCode keeps for a thread (`/goal`), or null when it has none. */
    goal(req: ChatThreadRequest): Promise<ChatGoal | null>
    /**
     * Sets a thread's goal, or pauses, resumes or clears it. OpenCode refuses what makes no sense (pausing a
     * goal that is not active) with a reason, which comes back as the rejection.
     */
    setGoal(req: ChatGoalRequest): Promise<void>
    redo(req: ChatThreadRequest): Promise<void>
    revert(req: ChatRevertRequest): Promise<ChatRevert>
    fork(req: ChatForkRequest): Promise<ChatForkResult>
    /**
     * Gives a thread another permission mode. OpenCode keeps the mode's rules with the session and reads them at every
     * check, so a working agent follows them from its next step. Answers the thread as recorded with its new mode.
     */
    setPermissionMode(req: ChatPermissionModeRequest): Promise<InboxThread>
    regenerateTitle(req: ChatThreadRequest): Promise<void>
    requests(req: ChatThreadRequest): Promise<ChatRequests>
    replyPermission(req: ChatPermissionReplyRequest): Promise<void>
    /** The "Always allow" approvals OpenCode saved for the project the thread works in. */
    savedPermissions(req: ChatSavedPermissionsRequest): Promise<ChatSavedPermissions>
    /** Forgets one of them, so OpenCode asks again. */
    removeSavedPermission(req: ChatSavedPermissionRemoveRequest): Promise<void>
    replyForm(req: ChatFormReplyRequest): Promise<void>
    /** Answers what a thread's agent asked about another thread: to read it, or to send it a message. */
    decideThreadAsk(req: ThreadAskDecision): Promise<void>
    /** Takes back a message that waits for a thread, or a thread's wish to be told about another. */
    cancelThreadLink(req: ThreadLinkCancel): Promise<void>
    subscribe(req: ChatThreadRequest): Promise<void>
    unsubscribe(req: ChatThreadRequest): Promise<void>
    /** Passes on the changes of a subagent of the thread, open in a subagent view; refused for any other session. */
    watchSubagent(req: ChatSubagentRequest): Promise<void>
    unwatchSubagent(req: ChatSubagentRequest): Promise<void>
    /** Stops a subagent of the thread, which goes on without it; refused for any other session. */
    stopSubagent(req: ChatSubagentRequest): Promise<void>
    onEvent(listener: (event: ChatEvent) => void): () => void
  }
  /** OpenCode's own global configuration file. The renderer names a target (this computer or a WSL distro), never a path. */
  opencodeConfig: {
    /** The file as the editor sees it. A file that cannot be parsed comes back with `parseError` and an empty draft. */
    read(req: OpenCodeConfigRequest): Promise<OpenCodeConfigSnapshot>
    /** The text the file would have with the draft applied, secret-looking values hidden. Writes nothing. */
    preview(req: OpenCodeConfigPreviewRequest): Promise<OpenCodeConfigPreview>
    /**
     * Applies the draft to the file, changing only what the editor manages. Refused when the file is no longer
     * the one the revision came from. Returns the file as it is afterwards.
     */
    save(req: OpenCodeConfigSaveRequest): Promise<OpenCodeConfigSnapshot>
  }
  /**
   * The Inbox automations: prompts that start a new thread on a schedule. The main process keeps them and runs
   * them; the window only lists and edits them.
   */
  automations: {
    list(): Promise<InboxAutomation[]>
    /** Makes an automation (no `id`) or changes one. */
    save(req: AutomationSaveRequest): Promise<InboxAutomation>
    remove(req: AutomationIdRequest): Promise<void>
    setEnabled(req: AutomationEnabledRequest): Promise<InboxAutomation | null>
    /** Starts a thread now and leaves the schedule as it is. */
    run(req: AutomationIdRequest): Promise<InboxAutomation | null>
    onChanged(listener: (automations: InboxAutomation[]) => void): () => void
  }
  /**
   * The MDE MCP in OpenCode's configuration for a target: whether it is there and starts this copy of MDE, and
   * adding or removing it. Only `mcp.servers.mde` is written; the command is worked out in the main process.
   */
  mdeMcp: {
    status(req: OpenCodeConfigRequest): Promise<MdeMcpStatus>
    install(req: OpenCodeConfigRequest): Promise<MdeMcpStatus>
    remove(req: OpenCodeConfigRequest): Promise<MdeMcpStatus>
    /** Whether commands agents ask to run in a terminal they open run at once or wait for approval. */
    terminalSettings(): Promise<MdeMcpTerminalSettings>
    setTerminalSettings(req: MdeMcpTerminalSettingsUpdate): Promise<MdeMcpTerminalSettings>
    /** What agents may do with other threads. */
    threadSettings(): Promise<ThreadMessageSettings>
    setThreadSettings(req: ThreadMessageSettingsUpdate): Promise<ThreadMessageSettings>
    revokeThreadReads(req: ThreadReadsRevoke): Promise<void>
  }
  /** What is kept on this computer, for its page in Settings, and the ways to remove it that are not elsewhere. */
  storedData: {
    read(): Promise<StoredData>
    /** The unsent messages with the room they take, the largest first. */
    drafts(): Promise<StoredDraftSize[]>
    /** OpenCode's data folder in each place the Inbox uses it. Nothing is started to measure it. */
    openCode(): Promise<OpenCodeData[]>
    /** Shows MDE's data folder in the file manager. */
    reveal(): Promise<void>
    revealOpenCode(target: HostTarget): Promise<void>
    clearSideChats(): Promise<void>
    removeDamaged(req: { name: string }): Promise<void>
    removeEarlier(req: { place: EarlierPlace }): Promise<void>
  }
  /** What quitting MDE does with OpenCode's background service. Only macOS asks. */
  quit: {
    settings(): Promise<QuitSettings>
    save(req: QuitSettings): Promise<QuitSettings>
  }
  /**
   * The tool reviewer of the "Auto (reviewed)" permission mode: its endpoint, model and key (kept encrypted in
   * main; only whether one is saved comes back), and a test that asks it about a harmless sample.
   */
  toolReviewer: {
    settings(): Promise<ToolReviewerSettings>
    save(req: ToolReviewerSettingsUpdate): Promise<ToolReviewerSettings>
    test(req: ToolReviewerTestRequest): Promise<ToolReviewerTestResult>
  }
  /**
   * Sandbox threads: the settings (keys stay in main), whether a project's host can run one, every sandbox for the
   * overview, and per sandbox (named through a thread in it, or by ID) its network log and questions, the answers
   * to them, its own rules, bringing its work back, starting, stopping and removing it.
   */
  sandbox: {
    settings(): Promise<SandboxSettingsView>
    save(req: SandboxSettingsUpdate): Promise<SandboxSettingsView>
    availability(req: { folderId: string }): Promise<SandboxAvailability>
    list(): Promise<SandboxSummary[]>
    state(req: SandboxRef): Promise<SandboxState>
    decide(req: SandboxRef & { id: string; decision: SandboxDecision }): Promise<void>
    setRules(req: SandboxRef & { allow: SandboxRule[] }): Promise<void>
    /** Lets model hosts be reached directly, outside the broker, or not. Off cuts every open connection. */
    setDirectModel(req: SandboxRef & { on: boolean }): Promise<void>
    exportChanges(req: SandboxRef & { newBranch?: boolean }): Promise<SandboxExportResult>
    diskUsage(req: { sandboxId: string }): Promise<SandboxDiskUsage>
    models(req: { sandboxId: string }): Promise<SandboxModelProvider[]>
    updateModels(req: { sandboxId: string; restart: boolean }): Promise<void>
    start(req: SandboxRef): Promise<void>
    stop(req: SandboxRef): Promise<void>
    /** Removes the sandbox, then its threads, and returns their IDs; refuses, keeping both, when Docker cannot. */
    remove(req: { sandboxId: string }): Promise<string[]>
    onChanged(listener: (state: SandboxState) => void): () => void
  }
  /**
   * Inbox terminal panes agents open through the MDE MCP. Main asks for a pane; the window answers with the
   * pane it adds (main then starts its shell) or why it cannot; the approval bar answers a waiting command.
   */
  agentTerminals: {
    onOpen(listener: (request: AgentTerminalOpenRequest) => void): () => void
    claim(req: AgentTerminalClaim): Promise<void>
    refuse(req: AgentTerminalRefusal): Promise<void>
    decide(req: AgentTerminalDecision): Promise<void>
  }
  /**
   * Inbox terminal panes put into messages (`[terminal:<ref> "<title>"]`). Main keeps which pane a ref names;
   * when an agent reads one through the MDE MCP, main asks the window what the pane shows.
   */
  terminalReferences: {
    create(req: TerminalReferenceCreateRequest): Promise<TerminalReferenceCreated>
    /** The pane a ref names, or null when MDE has no such ref or the pane runs another shell since. */
    resolve(req: { ref: string }): Promise<{ terminalId: string } | null>
    /** Panes that were closed: their refs are forgotten, so a pane that comes later cannot be read through them. */
    forget(req: { terminalIds: string[] }): Promise<void>
    onRead(listener: (request: TerminalReadRequest) => void): () => void
    answer(req: TerminalReadAnswer): Promise<void>
  }
  windowChrome: {
    set(req: WindowChromeColors): Promise<void>
  }
  desktopToasts: {
    state(): Promise<DesktopToastsAvailability>
    update(req: DesktopToastsUpdate): Promise<void>
    onWindowFocus(listener: (focused: boolean) => void): () => void
    onOpened(listener: (req: { id: string }) => void): () => void
    onDismissed(listener: (req: { id: string }) => void): () => void
    onAnswered(listener: (req: { id: string; action: string }) => void): () => void
  }
  attention: {
    /** Flashes, colours and badges the taskbar button; see `TaskbarAttentionRequest`. */
    update(req: TaskbarAttentionRequest): Promise<void>
    /** The system's own alert sound. */
    beep(): Promise<void>
  }
  fileViewer: {
    /** Says whether a file viewer is open, so the main process hands it Ctrl+W (Cmd+W) instead of closing the window. */
    setOpen(open: boolean): Promise<void>
    /** Ctrl+W (Cmd+W) was pressed while one is open: close it. */
    onClose(listener: () => void): () => void
  }
  terminalKey: {
    /** Says that the window is ready for the terminal's key, so the main process hands it over (F11 is otherwise full screen). */
    setActive(active: boolean): Promise<void>
    /** The key was pressed: show the terminal, or hide it. */
    onToggle(listener: () => void): () => void
  }
  shortcuts: {
    /** Hands the main process the keys a person changed, for the shortcuts it catches itself. */
    set(overrides: ShortcutOverrides): Promise<void>
    /** Says whether Settings waits for the keys of a new shortcut, so that none of them does anything meanwhile. */
    setRecording(active: boolean): Promise<void>
  }
  inboxComposerKey: {
    /** Says whether the Inbox is on screen, so the main process hands F9 and F10 to it instead of letting them through. */
    setActive(active: boolean): Promise<void>
    /** F9 was pressed while it is: put the keyboard in the message box. */
    onFocus(listener: () => void): () => void
    /** F10 was pressed while it is: show or hide the right-hand sidebar. */
    onSidebarToggle(listener: () => void): () => void
  }
  todoKey: {
    /** Says whether the renderer is ready, so the main process hands F7 to it instead of letting it through. */
    setActive(active: boolean): Promise<void>
    /** F7 was pressed while it is: show or hide To Do. */
    onToggle(listener: () => void): () => void
  }
  live: {
    /** Says whether the live view is open: only then is it told what the agents do. */
    watch(active: boolean): Promise<void>
    onActivity(listener: (activity: LiveActivity) => void): () => void
  }
  /** The MDE browser in the Inbox sidebar; see `src/shared/browser.ts`. */
  browser: {
    state(): Promise<BrowserState>
    setEnabled(enabled: boolean): Promise<BrowserState>
    /** Allows or blocks WebRTC in the browser's pages; open pages are closed and opened again. */
    setWebRTC(allowed: boolean): Promise<BrowserState>
    /** Opens an address in the tab already showing it, or in a new tab. */
    open(url: string): Promise<BrowserState>
    newTab(): Promise<BrowserState>
    navigate(tabId: string, url: string): Promise<BrowserState>
    act(tabId: string, action: BrowserAction): Promise<void>
    select(tabId: string): Promise<BrowserState>
    close(tabId: string): Promise<BrowserState>
    /** Where the sidebar panel is, so the active page is drawn there; null takes it off the window. */
    setBounds(bounds: BrowserBounds | null): Promise<void>
    allowHost(host: string): Promise<BrowserState>
    removeHost(host: string): Promise<BrowserState>
    /** Forgets the browser's cookies, storage, cache and history. */
    clearData(): Promise<void>
    /** The pages opened in the browser, newest first. */
    history(): Promise<BrowserHistoryEntry[]>
    onChanged(listener: (state: BrowserState) => void): () => void
  }
}
