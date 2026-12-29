import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type Ref } from 'react'
import {
  ArrowLeft, Box, CalendarClock, Code, Copy, Ellipsis, Folder, FolderOpen, GitBranchPlus, GitGraph, RefreshCw, ShieldCheck, SquarePen,
  SquareTerminal, Trash2, type LucideIcon,
} from 'lucide-react'
import type { InboxFolder, InboxFolderIcon, InboxFolderStatus, InboxThread, InboxWorktreeEntry } from '@shared/types'
import { inboxFolderColorHex } from '@shared/inbox-folder-icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useOpenFolder } from '@/components/OpenFolderMenu'
import { PROJECT_NAME_MAX_LENGTH } from '@/components/inbox/AddInboxFolderDialog'
import { openInInboxTerminal } from '@/components/inbox/InboxChanges'
import { InboxSavedPermissions } from '@/components/inbox/InboxSavedPermissions'
import { CheckoutAction, CheckoutRow, DeleteWorktree, FolderRail, WorktreeFacts, WorktreeRail } from '@/components/inbox/ProjectCheckouts'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { ProjectIconPicker } from '@/components/inbox/ProjectIconPicker'
import { inboxFileRoot, inboxThreadsInProject, sameInboxTarget, shortAge } from '@/lib/inbox'
import { goToThread, newThread, newThreadInWorktree, showGitGraph } from '@/lib/inbox-navigation'
import { folderThreads, plural, worktreeCreatedAt, worktreeKey, worktreeStanding, worktreeThreads } from '@/lib/inbox-worktrees'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxAutomations } from '@/store/inbox-automations'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxSavedPermissions } from '@/store/inbox-saved-permissions'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useWorkspace } from '@/store/workspace'

const FOLDER_ROW = 'folder'

/** Where a project is: its folder, and the WSL distro it is in. */
export function placeOf(folder: InboxFolder): string {
  return `${folder.directory}${folder.target.kind === 'wsl' ? ` · ${folder.target.distro}` : ''}`
}

/** The project's name, changed where it stands: leaving the field or Enter keeps it, Escape puts the old one back. */
function ProjectName({ folder }: { folder: InboxFolder }): JSX.Element {
  const updateFolder = useInboxChat((state) => state.updateFolder)
  const [draft, setDraft] = useState<string | null>(null)
  const now = useRef({ draft, name: folder.name })
  now.current = { draft, name: folder.name }

  const keep = (): void => {
    const name = now.current.draft?.trim()
    now.current.draft = null
    if (!name || name === now.current.name) return
    updateFolder({ id: folder.id, name }).catch((reason: unknown) =>
      notifyActionError({ label: 'Not renamed', title: ipcErrorMessage(reason, 'Could not rename the project.') }))
  }
  // The dialog can close with the field still being typed in, which then never loses the keyboard.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => keep(), [])

  return (
    <input
      id="inbox-project-name"
      aria-label="Project name"
      data-testid="inbox-project-name-field"
      data-own-escape
      title="Rename"
      spellCheck={false}
      maxLength={PROJECT_NAME_MAX_LENGTH}
      value={draft ?? folder.name}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { keep(); setDraft(null) }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          now.current.draft = null
          setDraft(null)
        }
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
      }}
      className="-ml-1.5 h-7 w-full max-w-md truncate rounded-md bg-transparent px-1.5 text-[17px] font-semibold tracking-[-0.01em] text-fg outline-none transition-colors hover:bg-hover focus:bg-bg focus:ring-2 focus:ring-accent/70"
    />
  )
}

