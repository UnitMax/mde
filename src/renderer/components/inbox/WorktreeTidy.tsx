import { useMemo, useState } from 'react'
import { CircleCheck, FolderGit2, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import type { InboxThread, InboxWorktreeEntry } from '@shared/types'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { WorktreeFacts } from '@/components/inbox/ProjectCheckouts'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { inboxStatusChip, shortAge } from '@/lib/inbox'
import {
  deleteWorktrees, groupWorktrees, plural, threadBusy, worktreeCreatedAt, worktreeDeletion, worktreeKey, worktreeStanding, worktreeThreads,
  type WorktreeGroup, type WorktreeStanding,
} from '@/lib/inbox-worktrees'
import { threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

interface Item {
  entry: InboxWorktreeEntry
  key: string
  group: WorktreeGroup
  standing: WorktreeStanding
  threads: InboxThread[]
}

const SECTIONS: ReadonlyArray<{ standing: WorktreeStanding; title: string; note: string }> = [
  { standing: 'free', title: 'Nothing to lose', note: 'No uncommitted files, and every commit is on another branch too. Files Git ignores, such as .env, go with the folder.' },
  { standing: 'look', title: 'Look first', note: 'These have work in them that is nowhere else, or that MDE could not check.' },
  { standing: 'busy', title: 'In use', note: 'An agent is working here, or waits for you.' },
]

/**
 * Every worktree MDE made, by whether it can go. Those with nothing to lose are ticked from the start, and nothing is
 * deleted until the button is pressed; it asks once more when something would be lost.
 */
export function WorktreeTidy({ entries, reading, error, focus, onReload, onOpenThread }: {
  /** Null until they are known. */
  entries: InboxWorktreeEntry[] | null
  reading: boolean
  error: string | null
  /** The worktree that was asked for, by `worktreeKey`. */
  focus?: string
  onReload: () => void
  onOpenThread: (id: string) => void
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const reloadFolders = useInboxChat((state) => state.reloadFolders)
  const threads = useWorkspace((state) => state.inboxThreads)
  // What was ticked or unticked by hand, for the standing it had then: one that has got work in it since starts over.
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({})
  const [branches, setBranches] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  const items = useMemo(() => groupWorktrees(entries ?? [], folders, threads).flatMap((group) => group.worktrees.map((entry): Item => ({
    entry, group, key: worktreeKey(entry), standing: worktreeStanding(entry, threads), threads: worktreeThreads(entry, threads),
  }))), [entries, folders, threads])
  const choice = (item: Item): string => `${item.standing}\0${item.key}`
  const ticked = (item: Item): boolean => item.standing !== 'busy' && (chosen[choice(item)] ?? item.standing === 'free')
  const going = items.filter(ticked)
  const summary = worktreeDeletion(going.map((item) => item.entry), threads)
  const lost = [
    summary.changes > 0 && plural(summary.changes, 'changed file'),
    branches && summary.unmerged > 0 && plural(summary.unmerged, 'commit'),
  ].filter(Boolean).join(' and ')
  const unsure = branches && !summary.unmergedKnown

  const run = async (): Promise<void> => {
    setAsking(false)
    setBusy(true)
    setErrors([])
    setErrors((await deleteWorktrees(going.map((item) => item.entry), branches)).map((failure) => failure.message))
    setBusy(false)
    onReload()
    void reloadFolders()
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-worktree-tidy">
      <header className="shrink-0 px-5 pb-2 pr-14 pt-5">
        <h2 className="flex items-center gap-1.5 text-[16px] font-semibold tracking-[-0.01em] text-fg">
          Tidy up
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Look again" title="Look again" disabled={reading || busy} onClick={onReload} className="text-fg-subtle">
            <RefreshCw aria-hidden className={cn('h-3 w-3', reading && 'animate-spin motion-reduce:animate-none')} />
          </Button>
        </h2>
        <p className="text-[13px] text-fg-muted">
          {entries === null ? 'Looking for worktrees…' : `The ${plural(entries.length, 'worktree')} MDE made for threads, by whether ${entries.length === 1 ? 'it' : 'they'} can go.`}
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        {error && <p role="alert" className="py-2 text-xs text-danger">{error}</p>}
        {entries !== null && !items.some((item) => item.standing === 'free') && !error && (
          <div data-testid="inbox-worktrees-tidy" className="flex flex-col items-center gap-2 px-5 py-10 text-center text-[13px] text-fg-muted">
            <CircleCheck aria-hidden className="h-6 w-6 text-ok" strokeWidth={1.75} />
            {items.length === 0 ? 'No worktrees. Start a thread in a new worktree to get one.' : 'All tidy. Every worktree left still has something in it.'}
          </div>
        )}
        {SECTIONS.map(({ standing, title, note }) => {
          const rows = items.filter((item) => item.standing === standing)
          if (rows.length === 0) return null
          return (
            <section key={standing} aria-label={title} data-testid={`inbox-tidy-${standing}`}>
              <h3 className="flex items-baseline gap-2 pt-4 text-[13px] font-semibold text-fg">{title}<span className="text-[11.5px] font-normal tabular-nums text-fg-subtle">{rows.length}</span></h3>
              <p className="max-w-[66ch] pb-2 pt-0.5 text-[12px] text-fg-muted">{note}</p>
              <ul className="overflow-hidden rounded-xl border border-line">
                {rows.map((item) => <TidyRow key={item.key} item={item} ticked={ticked(item)} disabled={busy} focused={focus === item.key} onTick={(on) => setChosen({ ...chosen, [choice(item)]: on })} onOpenThread={onOpenThread} />)}
              </ul>
            </section>
          )
        })}
      </div>
      {items.length > 0 && (
        <footer className="flex shrink-0 items-center gap-3 border-t border-line py-3 pl-5 pr-3.5">
          <div className="min-w-0 flex-1">
            <label className="flex w-fit cursor-pointer items-center gap-2 text-[13px] text-fg">
              <input type="checkbox" data-testid="inbox-tidy-branches" className="h-3.5 w-3.5" checked={branches} disabled={busy} onChange={(event) => setBranches(event.target.checked)} />
              Delete the branches too
            </label>
            <p data-testid="inbox-tidy-summary" className={cn('truncate pt-0.5 text-[11.5px]', lost || unsure ? 'text-warn' : 'text-fg-subtle')}>
              {lost ? `Loses ${lost}` : unsure ? 'MDE could not check every branch for commits only it has'
                : summary.threads.length > 0 ? `${plural(summary.threads.length, 'thread')} kept to read, but cannot continue` : 'No thread is affected'}
            </p>
            {errors.length > 0 && (
              <ul role="alert" data-testid="inbox-tidy-error" className="flex max-h-24 flex-col gap-1 overflow-y-auto pt-1 text-xs text-danger">
                {errors.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
          <Button type="button" variant="danger" data-testid="inbox-tidy-delete" disabled={going.length === 0 || busy || reading} onClick={() => { if (lost || unsure) setAsking(true); else void run() }}>
            {busy ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden className="h-3.5 w-3.5" />}
            {going.length > 0 ? `Delete ${plural(going.length, 'worktree')}` : 'Nothing selected'}
          </Button>
        </footer>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent data-testid="inbox-tidy-ask">
          <AlertDialogTitle>Delete {plural(going.length, 'worktree')}?</AlertDialogTitle>
          <AlertDialogDescription>
            {lost ? `${lost} will be lost for good.` : 'MDE could not check every branch, so commits that are nowhere else may be lost.'}
            {summary.threads.length > 0 && ` ${plural(summary.threads.length, 'thread')} ${summary.threads.length === 1 ? 'is' : 'are'} kept to read, but cannot continue.`}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction data-testid="inbox-tidy-confirm" onClick={() => void run()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function TidyRow({ item, ticked, disabled, focused, onTick, onOpenThread }: {
  item: Item
  ticked: boolean
  disabled: boolean
  focused: boolean
  onTick: (on: boolean) => void
  onOpenThread: (id: string) => void
}): JSX.Element {
  const { entry, group, threads, standing } = item
  const branch = entry.branch ?? 'detached HEAD'
  const createdAt = worktreeCreatedAt(entry, threads)
  const running = threads.find(threadBusy)
  const chip = running && inboxStatusChip(running)
  const body = (
    <>
      <span title={group.name} className="flex shrink-0 text-fg-muted">
        {group.project ? <ProjectIcon icon={group.project.icon} name={group.project.name} size="md" /> : <FolderGit2 aria-hidden className="h-4 w-4" />}
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="flex min-w-0 items-baseline gap-2">
          <span data-testid="inbox-worktree-branch" title={entry.root} className="inbox-code-font truncate text-[12.5px] text-fg">{branch}</span>
          <span className="shrink-0 text-[11.5px] text-fg-subtle">{group.name}{createdAt !== undefined && ` · ${shortAge(createdAt)}`}</span>
        </span>
        <span className="block truncate text-[11.5px] text-fg-subtle">{threads.length > 0 ? threads.map(threadDisplayTitle).join(', ') : 'No thread uses it'}</span>
      </span>
      {running && chip
        ? <StatusMark tone={chip.tone} glyph={statusGlyph(running.status)} className="shrink-0">{chip.label}</StatusMark>
        : (standing === 'look' || entry.missing) && <WorktreeFacts entry={entry} />}
    </>
  )
  const row = 'flex min-h-[50px] w-full items-center gap-3 px-3 py-1.5 transition-colors hover:bg-hover'
  return (
    <li data-testid="inbox-tidy-row" data-focused={focused ? '' : undefined} className={cn('[&+li]:border-t [&+li]:border-line', focused && 'bg-accent/10')}>
      {running
        ? <button type="button" title="Open the thread" className={row} onClick={() => onOpenThread(running.id)}>{body}</button>
        : (
          <label className={cn(row, 'cursor-pointer')}>
            <input type="checkbox" data-testid="inbox-tidy-tick" aria-label={`Delete ${branch}`} className="h-3.5 w-3.5 shrink-0" checked={ticked} disabled={disabled} onChange={(event) => onTick(event.target.checked)} />
            {body}
          </label>
        )}
    </li>
  )
}
