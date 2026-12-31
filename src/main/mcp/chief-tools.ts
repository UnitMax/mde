import { CHIEF_LIST_TOOL, CHIEF_NOTES_TOOL, CHIEF_READ_TOOL, CHIEF_REVIEW_FOCUS, CHIEF_REVIEW_TOOL, CHIEF_RULES, CHIEF_START_TOOL, CHIEF_TOOLS, THREAD_LINK_SCHEME, type ChiefProposal } from '@shared/chief'
import type { MdeMcpRequest, MdeMcpResponse } from '@shared/mde-mcp'
import type { ChatMessagesPage, ChatRequests, InboxFolder, InboxThread } from '@shared/types'
import { isThreadPermissionMode, THREAD_PERMISSION_MODES, type ThreadPermissionMode } from '@shared/permission-modes'
import { chiefCanReach, type ChiefProposalInput } from '../inbox/chief-proposals'
import { serviceTargetKey } from '../opencode/service/discovery'

/**
 * The tools of the chief of staff, which read other threads and write down what it proposes. They answer one session only: the recorded chief's own,
 * and only while OpenCode shows that session making this very call, so naming its session ID is not enough.
 */

export interface ChiefToolsHost {
  threads(): InboxThread[]
  folders(): InboxFolder[]
  requests(threadId: string): Promise<ChatRequests>
  messages(threadId: string): Promise<ChatMessagesPage>
  /** Whether OpenCode shows this session calling this tool of the MDE MCP now. */
  isCalling(threadId: string, tool: string): Promise<boolean>
  /** Keeps a proposal for the person to decide on; throws with a reason the chief reads. */
  propose(input: ChiefProposalInput): Promise<ChiefProposal>
  /** Changes the chief's notes and gives them back; throws with a reason the chief reads. */
  note(change: { add?: string; remove?: string }): string
  now(): number
}

const LIST_DEFAULT = 40
const LIST_LIMIT = 100
/** Waiting threads whose question is read for a list; each is a request to OpenCode. */
const ASKING_READ = 12
const READ_DEFAULT = 6
const READ_LIMIT = 20
const MESSAGE_CHARS = 3000
const ANSWER_CHARS = 24_000
const REFUSED = 'Only MDE’s chief of staff may use this tool.'

export class ChiefToolError extends Error {}

export function isChiefTool(tool: string): boolean {
  return CHIEF_TOOLS.includes(tool)
}

function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}… (cut)` : text
}

export function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} days ago`
}

function stateOf(thread: InboxThread): string {
  const unread = thread.lastActivityAt > thread.readAt
  if (thread.status === 'attention') return thread.attentionReason === 'permission' ? 'waits for a permission' : 'waits for an answer'
  if (thread.status === 'working') return 'working'
  if (thread.status === 'error') return unread ? 'failed, not seen yet' : 'failed, seen'
  if (thread.status === 'completed') return unread ? 'finished, not seen yet' : 'finished, seen'
  return 'idle'
}

/** What the person has to deal with comes first, then what runs, then the rest; the newest first within each. */
function rank(thread: InboxThread): number {
  if (thread.status === 'attention') return 0
  const unread = thread.lastActivityAt > thread.readAt
  if (thread.status === 'error' && unread) return 1
  if (unread && thread.status !== 'working') return 2
  return thread.status === 'working' ? 3 : 4
}

/** What a thread asks, in a few lines. */
export function askedText({ permissions, forms }: ChatRequests): string[] {
  return [
    ...permissions.map((item) => cut(`Permission for ${item.action}: ${item.message ?? item.resources.join(', ')}`, 500)),
    ...forms.map((form) => cut(`Question: ${[form.title, ...form.fields.map((field) => field.title ?? field.description ?? '')].filter(Boolean).join(' / ')}`, 500)),
  ]
}

