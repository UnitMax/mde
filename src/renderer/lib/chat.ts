import { CHAT_TEXT_LIMIT } from '@shared/chat-limits'
import type {
  ChatAgent,
  ChatDelivery,
  ChatForm,
  ChatFormField,
  ChatFormValue,
  ChatMessage,
  ChatModel,
  ChatPart,
  ChatPendingMessage,
  ChatProviderError,
  ChatRevert,
  ChatSubagentReport,
  ChatTokens,
  ChatUsage,
  OpenCodeModelRef,
} from '@shared/types'

/** Whether a turn of the agent begins with this: the person's message, a goal's note, or something of another thread. */
export function startsTurn(message: ChatMessage): boolean {
  return message.kind === 'user' || (message.kind === 'note' && (message.goal !== undefined || message.thread?.wakes === true))
}

/** Build first, then Plan, then any other agents alphabetically. */
export function orderAgents(agents: readonly ChatAgent[]): ChatAgent[] {
  const rank = (agent: ChatAgent): number => (agent.id === 'build' ? 0 : agent.id === 'plan' ? 1 : 2)
  return [...agents].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

export function modelKey(model: Pick<OpenCodeModelRef, 'id' | 'providerId'>): string {
  return `${model.providerId}/${model.id}`
}

export function sameModelRef(a: OpenCodeModelRef | null | undefined, b: OpenCodeModelRef | null | undefined): boolean {
  return Boolean(a && b && a.id === b.id && a.providerId === b.providerId && a.variant === b.variant)
}

/** Display labels only; the available IDs always come from OpenCode. */
export function modelVariantLabel(id: string): string {
  if (id === 'xhigh') return 'Extra high'
  return id.charAt(0).toUpperCase() + id.slice(1).replace(/[_-]/g, ' ')
}

export function findModel(models: readonly ChatModel[], ref: OpenCodeModelRef | null | undefined): ChatModel | undefined {
  return ref ? models.find((model) => model.id === ref.id && model.providerId === ref.providerId) : undefined
}

/** A readable name for a model, also when it is not in the current list. */
export function modelName(models: readonly ChatModel[], ref: OpenCodeModelRef | null | undefined): string {
  if (!ref) return 'Choose a model'
  return findModel(models, ref)?.name ?? ref.id
}

export interface ModelGroup {
  providerId: string
  providerName: string
  models: ChatModel[]
}

/**
 * Models grouped by provider for the picker. A query matches the model name,
 * its ID, or the provider name, word by word.
 */
export function groupModels(models: readonly ChatModel[], query: string): ModelGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = new Map<string, ModelGroup>()
  for (const model of models) {
    const haystack = `${model.name} ${model.id} ${model.providerName} ${model.providerId}`.toLowerCase()
    if (!words.every((word) => haystack.includes(word))) continue
    let group = groups.get(model.providerId)
    if (!group) {
      group = { providerId: model.providerId, providerName: model.providerName, models: [] }
      groups.set(model.providerId, group)
    }
    group.models.push(model)
  }
  return [...groups.values()]
    .map((group) => ({ ...group, models: [...group.models].sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.providerName.localeCompare(b.providerName))
}

/** The model and agent the composer starts with: the last choice if it still exists, else the defaults. */
export function initialChoice(
  options: { agents: ChatAgent[]; models: ChatModel[]; defaultModel: OpenCodeModelRef | null; defaultAgent: string | null },
  remembered: { agent?: string; model?: OpenCodeModelRef },
): { agent: string | null; model: OpenCodeModelRef | null } {
  const agent = remembered.agent && options.agents.some((item) => item.id === remembered.agent)
    ? remembered.agent
    : options.defaultAgent ?? orderAgents(options.agents)[0]?.id ?? null
  const rememberedModel = findModel(options.models, remembered.model)
  const model = rememberedModel
    ? {
        id: rememberedModel.id,
        providerId: rememberedModel.providerId,
        ...(remembered.model?.variant && rememberedModel.variants?.includes(remembered.model.variant)
          ? { variant: remembered.model.variant } : {}),
      }
    : options.defaultModel ?? (options.models[0] ? { id: options.models[0].id, providerId: options.models[0].providerId } : null)
  return { agent, model }
}

/** How full the context window is before the display turns amber and then red. */
export const CONTEXT_WARN_RATIO = 0.7
export const CONTEXT_DANGER_RATIO = 0.9

export type ContextTone = 'normal' | 'warn' | 'danger'


export interface ContextUsage {
  /** Tokens the conversation held after the latest model step. */
  used: number
  /** That step's tokens by kind; they add up to `used`. */
  step: ChatTokens
  /** The model's context window, or null when OpenCode does not report one. */
  limit: number | null
  /** `used / limit`, which can pass 1; null without a limit. */
  ratio: number | null
  tone: ContextTone
  /** The most tokens one reply can have, when known. */
  outputLimit: number | null
  modelName: string | null
  /** The thread's totals, when OpenCode reported them. */
  thread: ChatUsage | null
  /**
   * Set when the conversation was compacted after that step. What it holds now is not known until the next
   * reply reports it, so `used` is what it held before, `ratio` is null and the tone stays normal.
   */
  compacted: { summaryTokens: number | null } | null
}

/** What one step added up to: its whole prompt (cached or not) plus what the model wrote. */
export function stepContext(tokens: ChatTokens): number {
  return tokens.input + tokens.output + tokens.reasoning + tokens.cacheRead + tokens.cacheWrite
}

/** The newest finished step that reports tokens; a step still streaming has no count yet. */
export function latestStepTokens(messages: readonly ChatMessage[]): ChatTokens | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'assistant' && message.completed && message.tokens && stepContext(message.tokens) > 0) {
      return message.tokens
    }
  }
  return null
}

