import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { AlertCircle, ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { GitChangeStatus, InboxChangeDiff, InboxChangedFile } from '@shared/types'
import { DiffBody } from './ChatFileChange'
import { parseUnifiedDiff } from '@/lib/diff'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'

/*
 * The parts the Git views share, so that the Git graph and the Changes views (the header's peek, the pinned sidebar
 * panel, the thread list's popover and the review over the conversation) look and behave as one: the file rows and
 * their keys, the counts and marks, the panel card with its header and key hints, and the diff panel.
 */

const STATUS: Record<GitChangeStatus, { mark: string; label: string; tone: string }> = {
  added: { mark: 'A', label: 'Added', tone: 'bg-ok/15 text-ok' },
  untracked: { mark: 'U', label: 'Untracked', tone: 'bg-ok/15 text-ok' },
  modified: { mark: 'M', label: 'Modified', tone: 'bg-warn/15 text-warn' },
  'type-changed': { mark: 'T', label: 'Type changed', tone: 'bg-warn/15 text-warn' },
  renamed: { mark: 'R', label: 'Renamed', tone: 'bg-accent/15 text-accent' },
  copied: { mark: 'C', label: 'Copied', tone: 'bg-accent/15 text-accent' },
  deleted: { mark: 'D', label: 'Deleted', tone: 'bg-danger/15 text-danger' },
  unmerged: { mark: '!', label: 'Conflicted', tone: 'bg-danger/15 text-danger' },
}

export function StatusMark({ status }: { status: GitChangeStatus }): JSX.Element {
  const { mark, label, tone } = STATUS[status]
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-semibold leading-none', tone)}
    >
      {mark}
    </span>
  )
}

/** `+12 −3`; a side with nothing on it is left out, and a binary file has no line counts to give. */
export function ChangeCounts({ additions, deletions, binary = false }: { additions: number; deletions: number; binary?: boolean }): JSX.Element | null {
  if (binary) return <span className="shrink-0 text-fg-subtle">binary</span>
  if (additions === 0 && deletions === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
      {additions > 0 && <span className="text-ok">+{additions}</span>}
      {deletions > 0 && <span className="text-danger">−{deletions}</span>}
    </span>
  )
}


export function ViewerMessage({ children, tone = 'muted', role }: { children: string; tone?: 'muted' | 'danger'; role?: 'status' | 'alert' }): JSX.Element {
  return (
    <p role={role} className={cn('flex items-center justify-center gap-2 p-6 text-center text-xs', tone === 'danger' ? 'text-danger' : 'text-fg-muted')}>
      {tone === 'danger' && <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />}
      {children}
    </p>
  )
}


/**
 * One file's diff, read with `readDiff` for the checkout the caller names, again whenever `reloadKey` changes; a
 * failed read keeps the last diff shown under the error. Only the body: the caller draws the frame around it.
 */
export function ChangeDiffBody({ identity, file, reloadKey, readDiff }: {
  /** The thread, terminal or commit: another one starts without the previous diff. */
  identity: string
  file: Pick<InboxChangedFile, 'path' | 'additions' | 'deletions' | 'binary'>
  reloadKey?: unknown
  readDiff: (path: string) => Promise<InboxChangeDiff>
}): JSX.Element {
  const [preview, setPreview] = useState<{ identity: string; path: string; value?: InboxChangeDiff; error?: string } | null>(null)
  useEffect(() => {
    let current = true
    setPreview((previous) => previous?.identity === identity && previous.path === file.path
      ? { ...previous, error: undefined }
      : { identity, path: file.path })
    void readDiff(file.path).then(
      (value) => { if (current) setPreview({ identity, path: file.path, value }) },
      (error) => {
        if (current) setPreview((previous) => ({
          identity, path: file.path,
          ...(previous?.identity === identity && previous.path === file.path ? { value: previous.value } : {}),
          error: ipcErrorMessage(error, 'Could not read Git diff.'),
        }))
      },
    )
    return () => { current = false }
  }, [identity, file.path, reloadKey, readDiff])
  const patch = preview?.identity === identity && preview.path === file.path ? preview : null
  const hunks = useMemo(() => parseUnifiedDiff(patch?.value?.diff ?? ''), [patch?.value?.diff])
  const binary = patch?.value?.binary || file.binary

  let body: JSX.Element | null = null
  if (patch?.value) {
    body = binary
      ? <ViewerMessage>Binary file — no text preview.</ViewerMessage>
      : hunks.length === 0
        ? <ViewerMessage>No line changes to show.</ViewerMessage>
        : (
          <div className="m-4 overflow-hidden rounded-lg border border-line bg-bg">
            <DiffBody
              expanded
              onExpand={() => undefined}
              change={{ path: file.path, action: 'edit', numbered: true, additions: file.additions, deletions: file.deletions, hunks }}
            />
            {patch.value.truncated && (
              <p className="border-t border-line bg-panel px-3 py-1.5 text-[11px] text-fg-subtle">
                Preview shortened to the first 64 KiB; the counts include the complete change.
              </p>
            )}
          </div>
        )
  } else if (!patch?.error) {
    body = <ViewerMessage role="status">Loading Git diff…</ViewerMessage>
  }
  return (
    <>
      {patch?.error && <ViewerMessage tone="danger" role="alert">{patch.error}</ViewerMessage>}
      {body}
    </>
  )
}