function numberArgument(value: unknown, name: string, fallback: number, limit: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new ChiefToolError(`\`${name}\` must be a whole number from 1.`)
  return Math.min(value, limit)
}

function textArgument(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new ChiefToolError(`\`${name}\` must be the text to send.`)
  return value
}

function onlyKeys(args: Record<string, unknown>, keys: string[]): void {
  const unknown = Object.keys(args).find((key) => !keys.includes(key))
  if (unknown) throw new ChiefToolError(`Unknown argument \`${unknown}\`.`)
}

export class ChiefTools {
  constructor(private readonly host: ChiefToolsHost) {}

  async handle(request: MdeMcpRequest): Promise<MdeMcpResponse> {
    const chief = await this.caller(request)
    const args = request.arguments
    const data = request.tool === CHIEF_LIST_TOOL ? await this.list(chief, args)
      : request.tool === CHIEF_READ_TOOL ? await this.read(chief, args)
        : request.tool === CHIEF_NOTES_TOOL ? this.note(args)
          : await this.propose(request.tool === CHIEF_START_TOOL ? this.newThread(chief, args)
            : request.tool === CHIEF_REVIEW_TOOL ? this.review(chief, args) : this.message(chief, args))
    const answer = { rules: CHIEF_RULES, ...data }
    return { ok: true, text: JSON.stringify(answer, null, 2), data: answer }
  }

  private async caller(request: MdeMcpRequest): Promise<InboxThread> {
    const chief = this.host.threads().find((thread) => thread.chief)
    // The session itself, never a subagent's: the chief has none.
    if (!chief || request.sessionId !== chief.id || serviceTargetKey(request.target) !== serviceTargetKey(chief.target)) throw new ChiefToolError(REFUSED)
    if (!await this.host.isCalling(chief.id, request.tool).catch(() => false)) {
      throw new ChiefToolError('MDE could not confirm with OpenCode that its chief of staff is asking, so it did not answer. Try once more.')
    }
    return chief
  }

  /** A thread in the chief's own OpenCode. What others say, above all a sandbox's, is not carried over to its model. */
  private readable(chief: InboxThread, thread: InboxThread): boolean {
    return chiefCanReach(chief, thread)
  }

  private async propose(input: ChiefProposalInput): Promise<Record<string, unknown>> {
    try {
      await this.host.propose(input)
    } catch (error) {
      throw new ChiefToolError(error instanceof Error ? error.message : String(error))
    }
    return { status: 'Proposed. Nothing has happened yet: it waits for the user, who approves, changes or rejects it in MDE.' }
  }

  private newThread(chief: InboxThread, args: Record<string, unknown>): ChiefProposalInput {
    onlyKeys(args, ['project', 'prompt', 'worktree', 'permissions'])
    if (args.worktree !== undefined && args.worktree !== null && typeof args.worktree !== 'boolean') throw new ChiefToolError('`worktree` must be true or false.')
    if (args.permissions !== undefined && args.permissions !== null && !isThreadPermissionMode(args.permissions)) {
      throw new ChiefToolError(`\`permissions\` must be one of: ${THREAD_PERMISSION_MODES.join(', ')}.`)
    }
    const folder = this.host.folders().find((item) => item.directory === args.project && serviceTargetKey(item.target) === serviceTargetKey(chief.target))
    if (!folder) throw new ChiefToolError('`project` must be a `directory` from list_projects.')
    return { kind: 'start', folder, text: textArgument(args.prompt, 'prompt'), worktree: args.worktree === true, ...(args.permissions ? { permissionMode: args.permissions as ThreadPermissionMode } : {}) }
  }

