import { explorerCache } from '@/lib/file-tree-cache'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ArrowLeft, FileDiff, FolderX, GitBranch, GitGraph, LoaderCircle, PinOff, RefreshCw } from 'lucide-react'
import type { DirectoryContext, InboxThread } from '@shared/types'
import { FileTreePanel } from '@/components/FileTreePanel'
import { ChangeCounts, ChangeDiffBody, DiffPanel, FileList, Kbd, panelButton, StatusMark } from './git-ui'
import { TerminalPlaceItems, TerminalSidebarHeader } from './TerminalHeader'
import { TerminalSoloHeaderContext } from '@/components/terminal-solo-header'
import { SIDEBAR_SAYS, SidebarSheet, SidebarTool, SidebarTools } from '@/components/ui/sidebar-sheet'
import { countThreadImages } from '@/lib/chat-images'
import { subagentTally } from '@/lib/subagent-list'
import { useInboxChat } from '@/store/inbox-chat'
import { focusInboxTerminalWhenShown, InboxTerminal } from './InboxTerminal'
import { terminalIsWide, useTerminalPlace } from '@/store/terminal-place'
import { inboxTerminalTabName, useInboxTerminal } from '@/store/inbox-terminal'
import type { FilesListRequest } from '@shared/ipc'
import { InboxSidebarFrame } from './InboxSidebarFrame'
import { TodoPanel } from '@/components/todo/TodoPanel'
import { InboxSubagents } from './InboxSubagents'
import { InboxImages } from './InboxImages'
import { InboxToolCalls } from './InboxToolCalls'
import { useInboxBrowser } from '@/store/inbox-browser'
import { InboxBrowser } from './InboxBrowser'
import { useInboxSavedPermissions } from '@/store/inbox-saved-permissions'
import { InboxNeedsYou } from './InboxNeedsYou'
import { InboxActivityBar, SIDEBAR_TAB_LABELS, tabsFor, type SidebarTab } from './InboxActivityBar'
import { InboxSideChat } from './InboxSideChat'
import { useInboxView, type InboxPinnableView } from '@/store/inbox-view'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'
import { cn } from '@/lib/utils'
import { useInboxChanges, inboxChangesKey, type ChangesState } from '@/store/inbox-changes'
import { useWorkspace } from '@/store/workspace'
import { codeViewerFontFamily, getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { useShortcutLabel } from '@/store/shortcuts'

export { ChangeCounts, ChangeDiffBody, StatusMark }

export const GIT_CHANGES_NOTE = 'Uncommitted changes against HEAD, including staged, unstaged, and untracked files.'

/** The popover lists this many files; a checkout with more says how many it left out. */
export const CHANGES_LIST_LIMIT = 200
/** Rest on the chip this long before the list opens, and leave it this long before it closes. */
const OPEN_DELAY_MS = 180
const CLOSE_DELAY_MS = 140
const POPOVER_GAP = 10
const POPOVER_MARGIN = 12

function fileCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}


