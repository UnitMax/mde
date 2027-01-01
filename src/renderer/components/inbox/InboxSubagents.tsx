import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Split } from 'lucide-react'
import type { ChatModel, InboxThread } from '@shared/types'
import { ElapsedTime } from '@/components/ElapsedTime'
import { findModel, hideReverted, mergeLive, modelKey, modelName, subagentDuration, type SubagentInfo } from '@/lib/chat'
import { formatDuration } from '@/lib/duration'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { providerHue, providerInitials } from '@/lib/provider-mark'
import { subagentEntries, subagentSummary, type SubagentEntry } from '@/lib/subagent-list'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useSubagentNav } from '@/store/subagent-nav'
import { useAskingSubagents, useSubagentTally } from '@/store/subagent-tally'
import { useUnreportedSubagents } from '@/store/subagent-unreported'

const NO_MODELS: readonly ChatModel[] = []
/** How many ended subagents show at first: fewer while others work, as those are what one looks for then. */
const ENDED_SHOWN = { working: 4, idle: 8 } as const
/** Fewer than this many are not worth a button that hides them. */
const ENDED_HIDDEN_MIN = 3

/** The word at the end of a row. A subagent that ended as usual needs none. */
const STATE_WORDS: Record<SubagentInfo['state'], { text: string; className: string } | null> = {
  starting: { text: 'Starting', className: 'text-fg-subtle' },
  running: { text: 'Working', className: 'text-fg-subtle' },
  done: null,
  failed: { text: 'Failed', className: 'font-medium text-danger' },
  interrupted: { text: 'Stopped', className: 'text-fg-subtle' },
  unreported: { text: 'No answer', className: 'text-fg-subtle' },
}
const ASKS = { text: 'Needs you', className: 'font-medium text-warn' }
const STOPPING = { text: 'Stopping…', className: 'text-fg-subtle' }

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

/** Back to the thread, at the request the subagent waits with: its card is in the thread's conversation. */
function showSubagentRequest(threadId: string, sessionId: string): void {
  useSubagentNav.getState().goTo(threadId, 0)
  requestAnimationFrame(() => {
    document.querySelector(`[data-subagent="${CSS.escape(sessionId)}"]`)?.scrollIntoView({ block: 'nearest' })
  })
}

/** The model's letters in its own hue, and around them how the subagent is doing. The row says both in words. */
function ModelTile({ name, ring }: { name: string | null; ring: 'starting' | 'working' | 'asks' | null }): JSX.Element {
  const edge = { x: 1, y: 1, width: 34, height: 34, rx: 10.5, pathLength: 100 }
  return (
    <span aria-hidden className="model-tile" data-testid="inbox-subagent-tile" data-ring={ring ?? undefined}>
      {ring && (
        <svg viewBox="0 0 36 36">
          <rect {...edge} className={ring === 'working' ? 'model-tile-track' : undefined} />
          {ring === 'working' && <rect {...edge} className="model-tile-arc" />}
        </svg>
      )}
      {name
        ? <span style={{ '--provider-hue': providerHue(name) } as CSSProperties}>{providerInitials(name)}</span>
        : <span data-unknown=""><Split className="h-3.5 w-3.5" /></span>}
    </span>
  )
}