/**
 * The compaction that came after the newest finished step, if one did: the summary has taken the place of
 * the conversation, but only a later reply says how big the context is now. A compaction that is running or
 * failed changes nothing about it.
 */
function compactedSinceLastStep(messages: readonly ChatMessage[]): { summaryTokens: number | null } | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'assistant' && message.completed && message.tokens && stepContext(message.tokens) > 0) return null
    if (message.kind === 'note' && message.compaction?.status === 'completed') return { summaryTokens: message.compaction.summaryTokens ?? null }
  }
  return null
}

/** What compacting is doing: the work is under way, or it is asked for and waits for the agent to finish; null for neither. */
export type CompactionState = 'running' | 'held' | null

/**
 * Whether a compaction is under way. It is running when the newest compaction note says so and the thread is
 * working (a note left "running" by a service that stopped is not), and held when the service holds a request
 * until the agent is done.
 */
export function compactionState(messages: readonly ChatMessage[], input: { running: boolean; held: boolean }): CompactionState {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'note' && message.compaction) {
      if (message.compaction.status === 'running' && input.running) return 'running'
      break
    }
  }
  return input.held ? 'held' : null
}

/**
 * What an active goal is doing right now.
 * - `attention`: the agent waits for the person (a permission or a question is open).
 * - `reviewing`: the agent has finished a step and nothing else is running, but the thread is still busy: OpenCode's
 *   reviewer is reading the conversation to decide whether the goal is met, which takes a model call.
 * - `waiting`: nothing is running at all, which for an active goal is the reviewer waiting on a background shell.
 * - `working`: otherwise.
 */
export type GoalPhase = 'working' | 'reviewing' | 'attention' | 'waiting'

export function goalPhase(messages: readonly ChatMessage[], input: { running: boolean; asking: boolean }): GoalPhase {
  if (input.asking) return 'attention'
  if (!input.running) return 'waiting'
  const last = messages[messages.length - 1]
  return last?.kind === 'assistant' && last.completed && !last.error ? 'reviewing' : 'working'
}

export function contextTone(ratio: number | null): ContextTone {
  if (ratio === null) return 'normal'
  return ratio >= CONTEXT_DANGER_RATIO ? 'danger' : ratio >= CONTEXT_WARN_RATIO ? 'warn' : 'normal'
}

/**
 * How much of the context window the conversation fills, measured at its latest step. The window
 * is the chosen model's, so switching models in the composer shows the effect before sending.
 * Null until a step has finished: there is nothing to measure yet.
 */
export function contextUsage(input: {
  messages: readonly ChatMessage[]
  usage?: ChatUsage | null
  model?: ChatModel
}): ContextUsage | null {
  const step = latestStepTokens(input.messages)
  if (!step) return null
  const used = stepContext(step)
  const limit = input.model?.contextLimit ?? null
  const compacted = compactedSinceLastStep(input.messages)
  const ratio = limit && !compacted ? used / limit : null
  return {
    used,
    step,
    limit,
    ratio,
    compacted,
    tone: contextTone(ratio),
    outputLimit: input.model?.outputLimit ?? null,
    modelName: input.model?.name ?? null,
    thread: input.usage ?? null,
  }
}

function trimZeros(text: string): string {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text
}

/** A short token count: 842, 4.2K, 42.3K, 412K, 1.05M. */
export function formatTokens(value: number): string {
  const tokens = Math.max(0, value)
  if (tokens < 1000) return String(Math.round(tokens))
  if (tokens < 999_500) {
    const thousands = tokens / 1000
    return `${thousands < 100 ? trimZeros(thousands.toFixed(1)) : Math.round(thousands)}K`
  }
  const millions = tokens / 1_000_000
  return `${trimZeros(millions.toFixed(millions < 10 ? 2 : 1))}M`
}