function ListMessage({ children, role }: { children: string; role?: 'status' }): JSX.Element {
  return (
    <p role={role} className="flex items-center gap-2 px-3 py-4 text-[12px] text-fg-muted">
      {role === 'status' && <LoaderCircle className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" aria-hidden />}
      {children}
    </p>
  )
}

/**
 * The changes in a thread's checkout, the same wherever they are shown (the header's peek, the pinned sidebar panel,
 * the thread list's popover), and built of the Git graph's parts: the branch with the totals, the files as the graph's
 * panel lists them (Up and Down choose one, Enter or Right, or a click, reviews its diff), and at the foot what they
 * are compared with, Refresh, and the Git graph, which opens on these same uncommitted changes.
 */
export function ChangesView({ threadId, state, fill = false, autoFocus = false, graphTestId = 'inbox-git-graph-button', unpin, onLeave }: {
  threadId: string
  state: ChangesState | undefined
  /** Take the height given, instead of a list of at most about 22rem. */
  fill?: boolean
  /** The keys go to the list as soon as it is shown (a popover opened from the keyboard). */
  autoFocus?: boolean
  graphTestId?: string
  /** Pinned in the sidebar, the button that unpins it: the line at the top is then the view's row of tools. */
  unpin?: ReactNode
  /** What shows the view closes when a diff or the graph is opened (a peek, a popover). */
  onLeave?: () => void
}): JSX.Element {
  const graphKey = useShortcutLabel('git-graph')
  const selectedPath = useInboxChanges((s) => s.selectedPath)
  const graphOpen = useInboxChanges((s) => s.graphThreadId === threadId)
  const listRef = useRef<HTMLDivElement>(null)
  const reviewed = selectedPath?.threadId === threadId ? selectedPath.path : null
  const [active, setActive] = useState<string | null>(reviewed)
  useEffect(() => { if (reviewed) setActive(reviewed) }, [reviewed])
  const value = state?.value
  const available = value?.available ? value : undefined
  const files = available?.files
  useEffect(() => {
    if (autoFocus && files?.length) listRef.current?.focus()
  }, [autoFocus, Boolean(files?.length)])
  const shown = files?.slice(0, CHANGES_LIST_LIMIT)
  const hidden = files && shown ? files.length - shown.length : 0
  const open = (path: string): void => {
    onLeave?.()
    useInboxChanges.getState().openFile(threadId, path)
  }
  let list: JSX.Element
  if (!state || (!value && !state.error)) list = <ListMessage role="status">Loading changes…</ListMessage>
  else if (!value) list = <></>
  else if (!value.available) list = <ListMessage>{value.reason ?? 'Git changes are not available here.'}</ListMessage>
  else if (value.fileCount === 0) list = <ListMessage>No uncommitted changes.</ListMessage>
  else if (!shown) list = <ListMessage role="status">Loading changes…</ListMessage>
  else {
    list = (
      <>
        <FileList
          files={shown}
          active={active}
          testId="inbox-changes-list"
          itemTestId="inbox-changes-file"
          listRef={listRef}
          onActive={(path) => {
            setActive(path)
            // While this thread's review is open, the list is what steps through it (the review then has no list of
            // its own beside the sidebar's): the diff follows the choice, and the keys stay here.
            if (reviewed !== null) useInboxChanges.getState().openFile(threadId, path)
          }}
          onOpen={open}
        />
        {hidden > 0 && <p className="px-1 py-1.5 text-[11px] text-fg-subtle">and {fileCountLabel(hidden)} more not shown</p>}
      </>
    )
  }
  const head = (
    <>
      <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 truncate font-medium text-fg" title={available?.branch ?? undefined}>
        {available ? available.branch ?? 'Detached HEAD' : 'Git changes'}
      </span>
      {available && available.fileCount > 0 && (
        <>
          {/* In the sidebar the activity bar counts the files. */}
          {!unpin && <span className="shrink-0 text-fg-subtle">· {fileCountLabel(available.fileCount)}</span>}
          <span className={cn('inbox-code-font shrink-0 text-[11.5px]', !unpin && 'ml-auto')}><ChangeCounts additions={available.additions} deletions={available.deletions} /></span>
        </>
      )}
    </>
  )
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-changes-view">
      {unpin
        ? <SidebarTools className="mb-2 gap-2">{head}<span className="flex-1" />{unpin}</SidebarTools>
        : <div className="flex shrink-0 items-center gap-2 px-3.5 pb-1.5 pt-2.5 text-[12.5px]">{head}</div>}
      {state?.error && (
        <p role="alert" className="mx-3 mb-1.5 flex shrink-0 items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[11.5px] leading-snug text-danger">
          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{state.error}{state.stale ? ' Showing the last result.' : ''}</span>
        </p>
      )}
      <div className={cn('min-h-0 flex-1 overflow-y-auto px-3 pb-2', !fill && 'max-h-[22rem]')}>{list}</div>
      <div className="flex h-10 shrink-0 items-center gap-1 border-t border-line pl-3.5 pr-1.5 text-[11.5px] text-fg-subtle">
        <span
          className="min-w-0 flex-1 truncate"
          title={`${GIT_CHANGES_NOTE}${available?.uncounted ? ` Line counts leave out ${fileCountLabel(available.uncounted)} that Git does not track.` : ''}`}
        >
          Uncommitted, against HEAD
        </span>
        <button
          type="button"
          className={panelButton}
          title="Refresh changes"
          aria-label="Refresh changes"
          disabled={state?.loading}
          onClick={() => void useInboxChanges.getState().load(threadId, true, true)}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', state?.loading && state.value && 'motion-safe:animate-spin')} />
        </button>
        {(available || graphOpen) && (
          <button
            type="button"
            data-testid={graphTestId}
            aria-pressed={graphOpen}
            title={graphOpen ? `Close the Git graph${graphKey.hint}` : `Open these changes in the Git graph${graphKey.hint}`}
            onClick={() => {
              const store = useInboxChanges.getState()
              if (graphOpen) { store.closeGraph(); return }
              onLeave?.()
              store.openGraph(threadId, { working: true })
            }}
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-fg-muted outline-none transition-colors',
              'hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 aria-pressed:bg-active aria-pressed:text-fg',
            )}
          >
            <GitGraph className="h-3.5 w-3.5" />
            Git graph
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Floats beside its anchor (the thread's row, so it opens past the sidebar rather than over the other threads),
 * to the right where there is room and to the left where there is not, and keeps
 * inside the window as the content grows or the list behind it scrolls. It is portaled so the sidebar's
 * scrolling cannot clip it.
 */
function Popover({
  anchor, label, elementRef: ref, focusOnOpen, onPointerEnter, onPointerLeave, onKeyDown, children,
}: {
  anchor: HTMLElement
  label: string
  /** The popover's own element, for the badge's outside-press and Escape checks. */
  elementRef: { current: HTMLDivElement | null }
  focusOnOpen: boolean
  onPointerEnter: () => void
  onPointerLeave: () => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  children: ReactNode
}): JSX.Element {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = (): void => {
      const box = anchor.getBoundingClientRect()
      const width = element.offsetWidth
      const height = element.offsetHeight
      const right = box.right + POPOVER_GAP
      const left = right + width <= window.innerWidth - POPOVER_MARGIN
        ? right
        : Math.max(POPOVER_MARGIN, box.left - POPOVER_GAP - width)
      const top = Math.max(POPOVER_MARGIN, Math.min(box.top - 6, window.innerHeight - POPOVER_MARGIN - height))
      setPlace((previous) => previous?.left === left && previous.top === top ? previous : { left, top })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(element)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      observer?.disconnect()
    }
  }, [anchor, ref])
  // Focus waits for the first measurement: an element that is still hidden cannot take it.
  const placed = place !== null
  useEffect(() => { if (focusOnOpen && placed) ref.current?.focus() }, [focusOnOpen, placed, ref])
  // Native listeners: React's own enter and leave events follow the component tree, and do not reach a
  // portaled element when the pointer arrives from the sidebar's row.
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.addEventListener('pointerenter', onPointerEnter)
    element.addEventListener('pointerleave', onPointerLeave)
    return () => {
      element.removeEventListener('pointerenter', onPointerEnter)
      element.removeEventListener('pointerleave', onPointerLeave)
    }
  }, [ref, onPointerEnter, onPointerLeave])
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-testid="inbox-changes-popover"
      onKeyDown={onKeyDown}
      style={{
        left: place?.left ?? 0,
        top: place?.top ?? 0,
        maxHeight: `calc(100vh - ${POPOVER_MARGIN * 2}px)`,
        // Measured before it is shown, so it never flashes at the corner of the window.
        visibility: place ? 'visible' : 'hidden',
      }}
      className={cn(
        'soft-card fixed z-50 flex w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-md border bg-elevated outline-none',
        '[animation:mde-menu-in_90ms_ease-out]'
      )}
    >
      {children}
    </div>,
    document.body
  )
}