function Row({ threadId, entry, models, current, onOpen }: {
  threadId: string
  entry: SubagentEntry
  models: readonly ChatModel[]
  /** Its conversation is the one open now. */
  current: boolean
  onOpen: (entry: SubagentEntry) => void
}): JSX.Element {
  const { info, part, sessionId } = entry
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  const model = part.subagent?.model
  const name = model ? modelName(models, model) : null
  const provider = model ? findModel(models, model)?.providerName ?? model.providerId : null
  const words = stopping && entry.active ? STOPPING : entry.asks ? ASKS : STATE_WORDS[info.state]
  const duration = subagentDuration(part)
  const time = info.state === 'running'
    ? <ElapsedTime since={part.startedAt ?? null} />
    : duration !== undefined && info.state !== 'starting' ? formatDuration(duration) : null
  const ended = info.state === 'failed' || info.state === 'unreported'
  const does = !sessionId ? 'OpenCode has not started it yet' : entry.asks ? 'Go to what it asks' : 'Open its conversation'
  const stop = async (): Promise<void> => {
    if (!sessionId || stopping) return
    setStopping(true)
    setStopError(null)
    try {
      await window.api.chat.stopSubagent({ threadId, sessionId })
      // It says Stopping until the conversation says how it ended.
    } catch (reason) {
      setStopping(false)
      setStopError(ipcErrorMessage(reason, 'Could not stop the subagent.'))
    }
  }
  const stoppable = entry.active && sessionId !== null && !stopping
  return (
    <li className="group/sub relative min-w-0">
      <button
        type="button"
        data-subagent-row
        data-testid={`inbox-subagent-${entry.id}`}
        data-state={info.state}
        data-asks={entry.asks ? '' : undefined}
        aria-current={current ? 'true' : undefined}
        disabled={!sessionId}
        title={`${entry.title}\n${ended && entry.preview ? `${entry.preview}\n` : ''}${entry.label}. ${does}.`}
        onClick={() => onOpen(entry)}
        className={cn(
          'subagent-row flex w-full min-w-0 items-center gap-[11px] rounded-[9px] px-2.5 text-left transition-colors focus-visible:outline-none',
          sessionId && 'cursor-pointer focus-visible:bg-hover group-hover/sub:bg-hover',
          current && 'bg-active group-hover/sub:bg-active',
        )}
      >
        <ModelTile name={name} ring={entry.asks ? 'asks' : info.state === 'running' ? 'working' : info.state === 'starting' ? 'starting' : null} />
        <span className="min-w-0 flex-1">
          <span className="flex h-[19px] min-w-0 items-baseline gap-2.5">
            <span className={cn('min-w-0 flex-1 truncate text-[13px] leading-[19px] text-fg', entry.active && 'font-medium')}>{entry.title}</span>
            {time && (
              <span
                data-testid="inbox-subagent-time"
                className={cn('shrink-0 text-[11.5px] tabular-nums text-fg-subtle', stoppable && 'group-hover/sub:invisible group-has-[[data-stop]:focus-visible]/sub:invisible')}
              >
                {time}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex h-[17px] min-w-0 items-baseline gap-2.5 text-[12px] leading-[17px]">
            <span
              className="min-w-0 flex-1 truncate text-fg-muted"
              data-testid="inbox-subagent-model"
              title={model ? `${provider}: ${modelKey(model)}${model.variant ? `#${model.variant}` : ''}` : undefined}
            >
              {name ? <>{name}{model?.variant ? ` ${model.variant}` : ''}<span className="text-fg-subtle @max-[20rem]/subagents:hidden"> · {provider}</span></> : entry.label}
            </span>
            {words && <span data-testid="inbox-subagent-state" className={cn('shrink-0 text-[11.5px]', words.className)}>{words.text}</span>}
          </span>
        </span>
      </button>
      {stoppable && (
        <button
          type="button"
          data-stop=""
          data-testid={`inbox-subagent-stop-${entry.id}`}
          aria-label={`Stop ${entry.title}`}
          title="Stop this subagent. The thread goes on without it."
          onClick={() => void stop()}
          className="absolute right-0.5 top-[3px] flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] text-fg-muted opacity-0 transition-colors hover:bg-active hover:text-fg focus-visible:opacity-100 group-hover/sub:opacity-100"
        >
          <span aria-hidden className="subagent-stop" />
        </button>
      )}
      {stopError && <p role="alert" className="pb-1.5 pl-[57px] pr-2.5 text-[11.5px] leading-snug text-danger">{stopError}</p>}
    </li>
  )
}

/** What the thread's subagents are up to, for the line over the list. */
export function SubagentsSay({ threadId }: { threadId: string }): JSX.Element {
  const { asks, rest } = subagentSummary(useSubagentTally(threadId))
  return <span data-testid="inbox-subagents-summary">{asks && <span className="text-warn">{asks}</span>}{asks && rest && ', '}{rest}</span>
}

const LIST = 'subagent-list flex min-w-0 flex-col'

/**
 * The subagents the agent started in a thread, for the header's peek and the right-hand sidebar: the ones still at
 * work first, those that need the person before the others, then the rest, newest first. Each says what it was asked,
 * which model does it and where that runs, how long it took and how it is doing; a click opens its conversation, as its
 * row in the conversation does, or goes to what it asks. One at work can be stopped from its row.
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
  const asking = useAskingSubagents(thread.id)
  const entries = useMemo(
    () => subagentEntries(mergeLive(hideReverted(state?.messages ?? [], state?.revert ?? null), state?.live ?? []), unreported, asking),
    [state?.messages, state?.revert, state?.live, unreported, asking],
  )
  const [allOf, setAllOf] = useState<string | null>(null)
  const endedList = useRef<HTMLUListElement>(null)
  const focusFrom = useRef<number | null>(null)
  const working = entries.filter((entry) => entry.active)
  const ended = entries.filter((entry) => !entry.active)
  const limit = working.length > 0 ? ENDED_SHOWN.working : ENDED_SHOWN.idle
  // The one that is open stays in the list that marks it.
  const openHidden = open !== null && ended.slice(limit).some((entry) => entry.sessionId === open)
  const folded = allOf !== thread.id && !openHidden && ended.length - limit >= ENDED_HIDDEN_MIN
  const shown = folded ? ended.slice(0, limit) : ended
  const older = ended.slice(shown.length)
  const olderFailed = older.filter((entry) => entry.info.state === 'failed').length
  // The button goes as it is pressed, so the keyboard moves on to the first row it brought.
  useEffect(() => {
    if (focusFrom.current === null) return
    endedList.current?.querySelectorAll<HTMLElement>(ROW)[focusFrom.current]?.focus()
    focusFrom.current = null
  }, [folded])
  const choose = (entry: SubagentEntry): void => {
    if (entry.asks && entry.sessionId) showSubagentRequest(thread.id, entry.sessionId)
    else openThreadSubagent(thread.id, entry)
    onOpened?.()
  }
  const row = (entry: SubagentEntry): JSX.Element => (
    <Row key={entry.id} threadId={thread.id} entry={entry} models={models} current={entry.sessionId !== null && entry.sessionId === open} onOpen={choose} />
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
    <div data-testid="inbox-subagents-list" className="@container/subagents min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 pt-1.5" onKeyDown={walkRows}>
      {working.length > 0 && <ul aria-label="Working" className={LIST}>{working.map(row)}</ul>}
      {working.length > 0 && ended.length > 0 && <div aria-hidden className="subagent-divider mx-2.5 bg-line" />}
      {ended.length > 0 && <ul ref={endedList} aria-label="Ended" className={LIST}>{shown.map(row)}</ul>}
      {older.length > 0 && (
        <button
          type="button"
          data-testid="inbox-subagents-older"
          onClick={(event) => {
            // Pressed with the keyboard, which a click by pointer is not.
            if (event.detail === 0) focusFrom.current = shown.length
            setAllOf(thread.id)
          }}
          className="ml-[51px] mt-0.5 cursor-pointer rounded-md px-1.5 py-1 text-[12px] text-fg-muted transition-colors hover:bg-hover hover:text-fg"
        >
          Show {older.length} older{olderFailed > 0 ? `, ${olderFailed} failed` : ''}
        </button>
      )}
    </div>
  )
}
