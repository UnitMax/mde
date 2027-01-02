import { voice } from './voice'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeImage, nativeTheme, powerMonitor, safeStorage, screen, session, shell, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron'
import { removeSiteLogs, SITE_LOG_FEATURES } from './browser-data'
import { currentDataFolder, DATA_FOLDER, dataHome, moveDataFolder } from './data-folder'
import { DEV_DATA_FOLDER, prepareDevData } from './dev-data'
import { ToolReviewerSettingsStore } from './inbox/tool-reviewer-settings'
import { IpcEvents } from '@shared/ipc'
import { registerIpcHandlers } from './ipc'
import { rendererEntryUrl } from './ipc-security'
import { TitleBarController } from './window-chrome'
import { TaskbarAttention } from './taskbar-attention'
import { DesktopToasts } from './desktop-toasts'
import { registerToastWindowIpc, toastPageUrl, toastWindowFactory } from './toast-window'
import { registerWindowSettingsLoad, WindowSettingsStore } from './window-settings'
import { ToastWindowEvents } from '@shared/desktop-toasts'
import { THEME_SETTING } from '@shared/window-settings'
import { ShortcutKeys } from './shortcut-keys'
import { TerminalKey } from './terminal-key'
import { ComposerKey } from './composer-key'
import { TodoKey } from './todo-key'
import { FileViewerKey } from './file-viewer-key'
import { WslResourceMonitor } from './wsl/resources'
import { BADGE_SIZE, badgeBitmap } from './taskbar-badge'
import { PtyManager } from './pty/manager'
import { TerminalDirectoryStore } from './pty/directories'
import { DATABASE_FILE, openDatabase, type Database } from './store/database'
import { finishImport, importOldData } from './store/import'
import { readOldWindow } from './store/import/window'
import { openStore } from './store/stored-file'
import { initWorkspaceStore } from './store/workspace'
import { InboxStore } from './inbox/store'
import { InboxRecorder } from './inbox/recorder'
import { readThreadPreview } from './inbox/preview'
import { SideChats } from './inbox/side-chats'
import { ReviewHistory } from './inbox/review-history'
import { AUTOMATION_START_DELAY_MS, InboxAutomations } from './inbox/automations'
import { ThreadLinksService } from './inbox/thread-links'
import { InboxDraftStore } from './inbox/drafts'
import { InboxChatService } from './inbox/chat'
import { InboxWorktrees } from './inbox/worktree'
import { OpenCodeServiceClient } from './opencode/service/client'
import { createOpenCodeConfigService } from './opencode/config'
import { explainReservedPort } from './opencode/service/reserved-port'
import { discoverOpenCodeService, hostTarget, nativeOpenCodeServiceRunning, stopNativeOpenCodeService, targetSession } from './opencode/service/discovery'
import { decideOpenCodeQuit, type OpenCodeQuitDecision } from './quit/opencode'
import { QuitSettingsStore } from './quit/settings'
import { confirmSandboxQuit } from './sandbox/quit'
import { SandboxManager } from './sandbox/manager'
import { SandboxSettingsStore } from './sandbox/settings'
import { defaultSandboxHost } from './sandbox/host'
import { resolveOpenCodeBinary } from './sandbox/opencode-binary'
import { createGitMutationRunner, readGitTerminalInfo } from './git'
import { readGitIgnoredPaths } from './inbox/changes'
import { adjustZoomFactor, DEFAULT_ZOOM_FACTOR, getZoomAction, savedZoomFactor, ZOOM_SETTING } from './zoom'
import { handleWindowOpen } from './external-links'
import { installPermissionPolicy } from './permissions'
import { installRendererProtocol, registerRendererScheme } from './renderer-protocol'
import { isMcpBridgeLaunch, mdeMcpCommand, startMdeMcp } from './mcp'
import { BridgeStandby } from './mcp/standby'
import { removeOldBridgeFolders } from './mcp/bridge-folder'
import { startMcpBridge } from './mcp/bridge-main'
import { AgentTerminals } from './mcp/agent-terminals'
import { TerminalReferences } from './mcp/terminal-references'
import type { McpListener } from './mcp/listener'
import { checkedInboxFolderPlace } from './ipc'
import { toWsl } from './wsl/paths'
import { BROWSER_PARTITION, MdeBrowser } from './browser'
import { rememberPreviews } from './image-previews'
import { mayPreviewImage } from './image-size'

