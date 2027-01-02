import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IpcChannels, IpcEvents, type RendererApi, type WslResourceSample } from '@shared/ipc'
import type { AgentTerminalOpenRequest } from '@shared/mde-mcp'
import type { TerminalReadRequest } from '@shared/terminal-references'
import type { InboxAutomation } from '@shared/automations'
import type { BrowserState } from '@shared/browser'
import type { LiveActivity } from '@shared/live'
import type { SandboxState } from '@shared/sandbox'
import { WINDOW_SETTINGS_LOAD, type WindowSettings } from '@shared/window-settings'
import type {
  ChatEvent,
  InboxThread,
  PtyDataChunk,
  PtyDirectoryUpdate,
  PtyExitInfo,
} from '@shared/types'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.off(channel, wrapped)
}

const api: RendererApi = {
  windowSettings: {
    initial: (ipcRenderer.sendSync(WINDOW_SETTINGS_LOAD) as WindowSettings | null) ?? {},
    save: (setting, value) => ipcRenderer.invoke(IpcChannels.windowSettingsSave, { setting, value }),
  },
  voice: {
    onInterrupted: (listener) => subscribe(IpcEvents.voiceInterrupted, listener),
    model: (action) => ipcRenderer.invoke(IpcChannels.voiceModel, action),
    gpuStatus: () => ipcRenderer.invoke(IpcChannels.voiceGpuStatus),
    devices: () => ipcRenderer.invoke(IpcChannels.voiceDevices),
    start: (options) => ipcRenderer.invoke(IpcChannels.voiceStart, options),
    level: () => ipcRenderer.invoke(IpcChannels.voiceLevel),
    stop: () => ipcRenderer.invoke(IpcChannels.voiceStop),
    cancel: () => ipcRenderer.invoke(IpcChannels.voiceCancel),
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke(IpcChannels.clipboardWriteText, text),
    writeImage: (png) => ipcRenderer.invoke(IpcChannels.clipboardWriteImage, png),
    paste: () => ipcRenderer.invoke(IpcChannels.clipboardPaste)
  },
  app: {
    info: () => ipcRenderer.invoke(IpcChannels.appInfo)
  },
  platform: {
    info: () => ipcRenderer.invoke(IpcChannels.platformInfo)
  },
  todoProjects: {
    create: (input) => ipcRenderer.invoke(IpcChannels.todoProjectsCreate, input),
    update: (req) => ipcRenderer.invoke(IpcChannels.todoProjectsUpdate, req),
    remove: (id) => ipcRenderer.invoke(IpcChannels.todoProjectsRemove, id)
  },
  todoTasks: {
    create: (input) => ipcRenderer.invoke(IpcChannels.todoTasksCreate, input),
    update: (req) => ipcRenderer.invoke(IpcChannels.todoTasksUpdate, req),
    move: (req) => ipcRenderer.invoke(IpcChannels.todoTasksMove, req),
    remove: (id) => ipcRenderer.invoke(IpcChannels.todoTasksRemove, id)
  },
  workspace: {
    list: () => ipcRenderer.invoke(IpcChannels.workspaceList)
  },
  pty: {
    startInFolder: (req) => ipcRenderer.invoke(IpcChannels.ptyStartInFolder, req),
    configureInbox: (req) => ipcRenderer.invoke(IpcChannels.ptyConfigureInbox, req),
    ensure: (req) => ipcRenderer.invoke(IpcChannels.ptyEnsure, req),
    write: (req) => ipcRenderer.invoke(IpcChannels.ptyWrite, req),
    resize: (req) => ipcRenderer.invoke(IpcChannels.ptyResize, req),
    setPalette: (req) => ipcRenderer.invoke(IpcChannels.ptyPalette, req),
    restart: (req) => ipcRenderer.invoke(IpcChannels.ptyRestart, req),
    dispose: (sessionId) => ipcRenderer.invoke(IpcChannels.ptyDispose, sessionId),
    statuses: () => ipcRenderer.invoke(IpcChannels.ptyStatuses),
    directories: () => ipcRenderer.invoke(IpcChannels.ptyDirectories),
    dropFiles: ({ terminalId, files, uriList, treeEntry, mode }) => {
      const hasMatchingUriList = uriList !== undefined && uriList.length === files.length
      const descriptors = files.map((file, index) => {
        let nativePath: string | undefined
        try {
          const path = webUtils.getPathForFile(file)
          if (path) nativePath = path
        } catch {
          // The URI fallback below handles file-manager drops on Electron builds
          // that do not expose a native path for a disk-backed File.
        }

        return {
          name: file.name || `Dropped file ${index + 1}`,
          ...(nativePath ? { nativePath } : {}),
          ...(!nativePath && hasMatchingUriList && uriList[index]
            ? { fileUri: uriList[index] }
            : {})
        }
      })

      return ipcRenderer.invoke(IpcChannels.ptyDropFiles, {
        terminalId,
        files: descriptors,
        treeEntry,
        mode
      })
    },
    onData: (listener) => subscribe<PtyDataChunk>(IpcEvents.ptyData, listener),
    onDirectory: (listener) => subscribe<PtyDirectoryUpdate>(IpcEvents.ptyDirectory, listener),
    onExit: (listener) => subscribe<PtyExitInfo>(IpcEvents.ptyExit, listener)
  },
  wsl: {
    available: () => ipcRenderer.invoke(IpcChannels.wslAvailable),
    distros: () => ipcRenderer.invoke(IpcChannels.wslDistros),
    watchResources: (enabled) => ipcRenderer.invoke(IpcChannels.wslResourcesWatch, { enabled }),
    onResources: (listener) => subscribe<WslResourceSample>(IpcEvents.wslResources, listener)
  },
  paths: {
    browse: () => ipcRenderer.invoke(IpcChannels.pathBrowse),
    resolve: (req) => ipcRenderer.invoke(IpcChannels.pathResolve, req),
    validate: (req) => ipcRenderer.invoke(IpcChannels.pathValidate, req),
    listWslDirectories: (req) => ipcRenderer.invoke(IpcChannels.pathListWslDirectories, req),
    revealTerminal: (terminalId) =>
      ipcRenderer.invoke(IpcChannels.pathRevealTerminal, terminalId),
    openTerminalInVsCode: (terminalId) =>
      ipcRenderer.invoke(IpcChannels.pathOpenTerminalInVsCode, terminalId),
    revealInbox: (id) => ipcRenderer.invoke(IpcChannels.pathRevealInbox, id),
    openInboxInVsCode: (id) => ipcRenderer.invoke(IpcChannels.pathOpenInboxInVsCode, id),
    revealTreeFolder: (req) => ipcRenderer.invoke(IpcChannels.pathRevealTreeFolder, req)
  },
  git: {
    terminalInfo: (req) => ipcRenderer.invoke(IpcChannels.gitTerminalInfo, req),
    graph: (req) => ipcRenderer.invoke(IpcChannels.gitGraph, req),
    commit: (req) => ipcRenderer.invoke(IpcChannels.gitCommit, req),
    fetch: (req) => ipcRenderer.invoke(IpcChannels.gitFetch, req),
    changes: (req) => ipcRenderer.invoke(IpcChannels.gitChanges, req),
    changeDiff: (req) => ipcRenderer.invoke(IpcChannels.gitChangeDiff, req),
    commitDiff: (req) => ipcRenderer.invoke(IpcChannels.gitCommitDiff, req)
  },
  files: {
    list: (req) => ipcRenderer.invoke(IpcChannels.filesList, req),
    read: (req) => ipcRenderer.invoke(IpcChannels.filesRead, req),
    image: (req) => ipcRenderer.invoke(IpcChannels.filesImage, req)
  },
  inbox: {
    changes: (req) => ipcRenderer.invoke(IpcChannels.inboxChanges, req),
    changeDiff: (req) => ipcRenderer.invoke(IpcChannels.inboxChangeDiff, req),
    list: () => ipcRenderer.invoke(IpcChannels.inboxList),
    setRead: (req) => ipcRenderer.invoke(IpcChannels.inboxSetRead, req),
    setArchived: (req) => ipcRenderer.invoke(IpcChannels.inboxSetArchived, req),
    setPinned: (req) => ipcRenderer.invoke(IpcChannels.inboxSetPinned, req),
    previews: (req) => ipcRenderer.invoke(IpcChannels.inboxPreviews, req),
    setSnoozed: (req) => ipcRenderer.invoke(IpcChannels.inboxSetSnoozed, req),
    setCustomTitle: (req) => ipcRenderer.invoke(IpcChannels.inboxSetCustomTitle, req),
    remove: (req) => ipcRenderer.invoke(IpcChannels.inboxRemove, req),
    onChanged: (listener) => subscribe<InboxThread>(IpcEvents.inboxChanged, listener),
    folders: () => ipcRenderer.invoke(IpcChannels.inboxFolders),
    onFoldersChanged: (listener) => subscribe<void>(IpcEvents.inboxFoldersChanged, () => listener()),
    addFolder: (req) => ipcRenderer.invoke(IpcChannels.inboxFoldersAdd, req),
    updateFolder: (req) => ipcRenderer.invoke(IpcChannels.inboxFoldersUpdate, req),
    removeFolder: (req) => ipcRenderer.invoke(IpcChannels.inboxFoldersRemove, req),
    setComposer: (req) => ipcRenderer.invoke(IpcChannels.inboxComposerSet, req),
    gitInfo: (req) => ipcRenderer.invoke(IpcChannels.inboxGitInfo, req),
    folderStatus: (req) => ipcRenderer.invoke(IpcChannels.inboxFolderStatus, req),
    worktrees: () => ipcRenderer.invoke(IpcChannels.inboxWorktrees),
    removeWorktree: (req) => ipcRenderer.invoke(IpcChannels.inboxWorktreeRemove, req)
  },
  chat: {
    stopBackgroundTask: (req) => ipcRenderer.invoke(IpcChannels.chatBackgroundStop, req),
    backgroundTasks: (req) => ipcRenderer.invoke(IpcChannels.chatBackground, req),
    draft: (req) => ipcRenderer.invoke(IpcChannels.chatDraft, req),
    image: (req) => ipcRenderer.invoke(IpcChannels.chatImage, req),
    drafts: () => ipcRenderer.invoke(IpcChannels.chatDrafts),
    configure: (req) => ipcRenderer.invoke(IpcChannels.chatConfigure, req),
    options: (req) => ipcRenderer.invoke(IpcChannels.chatOptions, req),
    create: (req) => ipcRenderer.invoke(IpcChannels.chatCreate, req),
    messages: (req) => ipcRenderer.invoke(IpcChannels.chatMessages, req),
    search: (req) => ipcRenderer.invoke(IpcChannels.chatSearch, req),
    files: (req) => ipcRenderer.invoke(IpcChannels.chatFiles, req),
    checkFiles: (req) => ipcRenderer.invoke(IpcChannels.chatFilesCheck, req),
    send: (req) => ipcRenderer.invoke(IpcChannels.chatSend, req),
    discardPending: (req) => ipcRenderer.invoke(IpcChannels.chatDiscardPending, req),
    setDelivery: (req) => ipcRenderer.invoke(IpcChannels.chatSetDelivery, req),
    askSideChat: (req) => ipcRenderer.invoke(IpcChannels.chatSideAsk, req),
    stopSideChat: (req) => ipcRenderer.invoke(IpcChannels.chatSideStop, req),
    sideTurns: (req) => ipcRenderer.invoke(IpcChannels.chatSideTurns, req),
    deleteSideChat: (req) => ipcRenderer.invoke(IpcChannels.chatSideDelete, req),
    suggest: (req) => ipcRenderer.invoke(IpcChannels.chatSuggest, req),
    mcp: (req) => ipcRenderer.invoke(IpcChannels.chatMcp, req),
    setMcp: (req) => ipcRenderer.invoke(IpcChannels.chatMcpSet, req),
    usage: (req) => ipcRenderer.invoke(IpcChannels.chatUsage, req),
    usageHistory: (req) => ipcRenderer.invoke(IpcChannels.chatUsageHistory, req),
    interrupt: (req) => ipcRenderer.invoke(IpcChannels.chatInterrupt, req),
    compact: (req) => ipcRenderer.invoke(IpcChannels.chatCompact, req),
    goal: (req) => ipcRenderer.invoke(IpcChannels.chatGoal, req),
    setGoal: (req) => ipcRenderer.invoke(IpcChannels.chatGoalSet, req),
    redo: (req) => ipcRenderer.invoke(IpcChannels.chatRedo, req),
    revert: (req) => ipcRenderer.invoke(IpcChannels.chatRevert, req),
    fork: (req) => ipcRenderer.invoke(IpcChannels.chatFork, req),
    setPermissionMode: (req) => ipcRenderer.invoke(IpcChannels.chatPermissionMode, req),
    regenerateTitle: (req) => ipcRenderer.invoke(IpcChannels.chatRegenerateTitle, req),
    requests: (req) => ipcRenderer.invoke(IpcChannels.chatRequests, req),
    replyPermission: (req) => ipcRenderer.invoke(IpcChannels.chatPermissionReply, req),
    savedPermissions: (req) => ipcRenderer.invoke(IpcChannels.chatSavedPermissions, req),
    removeSavedPermission: (req) => ipcRenderer.invoke(IpcChannels.chatSavedPermissionRemove, req),
    replyForm: (req) => ipcRenderer.invoke(IpcChannels.chatFormReply, req),
    decideThreadAsk: (req) => ipcRenderer.invoke(IpcChannels.chatDecideThreadAsk, req),
    cancelThreadLink: (req) => ipcRenderer.invoke(IpcChannels.chatCancelThreadLink, req),
    subscribe: (req) => ipcRenderer.invoke(IpcChannels.chatSubscribe, req),
    unsubscribe: (req) => ipcRenderer.invoke(IpcChannels.chatUnsubscribe, req),
    watchSubagent: (req) => ipcRenderer.invoke(IpcChannels.chatWatchSubagent, req),
    unwatchSubagent: (req) => ipcRenderer.invoke(IpcChannels.chatUnwatchSubagent, req),
    stopSubagent: (req) => ipcRenderer.invoke(IpcChannels.chatStopSubagent, req),
    onEvent: (listener) => subscribe<ChatEvent>(IpcEvents.chatEvent, listener)
  },
  opencodeConfig: {
    read: (req) => ipcRenderer.invoke(IpcChannels.opencodeConfigRead, req),
    preview: (req) => ipcRenderer.invoke(IpcChannels.opencodeConfigPreview, req),
    save: (req) => ipcRenderer.invoke(IpcChannels.opencodeConfigSave, req)
  },
  automations: {
    list: () => ipcRenderer.invoke(IpcChannels.automationsList),
    save: (req) => ipcRenderer.invoke(IpcChannels.automationsSave, req),
    remove: (req) => ipcRenderer.invoke(IpcChannels.automationsRemove, req),
    setEnabled: (req) => ipcRenderer.invoke(IpcChannels.automationsSetEnabled, req),
    run: (req) => ipcRenderer.invoke(IpcChannels.automationsRun, req),
    onChanged: (listener) => subscribe<InboxAutomation[]>(IpcEvents.automationsChanged, listener)
  },
  mdeMcp: {
    status: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpStatus, req),
    install: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpInstall, req),
    remove: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpRemove, req),
    terminalSettings: () => ipcRenderer.invoke(IpcChannels.mdeMcpTerminalSettings),
    setTerminalSettings: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpSetTerminalSettings, req),
    threadSettings: () => ipcRenderer.invoke(IpcChannels.mdeMcpThreadSettings),
    setThreadSettings: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpSetThreadSettings, req),
    revokeThreadReads: (req) => ipcRenderer.invoke(IpcChannels.mdeMcpRevokeThreadReads, req)
  },
  sandbox: {
    settings: () => ipcRenderer.invoke(IpcChannels.sandboxSettings),
    save: (req) => ipcRenderer.invoke(IpcChannels.sandboxSave, req),
    availability: (req) => ipcRenderer.invoke(IpcChannels.sandboxAvailability, req),
    state: (req) => ipcRenderer.invoke(IpcChannels.sandboxState, req),
    decide: (req) => ipcRenderer.invoke(IpcChannels.sandboxDecide, req),
    setRules: (req) => ipcRenderer.invoke(IpcChannels.sandboxSetRules, req),
    setDirectModel: (req) => ipcRenderer.invoke(IpcChannels.sandboxSetDirectModel, req),
    exportChanges: (req) => ipcRenderer.invoke(IpcChannels.sandboxExport, req),
    list: () => ipcRenderer.invoke(IpcChannels.sandboxList),
    diskUsage: (req) => ipcRenderer.invoke(IpcChannels.sandboxDiskUsage, req),
    models: (req) => ipcRenderer.invoke(IpcChannels.sandboxModels, req),
    updateModels: (req) => ipcRenderer.invoke(IpcChannels.sandboxUpdateModels, req),
    start: (req) => ipcRenderer.invoke(IpcChannels.sandboxStart, req),
    stop: (req) => ipcRenderer.invoke(IpcChannels.sandboxStop, req),
    remove: (req) => ipcRenderer.invoke(IpcChannels.sandboxRemove, req),
    onChanged: (listener) => subscribe<SandboxState>(IpcEvents.sandboxChanged, listener)
  },
  storedData: {
    read: () => ipcRenderer.invoke(IpcChannels.storedData),
    drafts: () => ipcRenderer.invoke(IpcChannels.storedDrafts),
    openCode: () => ipcRenderer.invoke(IpcChannels.storedOpenCode),
    reveal: () => ipcRenderer.invoke(IpcChannels.storedReveal),
    revealOpenCode: (target) => ipcRenderer.invoke(IpcChannels.storedOpenCodeReveal, target),
    clearSideChats: () => ipcRenderer.invoke(IpcChannels.storedSideChatsClear),
    removeDamaged: (req) => ipcRenderer.invoke(IpcChannels.storedDamagedRemove, req),
    removeEarlier: (req) => ipcRenderer.invoke(IpcChannels.storedEarlierRemove, req)
  },
  quit: {
    settings: () => ipcRenderer.invoke(IpcChannels.quitSettings),
    save: (req) => ipcRenderer.invoke(IpcChannels.quitSettingsSave, req)
  },
  toolReviewer: {
    settings: () => ipcRenderer.invoke(IpcChannels.toolReviewerSettings),
    save: (req) => ipcRenderer.invoke(IpcChannels.toolReviewerSave, req),
    test: (req) => ipcRenderer.invoke(IpcChannels.toolReviewerTest, req)
  },
  agentTerminals: {
    onOpen: (listener) => subscribe<AgentTerminalOpenRequest>(IpcEvents.agentTerminalOpen, listener),
    claim: (req) => ipcRenderer.invoke(IpcChannels.agentTerminalClaim, req),
    refuse: (req) => ipcRenderer.invoke(IpcChannels.agentTerminalRefuse, req),
    decide: (req) => ipcRenderer.invoke(IpcChannels.agentTerminalDecide, req)
  },
  terminalReferences: {
    create: (req) => ipcRenderer.invoke(IpcChannels.terminalReferenceCreate, req),
    resolve: (req) => ipcRenderer.invoke(IpcChannels.terminalReferenceResolve, req),
    forget: (req) => ipcRenderer.invoke(IpcChannels.terminalReferenceForget, req),
    onRead: (listener) => subscribe<TerminalReadRequest>(IpcEvents.terminalRead, listener),
    answer: (req) => ipcRenderer.invoke(IpcChannels.terminalReadAnswer, req)
  },
  windowChrome: {
    set: (req) => ipcRenderer.invoke(IpcChannels.windowChromeSet, req)
  },
  desktopToasts: {
    state: () => ipcRenderer.invoke(IpcChannels.desktopToastsState),
    update: (req) => ipcRenderer.invoke(IpcChannels.desktopToastsUpdate, req),
    onWindowFocus: (listener) => subscribe<boolean>(IpcEvents.windowFocusChanged, listener),
    onOpened: (listener) => subscribe<{ id: string }>(IpcEvents.desktopToastOpened, listener),
    onDismissed: (listener) => subscribe<{ id: string }>(IpcEvents.desktopToastDismissed, listener),
    onAnswered: (listener) => subscribe<{ id: string; action: string }>(IpcEvents.desktopToastAnswered, listener),
  },
  attention: {
    update: (req) => ipcRenderer.invoke(IpcChannels.attentionUpdate, req),
    beep: () => ipcRenderer.invoke(IpcChannels.attentionBeep)
  },
  fileViewer: {
    setOpen: (open) => ipcRenderer.invoke(IpcChannels.fileViewerOpen, { open }),
    onClose: (listener) => subscribe<void>(IpcEvents.fileViewerClose, () => listener())
  },
  terminalKey: {
    setActive: (active) => ipcRenderer.invoke(IpcChannels.terminalKeyActive, { active }),
    onToggle: (listener) => subscribe<void>(IpcEvents.terminalKeyToggle, () => listener())
  },
  shortcuts: {
    set: (overrides) => ipcRenderer.invoke(IpcChannels.shortcutsSet, { overrides }),
    setRecording: (active) => ipcRenderer.invoke(IpcChannels.shortcutsRecording, { active }),
  },
  inboxComposerKey: {
    setActive: (active) => ipcRenderer.invoke(IpcChannels.inboxComposerKeyActive, { active }),
    onFocus: (listener) => subscribe<void>(IpcEvents.inboxComposerFocus, () => listener()),
    onSidebarToggle: (listener) => subscribe<void>(IpcEvents.inboxSidebarToggle, () => listener())
  },
  todoKey: {
    setActive: (active) => ipcRenderer.invoke(IpcChannels.todoKeyActive, { active }),
    onToggle: (listener) => subscribe<void>(IpcEvents.todoKeyToggle, () => listener())
  },
  live: {
    watch: (active) => ipcRenderer.invoke(IpcChannels.liveWatch, { active }),
    onActivity: (listener) => subscribe<LiveActivity>(IpcEvents.liveActivity, listener)
  },
  browser: {
    state: () => ipcRenderer.invoke(IpcChannels.browserState),
    setEnabled: (enabled) => ipcRenderer.invoke(IpcChannels.browserSetEnabled, { enabled }),
    setWebRTC: (allowed) => ipcRenderer.invoke(IpcChannels.browserSetWebRTC, { allowed }),
    open: (url) => ipcRenderer.invoke(IpcChannels.browserOpen, { url }),
    newTab: () => ipcRenderer.invoke(IpcChannels.browserNewTab),
    navigate: (tabId, url) => ipcRenderer.invoke(IpcChannels.browserNavigate, { tabId, url }),
    act: (tabId, action) => ipcRenderer.invoke(IpcChannels.browserAction, { tabId, action }),
    select: (tabId) => ipcRenderer.invoke(IpcChannels.browserSelect, { tabId }),
    close: (tabId) => ipcRenderer.invoke(IpcChannels.browserClose, { tabId }),
    setBounds: (bounds) => ipcRenderer.invoke(IpcChannels.browserBounds, { bounds }),
    allowHost: (host) => ipcRenderer.invoke(IpcChannels.browserAllowHost, { host }),
    removeHost: (host) => ipcRenderer.invoke(IpcChannels.browserRemoveHost, { host }),
    clearData: () => ipcRenderer.invoke(IpcChannels.browserClearData),
    history: () => ipcRenderer.invoke(IpcChannels.browserHistory),
    onChanged: (listener) => subscribe<BrowserState>(IpcEvents.browserChanged, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