/** The exact count with thousands separators. */
export function formatExactTokens(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

/** "21%", "<1%" for a sliver, and "0%" for none. */
export function formatPercent(ratio: number): string {
  if (ratio <= 0) return '0%'
  if (ratio < 0.01) return '<1%'
  return `${Math.round(ratio * 100)}%`
}

/** US dollars: cents normally, four decimals for a fraction of a cent. */
export function formatCost(cost: number): string {
  const digits = cost > 0 && cost < 0.01 ? { minimumFractionDigits: 2, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 }
  return `$${cost.toLocaleString('en-US', digits)}`
}

export interface TurnStat {
  /** How long the turn took in milliseconds. */
  ms: number
  /** How fast the model generated during the turn; null when it cannot be told. */
  tokensPerSecond: number | null
}

export interface TurnStats {
  /** Each finished turn, by the ID of its last assistant message. */
  finished: Map<string, TurnStat>
  /**
   * The same turns by the ID of the message that began them (the person's message, or a goal note): its line is shown
   * right under that message, at the top of the agent's answer.
   */
  startedBy: Map<string, TurnStat>
  /**
   * When the turn still in progress began, on the service's clock; null when that turn is not in the
   * loaded messages or when nothing is in progress.
   */
  openSince: number | null
  /** The message that began the turn in progress (its line goes under it), when that turn has one in the loaded messages. */
  openStart: string | null
}

/**
 * How fast the model generated over a turn, worked out the way OpenCode's own interface does it:
 * the output and reasoning tokens of every step, divided by the time those steps spent generating,
 * from the step's creation to the end of its stream. The time a step then spends running tools is
 * not counted. Null when any step has no stream end or start time (one still going, or one the
 * service gave no times for) or when there is nothing to divide.
 */
export function tokensPerSecond(steps: readonly Extract<ChatMessage, { kind: 'assistant' }>[]): number | null {
  if (steps.length === 0) return null
  let tokens = 0
  let generating = 0
  for (const step of steps) {
    if (step.streamedAt === undefined || step.time <= 0) return null
    generating += Math.max(0, step.streamedAt - step.time)
    tokens += (step.tokens?.output ?? 0) + (step.tokens?.reasoning ?? 0)
  }
  return tokens > 0 && generating > 0 ? tokens / (generating / 1000) : null
}

/**
 * How long each turn of the conversation took, and how fast the model generated in it. A turn is a
 * user message and everything after it up to the next user message: the user's request, then the
 * steps the agent took to answer it. It began when the user sent the message and ended when its last
 * step finished, so both times come from the service's clock and the difference is right whatever
 * this computer's clock says.
 *
 * A goal starts work without a user message: OpenCode writes a note when a goal is set, when it is
 * resumed, and each time its reviewer sends the agent back to work. Each of those begins a turn too.
 * Counted from the last user message instead, a goal set a day after it would report a day of work, and
 * the reviewer's time between rounds would be counted as the agent's.
 *
 * A turn is keyed by its last step, ahead of any note about how the run ended (`finished`), and by the message that
 * began it (`startedBy`), under which its line is shown, as Codex shows it. A turn
 * is left out when its start is not loaded, or when it has no finished step; one with a step still
 * running is the turn in progress.
 *
 * While the agent `running`, the last turn is in progress whatever its steps say: OpenCode writes a message per
 * round of tool calls, and between two rounds every step so far is finished, which is not the end of the turn.
 */
export function turnStats(messages: readonly ChatMessage[], running = false): TurnStats {
  const finished = new Map<string, TurnStat>()
  const startedBy = new Map<string, TurnStat>()
  let startId: string | null = null
  let startedAt: number | null = null
  let endedAt: number | null = null
  let anchor: string | null = null
  let open = false
  let steps: Extract<ChatMessage, { kind: 'assistant' }>[] = []

  const close = (): void => {
    if (startedAt !== null && anchor !== null && endedAt !== null && !open) {
      const stat = { ms: Math.max(0, endedAt - startedAt), tokensPerSecond: tokensPerSecond(steps) }
      finished.set(anchor, stat)
      if (startId !== null) startedBy.set(startId, stat)
    }
  }

  for (const message of messages) {
    if (startsTurn(message)) {
      close()
      // A message without a time (0) says nothing about when the turn began.
      startedAt = message.time > 0 ? message.time : null
      endedAt = null
      startId = message.id
      anchor = message.id
      open = false
      steps = []
    } else if (message.kind === 'assistant') {
      anchor = message.id
      steps.push(message)
      if (message.completedAt === undefined) open = true
      else endedAt = Math.max(endedAt ?? 0, message.completedAt)
    }
  }
  if (running) open = true
  close()
  const inProgress = open || endedAt === null
  return {
    finished,
    startedBy,
    openSince: startedAt !== null && inProgress ? startedAt : null,
    openStart: startId !== null && inProgress ? startId : null,
  }
}

/** Text streamed for one part of a message that may not be fetched yet. */
export interface LivePart {
  messageId: string
  part: 'text' | 'reasoning'
  ordinal: number
  text: string
  /** More came than `CHAT_TEXT_LIMIT`; only the start is kept, as when the message is fetched. */
  truncated?: boolean
}

/** Text cut to `CHAT_TEXT_LIMIT`, saying whether it was. */
function withinLimit(text: string): { text: string; truncated?: boolean } {
  return text.length > CHAT_TEXT_LIMIT ? { text: text.slice(0, CHAT_TEXT_LIMIT), truncated: true } : { text }
}

/**
 * Adds streamed text to its part. A part stops growing at `CHAT_TEXT_LIMIT`, the same cut the fetched message gets, so
 * an agent that writes without end cannot fill memory or make each redraw slower than the last.
 */
export function appendLive(
  live: readonly LivePart[],
  delta: { messageId: string; part: 'text' | 'reasoning'; ordinal: number; delta: string },
): LivePart[] {
  const index = live.findIndex((item) =>
    item.messageId === delta.messageId && item.part === delta.part && item.ordinal === delta.ordinal)
  if (index < 0) return [...live, { messageId: delta.messageId, part: delta.part, ordinal: delta.ordinal, ...withinLimit(delta.delta) }]
  const current = live[index]!
  if (current.truncated) return live as LivePart[]
  const next = [...live]
  next[index] = { ...current, ...withinLimit(current.text + delta.delta) }
  return next
}

function nthPartIndex(parts: readonly ChatPart[], kind: 'text' | 'reasoning', ordinal: number): number {
  let seen = -1
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index]!.kind === kind && ++seen === ordinal) return index
  }
  return -1
}