let mainWindow: BrowserWindow | null = null
let database: Database | null = null
let windowCreated = false
let inboxStore: InboxStore | null = null
let inboxRecorder: InboxRecorder | null = null
let inboxDrafts: InboxDraftStore | null = null
let inboxAutomations: InboxAutomations | null = null
let threadLinks: ThreadLinksService | null = null
let inboxChat: InboxChatService | null = null
let toolReviewerSettings: ToolReviewerSettingsStore | null = null
let sandboxes: SandboxManager | null = null
let mdeMcp: McpListener | null = null
let browser: MdeBrowser | null = null
let bridgeStandby: BridgeStandby | null = null
let quitPhase: 'idle' | 'checking' | 'saving' | 'ready' = 'idle'
/** What quitting does with OpenCode; only macOS shows a quit app as running for it, and only there MDE asks. */
let quitSettings: QuitSettingsStore | null = null
/** When macOS last said it is logging out or shutting down. Another app can still cancel that, so it does not count for long. */
let systemQuitAt = -Infinity
const SYSTEM_QUIT_MS = 60_000
/** Set once OpenCode is being stopped, so that a late request does not start it again. */
let openCodeStopping = false

// Window close precedes before-quit on the last window. Keep it alive until Cancel is no longer possible.
function requestQuit(event: { preventDefault(): void }): void {
  if (quitPhase === 'ready') return
  event.preventDefault()
  if (quitPhase !== 'idle') return
  quitPhase = 'checking'
  void prepareQuit().catch(() => {
    quitPhase = 'idle'
    console.warn('[app] Could not prepare to quit.')
  })
}

const openCodeExecutable = (): string => inboxChat?.executable() ?? 'opencode'

/** A question about quitting, on the window. Quitting from the Dock can find the window hidden or minimized. */
async function askBeforeQuit(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  if (!mainWindow || mainWindow.isDestroyed()) return dialog.showMessageBox(options)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  return dialog.showMessageBox(mainWindow, options)
}

async function prepareQuit(): Promise<void> {
  const openCode: OpenCodeQuitDecision | null = quitSettings
    ? await decideOpenCodeQuit({
        settings: quitSettings,
        running: () => nativeOpenCodeServiceRunning(openCodeExecutable()),
        systemQuitting: () => Date.now() - systemQuitAt < SYSTEM_QUIT_MS,
        ask: askBeforeQuit,
      })
    : { stop: false, remember: async () => undefined }
  // The sandboxes come last: their question can stop containers, after which nothing may cancel quitting.
  if (!openCode || (sandboxes && !await confirmSandboxQuit(sandboxes, async (options) => (await askBeforeQuit(options)).response))) {
    quitPhase = 'idle'
    return
  }
  quitPhase = 'saving'
  await openCode.remember().catch(() => console.warn('[app] Could not save the choice for quitting.'))
  voice.cancel()
  ptyManager.disposeAll()
  wslResources.dispose()
  inboxChat?.stop()
  inboxRecorder?.dispose()
  inboxAutomations?.dispose()
  threadLinks?.stop()
  sandboxes?.dispose()
  browser?.dispose()
  void mdeMcp?.close()
  // Changes are saved as they are made; this is for typing that is still only in memory, and for writes that failed.
  inboxStore?.flush()
  inboxAutomations?.flush()
  await Promise.all([inboxDrafts?.flush(), bridgeStandby?.pause()])
    .catch(() => console.warn('[app] Could not finish saving local state.'))
  // After the bridges above, which are disconnected through OpenCode.
  if (openCode.stop) {
    openCodeStopping = true
    try {
      await stopNativeOpenCodeService(openCodeExecutable())
      inboxRecorder?.markNativeStopped()
    } catch {
      await askBeforeQuit({
        type: 'warning',
        message: 'MDE couldn’t quit OpenCode',
        detail: 'It may still be running in the background.',
        buttons: ['Quit MDE'],
      })
    }
  }
  quitPhase = 'ready'
  app.quit()
}

