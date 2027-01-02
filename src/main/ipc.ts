import { voice } from './voice'
import type { VoiceGpuStatus, VoiceLevel, VoiceOptions } from '@shared/voice'
import type { SandboxManager } from './sandbox/manager'
import type { SandboxAvailability, SandboxDecision, SandboxDiskUsage, SandboxExportResult, SandboxModelProvider, SandboxRef, SandboxRule, SandboxSettingsView, SandboxSettingsUpdate, SandboxState, SandboxSummary } from '@shared/sandbox'
import { sandboxOfTerminal } from '@shared/sandbox-terminal'
import { nativeSearchPath } from './sandbox/host'
import { sandboxTerminalSpec } from './sandbox/terminal'
import { resolveWslExecutable } from './windows-executable'
import type { ToolReviewerSettings, ToolReviewerSettingsUpdate, ToolReviewerTestRequest, ToolReviewerTestResult } from '@shared/tool-reviewer'
import type { ToolReviewerSettingsStore } from './inbox/tool-reviewer-settings'
import type { QuitSettings } from '@shared/quit'
import type { EarlierPlace, OpenCodeData, StoredData, StoredDraftSize } from '@shared/stored-data'
import type { Database } from './store/database'
import { removeDamagedCopy, storedData } from './stored-data'
import { removeEarlierData } from './earlier-data'
import { openCodeDataFolder } from './opencode/data-folder'
import { serviceTargetKey, targetSession } from './opencode/service/discovery'
import type { HostTarget } from '@shared/types'
import type { QuitSettingsStore } from './quit/settings'
import { testToolReviewer } from './inbox/tool-reviewer'
import { constants, promises as fs } from 'node:fs'
import type {
  OpenCodeConfigPreview,
  OpenCodeConfigPreviewRequest,
  OpenCodeConfigRequest,
  OpenCodeConfigSaveRequest,
  OpenCodeConfigSnapshot,
  OpenCodeConfigTarget
} from '@shared/opencode-config'
import type {
  AgentTerminalClaim,
  AgentTerminalDecision,
  AgentTerminalRefusal,
  MdeMcpStatus,
  MdeMcpTerminalSettings,
  MdeMcpTerminalSettingsUpdate,
} from '@shared/mde-mcp'
import type { TerminalReadAnswer, TerminalReferenceCreated, TerminalReferenceCreateRequest } from '@shared/terminal-references'
import type { AgentTerminals } from './mcp/agent-terminals'
import type { TerminalReferences } from './mcp/terminal-references'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, shell } from 'electron'
import { checkImage } from './image-size'
import {
  type AppInfo,
  type DropPtyFile,
  type DropPtyFilesRequest,
  type GitTerminalInfoRequest,
  IpcChannels,
  IpcEvents,
  type EnsurePtyRequest,
  type RestartPtyRequest,
  type FilesListRequest,
  type StartTerminalInFolderRequest,
  type FilesReadRequest,
  type FilesImageRequest,
  type ChatImageRequest,
  type MoveTodoTaskRequest,
  type PlatformInfo,
  type ResizePtyRequest,
  type ResolvePathRequest,
  type WindowChromeColors,
  type DesktopToastsAvailability,
  type DesktopToastsUpdate,
  type TerminalPalette,
  type PtyDropResult,
  type PtyDropRejection,
  type TerminalDropMode,
  type UpdatePtyPaletteRequest,
  type UpdateTodoProjectRequest,
  type UpdateTodoTaskRequest,
  type ValidatePathRequest,
  type ListWslDirectoriesRequest,
  type WritePtyRequest,
  type WorkspaceData
} from '@shared/ipc'
import type {
  Distro,
  FileReadResponse,
  ImageReadResponse,
  FileTreeListResponse,
  HostPlatform,
  GitTerminalInfoResponse,
  NewTodoProject,
  NewTodoTask,
  DirectoryContext,
  PathCheckResult,
  PathResolution,
  WslDirectoryListing,
  TodoProject,
  TodoTask,
  Session,
  PtyStatus,
  InboxAddFolderRequest,
  InboxComposerState,
  InboxFolder,
  OpenCodeTarget,
  InboxFoldersState,
  InboxGitInfo,
  GitFetchRequest,
  GitRootRequest,
  GitGraphRequest,
  InboxGitGraph,
  GitCommitRequest,
  GitCommitDiffRequest,
  InboxGitCommitDetails,
  InboxGitFetchResult,
  InboxGitInfoRequest,
  InboxFolderStatus,
  InboxWorktreeEntry,
  InboxWorktreeRemoveRequest,
  InboxWorktreeRemoveResult,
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
  ChatConfigureRequest,
  ChatCreateRequest,
  ChatPermissionModeRequest,
  ChatFormReplyRequest,
  InboxChangesResponse,
  InboxChangesRequest,
  InboxChangeDiffRequest,
  InboxChangeDiff,
  ChatMessagesPage,
  ChatMessagesRequest,
  ChatSearchRequest,
  ChatFileEntry,
  ChatFilesRequest,
  ChatFilesCheckRequest,
  ChatSearchResponse,
  ChatOptions,
  ChatOptionsRequest,
  ChatPermissionReplyRequest,
  ChatSavedPermissions,
  ChatSavedPermissionsRequest,
  ChatSavedPermissionRemoveRequest,
  ChatRequests,
  ChatRevert,
  ChatForkRequest,
  ChatForkResult,
  ChatRevertRequest,
  ChatSendRequest,
  ChatPendingMessage,
  ChatDiscardPendingRequest,
  ChatMcpRequest,
  ChatMcpSetRequest,
  ChatMcpState,
  ChatUsageHistory,
  ChatUsageHistoryRequest,
  ChatUsageRequest,
  ChatUsageState,
  ChatBackgroundState,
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
  ChatDraftRequest,
  ChatDraft,
  ChatDraftList
} from '@shared/types'
import { assertIpcSender, type IpcSecurityContext } from './ipc-security'
import { assertIpcPayload, type IpcChannel } from './ipc-validation'
import type { PtyLaunchOptions, PtyManager } from './pty/manager'
import { fileTreeDropFile, resolveTerminalDrop } from './pty/drop'
import type { InboxRecorder } from './inbox/recorder'
import type { InboxAutomations } from './inbox/automations'
import type { ThreadLinksService } from './inbox/thread-links'
import type { ThreadAskDecision, ThreadLinkCancel, ThreadMessageSettings, ThreadMessageSettingsUpdate, ThreadReadsRevoke } from '@shared/thread-links'
import type { AutomationEnabledRequest, AutomationIdRequest, AutomationSaveRequest, InboxAutomation } from '@shared/automations'
import type { TaskbarAttention } from './taskbar-attention'
import type { ShortcutKeys } from './shortcut-keys'
import type { TerminalKey } from './terminal-key'
import type { ComposerKey } from './composer-key'
import type { TodoKey } from './todo-key'
import type { FileViewerKey } from './file-viewer-key'
import type { WslResourceMonitor } from './wsl/resources'
import type { ShortcutOverrides } from '@shared/shortcuts'
import type { TaskbarAttentionRequest } from '@shared/taskbar-attention'
import type { DesktopToast } from '@shared/desktop-toasts'
import type { InboxChatService } from './inbox/chat'
import type { OpenCodeConfigService } from './opencode/config'
import type { TitleBarController } from './window-chrome'
import { createAppInfo } from '@shared/app-info'
import { isWslAvailable, listDistros, listRunningDistros, runWslCommand } from './wsl/distros'
import {
  canonicalizeWslPath,
  canonicalWslDirectory,
  directoryCheckArgs,
  isPlainAbsolutePath,
  resolveForTarget,
  toWindows,
  uncPathFor
} from './wsl/paths'
import { listWslDirectories } from './wsl/browse'
import { buildVsCodeRemoteUri } from './vscode'
import { safeVsCodeRemoteUrl } from './external-links'
import type { MdeBrowser } from './browser'
import type { BrowserAction, BrowserBounds, BrowserHistoryEntry, BrowserState } from '@shared/browser'
import { readGitTerminalInfo } from './git'
import {
  fetchInboxGit, readInboxGitChanges, readInboxGitCommit, readInboxGitCommitDiff, readInboxGitDiff, readInboxGitGraph,
  readInboxGitGraphWithThreads, type GitPlace,
} from './inbox/changes'
import { terminalSessionResolver } from './inbox/terminal'
import { INBOX_TERMINAL_SESSION_ID, inboxTerminalSession, type InboxTerminalConfiguration, type InboxTerminalSettings } from '@shared/inbox-terminal'
import { isSafeRelativePath, isWithinRoot, listCommandFolder, listSessionDirectory, readCommandFolderFile, readCommandFolderImage, readSessionFile, readSessionImage, treeFolderPath, type CommandFolder } from './files/tree'
import {
  createTodoProject,
  createTodoTask,
  loadWorkspace,
  removeTodoProject,
  removeTodoTask,
  updateTodoProject,
  updateTodoTask,
  moveTodoTask,
} from './store/workspace'
import type { WindowSetting } from '@shared/window-settings'

