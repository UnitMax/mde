import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { FolderPlus, GitBranch, Search, Sparkles, X } from 'lucide-react'
import type { InboxFolder, InboxThread, InboxWorktreeEntry } from '@shared/types'
import { foldCase } from '@shared/text-search'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AddProjectForm } from '@/components/inbox/AddInboxFolderDialog'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { placeOf, ProjectPage } from '@/components/inbox/ProjectPage'
import { WorktreeTidy } from '@/components/inbox/WorktreeTidy'
import { inboxProjects, inboxThreadFolder } from '@/lib/inbox'
import { goToThread } from '@/lib/inbox-navigation'
import { groupWorktrees, threadBusy, worktreeKey, worktreeStanding } from '@/lib/inbox-worktrees'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { isShortcut } from '@/store/shortcuts'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'

/** The page the dialog opens on: a worktree (by `worktreeKey`), a project, or, with neither, the project being worked in. */
export interface ProjectsDialogStart {
  projectId?: string
  worktree?: string
}

type View = { kind: 'project'; id: string; focus?: string } | { kind: 'tidy'; focus?: string } | { kind: 'add' }

const byName = (folders: readonly InboxFolder[]): InboxFolder[] => inboxProjects(folders).sort((a, b) => a.name.localeCompare(b.name))

/** The project of the open thread, or the one the thread list is narrowed to, or the one a new thread would start in. */
function currentProject(): View | null {
  const { inboxThreads, selectedInboxThreadId } = useWorkspace.getState()
  const { folders, composer } = useInboxChat.getState()
  const projects = byName(folders)
  const thread = inboxThreads.find((item) => item.id === selectedInboxThreadId)
  const composing = folders.find((item) => item.id === composer.folderId)
  const candidates = [
    thread && inboxThreadFolder(thread, folders)?.id,
    useInboxView.getState().projectFilter,
    composing && (composing.worktree ? inboxThreadFolder({ folderId: composing.id, worktree: composing.worktree, target: composing.target }, folders)?.id : composing.id),
  ]
  const id = candidates.find((candidate) => candidate && projects.some((project) => project.id === candidate)) ?? projects[0]?.id
  return id ? { kind: 'project', id } : null
}

/** The worktrees MDE made, read when the dialog opens and again on request; of two readings the later one counts. */
function useWorktrees(open: boolean): { entries: InboxWorktreeEntry[] | null; reading: boolean; error: string | null; reload: () => void } {
  const [entries, setEntries] = useState<InboxWorktreeEntry[] | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const turn = useRef(0)
  const reload = useCallback(() => {
    const mine = ++turn.current
    setReading(true)
    setError(null)
    Promise.resolve()
      .then(() => window.api.inbox.worktrees())
      .then(
        (next) => { if (mine === turn.current) setEntries(next) },
        (reason: unknown) => { if (mine === turn.current) setError(ipcErrorMessage(reason, 'Could not list the worktrees.')) },
      )
      .finally(() => { if (mine === turn.current) setReading(false) })
  }, [])
  useEffect(() => {
    if (open) reload()
    // Closed, an answer still on its way is for nobody.
    return () => { turn.current++ }
  }, [open, reload])
  return { entries, reading, error, reload }
}

const NAV = 'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors'