/** The Inbox (and with it the MDE MCP) runs OpenCode natively on macOS and inside WSL on Windows. */
const inboxEnabled = (): boolean => process.platform === 'darwin' || process.platform === 'win32'
const rendererUrl = rendererEntryUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL)

// Toasts in a window of their own, above every other window, while MDE is in the background. Windows and macOS only;
// see "Toasts outside MDE" in docs/architecture.md for why these are not the system's own notifications. The screen and power modules are only
// touched once a toast arrives, which is always after `ready`.
const toastPage = toastPageUrl(rendererUrl)
const toastWindows = toastWindowFactory(toastPage, join(__dirname, '../preload/toasts.js'))
/** MDE was hidden (Cmd+H) when a toast came, so its window is hidden by itself until MDE is the active app again. */
let hiddenForToast = false
const desktopToasts = process.platform !== 'win32' && process.platform !== 'darwin' ? null : new DesktopToasts({
  createWindow: () => toastWindows.create(),
  workArea: () => screen.getPrimaryDisplay().workArea,
  cursor: () => screen.getCursorScreenPoint(),
  owner: () => mainWindow,
  ...(process.platform === 'darwin' ? {
    activate: () => app.focus({ steal: true }),
    keepHidden: () => {
      // A minimized window stays in the Dock and a full-screen one on its own Space.
      if (!app.isHidden() || !mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return
      hiddenForToast = true
      mainWindow.hide()
    },
  } : {}),
  opened: (id) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.desktopToastOpened, { id })
  },
  dismissed: (id) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.desktopToastDismissed, { id })
  },
  answered: (id, action) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.desktopToastAnswered, { id, action })
  },
  away: () => {
    const state = powerMonitor.getSystemIdleState(60)
    return state === 'idle' || state === 'locked'
  },
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
})

const titleBar = new TitleBarController({
  platform: process.platform,
  getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  setThemeSource: (source) => {
    nativeTheme.themeSource = source
  }
})

/** Whether F11 belongs to the Inbox's terminal; the renderer says so while the Inbox is open. */
/** The keys a person set, for the ones caught here; the classes below ask it what a press stands for. */
const shortcutKeys = new ShortcutKeys()
const terminalKey = new TerminalKey(shortcutKeys)
const composerKey = new ComposerKey(shortcutKeys)
/** Whether F7 shows and hides To Do; the renderer says so when it is ready. */
const todoKey = new TodoKey(shortcutKeys)
const fileViewerKey = new FileViewerKey(shortcutKeys)
/** Reads WSL's CPU and memory while the renderer shows the meter. */
const wslResources = new WslResourceMonitor((sample) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.wslResources, sample)
})
// Flashes, colours and badges the taskbar button when a thread needs the person; the renderer decides when.
const taskbarAttention = new TaskbarAttention({
  platform: process.platform,
  getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  badge: (tone, count) =>
    nativeImage.createFromBitmap(badgeBitmap(tone, count), { width: BADGE_SIZE, height: BADGE_SIZE }),
  setDockBadge: (text) => app.dock?.setBadge(text),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>)
})

const terminalDirectories = new TerminalDirectoryStore()
const ptyManager = new PtyManager({
  onData: (chunk) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcEvents.ptyData, chunk)
    }
  },
  onDirectory: (update) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcEvents.ptyDirectory, update)
    }
  },
  onExit: (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcEvents.ptyExit, info)
    }
  }
}, terminalDirectories, () => app.getLocale())
/**
 * The keys (F7 and F9 to F11 unless changed) of the Inbox's terminal, message box and sidebar, and of To Do,
 * which work whichever page has the keyboard: the window's, or a page of the MDE browser. True when the key was taken.
 */
