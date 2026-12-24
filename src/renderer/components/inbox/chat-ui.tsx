import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Check, ChevronRight, CircleAlert, Copy, type LucideIcon } from 'lucide-react'
import type { ChatToolStatus } from '@shared/types'
import { plural, type WorkPattern } from '@/lib/chat-tools'
import { LineBeforeContext, SwapWords, useLineBefore } from '@/components/inbox/SwapWords'
import { WorkSlot } from '@/components/inbox/WorkMark'
import { cn } from '@/lib/utils'

/*
 * The pieces every part of a conversation is built from, so that a tool call, a thought, a note and a card read as
 * one family: a row (icon, what happened, what it was about, a little detail on the right) that opens onto a panel
 * hung from a rail, and a surface for whatever the panel shows.
 */

/**
 * Whether a file change starts with its diff open: never in the Compact layout, and in Every step when the person
 * chose so. Provided by the thread's view; anything drawn outside of one shows its diffs.
 */
export const FileChangesOpenContext = createContext(true)

export function useFileChangesOpen(): boolean {
  return useContext(FileChangesOpenContext)
}

/**
 * What a piece of the conversation is, which sets the room around it (see `.chat-flow` in index.css): the person's
 * message, the agent's words, a step of its work (a row), or the line at the top of a turn (how long the agent has
 * worked on it). Spacing by what meets what, rather
 * than by OpenCode's messages (one per round of tools), keeps the rhythm even where those messages break.
 */
export type FlowKind = 'user' | 'text' | 'step' | 'header'

/**
 * The attributes that place a piece in the flow: what it starts and ends with, and whether it is a row whose icon sits
 * at the edge of the text column (its hover background reaching out past it) rather than indented from it.
 */
export function flowAttrs(start: FlowKind, end: FlowKind = start, row = false): Record<`data-flow-${string}`, string | undefined> {
  return { 'data-flow-start': start, 'data-flow-end': end, 'data-flow-row': row ? '' : undefined }
}

/** Horizontal placement shared by a row and the rail under it: the rail runs down the middle of the row's icon. */
const RAIL = 'ml-[13px] border-l border-line'

/** Marks the element the conversation scrolls in, so that a row folding away can keep its place in it. */
export const CHAT_SCROLLER_ATTR = 'data-chat-scroller'

function chatScroller(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>(`[${CHAT_SCROLLER_ATTR}]`)
}

export interface FoldAnchor<T extends HTMLElement> {
  /** The row that opens and shuts. */
  headerRef: RefObject<T>
  /**
   * Called just before the row shuts: once it has, the view scrolls so that the row is at `clientY` (where the pointer
   * was), or else where it was on screen, so that shutting a long panel from far down in it does not throw the view
   * somewhere else.
   */
  keepPlace: (clientY?: number) => void
}

/** Keeps a row that shuts where it was on screen (see `FoldAnchor`). `open` is whether the row is open. */
export function useFoldAnchor<T extends HTMLElement>(open: boolean): FoldAnchor<T> {
  const headerRef = useRef<T>(null)
  const wanted = useRef<number | null>(null)
  const keepPlace = (clientY?: number): void => {
    const header = headerRef.current
    const scroller = header && chatScroller(header)
    if (!header || !scroller) return
    const box = scroller.getBoundingClientRect()
    const height = header.getBoundingClientRect().height
    const top = clientY === undefined ? header.getBoundingClientRect().top : clientY - height / 2
    wanted.current = Math.min(Math.max(top, box.top), Math.max(box.top, box.bottom - height))
  }
  useLayoutEffect(() => {
    const top = wanted.current
    wanted.current = null
    const header = headerRef.current
    const scroller = header && chatScroller(header)
    if (top === null || open || !header || !scroller) return
    const moved = header.getBoundingClientRect().top - top
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved
  }, [open])
  return { headerRef, keepPlace }
}

