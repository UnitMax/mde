import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Brain, ChevronRight, Info, MessageSquareText } from 'lucide-react'
import type { ChatMessage, ChatModel, ChatPart } from '@shared/types'
import { ACTIVITY_BUTTON, ACTIVITY_LINE, ActivityRow, Chip, CodeText, Rail, Surface, flowAttrs, useFoldAnchor, useStuck } from '@/components/inbox/chat-ui'
import { WorkMark } from '@/components/inbox/WorkMark'
import { ChatMarkdown } from '@/components/inbox/ChatMarkdown'
import { StepImageThumbs } from '@/components/inbox/ChatImages'
import { CallRequestsContext } from '@/components/inbox/ChatReview'
import { ToolCallView } from '@/components/inbox/ChatTools'
import { SubagentGroup } from '@/components/inbox/ChatSubagents'
import { isSubagentCall } from '@/lib/chat'
import { activityNames, activityNamesText, activityNow, type ActivityNow, activitySummary, isActiveTool, reasoningLead, reasoningPreview, reasoningTitle, textHeadline, toolFailed, type ActivityItem } from '@/lib/chat-tools'
import { cn } from '@/lib/utils'
import { useInboxView } from '@/store/inbox-view'

/** How long one line of the preview stays up before the next one may take its place. */
export const PREVIEW_HOLD_MS = 2600

/** How long the shut line shows one action before it moves on to the next, so a quick run of reads is not a flicker. */
const NOW_HOLD_MS = 700

/**
 * A value that stays put: when `value` changes, the change is shown at once if the last one has been up for `holdMs`,
 * and otherwise when it has. Whatever came in between is skipped, so a value that changes in a flurry is seen at a pace
 * that can be read. The first value, and the end of the values (null), are shown at once.
 */