type OpenMode = 'closed' | 'hover' | 'pinned'

/**
 * The changes in a thread's checkout, as a line under the thread in the sidebar. Resting on it lists the changed
 * files in a popover; choosing one reviews its diff. Clicking, or Enter, keeps the list open until it is dismissed.
 * A checkout with no changes, or none at all, leaves no line.
 */
export function InboxChangesBadge({ threadId }: { threadId: string }): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  /** The thread's whole row: the popover opens beside it, and stays open while the pointer is anywhere on it. */
  const [row, setRow] = useState<HTMLElement | null>(null)
  const [chip, setChip] = useState<HTMLButtonElement | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<'hover' | 'closed' | null>(null)
  const keyboardOpen = useRef(false)
  const [mode, setMode] = useState<OpenMode>('closed')
  const popover = useRef<HTMLDivElement | null>(null)
  const state = useInboxChanges((s) => s.entries[inboxChangesKey(threadId)])
  const open = mode !== 'closed'

  // Rows scrolled out of the list stop asking Git. The element is observed even when it draws nothing: an
  // empty box inside the viewport still counts as intersecting.
  useEffect(() => {
    let stop: (() => void) | undefined
    if (!window.IntersectionObserver) return useInboxChanges.getState().watch(threadId)
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !stop) stop = useInboxChanges.getState().watch(threadId)
      else if (!entry?.isIntersecting && stop) {
        stop()
        stop = undefined
      }
    })
    if (rowRef.current) observer.observe(rowRef.current)
    return () => { observer.disconnect(); stop?.() }
  }, [threadId])

  // While the list is open it needs the files, and fresh ones.
  useEffect(() => {
    if (!open) return
    const stop = useInboxChanges.getState().watch(threadId, true)
    void useInboxChanges.getState().load(threadId, true, true)
    return stop
  }, [open, threadId])

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const value = state?.value
  const changed = value?.available ? value : undefined
  const visible = Boolean(changed?.fileCount) || (!value && Boolean(state?.error))
  // A line that goes away must not come back already open.
  useEffect(() => { if (!visible) setMode('closed') }, [visible])

  // A list kept open is dismissed by Escape, or by pressing anywhere else.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const hadFocus = popover.current?.contains(document.activeElement) ?? false
      setMode('closed')
      if (hadFocus) chip?.focus()
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!popover.current?.contains(target) && !chip?.contains(target)) setMode('closed')
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, chip])

  const cancel = useCallback((): void => {
    window.clearTimeout(timer.current)
    pending.current = null
  }, [])
  const schedule = useCallback((target: 'hover' | 'closed'): void => {
    window.clearTimeout(timer.current)
    pending.current = target
    timer.current = window.setTimeout(() => {
      pending.current = null
      setMode((current) => target === 'hover' ? (current === 'closed' ? 'hover' : current) : (current === 'hover' ? 'closed' : current))
    }, target === 'hover' ? OPEN_DELAY_MS : CLOSE_DELAY_MS)
  }, [])
  // Coming back onto the row or the popover calls off a closing, not an opening: the pointer enters the row
  // on its way onto the chip, and that must not cancel the chip's own wait.
  const hold = useCallback((): void => { if (pending.current === 'closed') cancel() }, [cancel])

  const leave = useCallback((): void => schedule('closed'), [schedule])

  // The popover opens beside the row, so the pointer has the row and a gap to cross on its way in.
  // Resting on the chip opens it; being anywhere on the row or the popover keeps it.
  useLayoutEffect(() => setRow(rowRef.current?.parentElement ?? null), [])
  useEffect(() => {
    if (!row) return
    row.addEventListener('pointerenter', hold)
    row.addEventListener('pointerleave', leave)
    return () => {
      row.removeEventListener('pointerenter', hold)
      row.removeEventListener('pointerleave', leave)
    }
  }, [row, hold, leave])

  const label = changed
    ? `Git changes: ${fileCountLabel(changed.fileCount)}, ${changed.additions} additions, ${changed.deletions} deletions`
    : 'Git changes unavailable'

  return (
    <div ref={rowRef} className={cn(visible && 'px-2 pb-1.5')}>
      {visible && (
        <button
          ref={setChip}
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-state={open ? 'open' : 'closed'}
          data-testid={`inbox-changes-${threadId}`}
          data-stale={state?.stale || undefined}
          className={cn(
            '-ml-1 flex max-w-full cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[11px] tabular-nums transition-colors',
            'hover:bg-fg/10 hover:text-fg-muted data-[state=open]:bg-fg/10 data-[state=open]:text-fg-muted',
            changed ? 'text-fg-subtle' : 'text-warn'
          )}
          onClick={(event) => {
            cancel()
            keyboardOpen.current = event.detail === 0
            setMode((current) => current === 'pinned' ? 'closed' : 'pinned')
          }}
          onPointerEnter={() => schedule('hover')}
        >
          {changed ? <FileDiff className="h-3 w-3 shrink-0" aria-hidden /> : <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />}
          {changed ? (
            <>
              <span>{fileCountLabel(changed.fileCount)}</span>
              <span className="inbox-code-font flex items-center gap-1.5 text-[10.5px]">
                <ChangeCounts additions={changed.additions} deletions={changed.deletions} />
              </span>
              {state?.stale && <AlertCircle className="h-3 w-3 shrink-0 text-warn" aria-hidden />}
            </>
          ) : <span>Changes unavailable</span>}
        </button>
      )}
      {visible && open && chip && row && state && (
        <Popover
          anchor={row}
          label="Git changes"
          elementRef={popover}
          focusOnOpen={mode === 'pinned' && keyboardOpen.current}
          onPointerEnter={hold}
          onPointerLeave={leave}
          onKeyDown={() => undefined}
        >
          <ChangesView threadId={threadId} state={state} autoFocus={mode === 'pinned' && keyboardOpen.current} graphTestId="inbox-popover-graph" onLeave={() => setMode('closed')} />
        </Popover>
      )}
    </div>
  )
}