  private review(chief: InboxThread, args: Record<string, unknown>): ChiefProposalInput {
    onlyKeys(args, ['thread', 'focus'])
    const thread = this.host.threads().find((item) => item.id === args.thread && !item.chief)
    if (!thread) throw new ChiefToolError(`\`thread\` must be an \`id\` from ${CHIEF_LIST_TOOL}.`)
    if (!chiefCanReach(chief, thread)) throw new ChiefToolError('This thread cannot be reviewed from here.')
    const focus = args.focus === undefined || args.focus === null || args.focus === '' ? CHIEF_REVIEW_FOCUS : textArgument(args.focus, 'focus')
    return { kind: 'review', thread, text: focus }
  }

  private note(args: Record<string, unknown>): Record<string, unknown> {
    onlyKeys(args, ['add', 'remove'])
    const line = (name: 'add' | 'remove'): string | undefined => {
      const value = args[name]
      if (value === undefined || value === null || value === '') return undefined
      if (typeof value !== 'string') throw new ChiefToolError(`\`${name}\` must be one line of the notes.`)
      return value
    }
    const [add, remove] = [line('add'), line('remove')]
    if (!add && !remove) throw new ChiefToolError('Give `add`, `remove` or both.')
    try {
      return { status: 'Noted.', notes: this.host.note({ ...(add ? { add } : {}), ...(remove ? { remove } : {}) }) }
    } catch (error) {
      throw new ChiefToolError(error instanceof Error ? error.message : String(error))
    }
  }

  private message(chief: InboxThread, args: Record<string, unknown>): ChiefProposalInput {
    onlyKeys(args, ['thread', 'text'])
    const thread = this.host.threads().find((item) => item.id === args.thread && !item.chief)
    if (!thread) throw new ChiefToolError(`\`thread\` must be an \`id\` from ${CHIEF_LIST_TOOL}.`)
    if (!chiefCanReach(chief, thread)) throw new ChiefToolError('You cannot send this thread a message. The user can.')
    return { kind: 'message', thread, text: textArgument(args.text, 'text') }
  }

  private title(thread: InboxThread): string {
    if (thread.target.kind !== 'sandbox') return thread.customTitle ?? thread.title
    // The title was written inside the sandbox, from the conversation there.
    return `Sandbox thread on ${thread.sandbox?.branch ?? 'its own branch'}`
  }

  private project(thread: InboxThread): string {
    const folder = this.host.folders().find((item) => item.id === thread.folderId)
    return folder?.name ?? thread.directory.split(/[\\/]+/).filter(Boolean).at(-1) ?? thread.directory
  }

  private summary(thread: InboxThread): Record<string, unknown> {
    const now = this.host.now()
    return {
      id: thread.id,
      title: this.title(thread),
      // Without brackets, which would end the link's text.
      link: `[${this.title(thread).replace(/[[\]\\\n]/g, ' ').trim() || 'Untitled'}](${THREAD_LINK_SCHEME}${thread.id})`,
      project: this.project(thread),
      state: stateOf(thread),
      ...(thread.status === 'working' && thread.workingSince !== undefined ? { started: ago(thread.workingSince, now) } : { lastActivity: ago(thread.lastActivityAt, now) }),
      ...(thread.backgroundTasks ? { backgroundTasks: thread.backgroundTasks } : {}),
      ...(thread.branch && thread.target.kind !== 'sandbox' ? { branch: thread.branch } : {}),
      ...(thread.pinned ? { pinned: true } : {}),
      ...(thread.snoozedUntil !== undefined ? { snoozed: true } : {}),
    }
  }

