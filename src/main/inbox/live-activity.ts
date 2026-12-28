import { LIVE_LABEL_MAX_LENGTH, type LiveActivity, type LiveCallKind } from '@shared/live'
import type { OpenCodeTarget } from '@shared/types'
import { serviceTargetKey } from '../opencode/service/discovery'
import { serviceEventSessionId, type ServiceEvent } from '../opencode/service/events'

interface OpenCall {
  session: string
  target: string
  threadId: string
  callId: string
}

interface RunningAgent {
  target: string
  threadId: string
  agentId: string
  /** The call that started it; null when that was before the view was opened. */
  call: string | null
}

/** The thread a session belongs to, and the session's own title when it is a subagent's. */
export interface LiveOwner {
  threadId: string
  title: string | null
}

export interface LiveActivityDependencies {
  /** The recorded thread a session belongs to, itself or the one its subagent runs under; null for none. */
  threadOf(target: OpenCodeTarget, sessionId: string): Promise<LiveOwner | null>
  send(activity: LiveActivity): void
}

const CALL_ID = /^[\x21-\x7e]{1,200}$/
/** The most calls followed at once; a service that never ends its calls must not fill the memory. */
const CALLS_LIMIT = 500
const EXECUTION_ENDS = new Set(['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'])

const KINDS: Record<string, LiveCallKind> = {
  read: 'read', list: 'read', ls: 'read', skill: 'read',
  grep: 'search', glob: 'search', search: 'search',
  write: 'edit', edit: 'edit', multiedit: 'edit', patch: 'edit', apply_patch: 'edit',
  shell: 'run', bash: 'run', execute: 'run',
  webfetch: 'web', fetch: 'web', websearch: 'web', codesearch: 'web',
}
const AGENT_TOOLS = new Set(['subagent', 'task'])
const SESSION_ID = /^ses_[A-Za-z0-9_-]{1,200}$/
/** Calls that are no work on anything: a question is seen by the thread waiting, a to-do list by nobody. */
const SILENT = new Set(['question', 'todowrite', 'todoread', 'todo'])

const text = (input: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/** One line without control characters, cut to the length a label may have. */
function clean(value: string): string {
  const line = value.slice(0, 2_000).split(/[\r\n]/).find((part) => part.trim()) ?? ''
  const plain = line.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  const characters = Array.from(plain)
  return characters.length > LIVE_LABEL_MAX_LENGTH ? `${characters.slice(0, LIVE_LABEL_MAX_LENGTH - 1).join('').trimEnd()}…` : plain
}

/** The first file a patch names. */
const patchedFile = (patch: string | null): string | null => patch?.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m)?.[1] ?? null
const baseName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

/** A tool call in a few words. The tool's name is not known for a call that began before the view was opened. */
export function describeCall(tool: string | undefined, input: Record<string, unknown>): { kind: LiveCallKind; label: string } {
  const name = tool?.toLowerCase()
  const command = text(input, 'command')
  const kind = (name && KINDS[name]) || (!name && command ? 'run' : 'other')
  const file = text(input, 'path', 'filePath', 'file_path') ?? patchedFile(text(input, 'patch', 'patchText'))
  let label: string | null
  // Where the command runs says less than what it is.
  if (command) label = command.replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/, '')
  else if (kind === 'search') label = text(input, 'pattern', 'query')
  else if (kind === 'web') {
    const url = text(input, 'url')
    label = text(input, 'query') ?? (url && URL.canParse(url) ? new URL(url).host.replace(/^www\./, '') : null)
  } else label = file ? baseName(file) : text(input, 'name', 'description')
  return { kind, label: clean(label ?? '') || clean((tool ?? 'tool').replace(/[_\-.]+/g, ' ')) || 'tool' }
}

/** Follows the tool calls in the service events while the live view is open, and says nothing otherwise. */
export class LiveActivityFeed {
  private active = false
  /** The names of calls whose input is still being written, which the event that starts them leaves out. */
  private readonly names = new Map<string, string>()
  /** The calls told of and not ended. */
  private readonly open = new Map<string, OpenCall>()
  /** What each call that starts a subagent asks of it, until the subagent's session is known. */
  private readonly asked = new Map<string, string>()
  /** The subagents told of and not ended, by their session. */
  private readonly agents = new Map<string, RunningAgent>()

  constructor(private readonly dependencies: LiveActivityDependencies) {}

  setActive(active: boolean): void {
    this.active = active
    this.names.clear()
    this.open.clear()
    this.asked.clear()
    this.agents.clear()
  }

