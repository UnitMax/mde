import type { ThreadPermissionMode } from './permission-modes'
import type { InboxThread, OpenCodeTarget } from './types'

/**
 * What the agents of Inbox threads may do with each other through the MDE MCP: see the other threads, read one, send
 * one a message and be told when one stops. The person approves reading and, unless they chose otherwise, every message.
 */

export const LIST_THREADS_TOOL = 'list_threads'
export const READ_THREAD_TOOL = 'read_thread'
export const MESSAGE_THREAD_TOOL = 'message_thread'
export const WATCH_THREAD_TOOL = 'watch_thread'
export const THREAD_LINK_TOOLS: readonly string[] = [LIST_THREADS_TOOL, READ_THREAD_TOOL, MESSAGE_THREAD_TOOL, WATCH_THREAD_TOOL]

/** Links agents write to threads; a click opens the thread. */
export const THREAD_LINK_SCHEME = 'mde-thread:'
/** `metadata.source` of what MDE writes into a conversation for another thread. */
export const THREAD_NOTE_SOURCE = 'mde-thread'

export const THREAD_MESSAGE_LIMIT = 20_000
/** Questions of one thread's agent that may wait for the person at a time. */
export const THREAD_ASKS_LIMIT = 5
/** What may wait to go into one thread, and the threads one thread may wait for. */
export const THREAD_MAIL_LIMIT = 20
export const THREAD_WATCH_LIMIT = 20
export const THREAD_READS_LIMIT = 500
/** Messages agents may send each other, across all threads, within a minute. */
export const THREAD_MESSAGES_PER_MINUTE = 10
/** Agents' messages in a row, one leading to the next, before the person is asked whatever the setting. */
export const THREAD_HOPS_LIMIT = 5
/** "Allow for an hour" on a message's card. */
export const THREAD_ALLOW_MS = 60 * 60 * 1000

/** Why a message is asked about although messages need no approval now. */
export type ThreadAskReason = 'permissions' | 'chain'

/** Something a thread's agent asked for that waits for the person. */
export type ThreadAsk =
  | { kind: 'read'; id: string; at: number; threadId: string }
  | {
      kind: 'message'
      id: string
      at: number
      threadId: string
      text: string
      /** The sender is told when the receiver is done with it. */
      notify?: boolean
      always?: ThreadAskReason
    }

/** A thread whose agent's next stop this thread is told about, once. */
export interface ThreadWatch {
  threadId: string
  at: number
}

export type ThreadStop = 'finished' | 'failed' | 'asks' | 'stopped' | 'deleted'

/** Something MDE writes into the thread once its agent is not at work. */
export type ThreadMail =
  /** Another thread's agent wrote. `title` is that thread's when it did. */
  | { kind: 'message'; id: string; at: number; threadId: string; title: string; text: string; hops: number; notify?: boolean }
  | { kind: 'stop'; id: string; at: number; threadId: string; title: string; state: ThreadStop; hops: number }
  /** What the person decided about something this thread asked. */
  | { kind: 'answer'; id: string; at: number; threadId: string; title: string; about: 'read' | 'message'; allowed: boolean }

/** A thread's dealings with other threads, kept in its record. Each part is absent when empty. */
export interface ThreadLinks {
  asks?: ThreadAsk[]
  /** The threads its agent may read, or every thread of the same OpenCode, parked ones too. */
  reads?: string[] | 'all'
  watches?: ThreadWatch[]
  mail?: ThreadMail[]
  /** How many agents' messages in a row led to what it does now. Gone when the person writes. */
  hops?: number
  /** The person stopped its agent, so its mail does not start it again before they have written. */
  held?: boolean
}

export type ThreadAskDecisionKind = 'allow' | 'allow-all' | 'allow-hour' | 'deny'

export interface ThreadAskDecision {
  threadId: string
  askId: string
  /** `allow-all` is for reading every thread, `allow-hour` for messages that are not always asked about. */
  decision: ThreadAskDecisionKind
}

/** Takes back something that waits: a message or news for this thread, or its wish to be told. */
export interface ThreadLinkCancel {
  threadId: string
  kind: 'mail' | 'watch'
  /** The mail's id, or the watched thread's. */
  id: string
}

