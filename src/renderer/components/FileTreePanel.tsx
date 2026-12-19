import { useEffect, useLayoutEffect, useSyncExternalStore, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ChevronRight,
  ChevronsDownUp,
  Ellipsis,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  LocateFixed,
  Search,
  ArrowUpToLine,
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
import { explorerCache } from '@/lib/file-tree-cache'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { OpenFolderButtons, type OpenFolderTarget } from '@/components/OpenFolderButtons'
import { useWorkspace } from '@/store/workspace'
import { cn } from '@/lib/utils'
import { SIDEBAR_TITLE_ROW, SIDEBAR_TITLE_TEXT } from '@/components/ui/sidebar-title'
import { ipcErrorMessage } from '@/lib/ipc-error'
import {
  parentPath,
  visibleFileTreeRows,
  filterFileTree,
  type FileTreeEntryRow,
  type FileTreeRow
} from '@/lib/file-tree'

const INDENT_PX = 16
const BASE_PADDING_PX = 8

type FileTreeContext = Session & { path?: string }

function rowPadding(depth: number): number {
  return BASE_PADDING_PX + depth * INDENT_PX
}

function EntryIcon({ row }: { row: FileTreeEntryRow }): JSX.Element {
  if (row.kind === 'directory') {
    const Icon = row.expanded ? FolderOpen : Folder
    return <Icon className="size-4 shrink-0 fill-accent/15 text-accent" aria-hidden />
  }
  const extension = row.name.split('.').pop()?.toLowerCase()
  const Icon = row.kind === 'symlink' ? FileSymlink
    : /^(ts|tsx|js|jsx|py|rs|go|css|html|sh)$/.test(extension ?? '') ? FileCode2
    : /^(json|yaml|yml|toml)$/.test(extension ?? '') ? FileJson
    : /^(png|jpg|jpeg|gif|webp|svg)$/.test(extension ?? '') ? FileImage
    : /^(md|txt|mdx)$/.test(extension ?? '') ? FileText : File
  return <Icon aria-hidden className={cn('size-4 shrink-0 text-fg-subtle',
    Icon === FileCode2 && 'text-accent', Icon === FileJson && 'text-warn', Icon === FileImage && 'text-ok')} />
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
  actions,
  fill,
  bare,
  active,
  openInTerminal
}: {
  session: FileTreeContext
  root: FileRoot | null
  onCollapse: () => void
  browseOnly: boolean
  actions?: ReactNode
  active: boolean
  bare: boolean
  fill: boolean
  openInTerminal?: (folder: FilesListRequest) => Promise<void>
}): JSX.Element {
  const model = useMemo(() => explorerCache(session, root), [root, session.kind, session.distro, session.path])
  const cache = useSyncExternalStore(model.subscribe, model.snapshot)
  const [expanded, setExpanded] = useState(model.expanded)
  const [focusedPath, setFocusedPath] = useState(model.focused)
  const [filter, setFilter] = useState<string | null>(null)
  const query = filter?.trim() ?? ''
  const revealPath = useRef<string | null>(null)
  const [draggedPath, setDraggedPath] = useState<string | null>(null)
  // What a right-click points at: a folder row, a file row (its folder, and the file itself), or empty space (the root, '').
  const [menuTarget, setMenuTarget] = useState<{ path: string; containing: boolean; file?: string }>({ path: '', containing: false })
  const [menuError, setMenuError] = useState<string | null>(null)
  const dragPreviewRef = useRef<HTMLElement | null>(null)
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

  const refresh = (force = true): void => {
    if (!terminalReady) return
    void model.load('', force)
    for (const row of visibleFileTreeRows(model.snapshot(), model.expanded)) {
      if (row.type === 'entry' && row.expanded) void model.load(row.path, force)
    }
  }

  useEffect(() => {
    if (!active) {
      if (terminalReady) void model.load('')
      return
    }
    refresh(false)
    const onFocus = () => refresh(false)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [model, terminalReady, active])

  useLayoutEffect(() => {
    model.expanded = expanded
    model.focused = focusedPath
  }, [model, expanded, focusedPath])

  useLayoutEffect(() => {
    if (treeRef.current && active) treeRef.current.scrollTop = query ? 0 : model.scrollTop
  }, [model, active, query])

  const reveal = (path: string): void => {
    setFilter(null)
    revealPath.current = path
    const next = new Set(model.expanded)
    for (let folder = parentPath(path); folder; folder = parentPath(folder)) next.add(folder)
    setExpanded(next)
    setFocusedPath(path)
  }

  const endDrag = (): void => {
    dragPreviewRef.current?.remove()
    dragPreviewRef.current = null
    setDraggedPath(null)
  }

  useEffect(() => {
    return () => { dragPreviewRef.current?.remove() }
  }, [])

  const rows = useMemo(() => query ? filterFileTree(cache, query) : visibleFileTreeRows(cache, expanded), [cache, expanded, query])
  const entryRows = useMemo(
    () => rows.filter((row): row is FileTreeEntryRow => row.type === 'entry'),
    [rows]
  )
  useLayoutEffect(() => {
    if (!active || !terminalReady || query) return
    for (const row of rows) {
      if (row.type === 'loading' && row.path) void model.load(row.path)
    }
    const path = revealPath.current
    if (!path) return
    const item = treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)
    if (item) item.scrollIntoView({ block: 'nearest' })
    if (item || !rows.some(row => row.type === 'loading')) revealPath.current = null
  }, [rows, active, terminalReady, model, query])

  useLayoutEffect(() => {
    if (!active || !terminalReady || model.lastFile === openFilePath) return
    model.lastFile = openFilePath
    if (openFilePath) reveal(openFilePath)
  }, [model, openFilePath, active, terminalReady])

  const tabStopPath =
    entryRows.find((row) => row.path === focusedPath)?.path ?? entryRows[0]?.path ?? null

  const setDirectoryExpanded = (path: string, open: boolean): void => {
    if (query) {
      reveal(path)
      setExpanded(current => {
        const next = new Set(current)
        if (open) next.add(path)
        else next.delete(path)
        return next
      })
      return
    }
    if (open === expanded.has(path)) return
    const next = new Set(expanded)
    if (open) {
      next.add(path)
      void model.load(path)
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

    if (event.key === 'Home') focusRow(entryRows[0]!.path)
    else if (event.key === 'End') focusRow(entryRows[entryRows.length - 1]!.path)
    else if (event.key === 'Escape' && filter !== null) setFilter(null)
    else if (event.key === 'ArrowDown') {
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
      onScroll={event => {
        if (active && !query) model.scrollTop = event.currentTarget.scrollTop
      }}
      className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1 text-[13px]"
    >
      {query && !rows.length && <div role="status" className="p-2 text-xs text-fg-muted">No matches in loaded folders</div>}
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
              'relative flex h-[26px] cursor-pointer select-none items-center gap-1.5 rounded-md pr-2 text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-accent',
              isDirectory && 'font-medium text-fg',
              isOpen && 'bg-accent/15 font-medium text-fg shadow-[inset_2px_0_var(--color-accent)] hover:bg-accent/20',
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
            // The middle button retains the file in a tab; held down, it would start scrolling instead.
            onMouseDown={(event) => {
              if (event.button === 1 && rootId && !isDirectory) event.preventDefault()
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || !rootId || isDirectory) return
              event.preventDefault()
              openFile(rootId, row.path, browseOnly || undefined, true)
            }}
            onKeyDown={(event) => onRowKeyDown(event, row)}
          >
            {row.depth > 0 && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[14px]"
              style={{ width: row.depth * INDENT_PX, background: 'repeating-linear-gradient(to right, var(--color-line) 0 1px, transparent 1px 16px)' }} />}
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
      {!bare && <>
        <div className={SIDEBAR_TITLE_ROW}>
          <span className={SIDEBAR_TITLE_TEXT}>Files</span>
          <Button variant="ghost" size="icon-sm" className="cursor-pointer" aria-label="Filter files" title="Filter loaded files"
            aria-pressed={filter !== null} onClick={() => setFilter(filter === null ? '' : null)}>
            <Search className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-sm" className="cursor-pointer" disabled={!root || !terminalReady}
            title="Refresh files" aria-label="Refresh files" onClick={() => refresh()}>
            <RefreshCw className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-sm" className="cursor-pointer" title="Collapse all folders"
            aria-label="Collapse all folders" onClick={() => { setFilter(null); setExpanded(new Set()) }}>
            <ChevronsDownUp className="size-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="cursor-pointer" aria-label="More file actions" title="More file actions">
                <Ellipsis className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!openFilePath} onSelect={() => openFilePath && reveal(openFilePath)}>
                <LocateFixed className="size-4" /> Reveal active file
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { if (treeRef.current) treeRef.current.scrollTop = 0 }}>
                <ArrowUpToLine className="size-4" /> Scroll to top
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {actions !== undefined ? actions : (
            <Button variant="ghost" size="icon-sm" className="cursor-pointer" onClick={onCollapse} title="Collapse files" aria-label="Collapse files">
              <PanelRightClose className="size-3.5" />
            </Button>
          )}
        </div>
        <div className="flex h-8 shrink-0 items-center gap-1 pl-3 pr-1.5">
          <span data-testid={root?.directory ? 'terminal-file-root' : undefined} title={directory} className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg">
            {directory?.split(/[\/]/).filter(Boolean).pop() || directory || session.name}
          </span>
          {folderTarget && !browseOnly && <OpenFolderButtons className="shrink-0 cursor-pointer" target={folderTarget} kind={session.kind} distro={session.distro} />}
        </div>
        {filter !== null && <div className="mx-2 mb-1 flex items-center rounded-md border border-line bg-elevated px-1 focus-within:border-accent">
          <input autoFocus aria-label="Filter loaded files" placeholder="Filter loaded files" value={filter}
            className="h-7 min-w-0 flex-1 bg-transparent px-1 text-xs outline-none"
            onChange={event => setFilter(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') setFilter(null)
              else if (event.key === 'ArrowDown' && entryRows.length) focusRow(entryRows[0]!.path)
              else return
              event.stopPropagation()
              event.preventDefault()
            }} />
          <Button variant="ghost" size="icon-sm" className="cursor-pointer" aria-label="Close filter" onClick={() => setFilter(null)}><X className="size-3.5" /></Button>
        </div>}
      </>}
      {model.failures.size > 0 && <div role="status" className="px-3 py-1 text-xs text-warn" title={model.failures.values().next().value}>
        Refresh failed. Showing saved entries.
      </div>}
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
    </aside>
  )
}