  apply(event: ServiceEvent, target: OpenCodeTarget): void {
    if (!this.active) return
    const sessionId = serviceEventSessionId(event)
    if (!sessionId) return
    const targetKey = serviceTargetKey(target)
    const session = `${targetKey}\n${sessionId}`
    if (EXECUTION_ENDS.has(event.type)) {
      // Nothing runs on after its session has stopped, whether or not OpenCode said how the call ended.
      void this.owner(target, sessionId).then(() => {
        this.endCalls((call) => call.session === session, true)
        this.endAgent(session, event.type === 'session.execution.succeeded')
      })
      return
    }
    const { id: callId, name, input } = event.data
    if (typeof callId !== 'string' || !CALL_ID.test(callId)) return
    const key = `${session}\n${callId}`
    const metadata = event.data.metadata !== null && typeof event.data.metadata === 'object' ? event.data.metadata as Record<string, unknown> : {}
    if (event.type === 'session.tool.input.started') {
      if (typeof name === 'string' && name.length <= 200 && this.names.size < CALLS_LIMIT) this.names.set(key, name)
    } else if (event.type === 'session.tool.called') {
      const tool = this.names.get(key)
      this.names.delete(key)
      if (tool && SILENT.has(tool.toLowerCase())) return
      const fields = input !== null && typeof input === 'object' ? input as Record<string, unknown> : {}
      if (tool && AGENT_TOOLS.has(tool.toLowerCase())) {
        // Told of once its session is known, which is a moment later.
        if (this.asked.size < CALLS_LIMIT) this.asked.set(key, clean(text(fields, 'description') ?? '') || 'Subagent')
        return
      }
      const call = describeCall(tool, fields)
      void this.owner(target, sessionId).then((owner) => {
        if (!this.active || !owner || this.open.has(key) || this.open.size >= CALLS_LIMIT) return
        const { threadId } = owner
        const agentId = threadId === sessionId ? null : sessionId
        // A subagent that was at work before the view was opened is known by the title OpenCode gave its session.
        if (agentId) this.startAgent(session, { target: targetKey, threadId, agentId, call: null }, clean(owner.title ?? '') || 'Subagent', null)
        this.open.set(key, { session, target: targetKey, threadId, callId })
        this.dependencies.send({ type: 'started', threadId, callId, ...call, agentId })
      })
    } else if (event.type === 'session.tool.progress') {
      const agentId = metadata.sessionID
      const asked = this.asked.get(key)
      if (asked === undefined || typeof agentId !== 'string' || !SESSION_ID.test(agentId)) return
      this.asked.delete(key)
      void this.owner(target, sessionId).then((owner) => {
        if (!this.active || !owner) return
        this.startAgent(`${targetKey}\n${agentId}`, { target: targetKey, threadId: owner.threadId, agentId, call: key }, asked, owner.threadId === sessionId ? null : sessionId)
      })
    } else if (event.type === 'session.tool.success' || event.type === 'session.tool.failed') {
      this.names.delete(key)
      const asked = this.asked.get(key)
      this.asked.delete(key)
      const succeeded = event.type === 'session.tool.success'
      const ok = succeeded && (typeof metadata.exit !== 'number' || metadata.exit === 0)
      // After the same wait as its start, so a call never ends before it began.
      void this.owner(target, sessionId).then((owner) => {
        if (!this.active || !owner) return
        const { threadId } = owner
        if (asked !== undefined && !ok) {
          // The subagent never came to be: what is left to show is a call that failed.
          this.dependencies.send({ type: 'started', threadId, callId, kind: 'other', label: asked, agentId: threadId === sessionId ? null : sessionId })
          this.dependencies.send({ type: 'ended', threadId, callId, ok })
        }
        this.endCalls((_call, other) => other === key, ok)
        // OpenCode answers the call at once when the subagent works in the background; it ends with its session then.
        if (succeeded && metadata.status === 'running') return
        for (const [child, agent] of this.agents) if (agent.call === key) this.endAgent(child, ok)
      })
    }
  }

  /** The connection to a service was lost for a while: how its calls ended was missed. */
  reconnected(target: OpenCodeTarget): void {
    const targetKey = serviceTargetKey(target)
    this.names.clear()
    this.asked.clear()
    this.endCalls((call) => call.target === targetKey, true)
    for (const [session, agent] of this.agents) if (agent.target === targetKey) this.endAgent(session, true)
  }

  private owner(target: OpenCodeTarget, sessionId: string): Promise<LiveOwner | null> {
    return this.dependencies.threadOf(target, sessionId).catch(() => null)
  }

  private startAgent(session: string, agent: RunningAgent, name: string, by: string | null): void {
    if (this.agents.has(session) || this.agents.size >= CALLS_LIMIT) return
    this.agents.set(session, agent)
    this.dependencies.send({ type: 'agent-started', threadId: agent.threadId, agentId: agent.agentId, name, by })
  }

  private endAgent(session: string, ok: boolean): void {
    const agent = this.agents.get(session)
    if (!agent) return
    this.endCalls((call) => call.session === session, true)
    this.agents.delete(session)
    this.dependencies.send({ type: 'agent-ended', threadId: agent.threadId, agentId: agent.agentId, ok })
  }

  private endCalls(which: (call: OpenCall, key: string) => boolean, ok: boolean): void {
    for (const [key, call] of this.open) {
      if (!which(call, key)) continue
      this.open.delete(key)
      this.dependencies.send({ type: 'ended', threadId: call.threadId, callId: call.callId, ok })
    }
  }
}