  private async list(chief: InboxThread, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    onlyKeys(args, ['limit'])
    const limit = numberArgument(args.limit, 'limit', LIST_DEFAULT, LIST_LIMIT)
    const all = this.host.threads().filter((thread) => !thread.chief && !thread.archived)
      .sort((a, b) => rank(a) - rank(b) || b.lastActivityAt - a.lastActivityAt)
    const shown = all.slice(0, limit)
    const asking = shown.filter((thread) => thread.status === 'attention' && this.readable(chief, thread)).slice(0, ASKING_READ)
    const asked = new Map(await Promise.all(asking.map(async (thread) =>
      // A question that cannot be read leaves the thread listed as waiting.
      [thread.id, askedText(await this.host.requests(thread.id).catch(() => ({ permissions: [], forms: [] })))] as const)))
    return {
      threads: shown.map((thread) => ({
        ...this.summary(thread),
        ...(asked.get(thread.id)?.length ? { asks: asked.get(thread.id) } : {}),
        ...(this.readable(chief, thread) ? {} : { readable: false }),
      })),
      ...(all.length > shown.length ? { notShown: all.length - shown.length } : {}),
      ...(chief.proposals?.length ? { proposalsWaitingForTheUser: chief.proposals.map((item) => this.proposal(item)) } : {}),
    }
  }

  private proposal(item: ChiefProposal): Record<string, unknown> {
    const thread = item.kind !== 'start' ? this.host.threads().find((other) => other.id === item.threadId) : undefined
    const project = item.kind === 'start' ? this.host.folders().find((folder) => folder.id === item.folderId)?.name : undefined
    return { kind: item.kind === 'start' ? 'start a thread' : item.kind === 'review' ? 'review a thread' : 'send a message', ...(thread ? { thread: this.title(thread) } : {}), ...(project ? { project } : {}), ...(item.kind === 'start' && item.permissionMode ? { permissions: item.permissionMode } : {}), text: cut(item.text, 200) }
  }

  private async read(chief: InboxThread, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    onlyKeys(args, ['thread', 'messages'])
    const count = numberArgument(args.messages, 'messages', READ_DEFAULT, READ_LIMIT)
    const thread = this.host.threads().find((item) => item.id === args.thread && !item.chief)
    if (!thread) throw new ChiefToolError(`\`thread\` must be an \`id\` from ${CHIEF_LIST_TOOL}.`)
    if (!this.readable(chief, thread)) {
      throw new ChiefToolError(thread.target.kind === 'sandbox'
        ? 'This is a sandbox thread: its conversation stays in the sandbox. Only its state can be told.'
        : 'This thread’s conversation cannot be read from here. Only its state can be told.')
    }
    const [page, requests] = await Promise.all([
      this.host.messages(thread.id),
      thread.status === 'attention' ? this.host.requests(thread.id).catch(() => null) : null,
    ])
    // OpenCode makes a message of every round of tool calls; only those that say something are worth telling.
    const said: { from: 'user' | 'agent'; at: string; text?: string; error?: string }[] = []
    const now = this.host.now()
    for (const message of page.messages) {
      if (message.kind === 'user') said.push({ from: 'user', at: ago(message.time, now), text: cut(message.text, MESSAGE_CHARS) })
      else if (message.kind === 'assistant') {
        const text = message.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n\n').trim()
        if (text || message.error) {
          said.push({ from: 'agent', at: ago(message.time, now), ...(text ? { text: cut(text, MESSAGE_CHARS) } : {}), ...(message.error ? { error: cut(message.error, 500) } : {}) })
        }
      } else if (message.runFailure || message.runStopped) {
        // OpenCode keeps how a run ended apart from the reply, and only sometimes repeats it there.
        const reason = message.runStopped ? 'The run was stopped before it was done.' : cut(message.text, 500)
        const before = said.at(-1)
        if (before?.from === 'agent' && before.error && (message.runStopped || before.error === reason)) continue
        said.push({ from: 'agent', at: ago(message.time, now), error: reason })
      }
    }
    // The newest matter most, so what does not fit is left out from the start.
    const kept: typeof said = []
    let size = 0
    for (const item of said.slice(-count).reverse()) {
      size += (item.text?.length ?? 0) + (item.error?.length ?? 0)
      if (kept.length > 0 && size > ANSWER_CHARS) break
      kept.unshift(item)
    }
    const asks = requests ? askedText(requests) : []
    return { thread: this.summary(thread), ...(asks.length ? { asks } : {}), messages: kept }
  }
}