/** Sessions follows the selected terminal. Inbox passes a project or thread ID. */
export function FileTreePanel({
  session,
  root: requestedRoot,
  browseOnly = false,
  actions,
  fill = false,
  bare = false,
  active = true,
  openInTerminal
}: {
  session: FileTreeContext
  /** Omit for an Inbox folder; null keeps the panel loading until a terminal reports its directory. */
  root?: FileRoot | null
  browseOnly?: boolean
  /** Replaces the collapse button at the end of the header, for a host with buttons of its own there; `null` for none. */
  actions?: ReactNode
  /** Only the tree, without header, footer or panel chrome, for a host that frames it itself (the floating card). */
  bare?: boolean
  active?: boolean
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

  const ready = useWorkspace(state => !root?.terminalId || (state.statuses[root.terminalId] ?? 'none') !== 'none')
  useEffect(() => {
    if (collapsed && root && ready) void explorerCache(session, root).load('')
  }, [collapsed, root, ready, session.id, session.kind, session.path, session.distro])

  if (collapsed) {
    return (
      <aside data-testid="file-tree-rail" className="fancy-glass flex h-full min-h-0 w-11 shrink-0 flex-col items-center border-l border-line bg-panel py-2">
        <Button variant="ghost" size="icon" className="cursor-pointer" onClick={toggleFileTree} title="Expand files" aria-label="Expand files">
          <PanelRightOpen className="h-4 w-4" />
        </Button>
      </aside>
    )
  }

  return <FileTree active={active} key={JSON.stringify([root && fileRootKey(root), session.path, session.kind, session.distro])} session={session} root={root} onCollapse={toggleFileTree} browseOnly={browseOnly} actions={actions} fill={fill} bare={bare} openInTerminal={openInTerminal} />
}
