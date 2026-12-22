import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
  type ReactNode
} from 'react'
import { ClipboardPaste, Copy, FolderOpen, MessageSquarePlus, MessageSquareQuote, Plus } from 'lucide-react'
import type { FileTreeDropEntry } from '@shared/ipc'
import type {
  PtySize,
  Session
} from '@shared/types'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { ContextMenu, ContextMenuContent, ContextMenuHint, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTerminalSelectionActions } from '@/components/terminal-selection-actions'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'
import { directoryLeafName } from '@/lib/terminal-title'
import { INBOX_TERMINAL_SESSION_ID } from '@shared/inbox-terminal'
import { sandboxOfTerminal } from '@shared/sandbox-terminal'
import { dropTerminalReference, endTerminalReferenceDrag, moveTerminalReference } from '@/terminal/reference-drag'
import {
  attachSession,
  detachSession,
  fitSession,
  getSession
} from '@/terminal/sessions'
import {
  subscribeOsc52,
  type Osc52Notice,
  type Osc52Prompt,
  type PastePrompt
} from '@/terminal/osc52-notices'
import { pastePromptReasons } from '@/terminal/paste-review'
import { terminalMenuOnRightClick } from '@/terminal/clipboard'
import { terminalSizeAction } from '@/terminal/terminal-compat'
import {
  getTerminalSettings,
  subscribeTerminalSettings,
  type TerminalSettings
} from '@/terminal/terminal-settings'
import { getTerminalPalette } from '@/theme/themes'
import {
  isTerminalPaneClosable,
  MAX_TERMINAL_COUNT,
  TERMINAL_CARD_GAP_PX,
  TERMINAL_RESIZE_GAP_PX,
  swapTerminalPanes,
  terminalLayoutGeometry,
  terminalSplitRatio,
  type SessionTerminalLayout,
  type TerminalSplitSide,
  type TerminalPaneState,
  type TerminalResizeAxis,
} from '@/terminal/layout'
import {
  shouldExitTerminalFullscreen,
  terminalFullscreenPane
} from '@/terminal/fullscreen'
import {
  getTerminalPaneSwitchIndex,
  PANE_OVERLAY_DELAY_MS,
  terminalPaneSwitchTarget
} from '@/terminal/pane-switch'
import {
  fileDropUris,
  readFileTreeDrop,
  isFileDrop,
  terminalDropMode,
  terminalDropNotice,
  terminalDropQuotingNotice
} from '@/terminal/drop'
import { terminalPrimarySelectionMode } from '@/terminal/clipboard'
import { SessionTabStrip } from '@/components/SessionTabStrip'
import { TerminalPaneHeader } from '@/components/TerminalPaneHeader'
import { TerminalPaneOverlay } from '@/components/TerminalPaneOverlay'
import { TerminalStrike } from '@/components/TerminalStrike'
import { isShortcut } from '@/store/shortcuts'
import { formatChord } from '@shared/shortcuts'
import { sessionTabs } from '@/terminal/tabs'
import { useTerminalPlace } from '@/store/terminal-place'

const FALLBACK_SIZE: PtySize = { cols: 80, rows: 24 }
const noop = (): void => {}
const RESIZE_DEBOUNCE_MS = 100

function textInputHasFocus(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && (
    active.matches('input, textarea, select') || active.isContentEditable
  )
}

interface TerminalViewProps {
  session: Session
  activeTab: { id: string }
  terminalLayout: SessionTerminalLayout
  /**
   * Drawn inside another view, as the Inbox does in its sidebar: without the tab strip, which is in that view's header, and with keyboard
   * shortcuts that act only while the keyboard is in this view. The tab callbacks are not needed then.
   */
  embedded?: boolean
  onSelectTab?: (tabId: string) => void
  onAddTab?: () => void
  onTabRenameStart?: () => void
  onRenameTab?: (tabId: string, name: string) => void
  onCloseTab?: (tabId: string) => void
  onSplitPane: (terminalId: string, side: TerminalSplitSide) => void
  onLayoutResize: (splitId: string, ratio: number) => void
  onPaneOrderChange: (terminalIds: readonly string[]) => void
  onClosePane: (terminalId: string) => void
  onPaneFocus: (terminalId: string) => void
  onPaneTitleChange: (terminalId: string, title: string | null) => void
  /** Drawn under a pane's header, above its screen: the Inbox's approval bar for a command an agent asked for. */
  paneNotice?: (terminalId: string) => ReactNode
}

interface TerminalSurfaceProps {
  session: Session
  pane: TerminalPaneState
  onFocus: () => void
  isFullscreen: boolean
}

function osc52NoticeMessage(notice: Osc52Notice): string {
  if (notice.kind === 'too-large') {
    return 'Ignored a clipboard write from this terminal: the payload was too large.'
  }

  const characters = `${notice.preview.length} ${notice.preview.length === 1 ? 'character' : 'characters'}`
  if (notice.kind === 'written') return `A program set the clipboard (${characters}).`

  if (notice.reason === 'deny-policy') {
    return 'Blocked a clipboard write from this terminal. Change this in Settings, under Terminal.'
  }
  if (notice.reason === 'deny-stale') {
    return 'Blocked a clipboard write from this terminal: it did not follow anything you typed.'
  }
  return 'Blocked a clipboard write from a terminal that was not in the foreground.'
}