/** A file of a commit or of the uncommitted changes, as the panel lists it. */
export interface PanelFile {
  path: string
  from?: string
  status: GitChangeStatus
  additions: number
  deletions: number
  binary?: boolean
}

export function Kbd({ children }: { children: ReactNode }): JSX.Element {
  return <kbd className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded border border-line-strong px-1 font-sans text-[10.5px] leading-none text-fg-muted">{children}</kbd>
}

/** The small key hints at the foot of a panel. */
export function Hints({ children }: { children: ReactNode }): JSX.Element {
  return <div className="flex h-9 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t border-line px-3 text-[11.5px] text-fg-subtle">{children}</div>
}

/** A panel beside the list: a card like the rest of the app's, with a header, a body and key hints. */
export function PanelCard({ label, testId, children }: { label: string; testId: string; children: ReactNode }): JSX.Element {
  return (
    <aside
      aria-label={label}
      data-testid={testId}
      className="soft-card mb-2 mr-2 mt-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-elevated"
    >
      {children}
    </aside>
  )
}

export const panelHeader = 'flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3 pr-1.5'
export const panelButton = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40'

/** Five little blocks, green for the share of added lines and red for the removed. */
export function ChangeBar({ additions, deletions }: { additions: number; deletions: number }): JSX.Element | null {
  const total = additions + deletions
  if (total === 0) return null
  const green = Math.round((additions / total) * 5)
  return (
    <span aria-hidden className="flex shrink-0 gap-[2px]">
      {Array.from({ length: 5 }, (_, index) => <span key={index} className={cn('h-2 w-[5px] rounded-[1px]', index < green ? 'bg-ok/80' : 'bg-danger/80')} />)}
    </span>
  )
}

/**
 * The files of a commit or of the uncommitted changes, as one list the keys walk: Up and Down choose a file, Enter
 * or Right opens its diff.
 */
