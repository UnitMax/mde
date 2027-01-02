import { posix } from 'node:path'
import {
  MDE_MCP_MAX_DEPTH,
  MDE_MCP_SPAWNS_PER_MINUTE,
  MDE_MCP_TERMINAL_TITLE_LIMIT,
  MDE_MCP_TERMINALS_PER_MINUTE,
  terminalCommandProblem,
  type MdeMcpRequest,
  type MdeMcpResponse,
} from '@shared/mde-mcp'
import { threadPermissionModeInfo } from '@shared/permission-modes'
import { PROMPT_CONTROL_CHARACTERS, PROMPT_TEXT_LIMIT } from '@shared/prompt-text'
import {
  isTerminalRef,
  TERMINAL_READ_CHAR_LIMIT,
  TERMINAL_READ_DEFAULT_LINES,
  TERMINAL_READ_LINE_LIMIT,
  type TerminalReading,
} from '@shared/terminal-references'
import type {
  ChatCreateRequest,
  InboxComposerState,
  InboxFolder,
  InboxThread,
  OpenCodeModelRef,
  OpenCodeTarget,
} from '@shared/types'
import { worktreeBranchProblem } from '@shared/worktree-branch'
import { THREAD_LINK_TOOLS } from '@shared/thread-links'
import { serviceTargetKey } from '../opencode/service/discovery'
import { parseWslUncPath } from '../wsl/paths'
import { flagArgument, ThreadTools, type ThreadToolsHost } from './thread-tools'
import { ToolError } from './tool-error'

/**
 * What the MDE MCP's tools do inside MDE. Every request has already passed the listener's token check; what it
 * asks for is checked here as strictly as the same request from MDE's own window, and then goes through the
 * same Inbox code: a thread an agent starts is an ordinary Inbox thread.
 */

/** A terminal an agent asked for, with its directory checked and resolved. */
export interface McpTerminalRequest {
  target: OpenCodeTarget
  directory: string
  title: string
  command: string | null
  /** The calling thread, when it is an Inbox thread. */
  parent?: InboxThread
}

export interface McpTerminalResult {
  /** Whether the command runs now, waits for the person's approval, or there is none. */
  command: 'none' | 'running' | 'waiting'
}

export interface McpThreadOptions {
  /** The thread whose agent asked; absent when the caller is not an Inbox thread. */
  parentId?: string
}