/** A view of the sidebar with its name; `children` start with its `SidebarTools`. The activity bar chooses among them. */
function SidebarPanel({ tab, testId, children }: { tab: SidebarTab; testId: string; children: ReactNode }): JSX.Element {
  return (
    <SidebarSheet name={SIDEBAR_TAB_LABELS[tab]} data-testid={testId}>
      <div role="tabpanel" id={`inbox-${tab}-panel`} aria-labelledby={`inbox-${tab}-tab`} className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </SidebarSheet>
  )
}

/**
 * Changes or Tools pinned into the sidebar: unpinning sends it back to being a peek from its count in the thread
 * header, and opens that peek so it is plain where it went.
 */
function UnpinButton({ view }: { view: InboxPinnableView }): JSX.Element {
  return (
    <SidebarTool
      label="Unpin"
      title="Unpin: open it from its count in the thread header instead"
      data-testid={`inbox-sidebar-unpin-${view}`}
      onClick={() => {
        useInboxChanges.getState().setTab('files')
        const view_ = useInboxView.getState()
        view_.setPinned(view, false)
        view_.setPeek(view)
      }}
    >
      <PinOff aria-hidden />
    </SidebarTool>
  )
}

/**
 * The Changes peek's body, under the thread header's count: the Changes view, which closes the peek when it opens a
 * diff or the Git graph (both open over the conversation).
 */