function NavRow({ current = false, icon, label, end, testId, title, onClick }: {
  current?: boolean
  icon: ReactNode
  label: string
  end?: ReactNode
  testId: string
  title?: string
  onClick: () => void
}): JSX.Element {
  return (
    <button type="button" data-nav data-testid={testId} aria-current={current ? 'page' : undefined} title={title} onClick={onClick} className={cn(NAV, current ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg')}>
      {icon}
      <span data-testid={`${testId}-name`} className="min-w-0 flex-1 truncate">{label}</span>
      {end}
    </button>
  )
}

/**
 * The projects: a page for each, with its folder and the worktrees cut from it, and one page to tidy up the worktrees
 * of all of them. Laid out like Settings, with the pages in a list on the left.
 */
export function InboxProjectsDialog({
  open,
  onOpenChange,
  start,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  start?: ProjectsDialogStart
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const removeFolder = useInboxChat((state) => state.removeFolder)
  const threads = useWorkspace((state) => state.inboxThreads)
  const { entries, reading, error, reload } = useWorktrees(open)
  const [view, setView] = useState<View | null>(null)
  const [search, setSearch] = useState('')
  const [removing, setRemoving] = useState<InboxFolder | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const escape = useRef<(() => boolean) | null>(null)
  const leaving = useRef(false)

  // By name, so a project keeps its place while it is used; the chooser on the new-thread page is by use.
  const projects = useMemo(() => byName(folders), [folders])
  const groups = useMemo(() => (entries ? groupWorktrees(entries, folders, threads) : null), [entries, folders, threads])
  const free = useMemo(() => (entries ?? []).filter((entry) => worktreeStanding(entry, threads) === 'free').length, [entries, threads])
  const busy = useMemo(() => new Set(threads.filter(threadBusy).map((thread: InboxThread) => inboxThreadFolder(thread, folders)?.id)), [threads, folders])

  // Opened, it starts where it was asked to; closed, it forgets where it was.
  const startProject = start?.projectId
  const startWorktree = start?.worktree
  useLayoutEffect(() => {
    if (!open) {
      setView(null)
      setSearch('')
      setRemoving(null)
      setRemoveError(null)
      return
    }
    leaving.current = false
    // A worktree whose project was removed from the Inbox has no page of its own to be on.
    if (startWorktree && !startProject) setView({ kind: 'tidy', focus: startWorktree })
    else if (startProject) setView({ kind: 'project', id: startProject, ...(startWorktree ? { focus: startWorktree } : {}) })
    else setView(currentProject())
  }, [open, startProject, startWorktree])

  // A project that is no longer there leaves the first one that is.
  const shown: View | null = view?.kind === 'project' && !projects.some((project) => project.id === view.id)
    ? (projects[0] ? { kind: 'project', id: projects[0].id } : null)
    : view
  const project = shown?.kind === 'project' ? projects.find((item) => item.id === shown.id) : undefined

  const query = foldCase(search.trim())
  const results = projects.flatMap((item) => {
    const branches = query ? (groups?.find((group) => group.project?.id === item.id)?.worktrees ?? []).filter((entry) => foldCase(entry.branch ?? '').includes(query)) : []
    return !query || foldCase(`${item.name}\n${item.directory}`).includes(query) || branches.length > 0 ? [{ project: item, branches }] : []
  })

  const leave = (run: () => void | Promise<unknown>): void => {
    leaving.current = true
    onOpenChange(false)
    const failed = (reason: unknown): void => notifyActionError({ label: 'Not done', title: ipcErrorMessage(reason, 'That did not work.') })
    try {
      void Promise.resolve(run()).catch(failed)
    } catch (reason) {
      failed(reason)
    }
  }

  const onNavKey = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && !(event.key === 'Enter' && event.target === searchRef.current)) return
    const rows = Array.from(navRef.current?.querySelectorAll<HTMLElement>('[data-nav]') ?? [])
    if (event.key === 'Enter') {
      if (query && results.length > 0) rows[0]?.click()
      return
    }
    event.preventDefault()
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const next = at + (event.key === 'ArrowDown' ? 1 : -1)
    if (next < 0) searchRef.current?.focus()
    else rows[Math.min(next, rows.length - 1)]?.focus()
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="inbox-projects"
          className="flex h-[min(42rem,var(--dialog-room))] w-[calc(100vw-3rem)] max-w-[60rem] overflow-hidden rounded-2xl border-line p-0"
          onEscapeKeyDown={(event) => {
            // Escape first closes what is open on the page, then clears the search; the next one closes the dialog.
            if (document.activeElement?.hasAttribute('data-own-escape') || escape.current?.()) event.preventDefault()
            else if (search) {
              event.preventDefault()
              setSearch('')
            }
          }}
          // What was chosen decides who has the keyboard next.
          onCloseAutoFocus={(event) => { if (leaving.current) event.preventDefault() }}
          onKeyDown={(event) => {
            if (!isShortcut(event.nativeEvent, 'find')) return
            event.preventDefault()
            searchRef.current?.focus()
            searchRef.current?.select()
          }}
        >
          <DialogTitle className="sr-only">Projects</DialogTitle>
          <DialogDescription className="sr-only">The folders OpenCode works in, and the worktrees MDE made from them.</DialogDescription>
          <nav ref={navRef} aria-label="Projects" onKeyDown={onNavKey} className="flex w-56 shrink-0 flex-col border-r border-line bg-panel p-3">
            <label className="relative mb-1 block">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Project or branch"
                aria-label="Find a project or branch"
                data-testid="inbox-projects-search"
                className="h-8 w-full rounded-lg border border-line bg-elevated pl-8 pr-7 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent/60 [&::-webkit-search-cancel-button]:hidden"
              />
              {search && (
                <button type="button" aria-label="Clear search" onClick={() => { setSearch(''); searchRef.current?.focus() }} className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:text-fg">
                  <X aria-hidden className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
            <div className="px-2.5 pb-1.5 pt-3 text-[11px] font-medium text-fg-subtle">Projects</div>
            <div data-testid="inbox-project-list" className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-1">
              {results.map(({ project: item, branches }) => {
                const count = groups?.find((group) => group.project?.id === item.id)?.worktrees.length ?? 0
                return (
                  <div key={item.id} className="contents">
                    <NavRow
                      testId="inbox-project-row"
                      current={project?.id === item.id}
                      icon={<ProjectIcon icon={item.icon} name={item.name} size="md" />}
                      label={item.name}
                      title={placeOf(item)}
                      onClick={() => setView({ kind: 'project', id: item.id })}
                      end={(
                        <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums text-fg-subtle">
                          {busy.has(item.id) && <span role="img" aria-label="An agent is at work" title="An agent is at work" className="h-1.5 w-1.5 rounded-full bg-accent" />}
                          {count > 0 && <span title={count === 1 ? '1 worktree' : `${count} worktrees`}>{count}</span>}
                        </span>
                      )}
                    />
                    {branches.map((entry) => (
                      <NavRow
                        key={worktreeKey(entry)}
                        testId="inbox-project-branch"
                        icon={<GitBranch aria-hidden className="ml-4 h-3.5 w-3.5 shrink-0" />}
                        label={entry.branch ?? ''}
                        title={entry.root}
                        onClick={() => setView({ kind: 'project', id: item.id, focus: worktreeKey(entry) })}
                      />
                    ))}
                  </div>
                )
              })}
              {query && results.length === 0 && <p role="status" className="px-2.5 py-1.5 text-[12px] text-fg-subtle">Nothing by that name.</p>}
              <NavRow testId="inbox-project-add" current={shown?.kind === 'add'} icon={<FolderPlus aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />} label="Add project" onClick={() => setView({ kind: 'add' })} />
            </div>
            <NavRow
              testId="inbox-projects-tidy"
              current={shown?.kind === 'tidy'}
              icon={<Sparkles aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />}
              label="Tidy up"
              title={free === 0 ? undefined : `${free === 1 ? '1 worktree has' : `${free} worktrees have`} nothing left to lose`}
              onClick={() => { setView({ kind: 'tidy' }); reload() }}
              end={free > 0 && <span className="text-[11.5px] tabular-nums text-ok">{free}</span>}
            />
          </nav>
          {project && shown?.kind === 'project' && (
            <ProjectPage
              key={project.id}
              folder={project}
              worktrees={groups && (groups.find((group) => group.project?.id === project.id)?.worktrees ?? [])}
              reading={reading}
              error={error}
              focus={shown.focus}
              escape={escape}
              onReload={reload}
              onLeave={leave}
              onTidy={() => { setView({ kind: 'tidy' }); reload() }}
              onRemove={() => { setRemoveError(null); setRemoving(project) }}
            />
          )}
          {shown?.kind === 'tidy' && (
            <WorktreeTidy entries={entries} reading={reading} error={error} focus={shown.focus} onReload={reload} onOpenThread={(id) => leave(() => goToThread(id))} />
          )}
          {shown?.kind === 'add' && (
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-5 pt-5">
              <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-fg">Add a project</h2>
              <p className="pb-4 pt-0.5 text-[13px] text-fg-muted">New threads start OpenCode in this folder.</p>
              <div className="max-w-md">
                <AddProjectForm
                  onAdded={(folder) => setView({ kind: 'project', id: folder.id })}
                  onClose={() => setView((current) => (current?.kind === 'add' ? currentProject() : current))}
                />
              </div>
            </div>
          )}
          {shown === null && projects.length === 0 && (
            <div data-testid="inbox-projects-empty" className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-fg-muted">
              No projects yet. Add a folder for OpenCode to work in.
              <Button type="button" onClick={() => setView({ kind: 'add' })}>
                <FolderPlus aria-hidden className="h-3.5 w-3.5" />
                Add a folder
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={removing !== null} onOpenChange={(next) => { if (!next && !removeBusy) setRemoving(null) }}>
        <AlertDialogContent>
          <AlertDialogTitle>Remove “{removing?.name}” from the Inbox?</AlertDialogTitle>
          <AlertDialogDescription>
            The project leaves the list and the new-thread chooser. Its threads stay in the Inbox, and the folder on
            disk is not touched. Add the folder again any time.
          </AlertDialogDescription>
          {removeError && <p role="alert" className="mt-3 text-xs text-danger">{removeError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="inbox-project-remove-confirm"
              disabled={removeBusy}
              onClick={(event) => {
                // Stay open until the project is gone, so a failure can be shown and tried again.
                event.preventDefault()
                if (!removing) return
                setRemoveBusy(true)
                setRemoveError(null)
                removeFolder(removing.id)
                  .then(() => setRemoving(null))
                  .catch((reason) => setRemoveError(ipcErrorMessage(reason, 'Could not remove the project.')))
                  .finally(() => setRemoveBusy(false))
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