/**
 * Lays streamed text over the fetched messages: a part already fetched shows
 * whichever text is longer, a part not fetched yet is appended, and a message
 * not fetched yet appears at the end.
 */
export function mergeLive(messages: readonly ChatMessage[], live: readonly LivePart[], fallback?: { agent: string; model: OpenCodeModelRef }): ChatMessage[] {
  if (live.length === 0) return messages as ChatMessage[]
  const result = [...messages]
  for (const item of live) {
    let index = result.findIndex((message) => message.id === item.messageId)
    if (index < 0) {
      if (!fallback) continue
      result.push({ kind: 'assistant', id: item.messageId, time: Date.now(), agent: fallback.agent, model: fallback.model, parts: [], completed: false })
      index = result.length - 1
    }
    const message = result[index]!
    if (message.kind !== 'assistant') continue
    const parts = [...message.parts]
    const at = nthPartIndex(parts, item.part, item.ordinal)
    const streamed = { kind: item.part, text: item.text, ...(item.truncated ? { truncated: true } : {}) }
    if (at < 0) parts.push(streamed)
    else if ((parts[at] as { text: string }).text.length < item.text.length) parts[at] = streamed
    result[index] = { ...message, parts }
  }
  return result
}

/**
 * Where the drawn part of a conversation begins: at the message `from` names, or at the one after it
 * when that one is gone. It is never fewer than the newest `count` messages, which is also what is
 * drawn while nothing is named. IDs sort in the order of the conversation.
 */
export function drawnStart(messages: readonly { id: string }[], from: string | null, count: number): number {
  const newest = Math.max(0, messages.length - count)
  if (from === null) return newest
  const at = messages.findIndex((message) => message.id >= from)
  return at < 0 ? newest : Math.min(at, newest)
}

/**
 * Drops streamed text the fetched messages have caught up with for good: that of a finished message
 * whose fetched part is as long. A part still streaming keeps its text even when a fetch has caught
 * up, because the next delta is added to it: dropped, the delta would start a new piece that holds
 * only the text from there on, and that piece wins over the fetched text once it is longer.
 */
export function pruneLive(messages: readonly ChatMessage[], live: readonly LivePart[]): LivePart[] {
  return live.filter((item) => {
    const message = messages.find((entry) => entry.id === item.messageId)
    if (!message || message.kind !== 'assistant' || message.completedAt === undefined) return true
    const at = nthPartIndex(message.parts, item.part, item.ordinal)
    return at < 0 || (message.parts[at] as { text: string }).text.length < item.text.length
  })
}

