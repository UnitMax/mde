import { useMemo, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowUpRight, CircleAlert, CircleCheck, CircleDashed, CircleSlash, LoaderCircle, Split, type LucideIcon } from 'lucide-react'
import type { ChatModel, InboxThread } from '@shared/types'
import { ElapsedTime } from '@/components/ElapsedTime'
import { ProviderMark } from '@/components/inbox/ProviderMark'
import { findModel, hideReverted, mergeLive, modelKey, modelName, subagentDuration, type SubagentInfo } from '@/lib/chat'
import { formatDuration } from '@/lib/duration'
import { subagentEntries, type SubagentEntry } from '@/lib/subagent-list'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useSubagentNav } from '@/store/subagent-nav'
import { useUnreportedSubagents } from '@/store/subagent-unreported'

const NO_MODELS: readonly ChatModel[] = []

/** The mark at the start of a row: how the subagent is doing, in a shape as well as a color. */
const STATE_MARK: Record<SubagentInfo['state'], { icon: LucideIcon; className: string }> = {
  starting: { icon: CircleDashed, className: 'text-accent/70' },
  running: { icon: LoaderCircle, className: 'animate-spin text-accent motion-reduce:animate-none' },
  done: { icon: CircleCheck, className: 'text-ok/80' },
  failed: { icon: CircleAlert, className: 'text-danger' },
  interrupted: { icon: CircleSlash, className: 'text-fg-subtle' },
  unreported: { icon: CircleSlash, className: 'text-fg-subtle' },
}

/** What a row says about how it ended, when that is not the ordinary end. */
const STATE_WORDS: Partial<Record<SubagentInfo['state'], { text: string; className: string }>> = {
  starting: { text: 'Starting', className: 'text-accent' },
  failed: { text: 'Failed', className: 'text-danger' },
  interrupted: { text: 'Stopped', className: 'text-fg-muted' },
  unreported: { text: 'No answer', className: 'text-fg-muted' },
}

const ROW = '[data-subagent-row]'