function windowKey(input: Electron.Input): boolean {
  const terminalKeyAction = terminalKey.action(input)
  if (terminalKeyAction) {
    if (terminalKeyAction === 'toggle') {
      // From a page of the MDE browser, the keyboard has to come back to the window before the terminal can have it.
      mainWindow?.webContents.focus()
      mainWindow?.webContents.send(IpcEvents.terminalKeyToggle)
    }
    return true
  }
  const composerAction = composerKey.action(input)
  if (composerAction) {
    if (composerAction === 'focus') {
      // From a page of the MDE browser, the keyboard has to come back to the window before the box can have it.
      mainWindow?.webContents.focus()
      mainWindow?.webContents.send(IpcEvents.inboxComposerFocus)
    } else if (composerAction === 'sidebar') {
      mainWindow?.webContents.send(IpcEvents.inboxSidebarToggle)
    }
    return true
  }
  const todoAction = todoKey.action(input)
  if (todoAction) {
    if (todoAction === 'toggle') {
      // From a page of the MDE browser, the keyboard comes back to the window for To Do to have it.
      mainWindow?.webContents.focus()
      mainWindow?.webContents.send(IpcEvents.todoKeyToggle)
    }
    return true
  }
  return false
}

function createWindow(): void {
  windowCreated = true
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#0b0d10',
    autoHideMenuBar: true,
    title: 'MDE',
    // There is no title bar; the OS keeps only the window buttons, over the page.
    ...titleBar.windowOptions(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Alert sounds play when a thread finishes, whether or not the person has clicked anything yet.
      autoplayPolicy: 'no-user-gesture-required',
      // MDE does not provide spell checking, so do not initialize Chromium's
      // OS spelling services for ordinary text fields.
      spellcheck: false,
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('show', () => taskbarAttention.windowShown())
  mainWindow.on('focus', () => taskbarAttention.windowFocused())
  // Leaving the window is one of the quiet moments at which unsent Inbox drafts are written to disk.
  mainWindow.on('blur', () => { void inboxDrafts?.save() })
  // Toasts go on the desktop while the window is not the one in use, and come back into it when it is again.
  const sendFocus = (focused: boolean): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.windowFocusChanged, focused)
  }
  mainWindow.on('focus', () => sendFocus(true))
  mainWindow.on('blur', () => sendFocus(false))
  mainWindow.on('close', requestQuit)
  mainWindow.on('closed', () => {
    taskbarAttention.dispose()
    wslResources.dispose()
    browser?.dispose()
    // Its toasts belong to this window; a hidden toast window left over would also keep MDE from quitting.
    desktopToasts?.dispose()
    mainWindow = null
  })

  // Nothing in this app should ever navigate away or open a second window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) =>
    handleWindowOpen(url, (safeUrl) => {
      void shell.openExternal(safeUrl)
    })
  )
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  // A reloaded page is not ready for the terminal's key until it says so again.
  mainWindow.webContents.on('did-start-loading', () => terminalKey.setActive(false))
  mainWindow.webContents.on('did-start-loading', () => composerKey.setActive(false))
  mainWindow.webContents.on('did-start-loading', () => todoKey.setActive(false))
  // Nor is it recording a shortcut.
  mainWindow.webContents.on('did-start-loading', () => shortcutKeys.setRecording(false))
  // Nor a file viewer.
  mainWindow.webContents.on('did-start-loading', () => fileViewerKey.setOpen(false))
  // Nor a meter: the page asks for the readings again when it shows one.
  mainWindow.webContents.on('did-start-loading', () => wslResources.setEnabled(false))
  // Nor the live view.
  mainWindow.webContents.on('did-start-loading', () => inboxChat?.watchLive(false))
  // Nor a browser panel, so no page is left over a window that is loading again.
  mainWindow.webContents.on('did-start-loading', () => browser?.setBounds(null))
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown') mainWindow?.webContents.setIgnoreMenuShortcuts(shortcutKeys.overridesMenu(input))
    if (windowKey(input)) {
      event.preventDefault()
      return
    }

    // The window menu closes the window on Ctrl+W (Cmd+W); with a file viewer open the key closes the viewer instead.
    if (fileViewerKey.closes(input)) {
      event.preventDefault()
      mainWindow?.webContents.send(IpcEvents.fileViewerClose)
      return
    }

    const action = getZoomAction(input, shortcutKeys)
    if (!action) return

    event.preventDefault()
    const factor = adjustZoomFactor(mainWindow?.webContents.getZoomFactor() ?? DEFAULT_ZOOM_FACTOR, action)
    mainWindow?.webContents.setZoomFactor(factor)
    database?.attempt('the zoom level', () => database?.saveSetting(ZOOM_SETTING, factor))
  })
  // Chromium keeps a zoom level for each site as well; MDE's own is the one that counts.
  mainWindow.webContents.on('did-navigate', () => {
    const factor = savedZoomFactor(database?.setting(ZOOM_SETTING))
    if (factor !== null) mainWindow?.webContents.setZoomFactor(factor)
  })

  void mainWindow.loadURL(rendererUrl)
}