export function ChangesPeekBody({ threadId, onClose }: { threadId: string; onClose: () => void }): JSX.Element {
  const state = useInboxChanges((s) => s.entries[inboxChangesKey(threadId)])
  useEffect(() => {
    const stop = useInboxChanges.getState().watch(threadId, true)
    void useInboxChanges.getState().load(threadId, true, true)
    return stop
  }, [threadId])
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-peek-changes-body">
      <ChangesView threadId={threadId} state={state} fill graphTestId="inbox-peek-graph" onLeave={onClose} />
    </div>
  )
}

/**
 * Brings the terminal into view where it is.
 */
export function showInboxTerminal(focus: boolean): void {
  if (focus) focusInboxTerminalWhenShown()
  useTerminalPlace.getState().show()
}

/** The Changes view pinned in the sidebar, for the thread that is open: the same as the peek's. */
function ChangesAside({ threadId }: { threadId: string }): JSX.Element {
  const state = useInboxChanges((s) => s.entries[inboxChangesKey(threadId)])
  useEffect(() => {
    const stop = useInboxChanges.getState().watch(threadId, true)
    void useInboxChanges.getState().load(threadId, true, true)
    return stop
  }, [threadId])
  return (
    <SidebarPanel tab="changes" testId="inbox-changes-panel">
      <ChangesView threadId={threadId} state={state} fill unpin={<UnpinButton view="changes" />} />
    </SidebarPanel>
  )
}

/**
 * The Files or Changes view of a thread whose worktree was deleted: its folder is gone, so there is nothing to list
 * and nothing to ask Git about. It says so once, calmly, instead of the error either would end in.
 */
function DeletedWorktreeAside({ branch, tab }: { branch?: string; tab: 'files' | 'changes' }): JSX.Element {
  return (
    <SidebarPanel tab={tab} testId="inbox-deleted-worktree-panel">
      <SidebarTools>
        <span className={SIDEBAR_SAYS}>Worktree deleted</span>
        {tab === 'changes' && <UnpinButton view="changes" />}
      </SidebarTools>
      <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
        <FolderX aria-hidden className="h-5 w-5 text-fg-subtle" />
        <p className="text-[13px] text-fg-muted">
          {tab === 'files' ? 'No files to show.' : 'No changes to show.'} This thread’s worktree was deleted, so its folder is gone.
        </p>
        <p className="text-[12px] text-fg-subtle">
          {tab === 'files'
            ? 'What the agent wrote is still in the conversation.'
            : <>The edits it made are still in the conversation{branch && <>, and any commits stay on the branch <span className="inbox-code-font">{branch}</span> unless it was deleted too</>}.</>}
        </p>
      </div>
    </SidebarPanel>
  )
}

/**
 * The Terminal view: the Inbox's one terminal. It is the same whichever thread is open, so it is not tied to
 * one, and it is shown with the new-thread page as well. Only while the terminal is in the sidebar: elsewhere, the
 * activity bar's Terminal icon shows and hides it where it is.
 */
function TerminalAside(): JSX.Element {
  // Filling the window, the terminal is drawn there.
  const full = useTerminalPlace((s) => s.full)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const tab = useInboxTerminal((s) => s.tabs.find((item) => item.id === s.activeTabId))
  const directories = useWorkspace((s) => s.terminalDirectories)
  const name = tab ? inboxTerminalTabName(tab, directories) : ''
  const header = useMemo(() => ({
    slot,
    menu: <TerminalPlaceItems />,
    name,
    rename: (next: string) => { if (tab) useInboxTerminal.getState().renameTab(tab.id, next) },
  }), [slot, name, tab?.id])
  return (
    <SidebarPanel tab="terminal" testId="inbox-terminal-panel">
      <TerminalSidebarHeader slotRef={setSlot} />
      <TerminalSoloHeaderContext.Provider value={header}>
        {!full && <InboxTerminal />}
      </TerminalSoloHeaderContext.Provider>
    </SidebarPanel>
  )
}