/**
 * Whether a header held at the top of the conversation (`position: sticky`) is stuck there now, the rest of its panel
 * scrolled up under it. `sentinel` sits where the header would be if it did not stick. Only watched while `active`.
 */
export function useStuck(sentinel: RefObject<HTMLElement>, active: boolean): boolean {
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const element = sentinel.current
    const root = element && chatScroller(element)
    if (!active || !element || !root || typeof IntersectionObserver === 'undefined') {
      setStuck(false)
      return undefined
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return
        const top = entry.rootBounds?.top ?? root.getBoundingClientRect().top
        setStuck(!entry.isIntersecting && entry.boundingClientRect.top < top)
      },
      { root, threshold: [0, 1] },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [sentinel, active])
  return stuck
}

/** The line every row of activity is drawn on, and the summary line of a folded run of them. */
export const ACTIVITY_LINE = 'chat-aside-line group/row flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-[5px] text-left text-[14px] leading-5'

/** What a row that opens, or leads somewhere, adds to the line: it answers the pointer as a button does. */
export const ACTIVITY_BUTTON = 'cursor-pointer transition-colors hover:bg-hover/70 focus-visible:bg-hover/70 focus-visible:outline-none'

/** What kind of work the rows inside are, for the mark of one that runs (a tool call sets it from its kind). */
export const WorkPatternContext = createContext<WorkPattern>('run')

/** Set around a row that stands where the line of a run of steps would (a run of one): its icon is on a disc, as the line's are. */
export const StepDiscContext = createContext(false)

/** Set around the only step of a run that is opened: its row starts open, so that it takes one click to see it. */
export const StartOpenContext = createContext(false)

/** The disc an icon of a folded line stands on. While there is work the mark is there instead, on nothing. */
export function StepDisc({ working = false, bad = false, order, className, children }: {
  working?: boolean
  bad?: boolean
  /** Its place among the others, the first on top. */
  order: number
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <span className={cn('step-disc', className)} data-working={working ? '' : undefined} data-bad={bad ? '' : undefined} style={{ zIndex: 9 - order }}>
      {children}
    </span>
  )
}

/** The mark in front of a row: its kind of work, the working mark while it runs, a warning when it went wrong. */
export function Glyph({
  icon: Icon,
  status = 'completed',
  failed = false,
  work,
  className,
}: {
  icon: LucideIcon
  status?: ChatToolStatus
  failed?: boolean
  /** How the mark moves while it runs; else the kind the surrounding call set. */
  work?: WorkPattern
  className?: string
}): JSX.Element {
  const around = useContext(WorkPatternContext)
  const before = useLineBefore()
  const onDisc = useContext(StepDiscContext)
  // A pending call is one the model is still writing down. For a file that is nearly all of the time it takes, as its
  // text is part of the call, so it moves as the running one does.
  const working = status === 'running' || status === 'pending'
  const bad = failed || status === 'error'
  const Mark = bad ? CircleAlert : Icon
  const slot = (
    <WorkSlot pattern={working ? work ?? around : null} from={before?.work} className={className}>
      {/* The mark that takes the place of the working one settles in rather than cutting over. */}
      {(worked) => (
        <Mark
          aria-hidden
          strokeWidth={1.75}
          className={cn(
            'h-[15px] w-[15px] shrink-0',
            bad ? 'text-danger' : 'text-fg-subtle transition-colors group-hover/row:text-fg-muted',
            worked && 'chat-settle',
            className,
            // The slot around it has that room already.
            worked && 'mt-0',
          )}
        />
      )}
    </WorkSlot>
  )
  return onDisc ? <span className="step-discs"><StepDisc working={working} bad={bad} order={0}>{slot}</StepDisc></span> : slot
}

/**
 * Something said about a tool call from outside its own view, such as the tool reviewer's verdict: the row of the call
 * puts it at the start of its small print. Only the call's own row takes it; rows opened inside it do not.
 */