// Chromium force-loses the oldest WebGL context once a renderer process holds more
// than sixteen (kMaxActiveWebGLContexts), which garbles whichever terminal it picks.
// Terminals hold the GPU renderer only while their pane is on screen, so this is just
// headroom for the overshoot while a layout change swaps panes.
app.commandLine.appendSwitch('max-active-webgl-contexts', '32')
app.commandLine.appendSwitch('disable-features', SITE_LOG_FEATURES)

// OpenCode starts MDE with `--mcp-bridge` as its `mde` MCP server: that process only relays tool calls to the
// running MDE, so it takes no lock, opens no window and registers nothing.
const bridgeLaunch = isMcpBridgeLaunch(process.argv)
if (!bridgeLaunch) registerRendererScheme()

// On Windows the data moves out of the roaming profile. A development build keeps its data apart from the installed
// app's, and can run beside it.
let dataFolderReady = true
/** Where MDE up to 0.2.1 has its data on Windows, when this one has another folder. */
let roamingFolder: string | undefined
if (!bridgeLaunch && !app.commandLine.hasSwitch('user-data-dir')) {
  try {
    const appData = app.getPath('appData')
    const home = dataHome(appData)
    const folder = app.isPackaged ? moveDataFolder(appData, home) : prepareDevData(home, process.platform, currentDataFolder(appData, home))
    if (folder !== app.getPath('userData')) app.setPath('userData', folder)
    const earlier = join(appData, DATA_FOLDER)
    if (app.isPackaged && folder !== earlier) roamingFolder = earlier
  } catch (error) {
    console.error(`[app] ${error instanceof Error ? error.message : String(error)}`)
    dataFolderReady = false
  }
}

/** The data folder of the MDE a bridge belongs to when its command names none. That MDE may move it at any time. */
function bridgedDataFolder(): string {
  const appData = app.getPath('appData')
  const home = dataHome(appData)
  return app.isPackaged ? currentDataFolder(appData, home) : join(home, DEV_DATA_FOLDER)
}