/** A pinned view with what it holds in a few words, for the list below. */
function PinnedSays({ view, thread }: { view: 'subagents' | 'images'; thread: InboxThread }): JSX.Element {
  const messages = useInboxChat((s) => s.threads[thread.id]?.messages)
  const words = useMemo(() => {
    if (view === 'images') {
      const count = countThreadImages(messages ?? [])
      return count === 0 ? 'No images' : `${count} ${count === 1 ? 'image' : 'images'}`
    }
    const { all, active } = subagentTally(messages ?? [])
    if (all === 0) return 'None started'
    if (active === 0) return `${all} finished`
    return active === all ? `${active} working` : `${active} working, ${all - active} finished`
  }, [messages, view])
  return (
    <SidebarTools>
      <span className={SIDEBAR_SAYS}>{words}</span>
      <UnpinButton view={view} />
    </SidebarTools>
  )
}

/**
 * "Open in Terminal" from the Files tree: a new pane of the Inbox terminal, starting in that folder, and the
 * terminal brought into view. Where the terminal is wide, the pane goes beside the last one; in the narrow sidebar, below it.
 */
export async function openInInboxTerminal(folder: FilesListRequest, where: DirectoryContext): Promise<void> {
  await useInboxTerminal.getState().openInFolder(folder, where, terminalIsWide() ? 'right' : 'bottom')
  showInboxTerminal(false)
}

/**
 * The right-hand sidebar of the Inbox, laid out like VS Code's: a column of icons along the window's right edge (the
 * activity bar) chooses the view shown beside it, which can be dragged wider. The views are what is worked in: the
 * files of the open thread's folder (or of the folder a new thread starts in), the terminal, the browser, To Do and what needs the person. The
 * thread's Git changes and tool calls open as peeks from the header's counts, and join the sidebar only when pinned.
 * Hidden, only the activity bar is left.
 */
export function InboxSidebar({ session, threadId }: { session: DirectoryContext; threadId?: string }): JSX.Element | null {
  const browserEnabled = useInboxBrowser((s) => s.state.enabled)
  const stored = useInboxChanges((s) => s.tab)
  const collapsed = useWorkspace((s) => s.fileTreeCollapsed)
  const pinned = useInboxView((s) => s.pinned)
  const thread = useWorkspace((s) => (threadId ? s.inboxThreads.find((item) => item.id === threadId) : undefined))
  // In a window too narrow for it, the panel steps aside and the icons stay (see store/inbox-room.ts).
  const squeezed = useInboxRoom(panelSqueezedOut)
  const tabs = tabsFor(threadId, pinned, browserEnabled)
  // Changes and Tools belong to a thread and are offered only pinned, and the terminal only while it is in the
  // sidebar. Otherwise Files shows in their place.
  const away = useTerminalPlace((s) => s.placement !== 'sidebar')
  const tab = tabs.includes(stored) && !(stored === 'terminal' && away) ? stored : 'files'
  // A thread whose worktree was deleted has no folder: nothing to list, and nothing to ask Git about.
  const gone = thread?.worktreeRemovedAt !== undefined
  useEffect(() => {
    if (!gone && (collapsed || squeezed)) void explorerCache(session).load('')
  }, [gone, collapsed, squeezed, session.id, session.path, session.kind, session.distro])
  // The change count on the activity bar stays current: one thread, so one cheap read.
  useEffect(() => {
    if (threadId && !gone) return useInboxChanges.getState().watch(threadId)
  }, [threadId, gone])
  // Whether the project has approvals saved decides whether the inspector offers them, so it is read up front.
  useEffect(() => {
    if (threadId && !gone) return useInboxSavedPermissions.getState().watch(threadId)
  }, [threadId, gone])
  const bar = <InboxActivityBar threadId={threadId} tabs={tabs} tab={tab} collapsed={collapsed || squeezed} />
  if (collapsed || squeezed) return bar
  return (
    <>
      <InboxSidebarFrame>
        {/* Kept mounted while another view is showing, so the tree comes back with its folders open. A thread whose
            folder is gone has no tree to keep. */}
        {!gone && <div
          role="tabpanel"
          id="inbox-files-panel"
          aria-labelledby="inbox-files-tab"
          className={tab === 'files' ? 'contents' : 'hidden'}
          data-testid="inbox-files-panel"
        >
          <FileTreePanel
            active={tab === 'files'}
            session={session}
            openInTerminal={(folder) => openInInboxTerminal(folder, session)}
          />
        </div>}
        {/* Tool calls are in the conversation, which a deleted worktree leaves as it was. */}
        {gone && (tab === 'files' || tab === 'changes') && <DeletedWorktreeAside tab={tab} {...(thread?.worktree?.branch ? { branch: thread.worktree.branch } : {})} />}
        {!gone && tab === 'changes' && threadId && <ChangesAside threadId={threadId} />}
        {tab === 'tools' && thread && <SidebarPanel tab="tools" testId="inbox-tools-panel"><InboxToolCalls thread={thread} unpin={<UnpinButton view="tools" />} /></SidebarPanel>}
        {tab === 'subagents' && thread && <SidebarPanel tab="subagents" testId="inbox-subagents-panel"><PinnedSays view="subagents" thread={thread} /><InboxSubagents thread={thread} /></SidebarPanel>}
        {tab === 'images' && thread && <SidebarPanel tab="images" testId="inbox-images-panel"><PinnedSays view="images" thread={thread} /><InboxImages thread={thread} /></SidebarPanel>}
        {tab === 'side' && thread && <InboxSideChat key={thread.id} thread={thread} />}
        {tab === 'terminal' && <TerminalAside />}
        {tab === 'todo' && <TodoPanel />}
        {tab === 'needs' && <SidebarPanel tab="needs" testId="inbox-needs-panel"><InboxNeedsYou /></SidebarPanel>}
        {tab === 'browser' && <SidebarPanel tab="browser" testId="inbox-browser-panel"><InboxBrowser /></SidebarPanel>}
      </InboxSidebarFrame>
      {bar}
    </>
  )
}