export function FileList({ files, active, testId, itemTestId, listRef, onActive, onOpen, onBack }: {
  files: readonly PanelFile[]
  active: string | null
  testId: string
  itemTestId: string
  listRef: RefObject<HTMLDivElement>
  onActive: (path: string) => void
  onOpen: (path: string) => void
  /** Left in the list: one level back. */
  onBack?: () => void
}): JSX.Element {
  const index = active === null ? -1 : files.findIndex((file) => file.path === active)
  useEffect(() => {
    if (index < 0) return
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [index, listRef])
  return (
    <div
      ref={listRef}
      tabIndex={0}
      role="listbox"
      aria-label="Files"
      aria-activedescendant={index >= 0 ? `git-graph-file-${index}` : undefined}
      data-testid={testId}
      className="-mx-1 flex flex-col rounded-lg outline-none"
      // Coming to the list with none chosen chooses the first, so the keys have something to act on.
      onFocus={(event) => { if (event.target === event.currentTarget && index < 0 && files[0]) onActive(files[0].path) }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          const next = Math.max(0, Math.min(files.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
          if (files[next]) onActive(files[next]!.path)
        } else if ((event.key === 'Enter' || event.key === 'ArrowRight') && files[index]) {
          event.preventDefault()
          event.stopPropagation()
          onOpen(files[index]!.path)
        } else if (event.key === 'ArrowLeft' && onBack) {
          event.preventDefault()
          event.stopPropagation()
          onBack?.()
        }
      }}
    >
      {files.map((file, at) => {
        const slash = file.path.lastIndexOf('/') + 1
        return (
          <div
            key={file.path}
            id={`git-graph-file-${at}`}
            role="option"
            aria-selected={at === index}
            data-index={at}
            data-path={file.path}
            data-testid={itemTestId}
            title={`${file.from ? `${file.from} → ${file.path}` : file.path}\nOpen the diff`}
            onClick={() => onOpen(file.path)}
            className={cn('flex h-7 min-w-0 cursor-default items-center gap-2.5 rounded-md px-2 text-[12.5px]', at === index ? 'bg-active' : 'hover:bg-hover')}
          >
            <StatusMark status={file.status} />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-fg">{file.path.slice(slash)}</span>
              {slash > 0 && <span className="ml-2 text-[11.5px] text-fg-subtle">{file.path.slice(0, slash)}</span>}
            </span>
            <span className="inbox-code-font shrink-0 text-[11px]"><ChangeCounts additions={file.additions} deletions={file.deletions} binary={file.binary} /></span>
            <ChangeBar additions={file.additions} deletions={file.deletions} />
          </div>
        )
      })}
    </div>
  )
}

/**
 * One file's diff in a wide panel, with the way back (to the commit, in the graph) and the other files of the same
 * commit or change a step away (Ctrl+Up, Ctrl+Down).
 */
export function DiffPanel({ identity, label, note, file, position, readDiff, reloadKey, diffRef, onStepFile, onBack, onClose, closeLabel = 'Close the diff', hints, testId = 'git-graph-diff' }: {
  identity: string
  /** The commit's short hash, or "Uncommitted". */
  label: string
  note: string
  file: PanelFile
  position: { index: number; count: number }
  readDiff: (path: string) => Promise<InboxChangeDiff>
  reloadKey?: unknown
  diffRef: RefObject<HTMLDivElement>
  onStepFile: (by: -1 | 1) => void
  /** One level back (to the commit); without it the panel has no back button. */
  onBack?: () => void
  onClose: () => void
  closeLabel?: string
  /** The key hints at its foot, when they are not the graph's. */
  hints?: ReactNode
  testId?: string
}): JSX.Element {
  const slash = file.path.lastIndexOf('/') + 1
  return (
    <PanelCard label={`Diff of ${file.path}`} testId={testId}>
      <div className={cn(panelHeader, !onBack && 'pl-4')}>
        {onBack && (
          <button type="button" className={panelButton} title="Back to the commit (Esc)" aria-label="Back to the commit" onClick={onBack}>
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
        <span className="inbox-code-font shrink-0 text-[12px] text-fg-muted">{label}</span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
        <span className="min-w-0 truncate text-[12.5px]" title={file.path}>
          {slash > 0 && <span className="text-fg-subtle">{file.path.slice(0, slash)}</span>}
          <span className="font-medium text-fg">{file.path.slice(slash)}</span>
        </span>
        <StatusMark status={file.status} />
        <span className="inbox-code-font shrink-0 text-[11.5px]"><ChangeCounts additions={file.additions} deletions={file.deletions} binary={file.binary} /></span>
        <span className="flex-1" />
        <span className="flex shrink-0 items-center text-[12px] tabular-nums text-fg-muted">
          <button type="button" className={panelButton} disabled={position.index <= 0} title="Previous file (Ctrl+Up)" aria-label="Previous file" onClick={() => onStepFile(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span data-testid="git-graph-diff-position">{position.index + 1} / {position.count}</span>
          <button type="button" className={panelButton} disabled={position.index >= position.count - 1} title="Next file (Ctrl+Down)" aria-label="Next file" onClick={() => onStepFile(1)}>
            <ChevronRight className="h-4 w-4" />
          </button>
        </span>
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line-strong" />
        <button type="button" className={panelButton} title={`${closeLabel} (Esc)`} aria-label={closeLabel} onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="shrink-0 border-b border-line px-4 py-1.5 text-[11.5px] text-fg-subtle">{note}</p>
      <div
        ref={diffRef}
        tabIndex={0}
        data-testid="git-graph-diff-body"
        data-path={file.path}
        className="min-h-0 flex-1 overflow-auto outline-none"
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            event.stopPropagation()
            onStepFile(event.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      >
        <ChangeDiffBody identity={identity} file={file} reloadKey={reloadKey} readDiff={readDiff} />
      </div>
      <Hints>
        {hints ?? (
          <>
            <span className="flex items-center gap-1"><Kbd>Ctrl+↑</Kbd><Kbd>Ctrl+↓</Kbd> previous / next file</span>
            <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> in the list: other commit, same file</span>
            <span className="flex items-center gap-1"><Kbd>Esc</Kbd> back to the commit</span>
          </>
        )}
      </Hints>
    </PanelCard>
  )
}

