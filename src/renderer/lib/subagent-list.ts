import type { ChatMessage, ChatPart, ChatRequests } from '@shared/types'
import { attachSubagentReports, isSubagentCall, subagentAnswer, subagentInfo, type SubagentInfo } from '@/lib/chat'

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

/** One subagent of a thread, as the Subagents view lists it. */
export interface SubagentEntry {
  /** The call's ID, unique in the thread. */
  id: string
  part: ToolPart
  info: SubagentInfo
  /** The kind of subagent and that it is one ("Explore subagent"), as its row in the conversation says. */
  label: string
  /** What it was asked to do, in a line: its title, else the task's first words. */
  title: string
  /** A taste of it in plain text: the answer once it has one, the task while it works, what went wrong when it failed. */
  preview: string | null
  /** Working (or starting): the list puts these first. */
  active: boolean
  /** It waits for the person to answer a permission request or a question of its own. */
  asks: boolean
  /** Its own conversation, which a click opens; none before OpenCode has started it. */
  sessionId: string | null
}

/** How many subagents a thread started, how many still work (and of those wait for the person), and how many failed. */
export interface SubagentTally {
  all: number
  active: number
  asks: number
  failed: number
}

/** The sessions of subagents that wait for the person. One whose request the tool reviewer still looks at does not. */
export function askingSubagents(requests: ChatRequests | undefined): ReadonlySet<string> {
  return new Set([
    ...(requests?.permissions ?? []).filter((permission) => permission.review?.state !== 'reviewing'),
    ...(requests?.forms ?? []),
  ].flatMap((request) => (request.subagent ? [request.subagent.sessionId] : [])))
}

/** What the subagents are up to in a few words: who needs the person, who works, and once none does, how many ended. */
export function subagentSummary({ all, active, asks }: SubagentTally): { asks: string | null; rest: string | null } {
  const working = active - asks
  return {
    asks: asks > 0 ? `${asks} ${asks === 1 ? 'needs' : 'need'} you` : null,
    rest: working > 0 ? `${working} working` : active > 0 ? null : all > 0 ? `${all} ended` : 'None started',
  }
}

/** The kind of subagent and that it is one: OpenCode's agent name alone ("general") does not say it is a subagent. */
export function subagentLabel(agent: string | null): string {
  if (!agent) return 'Subagent'
  return `${agent.charAt(0).toUpperCase()}${agent.slice(1)} subagent`
}

/**
 * Markdown as one plain line, for a preview that is clamped to a couple of lines. Headings are left out when there is
 * more to say (an answer that starts "## Findings" says nothing yet), and a line that starts anew after one that ended
 * without a stop, such as a poem's or a list's, is kept apart with a dot rather than run into it.
 */
export function plainPreview(text: string, max = 280, { breaks = 'auto' }: { breaks?: 'auto' | 'apart' } = {}): string | null {
  const lines = text
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .split('\n')
    .map((line) => ({ heading: /^\s{0,3}#{1,6}\s/.test(line), item: /^\s*(?:[-*+]|\d+[.)])\s/.test(line), text: line
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/, '')
      .replace(/[`*_~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim() }))
    .filter((line) => line.text)
  const body = lines.some((line) => !line.heading) ? lines.filter((line) => !line.heading) : lines
  // A line that goes on with the sentence before it (a hard-wrapped one) joins it with a space.
  // `apart`: every line stands alone, as in an answer, which a model does not hard-wrap (a poem's lines may start small).
  const apart = (joined: string, line: { item: boolean; text: string }): boolean => !/[.!?:;,…]$/.test(joined) && (breaks === 'apart' || line.item || /^\p{Lu}/u.test(line.text))
  const plain = body.reduce((joined, line) => (joined ? `${joined}${apart(joined, line) ? ' · ' : ' '}${line.text}` : line.text), '')
  if (!plain) return null
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain
}

/** A task often starts with the words of its title; the preview goes on from there rather than say them twice. */
function withoutTitle(preview: string | null, title: string): string | null {
  if (!preview || !preview.toLowerCase().startsWith(title.toLowerCase())) return preview
  const rest = preview.slice(title.length).replace(/^[\s.:;,·—-]+/, '')
  return rest ? `${rest.charAt(0).toUpperCase()}${rest.slice(1)}` : null
}

const isActive = (info: SubagentInfo): boolean => info.state === 'running' || info.state === 'starting'

/**
 * The subagents of a thread, working ones first (those that wait for the person before the others), then the rest newest
 * first. `messages` are the conversation as loaded; a background subagent's report is folded into its call here, as the
 * conversation does, so one that reported back is not counted as working. `unreported` names subagents OpenCode no
 * longer runs, which sent nothing back; `asking` those with an open request (see `askingSubagents`).
 */
export function subagentEntries(messages: readonly ChatMessage[], unreported?: ReadonlySet<string>, asking?: ReadonlySet<string>): SubagentEntry[] {
  const entries: SubagentEntry[] = []
  for (const message of attachSubagentReports(messages, unreported)) {
    if (message.kind !== 'assistant') continue
    for (const part of message.parts) {
      if (!isSubagentCall(part)) continue
      const info = subagentInfo(part)
      const task = info.task ? plainPreview(info.task, 120) : null
      const answer = plainPreview(subagentAnswer(part), undefined, { breaks: 'apart' })
      const failed = info.state === 'failed' || info.state === 'unreported' || info.state === 'interrupted'
      const title = info.title ?? task ?? (info.state === 'starting' ? 'Starting…' : 'Untitled')
      const preview = (failed && info.problem ? plainPreview(info.problem) : null) ?? (isActive(info) ? (info.task ? plainPreview(info.task) : null) : answer)
      entries.push({
        id: part.id,
        part,
        info,
        label: subagentLabel(info.agent),
        title,
        preview: withoutTitle(preview, title),
        active: isActive(info),
        asks: isActive(info) && part.subagent !== undefined && (asking?.has(part.subagent.sessionId) ?? false),
        sessionId: part.subagent?.sessionId ?? null,
      })
    }
  }
  const working = entries.filter((entry) => entry.active)
  const ended = entries.filter((entry) => !entry.active).reverse()
  return [...working.filter((entry) => entry.asks), ...working.filter((entry) => !entry.asks), ...ended]
}

/** The counts the thread header and the activity bar show for a thread's subagents; `unreported` and `asking` as for the list. */
export function subagentTally(messages: readonly ChatMessage[], unreported?: ReadonlySet<string>, asking?: ReadonlySet<string>): SubagentTally {
  const tally: SubagentTally = { all: 0, active: 0, asks: 0, failed: 0 }
  // Only a thread that has subagents pays for folding the reports in.
  if (!messages.some((message) => message.kind === 'assistant' && message.parts.some(isSubagentCall))) return tally
  for (const entry of subagentEntries(messages, unreported, asking)) {
    tally.all += 1
    if (entry.active) tally.active += 1
    if (entry.asks) tally.asks += 1
    if (entry.info.state === 'failed') tally.failed += 1
  }
  return tally
}