function parseInput(input: string): Record<string, unknown> {
  try {
    const value = JSON.parse(input) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/**
 * The messages a staged revert leaves in view: those before its first hidden message. OpenCode
 * orders messages by ID and its own interface cuts at the same place, so this does the same. The
 * messages come back as they are when nothing is staged.
 */
export function hideReverted(messages: ChatMessage[], revert: ChatRevert | null | undefined): ChatMessage[] {
  if (!revert) return messages
  return messages.filter((message) => message.id < revert.messageId)
}

/** Keep the assistant error and omit a run-ending note only when it adds nothing to it. */
export function hideRepeatedRunFailures(messages: ChatMessage[]): ChatMessage[] {
  let step: Extract<ChatMessage, { kind: 'assistant' }> | undefined
  return messages.filter((message) => {
    if (message.kind === 'assistant') step = message
    else if (message.kind === 'user' || startsTurn(message)) step = undefined
    else if (message.runFailure) {
      const error = step?.error?.trim()
      const known = step?.providerError
      const sameDetails = Object.entries(message.providerError ?? {})
        .every(([key, value]) => known?.[key as keyof ChatProviderError] === value)
      const repeated = message.tone !== 'info' && Boolean(error) && message.text.trim() === error && !message.detail?.trim() && sameDetails
      step = undefined
      return !repeated
    }
    return true
  })
}

/**
 * How many of the user's own messages a staged revert hides. It counts the loaded ones, and that is
 * all of them once a message before the cut is loaded, because older pages hold nothing after it.
 */
export function revertedMessageCount(messages: readonly ChatMessage[], revert: ChatRevert | null | undefined): number {
  if (!revert) return 0
  return messages.reduce((total, message) => total + (message.kind === 'user' && message.id >= revert.messageId ? 1 : 0), 0)
}

/** What each way of delivering a message to a busy agent does, as a phrase to follow a name or a dash. */
export const DELIVERY_HINT: Record<ChatDelivery, string> = {
  steer: 'the agent reads it at its next step',
  queue: 'sent when the agent is done',
}

/**
 * The messages held for the agent after a read of the service. The read is the truth about what the
 * service held when it began, except that a message which has reached the conversation is no longer
 * held, because the read and the conversation are not one snapshot. A read that could not say
 * (`undefined`), or that began before this app changed what is held itself, leaves the rest as it is.
 */
export function mergePending(
  current: readonly ChatPendingMessage[],
  read: readonly ChatPendingMessage[] | undefined,
  messages: readonly ChatMessage[],
): ChatPendingMessage[] {
  const delivered = new Set(messages.map((message) => message.id))
  return (read ?? current).filter((entry) => !delivered.has(entry.id))
}

/** A path shown relative to the thread's folder when it lies inside it. */
export function displayPath(path: string, directory: string): string {
  const base = directory.replace(/[\\/]+$/, '')
  if (base && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))) return path.slice(base.length + 1)
  return path
}

function firstLine(text: string, max = 80): string {
  const line = text.split('\n')[0] ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** One line describing a tool call, e.g. "Edited src/app.ts" or "Ran npm test". */
export function toolSummary(part: Extract<ChatPart, { kind: 'tool' }>, directory: string): string {
  const input = parseInput(part.input)
  const text = (key: string): string | null => (typeof input[key] === 'string' && input[key] ? input[key] as string : null)
  const path = text('path') ?? text('filePath') ?? text('file_path')
  const shown = path ? displayPath(path, directory) : null
  const done = part.status === 'completed' || part.status === 'error'
  switch (part.name) {
    case 'read':
      return shown ? `${done ? 'Read' : 'Reading'} ${shown}` : 'Read a file'
    case 'write':
      return shown ? `${done ? 'Wrote' : 'Writing'} ${shown}` : 'Wrote a file'
    case 'edit':
    case 'patch':
    case 'multiedit':
      return shown ? `${done ? 'Edited' : 'Editing'} ${shown}` : 'Edited files'
    case 'shell':
    case 'bash': {
      const command = text('command')
      return command ? `${done ? 'Ran' : 'Running'} ${firstLine(command)}` : 'Ran a command'
    }
    case 'glob':
    case 'grep':
    case 'search': {
      // Code Mode's `search` looks up the tools of a group (an MCP server); it does not search files.
      const group = part.name === 'search' ? text('namespace') : null
      if (group) return `${done ? 'Looked up' : 'Looking up'} ${firstLine(group, 60)} tools`
      const pattern = text('pattern') ?? text('query')
      return pattern ? `Searched for ${firstLine(pattern, 60)}` : 'Searched files'
    }
    case 'list':
      return shown ? `Listed ${shown}` : 'Listed files'
    case 'webfetch':
    case 'fetch': {
      const url = text('url')
      return url ? `Fetched ${firstLine(url, 80)}` : 'Fetched a page'
    }
    case 'question':
      return 'Asked a question'
    case 'todowrite':
    case 'todo':
      return 'Updated the to-do list'
    case 'subagent':
      return text('description') ? `Subagent: ${firstLine(text('description')!, 70)}` : 'Ran a subagent'
    case 'execute': {
      // A Code Mode script. What it called is in the metadata; the script itself is code nobody wants as a title.
      const calls = part.calls ?? []
      if (calls.length === 0) return done ? 'Ran a script' : 'Running a script'
      const [only] = calls
      if (only && calls.length === 1) return `${done ? 'Called' : 'Calling'} ${only.tool}`
      return `${done ? 'Called' : 'Calling'} ${calls.length} tools`
    }
    case 'skill': {
      const name = skillCall(part).name
      if (part.status === 'error') return name ? `Could not load the ${name} skill` : 'Could not load a skill'
      return name ? `${done ? 'Loaded' : 'Loading'} the ${name} skill` : 'Loaded a skill'
    }
    default:
      return part.name
  }
}

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

export interface SkillCall {
  /** The skill's name, from OpenCode's answer or else the id the agent asked for; null when neither is known. */
  name: string | null
  /** The instructions the agent was given, without OpenCode's wrapper; null until the skill has loaded. */
  body: string | null
  /** Files that ship with the skill, as paths. */
  files: string[]
}

/**
 * What a call of OpenCode's `skill` tool shows. The agent asks for a skill by id and gets the skill's
 * text back wrapped as `<skill_content name="…"># Skill: …` + text + a note about the skill's directory
 * and a `<skill_files>` list. Only the text is worth reading; the files are listed on their own, and the
 * rest is dropped. Output that does not look like that is left to the caller to show as it is.
 */
export function skillCall(part: ToolPart): SkillCall {
  const input = parseInput(part.input)
  const asked = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null
  const output = part.output ?? ''
  const wrapper = /^\s*<skill_content\b([^>]*)>/.exec(output)
  const named = wrapper ? /\bname="([^"]*)"/.exec(wrapper[1] ?? '')?.[1]?.trim() : undefined
  const name = named || asked
  if (!wrapper) return { name, body: null, files: [] }
  let inner = output.slice(wrapper[0].length).replace(/\s*<\/skill_content>\s*$/, '')
  const files = [...inner.matchAll(/<file>([^<]*)<\/file>/g)].map((match) => (match[1] ?? '').trim()).filter(Boolean)
  // The tail is the files block and a note about relative paths; a skill that was cut short may lack the end tags.
  inner = inner.replace(/\s*<skill_files>[\s\S]*$/, '')
  const note = inner.lastIndexOf('\nBase directory for this skill:')
  if (note >= 0) inner = inner.slice(0, note)
  inner = inner.replace(/^\s*# Skill: [^\n]*\n+/, '')
  return { name, body: inner.trim() || null, files }
}