export const RowBadgeContext = createContext<ReactNode>(null)

export interface ActivityRowProps {
  icon: LucideIcon
  status?: ChatToolStatus
  /** Ended badly although the tool itself did not fail, such as a command that exited with an error. */
  failed?: boolean
  /** What happened: "Read", "Ran". */
  verb: ReactNode
  /** What it happened to: a file, a command. */
  subject?: ReactNode
  /** The small print at the right: a count, a time. */
  meta?: ReactNode
  /** What the row opens onto. A row without it (or `onActivate`) is not a button. */
  detail?: ReactNode
  /** The row leads somewhere else rather than opening in place, such as a subagent's own conversation. */
  onActivate?: () => void
  defaultOpen?: boolean
  /** Keeps the row open or shut from the outside, until the person clicks it. */
  open?: boolean
  onToggle?: (open: boolean) => void
  testId?: string
  title?: string
  /** Names the row for assistive technology where the verb and subject alone would be read apart. */
  label?: string
  className?: string
  /** The verb is drawn as in progress even though the work is done, such as the thought still being written. */
  shimmer?: boolean
  /** The row says something in passing rather than something that was done, such as a note. */
  quiet?: boolean
  /** How the mark moves while it runs, where the row knows better than the call around it (a thought). */
  work?: WorkPattern
  /** Classes for the icon, such as a color for a row that stands for something. */
  iconClassName?: string
  /** Attributes for the row's container, such as the `data-` ones a test or a style looks for. */
  attrs?: Record<`data-${string}`, string | number | undefined>
}

/**
 * One line of activity. Quiet when it went well, the icon and the verb tell what happened and the subject what it
 * was about; running work shimmers beside its working mark, and a failure turns the whole line red. The chevron shows on hover.
 */
