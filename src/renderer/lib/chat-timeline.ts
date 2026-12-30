import type { ChatMessage } from '@shared/types'
import { withPasteNames } from '@shared/pasted-text'
import { splitQuotes } from '@/lib/chat-quote'

type UserMessage = Extract<ChatMessage, { kind: 'user' }>

/** One of the user's prompts as the timeline lists it. */
export interface TimelineEntry {
  id: string
  /** What the prompt says, in one line. */
  label: string
  /** When it was sent, in ms; 0 when OpenCode did not say. */
  time: number
}

/** A single prompt gives nothing to jump between, so the timeline starts at two. */
export const TIMELINE_MIN_PROMPTS = 2

/** The most marks the collapsed rail draws; a longer conversation shows the ones around where you are. */
export const TIMELINE_MAX_MARKS = 18

const LABEL_LIMIT = 160

function firstLine(text: string): string | undefined {
  return text
    .split('\n')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find(Boolean)
}

/**
 * The prompt in one line: its first line of text, or what it carries when it has no text. What the
 * person wrote comes before what they quoted, which is only the label when there is nothing else.
 */
export function promptLabel(message: UserMessage): string {
  const segments = splitQuotes(withPasteNames(message.text))
  const written = segments.filter((segment) => segment.kind === 'text').map((segment) => segment.text).join('\n')
  const line = firstLine(written) ?? firstLine(segments[0]?.text ?? '')
  if (line) return line.length > LABEL_LIMIT ? `${line.slice(0, LABEL_LIMIT - 1)}…` : line
  const files = message.attachments ?? []
  if (files.length === 1) return files[0]!.name
  if (files.length > 1) return `${files.length} attachments`
  const skills = message.skills ?? []
  if (skills.length > 0) return skills.map((skill) => skill.name).join(', ')
  return 'Empty message'
}

export function timelineEntries(messages: readonly ChatMessage[]): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  for (const message of messages) {
    if (message.kind === 'user') entries.push({ id: message.id, label: promptLabel(message), time: message.time })
  }
  return entries
}

/** Where one prompt's bubble is, measured from the top of the visible part of the conversation. */
export interface PromptSpan {
  id: string
  top: number
  bottom: number
}

export interface TimelinePlace {
  /** The prompts whose bubbles are on screen. */
  visible: ReadonlySet<string>
  /** The prompt of the turn being read, or null while there are no prompts. */
  current: string | null
}

/** The turn being read starts at the last prompt that has reached this share of the way down the view. */
const READING_LINE = 0.35

/**
 * Which prompts are on screen and which one the reader is in. At the very end the reader is in the
 * last turn, however short it is; otherwise it is the last prompt that has reached the reading line.
 * `spans` are in conversation order.
 */
export function timelinePlace(spans: readonly PromptSpan[], viewHeight: number, atBottom: boolean): TimelinePlace {
  const first = spans[0]
  if (!first) return { visible: new Set(), current: null }
  const visible = new Set(spans.filter((span) => span.bottom > 0 && span.top < viewHeight).map((span) => span.id))
  if (atBottom) return { visible, current: spans[spans.length - 1]!.id }
  let current = first.id
  for (const span of spans) {
    if (span.top <= viewHeight * READING_LINE) current = span.id
    else break
  }
  return { visible, current }
}

export function samePlace(a: TimelinePlace, b: TimelinePlace): boolean {
  if (a.current !== b.current || a.visible.size !== b.visible.size) return false
  for (const id of a.visible) if (!b.visible.has(id)) return false
  return true
}

/** The marks to draw: all of them, or the `capacity` around `active` when there are more. */
export function markWindow(total: number, capacity: number, active: number): { start: number; end: number } {
  if (total <= capacity) return { start: 0, end: total }
  const start = Math.min(Math.max(active - Math.floor(capacity / 2), 0), total - capacity)
  return { start, end: start + capacity }
}

/** Smooth scrolling unless the system asks for less motion. */
export function scrollBehavior(): ScrollBehavior {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  return reduced ? 'auto' : 'smooth'
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function dayStart(time: number): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * The day a prompt was sent, as people name it: "Today", "Yesterday", the weekday within the last week, then
 * "Thu, 17 Dec", with the year when it is not this one. A time ahead of `now` (another clock) counts as today.
 */
export function timelineDayLabel(at: number, now: number): string {
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const date = new Date(at)
  if (days < 7) return WEEKDAYS[date.getDay()]!
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`
  return `${SHORT_WEEKDAYS[date.getDay()]}, ${date.getDate()} ${MONTHS[date.getMonth()]}${year}`
}

/** The time beside a prompt: "now" and "N min" within the last hour, where the clock would make one count, then the clock. */
export function timelineTimeLabel(at: number, now: number): string {
  const ago = now - at
  if (ago >= 0 && ago < 60_000) return 'now'
  if (ago >= 0 && ago < 3_600_000) return `${Math.floor(ago / 60_000)} min`
  const date = new Date(at)
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** One row of the timeline card: a prompt, with the day it starts when it is the first of a new day. */
export interface TimelineRow {
  entry: TimelineEntry
  /** The day heading drawn above this prompt, or null. */
  day: string | null
}

/**
 * The card's rows. A conversation held on one day needs no headings; one spread over several gets a heading at
 * the first prompt of each day. A prompt without a time stays under the heading before it.
 */
export function timelineRows(entries: readonly TimelineEntry[], now: number): TimelineRow[] {
  const days = new Set(entries.filter((entry) => entry.time > 0).map((entry) => dayStart(entry.time)))
  const headed = days.size > 1
  let last: number | null = null
  return entries.map((entry) => {
    if (!headed || entry.time <= 0) return { entry, day: null }
    const day = dayStart(entry.time)
    const starts = day !== last
    last = day
    return { entry, day: starts ? timelineDayLabel(entry.time, now) : null }
  })
}
