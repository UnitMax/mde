import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertTriangle, LoaderCircle, MessageSquare, type LucideIcon } from 'lucide-react'
import type { InboxThread, InboxWorktreeEntry } from '@shared/types'
import { Button } from '@/components/ui/button'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { inboxStatusChip, shortAge } from '@/lib/inbox'
import { deleteWorktrees, plural, worktreeDeletion, worktreeFacts, type WorktreeStanding } from '@/lib/inbox-worktrees'
import { notifyActionError, threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'

/** How many of a folder's threads are listed before the rest is asked for. */
const THREADS_SHOWN = 6
const TONES = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-muted' } as const

/** What is in a worktree, in a word or two. */
export function WorktreeFacts({ entry }: { entry: InboxWorktreeEntry }): JSX.Element {
  return (
    <span data-testid="inbox-worktree-state" className="flex shrink-0 items-center gap-x-1.5 text-[11.5px] tabular-nums max-[820px]:flex-col max-[820px]:items-end">
      {worktreeFacts(entry).map((fact, index) => (
        <span key={fact.text} className="flex items-center gap-1.5">
          {index > 0 && <span aria-hidden className="text-fg-subtle max-[820px]:hidden">·</span>}
          <span className={TONES[fact.tone]}>{fact.text}</span>
        </span>
      ))}
    </span>
  )
}

/**
 * A worktree drawn as the branch it is, off the project's line: a dot for each commit only it has (four at most), a
 * dashed ring for uncommitted files. With nothing to lose it curves back into the line; with its folder gone it ends
 * in a cross. The words beside it say the same, so it is decoration to assistive technology.
 */
export function WorktreeRail({ entry, standing }: { entry: InboxWorktreeEntry; standing: WorktreeStanding }): JSX.Element {
  const commits = Math.min(entry.unmerged ?? 0, 4)
  const dirty = (entry.changes ?? 0) > 0
  const end = 36 + commits * 10 + (dirty ? 10 : -2)
  const shape = entry.missing ? 'gone' : standing === 'free' ? 'back' : 'out'
  return (
    <svg aria-hidden data-testid="inbox-worktree-rail" data-shape={shape} viewBox="0 0 84 50" fill="none" strokeWidth="1.5" className="relative h-[50px] w-[84px] shrink-0">
      {shape === 'gone' && (
        <>
          <path d="M19 0C19 17 24 25 36 25H48" className="stroke-danger" strokeDasharray="3 3" />
          <path d="M53 21l8 8m0-8l-8 8" className="stroke-danger" />
        </>
      )}
      {shape === 'back' && (
        <>
          <path d="M19 0C19 15 46 11 46 25S19 35 19 50" className="stroke-ok" />
          <circle cx="46" cy="25" r="3.5" className="fill-ok" />
        </>
      )}
      {shape === 'out' && (
        <>
          <path d={`M19 0C19 17 24 25 36 25H${Math.max(end - 3, 40)}`} className="stroke-line-strong" />
          {Array.from({ length: commits }, (_, index) => <circle key={index} cx={40 + index * 10} cy="25" r="3.2" className="fill-fg-muted" />)}
          {dirty && <circle cx={end + 2} cy="25" r="4" className="fill-elevated stroke-warn" strokeDasharray="2.4 1.8" />}
        </>
      )}
    </svg>
  )
}

/** The project's own folder: the ring its worktrees' line starts from, in the project's color. */
export function FolderRail({ color }: { color?: string }): JSX.Element {
  return (
    <svg aria-hidden viewBox="0 0 84 50" fill="none" strokeWidth="2.5" className="relative h-[50px] w-[84px] shrink-0 text-fg-muted" style={color ? { color } : undefined}>
      <circle cx="19" cy="25" r="5" className="fill-elevated" stroke="currentColor" />
    </svg>
  )
}

export function CheckoutAction({ icon: Icon, label, danger, testId, onClick }: {
  icon: LucideIcon
  label: string
  danger?: boolean
  testId?: string
  onClick: () => void
}): JSX.Element {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} data-testid={testId} onClick={onClick} className={cn(danger && 'hover:text-danger')}>
      <Icon aria-hidden className="h-[15px] w-[15px]" strokeWidth={1.75} />
    </Button>
  )
}