export interface MdeMcpHost extends ThreadToolsHost {
  /** False where the Inbox is not offered (Linux), or before it is ready. */
  available(): boolean
  /** Whether threads for this OpenCode can be started here: WSL on Windows, native on macOS. */
  targetAllowed(target: OpenCodeTarget): boolean
  /**
   * The Inbox thread an OpenCode session belongs to: itself, or the thread a subagent's session runs under. Null
   * only for a session whose chain of parents ends without reaching a thread; throws when that cannot be told.
   */
  threadOfSession(target: OpenCodeTarget, sessionId: string): Promise<InboxThread | null>
  composer(): InboxComposerState
  /**
   * Resolves and checks a directory on the target (a Windows path is translated into WSL), then adds it as a
   * project, or returns the project it already is. The person's chosen project is left as it was.
   */
  addFolder(target: OpenCodeTarget, directory: string): Promise<InboxFolder>
  currentBranch(folder: InboxFolder): Promise<string | null>
  create(request: ChatCreateRequest, options: McpThreadOptions): Promise<InboxThread>
  /**
   * Resolves and checks the directory like a project's (`addFolder` without adding it), then opens a pane in the
   * Inbox terminal whose shell starts there. Resolves once the shell has started.
   */
  openTerminal(request: McpTerminalRequest): Promise<McpTerminalResult & { directory: string }>
  /**
   * What the Inbox terminal pane a ref names shows (a ref the person put into a message). Throws with a reason
   * the agent reads when there is no such ref or the pane cannot be read.
   */
  readTerminal(ref: string, lines: number): Promise<TerminalReading>
}

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/
const CREATE_KEYS = new Set(['prompt', 'directory', 'agent', 'model', 'worktree', 'notify'])
const TERMINAL_KEYS = new Set(['command', 'directory', 'title'])
const READ_KEYS = new Set(['terminal', 'lines'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function optionalText(args: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ToolError(`\`${key}\` must be a string.`)
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > max || CONTROLS.test(trimmed)) throw new ToolError(`\`${key}\` is not valid.`)
  return trimmed
}

/** `provider/model`; the model part may itself hold slashes (`openrouter/anthropic/claude-sonnet-4`). */
export function parseModelArgument(value: string): OpenCodeModelRef {
  const slash = value.indexOf('/')
  const providerId = slash > 0 ? value.slice(0, slash) : ''
  const id = slash > 0 ? value.slice(slash + 1) : ''
  if (!providerId || !id || providerId.length > 512 || id.length > 512) {
    throw new ToolError('`model` must be "provider/model", for example "anthropic/claude-sonnet-4".')
  }
  return { providerId, id }
}

/** A directory the caller named, in the target's own format: a Linux path in WSL, a POSIX path on macOS. */
function directoryArgument(target: OpenCodeTarget, value: string): string {
  if (target.kind === 'wsl') {
    const unc = parseWslUncPath(value)
    if (unc) {
      if (unc.distro.toLowerCase() !== target.distro.toLowerCase()) throw new ToolError(`\`directory\` is in another WSL distro than ${target.distro}.`)
      return unc.path
    }
    // A Windows path (C:\…) is translated by the host, as when a folder is picked in MDE.
    if (/^[A-Za-z]:[\\/]/.test(value)) return value
  }
  if (!value.startsWith('/')) throw new ToolError('`directory` must be an absolute path.')
  if (value.includes('\\') || value.split('/').some((part) => part === '.' || part === '..')) {
    throw new ToolError('`directory` must be a plain absolute path, without `.` or `..`.')
  }
  return value.length > 1 ? value.replace(/\/+$/, '') : value
}

/**
 * The bridge's working directory as a directory in the target, or null. OpenCode starts the bridge in the
 * project's directory; a Windows MDE started from inside WSL sees it as a `\\wsl.localhost\…` path.
 */
export function callerDirectory(target: OpenCodeTarget, cwd: string): string | null {
  if (target.kind === 'wsl') {
    const unc = parseWslUncPath(cwd)
    return unc && unc.distro.toLowerCase() === target.distro.toLowerCase() ? unc.path : null
  }
  return posix.isAbsolute(cwd) ? cwd : null
}

export class MdeMcpTools {
  private spawns: number[] = []
  private terminals: number[] = []

  private readonly threads: ThreadTools

  constructor(private readonly host: MdeMcpHost) {
    this.threads = new ThreadTools(host)
  }

  async handle(request: MdeMcpRequest): Promise<MdeMcpResponse> {
    if (!this.host.available()) return { ok: false, error: 'The MDE Inbox is not available on this computer, so MDE cannot start threads.' }
    if (!this.host.targetAllowed(request.target)) return { ok: false, error: 'This MDE does not run threads in that OpenCode.' }
    try {
      if (request.tool === 'list_projects') return this.listProjects(request)
      if (request.tool === 'create_thread') return await this.createThread(request)
      if (request.tool === 'open_terminal') return await this.openTerminal(request)
      if (request.tool === 'read_terminal') return await this.readTerminal(request)
      if (THREAD_LINK_TOOLS.includes(request.tool)) return await this.threads.handle(request, () => this.parent(request))
      return { ok: false, error: `Unknown tool: ${request.tool}` }
    } catch (error) {
      if (error instanceof ToolError) return { ok: false, error: error.message }
      throw error
    }
  }

  private listProjects(request: MdeMcpRequest): MdeMcpResponse {
    const key = serviceTargetKey(request.target)
    const projects = this.host.folders()
      .filter((folder) => serviceTargetKey(folder.target) === key)
      .map((folder) => ({
        name: folder.name,
        directory: folder.directory,
        ...(folder.worktree ? { worktree: { branch: folder.worktree.branch, base: folder.worktree.base } } : {}),
      }))
    return { ok: true, text: JSON.stringify({ projects }, null, 2), data: { projects } }
  }

  /**
   * The calling thread, when the caller is an Inbox thread of the same OpenCode or one of its subagents: a
   * subagent works for its thread, so what it starts counts as the thread's. Undefined only for a caller known to
   * be outside the Inbox; throws when that cannot be told, including a call that names no session.
   */
  private async parent(request: MdeMcpRequest): Promise<InboxThread | undefined> {
    // OpenCode names the calling session in every call, so a call without one did not come the usual way.
    if (!request.sessionId) throw new Error('The call names no session.')
    const thread = this.host.thread(request.sessionId)
    if (thread) {
      if (serviceTargetKey(thread.target) !== serviceTargetKey(request.target)) throw new Error('The session is a thread of another OpenCode.')
      return thread
    }
    return (await this.host.threadOfSession(request.target, request.sessionId)) ?? undefined
  }

  /** How many agent-started threads lead up to `thread`: 0 for one a person started. */
  private depth(thread: InboxThread | undefined): number {
    let depth = 0
    const seen = new Set<string>()
    let current = thread
    while (current?.spawnedBy && !seen.has(current.id)) {
      seen.add(current.id)
      depth += 1
      const parentId = current.spawnedBy.threadId
      current = parentId ? this.host.thread(parentId) : undefined
    }
    return depth
  }

  private async folderFor(target: OpenCodeTarget, directory: string, preferredId: string | undefined): Promise<InboxFolder> {
    const key = serviceTargetKey(target)
    const matches = this.host.folders().filter((folder) => serviceTargetKey(folder.target) === key && folder.directory === directory)
    const match = matches.find((folder) => folder.id === preferredId) ?? matches[0]
    return match ?? this.host.addFolder(target, directory)
  }

  /** Refuses a thread when the person turned this off, or over the limit of a minute; returns the time to count it at. */
  private checkSpawnLimit(): number {
    if (this.host.links.settings().start === 'never') {
      throw new ToolError('The user has turned off starting threads in the settings of MDE.')
    }
    const now = this.host.now()
    this.spawns = this.spawns.filter((at) => now - at < 60_000)
    if (this.spawns.length >= MDE_MCP_SPAWNS_PER_MINUTE) {
      throw new ToolError(`Agents may start at most ${MDE_MCP_SPAWNS_PER_MINUTE} threads a minute. Wait a moment and try again.`)
    }
    return now
  }

  /** Refuses a terminal over the limit of a minute; returns the time to count it at. */
  private checkTerminalLimit(): number {
    const now = this.host.now()
    this.terminals = this.terminals.filter((at) => now - at < 60_000)
    if (this.terminals.length >= MDE_MCP_TERMINALS_PER_MINUTE) {
      throw new ToolError(`Agents may open at most ${MDE_MCP_TERMINALS_PER_MINUTE} terminals a minute. Wait a moment and try again.`)
    }
    return now
  }

  private async createThread(request: MdeMcpRequest): Promise<MdeMcpResponse> {
    const args = request.arguments
    const unknown = Object.keys(args).find((key) => !CREATE_KEYS.has(key))
    if (unknown) throw new ToolError(`Unknown argument \`${unknown}\`.`)
    if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new ToolError('`prompt` must say what the new thread should do.')
    if (args.prompt.length > PROMPT_TEXT_LIMIT) throw new ToolError(`\`prompt\` is longer than ${PROMPT_TEXT_LIMIT} characters.`)
    if (PROMPT_CONTROL_CHARACTERS.test(args.prompt)) throw new ToolError('`prompt` holds control characters.')
    const prompt = args.prompt
    const directoryText = optionalText(args, 'directory', 4096)
    const agentText = optionalText(args, 'agent', 128)
    const modelText = optionalText(args, 'model', 1025)
    if (args.worktree !== undefined && args.worktree !== null && !isRecord(args.worktree)) throw new ToolError('`worktree` must be an object.')
    const worktreeArgs = isRecord(args.worktree) ? args.worktree : undefined
    const branch = worktreeArgs ? optionalText(worktreeArgs, 'branch', 100) : undefined
    if (branch) {
      const problem = worktreeBranchProblem(branch)
      if (problem) throw new ToolError(`\`worktree.branch\`: ${problem}`)
    }
    const notify = flagArgument(args.notify, 'notify')
    const baseText = worktreeArgs ? optionalText(worktreeArgs, 'base', 256) : undefined
    if (agentText && !AGENT_ID.test(agentText)) throw new ToolError('`agent` is not an agent name.')

    let parent: InboxThread | undefined
    try {
      parent = await this.parent(request)
    } catch {
      // A thread whose caller cannot be told would run under the configuration instead of the caller's permission
      // mode, so it is not started. Only a caller known to be outside the Inbox gets the configuration.
      throw new ToolError('MDE could not tell which thread is asking, so it cannot tell which permissions the new thread should have, and did not start it.')
    }
    if (this.depth(parent) + 1 > MDE_MCP_MAX_DEPTH) {
      throw new ToolError(`Threads started by agents may only go ${MDE_MCP_MAX_DEPTH} levels deep, and this one is already at the limit.`)
    }
    if (notify && !parent) throw new ToolError('`notify` only works for a thread in the MDE Inbox, and this is none.')
    this.checkSpawnLimit()

    const target = request.target
    const directory = directoryText
      ? directoryArgument(target, directoryText)
      : parent?.directory ?? callerDirectory(target, request.cwd)
    if (!directory) throw new ToolError('MDE cannot tell which directory this thread works in. Pass `directory`.')
    const folder = await this.folderFor(target, directory, parent?.folderId)

    const composer = this.host.composer()
    const model = modelText ? parseModelArgument(modelText) : parent?.model ?? composer.model
    if (!model) throw new ToolError('MDE does not know which model to use. Pass `model` as "provider/model".')
    const agent = agentText ?? composer.agent ?? 'build'
    let worktree: ChatCreateRequest['worktree']
    if (worktreeArgs) {
      if (folder.worktree) throw new ToolError(`${folder.name} is already a Git worktree. Start the thread in it without \`worktree\`, or name the repository's own directory.`)
      const base = baseText ?? await this.host.currentBranch(folder)
      if (!base) throw new ToolError('The directory has no current branch to start the worktree from. Pass `worktree.base`.')
      worktree = { base, ...(branch ? { branch } : {}) }
    }

    // The new thread works for its caller, so it may do no more without asking than the caller may. Agents cannot
    // choose a mode: a thread with no Inbox caller runs under the OpenCode configuration, as its caller does.
    const permissionMode = parent?.permissionMode

    // Checked again and counted with no wait between, right before the work starts: calls arriving together each
    // looked things up above, so only here can they not all slip under the limit.
    const spawnedAt = this.checkSpawnLimit()
    this.spawns.push(spawnedAt)
    const thread = await this.host.create(
      { folderId: folder.id, text: prompt, agent, model, ...(permissionMode ? { permissionMode } : {}), ...(worktree ? { worktree } : {}) },
      parent ? { parentId: parent.id } : {},
    )
    const data = {
      threadId: thread.id,
      title: thread.customTitle ?? thread.title,
      project: folder.name,
      directory: thread.directory,
      permissions: threadPermissionModeInfo(thread.permissionMode ?? 'default').label,
      ...(thread.worktree ? { worktree: { branch: thread.worktree.branch, base: thread.worktree.base } } : {}),
    }
    if (thread.sendError) {
      return { ok: false, error: `MDE started thread ${thread.id} in ${thread.directory}, but could not send it the prompt. Its prompt is kept as a draft in MDE.` }
    }
    const told = notify && parent ? this.threads.tellWhenDone(parent, thread) : ''
    const permissions = thread.permissionMode
      ? `It has the same permissions as this thread (${data.permissions}).`
      : 'Its permissions are the OpenCode settings.'
    return {
      ok: true,
      text: `Started thread ${thread.id} in ${thread.directory}${thread.worktree ? ` (new worktree on branch ${thread.worktree.branch})` : ''}. It works on its own; the person follows it in MDE. ${permissions}${told}\n${JSON.stringify(data, null, 2)}`,
      data,
    }
  }

  private async openTerminal(request: MdeMcpRequest): Promise<MdeMcpResponse> {
    const args = request.arguments
    const unknown = Object.keys(args).find((key) => !TERMINAL_KEYS.has(key))
    if (unknown) throw new ToolError(`Unknown argument \`${unknown}\`.`)
    let command: string | null = null
    if (args.command !== undefined && args.command !== null) {
      if (typeof args.command !== 'string') throw new ToolError('`command` must be a string.')
      // The command is shown and typed exactly as given, so it is checked as given, not trimmed into shape.
      const problem = terminalCommandProblem(args.command)
      if (problem) throw new ToolError(`\`command\` ${problem}.`)
      command = args.command.trim()
    }
    const directoryText = optionalText(args, 'directory', 4096)
    const title = optionalText(args, 'title', MDE_MCP_TERMINAL_TITLE_LIMIT)
    if (title && terminalCommandProblem(title)) throw new ToolError('`title` is not valid.')

    this.checkTerminalLimit()

    const target = request.target
    // The caller only names the pane's origin and its default directory here, so a failed lookup is no reason to refuse.
    const parent = await this.parent(request).catch(() => undefined)
    const directory = directoryText
      ? directoryArgument(target, directoryText)
      : parent?.directory ?? callerDirectory(target, request.cwd)
    if (!directory) throw new ToolError('MDE cannot tell which directory the terminal starts in. Pass `directory`.')

    // Checked again and counted with no wait between, so calls arriving together cannot all slip under the limit.
    const openedAt = this.checkTerminalLimit()
    this.terminals.push(openedAt)
    const paneTitle = title ?? (command ? (command.length > MDE_MCP_TERMINAL_TITLE_LIMIT ? `${command.slice(0, MDE_MCP_TERMINAL_TITLE_LIMIT - 1)}…` : command) : 'Agent terminal')
    let result: McpTerminalResult & { directory: string }
    try {
      result = await this.host.openTerminal({ target, directory, title: paneTitle, command, ...(parent ? { parent } : {}) })
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error))
    }
    const status = result.command === 'running'
      ? `It is running \`${command}\`.`
      : result.command === 'waiting'
        ? `\`${command}\` waits for the person to approve it in MDE; it has not run yet.`
        : 'It is an empty shell.'
    const data = { directory: result.directory, title: paneTitle, command: result.command }
    return {
      ok: true,
      text: `Opened a terminal in ${result.directory}. ${status} You cannot see its output; the person follows it in MDE.\n${JSON.stringify(data, null, 2)}`,
      data,
    }
  }

  private async readTerminal(request: MdeMcpRequest): Promise<MdeMcpResponse> {
    const args = request.arguments
    const unknown = Object.keys(args).find((key) => !READ_KEYS.has(key))
    if (unknown) throw new ToolError(`Unknown argument \`${unknown}\`.`)
    const ref = typeof args.terminal === 'string' ? args.terminal.trim() : ''
    if (!isTerminalRef(ref)) {
      throw new ToolError('`terminal` must be the ref from `[terminal:<ref> "<title>"]` in the person\'s message, for example "k3m9x2qavw".')
    }
    let lines = TERMINAL_READ_DEFAULT_LINES
    if (args.lines !== undefined && args.lines !== null) {
      if (typeof args.lines !== 'number' || !Number.isInteger(args.lines) || args.lines < 1) throw new ToolError('`lines` must be a whole number from 1.')
      lines = Math.min(args.lines, TERMINAL_READ_LINE_LIMIT)
    }
    let reading: TerminalReading
    try {
      reading = await this.host.readTerminal(ref, lines)
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error))
    }
    const text = reading.text.length > TERMINAL_READ_CHAR_LIMIT ? reading.text.slice(-TERMINAL_READ_CHAR_LIMIT) : reading.text
    const shown = text ? text.split('\n').length : 0
    const place = reading.directory ? ` in ${reading.directory}` : ''
    const state = reading.running ? 'Its shell is running.' : 'Its shell has exited.'
    const extent = shown === 0
      ? 'It shows nothing yet.'
      : shown < reading.totalLines
        ? `These are its last ${shown} of ${reading.totalLines} lines:`
        : `This is all of its ${shown} lines:`
    const data = { title: reading.title, directory: reading.directory, running: reading.running, lines: shown, totalLines: reading.totalLines }
    return {
      ok: true,
      text: `Terminal "${reading.title}"${place}. ${state} ${extent}${shown ? `\n\n${text}` : ''}`,
      data,
    }
  }
}