/** The project's picture, which opens the picker under it. Each choice shows everywhere at once. */
function ProjectPicture({ folder, open, onOpenChange }: { folder: InboxFolder; open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  const updateFolder = useInboxChat((state) => state.updateFolder)
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onOpenChange)
  close.current = onOpenChange
  useEffect(() => {
    if (!open) return undefined
    const outside = (event: PointerEvent): void => { if (!box.current?.contains(event.target as Node)) close.current(false) }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])
  // Closed from the keyboard inside it, the button that opened it has the keyboard again.
  const button = useRef<HTMLButtonElement>(null)
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open && (document.activeElement === document.body || document.activeElement?.getAttribute('role') === 'dialog')) button.current?.focus()
    was.current = open
  }, [open])
  const change = (icon: InboxFolderIcon | undefined): void => {
    updateFolder({ id: folder.id, icon: icon ?? null }).catch((reason: unknown) =>
      notifyActionError({ label: 'Not changed', title: ipcErrorMessage(reason, 'Could not change the icon.') }))
  }
  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-label="Change the icon"
        title="Change the icon"
        aria-expanded={open}
        data-testid="inbox-project-icon-button"
        onClick={() => onOpenChange(!open)}
        className={cn('flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-panel text-fg-muted transition-colors hover:border-line-strong hover:bg-hover', open && 'border-line-strong bg-hover')}
      >
        <ProjectIcon icon={folder.icon} name={folder.name} size="lg" />
      </button>
      {open && (
        <div role="group" aria-label="Project icon" data-testid="inbox-project-icon-panel" className="absolute left-0 top-[calc(100%+6px)] z-20 max-h-[24rem] w-[25rem] overflow-y-auto rounded-xl border border-line-strong bg-elevated p-3 shadow-xl shadow-shade/30">
          <ProjectIconPicker value={folder.icon} name={folder.name} onChange={change} />
        </div>
      )}
    </div>
  )
}

/** What the project's folder has in it now; null while it is read. */
function useFolderStatus(folderId: string, turn: number): InboxFolderStatus | null {
  const [status, setStatus] = useState<InboxFolderStatus | null>(null)
  useEffect(() => {
    let current = true
    Promise.resolve()
      .then(() => window.api.inbox.folderStatus({ folderId }))
      .catch(() => ({ repository: false, branch: null, changes: null }))
      .then((value) => { if (current) setStatus(value) })
    return () => { current = false }
  }, [folderId, turn])
  return status
}

function Tile({ icon: Icon, title, detail, testId, buttonRef, onClick }: { icon: LucideIcon; title: string; detail: string; testId: string; buttonRef?: Ref<HTMLButtonElement>; onClick: () => void }): JSX.Element {
  return (
    <button ref={buttonRef} type="button" data-testid={testId} onClick={onClick} className="flex min-w-0 items-center gap-3 rounded-[10px] border border-line px-3 py-2.5 text-left transition-colors hover:bg-hover">
      <Icon aria-hidden className="h-4 w-4 shrink-0 text-fg-muted" strokeWidth={1.75} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] text-fg">{title}</span>
        <span className="block truncate text-[11.5px] text-fg-subtle">{detail}</span>
      </span>
    </button>
  )
}

/**
 * A project's page: its name and picture, changed in place; starting a thread; its folder and the worktrees cut from
 * it, with what is in each; and what else belongs to it.
 */