function hostPlatform(): HostPlatform {
  switch (process.platform) {
    case 'win32':
    case 'linux':
    case 'darwin':
      return process.platform
    default:
      return 'other'
  }
}

function validateTerminalPalette(palette: TerminalPalette): TerminalPalette {
  const isColor = (value: unknown): value is string =>
    typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
  if (!palette || !isColor(palette.foreground) || !isColor(palette.background)) {
    throw new Error('Invalid terminal palette.')
  }
  return palette
}

function terminalDropUnavailable(files: readonly DropPtyFile[]): PtyDropResult {
  const rejections: PtyDropRejection[] = files.map((file) => ({
    name: file.name || 'Dropped file',
    code: 'terminal-unavailable'
  }))
  return { insertions: [], acceptedCount: 0, rejections }
}

function isTerminalDropMode(value: unknown): value is TerminalDropMode {
  return value === 'shell' || value === 'tui'
}

function isDropPtyFile(value: unknown): value is DropPtyFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Record<string, unknown>
  return (
    typeof file.name === 'string' &&
    (file.nativePath === undefined || typeof file.nativePath === 'string') &&
    (file.fileUri === undefined || typeof file.fileUri === 'string')
  )
}

async function validatePath(req: ValidatePathRequest): Promise<PathCheckResult> {
  const path = req.path.trim()
  if (!path) return { exists: false }

  if (req.kind === 'wsl') {
    if (!req.distro) return { exists: false, error: 'No distro selected' }
    if (!(await isWslAvailable())) return { exists: false, error: 'WSL is not available' }

    // Validated inside the distro, not through the Windows filesystem: a path
    // like /home/me/src does not exist on Windows at all.
    const canonical = await canonicalizeWslPath(req.distro, path)
    const result = await runWslCommand(req.distro, directoryCheckArgs(canonical ?? path))
    if (result.code === 0) return { exists: true }

    const stderr = result.stderr.trim()
    return stderr ? { exists: false, error: stderr } : { exists: false }
  }

  try {
    const stat = await fs.stat(path)
    return stat.isDirectory() ? { exists: true } : { exists: false, error: 'Not a directory' }
  } catch {
    return { exists: false }
  }
}

/**
 * A folder the Inbox may start threads in, resolved into its target's format and checked to be a directory
 * there. OpenCode's service runs where the folder lives: in WSL on Windows, natively on macOS. Used for a
 * folder the person adds and for one an agent names through the MDE MCP.
 */
export async function checkedInboxFolderPlace(
  kind: 'native' | 'wsl',
  distro: string | undefined,
  path: string,
): Promise<{ directory: string; target: OpenCodeTarget }> {
  if (process.platform === 'win32' && kind !== 'wsl') throw new Error('On Windows, Inbox folders must be in WSL.')
  if (process.platform !== 'win32' && kind !== 'native') throw new Error('WSL folders are only available on Windows.')
  const resolution = await resolveForTarget(kind, distro, path)
  const place = resolution.distro ?? distro
  const check = await validatePath({ kind, ...(place ? { distro: place } : {}), path: resolution.path })
  if (!check.exists) throw new Error(check.error ?? 'That folder does not exist.')
  return {
    directory: resolution.path,
    target: kind === 'wsl' ? { kind: 'wsl', distro: place as string } : { kind: 'native' },
  }
}

/**
 * Resolves a path selected by a terminal or persisted session into one this
 * process is willing to hand to the desktop or a new PTY.
 *
 * A pane's current directory is reported by the shell over OSC 7, and any
 * process writing to that terminal can emit the same sequence. `shell.openPath`
 * opens whatever it is given by file association, so a spoofed report naming an
 * executable would turn "open this directory" into "run this program". The
 * shape checks reject anything that is not a plain absolute path, and the
 * on-disk check — repeated here rather than trusted from report time, since the
 * path may have been replaced since — confirms it is still a directory.
 */
async function verifiedDirectory(session: Session, directory: string, quiet = false): Promise<string | null> {
  const path = directory
  if (!path.trim()) return null

  if (session.kind === 'native') {
    if (process.platform === 'darwin' && !isPlainAbsolutePath(path)) return null
    // A native path is checked by the filesystem itself; there is no path
    // format shared with the WSL side to validate first.
    try {
      const stat = await fs.stat(path)
      return stat.isDirectory() ? path : null
    } catch {
      return null
    }
  }

  const distro = session.distro
  if (!distro) return null

  // Rejections are logged: this path fails closed, so a silent return here is
  // indistinguishable from a dead button.
  const reject = (reason: string): null => {
    if (!quiet) console.warn(`[path] not opening ${JSON.stringify(directory)}: ${reason}`)
    return null
  }

  if (!isPlainAbsolutePath(path)) return reject('not a plain absolute path')
  const canonical = await canonicalWslDirectory(distro, path)
  if (canonical === null) return reject(`not a directory in ${distro}`)
  // `realpath` output is distro-side data, so it is re-checked like any other.
  return isPlainAbsolutePath(canonical) ? canonical : reject(`canonicalized to ${canonical}`)
}

/** `verifiedDirectory`, but always the real path: links resolved on the host or inside the distro. */
async function realDirectory(session: Session, directory: string): Promise<string | null> {
  const verified = await verifiedDirectory(session, directory)
  if (!verified) return null
  // A WSL folder comes back from `verifiedDirectory` canonical when `realpath` worked; insist on that here.
  if (session.kind === 'wsl') return (await canonicalizeWslPath(session.distro!, verified)) === verified ? verified : null
  try {
    return await fs.realpath(verified)
  } catch {
    return null
  }
}

/** Where a folder or shell lives, for a message: "in WSL (Ubuntu)", "on Windows". */
function environmentName(session: Session): string {
  if (session.kind === 'wsl') return `in WSL (${session.distro ?? 'no distribution'})`
  return process.platform === 'win32' ? 'on Windows' : 'on this computer'
}

async function revealDirectory(session: Session, directory: string): Promise<void> {
  if (session.kind === 'native') {
    await shell.openPath(directory)
    return
  }

  const distro = session.distro
  if (!distro) return
  // The file manager needs a Windows-side path; this is a display conversion.
  const windowsPath = (await toWindows(distro, directory)) ?? uncPathFor(distro, directory)
  await shell.openPath(windowsPath)
}

/** Hands a verified WSL folder to the registered Windows VS Code installation, reporting a failure to the user. */
async function openDirectoryInVsCode(session: Session, directory: string): Promise<void> {
  try {
    const url = safeVsCodeRemoteUrl(buildVsCodeRemoteUri(session, process.platform, directory))
    if (!url) throw new Error('Refusing to open an unexpected VS Code URL.')
    await shell.openExternal(url)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    dialog.showErrorBox(
      'Could not open VS Code',
      `Could not hand the WSL folder to the registered Windows VS Code installation. Make sure VS Code is installed and the Remote - WSL extension is available locally.\n\n${detail}`
    )
  }
}

/** Whether this process can show the session's folder in a file manager: a WSL folder needs Windows and a distro. */
function canRevealSession(session: Session): boolean {
  return session.kind !== 'wsl' || (process.platform === 'win32' && Boolean(session.distro))
}

/** Whether this process can open the session's folder in VS Code: only WSL folders, from Windows. */
function canOpenSessionInVsCode(session: Session): boolean {
  return process.platform === 'win32' && session.kind === 'wsl' && Boolean(session.distro)
}