export function ActivityRow({
  icon,
  status = 'completed',
  failed = false,
  verb,
  subject,
  meta,
  detail,
  onActivate,
  defaultOpen = false,
  open: controlled,
  onToggle,
  testId,
  title,
  label,
  className,
  shimmer = false,
  quiet = false,
  work,
  attrs,
  iconClassName,
}: ActivityRowProps): JSX.Element {
  const startOpen = useContext(StartOpenContext)
  const [own, setOwn] = useState(defaultOpen || startOpen)
  const open = controlled ?? own
  const badge = useContext(RowBadgeContext)
  const { headerRef, keepPlace } = useFoldAnchor<HTMLButtonElement>(open)
  const toggle = (next: boolean, clientY?: number): void => {
    if (!next) keepPlace(clientY)
    onToggle?.(next)
    if (controlled === undefined) setOwn(next)
  }
  const expandable = !onActivate && detail !== undefined && detail !== null && detail !== false
  const active = status === 'running' || status === 'pending'
  const bad = failed || status === 'error'
  const before = useLineBefore()
  // Only a row that was seen at work changes in front of the person, and pays for doing so smoothly.
  const [entered] = useState(active)
  const [worked, setWorked] = useState(active || before !== null)
  if (active && !worked) setWorked(true)
  const [bare] = useState(subject === undefined || subject === null)
  const verbTone = cn(quiet ? 'text-fg-subtle' : 'text-fg-muted', (active || shimmer) && 'chat-shimmer')
  const line = (
    <>
      <Glyph icon={icon} status={status} failed={failed} {...(work ? { work } : {})} className={iconClassName} />
      {/* Without a subject the verb is the whole line (a note's text): it wraps rather than run past the column. */}
      {worked && typeof verb === 'string'
        ? <SwapWords words={[{ text: verb, className: cn('min-w-0 truncate', verbTone) }]} before={before ? [{ text: before.verb, className: 'text-fg-muted' }] : undefined} className={cn(subject !== undefined && subject !== null && 'shrink-0')} />
        : <span className={cn(subject === undefined || subject === null ? 'min-w-0 break-words' : 'shrink-0', verbTone)}>{verb}</span>}
      {subject !== undefined && subject !== null && (
        <>
          {' '}
          <span className={cn('min-w-0 flex-1 truncate text-[var(--chat-step)] transition-colors group-hover/row:text-fg', worked && bare && 'chat-late')}>{subject}</span>
        </>
      )}
      {(subject === undefined || subject === null) && <span className="flex-1" />}
      {((meta !== undefined && meta !== null) || badge) && (
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 text-[11.5px] tabular-nums text-fg-subtle">{badge}{meta}</span>
      )}
      {onActivate && (
        <ChevronRight
          aria-hidden
          className="h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 group-focus-visible/row:opacity-100"
        />
      )}
      {expandable && (
        <ChevronRight
          aria-hidden
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-fg-subtle transition-[transform,opacity] duration-150',
            open ? 'rotate-90 opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100',
          )}
        />
      )}
    </>
  )
  const base = ACTIVITY_LINE
  return (
    <div
      {...attrs}
      {...(label ? { role: 'group', 'aria-label': label } : {})}
      data-testid={testId}
      data-status={status}
      data-failed={bad ? '' : undefined}
      className={cn('min-w-0', entered && !before && 'chat-rise', className)}
    >
      {onActivate ? (
        <button
          type="button"
          title={title}
          onClick={onActivate}
          className={cn(base, ACTIVITY_BUTTON)}
        >
          {line}
        </button>
      ) : expandable ? (
        <button
          ref={headerRef}
          type="button"
          aria-expanded={open}
          title={title}
          onClick={() => toggle(!open)}
          className={cn(base, ACTIVITY_BUTTON)}
        >
          {line}
        </button>
      ) : (
        <div title={title} className={base}>
          {line}
        </div>
      )}
      {expandable && open && (
        <RowBadgeContext.Provider value={null}>
          <LineBeforeContext.Provider value={null}>
            <StepDiscContext.Provider value={false}>
              <StartOpenContext.Provider value={false}>
                <Rail onCollapse={(clientY) => toggle(false, clientY)}>{detail}</Rail>
              </StartOpenContext.Provider>
            </StepDiscContext.Provider>
          </LineBeforeContext.Provider>
        </RowBadgeContext.Provider>
      )}
    </div>
  )
}

/**
 * What a row opens onto: hung from a line that runs down from the row's icon. With `onCollapse`, the line shuts the row
 * when clicked anywhere along it, so a long panel can be shut from where it is read; it lights up under the pointer.
 */
export function Rail({
  children,
  tight = false,
  onCollapse,
}: {
  children: ReactNode
  tight?: boolean
  /** Shuts the row; given where the click was, so the row can land there. */
  onCollapse?: (clientY: number) => void
}): JSX.Element {
  return (
    <div className={cn(RAIL, 'relative min-w-0 pb-1 pt-0.5', tight ? 'pl-1' : 'pl-[17px]')}>
      {onCollapse && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Collapse"
          title="Collapse"
          onClick={(event) => {
            event.stopPropagation()
            onCollapse(event.clientY)
          }}
          className="group/rail absolute -left-[6.5px] bottom-0 top-0 z-[1] w-3 cursor-pointer focus-visible:outline-none"
          data-testid="chat-rail-collapse"
        >
          <span
            aria-hidden
            className="absolute bottom-0 left-[5px] top-0 w-0.5 rounded-full bg-transparent transition-colors duration-100 group-hover/rail:bg-fg-muted"
          />
        </button>
      )}
      {children}
    </div>
  )
}

/** The panel that shows a tool's input, output or results. */
export function Surface({
  children,
  className,
  testId,
  tone,
}: {
  children: ReactNode
  className?: string
  testId?: string
  tone?: 'danger'
}): JSX.Element {
  return (
    <div
      data-testid={testId}
      className={cn('min-w-0 overflow-hidden rounded-lg border bg-panel', tone === 'danger' ? 'border-danger/40' : 'border-line', className)}
    >
      {children}
    </div>
  )
}

