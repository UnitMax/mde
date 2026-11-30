import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ChevronRight,
  Columns2,
  File,
  FileSymlink,
  Folder,
  FolderOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  SquareTerminal,
  X
} from 'lucide-react'
import { FILE_TREE_DROP_TYPE } from '@/terminal/drop'
import type { Session } from '@shared/types'
import type { FileRoot, FilesListRequest } from '@shared/ipc'
import { fileRootKey } from '@/lib/file-root'
import { Button } from '@/components/ui/button'
import { SidebarFooter } from '@/components/ui/sidebar-footer'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { OpenFolderButtons, type OpenFolderTarget } from '@/components/OpenFolderButtons'
import { useWorkspace } from '@/store/workspace'
import { cn } from '@/lib/utils'
import { ipcErrorMessage } from '@/lib/ipc-error'
import {
  parentPath,
  visibleFileTreeRows,
  type FileTreeDirectoryState,
  type FileTreeEntryRow,
  type FileTreeRow
} from '@/lib/file-tree'

const INDENT_PX = 12
const BASE_PADDING_PX = 8

type FileTreeContext = Session & { path?: string }

function rowPadding(depth: number): number {
  return BASE_PADDING_PX + depth * INDENT_PX
}

function EntryIcon({ row }: { row: FileTreeEntryRow }): JSX.Element {
  if (row.kind === 'directory') {
    const Icon = row.expanded ? FolderOpen : Folder
    return <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
  }
  if (row.kind === 'symlink') {
    return <FileSymlink className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
  }
  return <File className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
}

function statusText(row: Exclude<FileTreeRow, FileTreeEntryRow>): string {
  if (row.type === 'loading') return 'Loading…'
  if (row.type === 'empty') return 'Empty folder'
  if (row.type === 'truncated') return 'More entries not shown'
  return row.message ?? 'Could not list folder.'
}

