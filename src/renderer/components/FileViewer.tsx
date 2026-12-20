import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Code,
  Columns2,
  Eye,
  FileText,
  Image as ImageIcon,
  FoldHorizontal,
  Maximize2,
  RefreshCw,
  UnfoldHorizontal,
  WrapText,
  X
} from 'lucide-react'
import type { FileReadResponse, Session } from '@shared/types'
import type { FileRoot } from '@shared/ipc'
import { fileRootKey } from '@/lib/file-root'
import { useWorkspace } from '@/store/workspace'
import { Button } from '@/components/ui/button'
import { CodeViewer } from '@/components/CodeViewer'
import { MarkdownPreview } from '@/components/MarkdownPreview'
import { FileFindBar } from '@/components/FileFindBar'
import { seedQuery, type FileFinder } from '@/lib/file-find'
import { cn } from '@/lib/utils'
import { isImagePath } from '@/lib/images'
import { forgetImage } from '@/lib/image-cache'
import { ImageFileView, fileImageKey } from '@/components/images/ImageFileView'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { MAX_FILE_VIEW_LABEL, formatFileSize, getCodeWrap, isMarkdownPath, saveCodeWrap } from '@/lib/file-viewer'
import {
  getMarkdownPreviewWidth,
  saveMarkdownPreviewWidth,
  type MarkdownPreviewWidth
} from '@/lib/markdown-preview-width'

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; file: FileReadResponse }
  | { status: 'error'; error: string }

interface FileViewerProps {
  session: Session
  root?: FileRoot
  /** File path relative to the file root. */
  path: string
  onOpenFile: (path: string) => void
  onClose: () => void
  /** Stands beside the Inbox conversation instead of over it. */
  beside?: boolean
  /** Moves the viewer beside the conversation or back over it; left out where there is no conversation to stand by. */
  onPlace?: (beside: boolean) => void
}

function Message({ children, tone = 'muted' }: { children: string; tone?: 'muted' | 'danger' }): JSX.Element {
  return (
    <div
      className={cn(
        'flex h-full items-center justify-center gap-2 p-6 text-center text-xs',
        tone === 'danger' ? 'text-danger' : 'text-fg-muted'
      )}
    >
      {tone === 'danger' && <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}
      <span>{children}</span>
    </div>
  )
}

/**
 * Whether the key press is an Escape that closes the file viewer: one nothing else took, with no dialog or menu open,
 * pressed in the viewer or anywhere but a text field or a terminal, whose Escape is their own. A viewer `beside` the
 * conversation closes only on an Escape pressed in it.
 */
export function escapeClosesViewer(event: KeyboardEvent, root: HTMLElement | null, beside = false): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
  if (!root || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return false
  const active = document.activeElement
  if (active && root.contains(active)) return true
  // Beside the conversation, Escape elsewhere is the conversation's own.
  if (beside) return false
  if (!active || active === document.body) return true
  if (active.closest('.xterm')) return false
  return !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement || (active instanceof HTMLElement && active.isContentEditable))
}