/** OpenCode runs a subagent through its `subagent` tool; versions before it called it `task`. */
export function isSubagentCall(part: ChatPart): part is ToolPart {
  return part.kind === 'tool' && (part.name === 'subagent' || part.name === 'task')
}

export interface SubagentInfo {
  /** The kind of subagent, such as "explore" or "general". */
  agent: string | null
  /** The short title the agent gave the work. */
  title: string | null
  /** What the subagent was asked to do. */
  task: string | null
  /** `unreported`: OpenCode stopped running it in the background, and it never sent an answer. */
  state: 'starting' | 'running' | 'done' | 'interrupted' | 'failed' | 'unreported'
  /** The reason it did not finish, with OpenCode's internal session ID removed. */
  problem: string | null
}

/** What a subagent call shows: who, what, and how it went. */
export function subagentInfo(part: ToolPart): SubagentInfo {
  const input = parseInput(part.input)
  const text = (key: string): string | null => (typeof input[key] === 'string' && input[key].trim() ? (input[key] as string).trim() : null)
  const problem = part.error?.replace(/\s*\(sessionID: [^)]*\)/g, '').trim() || null
  const state: SubagentInfo['state'] = part.background
    // Working in the background until it reports; the call itself returned at once.
    ? part.report ? reportState(part.report.state) : part.unreported ? 'unreported' : 'running'
    : part.status === 'completed'
      ? 'done'
      : part.status === 'error'
        ? /interrupt|abort|cancel/i.test(part.error ?? '') ? 'interrupted' : 'failed'
        : part.status === 'running' ? 'running' : 'starting'
  const lost = state === 'unreported'
    ? 'OpenCode is no longer running this subagent, and it sent no answer. It may have stopped when OpenCode was closed.'
    : null
  return { agent: text('agent') ?? text('subagent_type'), title: text('description'), task: text('prompt'), state, problem: lost ?? problem }
}

function reportState(state: string): SubagentInfo['state'] {
  if (/interrupt|abort|cancel/.test(state)) return 'interrupted'
  if (/error|fail/.test(state)) return 'failed'
  return 'done'
}

/** How long a subagent ran: from its start to its report when it worked in the background, else the call's own time. */
export function subagentDuration(part: ToolPart): number | undefined {
  if (!part.background) return part.durationMs
  if (!part.report || part.startedAt === undefined) return undefined
  const ms = part.report.time - part.startedAt
  return ms >= 0 ? ms : undefined
}

/** A subagent's answer: for one in the background its report, as the call's own output only says it started. */
export function subagentAnswer(part: ToolPart): string {
  const text = part.background ? part.report?.text : part.output
  return text ? subagentResult(text) : ''
}