export function TerminalSurface({
  session: sourceSession,
  pane,
  onFocus,
  isFullscreen
}: TerminalSurfaceProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const scheduleSizeSyncRef = useRef<((forceResize?: boolean) => void) | null>(null)
  const previousFullscreenRef = useRef<boolean | null>(null)
  const dragDepthRef = useRef(0)
  const dropQueueRef = useRef(Promise.resolve())
  const dropNoticeTimerRef = useRef<number | undefined>(undefined)
  const clipboardNoticeTimerRef = useRef<number | undefined>(undefined)
  const [fileDragOver, setFileDragOver] = useState(false)
  const [dropNotice, setDropNotice] = useState<string | null>(null)
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null)
  const [osc52Prompt, setOsc52Prompt] = useState<Osc52Prompt | null>(null)
  const [pastePrompt, setPastePrompt] = useState<PastePrompt | null>(null)
  const [launchError, setLaunchError] = useState<string | null>(null)
  const [launchAttempt, setLaunchAttempt] = useState(0)
  const setStatus = useWorkspace((state) => state.setStatus)
  const platform = useWorkspace((state) => state.platform)
  const hostPlatform = platform?.platform ?? 'win32'
  const mod = hostPlatform === 'darwin' ? 'Cmd' : 'Ctrl'
  const selectionActions = useTerminalSelectionActions()
  // The text that was selected when the right-click menu opened, and what the menu was asked to do with it. The
  // menu takes the keyboard while it is open, so the action runs once it has closed and given the focus back.
  const [menuText, setMenuText] = useState('')
  const menuAction = useRef<'copy' | 'paste' | 'send' | 'send-new' | null>(null)
  const primarySelectionMode = terminalPrimarySelectionMode(
    platform?.platform ?? 'other',
    sourceSession.kind
  )

  const announceDrop = (message: string): void => {
    setDropNotice(message)
    window.clearTimeout(dropNoticeTimerRef.current)
    dropNoticeTimerRef.current = window.setTimeout(() => {
      setDropNotice(null)
      dropNoticeTimerRef.current = undefined
    }, 3500)
  }

  // Clipboard activity driven by terminal output is always announced in the
  // pane that caused it, so a write can never happen entirely unseen.
  useEffect(() => {
    const announceClipboard = (message: string): void => {
      setClipboardNotice(message)
      window.clearTimeout(clipboardNoticeTimerRef.current)
      clipboardNoticeTimerRef.current = window.setTimeout(() => {
        setClipboardNotice(null)
        clipboardNoticeTimerRef.current = undefined
      }, 5000)
    }

    const unsubscribe = subscribeOsc52(pane.terminalId, (event) => {
      if (event.kind === 'prompt') {
        setOsc52Prompt(event.prompt)
        return
      }
      if (event.kind === 'prompt-cleared') {
        setOsc52Prompt(null)
        return
      }
      if (event.kind === 'paste-prompt') {
        setPastePrompt(event.prompt)
        return
      }
      if (event.kind === 'paste-prompt-cleared') {
        setPastePrompt(null)
        return
      }
      announceClipboard(osc52NoticeMessage(event.notice))
    })

    return () => {
      unsubscribe()
      window.clearTimeout(clipboardNoticeTimerRef.current)
      setOsc52Prompt(null)
      setPastePrompt(null)
      setClipboardNotice(null)
    }
  }, [pane.terminalId])

  const enqueueFileDrop = (
    files: File[],
    uriList: string[],
    mode: 'shell' | 'tui',
    treeEntry?: FileTreeDropEntry,
  ): void => {
    const task = async (): Promise<void> => {
      try {
        const result = await window.api.pty.dropFiles({
          terminalId: pane.terminalId,
          files,
          uriList,
          treeEntry,
          mode
        })
        const terminal = getSession(pane.terminalId)
        if (result.insertions.length > 0 && terminal) {
          terminal.term.focus()
          for (const insertion of result.insertions) terminal.term.paste(insertion)
        }

        if (result.rejections.length > 0) announceDrop(terminalDropNotice(result.rejections))
        else if (result.quotedForSafety) announceDrop(terminalDropQuotingNotice(result.quotedForSafety))
      } catch (error) {
        console.warn('[terminal] file drop failed:', error)
        announceDrop('Could not add the dropped files to this terminal.')
      }
    }

    dropQueueRef.current = dropQueueRef.current.then(task, task)
  }

  const handleDragEnter = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isFileDrop(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    dragDepthRef.current += 1
    setFileDragOver(true)
  }

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isFileDrop(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setFileDragOver(true)
  }

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isFileDrop(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setFileDragOver(false)
  }

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isFileDrop(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setFileDragOver(false)

    const files = Array.from(event.dataTransfer.files)
    const treeEntry = readFileTreeDrop(event.dataTransfer)
    if (files.length > 0 || treeEntry) {
      onFocus()
      const terminal = getSession(pane.terminalId)
      const mode = terminalDropMode(terminal?.term.buffer.active.type ?? 'normal')
      const uriList = fileDropUris(event.dataTransfer.getData('text/uri-list'))
      enqueueFileDrop(files, uriList, mode, treeEntry ?? undefined)
    }
  }

  useEffect(() => {
    const resetDrag = (): void => {
      dragDepthRef.current = 0
      setFileDragOver(false)
    }
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('drop', resetDrag)
    window.addEventListener('blur', resetDrag)
    return () => {
      window.clearTimeout(dropNoticeTimerRef.current)
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
      window.removeEventListener('blur', resetDrag)
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    setLaunchError(null)

    // Re-parents the existing terminal, or builds it on first view of this session.
    const terminal = attachSession(pane.terminalId, host, { primarySelectionMode })
    let cancelled = false
    let ensured = false
    let previousSize: PtySize | null = null
    let ensurePromise: Promise<void> | null = null
    let retry: number | undefined
    let debounce: number | undefined
    let forceResize = false
    let launchFailed = false

    const syncSize = (): void => {
      if (cancelled || launchFailed) return
      const action = terminalSizeAction(fitSession(terminal), ensured, previousSize, forceResize)
      if (action.type === 'wait') {
        if (!ensured && retry === undefined) {
          retry = window.setTimeout(() => {
            retry = undefined
            syncSize()
          }, RESIZE_DEBOUNCE_MS)
        }
        return
      }

      if (action.type === 'ensure') {
        ensured = true
        previousSize = action.size
        ensurePromise = window.api.pty.ensure({
          terminalId: pane.terminalId,
          sessionId: sourceSession.id,
          size: action.size,
          palette: getTerminalPalette(terminal.themeId)
        }).then((status) => {
          if (cancelled) return
          setLaunchError(null)
          setStatus(pane.terminalId, status)
          if (!textInputHasFocus()) terminal.term.focus()
        }).catch((error: unknown) => {
          console.error('[terminal] PTY ensure failed:', error)
          if (!cancelled) {
            setLaunchError(ipcErrorMessage(error, 'Could not start this terminal.'))
          }
          ensured = false
          previousSize = null
          launchFailed = true
          window.clearTimeout(retry)
          retry = undefined
        }).finally(() => {
          ensurePromise = null
          if (!cancelled && !launchFailed) syncSize()
        })
        return
      }

      if (ensurePromise) {
        return
      }

      previousSize = action.size
      forceResize = false
      void window.api.pty.resize({ terminalId: pane.terminalId, size: action.size })
    }

    const scheduleSizeSync = (requestForceResize = false): void => {
      forceResize ||= requestForceResize
      window.clearTimeout(debounce)
      debounce = window.setTimeout(() => {
        debounce = undefined
        syncSize()
      }, RESIZE_DEBOUNCE_MS)
    }

    const observer = new ResizeObserver(() => {
      // Resizing on every observer callback would flood the PTY with SIGWINCH
      // and leave TUIs redrawing against a stale geometry.
      scheduleSizeSync()
    })
    const onWindowResize = (): void => scheduleSizeSync()

    scheduleSizeSyncRef.current = scheduleSizeSync
    observer.observe(host)
    window.addEventListener('resize', onWindowResize)
    const frame = requestAnimationFrame(syncSize)

    return () => {
      cancelled = true
      if (scheduleSizeSyncRef.current === scheduleSizeSync) scheduleSizeSyncRef.current = null
      cancelAnimationFrame(frame)
      window.clearTimeout(debounce)
      window.clearTimeout(retry)
      observer.disconnect()
      window.removeEventListener('resize', onWindowResize)
      // Detach only: the process, its scrollback and its cursor all stay alive.
      detachSession(pane.terminalId)
    }
  }, [launchAttempt, pane.terminalId, primarySelectionMode, setStatus, sourceSession.id])

  useEffect(() => {
    const previousFullscreen = previousFullscreenRef.current
    previousFullscreenRef.current = isFullscreen
    if (previousFullscreen === null || previousFullscreen === isFullscreen) return

    const frame = window.requestAnimationFrame(() => {
      scheduleSizeSyncRef.current?.(true)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [isFullscreen])

  const openMenu = (event: ReactMouseEvent<HTMLElement>): void => {
    const terminal = getSession(pane.terminalId)?.term
    // A program using the mouse gets the click, unless Shift is held; the menu stays shut and nothing is prevented.
    if (!terminal || !terminalMenuOnRightClick(terminal.modes.mouseTrackingMode, event.shiftKey)) {
      event.preventDefault()
      return
    }
    menuAction.current = null
    setMenuText(terminal.hasSelection() ? terminal.getSelection() : '')
  }
  const closeMenu = (event: Event): void => {
    // Without this the focus would go to the element the menu was opened from, not into the terminal.
    event.preventDefault()
    const action = menuAction.current
    menuAction.current = null
    if (action === 'send') {
      selectionActions?.send(menuText)
      return
    }
    if (action === 'send-new') {
      selectionActions?.sendNew(menuText)
      return
    }
    getSession(pane.terminalId)?.term.focus()
    // The system pastes into the focused field, which is the terminal's own, as Ctrl+V does.
    if (action === 'paste') void window.api.clipboard.paste().catch(() => undefined)
  }

  return (
    <ContextMenu>
    <ContextMenuTrigger asChild onContextMenu={openMenu}>
    <div
      ref={hostRef}
      className="terminal-host relative min-h-0 flex-1 overflow-hidden"
      onFocus={onFocus}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {launchError && (
        <div
          className="pointer-events-auto absolute inset-x-3 top-3 z-20 rounded-md border border-danger/40 bg-panel/95 p-3 text-xs text-danger shadow-lg"
          data-testid="terminal-launch-error"
          role="alert"
        >
          <p>{launchError}</p>
          <p className="mt-1 text-fg-subtle">
            Check that the selected directory is available, then try again.
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="mt-2"
            onClick={() => {
              setLaunchError(null)
              setLaunchAttempt((attempt) => attempt + 1)
            }}
          >
            Retry
          </Button>
        </div>
      )}
      {fileDragOver && (
        <div
          className="terminal-file-drop-preview pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-accent bg-bg/80 text-sm font-medium text-fg"
          data-testid="terminal-file-drop-overlay"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent/15 text-accent">
            <FolderOpen className="h-6 w-6" />
          </span>
          <span>Drop file or folder to insert its path</span>
          <span className="text-xs font-normal text-fg-muted">Paste into this terminal</span>
        </div>
      )}
      {(dropNotice || clipboardNotice || osc52Prompt || pastePrompt) && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-30 flex max-w-[calc(100%-1.5rem)] flex-col gap-2">
          {dropNotice && (
            <div
              className="rounded-md border border-border bg-panel/95 px-3 py-2 text-xs text-muted-fg shadow-lg"
              role="status"
              aria-live="polite"
            >
              {dropNotice}
            </div>
          )}
          {clipboardNotice && (
            <div
              className="rounded-md border border-border bg-panel/95 px-3 py-2 text-xs text-muted-fg shadow-lg"
              role="status"
              aria-live="polite"
              data-testid="terminal-osc52-notice"
            >
              {clipboardNotice}
            </div>
          )}
          {pastePrompt && (
            <div
              className="pointer-events-auto rounded-md border border-line-strong bg-panel px-3 py-2 text-xs text-fg-muted shadow-lg"
              role="alertdialog"
              aria-label="Check this paste"
              data-testid="terminal-paste-prompt"
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                event.stopPropagation()
                pastePrompt.cancel()
              }}
            >
              <p className="font-medium text-fg">Check this paste before it reaches the terminal</p>
              <div
                className="mt-1 max-h-48 overflow-auto whitespace-pre rounded border border-line bg-elevated px-2 py-1 font-mono text-fg-subtle"
                data-testid="terminal-paste-preview"
              >
                {pastePrompt.review.lines.map((line, index) => (
                  <div key={index}>
                    {line.length === 0 ? '\u00a0' : line.map((segment, part) => segment.marked
                      ? <mark key={part} className="rounded-sm bg-danger/20 px-0.5 text-danger">{segment.text}</mark>
                      : <span key={part}>{segment.text}</span>)}
                  </div>
                ))}
                {pastePrompt.review.truncated && <div>…</div>}
              </div>
              {pastePromptReasons(pastePrompt.review).map((reason) => (
                <p key={reason} className="mt-1 font-medium text-danger">{reason}</p>
              ))}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => pastePrompt.paste()} data-testid="terminal-paste-confirm">
                  Paste
                </Button>
                <Button size="sm" variant="ghost" autoFocus onClick={() => pastePrompt.cancel()} data-testid="terminal-paste-cancel">
                  Cancel
                </Button>
              </div>
            </div>
          )}
          {osc52Prompt && (
            <div
              className="pointer-events-auto rounded-md border border-line-strong bg-panel px-3 py-2 text-xs text-fg-muted shadow-lg"
              role="alertdialog"
              aria-label="Clipboard write requested by a terminal program"
              data-testid="terminal-osc52-prompt"
            >
              <p className="font-medium text-fg">A program wants to set the clipboard</p>
              <p className="mt-1 break-all font-mono text-fg-subtle">
                {osc52Prompt.preview.preview}
                {osc52Prompt.preview.truncated ? '…' : ''}
              </p>
              <p className="mt-1 text-fg-subtle">
                {osc52Prompt.preview.length}
                {osc52Prompt.preview.length === 1 ? ' character' : ' characters'}
              </p>
              {osc52Prompt.sandboxed && (
                <p className="mt-1 text-fg-subtle" data-testid="terminal-osc52-sandbox">
                  This terminal runs in a sandbox, so MDE asks every time.
                </p>
              )}
              {osc52Prompt.preview.endsWithNewline && (
                <p className="mt-1 font-medium text-danger">
                  Ends with a newline: pasting this into a shell runs it immediately.
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => osc52Prompt.approve('once')}>
                  Allow once
                </Button>
                {!osc52Prompt.sandboxed && (
                  <Button size="sm" variant="secondary" onClick={() => osc52Prompt.approve('terminal')}>
                    Allow in this terminal
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => osc52Prompt.deny()}>
                  Block
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
    </ContextMenuTrigger>
    <ContextMenuContent onCloseAutoFocus={closeMenu} data-testid="terminal-menu">
      <ContextMenuItem
        disabled={!menuText}
        data-testid="terminal-menu-copy"
        onSelect={() => {
          menuAction.current = 'copy'
          void window.api.clipboard.writeText(menuText).catch((error: unknown) => {
            console.warn('[terminal] menu clipboard copy failed:', error)
          })
        }}
      >
        <Copy />
        Copy
        <ContextMenuHint>{formatChord(`${mod}+C`, hostPlatform)}</ContextMenuHint>
      </ContextMenuItem>
      <ContextMenuItem data-testid="terminal-menu-paste" onSelect={() => { menuAction.current = 'paste' }}>
        <ClipboardPaste />
        Paste
        <ContextMenuHint>{formatChord(`${mod}+V`, hostPlatform)}</ContextMenuHint>
      </ContextMenuItem>
      {selectionActions && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={!menuText || !selectionActions.canSend}
            data-testid="terminal-menu-send"
            onSelect={() => { menuAction.current = 'send' }}
          >
            <MessageSquareQuote />
            Send to current thread
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!menuText}
            data-testid="terminal-menu-send-new"
            onSelect={() => { menuAction.current = 'send-new' }}
          >
            <MessageSquarePlus />
            Send to new thread
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
    </ContextMenu>
  )
}

function RestartConfirmDialog({
  open,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="restart-terminal-confirmation">
        <AlertDialogTitle>Restart terminal?</AlertDialogTitle>
        <AlertDialogDescription>
          Restarting this terminal will interrupt any running command or OpenCode task. This cannot be undone.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Restart terminal</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function TerminalPane({
  session,
  pane,
  terminalLayout,
  onClose,
  onFocus,
  isFullscreen,
  onToggleFullscreen,
  onTitleChange,
  reorderState = 'none',
  paneOverlayVisible = false,
  paneOverlayNumber = null,
  paneOverlayActive = false,
  splitControlsVisible = false,
  cards = false,
  notice,
  onSplit,
}: {
  session: Session
  pane: TerminalPaneState
  terminalLayout: SessionTerminalLayout
  onClose: () => void
  onFocus: () => void
  isFullscreen: boolean
  onToggleFullscreen: () => void
  onTitleChange: (title: string | null) => void
  reorderState?: 'none' | 'candidate' | 'active' | 'target'
  paneOverlayVisible?: boolean
  paneOverlayNumber?: number | null
  paneOverlayActive?: boolean
  splitControlsVisible?: boolean
  /** Drawn under the header, above the screen. */
  notice?: ReactNode
  /** Draw the pane as a rounded card that stands out when it is the active one (the card layout setting). */
  cards?: boolean
  onSplit: (side: TerminalSplitSide) => void
}): JSX.Element {
  const clearExit = useWorkspace((state) => state.clearExit)
  const setStatus = useWorkspace((state) => state.setStatus)
  const exit = useWorkspace((state) => state.exits[pane.terminalId])
  const [restartConfirmationOpen, setRestartConfirmationOpen] = useState(false)

  const restart = async (): Promise<void> => {
    const terminal = getSession(pane.terminalId)
    terminal?.term.reset()
    const size = (terminal && fitSession(terminal)) || FALLBACK_SIZE
    clearExit(pane.terminalId)
    try {
      const status = await window.api.pty.restart({
        terminalId: pane.terminalId,
        sessionId: session.id,
        size,
        palette: getTerminalPalette(terminal?.themeId ?? getTerminalSettings().theme)
      })
      setStatus(pane.terminalId, status)
    } catch (error) {
      console.error('[terminal] PTY restart failed:', error)
      setStatus(pane.terminalId, 'none')
    }
  }

  const requestRestart = (): void => {
    setRestartConfirmationOpen(true)
  }

  const confirmRestart = (): void => {
    setRestartConfirmationOpen(false)
    void restart()
  }

  // With a single pane there is nothing to tell the active one from, so the card layout highlights only among several.
  const cardActive = cards && paneOverlayActive && terminalLayout.panes.length > 1
  // A shell inside a sandbox is framed in the sandbox colour, unless the frame shows something else just now.
  const sandboxed = sandboxOfTerminal(pane.terminalId) !== null
  const borderClass = reorderState === 'active'
    ? 'border-accent'
    : reorderState === 'candidate' || reorderState === 'target'
      ? 'border-accent/70'
      : cards
        ? cardActive ? 'border-accent' : sandboxed ? 'border-warn/50' : 'border-line-strong'
        : paneOverlayVisible && paneOverlayActive
          ? 'border-accent'
          : sandboxed ? 'border-warn/50' : 'border-line'

  return (
    <div
      onPointerDown={onFocus}
      onFocusCapture={onFocus}
      data-testid="terminal-pane"
      data-card={cards ? 'true' : 'false'}
      data-active={cardActive ? 'true' : 'false'}
      data-sandbox={sandboxed ? 'true' : undefined}
      className={cn(
        'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden border bg-bg',
        borderClass,
        cards && 'rounded-lg transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none',
        cards && (cardActive ? 'shadow-[0_0_12px_-3px_color-mix(in_srgb,var(--color-accent)_45%,transparent)]' : 'shadow-sm'),
        reorderState === 'active' && 'opacity-45'
      )}
    >
      <TerminalPaneHeader
        session={session}
        pane={pane}
        terminalLayout={terminalLayout}
        focused={paneOverlayActive}
        card={cards}
        isFullscreen={isFullscreen}
        onToggleFullscreen={onToggleFullscreen}
        onTitleChange={onTitleChange}
        onRestart={requestRestart}
        onClose={onClose}
        onSplit={onSplit}
      />
      {exit && (
        <div
          className="flex shrink-0 items-center gap-3 border-b border-danger/30 bg-danger/10 px-3 py-1.5"
          data-testid="terminal-pane-exit"
        >
          <span className="text-xs text-danger">
            Process exited (code {exit.exitCode}
            {exit.signal ? `, signal ${exit.signal}` : ''})
          </span>
          <Button variant="secondary" size="sm" className="ml-auto" onClick={requestRestart}>
            Restart
          </Button>
        </div>
      )}
      {notice}
      <TerminalSurface
        session={session}
        pane={pane}
        onFocus={onFocus}
        isFullscreen={isFullscreen}
      />
      <TerminalStrike terminalId={pane.terminalId} />
      <TerminalPaneOverlay
        visible={paneOverlayVisible}
        number={paneOverlayNumber}
        active={paneOverlayActive}
        isFullscreen={isFullscreen}
      />
      {splitControlsVisible && (
        <div aria-label="Add terminal" role="group" data-testid="terminal-split-controls">
          {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
            <button
              key={side}
              type="button"
              aria-label={`Add terminal ${side === 'top' ? 'above' : side === 'bottom' ? 'below' : `to the ${side}`}`}
              title={`Add terminal ${side === 'top' ? 'above' : side === 'bottom' ? 'below' : `to the ${side}`}`}
              data-testid={`terminal-split-${side}`}
              className={`absolute z-30 flex h-7 w-7 items-center justify-center rounded border border-accent/60 bg-panel text-accent shadow-md hover:bg-accent hover:text-bg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                side === 'left' ? 'left-1 top-1/2 -translate-y-1/2'
                  : side === 'right' ? 'right-1 top-1/2 -translate-y-1/2'
                    : side === 'top' ? 'left-1/2 top-8 -translate-x-1/2'
                      : 'bottom-1 left-1/2 -translate-x-1/2'
              }`}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                event.stopPropagation()
                onSplit(side)
              }}
              onClick={(event) => {
                // Keyboard activation; pointer activation happens before a macOS Ctrl-click context menu.
                if (event.detail === 0) onSplit(side)
              }}
              onContextMenu={(event) => event.preventDefault()}
            >
              <Plus className="h-4 w-4" />
            </button>
          ))}
        </div>
      )}
      {reorderState === 'target' && (
        <div
          aria-hidden="true"
          className="terminal-pane-drop-preview pointer-events-none absolute inset-1 z-40"
          data-testid="terminal-pane-drop-preview"
        />
      )}
      <RestartConfirmDialog
        open={restartConfirmationOpen}
        onOpenChange={setRestartConfirmationOpen}
        onConfirm={confirmRestart}
      />
    </div>
  )
}

interface TerminalReorderPoint {
  clientX: number
  clientY: number
}

interface TerminalReorderDragState {
  pointerId: number
  sourceTerminalId: string
  originalPanes: TerminalPaneState[]
  targetTerminalId: string | null
  pendingPoint?: TerminalReorderPoint
  frame?: number
  previousCursor: string
  previousUserSelect: string
}

function terminalReorderModifierActive(event: {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}): boolean {
  return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
}

function terminalPaneSlotAtPoint(
  container: HTMLDivElement,
  clientX: number,
  clientY: number
): number | null {
  const element = document.elementFromPoint(clientX, clientY)
  if (!element || !container.contains(element)) return null

  const slot = element.closest<HTMLElement>('[data-terminal-pane-slot]')
  if (!slot || !container.contains(slot)) return null

  const index = Number(slot.dataset.terminalPaneSlot)
  return Number.isInteger(index) ? index : null
}

function pointInside(element: HTMLElement | null, point: TerminalReorderPoint): boolean {
  if (!element) return false
  const rect = element.getBoundingClientRect()
  return point.clientX >= rect.left && point.clientX <= rect.right && point.clientY >= rect.top && point.clientY <= rect.bottom
}

function restoreTerminalReorderStyles(drag: TerminalReorderDragState): void {
  document.body.style.cursor = drag.previousCursor
  document.body.style.userSelect = drag.previousUserSelect
}

interface TerminalResizeHandleProps {
  splitId: string
  axis: TerminalResizeAxis
  ratio: number
  /** The space the panes leave between them, which the divider is centered in. */
  gap: number
  /** Card layout: the divider shows as a rounded bar in the wider gap. */
  cards: boolean
  style: CSSProperties
  onResize: (ratio: number) => void
}

interface TerminalDragState {
  pointerId: number
  pendingRatio: number
  frame?: number
  previousCursor: string
  previousUserSelect: string
}

function TerminalResizeHandle({
  splitId,
  axis,
  ratio,
  gap,
  cards,
  style,
  onResize
}: TerminalResizeHandleProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<TerminalDragState | null>(null)

  const restoreDocumentStyles = (drag: TerminalDragState): void => {
    document.body.style.cursor = drag.previousCursor
    document.body.style.userSelect = drag.previousUserSelect
  }

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    onResize(drag.pendingRatio)
    dragRef.current = null
    restoreDocumentStyles(drag)

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  useEffect(() => {
    return () => {
      const drag = dragRef.current
      if (!drag) return
      if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
      restoreDocumentStyles(drag)
    }
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const container = containerRef.current
    if (!container || event.button !== 0) return

    event.preventDefault()
    event.stopPropagation()
    dragRef.current = {
      pointerId: event.pointerId,
      pendingRatio: ratio,
      previousCursor: document.body.style.cursor,
      previousUserSelect: document.body.style.userSelect
    }
    document.body.style.cursor = axis === 'column' ? 'col-resize' : 'row-resize'
    document.body.style.userSelect = 'none'
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    const container = containerRef.current
    if (!drag || drag.pointerId !== event.pointerId || !container) return

    event.preventDefault()
    const bounds = container.getBoundingClientRect()
    const pointerPosition = axis === 'column'
      ? event.clientX - bounds.left
      : event.clientY - bounds.top
    const trackSize = axis === 'column' ? bounds.width : bounds.height
    drag.pendingRatio = terminalSplitRatio(pointerPosition, trackSize, undefined, gap)

    if (drag.frame !== undefined) return
    drag.frame = requestAnimationFrame(() => {
      const current = dragRef.current
      if (!current) return
      current.frame = undefined
      onResize(current.pendingRatio)
    })
  }

  const lineClass = cards
    ? axis === 'column' ? 'h-full w-0.5 rounded-full' : 'h-0.5 w-full rounded-full'
    : axis === 'column' ? 'h-full w-px' : 'h-px w-full'
  const handleClass = axis === 'column'
    ? 'h-full w-2 -translate-x-1/2 cursor-col-resize flex-col'
    : 'h-2 w-full -translate-y-1/2 cursor-row-resize flex-row'

  const position = `calc(${ratio * 100}% + ${gap / 2 - ratio * gap}px)`
  return (
    <div ref={containerRef} className="pointer-events-none absolute" style={style}>
      <div
        role="separator"
        aria-label={axis === 'column' ? 'Resize terminal columns' : 'Resize terminal rows'}
        aria-orientation={axis === 'column' ? 'vertical' : 'horizontal'}
        data-testid={`terminal-resize-${splitId}`}
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        onKeyDown={(event) => {
          const decrease = axis === 'column' ? 'ArrowLeft' : 'ArrowUp'
          const increase = axis === 'column' ? 'ArrowRight' : 'ArrowDown'
          if (event.key !== decrease && event.key !== increase) return
          event.preventDefault()
          event.stopPropagation()
          const bounds = containerRef.current?.getBoundingClientRect()
          const size = bounds ? axis === 'column' ? bounds.width : bounds.height : 0
          const target = ratio + (event.key === decrease ? -0.02 : 0.02)
          onResize(size > 0 ? terminalSplitRatio(target * (size - gap) + gap / 2, size, undefined, gap) : Math.max(0.05, Math.min(0.95, target)))
        }}
        className={`group pointer-events-auto absolute z-20 flex touch-none items-center justify-center ${handleClass}`}
        style={axis === 'column' ? { left: position, top: 0 } : { top: position, left: 0 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
      >
        <span className={`bg-transparent transition-colors group-hover:bg-accent group-focus-visible:bg-accent ${lineClass}`} />
      </div>
    </div>
  )
}

export function TerminalView({
  session: selectedSession,
  activeTab,
  terminalLayout,
  embedded = false,
  onSelectTab = noop,
  onAddTab = noop,
  onTabRenameStart = noop,
  onRenameTab = noop,
  onCloseTab = noop,
  onSplitPane,
  onLayoutResize,
  onPaneOrderChange,
  onClosePane,
  onPaneFocus,
  onPaneTitleChange,
  paneNotice
}: TerminalViewProps): JSX.Element {
  const [splitModifierHeld, setSplitModifierHeld] = useState(false)
  const [reorderModifierHeld, setReorderModifierHeld] = useState(false)
  const [hoveredPaneId, setHoveredPaneId] = useState<string | null>(null)
  const [reorderSourceId, setReorderSourceId] = useState<string | null>(null)
  const [reorderTargetId, setReorderTargetId] = useState<string | null>(null)
  const [fullscreenTerminalId, setFullscreenTerminalId] = useState<string | null>(null)
  const [terminalSettings, setTerminalSettings] = useState<TerminalSettings>(() => getTerminalSettings())
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  /** Whether a key press is this view's to act on: any, in the Sessions view; only ones typed inside it, when embedded. */
  const handlesKey = useCallback(
    (event: KeyboardEvent): boolean =>
      !embedded || (event.target instanceof Node && rootRef.current?.contains(event.target) === true),
    [embedded]
  )
  const reorderDragRef = useRef<TerminalReorderDragState | null>(null)
  const focusedTerminalIdRef = useRef<string | null>(null)
  const [focusedTerminalId, setFocusedTerminalId] = useState<string | null>(null)
  const [paneOverlayVisible, setPaneOverlayVisible] = useState(false)
  const paneOverlayTimerRef = useRef<number | undefined>(undefined)

  const cancelPaneOverlayTimer = useCallback((): void => {
    window.clearTimeout(paneOverlayTimerRef.current)
    paneOverlayTimerRef.current = undefined
  }, [])

  const hidePaneOverlay = useCallback((): void => {
    cancelPaneOverlayTimer()
    setPaneOverlayVisible(false)
  }, [cancelPaneOverlayTimer])

  useEffect(() => {
    return subscribeTerminalSettings(() => setTerminalSettings(getTerminalSettings()))
  }, [])

  useEffect(() => {
    focusedTerminalIdRef.current = null
    setFocusedTerminalId(null)
    setSplitModifierHeld(false)
    setFullscreenTerminalId(null)
  }, [activeTab.id, selectedSession.id])

  const requestClosePane = (terminalId: string): void => {
    if (!isTerminalPaneClosable(terminalLayout.panes, terminalId)) return
    setFullscreenTerminalId(null)
    onClosePane(terminalId)
  }

  const cancelReorder = useCallback((): void => {
    const drag = reorderDragRef.current
    if (!drag) {
      setReorderSourceId(null)
      setReorderTargetId(null)
      return
    }

    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    endTerminalReferenceDrag()
    const grid = gridRef.current
    reorderDragRef.current = null
    setReorderSourceId(null)
    setReorderTargetId(null)
    restoreTerminalReorderStyles(drag)

    if (grid?.hasPointerCapture(drag.pointerId)) {
      grid.releasePointerCapture(drag.pointerId)
    }
  }, [])

  // Only the Inbox terminal's panes can be put into a message.
  const referenceable = selectedSession.id === INBOX_TERMINAL_SESSION_ID
  /** A pane's title as its header shows it. */
  const paneTitle = (terminalId: string): string =>
    terminalLayout.panes.find((pane) => pane.terminalId === terminalId)?.title?.trim()
    || (directoryLeafName(useWorkspace.getState().terminalDirectories[terminalId]) ?? 'terminal')

  // Panes stay in place while dragging; only the dashed target preview follows the pointer.
  const updateReorderTarget = (drag: TerminalReorderDragState, point: TerminalReorderPoint): void => {
    const grid = gridRef.current
    const targetSlot = grid ? terminalPaneSlotAtPoint(grid, point.clientX, point.clientY) : null
    const targetPane = targetSlot === null ? undefined : drag.originalPanes[targetSlot]
    const targetTerminalId = targetPane && targetPane.terminalId !== drag.sourceTerminalId
      ? targetPane.terminalId
      : null

    // An Inbox terminal pane carried out of the terminal can be dropped into a message (reference-drag.ts).
    if (referenceable) moveTerminalReference(paneTitle(drag.sourceTerminalId), point.clientX, point.clientY, pointInside(grid, point))

    if (targetTerminalId === drag.targetTerminalId) return
    drag.targetTerminalId = targetTerminalId
    setReorderTargetId(targetTerminalId)
  }

  const beginReorder = (event: ReactPointerEvent<HTMLDivElement>, terminalId: string): void => {
    if (
      event.pointerType !== 'mouse' ||
      !event.isPrimary ||
      event.button !== 0 ||
      !terminalReorderModifierActive(event) ||
      reorderDragRef.current
    ) {
      return
    }

    const target = event.target
    if (
      target instanceof Element &&
      target.closest('button, input, textarea, select, a, [role="separator"], [role="menu"]')
    ) {
      return
    }

    const grid = gridRef.current
    if (!grid) return

    event.preventDefault()
    event.stopPropagation()
    hidePaneOverlay()
    const drag: TerminalReorderDragState = {
      pointerId: event.pointerId,
      sourceTerminalId: terminalId,
      originalPanes: [...terminalLayout.panes],
      targetTerminalId: null,
      previousCursor: document.body.style.cursor,
      previousUserSelect: document.body.style.userSelect
    }
    reorderDragRef.current = drag
    setReorderSourceId(terminalId)
    setReorderTargetId(null)
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
    grid.setPointerCapture(event.pointerId)
  }

  const moveReorder = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = reorderDragRef.current
    const grid = gridRef.current
    if (!grid) return

    if (!drag) {
      if (event.pointerType !== 'mouse') return
      const slot = terminalPaneSlotAtPoint(grid, event.clientX, event.clientY)
      setHoveredPaneId(slot === null ? null : terminalLayout.panes[slot]?.terminalId ?? null)
      return
    }

    if (drag.pointerId !== event.pointerId) return
    event.preventDefault()
    drag.pendingPoint = { clientX: event.clientX, clientY: event.clientY }

    if (drag.frame !== undefined) return
    drag.frame = requestAnimationFrame(() => {
      const current = reorderDragRef.current
      if (!current) return
      current.frame = undefined
      if (current.pendingPoint) updateReorderTarget(current, current.pendingPoint)
    })
  }

  const finishReorder = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = reorderDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    event.preventDefault()
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    drag.frame = undefined
    updateReorderTarget(drag, {
      clientX: event.clientX,
      clientY: event.clientY
    })
    const { targetTerminalId } = drag
    const grid = gridRef.current
    if (referenceable && !targetTerminalId && !pointInside(grid, event)) {
      const dropped = dropTerminalReference({ terminalId: drag.sourceTerminalId, title: paneTitle(drag.sourceTerminalId), clientX: event.clientX, clientY: event.clientY })
      // The message box it went into may lie under the terminal.
      if (dropped) useTerminalPlace.getState().uncover()
    } else {
      endTerminalReferenceDrag()
    }
    reorderDragRef.current = null
    setReorderSourceId(null)
    setReorderTargetId(null)
    restoreTerminalReorderStyles(drag)

    if (grid?.hasPointerCapture(drag.pointerId)) {
      grid.releasePointerCapture(drag.pointerId)
    }
    if (targetTerminalId) {
      onPaneOrderChange(
        swapTerminalPanes(drag.originalPanes, drag.sourceTerminalId, targetTerminalId)
          .map((pane) => pane.terminalId)
      )
    }
  }

  useEffect(() => {
    const update = (event: KeyboardEvent): void => {
      const target = event.target
      const editing = target instanceof Element && target.closest('input, textarea, [contenteditable="true"]') &&
        !target.closest('.terminal-host')
      setSplitModifierHeld(event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey &&
        handlesKey(event) && !editing && !document.querySelector('[role="dialog"], [role="alertdialog"]'))
    }
    const clear = (): void => setSplitModifierHeld(false)
    const onFocus = (event: FocusEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if ((embedded && !rootRef.current?.contains(target)) ||
        (target.closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="alertdialog"]') &&
          !target.closest('.terminal-host'))) clear()
    }
    document.addEventListener('focusin', onFocus)
    window.addEventListener('keydown', update, true)
    window.addEventListener('keyup', update, true)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      window.removeEventListener('keydown', update, true)
      window.removeEventListener('keyup', update, true)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
      document.removeEventListener('focusin', onFocus)
    }
  }, [handlesKey, embedded])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && reorderDragRef.current) {
        event.preventDefault()
        event.stopPropagation()
        cancelReorder()
        return
      }
      const held = terminalReorderModifierActive(event)
      setReorderModifierHeld(held)

      const target = event.target
      const inDialog = target instanceof Element && target.closest('[role="dialog"]') !== null
      if (!held || inDialog) {
        hidePaneOverlay()
      } else if (event.key === 'Control' || event.key === 'Shift') {
        if (paneOverlayTimerRef.current === undefined && !reorderDragRef.current) {
          paneOverlayTimerRef.current = window.setTimeout(() => {
            paneOverlayTimerRef.current = undefined
            setPaneOverlayVisible(true)
          }, PANE_OVERLAY_DELAY_MS)
        }
      } else if (getTerminalPaneSwitchIndex({
        type: event.type,
        key: event.key,
        code: event.code,
        control: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey
      }) !== null) {
        // Keep the overlay up so the user can hop between panes while still holding Ctrl+Shift.
        cancelPaneOverlayTimer()
      } else {
        hidePaneOverlay()
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      const active = terminalReorderModifierActive(event)
      setReorderModifierHeld(active)
      if (!active) hidePaneOverlay()
      if (!active && reorderDragRef.current) cancelReorder()
    }
    const onBlur = (): void => {
      setReorderModifierHeld(false)
      hidePaneOverlay()
      if (reorderDragRef.current) cancelReorder()
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      cancelPaneOverlayTimer()
    }
  }, [cancelPaneOverlayTimer, cancelReorder, hidePaneOverlay])

  useEffect(() => {
    const drag = reorderDragRef.current
    if (!drag) return

    const currentIds = terminalLayout.panes.map((pane) => pane.terminalId)
    const originalIds = drag.originalPanes.map((pane) => pane.terminalId)
    if (
      currentIds.length !== originalIds.length ||
      currentIds.some((terminalId) => !originalIds.includes(terminalId))
    ) {
      cancelReorder()
    }
  }, [cancelReorder, terminalLayout.panes])

  useEffect(() => {
    return () => {
      const drag = reorderDragRef.current
      if (!drag) return
      if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
      reorderDragRef.current = null
      restoreTerminalReorderStyles(drag)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      const inDialog = target instanceof Element && target.closest('[role="dialog"]') !== null
      if (!handlesKey(event)) return
      if (!shouldExitTerminalFullscreen({
        key: event.key,
        escapeExitsFullscreen: terminalSettings.escapeExitsFullscreen,
        fullscreenTerminalId,
        inDialog
      })) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setFullscreenTerminalId(null)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [fullscreenTerminalId, terminalSettings.escapeExitsFullscreen, handlesKey])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('[role="dialog"]')) return
      if (!handlesKey(event)) return

      if (!isShortcut(event, 'terminal-fullscreen')) return

      const focusedPane = terminalFullscreenPane(
        terminalLayout.panes,
        focusedTerminalIdRef.current
      )
      if (!focusedPane) return

      event.preventDefault()
      event.stopPropagation()
      setFullscreenTerminalId((current) =>
        current === focusedPane.terminalId ? null : focusedPane.terminalId
      )
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [terminalLayout.panes, handlesKey])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('[role="dialog"]')) return
      if (!handlesKey(event)) return

      const index = getTerminalPaneSwitchIndex({
        type: event.type,
        key: event.key,
        code: event.code,
        control: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey
      })
      if (index === null || fullscreenTerminalId) return

      event.preventDefault()
      event.stopPropagation()
      const targetPane = terminalPaneSwitchTarget(terminalLayout.panes, index)
      if (targetPane) getSession(targetPane.terminalId)?.term.focus()
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [fullscreenTerminalId, terminalLayout.panes, handlesKey])

  useEffect(() => {
    if (
      fullscreenTerminalId &&
      !terminalLayout.panes.some((pane) => pane.terminalId === fullscreenTerminalId)
    ) {
      setFullscreenTerminalId(null)
    }
  }, [fullscreenTerminalId, terminalLayout.panes])

  const toggleFullscreen = (terminalId: string): void => {
    setFullscreenTerminalId((current) => current === terminalId ? null : terminalId)
  }

  const renderedPanes = terminalLayout.panes
  const fullscreenPane = terminalFullscreenPane(renderedPanes, fullscreenTerminalId)
  const isFullscreen = fullscreenPane !== null
  const cards = terminalSettings.terminalCards
  const gap = cards ? TERMINAL_CARD_GAP_PX : TERMINAL_RESIZE_GAP_PX
  const geometry = terminalLayoutGeometry(terminalLayout.tree, gap)

  const renderPane = (pane: TerminalPaneState, index: number): JSX.Element => (
    <div
      key={pane.terminalId}
      data-terminal-pane-slot={index}
      className="absolute min-h-0 min-w-0"
      style={isFullscreen ? { inset: 0 } : geometry.panes[index]?.style}
      onPointerDownCapture={(event) => beginReorder(event, pane.terminalId)}
    >
      <TerminalPane
        session={selectedSession}
        pane={pane}
        terminalLayout={terminalLayout}
        onFocus={() => {
          focusedTerminalIdRef.current = pane.terminalId
          setFocusedTerminalId(pane.terminalId)
          onPaneFocus(pane.terminalId)
        }}
        onTitleChange={(title) => onPaneTitleChange(pane.terminalId, title)}
        notice={paneNotice?.(pane.terminalId)}
        isFullscreen={isFullscreen}
        onToggleFullscreen={() => toggleFullscreen(pane.terminalId)}
        reorderState={
          reorderSourceId === pane.terminalId
            ? 'active'
            : reorderTargetId === pane.terminalId
              ? 'target'
              : reorderModifierHeld && hoveredPaneId === pane.terminalId
                ? 'candidate'
                : 'none'
        }
        paneOverlayVisible={paneOverlayVisible}
        paneOverlayNumber={isFullscreen ? null : index + 1}
        paneOverlayActive={pane.terminalId === focusedTerminalId}
        onClose={() => requestClosePane(pane.terminalId)}
        splitControlsVisible={splitModifierHeld && !reorderSourceId && terminalLayout.panes.length < MAX_TERMINAL_COUNT}
        cards={cards}
        onSplit={(side) => {
          setFullscreenTerminalId(null)
          onSplitPane(pane.terminalId, side)
        }}
      />
    </div>
  )

  return (
    <div ref={rootRef} className="relative z-0 isolate flex h-full min-w-0 flex-col bg-bg">
      {!embedded && (
        <SessionTabStrip
          tabs={sessionTabs(selectedSession)}
          activeTabId={activeTab.id}
          label={`${selectedSession.name} terminal tabs`}
          className="fancy-glass h-9 shrink-0 border-b border-line bg-panel px-2"
          onSelect={onSelectTab}
          onAdd={onAddTab}
          onRenameStart={onTabRenameStart}
          onRename={(tabId, name) => { if (name) onRenameTab(tabId, name) }}
          onClose={onCloseTab}
        />
      )}
      <div
        ref={gridRef}
        data-testid="terminal-grid"
        data-cards={cards ? 'true' : 'false'}
        className={cn('relative h-full min-h-0 flex-1', cards ? 'bg-panel' : 'bg-line')}
        onPointerMoveCapture={(event) => {
          setSplitModifierHeld(event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey &&
            !document.querySelector('[role="dialog"], [role="alertdialog"]'))
        }}
        onPointerMove={moveReorder}
        onPointerUp={finishReorder}
        onPointerCancel={cancelReorder}
        onLostPointerCapture={cancelReorder}
        onPointerLeave={() => {
          if (!reorderDragRef.current) setHoveredPaneId(null)
        }}
      >
        {/* Panes are positioned against this box, so the card layout's margin around them is its inset. */}
        <div className="absolute" style={{ inset: cards ? TERMINAL_CARD_GAP_PX : 0 }}>
          {(fullscreenPane ? [fullscreenPane] : renderedPanes).map((pane) => renderPane(pane, renderedPanes.indexOf(pane)))}
          {!isFullscreen && geometry.splits.map(({ node, style }) => (
            <TerminalResizeHandle
              key={node.id}
              splitId={node.id}
              axis={node.axis}
              ratio={node.ratio}
              gap={gap}
              cards={cards}
              style={style}
              onResize={(ratio) => onLayoutResize(node.id, ratio)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