export type ThreadStartMode = 'allow' | 'never'
export type ThreadReadMode = 'ask' | 'never'
export type ThreadMessageMode = 'ask' | 'send' | 'never'

/** What agents may do with other threads, for all threads; each thread's own approvals are in its record. */
export interface ThreadMessageSettings {
  /** Starting threads, by any agent that has the MDE MCP. */
  start: ThreadStartMode
  read: ThreadReadMode
  messages: ThreadMessageMode
  /** Until when messages go without asking although `messages` is `ask`; null if not. */
  allowedUntil: number | null
}

/** Changes what is named; `allowedUntil` may only be cleared from the settings, never extended. */
export interface ThreadMessageSettingsUpdate {
  start?: ThreadStartMode
  read?: ThreadReadMode
  messages?: ThreadMessageMode
  allowedUntil?: null
}

/** Takes back what the person let agents read: one thread from one, all of one's, or with neither named everyone's. */
export interface ThreadReadsRevoke {
  threadId?: string
  /** One of the threads it may read. */
  readId?: string
}

export function isThreadAskId(value: unknown): value is string {
  return typeof value === 'string' && /^lnk_[A-Za-z0-9-]{1,64}$/.test(value)
}

/** Whether mail starts a turn of the agent. What the person decided about a message can wait for the next one. */
export function mailWakes(mail: ThreadMail): boolean {
  return mail.kind !== 'answer' || (mail.about === 'read' && mail.allowed)
}

/**
 * Whether a message waits until the thread that wrote it stops, because this one is told about that anyway: both then
 * come at once, and wake the agent once instead of twice with the same news.
 */
export function waitsForSender(links: ThreadLinks, mail: ThreadMail): boolean {
  return mail.kind === 'message' && Boolean(links.watches?.some((watch) => watch.threadId === mail.threadId))
}

const sameTarget = (a: OpenCodeTarget, b: OpenCodeTarget): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Whether a thread's agent can read another thread, if the person allows it: it is in the same OpenCode. Parked or not. */
export function canReadThread(from: InboxThread, to: InboxThread): boolean {
  return from.id !== to.id && from.target.kind !== 'sandbox' && sameTarget(from.target, to.target)
}

/** Whether it can also write to it and wait for it: then it is not parked either, and its folder is there. */
export function canReachThread(from: InboxThread, to: InboxThread): boolean {
  return canReadThread(from, to) && !to.archived && to.worktreeRemovedAt === undefined
}

/** What a mode lets go through without asking, from least to most; `default` depends on the configuration. */
const FREEDOM: Record<Exclude<ThreadPermissionMode, 'default'>, number> = {
  'read-only': 0, ask: 1, 'auto-edit': 2, reviewed: 3, 'full-web-asks': 4, full: 5,
}

/** The folder whose OpenCode configuration a thread runs under. */
const configFolder = (thread: InboxThread): string => thread.worktree?.repository ?? thread.directory

/**
 * Whether a thread may do things without asking that `from` may not, or whether that cannot be told. Then a message of
 * `from` is a way around its own permissions, and the person is always asked.
 */
export function mayDoMore(from: InboxThread, to: InboxThread): boolean {
  const mine = from.permissionMode ?? 'default'
  const theirs = to.permissionMode ?? 'default'
  if (mine === 'full' || theirs === 'read-only') return false
  if (mine === 'default' || theirs === 'default') return mine !== theirs || configFolder(from) !== configFolder(to)
  return FREEDOM[theirs] > FREEDOM[mine]
}

const QUOTE = '> '

/** Another agent's text as the receiving agent gets it: every line marked, so that it cannot pass for anything else. */
export function quoteThreadMessage(text: string): string {
  return text.split('\n').map((line) => `${QUOTE}${line}`).join('\n')
}

/** The text again, out of what `quoteThreadMessage` was put into. */
export function quotedThreadMessage(text: string): string {
  return text.split('\n').filter((line) => line.startsWith(QUOTE)).map((line) => line.slice(QUOTE.length)).join('\n')
}