/**
 * Gives each background subagent call the latest report its subagent sent back, and drops those reports from the
 * conversation, so the call's row tells the whole story: working until the report, then how it ended and the answer.
 * A report whose call is not loaded (on an older page) stays a note.
 */
/**
 * How long a background subagent may be missing from OpenCode's running jobs before MDE says it ended without an
 * answer: its report lands at about the moment its job ends, and the two are read separately.
 */
export const UNREPORTED_GRACE_MS = 15_000

/** The child sessions of background subagent calls that have not reported back yet. */
export function waitingSubagents(messages: readonly ChatMessage[]): string[] {
  const waiting: string[] = []
  for (const message of messages) {
    if (message.kind !== 'assistant') continue
    for (const part of message.parts) {
      if (part.kind === 'tool' && part.background && !part.report && part.subagent) waiting.push(part.subagent.sessionId)
    }
  }
  return waiting
}

/**
 * Notes when each waiting subagent was first seen missing from the running jobs (in `missing`, kept between calls), and
 * returns the ones missing for longer than the grace. `running` is null while the jobs are unknown (not read yet, not
 * supported, or a failed read): nothing is judged then, and what was seen before is kept.
 */
export function unreportedSubagents(
  waiting: readonly string[],
  running: ReadonlySet<string> | null,
  missing: Map<string, number>,
  now: number,
): Set<string> {
  const gone = new Set<string>()
  if (running) {
    for (const child of [...missing.keys()]) if (!waiting.includes(child) || running.has(child)) missing.delete(child)
    for (const child of waiting) if (!running.has(child) && !missing.has(child)) missing.set(child, now)
  }
  for (const [child, since] of missing) if (now - since >= UNREPORTED_GRACE_MS) gone.add(child)
  return gone
}

export function attachSubagentReports(messages: readonly ChatMessage[], unreported: ReadonlySet<string> = new Set()): ChatMessage[] {
  const calls = new Set<string>()
  for (const message of messages) {
    if (message.kind !== 'assistant') continue
    for (const part of message.parts) {
      if (part.kind === 'tool' && part.background && part.subagent) calls.add(part.subagent.sessionId)
    }
  }
  if (calls.size === 0) return messages as ChatMessage[]
  const reports = new Map<string, ChatSubagentReport | 'unreported'>()
  const used = new Set<string>()
  for (const message of messages) {
    if (message.kind !== 'note' || !message.subagentReport || !calls.has(message.subagentReport.sessionId)) continue
    reports.set(message.subagentReport.sessionId, { state: message.subagentReport.state, time: message.time, text: message.detail ?? '' })
    used.add(message.id)
  }
  for (const child of unreported) if (calls.has(child) && !reports.has(child)) reports.set(child, 'unreported')
  if (reports.size === 0) return messages as ChatMessage[]
  return messages
    .filter((message) => !used.has(message.id))
    .map((message) => {
      if (message.kind !== 'assistant') return message
      let changed = false
      const parts = message.parts.map((part) => {
        const report = part.kind === 'tool' && part.background && part.subagent ? reports.get(part.subagent.sessionId) : undefined
        if (!report) return part
        changed = true
        return report === 'unreported' ? { ...part, unreported: true } : { ...part, report }
      })
      return changed ? { ...message, parts } : message
    })
}

/**
 * OpenCode wraps a subagent's answer in a `<subagent …>` tag carrying its internal session ID (`<task …>` with the
 * answer in `<task_result>`, before the rename), and the report of one that ran in the background in
 * `<background-result kind="subagent" …>`; only the answer is shown.
 */
export function subagentResult(output: string): string {
  return output
    .replace(/^\s*<(?:subagent|task|background-result)\b[^>]*>\s*(?:<task_result>\s*)?/i, '')
    .replace(/\s*(?:<\/task_result>\s*)?<\/(?:subagent|task|background-result)>\s*$/i, '')
    .trim()
}

export type MessageBlock =
  | { kind: 'part'; part: ChatPart; index: number }
  | { kind: 'subagents'; parts: ToolPart[]; index: number }

/** Groups consecutive subagent calls so parallel work reads as one block. */
export function messageBlocks(parts: readonly ChatPart[]): MessageBlock[] {
  const blocks: MessageBlock[] = []
  parts.forEach((part, index) => {
    const last = blocks[blocks.length - 1]
    if (isSubagentCall(part)) {
      if (last?.kind === 'subagents') last.parts.push(part)
      else blocks.push({ kind: 'subagents', parts: [part], index })
    } else {
      blocks.push({ kind: 'part', part, index })
    }
  })
  return blocks
}

export type FormDraft = Record<string, ChatFormValue | undefined>

export function initialFormDraft(form: ChatForm): FormDraft {
  const draft: FormDraft = {}
  // A yes/no question stays unanswered until it is answered; it is sent as No when it never is.
  for (const field of form.fields) if (field.type === 'multiselect') draft[field.key] = []
  return draft
}