/**
 * The review of the thread's uncommitted changes, laid over the conversation like the Git graph and built the same way:
 * the app's floating header (back to the conversation, the branch and the totals, Refresh and the Git graph), the
 * changed files on the left, and the chosen file's diff in a panel beside them. Up and Down in the files, or Ctrl+Up
 * and Ctrl+Down in the diff, go from file to file; Escape goes back to the conversation.
 */
export function InboxChangeViewer({ threadId }: { threadId: string }): JSX.Element | null {
  const graphKey = useShortcutLabel('git-graph')
  const selected = useInboxChanges((s) => s.selectedPath)
  const state = useInboxChanges((s) => s.entries[inboxChangesKey(threadId)])
  // A file opened from the tree lands beneath this review; it takes over.
  const treeFile = useWorkspace((s) => s.openFiles[threadId])
  const files = state?.value?.available ? state.value.files : undefined
  const file = selected?.threadId === threadId ? files?.find((f) => f.path === selected.path) : undefined
  // The same list pinned in the sidebar and showing there: one list on screen is enough, and that one steps through the
  // review. Otherwise (the review opened from the peek or the thread list) the review lists the files itself.
  const changesPinned = useInboxView((s) => s.pinned.includes('changes'))
  const changesTab = useInboxChanges((s) => s.tab === 'changes')
  const sidebarHidden = useWorkspace((s) => s.fileTreeCollapsed)
  const squeezed = useInboxRoom(panelSqueezedOut)
  const sidebarList = changesPinned && changesTab && !sidebarHidden && !squeezed
  const [family, setFamily] = useState(() => getTerminalSettings().codeFamily)
  const listRef = useRef<HTMLDivElement>(null)
  const diffRef = useRef<HTMLDivElement>(null)
  useEffect(() => subscribeTerminalSettings(() => setFamily(getTerminalSettings().codeFamily)), [])
  useEffect(() => {
    if (treeFile !== undefined) useInboxChanges.getState().closeFile()
  }, [treeFile])
  // Leaving the thread, or the Inbox, ends the review rather than saving it for the thread's next visit.
  useEffect(() => () => {
    if (useInboxChanges.getState().selectedPath?.threadId === threadId) useInboxChanges.getState().closeFile()
  }, [threadId])
  // The review keeps its files current, as the Changes views do, and reads them when it is asked for before they are.
  const asked = selected?.threadId === threadId
  const reviewing = Boolean(file)
  useEffect(() => {
    if (!asked) return
    const stop = useInboxChanges.getState().watch(threadId, true)
    void useInboxChanges.getState().load(threadId, true)
    return stop
  }, [asked, threadId])
  // The keys go to the diff when the review opens, so Ctrl+Up and Ctrl+Down step through the files at once.
  useEffect(() => {
    if (!reviewing) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    requestAnimationFrame(() => diffRef.current?.focus())
    return () => { if (previous?.isConnected) previous.focus() }
  }, [reviewing])
  const readDiff = useCallback((path: string) => window.api.inbox.changeDiff({ threadId, path }), [threadId])
  if (!file || !files) return null
  const checkout = state?.value?.available ? state.value : undefined
  const index = files.indexOf(file)
  const close = (): void => useInboxChanges.getState().closeFile(true)
  const show = (path: string): void => useInboxChanges.getState().openFile(threadId, path)
  const step = (by: -1 | 1): void => {
    const next = files[index + by]
    if (next) show(next.path)
  }
  return (
    <div
      className="app-no-drag @container/gitpage absolute inset-0 z-20 flex min-h-0 flex-col bg-bg outline-none"
      data-testid="inbox-change-viewer"
      data-path={file.path}
      style={{ '--inbox-code-font': codeViewerFontFamily(family) } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        close()
      }}
    >
      <div className="thread-header absolute inset-x-0 top-0 z-20 grid h-[52px] grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-3 pb-2 pl-[calc(0.75rem+var(--lights-inset))] pr-[calc(0.75rem+var(--controls-inset))]">
        <div className="flex items-center">
          <button
            type="button"
            onClick={close}
            aria-label="Close change review"
            title="Back to the conversation"
            className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-fg-muted outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span className="hidden @[36rem]/gitpage:inline">Conversation</span>
            <span className="ml-1 hidden @[36rem]/gitpage:inline"><Kbd>Esc</Kbd></span>
          </button>
        </div>
        <div className="flex min-w-0 justify-center">
          <div className="soft-card flex h-9 min-w-0 items-center gap-2.5 rounded-full border bg-elevated px-3.5 text-[13px]" data-testid="inbox-change-review-summary">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 truncate font-semibold text-fg">{checkout ? checkout.branch ?? 'Detached HEAD' : 'Changes'}</span>
            {checkout && (
              <>
                <span aria-hidden className="h-3.5 w-px shrink-0 bg-line-strong" />
                <span className="shrink-0 text-[12px] text-fg-muted">{fileCountLabel(checkout.fileCount)} uncommitted</span>
                <span className="inbox-code-font hidden shrink-0 text-[11.5px] @[40rem]/gitpage:inline"><ChangeCounts additions={checkout.additions} deletions={checkout.deletions} /></span>
              </>
            )}
            {state?.stale && <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warn" aria-label="Previous counts may be out of date" />}
          </div>
        </div>
        <div className="flex justify-end">
          <div className="soft-card flex items-center gap-0.5 rounded-xl border bg-elevated p-1">
            <button
              type="button"
              className={cn(reviewTool, 'w-7 justify-center')}
              title="Refresh changes"
              aria-label="Refresh changes"
              disabled={state?.loading}
              onClick={() => void useInboxChanges.getState().load(threadId, true, true)}
            >
              <RefreshCw className={cn('h-4 w-4', state?.loading && 'motion-safe:animate-spin')} />
            </button>
            <span aria-hidden className="mx-0.5 h-4 w-px bg-line-strong" />
            <button
              type="button"
              className={cn(reviewTool, 'px-2')}
              data-testid="inbox-review-graph"
              title={`Show this file in the Git graph, with the history around it${graphKey.hint}`}
              onClick={() => useInboxChanges.getState().openGraph(threadId, { working: true, path: file.path })}
            >
              <GitGraph className="h-4 w-4" />
              <span className="hidden @[44rem]/gitpage:inline">Git graph</span>
            </button>
          </div>
        </div>
      </div>
      <div className={cn('flex min-h-0 flex-1 pt-[52px]', sidebarList && 'pl-2')}>
        {!sidebarList && <div className="flex w-[min(340px,34%)] shrink-0 flex-col">
          <p className="shrink-0 px-4 pb-1 pt-2 text-[11.5px] font-medium text-fg-subtle">Changed files</p>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
            <FileList
              files={files}
              active={file.path}
              testId="inbox-review-files"
              itemTestId="inbox-review-file"
              listRef={listRef}
              onActive={show}
              // A click shows its file and leaves the keys in the list; Enter, on the file already shown, goes to the diff.
              onOpen={(path) => { if (path === file.path) diffRef.current?.focus(); else show(path) }}
            />
          </div>
        </div>}
        <DiffPanel
          identity={threadId}
          label="Uncommitted"
          note={`${GIT_CHANGES_NOTE}${state?.stale ? ' Previous counts may be out of date.' : ''}`}
          file={file}
          position={{ index, count: files.length }}
          readDiff={readDiff}
          reloadKey={state?.value}
          diffRef={diffRef}
          onStepFile={step}
          onClose={close}
          closeLabel="Close change review"
          testId="inbox-change-diff"
          hints={(
            <>
              <span className="flex items-center gap-1"><Kbd>Ctrl+↑</Kbd><Kbd>Ctrl+↓</Kbd> previous / next file</span>
              <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> {sidebarList ? 'in the sidebar' : 'in the list'}: other file</span>
              <span className="flex items-center gap-1"><Kbd>Esc</Kbd> back to the conversation</span>
            </>
          )}
        />
      </div>
    </div>
  )
}

/** A tool in the review header's cluster, as the Git graph's. */
const reviewTool = cn(
  'flex h-7 shrink-0 items-center gap-1.5 rounded-md text-[12.5px] text-fg-muted outline-none transition-colors',
  'hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-45',
)