function FileTree({
  session,
  root,
  onCollapse,
  browseOnly,
  heading,
  actions,
  footerActions,
  fill,
  bare,
  openInTerminal
}: {
  session: FileTreeContext
  root: FileRoot | null
  onCollapse: () => void
  browseOnly: boolean
  heading?: ReactNode
  actions?: ReactNode
  footerActions?: ReactNode
  bare: boolean
  fill: boolean
  openInTerminal?: (folder: FilesListRequest) => Promise<void>
}): JSX.Element {
  const [cache, setCache] = useState<Map<string, FileTreeDirectoryState>>(() => new Map())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  const [draggedPath, setDraggedPath] = useState<string | null>(null)
  // What a right-click points at: a folder row, a file row (its folder, and the file itself), or empty space (the root, '').
  const [menuTarget, setMenuTarget] = useState<{ path: string; containing: boolean; file?: string }>({ path: '', containing: false })
  const [menuError, setMenuError] = useState<string | null>(null)
  const dragPreviewRef = useRef<HTMLElement | null>(null)
  const generation = useRef(0)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const treeRef = useRef<HTMLDivElement>(null)
  const terminalReady = useWorkspace((state) => !root?.terminalId || (state.statuses[root.terminalId] ?? 'none') !== 'none')
  // A sandbox thread's files are inside its container: nothing on this computer to show in File Explorer or a terminal.
  const inSandbox = useWorkspace((state) => Boolean(root?.sessionId && state.inboxThreads.some((thread) => thread.id === root.sessionId && thread.target.kind === 'sandbox')))
  const rootId = root ? fileRootKey(root) : null
  const directory = root ? root.directory ?? session.path : undefined
  const openFilePath = useWorkspace((state) => rootId ? state.openFiles[rootId] : undefined)
  const openFile = useWorkspace((state) => state.openFile)
  // Only an Inbox tree has a conversation to open a file beside.
  const openBeside = browseOnly && rootId ? (path: string) => openFile(rootId, path, true) : undefined
  // A terminal's current folder, or the Inbox thread or project the tree was opened on.
  const folderTarget: OpenFolderTarget | null = root?.terminalId
    ? { terminalId: root.terminalId }
    : root && browseOnly ? { inboxId: session.id } : null

  const load = useCallback(
    async (path: string): Promise<void> => {
      const requestGeneration = generation.current
      setCache((current) => new Map(current).set(path, { status: 'loading' }))
      if (!root || !terminalReady) return
      let next: FileTreeDirectoryState
      try {
        const response = await window.api.files.list({ ...root, path })
        next = { status: 'ready', entries: response.entries, truncated: response.truncated }
      } catch (error) {
        next = { status: 'error', error: ipcErrorMessage(error, 'Could not list folder.') }
      }
      if (generation.current !== requestGeneration) return
      setCache((current) => new Map(current).set(path, next))
    },
    [root, terminalReady]
  )

  const refresh = useCallback((): void => {
    generation.current += 1
    setCache(new Map())
    void load('')
    for (const path of expandedRef.current) void load(path)
  }, [load])

  useEffect(() => {
    void load('')
    return () => {
      generation.current += 1
    }
  }, [load])

  const endDrag = (): void => {
    dragPreviewRef.current?.remove()
    dragPreviewRef.current = null
    setDraggedPath(null)
  }

  useEffect(() => {
    return () => { dragPreviewRef.current?.remove() }
  }, [])

  const rows = useMemo(() => visibleFileTreeRows(cache, expanded), [cache, expanded])
  const entryRows = useMemo(
    () => rows.filter((row): row is FileTreeEntryRow => row.type === 'entry'),
    [rows]
  )
  const tabStopPath =
    entryRows.find((row) => row.path === focusedPath)?.path ?? entryRows[0]?.path ?? null

  const setDirectoryExpanded = (path: string, open: boolean): void => {
    if (open === expanded.has(path)) return
    const next = new Set(expanded)
    if (open) {
      next.add(path)
      const state = cache.get(path)
      if (!state || state.status === 'error') void load(path)
    } else {
      next.delete(path)
    }
    setExpanded(next)
  }

  const focusRow = (path: string): void => {
    setFocusedPath(path)
    const element = treeRef.current?.querySelector<HTMLElement>(
      `[data-path="${CSS.escape(path)}"]`
    )
    element?.focus()
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: FileTreeEntryRow): void => {
    const index = entryRows.findIndex((candidate) => candidate.path === row.path)
    const isDirectory = row.kind === 'directory'
    let handled = true

    if (event.key === 'ArrowDown') {
      const next = entryRows[index + 1]
      if (next) focusRow(next.path)
    } else if (event.key === 'ArrowUp') {
      const previous = entryRows[index - 1]
      if (previous) focusRow(previous.path)
    } else if (event.key === 'ArrowRight') {
      if (isDirectory && !row.expanded) setDirectoryExpanded(row.path, true)
      else if (isDirectory) {
        const child = entryRows[index + 1]
        if (child && parentPath(child.path) === row.path) focusRow(child.path)
      }
    } else if (event.key === 'ArrowLeft') {
      if (isDirectory && row.expanded) setDirectoryExpanded(row.path, false)
      else {
        const parent = parentPath(row.path)
        if (parent !== null) focusRow(parent)
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (isDirectory) setDirectoryExpanded(row.path, !row.expanded)
      else if (rootId) openFile(rootId, row.path)
    } else {
      handled = false
    }

    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const pickMenuTarget = (event: MouseEvent<HTMLDivElement>): void => {
    const element = (event.target as Element).closest<HTMLElement>('[role="treeitem"][data-path]')
    const row = element ? entryRows.find((candidate) => candidate.path === element.dataset.path) : undefined
    // In a sandbox only a file has something to offer (Open, Open beside the chat); a folder's menu would be empty.
    if (inSandbox && (!row || row.kind === 'directory' || !openBeside)) {
      event.preventDefault()
      return
    }
    if (!row) setMenuTarget({ path: '', containing: false })
    else if (row.kind === 'directory') setMenuTarget({ path: row.path, containing: false })
    else setMenuTarget({ path: parentPath(row.path) ?? '', containing: true, file: row.path })
  }

  const revealMenuTarget = (): void => {
    setMenuError(null)
    if (root) void window.api.paths.revealTreeFolder({ ...root, path: menuTarget.path })
  }

  const openMenuTargetInTerminal = (): void => {
    setMenuError(null)
    if (!root || !openInTerminal) return
    void openInTerminal({ ...root, path: menuTarget.path }).catch((error: unknown) => {
      setMenuError(ipcErrorMessage(error, 'Could not open a terminal in that folder.'))
    })
  }

  const tree = (
    <div
      ref={treeRef}
      role="tree"
      aria-label={directory ? `Files in ${directory}` : 'Files'}
      aria-busy={!root || !terminalReady}
      className="min-h-0 flex-1 overflow-y-auto px-1 pb-2 text-[12px]"
    >
      {rows.map((row) => {
        if (row.type !== 'entry') {
          return (
            <div
              key={`${row.type}:${row.path}`}
              role="none"
              className={cn(
                'truncate py-1 pr-2 text-[11px]',
                row.type === 'error' ? 'text-danger' : 'text-fg-subtle'
              )}
              style={{ paddingLeft: rowPadding(row.depth) + 16 }}
              title={row.type === 'error' ? row.message : undefined}
            >
              {statusText(row)}
            </div>
          )
        }

        const isDirectory = row.kind === 'directory'
        const isOpen = !isDirectory && row.path === openFilePath
        return (
          <div
            key={row.path}
            role="treeitem"
            data-path={row.path}
            draggable
            aria-level={row.depth + 1}
            aria-expanded={isDirectory ? row.expanded : undefined}
            aria-selected={isDirectory ? undefined : isOpen}
            tabIndex={row.path === tabStopPath ? 0 : -1}
            className={cn(
              'flex cursor-default items-center gap-1 rounded py-[3px] pr-2 text-fg-muted hover:bg-hover hover:text-fg focus:bg-active focus:text-fg focus:outline-none',
              isOpen && 'bg-active text-fg',
              draggedPath === row.path && 'opacity-40'
            )}
            style={{ paddingLeft: rowPadding(row.depth) }}
            title={row.path}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'copy'
              event.dataTransfer.setData(FILE_TREE_DROP_TYPE, JSON.stringify({
                ...root,
                path: row.path,
              }))
              const preview = document.createElement('div')
              preview.className = 'file-tree-drag-preview'
              preview.style.left = `${event.clientX}px`
              preview.style.top = `${event.clientY}px`
              const icon = event.currentTarget.querySelectorAll('svg')[1]?.cloneNode(true)
              if (icon) preview.append(icon)
              const label = document.createElement('span')
              label.textContent = row.name
              preview.append(label)
              document.body.append(preview)
              dragPreviewRef.current = preview
              event.dataTransfer.setDragImage(preview, 18, 18)
              // Chromium captures the drag image after this event finishes.
              window.setTimeout(() => preview.remove(), 0)
              setDraggedPath(row.path)
            }}
            onDragEnd={endDrag}
            onFocus={() => setFocusedPath(row.path)}
            onClick={() => {
              if (isDirectory) setDirectoryExpanded(row.path, !row.expanded)
              else if (rootId) openFile(rootId, row.path)
            }}
            // The middle button opens a file beside the conversation; held down, it would start scrolling instead.
            onMouseDown={(event) => {
              if (event.button === 1 && openBeside && !isDirectory) event.preventDefault()
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || !openBeside || isDirectory) return
              event.preventDefault()
              openBeside(row.path)
            }}
            onKeyDown={(event) => onRowKeyDown(event, row)}
          >
            <ChevronRight
              className={cn(
                'h-3 w-3 shrink-0 text-fg-subtle transition-transform',
                !isDirectory && 'invisible',
                row.expanded && 'rotate-90'
              )}
              aria-hidden="true"
            />
            <EntryIcon row={row} />
            <span className="truncate">{row.name}</span>
          </div>
        )
      })}
    </div>
  )

  return (
    <aside
      data-testid="file-tree-panel"
      className={cn(
        bare ? 'flex min-w-0 flex-col pt-1' : 'fancy-glass flex h-full min-h-0 flex-col border-l border-line bg-panel',
        !bare && (fill ? 'w-full min-w-0' : 'w-[260px] shrink-0')
      )}
    >
      {!bare && <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-3">
        {heading ?? (
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-fg-muted" title={directory}>
            Files
          </span>
        )}
        {folderTarget && !browseOnly && <OpenFolderButtons target={folderTarget} kind={session.kind} distro={session.distro} />}
        {!browseOnly && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            onClick={refresh}
            disabled={!root}
            title="Refresh files"
            aria-label="Refresh files"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        )}
        {actions !== undefined ? actions : (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            onClick={onCollapse}
            title="Collapse files"
            aria-label="Collapse files"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>}

      {root?.directory && (
        <div data-testid="terminal-file-root" className="truncate px-3 pb-2 font-mono text-[10px] text-fg-subtle" title={root.directory}>
          {root.directory}
        </div>
      )}
      {root && folderTarget ? (
        <ContextMenu>
          <ContextMenuTrigger asChild onContextMenuCapture={pickMenuTarget}>
            {tree}
          </ContextMenuTrigger>
          <ContextMenuContent>
            {openBeside && menuTarget.file !== undefined && (
              <>
                <ContextMenuItem onSelect={() => openFile(rootId!, menuTarget.file!, false)} data-testid="file-tree-open">
                  <File aria-hidden className="h-3.5 w-3.5" />
                  Open
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => openBeside(menuTarget.file!)} data-testid="file-tree-open-beside">
                  <Columns2 aria-hidden className="h-3.5 w-3.5" />
                  Open beside the chat
                </ContextMenuItem>
                {!inSandbox && <ContextMenuSeparator />}
              </>
            )}
            {!inSandbox && (
              <ContextMenuItem onSelect={revealMenuTarget}>
                <FolderOpen aria-hidden className="h-3.5 w-3.5" />
                {menuTarget.containing ? 'Open containing folder in File Explorer' : 'Open folder in File Explorer'}
              </ContextMenuItem>
            )}
            {openInTerminal && !inSandbox && (
              <ContextMenuItem onSelect={openMenuTargetInTerminal}>
                <SquareTerminal aria-hidden className="h-3.5 w-3.5" />
                {menuTarget.containing ? 'Open containing folder in Terminal' : 'Open in Terminal'}
              </ContextMenuItem>
            )}
          </ContextMenuContent>
        </ContextMenu>
      ) : tree}
      {menuError && (
        <div role="alert" className="mx-2 mb-2 flex items-start gap-2 rounded border border-line bg-panel p-2 text-[11px] leading-snug text-danger">
          <span className="min-w-0 flex-1">{menuError}</span>
          <button type="button" className="shrink-0 text-fg-subtle hover:text-fg" aria-label="Dismiss" onClick={() => setMenuError(null)}>
            <X aria-hidden className="h-3 w-3" />
          </button>
        </div>
      )}
      {browseOnly && !bare && (
        <SidebarFooter actions={footerActions}>
          {folderTarget && <OpenFolderButtons target={folderTarget} kind={session.kind} distro={session.distro} />}
          <Button variant="ghost" size="sm" onClick={refresh} title="Refresh files" aria-label="Refresh files">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </SidebarFooter>
      )}
    </aside>
  )
}