if (bridgeLaunch) {
  startMcpBridge(process.argv, bridgedDataFolder)
// The database is open in one process only.
} else if (!dataFolderReady || !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(async () => {
    // Chromium's default resolver mode silently upgrades name resolution to
    // DNS-over-HTTPS whenever the system resolver is a recognized provider. MDE
    // resolves no hostnames of its own, so turning it off removes the last path
    // by which this process could open a connection rather than falling back to
    // plaintext DNS. Electron requires this call after `ready`.
    app.configureHostResolver({ secureDnsMode: 'off' })
    // The window uses the default session in development and production alike,
    // so installing here, before any renderer loads, covers both. Using the session makes Chromium open its storage, so
    // the import, which copies that storage first, says when.
    let sessionReady = false
    const prepareSession = (): void => {
      if (sessionReady) return
      sessionReady = true
      installPermissionPolicy(session.defaultSession)
      installRendererProtocol(session.defaultSession, join(__dirname, '../renderer'))
    }
    const dataFolder = app.getPath('userData')
    await removeSiteLogs(dataFolder, BROWSER_PARTITION)
    void removeOldBridgeFolders()
    const databaseFile = join(dataFolder, DATABASE_FILE)
    // There is no window yet, so these questions stand on their own.
    const ask = (options: MessageBoxOptions): Promise<MessageBoxReturnValue> => dialog.showMessageBox(options)
    const ready = await importOldData({
      folder: dataFolder,
      ask,
      saveAs: async (options) => (await dialog.showSaveDialog({ ...options, defaultPath: join(app.getPath('documents'), options.defaultPath ?? '') })).filePath || undefined,
      readWindow: () => {
        prepareSession()
        return readOldWindow(dataFolder, rendererUrl)
      },
    }) && await openStore({
      name: 'your data',
      startingOver: 'MDE is then as new, with no threads, drafts, to-dos or settings. OpenCode keeps the conversations.',
      load: () => { database = openDatabase(databaseFile) },
      ask,
    })
    if (!ready) {
      // Not `quit`, which asks about OpenCode and can be cancelled: without its data MDE has nothing to go back to.
      app.exit(0)
      return
    }
    const db = database!
    // Before Chromium opens its storage, unless the import just had it read there.
    await finishImport(db, dataFolder, sessionReady)
    prepareSession()
    initWorkspaceStore(db)
    voice.configure(db)
    if (process.platform === 'darwin') {
      quitSettings = new QuitSettingsStore(db)
      powerMonitor.on('shutdown', () => { systemQuitAt = Date.now() })
    }
    terminalDirectories.configure(db)
    const store = inboxStore = new InboxStore(db)
    store.load()
    // The service client is made below; until then a preview has nothing to be read from.
    let previewClient: OpenCodeServiceClient | null = null
    inboxRecorder = new InboxRecorder(inboxStore, {
      now: () => Date.now(),
      readPreview: async (thread) => previewClient ? readThreadPreview(previewClient, thread) : null,
      readBranch: async (target, directory) => {
        const info = await readGitTerminalInfo(target, directory)
        return info.repository ? info.branch : null
      },
      onChanged: (thread) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IpcEvents.inboxChanged, thread)
        }
        threadLinks?.changed()
      }
    })
    // Snoozes that ran out while MDE was closed wake now; the rest on time, and on waking from sleep.
    inboxRecorder.wakeSnoozed()
    powerMonitor.on('resume', () => inboxRecorder?.wakeSnoozed())
    const keyCipher = {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text: string) => safeStorage.encryptString(text),
      decrypt: (data: Buffer) => safeStorage.decryptString(data),
    }
    const sandboxSettings = new SandboxSettingsStore(db, keyCipher)
    // The gate and its helpers are built with MDE (scripts/build-sandbox-proxy.mjs) and shipped as resources.
    const proxyRoot = app.isPackaged ? join(process.resourcesPath, 'sandbox-proxy') : join(app.getAppPath(), 'resources', 'sandbox-proxy')
    const sandboxManager = sandboxes = new SandboxManager({
      db,
      host: defaultSandboxHost,
      settings: sandboxSettings,
      git: (host, directory) => createGitMutationRunner({ ...targetSession(host), path: directory }, directory),
      programs: (arch) => {
        if (arch !== 'amd64' && arch !== 'arm64') return null
        const programs = { gate: join(proxyRoot, arch, 'mde-sandbox-gate'), helper: join(proxyRoot, arch, 'mde-sandbox-proxy') }
        return existsSync(programs.gate) && existsSync(programs.helper) ? programs : null
      },
      opencodeBinary: (host) => resolveOpenCodeBinary(host, inboxChat?.executable() ?? 'opencode'),
      emit: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.sandboxChanged, state)
      },
      stopped: (id) => inboxChat?.sandboxStopped(id),
      running: (id) => inboxChat?.sandboxRunning(id),
    })
    // Docker can outlive the app. Reconcile egress even for sandboxes with no open thread.
    void sandboxManager.refreshPolicies().catch(() => console.warn('[app] Could not reconcile sandbox policies.'))
    const serviceClient = new OpenCodeServiceClient({
      // A sandbox thread's OpenCode runs in its container, reached through a pipe into the sandbox.
      discover: async (target, executable) => {
        if (target.kind === 'sandbox') return sandboxManager.endpoint(target.sandbox)
        if (openCodeStopping) throw new Error('MDE is quitting.')
        return discoverOpenCodeService(hostTarget(target), executable)
      },
      executable: () => inboxChat?.executable() ?? 'opencode',
      explainUnreachable: explainReservedPort,
      onDirectory: (target, directory) => bridgeStandby?.use(target, directory)
    })
    previewClient = serviceClient
    const previewAttachment = rememberPreviews((bytes) => {
      // Decoding takes memory for every pixel, so the size the header gives is checked first.
      if (!mayPreviewImage(bytes)) return undefined
      const image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) return undefined
      const size = image.getSize()
      // Big enough for the chat's 120-pixel-high tiles on a high-density screen; a busy PNG falls back to JPEG.
      const scale = Math.min(1, 320 / Math.max(size.width, size.height))
      const small = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) })
      const png = small.toDataURL()
      if (png.length <= 180_000) return png
      const jpeg = `data:image/jpeg;base64,${small.toJPEG(82).toString('base64')}`
      return jpeg.length <= 180_000 ? jpeg : undefined
    })
    inboxDrafts = new InboxDraftStore(db, previewAttachment)
    const openCodeConfig = createOpenCodeConfigService({
      client: serviceClient,
      onSaved: () => {
        inboxChat?.invalidateOptions()
        bridgeStandby?.refresh()
      }
    })
    const toolReviewer = toolReviewerSettings = new ToolReviewerSettingsStore(db, keyCipher)
    inboxChat = new InboxChatService({
      drafts: inboxDrafts,
      sideChats: new SideChats(db),
      worktrees: new InboxWorktrees(),
      thumbnail: previewAttachment,
      client: serviceClient,
      store: inboxStore,
      recorder: inboxRecorder,
      now: () => Date.now(),
      enabled: inboxEnabled,
      ignored: readGitIgnoredPaths,
      send: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IpcEvents.chatEvent, event)
        }
      },
      sendLive: (activity) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.liveActivity, activity)
      },
      onMcpServers: (target, directory, servers) => bridgeStandby?.revive(target, directory, servers),
      reviewer: toolReviewer,
      reviews: new ReviewHistory(db),
      sandboxes: sandboxManager,
    })
    // Threads that were still working when MDE last quit start receiving their events again.
    inboxChat.start()
    const self = {
      executable: process.execPath,
      ...(app.isPackaged ? {} : { appPath: app.getAppPath() }),
      // A second MDE kept apart with --user-data-dir has its own socket and token, so its bridge needs the same folder.
      ...(app.commandLine.hasSwitch('user-data-dir') ? { userDataDir: app.getPath('userData') } : {}),
    }
    // While MDE is closed its bridges are stopped, so nothing keeps the executable in use; they come back now.
    if (inboxEnabled()) {
      bridgeStandby = new BridgeStandby({
        db,
        client: serviceClient,
        owned: async (target) => {
          // A sandbox's OpenCode never gets the bridge, so it has nothing to stand by for.
          if (target.kind === 'sandbox') return false
          const status = await openCodeConfig.mdeMcpStatus(target, await mdeMcpCommand(target, self, toWsl))
          if (status.parseError) throw new Error(`OpenCode’s configuration cannot be read (${status.parseError}).`)
          return status.state === 'installed'
        },
        // The chat box's server list reads again, as on any MCP change OpenCode reports.
        changed: (target) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.chatEvent, { type: 'mcp', target })
        },
      })
      void bridgeStandby.resume()
    }
    const agentTerminals = new AgentTerminals(db)
    const links = threadLinks = new ThreadLinksService(db, {
      threads: () => store.list(),
      thread: (id) => store.get(id),
      update: (id, change, news) => inboxRecorder?.updateLinks(id, change, news),
      tell: (thread, note) => inboxChat!.tell(thread, note),
      working: (id) => inboxRecorder?.markStatus(id, 'working'),
      now: () => Date.now(),
    })
    // What waited when MDE last quit goes on, once OpenCode has had a moment to be found.
    if (inboxEnabled()) {
      links.start(AUTOMATION_START_DELAY_MS)
      powerMonitor.on('resume', () => threadLinks?.changed())
    }
    const terminalReferences = new TerminalReferences()
    // Agents can only start threads where the Inbox runs; elsewhere nothing listens and no token is made.
    mdeMcp = !inboxEnabled() ? null : await startMdeMcp({
      userData: app.getPath('userData'),
      platform: process.platform,
      chat: inboxChat,
      store: inboxStore,
      available: inboxEnabled,
      checkFolder: (target, directory) => {
        if (target.kind === 'sandbox') throw new Error('Agents cannot start threads in a sandbox.')
        return checkedInboxFolderPlace(target.kind, target.kind === 'wsl' ? target.distro : undefined, directory)
      },
      foldersChanged: () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.inboxFoldersChanged)
      },
      links,
      terminals: agentTerminals,
      references: terminalReferences,
      now: () => Date.now(),
    })
    // Automations run where the Inbox does. What came due while MDE was closed runs once, shortly after the start.
    if (inboxEnabled()) {
      const chat = inboxChat
      const automations = inboxAutomations = new InboxAutomations(db, {
        now: () => Date.now(),
        folderExists: (folderId) => store.folders().some((folder) => folder.id === folderId),
        threadExists: (threadId) => Boolean(store.get(threadId)),
        busy: (threadId) => {
          const status = store.get(threadId)?.status
          return status === 'working' || status === 'attention'
        },
        run: async (automation) => {
          const thread = automation.continues ? store.get(automation.continues) : undefined
          // One whose worktree was deleted can only be read, so the run begins a new thread, as the first did.
          if (thread && thread.worktreeRemovedAt === undefined) {
            await chat.send({ threadId: thread.id, text: automation.text, agent: automation.agent, model: automation.model }, { automation: true })
            return store.get(thread.id) ?? thread
          }
          const before = store.folders().length
          try {
            return await chat.create({
              folderId: automation.folderId,
              text: automation.text,
              agent: automation.agent,
              model: automation.model,
              ...(automation.permissionMode ? { permissionMode: automation.permissionMode } : {}),
              ...(automation.worktree ? { worktree: automation.worktree } : {}),
            }, { automationId: automation.id })
          } finally {
            // A worktree run adds the worktree as a project.
            if (store.folders().length !== before && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.inboxFoldersChanged)
          }
        },
        onChanged: (automations) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.automationsChanged, automations)
        },
      })
      automations.load()
      automations.start()
      powerMonitor.on('resume', () => inboxAutomations?.check())
    }
    // The MDE browser has its own session, so its pages share no cookies, storage or permissions with the window.
    browser = new MdeBrowser({
      session: session.fromPartition(BROWSER_PARTITION),
      window: () => mainWindow,
      db,
      openExternal: (url) => void shell.openExternal(url),
      send: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IpcEvents.browserChanged, state)
      },
      windowKey,
      shortcuts: shortcutKeys,
    })
    browser.load()
    browser.install()
    const windowSettings = new WindowSettingsStore(db)
    const mainPage = { getWebContents: () => mainWindow?.webContents ?? null, rendererUrl }
    registerWindowSettingsLoad(windowSettings, mainPage, { getWebContents: () => toastWindows.webContents(), rendererUrl: toastPage })
    registerIpcHandlers(
      mainPage,
      ptyManager,
      titleBar,
      { db, dataFolder, roamingFolder, recorder: inboxRecorder, chat: inboxChat, toolReviewer: toolReviewerSettings ?? undefined, quitSettings: quitSettings ?? undefined, sandboxes: sandboxes ? { manager: sandboxes } : undefined, openCodeConfig, mdeMcpCommand: (target) => mdeMcpCommand(target, self, toWsl), agentTerminals, threadLinks: links, terminalReferences, saveWindowSetting: (setting, value) => {
        windowSettings.save(setting, value)
        if (setting === THEME_SETTING) toastWindows.webContents()?.send(ToastWindowEvents.settings, value)
      }, ...(inboxAutomations ? { automations: inboxAutomations } : {}) },
      taskbarAttention,
      terminalKey,
      wslResources,
      fileViewerKey,
      browser,
      composerKey,
      todoKey,
      desktopToasts ? {
        focused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
        update: (toasts) => desktopToasts.update(toasts),
      } : undefined,
      shortcutKeys
    )
    if (desktopToasts) registerToastWindowIpc(() => toastWindows.webContents(), toastPage, desktopToasts)
    createWindow()

    app.on('did-become-active', () => {
      if (!hiddenForToast) return
      hiddenForToast = false
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    // Not for the hidden page the import closes before there is a window.
    if (windowCreated) app.quit()
  })

  app.on('before-quit', requestQuit)
  // The last thing, so whatever still changes while MDE quits is kept, and one whole file is left.
  app.on('quit', () => database?.close())
}