function ThreadLine({ thread, onOpen }: { thread: InboxThread; onOpen: () => void }): JSX.Element {
  const chip = inboxStatusChip(thread)
  return (
    <li>
      <button
        type="button"
        data-testid="inbox-worktree-thread"
        onClick={onOpen}
        title="Open the thread"
        className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-fg-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <MessageSquare aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">{threadDisplayTitle(thread)}</span>
        {chip && thread.status !== 'completed'
          ? <StatusMark tone={chip.tone} glyph={statusGlyph(thread.status)} className="shrink-0">{chip.label}</StatusMark>
          : <span className="shrink-0 text-[11.5px] tabular-nums text-fg-subtle">{thread.archived ? 'Parked' : shortAge(thread.lastActivityAt)}</span>}
      </button>
    </li>
  )
}

/**
 * One checkout of a project: its own folder, or a worktree. The row opens its threads; what can be done with it takes
 * the place of its state while it is pointed at or has the keyboard.
 */
export function CheckoutRow({ testId, rail, line, branch, note, threads, state, actions, open, focused = false, detail, ask, onToggle, onOpenThread }: {
  testId: string
  /** The line drawing, or a plain icon in a folder without Git. */
  rail: ReactNode
  /** Where the project's line runs past the row: under the folder it starts from, or through a worktree with others below it. */
  line: 'starts' | 'passes' | 'none'
  branch: string
  note: string
  threads: InboxThread[]
  state: ReactNode
  actions: ReactNode
  open: boolean
  /** The worktree that was asked for: brought into view. */
  focused?: boolean
  detail?: ReactNode
  /** The question before it is deleted, in place of its threads. */
  ask?: ReactNode
  onToggle: () => void
  onOpenThread: (id: string) => void
}): JSX.Element {
  const ref = useRef<HTMLLIElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const [every, setEvery] = useState(false)
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: 'center' }) }, [focused])
  const asking = Boolean(ask)
  const asked = useRef(false)
  useEffect(() => {
    if (asking) ref.current?.scrollIntoView({ block: 'nearest' })
    // The question had the keyboard; taken back, the row it was about has it.
    else if (asked.current) toggle.current?.focus()
    asked.current = asking
  }, [asking])
  const busy = threads.find((thread) => thread.status === 'attention') ?? threads.find((thread) => thread.status === 'working')
  const chip = busy && inboxStatusChip(busy)
  const shown = every ? threads : threads.slice(0, THREADS_SHOWN)
  const first = threads[0]
  return (
    <li ref={ref} data-testid={testId} data-focused={focused ? '' : undefined} className="relative">
      {line !== 'none' && <span aria-hidden className="pointer-events-none absolute bottom-0 left-[18.25px] z-10 w-[1.5px] bg-line-strong" style={{ top: line === 'starts' ? 31 : 0 } as CSSProperties} />}
      <div className={cn('group/checkout relative flex h-[50px] items-center rounded-lg pr-2 transition-colors hover:bg-hover focus-within:bg-hover', open && 'bg-hover')}>
        <button ref={toggle} type="button" aria-expanded={open} onClick={onToggle} className="flex h-full min-w-0 flex-1 items-center rounded-lg pr-1 text-left">
          {rail}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span data-testid="inbox-worktree-branch" className="inbox-code-font min-w-0 truncate text-[12.5px] text-fg" title={branch}>{branch}</span>
              <span className="shrink-0 text-[11.5px] text-fg-subtle">{note}</span>
              {busy && chip && <StatusMark tone={chip.tone} glyph={statusGlyph(busy.status)} className="shrink-0">{chip.label}</StatusMark>}
            </span>
            <span className="block truncate text-[11.5px] text-fg-subtle">
              {first ? `${threadDisplayTitle(first)}${threads.length > 1 ? ` and ${threads.length - 1} more` : ''}` : 'No thread uses it'}
            </span>
          </span>
          <span className="shrink-0 pl-3 group-focus-within/checkout:hidden group-hover/checkout:hidden">{state}</span>
        </button>
        <span className="hidden shrink-0 items-center group-focus-within/checkout:flex group-hover/checkout:flex">{actions}</span>
      </div>
      {ask}
      {open && !ask && (
        <div className="relative py-1.5 pl-[76px] pr-2">
          {threads.length > 0 && (
            <ul className="flex flex-col">
              {shown.map((thread) => <ThreadLine key={thread.id} thread={thread} onOpen={() => onOpenThread(thread.id)} />)}
            </ul>
          )}
          {shown.length < threads.length && (
            <button type="button" onClick={() => setEvery(true)} className="h-7 rounded-md px-2 text-[12px] text-fg-subtle hover:bg-hover hover:text-fg">
              Show {threads.length - shown.length} more
            </button>
          )}
          {detail && <div className="break-all px-2 pt-1 text-[11.5px] text-fg-subtle">{detail}</div>}
        </div>
      )}
    </li>
  )
}

