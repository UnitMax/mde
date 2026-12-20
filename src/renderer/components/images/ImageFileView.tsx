import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, Copy, Maximize2 } from 'lucide-react'
import type { FileRoot } from '@shared/ipc'
import { fileRootKey } from '@/lib/file-root'
import { formatFileSize } from '@/lib/file-viewer'
import { formatImageDimensions, isImagePath } from '@/lib/images'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { showImage, type ViewerImage } from '@/store/image-viewer'
import { copyImage, useLoadedImage } from './use-loaded-image'

type Backdrop = 'checker' | 'dark' | 'light'
const BACKDROP_KEY = 'mde.imageBackdrop'

function savedBackdrop(): Backdrop {
  try {
    const value = localStorage.getItem(BACKDROP_KEY)
    return value === 'dark' || value === 'light' ? value : 'checker'
  } catch {
    return 'checker'
  }
}

const BACKDROPS: Record<Backdrop, string> = {
  // A checkerboard shows where a picture is transparent.
  checker: 'bg-[#11151c] [background-image:linear-gradient(45deg,#181d26_25%,transparent_25%),linear-gradient(-45deg,#181d26_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#181d26_75%),linear-gradient(-45deg,transparent_75%,#181d26_75%)] [background-position:0_0,0_10px,10px_-10px,-10px_0] [background-size:20px_20px]',
  dark: 'bg-bg',
  light: 'bg-[#f4f5f7]',
}

/** The key of a file's picture in the image cache, shared with the chat where it shows the same file. */
export function fileImageKey(root: FileRoot, path: string): string {
  return `file:${fileRootKey(root)}:${path}`
}

/** A picture of the folder for the viewer. */
export function fileViewerImage(root: FileRoot, path: string, group: string): ViewerImage {
  const name = path.split('/').pop() ?? path
  return {
    key: fileImageKey(root, path),
    name,
    file: path,
    group,
    read: () => window.api.files.image({ ...root, path }),
  }
}

