import { useEffect, useRef, useState } from 'react'
import {
  BookOpen, Brain, ChevronRight, CircleAlert, FilePen, FileText, Globe, Info, ListChecks, MessageCircleQuestion, MessageSquareText, Search, Split, SquareTerminal, Wrench,
  type LucideIcon,
} from 'lucide-react'
import { Chip, StepDisc } from '@/components/inbox/chat-ui'
import { WorkSlot } from '@/components/inbox/WorkMark'
import { SwapWords, type LineBefore } from '@/components/inbox/SwapWords'
import { COMMANDS_SHOWN, pickCommands, type ActivityIcon, type ActivityNow, type CommandResult } from '@/lib/chat-tools'
import { scriptDuration } from '@/lib/mcp'
import { reducedMotion } from '@/lib/reduced-motion'
import { cn } from '@/lib/utils'
import type { Word, WordRoom } from '@/lib/word-swap'

/** How long the line of what is under way takes to fold away (`.chat-fall`). */
const FALL_MS = 260
/** The room between two words of a line (`.swap-words`), in pixels. */
const WORD_GAP = 4

const ICONS: Record<ActivityIcon, LucideIcon> = {
  command: SquareTerminal,
  tool: Wrench,
  edit: FilePen,
  subagent: Split,
  web: Globe,
  search: Search,
  read: FileText,
  skill: BookOpen,
  todo: ListChecks,
  question: MessageCircleQuestion,
  said: MessageSquareText,
  notice: Info,
  thought: Brain,
}

/** What a finished stretch came to, for its line. */
export interface ActivityOutcome {
  icons: readonly ActivityIcon[]
  results: readonly CommandResult[]
  /** What is not named, as counts. */
  quiet: string | null
  /** Steps that went wrong without being named. */
  failed: number
  durationMs: number
}

/** The one action under way, as the line says it while the agent is at it: "Running npm test". */
function nowWords({ verb, subject }: ActivityNow, growing: boolean): (Word | null)[] {
  return [
    { text: verb, className: 'shrink-0 chat-shimmer' },
    subject ? { text: subject, className: 'min-w-0 truncate text-[var(--chat-step)]', growing } : null,
  ]
}

/** What the row before the line said, where it said it: a row keeps its subject further from the verb than the line does. */
function wordsBefore({ work, verb, subject }: LineBefore): (Word | null)[] {
  return [
    { text: verb, className: 'shrink-0 chat-shimmer' },
    subject ? { text: subject, className: cn('min-w-0 truncate pl-[calc(0.5rem-0.28em)]', work === 'think' ? 'text-fg-subtle' : 'text-[var(--chat-step)]') } : null,
  ]
}

/** The commands that fit and how they ended, how many more there are, and the rest as counts where that fits whole. */
export function outcomeWords({ results, quiet }: Pick<ActivityOutcome, 'results' | 'quiet'>, room: WordRoom): Word[] {
  const counts = (first: boolean): Word[] => quiet
    ? [{
        key: 'quiet',
        text: first ? quiet : `${quiet[0]!.toLowerCase()}${quiet.slice(1)}`,
        className: cn('min-w-0 truncate text-fg-muted', first ? 'transition-colors group-hover/row:text-fg' : 'ml-2.5'),
        growing: true,
      }]
    : []
  if (results.length === 0) return counts(true)
  const fits = (words: readonly Word[]): boolean =>
    room.width === Infinity || room.measure(words).reduce((sum, width) => sum + width, (words.length - 1) * WORD_GAP) <= room.width
  const naming = (count: number): Word[] => {
    const shown = pickCommands(results, count)
    const hidden = results.filter((entry) => !shown.includes(entry))
    const problems = hidden.filter((entry) => entry.problem).length
    const words: Word[] = shown.map((entry, index) => ({
      key: entry.key,
      text: entry.name,
      className: cn('inbox-code-font text-[13px] text-fg', count > 1 ? 'shrink-0' : 'min-w-0 truncate', index > 0 && 'ml-2'),
      count: entry.count,
      mark: entry.problem ? { problem: entry.problem } : 'ok',
      title: entry.full.join('\n'),
    }))
    if (hidden.length > 0) {
      words.push({
        key: 'more',
        text: `+${hidden.reduce((sum, entry) => sum + entry.count, 0)} more`,
        className: 'ml-2 shrink-0 text-fg-muted',
        growing: true,
        title: hidden.flatMap((entry) => entry.full).join('\n'),
        ...(problems > 0 ? { mark: { problem: `${problems} failed` } } : {}),
      })
    }
    return words
  }
  let count = Math.min(COMMANDS_SHOWN, results.length)
  while (count > 1 && !fits(naming(count))) count -= 1
  const words = naming(count)
  const all = [...words, ...counts(false)]
  return fits(all) ? all : words
}