/**
 * Files of a live terminal root or an Inbox folder. `browseOnly` is for Inbox folders: the folder opens in
 * VS Code or the file manager by its Inbox ID. Those buttons and Refresh sit in a footer there, with the host's
 * `footerActions` at its right end, because the header's 260 px minimum is left to the Inbox sidebar's tabs.
 */
export function FileTreePanel({
  session,
  root: requestedRoot,
  browseOnly = false,
  heading,
  actions,
  footerActions,
  fill = false,
  bare = false,
  openInTerminal
}: {
  session: FileTreeContext
  /** Omit for an Inbox folder; null keeps the panel loading until a terminal reports its directory. */
  root?: FileRoot | null
  browseOnly?: boolean
  /** Replaces the "Files" title in the header, for a host that offers other tabs beside the files. */
  heading?: ReactNode
  /** Replaces the collapse button at the end of the header, for a host with buttons of its own there; `null` for none. */
  actions?: ReactNode
  /** Buttons at the right end of the footer of an Inbox folder (`browseOnly`), such as collapsing the sidebar. */
  footerActions?: ReactNode
  /** Only the tree, without header, footer or panel chrome, for a host that frames it itself (the floating card). */
  bare?: boolean
  /** Takes the width of its container instead of its own 260px, for a host whose sidebar can be resized. */
  fill?: boolean
  /** Offers "Open in Terminal" in the tree's right-click menu: a new terminal whose shell starts in that folder. */
  openInTerminal?: (folder: FilesListRequest) => Promise<void>
}): JSX.Element {
  const root = useMemo<FileRoot | null>(
    () => {
      if (requestedRoot === null) return null
      return requestedRoot?.terminalId
        ? { terminalId: requestedRoot.terminalId, directory: requestedRoot.directory }
        : { sessionId: session.id }
    },
    [requestedRoot === null, requestedRoot?.terminalId, requestedRoot?.directory, session.id]
  )
  const collapsed = useWorkspace((state) => state.fileTreeCollapsed)
  const toggleFileTree = useWorkspace((state) => state.toggleFileTree)

  if (collapsed) {
    const expand = (
      <Button
        variant="ghost"
        size={browseOnly ? 'icon-sm' : 'icon'}
        onClick={toggleFileTree}
        title="Expand files"
        aria-label="Expand files"
      >
        <PanelRightOpen className={browseOnly ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </Button>
    )
    // In the Inbox the sidebar collapses from its footer, so it expands from the same place: a strip of the
    // footer's height at the bottom of the rail.
    return browseOnly ? (
      <aside data-testid="file-tree-rail" className="fancy-glass flex h-full min-h-0 w-11 shrink-0 flex-col justify-end border-l border-line bg-panel">
        <div className="flex h-9 shrink-0 items-center justify-center border-t border-line">{expand}</div>
      </aside>
    ) : (
      <aside data-testid="file-tree-rail" className="fancy-glass flex h-full min-h-0 w-11 shrink-0 flex-col items-center border-l border-line bg-panel py-2">
        {expand}
      </aside>
    )
  }

  return <FileTree key={root ? fileRootKey(root) : 'pending'} session={session} root={root} onCollapse={toggleFileTree} browseOnly={browseOnly} heading={heading} actions={actions} footerActions={footerActions} fill={fill} bare={bare} openInTerminal={openInTerminal} />
}