export function useHeldValue(value: string | null, holdMs: number): string | null {
  const [shown, setShown] = useState(value)
  const shownAt = useRef(Date.now())
  const latest = useRef(value)
  latest.current = value
  useEffect(() => {
    if (value === shown) return
    const show = (): void => {
      shownAt.current = Date.now()
      setShown(latest.current)
    }
    const wait = value === null || shown === null ? 0 : shownAt.current + holdMs - Date.now()
    if (wait <= 0) return show()
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [value, shown, holdMs])
  return shown
}

/**
 * The model's reasoning, as a row like any other step. While it is written the row names what the model is on now: the
 * latest finished heading, else the latest finished sentence, each held long enough to read and faded in rather than
 * typed over. Once it is done it says "Thought" and the heading it began with. Opened, it shows the reasoning as Markdown.
 */
export function ThoughtRow({ text, live, truncated }: { text: string; live: boolean; truncated?: boolean }): JSX.Element | null {
  const preview = useHeldValue(live ? reasoningPreview(text) : null, PREVIEW_HOLD_MS)
  if (!text.trim()) return null
  const subject = live ? preview : reasoningTitle(text) ?? reasoningLead(text)
  return (
    <ActivityRow
      testId="chat-reasoning"
      icon={Brain}
      status={live ? 'running' : 'completed'}
      work="think"
      verb={live ? 'Thinking' : 'Thought'}
      subject={subject ? <span key={subject} className={cn(live ? 'chat-swap text-fg-subtle' : 'text-fg-muted')}>{subject}</span> : undefined}
      detail={<ChatMarkdown text={text} variant="reasoning" truncated={truncated} />}
    />
  )
}

/**
 * Words the agent wrote on its way through the work, inside a group of the compact layout: a row with what they began
 * with, opening onto all of them. Models often think out loud in their text, and this keeps it out of the way.
 */
export function SaidRow({ text, truncated }: { text: string; truncated?: boolean }): JSX.Element | null {
  if (!text.trim()) return null
  const headline = textHeadline(text)
  return (
    <ActivityRow
      testId="chat-said"
      icon={MessageSquareText}
      verb="Said"
      subject={headline ? <span className="text-fg-muted">{headline}</span> : undefined}
      detail={<ChatMarkdown text={text} truncated={truncated} />}
    />
  )
}

/** The same notification row inside a compact group or on its own in the full conversation. */
export function NoteRow({ message }: { message: Extract<ChatMessage, { kind: 'note' }> }): JSX.Element {
  const error = message.tone === 'error'
  return (
    <ActivityRow
      testId={`chat-note-${message.id}`}
      icon={error ? AlertTriangle : Info}
      failed={error}
      quiet={!error}
      verb={<span className="whitespace-normal break-words">{message.text}</span>}
      detail={message.detail ? <Surface tone={error ? 'danger' : undefined}><CodeText text={message.detail} className="max-h-80" /></Surface> : undefined}
    />
  )
}

/**
 * A line whose words roll over when what it says moves on: the old words rise out and fade while the new ones rise in
 * from below (`.chat-roll-in`, `.chat-roll-out`). A change within the same `itemKey` is written over in place.
 */
function RollingText({ itemKey, children, className, testId }: { itemKey: string; children: ReactNode; className?: string; testId?: string }): JSX.Element {
  const last = useRef({ key: itemKey, node: children })
  const [leaving, setLeaving] = useState<{ key: string; node: ReactNode } | null>(null)
  useLayoutEffect(() => {
    if (last.current.key !== itemKey) setLeaving(last.current)
    last.current = { key: itemKey, node: children }
  })
  return (
    <span className={cn('grid min-w-0 overflow-hidden', className)}>
      {leaving && (
        <span
          key={`out:${leaving.key}`}
          aria-hidden
          className="chat-roll-out min-w-0 truncate [grid-area:1/1]"
          onAnimationEnd={(event) => event.target === event.currentTarget && setLeaving(null)}
        >
          {leaving.node}
        </span>
      )}
      <span key={itemKey} data-testid={testId} className={cn('min-w-0 truncate [grid-area:1/1]', leaving && 'chat-roll-in')}>{children}</span>
    </span>
  )
}

/** The one action under way, as the shut line says it while the agent is at it: "Running npm test". */
function NowText({ now }: { now: ActivityNow }): JSX.Element {
  return (
    <>
      <span className="chat-shimmer">{now.verb}</span>
      {now.subject && <> <span className="text-[var(--chat-step)]">{now.subject}</span></>}
    </>
  )
}

/**
 * A run of steps (thoughts, reads, searches, commands) folded into one line that sums them up, in Compact and in Every step with grouped steps.
 * It is never open of itself: a live one shows its working mark and shimmers. A click on it is the person's choice, and stays. A run of
 * one step is that step's own row: it takes the same room and says more ("Ran npm test" rather than "Ran 1 command"),
 * and it opens onto the step in one click rather than two. A subagent, whose card is more than a row, keeps its line,
 * and so does a step that is done while the agent works on: its row would stand still, and look like the end.
 */
export function ActivityGroup({
  items,
  directory,
  live,
  models,
  flat = false,
}: {
  items: ActivityItem[]
  directory: string
  /** The agent is still at these steps, which are at the end of what it has written. */
  live: boolean
  models?: readonly ChatModel[]
  /** Its steps as rows with no line over them: the turn they belong to was opened, which is the one click it takes. */
  flat?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const { headerRef, keepPlace } = useFoldAnchor<HTMLButtonElement>(open)
  const sentinel = useRef<HTMLDivElement>(null)
  const stuck = useStuck(sentinel, open)
  const choose = (next: boolean, clientY?: number): void => {
    if (!next) keepPlace(clientY)
    setOpen(next)
  }
  const parts = items.map((item) => item.part)
  // A step waiting on a permission request (the reviewer at it, or the person needed) is never folded away.
  const requests = useContext(CallRequestsContext)
  const failed = parts.filter(toolFailed).length
  const namesOn = useInboxView((view) => view.commandNames)
  // Live, the line says only what is under way now, each action held a moment; done, it sums up all of them.
  const current = activityNow(parts)
  const heldKey = useHeldValue(live ? current.key : null, NOW_HOLD_MS)
  const seen = useRef(new Map<string, ActivityNow>())
  if (live) seen.current.set(current.key, current)
  const now = live ? (heldKey === current.key ? current : seen.current.get(heldKey ?? '') ?? current) : null
  if (!live && seen.current.size > 0) seen.current.clear()
  const names = namesOn && !live ? activityNames(parts) : []
  const rows: Array<
    { kind: 'item'; item: ActivityItem; position: number }
    | { kind: 'subagents'; parts: Extract<ChatPart, { kind: 'tool' }>[]; messageId?: string }
  > = []
  // A subagent is a card rather than a row, so one keeps its line.
  const only = items.length === 1 ? items[0]!.part : undefined
  // Between two steps nothing is running, and only the line can show that the agent is still at it.
  const waiting = live && only !== undefined && only.kind !== 'reasoning' && !(only.kind === 'tool' && isActiveTool(only))
  const single = only !== undefined && !(only.kind === 'tool' && isSubagentCall(only)) && !waiting
  for (const [position, item] of (open || single || flat ? items.entries() : [])) {
    const part = item.part
    if (part.kind === 'tool' && isSubagentCall(part)) {
      const previous = rows[rows.length - 1]
      if (previous?.kind === 'subagents' && previous.messageId === item.messageId) previous.parts.push(part)
      else rows.push({ kind: 'subagents', parts: [part], messageId: item.messageId })
    } else rows.push({ kind: 'item', item, position })
  }
  const drawRow = (row: (typeof rows)[number]): JSX.Element => {
    if (row.kind === 'subagents') return <SubagentGroup key={row.parts[0]!.id} parts={row.parts} models={models} />
    const { part, index, messageId } = row.item
    if (part.kind === 'tool') return <ToolCallView key={part.id} part={part} directory={directory} />
    if (part.kind === 'note') return <NoteRow key={part.id} message={part} />
    // The thought being written is the last step. Text joins a group only in the compact layout.
    const key = `${messageId ?? ''}:${index}`
    if (part.kind === 'text') return <SaidRow key={key} text={part.text} truncated={part.truncated} />
    return <ThoughtRow key={key} text={part.text} truncated={part.truncated} live={live && row.position === items.length - 1} />
  }
  if (single && rows[0]) return drawRow(rows[0])
  if (flat) {
    // Laid out as Every step lays out a message: the words the agent wrote on the way are words, not "Said" rows, and
    // each piece keeps the room Every step gives it. The group already reaches out to line rows up with the words, so the
    // words are brought back in by as much.
    return (
      <div data-testid="chat-activity-steps" className="chat-flow min-w-0">
        {rows.map((row) => {
          if (row.kind === 'item' && row.item.part.kind === 'text') {
            const { part, index, messageId } = row.item
            return (
              <div key={`${messageId ?? ''}:${index}`} className="min-w-0 px-1.5" {...flowAttrs('text')}>
                <ChatMarkdown text={part.text} truncated={part.truncated} />
              </div>
            )
          }
          return <div key={row.kind === 'item' ? `${row.item.messageId ?? ''}:${row.item.index}` : row.parts[0]!.id} className="min-w-0" {...flowAttrs('step')}>{drawRow(row)}</div>
        })}
      </div>
    )
  }
  return (
    <div data-testid="chat-activity" data-open={open ? '' : undefined} data-live={live ? '' : undefined} className="min-w-0">
      {/* Open, the line stays at the top of the conversation while what it opened onto scrolls under it, so it can be shut
          from anywhere in a long run of steps. */}
      <div ref={sentinel} aria-hidden className="h-0" />
      <div
        className={cn('flex min-w-0 items-start', open && 'sticky top-0 z-10 bg-bg', stuck && 'border-b border-line shadow-[0_6px_10px_-8px_rgb(0_0_0/0.5)]')}
        data-stuck={stuck ? '' : undefined}
        data-testid="chat-activity-header"
      >
        <button
          ref={headerRef}
          type="button"
          aria-expanded={open}
          onClick={() => choose(!open)}
          className={cn(ACTIVITY_LINE, ACTIVITY_BUTTON)}
        >
          {live ? (
            <WorkMark pattern={now?.work ?? 'think'} />
          ) : (
            <ChevronRight aria-hidden strokeWidth={1.75} className={cn('h-[15px] w-[15px] shrink-0 text-fg-subtle transition-transform duration-150', open && 'rotate-90')} />
          )}
          <RollingText
            itemKey={now ? `now:${now.key}` : 'summary'}
            testId="chat-activity-summary"
            className={cn(names.length === 0 && 'flex-1', !now && 'text-fg-muted transition-colors group-hover/row:text-fg')}
          >
            {now ? <NowText now={now} /> : activitySummary(parts)}
          </RollingText>
          {/* The names give way first when the line is short of room; the summary keeps its words. */}
          {names.length > 0 && (
            <span
              data-testid="chat-activity-commands"
              title={names.join(', ')}
              className="inbox-code-font -ml-0.5 min-w-0 flex-1 basis-0 truncate text-[13px] text-fg-subtle transition-colors group-hover/row:text-fg-muted"
            >
              {' '}
              <span aria-hidden className="font-sans">·</span>{' '}
              {activityNamesText(names)}
            </span>
          )}
          {failed > 0 && <Chip tone="danger">{failed} failed</Chip>}
        </button>
        {/* Folded, the line still shows the pictures its steps gave the agent; open, each step's row shows its own. */}
        {!open && <StepImageThumbs parts={parts} />}
      </div>
      {!open && parts.map((part) => part.kind === 'tool' && requests?.[part.id] && (part.status === 'pending' || part.status === 'running')
        ? <ToolCallView key={part.id} part={part} directory={directory} />
        : null)}
      {open && (
        <Rail tight onCollapse={(clientY) => choose(false, clientY)}>
          <div className="flex min-w-0 flex-col">
            {rows.map(drawRow)}
          </div>
        </Rail>
      )}
    </div>
  )
}
