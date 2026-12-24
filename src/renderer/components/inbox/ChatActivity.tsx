import { useContext, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Brain, Info, MessageSquareText } from 'lucide-react'
import type { ChatMessage, ChatModel, ChatPart } from '@shared/types'
import { ACTIVITY_BUTTON, ActivityRow, CodeText, Rail, StartOpenContext, StepDiscContext, Surface, flowAttrs, useFoldAnchor, useStuck } from '@/components/inbox/chat-ui'
import { ActivityLine, NowLine, useParting } from '@/components/inbox/ActivityLine'
import { LineBeforeContext, SwapWords, type LineBefore } from '@/components/inbox/SwapWords'
import { ChatMarkdown } from '@/components/inbox/ChatMarkdown'
import { StepImageThumbs } from '@/components/inbox/ChatImages'
import { CallRequestsContext } from '@/components/inbox/ChatReview'
import { ToolCallView } from '@/components/inbox/ChatTools'
import { SubagentGroup } from '@/components/inbox/ChatSubagents'
import { isSubagentCall } from '@/lib/chat'
import { activityCategory, activityIcons, activityNow, activitySummary, commandResults, isActiveTool, isCommandStep, quietSummary, reasoningLead, reasoningPreview, reasoningTitle, textHeadline, toolFailed, type ActivityItem } from '@/lib/chat-tools'
import { usePacedAction } from '@/lib/use-paced-action'
import { cn } from '@/lib/utils'
import { useInboxView } from '@/store/inbox-view'

/** How long one line of the preview stays up before the next one may take its place. */
export const PREVIEW_HOLD_MS = 2600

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
  // Seen while it was written, its lines change in front of the person.
  const [written] = useState(live)
  if (!text.trim()) return null
  const subject = live ? preview : reasoningTitle(text) ?? reasoningLead(text)
  return (
    <ActivityRow
      testId="chat-reasoning"
      icon={Brain}
      status={live ? 'running' : 'completed'}
      work="think"
      verb={live ? 'Thinking' : 'Thought'}
      subject={!subject ? undefined : written
        ? <SwapWords words={[{ text: subject, className: cn('min-w-0 truncate', live ? 'text-fg-subtle' : 'text-fg-muted') }]} />
        : <span className="text-fg-muted">{subject}</span>}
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
 * A run of steps (thoughts, reads, searches, commands) folded into one line, in Compact and in Every step with grouped steps:
 * an icon for each kind of work, the commands with how they ended, and the rest as counts. While the agent is at it the
 * line says what is under way; once a command is done its result takes that place, and what is under way goes on a line
 * under it until the run is over. It is never open of itself, and a click on it is the person's choice, and stays. A run
 * of one step is that step's own row, which says more ("Read parser.ts" rather than "Read 1 file") and opens in one
 * click. A command keeps its line, so that every command reads alike, and so does a subagent, whose card is more than a
 * row, and a step that is done while the agent works on: its row would stand still, and look like the end.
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
  const namesOn = useInboxView((view) => view.commandNames)
  // What is under way now, each action held a moment.
  const now = usePacedAction(live ? activityNow(parts) : null)
  // What the line says of one action grows with the call the model writes; another action takes its place.
  const saying = now?.key ?? 'summary'
  const said = useRef<string | null>(null)
  const same = said.current === saying
  useEffect(() => {
    said.current = saying
  })
  // What is over. A step the line still shows as under way is not, so that its result comes as the line moves on.
  const settled = live
    ? parts.filter((part, index) => part.kind === 'tool' ? !isActiveTool(part) && part.id !== now?.key : part.kind === 'note' || index < parts.length - 1)
    : parts
  const results = namesOn ? commandResults(settled) : []
  const only = items.length === 1 ? items[0]!.part : undefined
  // A command alone keeps its line, as every command reads alike; another tool has a row that says more of it.
  const loneCommand = only !== undefined && namesOn && isCommandStep(only) && activityCategory(only) === 'shell'
  // With a result to show, the line shows that, and what is under way is on a line of its own under it.
  const stacked = live && results.length > 0 && (only === undefined || loneCommand)
  const lineNow = stacked ? null : now
  const under = useParting(stacked ? now : null)
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const rows: Array<
    { kind: 'item'; item: ActivityItem; position: number }
    | { kind: 'subagents'; parts: Extract<ChatPart, { kind: 'tool' }>[]; messageId?: string }
  > = []
  // Between two steps nothing is running, and only the line can show that the agent is still at it.
  const waiting = live && only !== undefined && only.kind !== 'reasoning' && !(only.kind === 'tool' && isActiveTool(only))
  // A subagent is a card rather than a row, so one keeps its line too.
  const single = only !== undefined && !(only.kind === 'tool' && isSubagentCall(only)) && !waiting && !loneCommand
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
  // The first step is a row and becomes a line with the second, and a lone step that is done becomes a row again: each
  // goes on from what the other said.
  const last = useRef<LineBefore | null>(null)
  const before = last.current
  useEffect(() => {
    // A thought on its own row says what it is about, which the line leaves out.
    last.current = lineNow && { work: lineNow.work, verb: lineNow.verb, subject: single && only?.kind === 'reasoning' ? reasoningPreview(only.text) : lineNow.subject }
  })
  if (single && rows[0] && !flat) {
    return (
      <StepDiscContext.Provider value>
        <LineBeforeContext.Provider value={before}>{drawRow(rows[0])}</LineBeforeContext.Provider>
      </StepDiscContext.Provider>
    )
  }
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
          className={cn('chat-aside-line group/row flex w-full min-w-0 flex-col rounded-md text-left text-[14px] leading-5', ACTIVITY_BUTTON)}
        >
          <ActivityLine
            now={lineNow}
            same={same}
            before={before}
            open={open}
            outcome={{
              icons: activityIcons(settled),
              results,
              quiet: namesOn ? quietSummary(settled) : activitySummary(settled),
              failed: settled.filter((part) => toolFailed(part) && !(namesOn && isCommandStep(part))).length,
              durationMs: settled.reduce((sum, part) => sum + (part.kind === 'tool' ? part.durationMs ?? 0 : 0), 0),
            }}
          />
          {under && <NowLine now={under.now} leaving={under.leaving} same={same} rises={drawn.current} />}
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
            <StartOpenContext.Provider value={only !== undefined}>{rows.map(drawRow)}</StartOpenContext.Provider>
          </div>
        </Rail>
      )}
    </div>
  )
}