/** The strip along the top of a surface: what it shows on the left, what can be done with it on the right. */
export function SurfaceHeader({ children, actions, className }: { children: ReactNode; actions?: ReactNode; className?: string }): JSX.Element {
  return (
    <div className={cn('flex min-h-[30px] min-w-0 items-center gap-2 border-b border-line px-2.5 py-1 text-[11.5px] text-fg-subtle', className)}>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </div>
  )
}

/** A small label above a part of a panel. */
export function Label({ children, tone }: { children: ReactNode; tone?: 'danger' }): JSX.Element {
  return (
    <p className={cn('mb-1 text-[10px] font-medium uppercase tracking-wide', tone === 'danger' ? 'text-danger' : 'text-fg-subtle')}>{children}</p>
  )
}

/** A short tag: the exit code, a server, how many. */
export function Chip({
  children,
  tone = 'neutral',
  title,
  className,
}: {
  children: ReactNode
  tone?: 'neutral' | 'accent' | 'danger' | 'ok'
  title?: string
  className?: string
}): JSX.Element {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-px text-[11px] font-medium leading-4',
        tone === 'neutral' && 'bg-active text-fg-muted',
        tone === 'accent' && 'bg-accent/12 text-accent',
        tone === 'danger' && 'bg-danger/12 text-danger',
        tone === 'ok' && 'bg-ok/12 text-ok',
        className,
      )}
    >
      {children}
    </span>
  )
}

/** Copies `text` and says so for a moment. The clipboard is the main process's, so it works in any window. */
export function CopyButton({ text, label = 'Copy', className, onError }: {
  text: string
  label?: string
  className?: string
  onError?: (error: unknown) => void
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = (): void => {
    const write = window.api?.clipboard?.writeText
    if (!write) return
    void Promise.resolve(write(text)).then(
      () => {
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1500)
      },
      (error: unknown) => onError?.(error),
    )
  }
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={copy}
      className={cn(
        'flex h-5 w-5 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:outline-none',
        copied && 'text-ok hover:text-ok',
        className,
      )}
    >
      {copied ? <Check aria-hidden className="h-3 w-3" /> : <Copy aria-hidden className="h-3 w-3" />}
    </button>
  )
}

/**
 * A list kept to its first items until it is asked for in full. `children` draws what is shown; the button under
 * it says how many are left.
 */
export function Clamped<T>({
  items,
  limit,
  children,
  noun = 'line',
  flush = false,
}: {
  items: readonly T[]
  limit: number
  children: (shown: readonly T[]) => ReactNode
  noun?: string
  /** The button sits on the edge of a surface, so it gets a rule above it. */
  flush?: boolean
}): JSX.Element {
  const [all, setAll] = useState(false)
  const cut = !all && items.length > limit
  const shown = cut ? items.slice(0, limit) : items
  return (
    <>
      {children(shown)}
      {cut && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={cn(
            'block w-full px-2.5 py-1.5 text-left text-[11.5px] text-accent transition-colors hover:bg-hover',
            flush ? 'border-t border-line' : 'rounded-md',
          )}
        >
          Show {plural(items.length - limit, noun)} more
        </button>
      )}
    </>
  )
}

/** Plain text in the code font, for output that has no better way to be drawn. */
export function CodeText({ text, className, testId }: { text: string; className?: string; testId?: string }): JSX.Element {
  return (
    <pre
      data-testid={testId}
      className={cn('inbox-code-font overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[12px] leading-[1.55] text-fg-muted', className)}
    >
      {text}
    </pre>
  )
}

/** The note under a panel that its text was cut short. */
export function TruncatedNote(): JSX.Element {
  return <p className="px-1 pt-1 text-[11px] text-fg-subtle">Shortened; the full text is in OpenCode.</p>
}
