import { LIVE_LABEL_MAX_LENGTH, type LiveActivity, type LiveCallKind } from '@shared/live'
import type { OpenCodeTarget } from '@shared/types'
import { serviceTargetKey } from '../opencode/service/discovery'
import { serviceEventSessionId, type ServiceEvent } from '../opencode/service/events'

interface OpenCall {
  session: string
  target: string
  threadId: string
  callId: string
  /** It started a subagent that works in the background, so how that ends is how the call ends. */
  handedOver?: true
}

export interface LiveActivityDependencies {
  /** The recorded thread a session belongs to, itself or the one its subagent runs under; null for none. */
  threadOf(target: OpenCodeTarget, sessionId: string): Promise<string | null>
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
  subagent: 'agent', task: 'agent',
}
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
  } else if (kind === 'agent') label = text(input, 'description')
  else label = file ? baseName(file) : text(input, 'name', 'description')
  return { kind, label: clean(label ?? '') || clean((tool ?? 'tool').replace(/[_\-.]+/g, ' ')) || 'tool' }
}

/** Follows the tool calls in the service events while the live view is open, and says nothing otherwise. */
export class LiveActivityFeed {
  private active = false
  /** The names of calls whose input is still being written, which the event that starts them leaves out. */
  private readonly names = new Map<string, string>()
  /** The calls told of and not ended, with the session whose stop ends them: the one that made them, or the subagent they started. */
  private readonly open = new Map<string, OpenCall>()

  constructor(private readonly dependencies: LiveActivityDependencies) {}

  setActive(active: boolean): void {
    this.active = active
    this.names.clear()
    this.open.clear()
  }

  apply(event: ServiceEvent, target: OpenCodeTarget): void {
    if (!this.active) return
    const sessionId = serviceEventSessionId(event)
    if (!sessionId) return
    const targetKey = serviceTargetKey(target)
    const session = `${targetKey}\n${sessionId}`
    if (EXECUTION_ENDS.has(event.type)) {
      // Nothing runs on after its session has stopped, whether or not OpenCode said how the call ended.
      const failed = event.type === 'session.execution.failed'
      void this.owner(target, sessionId).then(() => this.end((call) => call.session === session, (call) => !(failed && call.handedOver)))
      return
    }
    const { id: callId, name, input } = event.data
    if (typeof callId !== 'string' || !CALL_ID.test(callId)) return
    const key = `${session}\n${callId}`
    if (event.type === 'session.tool.input.started') {
      if (typeof name === 'string' && name.length <= 200 && this.names.size < CALLS_LIMIT) this.names.set(key, name)
    } else if (event.type === 'session.tool.called') {
      const tool = this.names.get(key)
      this.names.delete(key)
      if (tool && SILENT.has(tool.toLowerCase())) return
      const call = describeCall(tool, input !== null && typeof input === 'object' ? input as Record<string, unknown> : {})
      void this.owner(target, sessionId).then((threadId) => {
        if (!this.active || !threadId || this.open.has(key) || this.open.size >= CALLS_LIMIT) return
        this.open.set(key, { session, target: targetKey, threadId, callId })
        this.dependencies.send({ type: 'started', threadId, callId, ...call, subagent: threadId !== sessionId })
      })
    } else if (event.type === 'session.tool.success' || event.type === 'session.tool.failed') {
      this.names.delete(key)
      const metadata = event.data.metadata !== null && typeof event.data.metadata === 'object' ? event.data.metadata as Record<string, unknown> : {}
      const succeeded = event.type === 'session.tool.success'
      const ok = succeeded && (typeof metadata.exit !== 'number' || metadata.exit === 0)
      const child = succeeded && metadata.status === 'running' && typeof metadata.sessionID === 'string' ? `${targetKey}\n${metadata.sessionID}` : null
      // After the same wait as its start, so a call never ends before it began.
      void this.owner(target, sessionId).then(() => {
        const call = this.open.get(key)
        // OpenCode answers the call at once when the subagent works in the background, and goes on with the turn.
        if (child && call) Object.assign(call, { session: child, handedOver: true })
        else this.end((_call, other) => other === key, () => ok)
      })
    }
  }

  /** The connection to a service was lost for a while: how its calls ended was missed. */
  reconnected(target: OpenCodeTarget): void {
    const targetKey = serviceTargetKey(target)
    this.names.clear()
    this.end((call) => call.target === targetKey, () => true)
  }

  private owner(target: OpenCodeTarget, sessionId: string): Promise<string | null> {
    return this.dependencies.threadOf(target, sessionId).catch(() => null)
  }

  private end(which: (call: OpenCall, key: string) => boolean, ok: (call: OpenCall) => boolean): void {
    for (const [key, call] of [...this.open]) {
      if (!which(call, key)) continue
      this.open.delete(key)
      this.dependencies.send({ type: 'ended', threadId: call.threadId, callId: call.callId, ok: ok(call) })
    }
  }
}