function Segment<T extends string>({ value, options, onChange, label }: {
  value: T
  options: Array<{ value: T; label: string; title: string }>
  onChange: (value: T) => void
  label: string
}): JSX.Element {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center rounded border border-line p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={cn('h-6 rounded-[3px] px-2 text-[11px] text-fg-muted transition-colors hover:text-fg', value === option.value && 'bg-active text-fg')}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/**
 * A picture opened in the file viewer: fitted or at its own size, on a checkerboard (to show transparency), dark or
 * light. ← and → open the folder's other pictures; Space or the button opens the full-window viewer with them.
 */
export function ImageFileView({ root, path, reload, onOpenFile }: {
  root: FileRoot
  path: string
  /** Changes when the file is to be read again. */
  reload: number
  onOpenFile: (path: string) => void
}): JSX.Element {
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const image = useMemo(() => fileViewerImage(root, path, folder ? `${folder}/` : 'Folder'), [root, path, folder])
  // The reload button lets go of the cached copy first (see FileViewer); a new `reload` reads it again.
  const load = useLoadedImage(image, true, reload)
  const viewRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(true)
  const [backdrop, setBackdrop] = useState<Backdrop>(savedBackdrop)
  const [copied, setCopied] = useState<'done' | string | null>(null)
  const [siblings, setSiblings] = useState<string[]>([path])

  // The folder's pictures, in the tree's order, for ← → and the viewer's filmstrip.
  useEffect(() => {
    let alive = true
    window.api.files.list({ ...root, path: folder }).then((listing) => {
      if (!alive) return
      const names = listing.entries.filter((entry) => entry.kind !== 'directory' && isImagePath(entry.name)).map((entry) => entry.name)
      names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
      const paths = names.map((name) => (folder ? `${folder}/${name}` : name))
      setSiblings(paths.includes(path) ? paths : [path, ...paths])
    }, () => undefined)
    return () => { alive = false }
  }, [root, folder, path])

  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied(null), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  const openViewer = (): void => {
    const group = folder ? `${folder}/` : 'Folder'
    showImage(siblings.map((item) => ({ ...fileViewerImage(root, item, group), openFile: () => onOpenFile(item) })), image.key)
  }
  const step = (direction: 1 | -1): void => {
    const at = siblings.indexOf(path)
    const next = siblings[at + direction]
    if (next) onOpenFile(next)
  }
  const chooseBackdrop = (value: Backdrop): void => {
    setBackdrop(value)
    try { localStorage.setItem(BACKDROP_KEY, value) } catch { /* Kept for this session only. */ }
  }
  const copy = async (): Promise<void> => {
    if (load.status !== 'ready') return
    try {
      await copyImage(load.image)
      setCopied('done')
    } catch (error) {
      setCopied(ipcErrorMessage(error, 'The image could not be copied.'))
    }
  }

  // ← → and Space work wherever in the file viewer the keyboard is, but in a field.
  const keys = useRef({ step, openViewer })
  keys.current = { step, openViewer }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented || event.isComposing) return
      const viewer = viewRef.current?.closest('[data-testid="file-viewer"]')
      const active = document.activeElement
      if (!viewer || !active || !viewer.contains(active) || document.querySelector('[role="dialog"]')) return
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable)) return
      if (event.key === 'ArrowLeft') keys.current.step(-1)
      else if (event.key === 'ArrowRight') keys.current.step(1)
      else if (event.key === ' ' && !(active instanceof HTMLButtonElement)) keys.current.openViewer()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const ready = load.status === 'ready' ? load.image : null
  const dimensions = ready ? formatImageDimensions(ready.width, ready.height) : null
  const kind = ready?.mime.replace(/^image\//, '').replace('svg+xml', 'svg').toUpperCase()
  const position = siblings.indexOf(path)

  return (
    <div ref={viewRef} className="flex h-full min-h-0 flex-col" data-testid="image-file-view">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <Segment label="Size" value={fit ? 'fit' : 'actual'} onChange={(value) => setFit(value === 'fit')} options={[
          { value: 'fit', label: 'Fit', title: 'Fit the picture to the pane' },
          { value: 'actual', label: '100%', title: 'Show the picture at its own size' },
        ]} />
        <Segment label="Background" value={backdrop} onChange={chooseBackdrop} options={[
          { value: 'checker', label: 'Checker', title: 'A checkerboard, which shows transparency' },
          { value: 'dark', label: 'Dark', title: 'A dark background' },
          { value: 'light', label: 'Light', title: 'A light background' },
        ]} />
        <span className="min-w-0 flex-1 truncate text-right text-[11.5px] tabular-nums text-fg-subtle" data-testid="image-file-meta">
          {[dimensions, kind, ready ? formatFileSize(ready.size) : null].filter(Boolean).join(' · ')}
        </span>
        <button
          type="button"
          disabled={!ready}
          onClick={() => void copy()}
          title="Copy the picture"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line px-2 text-[11.5px] text-fg transition-colors hover:bg-hover disabled:opacity-40"
        >
          {copied === 'done' ? <Check aria-hidden className="h-3.5 w-3.5 text-ok" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
          Copy
        </button>
        <button
          type="button"
          data-testid="image-file-fullscreen"
          disabled={!ready}
          onClick={openViewer}
          title="Full screen (Space)"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line px-2 text-[11.5px] text-fg transition-colors hover:bg-hover disabled:opacity-40"
        >
          <Maximize2 aria-hidden className="h-3.5 w-3.5" />
          Full screen
        </button>
      </div>
      <div
        className={cn('relative min-h-0 flex-1', fit ? 'overflow-hidden' : 'overflow-auto', BACKDROPS[backdrop])}
        onDoubleClick={() => { if (ready) openViewer() }}
      >
        {ready ? (
          // Fitted, the picture is held inside the pane's own box, which has a height to fit it to.
          <div className={cn(fit && 'absolute inset-0 flex items-center justify-center p-6')}>
            <img
              src={ready.url}
              alt={path}
              draggable={false}
              data-testid="image-file-image"
              className={cn(fit ? 'max-h-full max-w-full object-contain' : 'm-auto block max-w-none p-6')}
              style={!fit && ready.width ? { width: ready.width, height: ready.height, boxSizing: 'content-box' } : undefined}
            />
          </div>
        ) : load.status === 'error' ? (
          <div className="absolute inset-0 flex items-center justify-center gap-2 p-6 text-xs text-danger">
            <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            <span>{load.error}</span>
          </div>
        ) : (
          <div className="absolute inset-0 grid place-items-center text-xs text-fg-muted">Loading…</div>
        )}
        {copied && copied !== 'done' && <p role="alert" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-panel px-3 py-1 text-xs text-danger">{copied}</p>}
      </div>
      {siblings.length > 1 && (
        <div className="flex h-8 shrink-0 items-center gap-1.5 border-t border-line px-3 text-[11px] text-fg-subtle">
          <kbd className="rounded border border-b-2 border-line-strong px-1 font-mono text-[10px]">←</kbd>
          <kbd className="rounded border border-b-2 border-line-strong px-1 font-mono text-[10px]">→</kbd>
          <span>{position + 1} of {siblings.length} pictures in {folder ? `${folder}/` : 'this folder'}</span>
          <span aria-hidden>·</span>
          <kbd className="rounded border border-b-2 border-line-strong px-1 font-mono text-[10px]">Space</kbd>
          <span>full screen</span>
        </div>
      )}
    </div>
  )
}