export function ProjectPage({ folder, worktrees, reading, error, focus, escape, onReload, onLeave, onTidy, onRemove }: {
  folder: InboxFolder
  /** The worktrees cut from it, newest first; null until they are known. */
  worktrees: InboxWorktreeEntry[] | null
  reading: boolean
  error: string | null
  /** The worktree to open and bring into view, by `worktreeKey`. */
  focus?: string
  /** What Escape closes on the page before it closes the dialog; true when there was something. */
  escape: MutableRefObject<(() => boolean) | null>
  onReload: () => void
  /** Closes the dialog and does something outside of it. */
  onLeave: (run: () => void | Promise<unknown>) => void
  onTidy: () => void
  onRemove: () => void
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const reloadFolders = useInboxChat((state) => state.reloadFolders)
  const threads = useWorkspace((state) => state.inboxThreads)
  const automations = useInboxAutomations((state) => state.automations)
  const approvals = useInboxSavedPermissions((state) => state.entries[folder.id])
  const [turn, setTurn] = useState(0)
  const status = useFolderStatus(folder.id, turn)
  const [openKey, setOpenKey] = useState<string | null>(focus ?? null)
  const [asking, setAsking] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [showApprovals, setShowApprovals] = useState(false)
  // Back from the approvals, their tile has the keyboard again.
  const allowedTile = useRef<HTMLButtonElement>(null)
  const closeApprovals = useCallback(() => {
    setShowApprovals(false)
    requestAnimationFrame(() => allowedTile.current?.focus())
  }, [])
  useEffect(() => { if (focus) setOpenKey(focus) }, [focus])
  useEffect(() => useInboxSavedPermissions.getState().watch(folder.id), [folder.id])
  useEffect(() => {
    escape.current = () => {
      if (picking) setPicking(false)
      else if (asking) setAsking(null)
      else if (showApprovals) closeApprovals()
      else return false
      return true
    }
    return () => { escape.current = null }
  }, [escape, picking, asking, showApprovals, closeApprovals])

  const { kind } = folder.target
  const opener = useOpenFolder(folder.id, kind === 'sandbox' ? 'native' : kind, kind === 'wsl' ? folder.target.distro : undefined)
  const own = useMemo(() => folderThreads(folder, threads), [folder, threads])
  const every = useMemo(() => inboxThreadsInProject(threads, folder, folders), [threads, folder, folders])
  const sandboxed = every.filter((thread) => thread.target.kind === 'sandbox' && !thread.archived).length
  const mine = automations.filter((item) => item.folderId === folder.id)
  const on = mine.filter((item) => item.enabled).length
  const list = worktrees ?? []
  const free = list.filter((entry) => worktreeStanding(entry, threads) === 'free').length
  // Without Git there is no branch to draw, unless worktrees say there was.
  const lined = status === null || status.repository || list.length > 0
  const toggle = (key: string): void => {
    setAsking(null)
    setOpenKey((current) => (current === key ? null : key))
  }
  const openThread = (id: string): void => onLeave(() => goToThread(id))
  const graphThread = (candidates: InboxThread[]): InboxThread | undefined => candidates.find((thread) => thread.worktreeRemovedAt === undefined)
  const ownGraph = status?.repository ? graphThread(own) : undefined
  const allowed = approvals?.permissions.length ?? 0

  if (showApprovals) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-project-approvals">
        <div className="shrink-0 px-5 pb-3 pt-4">
          <Button type="button" variant="ghost" size="sm" autoFocus className="-ml-2 mb-1" onClick={closeApprovals}>
            <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
            {folder.name}
          </Button>
          <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-fg">Always allowed</h2>
        </div>
        <div className="flex min-h-0 flex-1 flex-col px-2">
          <InboxSavedPermissions thread={folder} />
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-project-page">
      <header className="relative z-10 shrink-0 border-b border-line px-5 pb-4 pt-5">
        <div className="flex items-center gap-3.5 pr-9">
          <ProjectPicture folder={folder} open={picking} onOpenChange={setPicking} />
          <div className="min-w-0 flex-1">
            <ProjectName folder={folder} />
            <p data-testid="inbox-project-place" className="truncate text-[11.5px] text-fg-subtle" title={placeOf(folder)}>
              {placeOf(folder)}{every.length > 0 && ` · ${plural(every.length, 'thread')}`}
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button type="button" data-testid="inbox-project-new-thread" onClick={() => onLeave(() => newThread(folder.id))}>
            <SquarePen aria-hidden className="h-3.5 w-3.5" />
            New thread
          </Button>
          {status?.repository && (
            <Button type="button" variant="secondary" data-testid="inbox-project-new-worktree" onClick={() => onLeave(() => newThreadInWorktree(folder.id))}>
              <GitBranchPlus aria-hidden className="h-3.5 w-3.5" />
              In a new worktree
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={opener.reveal}>
            <FolderOpen aria-hidden className="h-3.5 w-3.5" />
            <span className="max-[820px]:sr-only">Open folder</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="More" title="More" data-testid="inbox-project-more" className="h-8 w-8">
                <Ellipsis aria-hidden className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {opener.canOpenInVsCode && <DropdownMenuItem onSelect={opener.openInVsCode}><Code />Open in VS Code</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => onLeave(() => openInInboxTerminal({ sessionId: folder.id, path: '' }, inboxFileRoot(folder)))}><SquareTerminal />Open in Terminal</DropdownMenuItem>
              {ownGraph && <DropdownMenuItem onSelect={() => onLeave(() => showGitGraph(ownGraph.id))}><GitGraph />Show the Git graph</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => {
                navigator.clipboard.writeText(folder.directory).catch(() => notifyActionError({ label: 'Not copied', title: 'Could not copy the path.' }))
              }}><Copy />Copy the path</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive data-testid="inbox-project-remove-button" onSelect={onRemove}><Trash2 />Remove from the Inbox…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <div className="flex h-12 items-center gap-1.5 pt-1">
          <h3 className="text-[13px] font-semibold text-fg">{lined ? 'Folder and worktrees' : 'Folder'}</h3>
          <Button
            type="button" variant="ghost" size="icon-sm" aria-label="Look again" title="Look again" disabled={reading}
            onClick={() => { setTurn((value) => value + 1); onReload() }}
            className="text-fg-subtle"
          >
            <RefreshCw aria-hidden className={cn('h-3 w-3', reading && 'animate-spin motion-reduce:animate-none')} />
          </Button>
        </div>
        {error && <p role="alert" className="mb-2 text-xs text-danger">{error}</p>}
        <ul data-testid="inbox-worktree-list" className="isolate">
          <CheckoutRow
            testId="inbox-project-folder"
            rail={lined
              ? <FolderRail color={folder.icon?.kind === 'emoji' ? undefined : inboxFolderColorHex(folder.icon?.color)} />
              : <span className="flex w-11 shrink-0 justify-center text-fg-muted"><Folder aria-hidden className="h-4 w-4" strokeWidth={1.75} /></span>}
            line={list.length > 0 ? 'starts' : 'none'}
            branch={status === null ? '…' : status.branch ?? (status.repository ? 'detached HEAD' : folder.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? folder.directory)}
            note="project folder"
            threads={own}
            state={status?.repository && status.changes !== null && (
              <span data-testid="inbox-project-changes" className={cn('text-[11.5px] tabular-nums', status.changes > 0 ? 'text-warn' : 'text-fg-muted')}>
                {status.changes > 0 ? plural(status.changes, 'changed file') : 'No changes'}
              </span>
            )}
            open={openKey === FOLDER_ROW}
            onToggle={() => toggle(FOLDER_ROW)}
            onOpenThread={openThread}
            actions={(
              <>
                <CheckoutAction icon={SquarePen} label="New thread here" onClick={() => onLeave(() => newThread(folder.id))} />
                {ownGraph && <CheckoutAction icon={GitGraph} label="Show the Git graph" onClick={() => onLeave(() => showGitGraph(ownGraph.id))} />}
                <CheckoutAction icon={FolderOpen} label="Open folder" onClick={opener.reveal} />
              </>
            )}
          />
          {list.map((entry, index) => {
            const key = worktreeKey(entry)
            const inside = worktreeThreads(entry, threads).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
            const createdAt = worktreeCreatedAt(entry, inside)
            const place = folders.find((item) => item.worktree?.root === entry.root && sameInboxTarget(item.target, entry.target))
            const reveal = place?.id ?? inside[0]?.id
            const graph = graphThread(inside)
            return (
              <CheckoutRow
                key={key}
                testId="inbox-worktree-row"
                rail={<WorktreeRail entry={entry} standing={worktreeStanding(entry, threads)} />}
                line={index < list.length - 1 ? 'passes' : 'none'}
                branch={entry.branch ?? 'detached HEAD'}
                note={createdAt === undefined ? '' : shortAge(createdAt)}
                threads={inside}
                state={<WorktreeFacts entry={entry} />}
                open={openKey === key}
                focused={focus === key}
                onToggle={() => toggle(key)}
                onOpenThread={openThread}
                detail={<>{entry.base && <>Cut from <span className="inbox-code-font">{entry.base}</span> · </>}{entry.root}</>}
                ask={asking === key && (
                  <DeleteWorktree
                    entry={entry}
                    threads={threads}
                    onCancel={() => setAsking(null)}
                    onOpenThread={openThread}
                    onDeleted={(gone) => {
                      if (gone) setAsking(null)
                      onReload()
                      void reloadFolders()
                    }}
                  />
                )}
                actions={(
                  <>
                    {!entry.missing && place && <CheckoutAction icon={SquarePen} label="New thread here" onClick={() => onLeave(() => newThread(place.id))} />}
                    {!entry.missing && graph && <CheckoutAction icon={GitGraph} label="Show the Git graph" onClick={() => onLeave(() => showGitGraph(graph.id))} />}
                    {!entry.missing && reveal && <CheckoutAction icon={FolderOpen} label="Open folder" onClick={() => void window.api.paths.revealInbox(reveal)} />}
                    <CheckoutAction icon={Trash2} label="Delete worktree…" danger testId="inbox-worktree-delete" onClick={() => setAsking(key)} />
                  </>
                )}
              />
            )
          })}
        </ul>
        {worktrees === null && !error && <p role="status" className="pl-[84px] pt-1 text-[11.5px] text-fg-subtle">Looking for worktrees…</p>}
        {worktrees?.length === 0 && status?.repository && (
          <p className="max-w-[60ch] pt-1.5 text-[12px] text-fg-subtle">No worktrees. Start a thread in one to work on something else without touching this folder.</p>
        )}
        {free > 0 && (
          <div className="mt-3 flex items-center gap-3 rounded-[10px] bg-ok/10 py-1.5 pl-3.5 pr-1.5 text-[13px] text-fg">
            <span className="min-w-0 flex-1">{free === 1 ? '1 worktree has nothing left to lose.' : `${free} worktrees have nothing left to lose.`}</span>
            <Button type="button" variant="ghost" size="sm" data-testid="inbox-project-tidy" className="text-fg" onClick={onTidy}>Tidy up</Button>
          </div>
        )}
        <h3 className="pb-2 pt-5 text-[13px] font-semibold text-fg">Also in this project</h3>
        <div className="grid grid-cols-2 gap-2">
          <Tile
            icon={CalendarClock} title="Automations" testId="inbox-project-automations"
            detail={mine.length === 0 ? 'None yet' : on === mine.length ? `${on} on` : `${on} of ${mine.length} on`}
            onClick={() => onLeave(() => useInboxAutomations.getState().openManager(mine.length === 1 ? mine[0]!.id : undefined))}
          />
          <Tile
            icon={ShieldCheck} title="Always allowed" testId="inbox-project-allowed" buttonRef={allowedTile}
            detail={!approvals?.loaded ? 'Reading…' : approvals.error ? 'Could not be read' : allowed > 0 ? plural(allowed, 'saved approval') : 'Nothing saved'}
            onClick={() => setShowApprovals(true)}
          />
          {sandboxed > 0 && (
            <Tile icon={Box} title="Sandboxes" testId="inbox-project-sandboxes" detail={plural(sandboxed, 'thread')} onClick={() => onLeave(() => useSandboxOverview.getState().show())} />
          )}
        </div>
      </div>
    </div>
  )
}
