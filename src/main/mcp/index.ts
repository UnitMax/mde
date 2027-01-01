import type { OpenCodeTarget } from '@shared/types'
import type { InboxChatService } from '../inbox/chat'
import type { InboxStore } from '../inbox/store'
import type { ThreadLinksService } from '../inbox/thread-links'
import { serviceTargetKey } from '../opencode/service/discovery'
import type { AgentTerminals } from './agent-terminals'
import type { TerminalReferences } from './terminal-references'
import { bridgeCommand } from './bridge'
import { ensureMcpToken, mcpEndpoint } from './endpoint'
import { McpListener } from './listener'
import { MdeMcpTools } from './tools'

export { isMcpBridgeLaunch } from './bridge'

export interface MdeMcpOptions {
  userData: string
  platform: NodeJS.Platform
  chat: InboxChatService
  store: InboxStore
  available(): boolean
  /** Resolves and checks a folder as the window's "add project" does. */
  checkFolder(target: OpenCodeTarget, directory: string): Promise<{ directory: string; target: OpenCodeTarget }>
  /** Tells the window its projects changed. */
  foldersChanged(): void
  /** What agents do with other threads. */
  links: ThreadLinksService
  /** Opens agents' panes in the Inbox terminal. */
  terminals: AgentTerminals
  /** Inbox terminal panes the person put into messages, which agents may read. */
  references: TerminalReferences
  now(): number
}

/** Starts listening for the bridge. A failure only means agents cannot start threads; MDE itself carries on. */
export async function startMdeMcp(options: MdeMcpOptions): Promise<McpListener | null> {
  const { chat, store } = options
  const tools = new MdeMcpTools({
    available: options.available,
    targetAllowed: (target) => options.platform === 'win32' ? target.kind === 'wsl' : target.kind === 'native',
    thread: (id) => store.get(id),
    threads: () => store.list(),
    links: options.links,
    requests: (threadId) => chat.requests(threadId),
    messages: (threadId) => chat.messages({ threadId }),
    isCalling: (target, sessionId, tool) => chat.isCallingMdeTool(target, sessionId, tool),
    threadOfSession: (target, sessionId) => chat.threadOfSession(target, sessionId),
    folders: () => store.folders(),
    composer: () => store.composer(),
    addFolder: async (target, directory) => {
      const place = await options.checkFolder(target, directory)
      if (serviceTargetKey(place.target) !== serviceTargetKey(target)) throw new Error('That folder is in another WSL distro.')
      const before = store.folders().length
      const folder = chat.addFolder({ ...place, select: false })
      if (store.folders().length !== before) options.foldersChanged()
      return folder
    },
    currentBranch: async (folder) => (await chat.gitInfo({ folderId: folder.id })).branch,
    create: async (request, { parentId }) => {
      const before = store.folders().length
      try {
        const thread = await chat.create(request, { spawnedBy: parentId ? { threadId: parentId } : {} })
        if (parentId) options.links.spawned(parentId, thread.id)
        return thread
      } finally {
        // A worktree thread adds the worktree as a project.
        if (store.folders().length !== before) options.foldersChanged()
      }
    },
    openTerminal: async ({ target, directory, title, command, parent }) => {
      // Checked as a project folder would be, but not added as one: a terminal is not a thread.
      const place = await options.checkFolder(target, directory)
      if (serviceTargetKey(place.target) !== serviceTargetKey(target)) throw new Error('That folder is in another WSL distro.')
      const outcome = await options.terminals.open({
        target: place.target,
        directory: place.directory,
        title,
        command,
        from: parent ? parent.customTitle ?? parent.title : null,
      })
      return { command: outcome.command, directory: place.directory }
    },
    readTerminal: (ref, lines) => options.references.read(ref, lines),
    now: options.now,
  })
  try {
    const token = await ensureMcpToken(options.userData)
    const listener = new McpListener({
      path: mcpEndpoint(options.userData, options.platform),
      platform: options.platform,
      token: () => token,
      handle: (request) => tools.handle(request),
    })
    await listener.start()
    return listener
  } catch (error) {
    console.warn(`[mcp] could not start the MDE MCP listener: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/**
 * This copy of MDE as the bridge command for a target. Inside WSL the Windows executable is named by its
 * `/mnt/…` path, which WSL's interop runs as a Windows program.
 */
export async function mdeMcpCommand(
  target: OpenCodeTarget,
  self: { executable: string; appPath?: string; userDataDir?: string },
  toWsl: (distro: string, windowsPath: string) => Promise<string | null>,
): Promise<string[]> {
  if (target.kind === 'sandbox') throw new Error('A sandbox has no MDE MCP bridge.')
  if (target.kind === 'native') return bridgeCommand({ ...self, target })
  const executable = await toWsl(target.distro, self.executable)
  const appPath = self.appPath ? await toWsl(target.distro, self.appPath) : undefined
  if (!executable || appPath === null) throw new Error(`MDE’s location could not be translated into ${target.distro}. Is the distro running?`)
  return bridgeCommand({ executable, ...(appPath ? { appPath } : {}), ...(self.userDataDir ? { userDataDir: self.userDataDir } : {}), target })
}