function PreviewTabs({ paths, active, select, close }: {
  paths: string[]
  active: string
  select: (path: string) => void
  close: (path: string) => void
}): JSX.Element {
  const selected = useRef<HTMLDivElement>(null)
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, paths.length])

  const names = paths.map(path => path.split('/').pop()!)
  return (
    <div role="group" aria-label="Open files"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-1 [scrollbar-width:none]"
      onWheel={event => {
        if (!event.deltaX && !event.ctrlKey) event.currentTarget.scrollLeft += event.deltaY
      }}>
      {paths.map((path, index) => {
        const name = names[index]!
        const duplicate = names.indexOf(name) !== names.lastIndexOf(name)
        const current = path === active
        return (
          <div key={path} ref={current ? selected : undefined}
            className={cn('group flex h-7 shrink-0 items-center rounded-md pr-0.5 text-xs',
              current ? 'bg-accent/15 text-fg ring-1 ring-inset ring-accent/30' : 'text-fg-muted hover:bg-hover hover:text-fg')}
            onMouseDown={event => { if (event.button === 1) event.preventDefault() }}
            onAuxClick={event => {
              if (event.button !== 1) return
              event.preventDefault()
              close(path)
            }}>
            <button type="button" aria-pressed={current} aria-label={path} title={path}
              className="flex h-full cursor-pointer items-center gap-1.5 rounded pl-2 pr-1"
              onClick={() => select(path)}>
              <FileText aria-hidden className={cn('size-3.5', current && 'text-accent')} />
              <span className="max-w-40 truncate">{name}</span>
              {duplicate && path !== name && <span className="max-w-24 truncate text-[11px] text-fg-subtle">{path.slice(0, -name.length - 1)}</span>}
            </button>
            <button type="button" aria-label={`Close ${path}`} title={`Close ${path}`} onClick={() => close(path)}
              className={cn('grid size-5 cursor-pointer place-items-center rounded hover:bg-active hover:text-fg',
                !current && 'opacity-50 group-hover:opacity-100 focus-visible:opacity-100')}>
              <X aria-hidden className="size-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function FileViewer({ session, root: requestedRoot, path, onOpenFile, onClose, beside = false, onPlace }: FileViewerProps): JSX.Element {
  const root = useMemo<FileRoot>(
    () => requestedRoot?.terminalId
      ? { terminalId: requestedRoot.terminalId, directory: requestedRoot.directory }
      : { sessionId: session.id },
    [requestedRoot?.terminalId, requestedRoot?.directory, session.id]
  )
  const rootId = fileRootKey(root)
  const tabs = useWorkspace(state => state.fileTabs[rootId])
  const closeFile = useWorkspace(state => state.closeFile)
  const paths = useMemo(() => tabs?.paths ?? [path], [tabs, path])
  const closeActive = () => paths.length > 1 ? closeFile(rootId, path) : onClose()
  const terminalReady = useWorkspace((state) => !root.terminalId || (state.statuses[root.terminalId] ?? 'none') !== 'none')
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const positions = useRef(new Map<string, { top: number; left: number }>())
  const sourceTabs = useRef(new Set<string>())
  const [showSource, setShowSource] = useState(false)
  const chooseSource = (source: boolean) => {
    if (source) sourceTabs.current.add(path)
    else sourceTabs.current.delete(path)
    setShowSource(source)
  }
  useEffect(() => {
    for (const key of positions.current.keys()) {
      if (!paths.includes(key)) positions.current.delete(key)
    }
    for (const key of sourceTabs.current) {
      if (!paths.includes(key)) sourceTabs.current.delete(key)
    }
  }, [paths])
  const [previewWidth, setPreviewWidth] = useState<MarkdownPreviewWidth>(getMarkdownPreviewWidth)
  const [wrap, setWrap] = useState(getCodeWrap)
  const requestSequence = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const finderRef = useRef<FileFinder | null>(null)
  // The search bar (Ctrl+F) while it is open; asking again gives its field the focus, with the selection as the query.
  const [find, setFind] = useState<{ seed: string; signal: number } | null>(null)
  const markdown = isMarkdownPath(path)
  // A picture is shown as one; it is not read as text first.
  const picture = isImagePath(path)
  const [reloads, setReloads] = useState(0)

  // Ctrl+F (Cmd+F on a Mac) searches the file from anywhere in the viewer, in the rendered Markdown and in source.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return
      const root = rootRef.current
      const active = document.activeElement
      if (!root || !active || !root.contains(active)) return
      event.preventDefault()
      event.stopPropagation()
      const seed = seedQuery(finderRef.current?.selectedText() ?? '')
      setFind((current) => ({ seed, signal: (current?.signal ?? 0) + 1 }))
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  // Escape and Ctrl+W (Cmd+W) close the viewer. The main process takes Ctrl+W before the window menu would close the
  // window, while it knows a viewer is open.
  const closeRef = useRef(onClose)
  closeRef.current = closeActive
  const besideRef = useRef(beside)
  besideRef.current = beside
  useEffect(() => {
    void window.api.fileViewer.setOpen(true)
    const stop = window.api.fileViewer.onClose(() => closeRef.current())
    const onKeyDown = (event: KeyboardEvent): void => {
      if (escapeClosesViewer(event, rootRef.current, besideRef.current)) {
        event.preventDefault()
        closeRef.current()
      }
    }
    // Bubbling, so what Escape closes first inside the viewer (its search bar) keeps it.
    window.addEventListener('keydown', onKeyDown)
    return () => {
      stop()
      window.removeEventListener('keydown', onKeyDown)
      void window.api.fileViewer.setOpen(false)
    }
  }, [])
  const closeFind = useCallback(() => {
    setFind(null)
    const finder = finderRef.current
    requestAnimationFrame(() => (finder ? finder.focus() : rootRef.current?.focus()))
  }, [])

  const load = useCallback(async (): Promise<void> => {
    const sequence = ++requestSequence.current
    setState({ status: 'loading' })
    if (!terminalReady) return
    if (picture) {
      setState({ status: 'ready', file: { path, content: null, size: 0, binary: true, tooLarge: false } })
      return
    }
    try {
      const file = await window.api.files.read({ ...root, path })
      if (sequence === requestSequence.current) setState({ status: 'ready', file })
    } catch (error) {
      if (sequence === requestSequence.current) {
        setState({ status: 'error', error: ipcErrorMessage(error, 'Could not read file.') })
      }
    }
  }, [path, root, terminalReady, picture])

  useLayoutEffect(() => {
    setShowSource(sourceTabs.current.has(path))
    void load()
    return () => {
      requestSequence.current += 1
    }
  }, [load])

  // Only the active editor is mounted. Restore its viewport once CodeMirror or Markdown has laid out.
  useEffect(() => {
    if (state.status !== 'ready' || state.file.path !== path) return
    const saved = positions.current.get(path)
    if (!saved) return
    const frame = requestAnimationFrame(() => {
      const scroller = rootRef.current?.querySelector<HTMLElement>('.markdown-preview, .cm-scroller')
      if (scroller) {
        scroller.scrollTop = saved.top
        scroller.scrollLeft = saved.left
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [state, path])

  // Take focus from the terminal underneath so keys land in the viewer.
  useEffect(() => {
    rootRef.current?.focus()
  }, [path])

  const choosePreviewWidth = (width: MarkdownPreviewWidth): void => {
    setPreviewWidth(width)
    saveMarkdownPreviewWidth(width)
  }

  const segments = path.split('/')

  let body: JSX.Element
  if (state.status === 'loading') {
    body = <Message>Loading…</Message>
  } else if (state.status === 'error') {
    body = <Message tone="danger">{state.error}</Message>
  } else if (picture) {
    body = <ImageFileView root={root} path={path} reload={reloads} onOpenFile={onOpenFile} />
  } else if (state.file.tooLarge) {
    body = (
      <Message>
        {`File is ${formatFileSize(state.file.size)}; previews are limited to ${MAX_FILE_VIEW_LABEL}.`}
      </Message>
    )
  } else if (state.file.binary || state.file.content === null) {
    body = <Message>Binary file — preview not available.</Message>
  } else if (markdown && !showSource) {
    body = (
      <MarkdownPreview
        path={path}
        content={state.file.content}
        width={previewWidth}
        onOpenFile={onOpenFile}
        finderRef={finderRef}
        onFocus={() => rootRef.current?.focus()}
      />
    )
  } else {
    body = <CodeViewer path={path} content={state.file.content} finderRef={finderRef} wrap={wrap} />
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-testid="file-viewer"
      data-beside={beside || undefined}
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-bg outline-none"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel pl-3 pr-1.5">
        {picture
          ? <ImageIcon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
          : <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />}
        <div className="flex min-w-0 flex-1 items-center gap-1 text-[12px]" title={path}>
          {segments.map((segment, index) => (
            <span key={index} className="flex min-w-0 items-center gap-1">
              {index > 0 && <span className="text-fg-subtle">/</span>}
              <span
                className={cn(
                  'truncate',
                  index === segments.length - 1 ? 'font-medium text-fg' : 'text-fg-muted'
                )}
              >
                {segment}
              </span>
            </span>
          ))}
        </div>
        {markdown && !showSource && (
          <div
            className="flex shrink-0 items-center rounded border border-line p-0.5"
            role="group"
            aria-label="Markdown preview width"
          >
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(previewWidth === 'centered' && 'bg-active text-fg')}
              aria-pressed={previewWidth === 'centered'}
              aria-label="Centered"
              title="Centered column"
              onClick={() => choosePreviewWidth('centered')}
            >
              <FoldHorizontal className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(previewWidth === 'full' && 'bg-active text-fg')}
              aria-pressed={previewWidth === 'full'}
              aria-label="Full width"
              title="Fill the whole page"
              onClick={() => choosePreviewWidth('full')}
            >
              <UnfoldHorizontal className="h-3 w-3" />
            </Button>
          </div>
        )}
        {/* Source, not the Markdown preview: only text shown as code has lines to wrap. */}
        {state.status === 'ready' && !state.file.tooLarge && !state.file.binary && state.file.content !== null && !(markdown && !showSource) && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn('shrink-0', wrap && 'bg-active text-fg')}
            aria-pressed={wrap}
            onClick={() => {
              setWrap(!wrap)
              saveCodeWrap(!wrap)
            }}
            title={wrap ? 'Long lines wrap: click to scroll sideways instead' : 'Wrap long lines'}
            aria-label="Wrap long lines"
            data-testid="file-viewer-wrap"
          >
            <WrapText className="h-3.5 w-3.5" />
          </Button>
        )}
        {markdown && (
          <div className="flex shrink-0 items-center rounded border border-line p-0.5" role="group" aria-label="Markdown view">
            <Button
              variant="ghost"
              size="sm"
              className={cn('h-6 gap-1 px-2 text-[11px]', !showSource && 'bg-active text-fg')}
              aria-pressed={!showSource}
              onClick={() => chooseSource(false)}
            >
              <Eye className="h-3 w-3" />
              Preview
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={cn('h-6 gap-1 px-2 text-[11px]', showSource && 'bg-active text-fg')}
              aria-pressed={showSource}
              onClick={() => chooseSource(true)}
            >
              <Code className="h-3 w-3" />
              Source
            </Button>
          </div>
        )}
        {onPlace && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            onClick={() => onPlace(!beside)}
            title={beside ? 'Expand over the chat' : 'Open beside the chat'}
            aria-label={beside ? 'Expand over the chat' : 'Open beside the chat'}
            data-testid="file-viewer-place"
          >
            {beside ? <Maximize2 className="h-3.5 w-3.5" /> : <Columns2 className="h-3.5 w-3.5" />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          onClick={() => {
            if (picture) {
              forgetImage(fileImageKey(root, path))
              setReloads((count) => count + 1)
            }
            void load()
          }}
          title="Reload file"
          aria-label="Reload file"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          onClick={closeActive}
          title="Close file"
          aria-label="Close file"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {paths.length > 1 && (
        <PreviewTabs paths={paths} active={path} select={onOpenFile} close={target => closeFile(rootId, target)} />
      )}
      <div className="relative min-h-0 flex-1" onScrollCapture={event => {
        const node = event.target
        if (node instanceof HTMLElement && node.matches('.markdown-preview, .cm-scroller')) {
          positions.current.set(path, { top: node.scrollTop, left: node.scrollLeft })
        }
      }}>
        {body}
        {find && (
          <FileFindBar
            finderRef={finderRef}
            version={`${state.status === 'ready' ? state.file.content : state.status}:${showSource}`}
            seed={find.seed}
            focusSignal={find.signal}
            onClose={closeFind}
          />
        )}
      </div>
    </div>
  )
}