/** The icons of what a stretch did, overlapping; the first is where the working mark was. They spread under the pointer. */
function StepIcons({ icons, results, now, before }: {
  icons: readonly ActivityIcon[]
  results: readonly CommandResult[]
  now: ActivityNow | null
  before: LineBefore | null
}): JSX.Element {
  // Only icons that come in front of the person fan out; those of a line that was already done are there.
  const [worked, setWorked] = useState(now !== null || before !== null)
  if (now && !worked) setWorked(true)
  const bad = (kind: ActivityIcon | undefined): boolean => results.some((entry) => entry.problem && entry.icon === kind)
  const draw = (kind: ActivityIcon, settles: boolean): JSX.Element => {
    const Icon = bad(kind) ? CircleAlert : ICONS[kind]
    return <Icon key={`${kind}:${bad(kind)}`} aria-hidden strokeWidth={1.75} className={cn('shrink-0', bad(kind) ? 'text-danger' : 'text-fg-muted', settles && 'chat-settle')} />
  }
  const first = icons[0] ?? 'thought'
  return (
    <span data-testid="chat-activity-icons" data-icons={now ? undefined : icons.join(' ')} className="step-discs">
      <StepDisc working={now !== null} bad={bad(first)} order={0}>
        <WorkSlot pattern={now?.work ?? null} from={before?.work}>{(settles) => draw(first, settles)}</WorkSlot>
      </StepDisc>
      {!now && icons.slice(1).map((kind, index) => (
        <StepDisc key={kind} bad={bad(kind)} order={index + 1} className={cn(worked && 'step-fan')}>{draw(kind, false)}</StepDisc>
      ))}
    </span>
  )
}

/**
 * The line of a stretch of steps: what is under way (`now`), and once that is over what it came to, in the same place,
 * the mark giving way to the icons and the words changing one by one.
 */
export function ActivityLine({ now, same, before, outcome, open }: {
  now: ActivityNow | null
  /** `now` is still the action the line showed last, so what it says of it grows. */
  same: boolean
  before: LineBefore | null
  outcome: ActivityOutcome
  open: boolean
}): JSX.Element {
  const { icons, results, failed, durationMs } = outcome
  return (
    <span className="flex w-full min-w-0 items-center gap-2 px-1.5 py-[5px]">
      <StepIcons icons={icons} results={results} now={now} before={before} />
      <SwapWords
        testId="chat-activity-summary"
        className="flex-1"
        words={now ? nowWords(now, same) : (room) => outcomeWords(outcome, room)}
        before={before ? wordsBefore(before) : undefined}
        // The padding, the icons as far as they spread, and the gap after them.
        lead={6 + 22 + (icons.length - 1) * 23 + 8}
      />
      {failed > 0 && <Chip tone="danger">{failed} failed</Chip>}
      <span
        aria-hidden
        className={cn('flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums text-fg-subtle transition-opacity duration-150', !open && 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100')}
      >
        {!now && durationMs >= 1000 && <span title="How long its commands and tools took">{scriptDuration(durationMs)}</span>}
        <ChevronRight className={cn('h-3.5 w-3.5 transition-transform duration-150', open && 'rotate-90')} />
      </span>
    </span>
  )
}

/** What is under way, on a line of its own under the results so far. It makes its own room, and folds away when it is over. */
export function NowLine({ now, same, rises, leaving }: { now: ActivityNow; same: boolean; rises: boolean; leaving: boolean }): JSX.Element {
  const [entering] = useState(rises)
  return (
    <span
      data-testid="chat-activity-now"
      data-leaving={leaving ? '' : undefined}
      aria-hidden={leaving || undefined}
      // Without a least height of its own, which as a flex item it would have, its height can start from nothing.
      className={cn('block min-h-0 w-full min-w-0', leaving ? 'chat-fall' : entering && 'chat-rise')}
    >
      <span className="flex w-full min-w-0 items-center gap-2 px-1.5 py-[5px]">
        <span className="step-discs"><StepDisc working order={0}><WorkSlot pattern={now.work}>{() => null}</WorkSlot></StepDisc></span>
        <SwapWords className="flex-1" words={nowWords(now, same)} />
      </span>
    </span>
  )
}

/** The action, and for a moment after it is over the last one, on its way out. */
export function useParting(now: ActivityNow | null): { now: ActivityNow; leaving: boolean } | null {
  const last = useRef(now)
  const here = now !== null
  const [was, setWas] = useState(here)
  const [parting, setParting] = useState<ActivityNow | null>(null)
  if (was !== here) {
    setWas(here)
    setParting(here || reducedMotion() ? null : last.current)
  }
  useEffect(() => {
    if (now) last.current = now
  })
  useEffect(() => {
    if (!parting) return undefined
    const timer = setTimeout(() => setParting(null), FALL_MS)
    return () => clearTimeout(timer)
  }, [parting])
  if (now) return { now, leaving: false }
  return parting ? { now: parting, leaving: true } : null
}