/**
 * Free text typed for a multi-select question besides its options ("Something else"), by field key. A single-choice
 * question keeps its typed answer in the draft itself, in place of an option's value.
 */
export type FormOthers = Record<string, string>

/** The draft with each multi-select question's typed answer added to the options chosen for it. */
export function withOthers(form: ChatForm, draft: FormDraft, others: FormOthers): FormDraft {
  const merged: FormDraft = { ...draft }
  for (const field of form.fields) {
    const other = others[field.key]?.trim()
    if (field.type !== 'multiselect' || !field.custom || !other) continue
    const chosen = Array.isArray(draft[field.key]) ? draft[field.key] as string[] : []
    merged[field.key] = chosen.includes(other) ? chosen : [...chosen, other]
  }
  return merged
}

/** Whether a question has an answer in the draft, a typed one included. */
export function fieldAnswered(field: ChatFormField, value: FormDraft[string], other = ''): boolean {
  if (field.type === 'boolean') return typeof value === 'boolean'
  if (field.type === 'multiselect') return (Array.isArray(value) && value.length > 0) || (field.custom && other.trim() !== '')
  if (typeof value === 'number') return true
  return typeof value === 'string' && value.trim() !== ''
}

/** A question's answer in a few words, as an answered question's line shows it; typed answers in quotes. */
export function answerSummary(field: ChatFormField, value: FormDraft[string], other = ''): string {
  const label = (text: string): string => {
    const option = field.options.find((item) => item.value === text)
    return option ? option.label : `“${text.trim()}”`
  }
  if (field.type === 'boolean') return value === true ? 'Yes' : value === false ? 'No' : ''
  if (field.type === 'multiselect') {
    const chosen = (Array.isArray(value) ? value : []).map(label)
    if (field.custom && other.trim()) chosen.push(`“${other.trim()}”`)
    return chosen.join(', ')
  }
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'string' || !value.trim()) return ''
  // A typed answer is quoted even when it happens to read like one of the options.
  if (field.type === 'string' && other.trim() && value === other) return `“${value.trim()}”`
  return field.type === 'string' ? label(value) : value.trim()
}

/** The first unanswered question after `from`, going round to the start; null once every one is answered. */
export function nextUnanswered(answered: readonly boolean[], from: number): number | null {
  for (let step = 1; step <= answered.length; step += 1) {
    const index = (from + step) % answered.length
    if (!answered[index]) return index
  }
  return null
}

/** The first question that has to be answered before the form can be sent, or null. */
export function firstMissing(form: ChatForm, draft: FormDraft, others: FormOthers): number | null {
  const index = form.fields.findIndex((field) => {
    const needed = field.required || (field.type === 'string' && field.options.length > 0)
    return needed && field.type !== 'boolean' && !fieldAnswered(field, draft[field.key], others[field.key])
  })
  return index < 0 ? null : index
}

function fieldLabel(field: ChatFormField): string {
  return field.title ?? field.description ?? field.key
}

/** Turns a draft into an answer, or explains what is still missing. */
export function formAnswer(form: ChatForm, draft: FormDraft): { answer: Record<string, ChatFormValue> } | { error: string } {
  const answer: Record<string, ChatFormValue> = {}
  for (const field of form.fields) {
    const value = draft[field.key]
    if (field.type === 'number' || field.type === 'integer') {
      const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
      if (!text) {
        if (field.required) return { error: `Answer “${fieldLabel(field)}”.` }
        continue
      }
      const number = Number(text)
      if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number))) {
        return { error: `“${fieldLabel(field)}” needs ${field.type === 'integer' ? 'a whole number' : 'a number'}.` }
      }
      answer[field.key] = number
      continue
    }
    if (field.type === 'multiselect') {
      const values = Array.isArray(value) ? value : []
      if (values.length === 0 && field.required) return { error: `Choose at least one option for “${fieldLabel(field)}”.` }
      answer[field.key] = values
      continue
    }
    if (field.type === 'boolean') {
      answer[field.key] = value === true
      continue
    }
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) {
      // A question asked with options has to be answered even when OpenCode does not mark it required.
      if (field.required || field.options.length > 0) return { error: `Answer “${fieldLabel(field)}”.` }
      continue
    }
    answer[field.key] = text
  }
  return { answer }
}

/** Short label for a permission action, e.g. "read" → "Read". */
export function permissionTitle(action: string): string {
  const labels: Record<string, string> = {
    read: 'Read a file',
    edit: 'Edit files',
    write: 'Write a file',
    bash: 'Run a command',
    shell: 'Run a command',
    webfetch: 'Fetch a web page',
    opencode_api: 'Call the OpenCode API',
    external_directory: 'Work outside the folder',
  }
  return labels[action] ?? `Use ${action}`
}