/** Asks in the row itself before a worktree is deleted, naming what goes with it. */
export function DeleteWorktree({ entry, threads, onCancel, onOpenThread, onDeleted }: {
  entry: InboxWorktreeEntry
  threads: InboxThread[]
  onCancel: () => void
  onOpenThread: (id: string) => void
  /** It was deleted, or the attempt failed; either way the list is out of date. */
  onDeleted: (gone: boolean) => void
}): JSX.Element {
  const [branches, setBranches] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const summary = worktreeDeletion([entry], threads)
  const running = summary.running[0]
  const count = summary.threads.length

  const run = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const failure = (await deleteWorktrees([entry], branches))[0]
    setBusy(false)
    // With the worktree gone its row goes too, so what is wrong with the branch has to be said elsewhere.
    if (failure?.gone) notifyActionError({ label: 'Branch kept', title: failure.message })
    else setError(failure?.message ?? null)
    onDeleted(!failure || failure.gone)
  }

  return (
    <div role="group" aria-label={`Delete ${entry.branch ?? 'worktree'}`} data-testid="inbox-worktree-ask" className="relative mx-1 mb-2 mt-1 rounded-[10px] border border-danger/35 bg-elevated px-3.5 py-3 text-[13px] text-fg">
      {running ? (
        <p>{running.status === 'working' ? 'An agent is working in it.' : 'A thread in it waits for your answer.'} Stop it first, then delete the worktree.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p>
            {entry.missing && 'The folder is already gone. This clears what is remembered of it. '}
            {count === 0 ? 'No thread uses it.' : count === 1 ? 'Its thread is kept to read, but cannot continue.' : `Its ${count} threads are kept to read, but cannot continue.`}
          </p>
          {summary.changes > 0 && (
            <p data-testid="inbox-worktree-ask-changes" className="flex items-center gap-1.5 text-warn">
              <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              {plural(summary.changes, 'changed file')} will be lost.
            </p>
          )}
          {entry.branch && (
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" data-testid="inbox-worktree-ask-branch" className="mt-0.5 h-3.5 w-3.5 shrink-0" checked={branches} disabled={busy} onChange={(event) => setBranches(event.target.checked)} />
              <span>
                Delete the branch too
                <span className={cn('ml-1.5 text-[11.5px]', entry.unmerged ? 'text-warn' : 'text-fg-subtle')}>
                  {entry.unmerged === null
                    ? 'MDE could not check for commits no other branch has'
                    : entry.unmerged > 0 ? `loses ${plural(entry.unmerged, 'commit')} no other branch has` : 'its commits are on another branch'}
                </span>
              </span>
            </label>
          )}
        </div>
      )}
      {error && <p role="alert" data-testid="inbox-worktree-ask-error" className="mt-2 text-xs text-danger">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" autoFocus disabled={busy} onClick={onCancel}>Cancel</Button>
        {running
          ? <Button type="button" variant="secondary" size="sm" onClick={() => onOpenThread(running.id)}>Go to the thread</Button>
          : (
            <Button type="button" variant="danger" size="sm" data-testid="inbox-worktree-ask-confirm" disabled={busy} onClick={() => void run()}>
              {busy && <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />}
              Delete worktree
            </Button>
          )}
      </div>
    </div>
  )
}