export function registerIpcHandlers(
  security: IpcSecurityContext,
  ptyManager: PtyManager,
  titleBar: TitleBarController,
  inbox: {
    /** What is kept, for its page in Settings. */
    db: Database
    /** MDE's data folder. */
    dataFolder: string
    /** Where an earlier MDE has its data on Windows, when that is another folder. */
    roamingFolder?: string
    recorder: InboxRecorder
    chat: InboxChatService
    openCodeConfig: OpenCodeConfigService
    /** The command OpenCode in this target starts the MDE MCP bridge with: this copy of MDE. */
    mdeMcpCommand?: (target: OpenCodeTarget) => Promise<string[]>
    /** Inbox terminal panes agents open through the MDE MCP; this layer starts their shells. */
    agentTerminals?: AgentTerminals
    /** Inbox terminal panes the person put into messages, which agents read through the MDE MCP. */
    terminalReferences?: TerminalReferences
    /** Absent where the Inbox does not run: nothing is listed and nothing can be saved. */
    automations?: InboxAutomations
    /** What agents ask of other threads and what the person decides; absent where the Inbox is not offered. */
    threadLinks?: ThreadLinksService
    /** The tool reviewer's settings; absent where the Inbox does not run. */
    toolReviewer?: ToolReviewerSettingsStore
    /** What quitting does with OpenCode; absent where quitting does not ask (anywhere but macOS). */
    quitSettings?: QuitSettingsStore
    /** Keeps a setting the window changed. */
    saveWindowSetting?: (setting: WindowSetting, value: string | null) => void
    /** Sandbox threads; absent where the Inbox does not run. */
    sandboxes?: { manager: SandboxManager }
  },
  taskbar?: TaskbarAttention,
  terminalKey?: TerminalKey,
  wslResources?: WslResourceMonitor,
  fileViewerKey?: FileViewerKey,
  browser?: MdeBrowser,
  composerKey?: ComposerKey,
  todoKey?: TodoKey,
  /** Absent where toasts stay inside the window (anywhere but Windows). */
  desktopToasts?: { focused(): boolean; update(toasts: DesktopToast[]): void },
  shortcutKeys?: ShortcutKeys
): void {
  const inboxRecorder = inbox.recorder
  const chat = inbox.chat
  const pendingEnsures = new Map<string, symbol>()
  // The Inbox terminal has a reserved identity, resolved from main-owned state.
  let inboxTerminalGeneration = 0
  let pendingInboxConfiguration: symbol | undefined
  const getShellSession = terminalSessionResolver({ listDistros, platform: process.platform })
  const restoredShellLaunch = async (
    req: EnsurePtyRequest,
    session: Session,
    restarting = false,
  ): Promise<PtyLaunchOptions | undefined> => {
    const current = ptyManager.terminalInfo(req.terminalId)
    // Reattaching a live or exited PTY does not relaunch it or recheck its folder.
    if (current && !restarting) return undefined
    const saved = (current?.sessionId === session.id ? current.directory : null) ??
      ptyManager.savedDirectory(req.terminalId, session)
    if (!saved) return undefined
    try {
      const directory = await verifiedDirectory(session, saved, true)
      if (!directory) return undefined
      if (session.kind === 'native') {
        await fs.access(directory, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
      } else {
        const accessible = await runWslCommand(session.distro!, ['test', '-x', directory])
        if (accessible.code !== 0) return undefined
      }
      return { directory }
    } catch {
      // A missing folder or unavailable target uses the ordinary home-directory launch.
      return undefined
    }
  }
  /**
   * A pane of the Inbox terminal whose key names a sandbox runs a shell in that sandbox, never on this computer
   * (`@shared/sandbox-terminal`). The sandbox must be one MDE made. Restarting such a pane starts its sandbox first.
   */
  const sandboxShellLaunch = async (terminalId: string, sandboxId: string, restarting: boolean): Promise<PtyLaunchOptions | undefined> => {
    // Reattaching a live or exited shell does not start another one.
    if (ptyManager.terminalInfo(terminalId) && !restarting) return undefined
    if (!inbox.sandboxes) throw new Error('Sandboxes are not available here.')
    if (restarting) await inbox.sandboxes.manager.start(sandboxId)
    const { host, argv } = await inbox.sandboxes.manager.terminal(sandboxId)
    return {
      spec: sandboxTerminalSpec(host, argv, process.platform, {
        ...(process.platform === 'win32' ? { wslExecutable: resolveWslExecutable() } : {}),
        searchPath: nativeSearchPath(),
      }),
    }
  }
  const paneLaunch = (req: EnsurePtyRequest, session: Session, restarting = false): Promise<PtyLaunchOptions | undefined> => {
    const sandboxId = req.sessionId === INBOX_TERMINAL_SESSION_ID ? sandboxOfTerminal(req.terminalId) : null
    return sandboxId ? sandboxShellLaunch(req.terminalId, sandboxId, restarting) : restoredShellLaunch(req, session, restarting)
  }
  // The renderer names an Inbox thread or project, never a filesystem root.
  const fileRoot = async ({ sessionId }: { sessionId: string }): Promise<DirectoryContext> => {
    const root = chat.fileRoot(sessionId)
    if (!root) throw new Error('Folder no longer exists.')
    return root
  }
  const handle = <Req, Res>(
    channel: IpcChannel,
    handler: (req: Req, event: Electron.IpcMainInvokeEvent) => Promise<Res> | Res
  ): void => {
    ipcMain.handle(channel, async (event, req: unknown, ...extra: unknown[]) => {
      assertIpcSender(event, security)
      if (extra.length > 0) throw new Error(`Invalid IPC argument count for ${channel}.`)
      assertIpcPayload(channel, req)
      return handler(req as Req, event)
    })
  }

  handle<'current' | 'import' | 'forget', string>(IpcChannels.voiceModel, (action) => voice.model(action))
  handle<void, VoiceGpuStatus>(IpcChannels.voiceGpuStatus, () => voice.gpuStatus())
  handle<void, string[]>(IpcChannels.voiceDevices, () => voice.devices())
  handle<VoiceOptions, void>(IpcChannels.voiceStart, (options, event) => voice.start(options, event.sender))
  handle<void, VoiceLevel>(IpcChannels.voiceLevel, () => voice.level())
  handle<void, { text: string; backend: string }>(IpcChannels.voiceStop, () => voice.stop())
  handle<void, void>(IpcChannels.voiceCancel, () => voice.cancel())

  handle<void, AppInfo>(IpcChannels.appInfo, () => createAppInfo(app.getVersion()))

  handle<void, PlatformInfo>(IpcChannels.platformInfo, () => ({
    platform: hostPlatform(),
    isWindows: process.platform === 'win32'
  }))

  handle<string, void>(IpcChannels.clipboardWriteText, (text) => {
    if (typeof text !== 'string') throw new Error('Invalid clipboard text.')
    clipboard.writeText(text)
  })

  // A picture the image viewer copies, as PNG. Its size is read from the header before anything is decoded.
  handle<Uint8Array, void>(IpcChannels.clipboardWriteImage, async (png) => {
    if (!(png instanceof Uint8Array)) throw new Error('Invalid image.')
    const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
    if (checkImage(bytes).mime !== 'image/png') throw new Error('Only PNG can be copied.')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })])
  })

  // The same paste Ctrl/Cmd+V does, into whatever the sender has focused. Nothing is returned, so the
  // page cannot read the clipboard through this; it only receives the paste event a keypress would give.
  handle<void, void>(IpcChannels.clipboardPaste, (_req, event) => {
    event.sender.paste()
  })

  handle<void, WorkspaceData>(IpcChannels.workspaceList, () => loadWorkspace())
  handle<NewTodoProject, TodoProject>(IpcChannels.todoProjectsCreate, (input) =>
    createTodoProject(input)
  )
  handle<UpdateTodoProjectRequest, TodoProject | null>(IpcChannels.todoProjectsUpdate, (req) =>
    updateTodoProject(req)
  )
  handle<string, void>(IpcChannels.todoProjectsRemove, (id) => removeTodoProject(id))

  handle<NewTodoTask, TodoTask>(IpcChannels.todoTasksCreate, (input) => createTodoTask(input))
  handle<UpdateTodoTaskRequest, TodoTask | null>(IpcChannels.todoTasksUpdate, (req) =>
    updateTodoTask(req)
  )
  handle<MoveTodoTaskRequest, TodoTask[] | null>(IpcChannels.todoTasksMove, (req) =>
    moveTodoTask(req)
  )
  handle<string, void>(IpcChannels.todoTasksRemove, (id) => removeTodoTask(id))

  handle<void, InboxThread[]>(IpcChannels.inboxList, () => inboxRecorder.list())
  handle<InboxSetReadRequest, InboxThread | null>(IpcChannels.inboxSetRead, (req) =>
    inboxRecorder.setRead(req.id, req.read)
  )
  handle<InboxSetArchivedRequest, InboxThread | null>(IpcChannels.inboxSetArchived, (req) =>
    inboxRecorder.setArchived(req.id, req.archived)
  )
  handle<InboxSetPinnedRequest, InboxThread | null>(IpcChannels.inboxSetPinned, (req) =>
    inboxRecorder.setPinned(req.id, req.pinned)
  )
  handle<InboxPreviewsRequest, void>(IpcChannels.inboxPreviews, (req) => {
    inboxRecorder.setPreviews(req.enabled, req.ids)
  })
  handle<InboxSetSnoozedRequest, InboxThread | null>(IpcChannels.inboxSetSnoozed, (req) =>
    inboxRecorder.setSnoozed(req.id, req.until)
  )
  handle<InboxSetCustomTitleRequest, InboxThread | null>(IpcChannels.inboxSetCustomTitle, (req) =>
    inboxRecorder.setCustomTitle(req.id, req.customTitle)
  )
  handle<InboxRemoveRequest, void>(IpcChannels.inboxRemove, async (req) => {
    // Even the last thread leaves its sandbox intact. Sandbox deletion has its own sandbox:remove handler.
    // First, so that Git refusing (uncommitted changes) leaves the thread in place to try again.
    if (req.removeWorktree) await chat.removeThreadWorktree(req.id)
    // Then OpenCode: when it cannot be reached, the thread is still there to try again with.
    if (req.deleteConversation) {
      try {
        await chat.deleteConversation(req.id)
      } catch (error) {
        // Trying again must not ask Git for the worktree that is gone now.
        if (req.removeWorktree) inboxRecorder.markWorktreeRemoved(req.id, Date.now())
        throw error
      }
    }
    await chat.forgetThread(req.id)
    inbox.threadLinks?.sweep()
  })
  handle<void, InboxFoldersState>(IpcChannels.inboxFolders, () => chat.folders())
  handle<InboxAddFolderRequest, InboxFolder>(IpcChannels.inboxFoldersAdd, async (req) => {
    const place = await checkedInboxFolderPlace(req.kind, req.distro, req.path)
    return chat.addFolder({
      ...place,
      ...(req.name !== undefined ? { name: req.name } : {}),
      ...(req.icon ? { icon: req.icon } : {}),
    })
  })
  handle<InboxUpdateFolderRequest, InboxFolder>(IpcChannels.inboxFoldersUpdate, (req) => chat.updateFolder(req))
  handle<InboxRemoveFolderRequest, void>(IpcChannels.inboxFoldersRemove, (req) => chat.removeFolder(req.id))
  handle<InboxComposerState, InboxComposerState>(IpcChannels.inboxComposerSet, (req) => chat.setComposer(req))
  const automations = (): InboxAutomations => {
    if (!inbox.automations) throw new Error('Automations are not available on this computer.')
    return inbox.automations
  }
  handle<void, InboxAutomation[]>(IpcChannels.automationsList, () => inbox.automations?.list() ?? [])
  handle<AutomationSaveRequest, InboxAutomation>(IpcChannels.automationsSave, (req) => automations().save(req))
  handle<AutomationIdRequest, void>(IpcChannels.automationsRemove, (req) => automations().remove(req.id))
  handle<AutomationEnabledRequest, InboxAutomation | null>(IpcChannels.automationsSetEnabled, (req) => automations().setEnabled(req.id, req.enabled))
  handle<AutomationIdRequest, InboxAutomation | null>(IpcChannels.automationsRun, (req) => automations().runNow(req.id))
  handle<InboxGitInfoRequest, InboxGitInfo>(IpcChannels.inboxGitInfo, (req) => chat.gitInfo(req))
  handle<InboxGitInfoRequest, InboxFolderStatus>(IpcChannels.inboxFolderStatus, (req) => chat.folderStatus(req))
  handle<void, InboxWorktreeEntry[]>(IpcChannels.inboxWorktrees, () => chat.worktreeList())
  handle<InboxWorktreeRemoveRequest, InboxWorktreeRemoveResult>(IpcChannels.inboxWorktreeRemove, async (req) => {
    const result = await chat.removeWorktree(req)
    // The worktree's entry in the folder chooser went with it.
    const contents = security.getWebContents()
    if (contents && !contents.isDestroyed()) contents.send(IpcEvents.inboxFoldersChanged)
    return result
  })

  handle<void, StoredData>(IpcChannels.storedData, async () => {
    // Typing that is still only in memory counts too.
    await chat.saveDrafts()
    return storedData({
      db: inbox.db,
      folder: inbox.dataFolder,
      roaming: inbox.roamingFolder,
      browserBytes: async () => browser ? browser.dataBytes() : 0,
      keys: async () => {
        const settings = await inbox.sandboxes?.manager.settingsView()
        return {
          reviewer: inbox.toolReviewer && (await inbox.toolReviewer.get()).hasKey ? 1 : 0,
          sandboxes: settings ? settings.endpoints.filter((endpoint) => endpoint.hasKey).length + (settings.upstream?.hasPassword ? 1 : 0) : 0,
        }
      },
    })
  })
  handle<void, StoredDraftSize[]>(IpcChannels.storedDrafts, () => chat.draftSizes())
  handle<void, void>(IpcChannels.storedReveal, async () => { await shell.openPath(inbox.dataFolder) })
  handle<void, void>(IpcChannels.storedSideChatsClear, () => chat.clearSideChats())
  handle<{ name: string }, void>(IpcChannels.storedDamagedRemove, ({ name }) => removeDamagedCopy(inbox.dataFolder, name))
  handle<{ place: EarlierPlace }, void>(IpcChannels.storedEarlierRemove, ({ place }) =>
    removeEarlierData({ folder: inbox.dataFolder, roaming: inbox.roamingFolder }, place))
  /** The places whose OpenCode the Inbox uses: this Mac, or the WSL distributions of its projects and threads. */
  const openCodePlaces = async (): Promise<{ target: HostTarget; running: boolean }[]> => {
    if (process.platform === 'darwin') return [{ target: { kind: 'native' }, running: true }]
    if (process.platform !== 'win32') return []
    const targets = [...chat.folders().folders, ...inboxRecorder.list()].map((item) => item.target)
    const distros = [...new Set(targets.flatMap((target) => target.kind === 'wsl' ? [target.distro] : []))].sort()
    if (distros.length === 0) return []
    const running = new Set(await listRunningDistros())
    return distros.map((distro) => ({ target: { kind: 'wsl', distro }, running: running.has(distro) }))
  }
  handle<void, OpenCodeData[]>(IpcChannels.storedOpenCode, async () => Promise.all((await openCodePlaces()).map(async ({ target, running }): Promise<OpenCodeData> => {
    // Asking a distribution that is stopped would start it.
    if (!running) return { target, state: 'stopped', bytes: 0 }
    const folder = await openCodeDataFolder(target)
    return folder ? { target, state: 'measured', bytes: folder.bytes } : { target, state: 'unknown', bytes: 0 }
  })))
  handle<HostTarget, void>(IpcChannels.storedOpenCodeReveal, async (req) => {
    const place = (await openCodePlaces()).find(({ target }) => serviceTargetKey(target) === serviceTargetKey(req))
    if (!place?.running) throw new Error('OpenCode’s data folder cannot be opened now.')
    const session = targetSession(place.target)
    const path = (await openCodeDataFolder(place.target))?.path
    const directory = path ? await verifiedDirectory(session, path) : null
    if (!directory) throw new Error('OpenCode’s data folder could not be found.')
    await revealDirectory(session, directory)
  })

  // OpenCode runs where its configuration lives: inside WSL on Windows, on this computer elsewhere. The renderer
  // only names which; the folder and file are worked out in the main process.
  const configTarget = async (req: OpenCodeConfigTarget): Promise<OpenCodeConfigTarget> => {
    if (process.platform === 'win32') {
      if (req.kind !== 'wsl' || !req.distro) throw new Error('On Windows, OpenCode runs in WSL.')
      const match = (await listDistros()).find((distro) => distro.name === req.distro)
      if (!match) throw new Error(`The WSL distribution ${req.distro} was not found.`)
      return { kind: 'wsl', distro: match.name }
    }
    if (req.kind !== 'native' || req.distro !== undefined) throw new Error('WSL is only available on Windows.')
    return { kind: 'native' }
  }
  handle<OpenCodeConfigRequest, OpenCodeConfigSnapshot>(IpcChannels.opencodeConfigRead, async (req) =>
    inbox.openCodeConfig.read(await configTarget(req)))
  handle<OpenCodeConfigPreviewRequest, OpenCodeConfigPreview>(IpcChannels.opencodeConfigPreview, async (req) =>
    inbox.openCodeConfig.preview(await configTarget(req), req.draft))
  handle<OpenCodeConfigSaveRequest, OpenCodeConfigSnapshot>(IpcChannels.opencodeConfigSave, async (req) =>
    inbox.openCodeConfig.save(await configTarget(req), req.draft, req.revision))
  const mdeMcpPlace = async (req: OpenCodeConfigTarget): Promise<{ target: OpenCodeConfigTarget; command: string[] }> => {
    if (!inbox.mdeMcpCommand) throw new Error('The MDE MCP is not available in this build.')
    const target = await configTarget(req)
    const command = await inbox.mdeMcpCommand(target.kind === 'wsl' ? { kind: 'wsl', distro: target.distro as string } : { kind: 'native' })
    return { target, command }
  }
  handle<OpenCodeConfigRequest, MdeMcpStatus>(IpcChannels.mdeMcpStatus, async (req) => {
    const place = await mdeMcpPlace(req)
    return inbox.openCodeConfig.mdeMcpStatus(place.target, place.command)
  })
  handle<OpenCodeConfigRequest, MdeMcpStatus>(IpcChannels.mdeMcpInstall, async (req) => {
    const place = await mdeMcpPlace(req)
    return inbox.openCodeConfig.installMdeMcp(place.target, place.command)
  })
  handle<OpenCodeConfigRequest, MdeMcpStatus>(IpcChannels.mdeMcpRemove, async (req) => {
    const place = await mdeMcpPlace(req)
    return inbox.openCodeConfig.removeMdeMcp(place.target, place.command)
  })

  // Terminals agents open: main starts the pane's shell itself, so it runs while no view shows it.
  const agentTerminals = inbox.agentTerminals
  agentTerminals?.attach({
    send: (request) => {
      const contents = security.getWebContents()
      if (!contents || contents.isDestroyed()) return false
      contents.send(IpcEvents.agentTerminalOpen, request)
      return true
    },
    start: async (terminalId, target, directory, palette) => {
      if (!terminalId.startsWith(`${INBOX_TERMINAL_SESSION_ID}:tab:`)) {
        throw new Error('MDE could not add the pane to its terminal.')
      }
      if (ptyManager.terminalInfo(terminalId) || pendingEnsures.has(terminalId)) throw new Error('MDE could not add the pane to its terminal.')
      const generation = inboxTerminalGeneration
      const session = await getShellSession(INBOX_TERMINAL_SESSION_ID)
      if (!session) throw new Error('The Inbox terminal has no WSL distribution to run in.')
      const where = target.kind === 'wsl' ? { kind: 'wsl' as const, distro: target.distro } : { kind: 'native' as const }
      if (session.kind !== where.kind || (session.kind === 'wsl' && session.distro !== where.distro)) {
        throw new Error(`The directory is ${where.kind === 'wsl' ? `in WSL (${where.distro})` : 'on this computer'}, but the Inbox terminal runs ${environmentName(session)}. The person can choose its distribution in MDE's terminal settings.`)
      }
      // The ordinary launch checks the folder once more (a directory, and one the user may enter).
      ptyManager.rememberDirectory(terminalId, session, directory)
      const size = { cols: 120, rows: 32 }
      const launch = await restoredShellLaunch({ terminalId, sessionId: INBOX_TERMINAL_SESSION_ID, size, palette }, session)
      if (!launch) {
        ptyManager.dispose(terminalId)
        throw new Error(`The terminal cannot start in ${directory}.`)
      }
      if (generation !== inboxTerminalGeneration || ptyManager.terminalInfo(terminalId) || pendingEnsures.has(terminalId)) {
        throw new Error('The Inbox terminal changed meanwhile. Try again.')
      }
      ptyManager.ensure(terminalId, session, size, validateTerminalPalette(palette), { ...launch, background: true })
    },
    run: (terminalId, command) => {
      ptyManager.writeWhenStarted(terminalId, `${command}\r`)
    },
    now: () => Date.now(),
  })
  handle<void, MdeMcpTerminalSettings>(IpcChannels.mdeMcpTerminalSettings, async () => {
    if (!agentTerminals) throw new Error('The MDE MCP is not available in this build.')
    return agentTerminals.settings()
  })
  handle<MdeMcpTerminalSettingsUpdate, MdeMcpTerminalSettings>(IpcChannels.mdeMcpSetTerminalSettings, async (req) => {
    if (!agentTerminals) throw new Error('The MDE MCP is not available in this build.')
    return agentTerminals.setSettings(req)
  })
  const threadLinks = (): ThreadLinksService => {
    if (!inbox.threadLinks) throw new Error('The MDE MCP is not available in this build.')
    return inbox.threadLinks
  }
  handle<void, ThreadMessageSettings>(IpcChannels.mdeMcpThreadSettings, () => threadLinks().settings())
  handle<ThreadMessageSettingsUpdate, ThreadMessageSettings>(IpcChannels.mdeMcpSetThreadSettings, (req) => threadLinks().setSettings(req))
  handle<ThreadReadsRevoke, void>(IpcChannels.mdeMcpRevokeThreadReads, (req) => threadLinks().revokeReads(req))
  handle<ThreadAskDecision, void>(IpcChannels.chatDecideThreadAsk, (req) => threadLinks().decide(req))
  handle<ThreadLinkCancel, void>(IpcChannels.chatCancelThreadLink, (req) => threadLinks().cancel(req))
  const quitSettings = (): QuitSettingsStore => {
    if (!inbox.quitSettings) throw new Error('This setting is not available here.')
    return inbox.quitSettings
  }
  handle<void, QuitSettings>(IpcChannels.quitSettings, () => quitSettings().get())
  handle<QuitSettings, QuitSettings>(IpcChannels.quitSettingsSave, (req) => quitSettings().save(req))
  const reviewerSettings = (): ToolReviewerSettingsStore => {
    if (!inbox.toolReviewer) throw new Error('The tool reviewer is not available here.')
    return inbox.toolReviewer
  }
  handle<void, ToolReviewerSettings>(IpcChannels.toolReviewerSettings, () => reviewerSettings().get())
  handle<ToolReviewerSettingsUpdate, ToolReviewerSettings>(IpcChannels.toolReviewerSave, (req) => reviewerSettings().save(req))
  handle<ToolReviewerTestRequest, ToolReviewerTestResult>(IpcChannels.toolReviewerTest, async (req) =>
    testToolReviewer(await reviewerSettings().endpoint(), req))
  const sandboxes = () => {
    if (!inbox.sandboxes) throw new Error('Sandboxes are not available here.')
    return inbox.sandboxes
  }
  /** The sandbox a thread runs in. */
  const threadSandbox = (threadId: string): string => {
    const thread = inbox.recorder.list().find((item) => item.id === threadId)
    if (!thread) throw new Error('This thread is no longer in the Inbox.')
    if (thread.target.kind !== 'sandbox') throw new Error('This thread does not run in a sandbox.')
    return thread.target.sandbox
  }
  /** A thread's bar names its sandbox through the thread; the overview names it by ID (the manager checks it exists). */
  const sandboxOf = (ref: SandboxRef): string => ref.threadId !== undefined ? threadSandbox(ref.threadId) : ref.sandboxId
  const sandboxThreads = (sandboxId: string): string[] =>
    inbox.recorder.list().filter((item) => item.target.kind === 'sandbox' && item.target.sandbox === sandboxId).map((item) => item.id)
  handle<void, SandboxSettingsView>(IpcChannels.sandboxSettings, () => sandboxes().manager.settingsView())
  handle<SandboxSettingsUpdate, SandboxSettingsView>(IpcChannels.sandboxSave, (req) => sandboxes().manager.saveSettings(req))
  handle<{ folderId: string }, SandboxAvailability>(IpcChannels.sandboxAvailability, (req) => {
    const folder = chat.folders().folders.find((item) => item.id === req.folderId)
    if (!folder) throw new Error('This project is no longer in the Inbox.')
    if (folder.target.kind === 'sandbox') throw new Error('Invalid project.')
    return sandboxes().manager.availability(folder.target)
  })
  handle<void, SandboxSummary[]>(IpcChannels.sandboxList, async () =>
    (await sandboxes().manager.list()).map((summary) => ({ ...summary, threadIds: sandboxThreads(summary.sandboxId) })))
  handle<SandboxRef, SandboxState>(IpcChannels.sandboxState, (req) => sandboxes().manager.state(sandboxOf(req)))
  handle<SandboxRef & { id: string; decision: SandboxDecision }, void>(IpcChannels.sandboxDecide, (req) =>
    sandboxes().manager.decide(sandboxOf(req), req.id, req.decision))
  handle<SandboxRef & { allow: SandboxRule[] }, void>(IpcChannels.sandboxSetRules, (req) =>
    sandboxes().manager.setRules(sandboxOf(req), req.allow))
  handle<SandboxRef & { on: boolean }, void>(IpcChannels.sandboxSetDirectModel, (req) =>
    sandboxes().manager.setDirectModel(sandboxOf(req), req.on))
  handle<SandboxRef & { newBranch?: boolean }, SandboxExportResult>(IpcChannels.sandboxExport, (req) => sandboxes().manager.exportChanges(sandboxOf(req), req.newBranch === true))
  handle<{ sandboxId: string }, SandboxDiskUsage>(IpcChannels.sandboxDiskUsage, (req) => sandboxes().manager.diskUsage(req.sandboxId))
  handle<{ sandboxId: string }, SandboxModelProvider[]>(IpcChannels.sandboxModels, (req) => sandboxes().manager.models(req.sandboxId))
  handle<{ sandboxId: string; restart: boolean }, void>(IpcChannels.sandboxUpdateModels, (req) => sandboxes().manager.updateModels(req.sandboxId, req.restart))
  handle<SandboxRef, void>(IpcChannels.sandboxStart, (req) => sandboxes().manager.start(sandboxOf(req)))
  handle<SandboxRef, void>(IpcChannels.sandboxStop, (req) => sandboxes().manager.stop(sandboxOf(req)))
  // The sandbox first, so that when Docker cannot remove it, it and its threads all stay.
  handle<{ sandboxId: string }, string[]>(IpcChannels.sandboxRemove, async (req) => {
    await sandboxes().manager.remove(req.sandboxId)
    // Include joins and forks that finished while deletion waited for the sandbox.
    const threads = sandboxThreads(req.sandboxId)
    for (const id of threads) await chat.forgetThread(id)
    inbox.threadLinks?.sweep()
    return threads
  })
  handle<AgentTerminalClaim, void>(IpcChannels.agentTerminalClaim, async (req) => {
    if (!agentTerminals) throw new Error('The MDE MCP is not available in this build.')
    await agentTerminals.claim(req)
  })
  handle<AgentTerminalRefusal, void>(IpcChannels.agentTerminalRefuse, (req) => agentTerminals?.refuse(req))
  handle<AgentTerminalDecision, void>(IpcChannels.agentTerminalDecide, (req) => agentTerminals?.decide(req))

  // Panes put into messages: main keeps which pane and shell a ref names, and asks the window what it shows.
  const terminalReferences = inbox.terminalReferences
  terminalReferences?.attach({
    send: (request) => {
      const contents = security.getWebContents()
      if (!contents || contents.isDestroyed()) return false
      contents.send(IpcEvents.terminalRead, request)
      return true
    },
    shellId: (terminalId) => ptyManager.shellId(terminalId),
    now: () => Date.now(),
  })
  handle<TerminalReferenceCreateRequest, TerminalReferenceCreated>(IpcChannels.terminalReferenceCreate, async (req) => {
    if (!terminalReferences) throw new Error('Terminals cannot be put into messages in this build.')
    return terminalReferences.create(req.terminalId, req.title)
  })
  handle<{ ref: string }, { terminalId: string } | null>(IpcChannels.terminalReferenceResolve, async (req) => {
    const entry = await terminalReferences?.resolve(req.ref)
    return entry ? { terminalId: entry.terminalId } : null
  })
  handle<{ terminalIds: string[] }, void>(IpcChannels.terminalReferenceForget, (req) => {
    terminalReferences?.forget(req.terminalIds)
  })
  handle<TerminalReadAnswer, void>(IpcChannels.terminalReadAnswer, (req) => terminalReferences?.answer(req))

  handle<ChatConfigureRequest, void>(IpcChannels.chatConfigure, (req) => chat.configure(req.executable))
  handle<ChatOptionsRequest, ChatOptions>(IpcChannels.chatOptions, (req) => chat.chatOptions(req))
  handle<ChatCreateRequest, InboxThread>(IpcChannels.chatCreate, (req) => chat.create(req))
  const inboxGitRoot = (threadId: string): GitPlace => {
    const thread = inboxRecorder.list().find((item) => item.id === threadId)
    // A sandbox thread's checkout is in its container: Git runs there (read-only), never on this computer.
    if (thread?.target.kind === 'sandbox') {
      const manager = inbox.sandboxes?.manager
      if (!manager) throw new Error('Sandboxes are not available here.')
      const sandbox = thread.target.sandbox
      return { kind: 'sandbox', sandbox, path: thread.directory, runner: (priority) => manager.gitRunner(sandbox, priority) }
    }
    const session = chat.fileRoot(threadId)
    if (!session) throw new Error('This thread is no longer in the Inbox.')
    return session
  }
  handle<InboxChangesRequest, InboxChangesResponse>(IpcChannels.inboxChanges, (req) => readInboxGitChanges(inboxGitRoot(req.threadId), req.details))
  handle<InboxChangeDiffRequest, InboxChangeDiff>(IpcChannels.inboxChangeDiff, (req) => readInboxGitDiff(inboxGitRoot(req.threadId), req.path))
  /**
   * The checkout a Git graph request names: a thread's recorded directory, or a live terminal's
   * current directory, verified on disk as for the terminal's Git chip. The renderer never names a path.
   */
  const gitGraphRoot = async (req: GitRootRequest): Promise<GitPlace> => {
    if ('threadId' in req) return inboxGitRoot(req.threadId)
    const terminal = ptyManager.terminalInfo(req.terminalId)
    if (!terminal) throw new Error('This terminal is no longer running.')
    const session = await getShellSession(terminal.sessionId)
    const directory = session && terminal.directory ? await verifiedDirectory(session, terminal.directory) : null
    if (!session || !directory) throw new Error('The folder of this terminal could not be found.')
    return { ...session, path: directory }
  }
  handle<GitGraphRequest, InboxGitGraph>(IpcChannels.gitGraph, async (req) => {
    const root = await gitGraphRoot(req)
    if (!req.threads) return readInboxGitGraph(root, req.limit, req.scope)
    return readInboxGitGraphWithThreads(root, req.limit, req.scope, inboxRecorder.list(), 'threadId' in req ? req.threadId : undefined)
  })
  handle<GitCommitRequest, InboxGitCommitDetails>(IpcChannels.gitCommit, async (req) => readInboxGitCommit(await gitGraphRoot(req), req.hash))
  handle<GitFetchRequest, InboxGitFetchResult>(IpcChannels.gitFetch, async (req) => {
    if (!('folderId' in req)) return fetchInboxGit(await gitGraphRoot(req))
    const folder = chat.fileRoot(req.folderId)
    if (!folder) throw new Error('This folder is no longer in the Inbox.')
    return fetchInboxGit(folder)
  })
  handle<GitRootRequest, InboxChangesResponse>(IpcChannels.gitChanges, async (req) => readInboxGitChanges(await gitGraphRoot(req), true))
  handle<GitCommitDiffRequest, InboxChangeDiff>(IpcChannels.gitCommitDiff, async (req) => {
    const { hash, path, ...root } = req
    return readInboxGitCommitDiff(await gitGraphRoot(root), hash, path)
  })
  handle<GitRootRequest & { path: string }, InboxChangeDiff>(IpcChannels.gitChangeDiff, async (req) => {
    const { path, ...root } = req
    return readInboxGitDiff(await gitGraphRoot(root), path)
  })
  handle<ChatMessagesRequest, ChatMessagesPage>(IpcChannels.chatMessages, (req) => chat.messages(req))
  handle<ChatSearchRequest, ChatSearchResponse>(IpcChannels.chatSearch, (req) => chat.search(req))
  handle<ChatFilesRequest, ChatFileEntry[]>(IpcChannels.chatFiles, (req) => chat.files(req))
  handle<ChatFilesCheckRequest, ChatFileEntry[]>(IpcChannels.chatFilesCheck, (req) => chat.checkFiles(req))
  handle<void, ChatDraftList>(IpcChannels.chatDrafts, () => chat.drafts())
  handle<ChatImageRequest, ImageReadResponse>(IpcChannels.chatImage, (req) => chat.image(req))
  handle<ChatDraftRequest, ChatDraft>(IpcChannels.chatDraft, async (req) => chat.draft(req, req.action === 'tree' ? await fileRoot(req) : undefined))
  handle<ChatSendRequest, ChatPendingMessage | null>(IpcChannels.chatSend, (req) => chat.send(req))
  handle<ChatDiscardPendingRequest, void>(IpcChannels.chatDiscardPending, (req) => chat.discardPending(req))
  handle<ChatSetDeliveryRequest, void>(IpcChannels.chatSetDelivery, (req) => chat.setDelivery(req))
  handle<ChatSideAskRequest, ChatSideTurn | null>(IpcChannels.chatSideAsk, (req) => chat.askSideChat(req))
  handle<ChatSideRequest, void>(IpcChannels.chatSideStop, (req) => chat.stopSideChat(req))
  handle<ChatThreadRequest, ChatSideTurn[]>(IpcChannels.chatSideTurns, (req) => chat.sideTurns(req))
  handle<ChatSideRequest, void>(IpcChannels.chatSideDelete, (req) => chat.deleteSideChat(req))
  handle<ChatSuggestRequest, ChatSuggestion>(IpcChannels.chatSuggest, (req) => chat.suggest(req))
  handle<ChatMcpRequest, ChatMcpState>(IpcChannels.chatMcp, (req) => chat.mcpList(req))
  handle<ChatUsageRequest, ChatUsageState>(IpcChannels.chatUsage, (req) => chat.usage(req))
  handle<ChatUsageHistoryRequest, ChatUsageHistory>(IpcChannels.chatUsageHistory, (req) => chat.usageHistory(req))
  handle<ChatMcpSetRequest, void>(IpcChannels.chatMcpSet, (req) => chat.mcpSetEnabled(req))
  handle<ChatThreadRequest, void>(IpcChannels.chatInterrupt, (req) => chat.interrupt(req.threadId))
  handle<ChatThreadRequest, void>(IpcChannels.chatCompact, (req) => chat.compact(req.threadId))
  handle<ChatThreadRequest, ChatGoal | null>(IpcChannels.chatGoal, (req) => chat.goal(req.threadId))
  handle<ChatThreadRequest & { taskId: string }, void>(IpcChannels.chatBackgroundStop, (req) => chat.stopBackgroundTask(req.threadId, req.taskId))
  handle<ChatThreadRequest, ChatBackgroundState>(IpcChannels.chatBackground, (req) => chat.backgroundTasks(req.threadId))
  handle<ChatGoalRequest, void>(IpcChannels.chatGoalSet, (req) => chat.setGoal(req))
  handle<ChatThreadRequest, void>(IpcChannels.chatRedo, (req) => chat.redo(req.threadId))
  handle<ChatRevertRequest, ChatRevert>(IpcChannels.chatRevert, (req) => chat.revert(req))
  handle<ChatForkRequest, ChatForkResult>(IpcChannels.chatFork, (req) => chat.fork(req))
  handle<ChatPermissionModeRequest, InboxThread>(IpcChannels.chatPermissionMode, (req) => chat.setPermissionMode(req))
  handle<ChatThreadRequest, void>(IpcChannels.chatRegenerateTitle, (req) => chat.regenerateTitle(req.threadId))
  handle<ChatThreadRequest, ChatRequests>(IpcChannels.chatRequests, (req) => chat.requests(req.threadId))
  handle<ChatPermissionReplyRequest, void>(IpcChannels.chatPermissionReply, (req) => chat.replyPermission(req))
  handle<ChatSavedPermissionsRequest, ChatSavedPermissions>(IpcChannels.chatSavedPermissions, (req) => chat.savedPermissions(req))
  handle<ChatSavedPermissionRemoveRequest, void>(IpcChannels.chatSavedPermissionRemove, (req) => chat.removeSavedPermission(req))
  handle<ChatFormReplyRequest, void>(IpcChannels.chatFormReply, (req) => chat.replyForm(req))
  handle<ChatThreadRequest, void>(IpcChannels.chatSubscribe, (req) => chat.subscribe(req.threadId))
  handle<ChatThreadRequest, void>(IpcChannels.chatUnsubscribe, (req) => chat.unsubscribe(req.threadId))
  handle<ChatSubagentRequest, void>(IpcChannels.chatWatchSubagent, (req) => chat.watchSubagent(req.threadId, req.sessionId))
  handle<ChatSubagentRequest, void>(IpcChannels.chatUnwatchSubagent, (req) => chat.unwatchSubagent(req.threadId, req.sessionId))
  handle<ChatSubagentRequest, void>(IpcChannels.chatStopSubagent, (req) => chat.stopSubagent(req.threadId, req.sessionId))

  handle<{ active: boolean }, void>(IpcChannels.liveWatch, ({ active }) => chat.watchLive(active))

  handle<WindowChromeColors, void>(IpcChannels.windowChromeSet, (req) => titleBar.setColors(req))

  handle<TaskbarAttentionRequest, void>(IpcChannels.attentionUpdate, (req) => taskbar?.update(req))
  handle<void, void>(IpcChannels.attentionBeep, () => shell.beep())
  handle<void, DesktopToastsAvailability>(IpcChannels.desktopToastsState, () => ({
    available: Boolean(desktopToasts),
    focused: desktopToasts?.focused() ?? true,
  }))
  handle<DesktopToastsUpdate, void>(IpcChannels.desktopToastsUpdate, (req) => desktopToasts?.update(req.toasts))
  handle<{ active: boolean }, void>(IpcChannels.terminalKeyActive, ({ active }) => terminalKey?.setActive(active))
  handle<{ setting: WindowSetting; value: string | null }, void>(IpcChannels.windowSettingsSave, ({ setting, value }) => inbox.saveWindowSetting?.(setting, value))
  handle<{ overrides: ShortcutOverrides }, void>(IpcChannels.shortcutsSet, ({ overrides }) => shortcutKeys?.setOverrides(overrides))
  handle<{ active: boolean }, void>(IpcChannels.shortcutsRecording, ({ active }) => shortcutKeys?.setRecording(active))
  handle<{ open: boolean }, void>(IpcChannels.fileViewerOpen, ({ open }) => fileViewerKey?.setOpen(open))
  handle<{ active: boolean }, void>(IpcChannels.inboxComposerKeyActive, ({ active }) => composerKey?.setActive(active))
  handle<{ active: boolean }, void>(IpcChannels.todoKeyActive, ({ active }) => todoKey?.setActive(active))

  // The MDE browser. Without one (no window yet), the calls fail rather than pretend.
  const browserOnly = (): MdeBrowser => {
    if (!browser) throw new Error('The MDE browser is not available.')
    return browser
  }
  handle<{ enabled: boolean }, BrowserState>(IpcChannels.browserSetEnabled, ({ enabled }) => browserOnly().setEnabled(enabled))
  handle<{ allowed: boolean }, BrowserState>(IpcChannels.browserSetWebRTC, ({ allowed }) => browserOnly().setWebRTC(allowed))
  handle<void, BrowserState>(IpcChannels.browserState, () => browserOnly().state())
  handle<{ url: string }, BrowserState>(IpcChannels.browserOpen, ({ url }) => browserOnly().open(url))
  handle<void, BrowserState>(IpcChannels.browserNewTab, () => browserOnly().newTab())
  handle<{ tabId: string; url: string }, BrowserState>(IpcChannels.browserNavigate, ({ tabId, url }) => browserOnly().navigate(tabId, url))
  handle<{ tabId: string; action: BrowserAction }, void>(IpcChannels.browserAction, ({ tabId, action }) => browserOnly().act(tabId, action))
  handle<{ tabId: string }, BrowserState>(IpcChannels.browserSelect, ({ tabId }) => browserOnly().select(tabId))
  handle<{ tabId: string }, BrowserState>(IpcChannels.browserClose, ({ tabId }) => browserOnly().close(tabId))
  handle<{ bounds: BrowserBounds | null }, void>(IpcChannels.browserBounds, ({ bounds }) => browserOnly().setBounds(bounds))
  handle<{ host: string }, BrowserState>(IpcChannels.browserAllowHost, ({ host }) => browserOnly().allowHost(host))
  handle<{ host: string }, BrowserState>(IpcChannels.browserRemoveHost, ({ host }) => browserOnly().removeHost(host))
  handle<void, void>(IpcChannels.browserClearData, () => browserOnly().clearData())
  handle<void, BrowserHistoryEntry[]>(IpcChannels.browserHistory, () => browserOnly().history())

  handle<InboxTerminalSettings, InboxTerminalConfiguration>(IpcChannels.ptyConfigureInbox, async (req) => {
    if (process.platform !== 'win32' && req.distro !== null) throw new Error('WSL is only available on Windows.')
    const pending = Symbol()
    pendingInboxConfiguration = pending
    const distros = process.platform === 'win32' ? await listDistros() : []
    const next = inboxTerminalSession(process.platform, distros, req.distro)
    if (req.distro !== null && !next) throw new Error(`The WSL distribution ${req.distro} was not found.`)
    const current = await getShellSession(INBOX_TERMINAL_SESSION_ID)
    if (pendingInboxConfiguration !== pending) throw new Error('The sidebar terminal selection changed. Try again.')
    const changed = current?.kind !== next?.kind || current?.distro !== next?.distro
    if (changed) {
      // Invalidate launches still checking a directory before stopping the old shells.
      inboxTerminalGeneration++
      const hasShells = Object.keys(ptyManager.statuses()).some((id) =>
        ptyManager.terminalInfo(id)?.sessionId === INBOX_TERMINAL_SESSION_ID)
      // At startup, saved directories already carry their distro; preserve matching ones.
      if (hasShells) ptyManager.disposeForSourceSession(INBOX_TERMINAL_SESSION_ID)
      inbox.agentTerminals?.forgetAll()
    }
    getShellSession.setInboxSession(next)
    return { session: next, changed }
  })

  handle<EnsurePtyRequest, PtyStatus>(IpcChannels.ptyEnsure, async (req) => {
    const pending = Symbol()
    const generation = inboxTerminalGeneration
    pendingEnsures.set(req.terminalId, pending)
    try {
      const session = await getShellSession(req.sessionId)
      if (!session) return 'none'
      const launch = await paneLaunch(req, session)
      if (pendingEnsures.get(req.terminalId) !== pending ||
        (req.sessionId === INBOX_TERMINAL_SESSION_ID && generation !== inboxTerminalGeneration)) return 'none'
      return ptyManager.ensure(
        req.terminalId,
        session,
        req.size,
        validateTerminalPalette(req.palette),
        launch
      )
    } finally {
      if (pendingEnsures.get(req.terminalId) === pending) pendingEnsures.delete(req.terminalId)
    }
  })
  handle<RestartPtyRequest, PtyStatus>(IpcChannels.ptyRestart, async (req) => {
    const pending = Symbol()
    const generation = inboxTerminalGeneration
    pendingEnsures.set(req.terminalId, pending)
    try {
      const session = await getShellSession(req.sessionId)
      if (!session) return 'none'
      const launch = await paneLaunch(req, session, true)
      if (pendingEnsures.get(req.terminalId) !== pending ||
        (req.sessionId === INBOX_TERMINAL_SESSION_ID && generation !== inboxTerminalGeneration)) return 'none'
      return ptyManager.restart(
        req.terminalId,
        session,
        req.size,
        validateTerminalPalette(req.palette),
        launch
      )
    } finally {
      if (pendingEnsures.get(req.terminalId) === pending) pendingEnsures.delete(req.terminalId)
    }
  })
  handle<WritePtyRequest, void>(IpcChannels.ptyWrite, (req) => {
    ptyManager.write(req.terminalId, req.data)
  })
  handle<ResizePtyRequest, void>(IpcChannels.ptyResize, (req) => {
    ptyManager.resize(req.terminalId, req.size)
  })
  handle<UpdatePtyPaletteRequest, void>(IpcChannels.ptyPalette, (req) => {
    ptyManager.setPalette(req.terminalId, validateTerminalPalette(req.palette))
  })
  handle<string, void>(IpcChannels.ptyDispose, (sessionId) => {
    pendingEnsures.delete(sessionId)
    inbox.agentTerminals?.forget(sessionId)
    ptyManager.dispose(sessionId)
  })
  handle<void, Record<string, PtyStatus>>(IpcChannels.ptyStatuses, () => ptyManager.statuses())
  handle<void, Record<string, string>>(IpcChannels.ptyDirectories, () => ptyManager.directories())
  handle<DropPtyFilesRequest, PtyDropResult>(IpcChannels.ptyDropFiles, async (req) => {
    if (
      !req ||
      typeof req.terminalId !== 'string' ||
      !Array.isArray(req.files) ||
      !req.files.every(isDropPtyFile) ||
      (req.treeEntry !== undefined && (
        !req.treeEntry ||
        typeof req.treeEntry.sessionId !== 'string' ||
        typeof req.treeEntry.path !== 'string' ||
        req.treeEntry.path.length === 0 ||
        !isSafeRelativePath(req.treeEntry.path)
      )) ||
      !isTerminalDropMode(req.mode)
    ) {
      throw new Error('Invalid terminal file drop.')
    }

    const droppedFiles = req.treeEntry
      ? [...req.files, { name: req.treeEntry.path.split('/').pop()! }]
      : req.files
    const terminal = ptyManager.terminalInfo(req.terminalId)
    if (!terminal || ptyManager.status(req.terminalId) !== 'running') {
      return terminalDropUnavailable(droppedFiles)
    }

    const session = await getShellSession(terminal.sessionId)
    if (!session) return terminalDropUnavailable(droppedFiles)

    const files = [...req.files]
    if (req.treeEntry) {
      const source = await fileRoot(req.treeEntry)
      files.push(await fileTreeDropFile(source, req.treeEntry.path, process.platform))
    }
    return resolveTerminalDrop(session, process.platform, files, req.mode)
  })

  handle<void, boolean>(IpcChannels.wslAvailable, () => isWslAvailable())
  handle<void, Distro[]>(IpcChannels.wslDistros, () => listDistros())
  handle<{ enabled: boolean }, void>(IpcChannels.wslResourcesWatch, ({ enabled }) => wslResources?.setEnabled(enabled))

  handle<void, string | null>(IpcChannels.pathBrowse, async (_req, event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })

  handle<ResolvePathRequest, PathResolution>(IpcChannels.pathResolve, (req) =>
    resolveForTarget(req.kind, req.distro, req.rawPath)
  )
  handle<ValidatePathRequest, PathCheckResult>(IpcChannels.pathValidate, (req) => validatePath(req))
  handle<ListWslDirectoriesRequest, WslDirectoryListing>(IpcChannels.pathListWslDirectories, (req) => listWslDirectories(req))
  handle<string, void>(IpcChannels.pathRevealTerminal, async (terminalId) => {
    const terminal = ptyManager.terminalInfo(terminalId)
    if (!terminal?.directory) return

    const session = await getShellSession(terminal.sessionId)
    if (!session || !canRevealSession(session)) return

    const directory = await verifiedDirectory(session, terminal.directory)
    if (!directory) return

    await revealDirectory(session, directory)
  })
  handle<string, void>(IpcChannels.pathOpenTerminalInVsCode, async (terminalId) => {
    const terminal = ptyManager.terminalInfo(terminalId)
    if (!terminal?.directory) return

    const session = await getShellSession(terminal.sessionId)
    if (!session || !canOpenSessionInVsCode(session)) return

    const directory = await verifiedDirectory(session, terminal.directory)
    if (!directory) return

    await openDirectoryInVsCode(session, directory)
  })
  // The folder of an Inbox thread or project. Main resolves the ID from the Inbox store, so the renderer
  // never names a path, and the folder is verified like a terminal's before it reaches the desktop.
  const inboxDirectory = async (id: string, allowed: (session: Session) => boolean): Promise<{ session: Session; directory: string } | null> => {
    const root = chat.fileRoot(id)
    if (!root || !allowed(root)) return null
    const directory = await verifiedDirectory(root, root.path)
    return directory ? { session: root, directory } : null
  }
  handle<string, void>(IpcChannels.pathRevealInbox, async (id) => {
    const folder = await inboxDirectory(id, canRevealSession)
    if (folder) await revealDirectory(folder.session, folder.directory)
  })
  handle<string, void>(IpcChannels.pathOpenInboxInVsCode, async (id) => {
    const folder = await inboxDirectory(id, canOpenSessionInVsCode)
    if (folder) await openDirectoryInVsCode(folder.session, folder.directory)
  })
  // A folder the Files tree shows, named relative to the tree's root like a listing. Both ends are resolved
  // to their real paths, so a folder that is (or was swapped for) a link out of the root is refused.
  const treeFolder = async (
    req: FilesListRequest,
    allowed: (session: Session) => boolean = () => true,
  ): Promise<{ context: DirectoryContext; directory: string } | null> => {
    if (!isSafeRelativePath(req.path)) throw new Error('Invalid folder request.')
    const context = await fileRoot(req)
    if (!allowed(context)) return null
    const root = await realDirectory(context, context.path)
    if (!root) return null
    const directory = req.path ? await realDirectory(context, treeFolderPath(context, req.path)) : root
    if (!directory || !isWithinRoot(context.kind, root, directory)) {
      console.warn('[path] not using a Files tree folder outside its root')
      return null
    }
    return { context, directory }
  }
  handle<FilesListRequest, void>(IpcChannels.pathRevealTreeFolder, async (req) => {
    const folder = await treeFolder(req, canRevealSession)
    if (folder) await revealDirectory(folder.context, folder.directory)
  })
  // The new terminal's shell starts there through the saved-directory record, which the launch checks again.
  handle<StartTerminalInFolderRequest, void>(IpcChannels.ptyStartInFolder, async (req) => {
    if (!req.terminalId.startsWith(`${req.sessionId}:tab:`)) {
      throw new Error('Invalid terminal.')
    }
    if (ptyManager.terminalInfo(req.terminalId)) throw new Error('That terminal is already running.')
    const session = await getShellSession(req.sessionId)
    if (!session) throw new Error('Session no longer exists.')
    const folder = await treeFolder(req.folder)
    if (!folder) throw new Error('Folder not found.')
    if (folder.context.kind !== session.kind || (session.kind === 'wsl' && folder.context.distro !== session.distro)) {
      throw new Error(`This folder is ${environmentName(folder.context)}, but the terminal runs ${environmentName(session)}.`)
    }
    ptyManager.rememberDirectory(req.terminalId, session, folder.directory)
  })

  handle<GitTerminalInfoRequest, GitTerminalInfoResponse | null>(
    IpcChannels.gitTerminalInfo,
    async (req) => {
      if (!req || typeof req.terminalId !== 'string' || !req.terminalId) {
        throw new Error('Invalid terminal Git request.')
      }

      const terminal = ptyManager.terminalInfo(req.terminalId)
      if (!terminal) return null

      const session = await getShellSession(terminal.sessionId)
      if (!session) return null

      const candidateDirectory = terminal.directory
      if (!candidateDirectory) return null
      const directory = await verifiedDirectory(session, candidateDirectory)
      if (!directory) return null

      try {
        return { ...await readGitTerminalInfo(session, directory), directory: candidateDirectory }
      } catch {
        // Terminal metadata is intentionally best-effort. The header should
        // disappear when Git cannot read the current directory.
        return null
      }
    }
  )

  /** A sandbox thread's folder is inside its container: the tree and viewer read it there, with the same checks. */
  const sandboxFiles = async ({ sessionId }: { sessionId: string }): Promise<CommandFolder | null> => {
    // Without sandboxes (a build or test without them) a sandbox thread's ID resolves to nothing, as before.
    if (!inbox.sandboxes) return null
    const thread = inboxRecorder.list().find((item) => item.id === sessionId)
    if (thread?.target.kind !== 'sandbox') return null
    return inbox.sandboxes.manager.files(thread.target.sandbox)
  }

  handle<FilesListRequest, FileTreeListResponse>(IpcChannels.filesList, async (req) => {
    const sandbox = await sandboxFiles(req)
    if (sandbox) return listCommandFolder(sandbox, req.path)
    return listSessionDirectory(await fileRoot(req), req.path)
  })

  handle<FilesReadRequest, FileReadResponse>(IpcChannels.filesRead, async (req) => {
    const sandbox = await sandboxFiles(req)
    if (sandbox) return readCommandFolderFile(sandbox, req.path)
    return readSessionFile(await fileRoot(req), req.path)
  })

  handle<FilesImageRequest, ImageReadResponse>(IpcChannels.filesImage, async (req) => {
    const sandbox = await sandboxFiles(req)
    if (sandbox) return readCommandFolderImage(sandbox, req.path)
    return readSessionImage(await fileRoot(req), req.path)
  })
}