/** Up and Down (and Home and End) walk the rows, as in the Tools list. */
function walkRows(event: ReactKeyboardEvent<HTMLElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const target = event.target as HTMLElement
  if (!target.matches(ROW)) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW))
  const at = rows.indexOf(target)
  const next = event.key === 'Home' ? rows[0]
    : event.key === 'End' ? rows[rows.length - 1]
      : rows[at + (event.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  event.preventDefault()
  next.focus()
}

/** The subagent's own conversation in place of the thread's, as its row in the conversation opens it. */
export function openThreadSubagent(threadId: string, entry: Pick<SubagentEntry, 'sessionId' | 'label' | 'title'>): void {
  if (!entry.sessionId) return
  const nav = useSubagentNav.getState()
  // The list holds the thread's own subagents, so one opened from it is opened from the thread, not from a subagent
  // that happens to be open.
  nav.goTo(threadId, 0)
  nav.open(threadId, { sessionId: entry.sessionId, label: entry.label, title: entry.title })
}

function Model({ entry, models }: { entry: SubagentEntry; models: readonly ChatModel[] }): JSX.Element | null {
  const model = entry.part.subagent?.model
  if (!model) return null
  const provider = findModel(models, model)?.providerName ?? model.providerId
  const name = `${modelName(models, model)}${model.variant ? ` · ${model.variant}` : ''}`
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={`${provider}: ${modelKey(model)}${model.variant ? `#${model.variant}` : ''}`}>
      <ProviderMark name={provider} />
      <span className="min-w-0 truncate" aria-label={`Model: ${name}`}>{name}</span>
    </span>
  )
}

function Row({ entry, models, current, onOpen }: {
  entry: SubagentEntry
  models: readonly ChatModel[]
  /** Its conversation is the one open now. */
  current: boolean
  onOpen: (entry: SubagentEntry) => void
}): JSX.Element {
  const { info, part } = entry
  const mark = STATE_MARK[info.state]
  const Mark = mark.icon
  const words = STATE_WORDS[info.state]
  const duration = subagentDuration(part)
  const time = info.state === 'running'
    ? <ElapsedTime since={part.startedAt ?? null} />
    : duration !== undefined && info.state !== 'starting' ? formatDuration(duration) : null
  const openable = entry.sessionId !== null
  return (
    <li>
      <button
        type="button"
        data-subagent-row
        data-testid={`inbox-subagent-${entry.id}`}
        data-state={info.state}
        aria-current={current ? 'true' : undefined}
        disabled={!openable}
        title={openable ? `Open the ${entry.label.toLowerCase()}’s conversation` : 'OpenCode has not started it yet'}
        onClick={() => onOpen(entry)}
        className={cn(
          'group/sub block w-full min-w-0 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none',
          openable && 'cursor-pointer hover:bg-hover focus-visible:bg-hover',
          current && 'bg-active hover:bg-active',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Mark aria-hidden strokeWidth={1.75} className={cn('h-[15px] w-[15px] shrink-0', mark.className)} />
          <span className={cn('min-w-0 flex-1 truncate text-[13px] font-medium', entry.active ? 'text-fg' : 'text-fg/90')}>{entry.title}</span>
          {time && <span className="shrink-0 text-[11.5px] tabular-nums text-fg-subtle">{time}</span>}
          {openable && (
            <ArrowUpRight
              aria-hidden
              strokeWidth={1.75}
              className="-mr-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover/sub:opacity-100 group-focus-visible/sub:opacity-100"
            />
          )}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-[23px] text-[11.5px] text-fg-subtle">
          <span className="shrink-0">{entry.label}</span>
          {part.subagent?.model && <span aria-hidden className="opacity-60">·</span>}
          <Model entry={entry} models={models} />
          {words && <><span aria-hidden className="opacity-60">·</span><span className={cn('shrink-0 font-medium', words.className)}>{words.text}</span></>}
        </span>
        {entry.preview && (
          <span
            data-testid="inbox-subagent-preview"
            className={cn('mt-1 line-clamp-2 pl-[23px] text-[12px] leading-[1.45]', info.state === 'failed' ? 'text-danger/90' : 'text-fg-muted')}
          >
            {entry.preview}
          </span>
        )}
      </button>
    </li>
  )
}

function Section({ label, count, children }: { label: string; count: number; children: JSX.Element[] }): JSX.Element {
  return (
    <section className="min-w-0" aria-label={label}>
      <h4 className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[11px] font-medium text-fg-subtle">
        {label}
        <span className="tabular-nums opacity-70">{count}</span>
      </h4>
      <ul className="flex min-w-0 flex-col gap-0.5">{children}</ul>
    </section>
  )
}

/**
 * The subagents the agent started in a thread, for the header's peek and the right-hand sidebar: the ones still at
 * work first, then the rest, newest first. Each says what it was asked, which agent and model ran it, how long it took
 * and a taste of its answer; a click opens its conversation, as its row in the conversation does.
 */
export function InboxSubagents({ thread, onOpened }: {
  thread: InboxThread
  /** Called once a subagent was opened, so a peek can close. */
  onOpened?: () => void
}): JSX.Element {
  const state = useInboxChat((store) => store.threads[thread.id])
  const options = useInboxChat((store) => store.options[optionsKey({ threadId: thread.id })])
  const models = options?.status === 'ready' ? options.value.models : NO_MODELS
  const open = useSubagentNav((store) => store.stacks[thread.id]?.[0]?.sessionId ?? null)
  const unreported = useUnreportedSubagents(thread.id)
  const entries = useMemo(
    () => subagentEntries(mergeLive(hideReverted(state?.messages ?? [], state?.revert ?? null), state?.live ?? []), unreported),
    [state?.messages, state?.revert, state?.live, unreported],
  )
  const working = entries.filter((entry) => entry.active)
  const ended = entries.filter((entry) => !entry.active)
  const choose = (entry: SubagentEntry): void => {
    openThreadSubagent(thread.id, entry)
    onOpened?.()
  }
  const row = (entry: SubagentEntry): JSX.Element => (
    <Row key={entry.id} entry={entry} models={models} current={entry.sessionId !== null && entry.sessionId === open} onOpen={choose} />
  )
  if (entries.length === 0) {
    return (
      <div data-testid="inbox-subagents-list" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
        <Split aria-hidden className="h-5 w-5 text-fg-subtle" />
        <p className="text-[12.5px] text-fg-muted">No subagents in this thread yet.</p>
        <p className="text-[11.5px] leading-snug text-fg-subtle">When the agent hands work to a subagent, it shows up here.</p>
      </div>
    )
  }
  return (
    <div data-testid="inbox-subagents-list" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" onKeyDown={walkRows}>
      {working.length > 0 && <Section label="Working" count={working.length}>{working.map(row)}</Section>}
      {working.length > 0
        ? ended.length > 0 && <Section label="Finished" count={ended.length}>{ended.map(row)}</Section>
        : <ul className="flex min-w-0 flex-col gap-0.5 pt-1.5">{ended.map(row)}</ul>}
    </div>
  )
}
