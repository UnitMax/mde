import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Check, ChevronLeft, ChevronRight, Copy, CornerUpLeft, FileText, ImageOff, LoaderCircle, Minus, Plus, X } from 'lucide-react'
import { formatImageDimensions } from '@/lib/images'
import { formatFileSize } from '@/lib/file-viewer'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { loadImage } from '@/lib/image-cache'
import { cn } from '@/lib/utils'
import { useImageViewer, type ViewerImage } from '@/store/image-viewer'
import { copyImage, useLoadedImage } from './use-loaded-image'

/** The zoom steps of + and −, as a share of the picture's own size. */
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4, 6, 8]
const MIN_ZOOM = 0.05
const MAX_ZOOM = 16
/** Room kept free around a fitted picture. */
const STAGE_MARGIN = 32

const ROUND_BUTTON = 'grid h-7 w-8 shrink-0 place-items-center rounded-full text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40'
const CAPSULE = 'flex h-9 items-center rounded-full border border-line bg-panel/90 shadow-[0_8px_24px_rgb(0_0_0/0.35)] backdrop-blur'

/** The scale that fits a picture into the stage, never above its own size. */
function fitScale(width: number, height: number, stage: { width: number; height: number }): number {
  if (!width || !height || !stage.width || !stage.height) return 1
  return Math.min(1, (stage.width - STAGE_MARGIN * 2) / width, (stage.height - STAGE_MARGIN * 2) / height)
}

function nextStep(scale: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > scale + 0.001) ?? MAX_ZOOM
  return [...ZOOM_STEPS].reverse().find((step) => step < scale - 0.001) ?? MIN_ZOOM
}

/** The filmstrip's groups, in order: consecutive pictures with the same group label. */
function stripGroups(images: ViewerImage[]): Array<{ label: string; items: Array<{ image: ViewerImage; index: number }> }> {
  const groups: Array<{ label: string; items: Array<{ image: ViewerImage; index: number }> }> = []
  images.forEach((image, index) => {
    const last = groups[groups.length - 1]
    if (last && last.label === image.group) last.items.push({ image, index })
    else groups.push({ label: image.group, items: [{ image, index }] })
  })
  return groups
}

function StripThumb({ image, current, onSelect }: { image: ViewerImage; current: boolean; onSelect: () => void }): JSX.Element {
  // A picture that came without a preview (a file a reply shows) is loaded for its tile.
  const load = useLoadedImage(image, !image.thumbnail)
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current])
  const src = image.thumbnail ?? (load.status === 'ready' ? load.image.url : undefined)
  return (
    <button
      ref={ref}
      type="button"
      aria-label={image.name}
      aria-current={current || undefined}
      title={image.name}
      data-testid="image-viewer-thumb"
      onClick={onSelect}
      className={cn(
        'grid h-10 w-[3.6rem] shrink-0 place-items-center overflow-hidden rounded-md border border-line-strong bg-panel transition-opacity',
        current ? 'opacity-100 outline outline-2 outline-offset-2 outline-accent' : 'opacity-50 hover:opacity-90',
      )}
    >
      {src ? <img src={src} alt="" draggable={false} className="h-full w-full object-cover" /> : <ImageOff aria-hidden className="h-3.5 w-3.5 text-fg-subtle" />}
    </button>
  )
}

/**
 * The full-window image viewer: one picture at a time over the whole app, with the thread's (or folder's) other
 * pictures in a filmstrip. Wheel or + and − zoom (around the pointer), a drag pans, 0 fits and 1 shows the picture at
 * its own size; ← and → step through the pictures, Ctrl+C copies the picture and Escape closes.
 */
export function ImageViewer(): JSX.Element | null {
  const open = useImageViewer((state) => state.open)
  const close = useImageViewer((state) => state.close)
  if (!open) return null
  return (
    <DialogPrimitive.Root open onOpenChange={(next) => { if (!next) close() }}>
      <ViewerBody images={open.images} index={open.index} />
    </DialogPrimitive.Root>
  )
}

function ViewerBody({ images, index }: { images: ViewerImage[]; index: number }): JSX.Element {
  const close = useImageViewer((state) => state.close)
  const go = useImageViewer((state) => state.go)
  const image = images[index]!
  const load = useLoadedImage(image)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [stage, setStage] = useState({ width: 0, height: 0 })
  // `null` fits the picture to the stage; a number is a share of its own size.
  const [zoom, setZoom] = useState<number | null>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [copied, setCopied] = useState<'done' | string | null>(null)
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number }; moved: boolean } | null>(null)
  // The title bar stays usable: the viewer starts under it.
  const [top] = useState(() => Math.max(0, Math.round(document.querySelector('.title-bar')?.getBoundingClientRect().bottom ?? 0)))

  // The portal draws the stage a moment after the viewer itself, so it is measured from when it is there.
  const observer = useRef<ResizeObserver | null>(null)
  const setStageRef = useCallback((element: HTMLDivElement | null) => {
    stageRef.current = element
    observer.current?.disconnect()
    observer.current = null
    if (!element) return
    const measure = (): void => setStage({ width: element.clientWidth, height: element.clientHeight })
    measure()
    element.focus({ preventScroll: true })
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(measure)
      observer.current.observe(element)
    }
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])

  // Each picture opens fitted.
  useEffect(() => {
    setZoom(null)
    setOffset({ x: 0, y: 0 })
    setCopied(null)
  }, [image.key])

  // The pictures either side are loaded ahead, so stepping through them shows each at once.
  useEffect(() => {
    for (const neighbour of [images[index - 1], images[index + 1]]) {
      if (neighbour) void loadImage(neighbour.key, neighbour.read).catch(() => undefined)
    }
  }, [images, index])

  const ready = load.status === 'ready' ? load.image : null
  const natural = {
    width: ready?.width ?? image.width ?? 0,
    height: ready?.height ?? image.height ?? 0,
  }
  // An SVG may say no size; it is drawn at the size the browser gives it.
  const [measured, setMeasured] = useState<{ key: string; width: number; height: number } | null>(null)
  const own = natural.width && natural.height ? natural : measured?.key === image.key ? measured : { width: 0, height: 0 }
  const fit = fitScale(own.width, own.height, stage)
  const scale = zoom ?? fit

  const zoomTo = useCallback((next: number, around?: { x: number; y: number }) => {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next))
    setOffset((current) => {
      if (!around) return clamped <= fit ? { x: 0, y: 0 } : current
      // Keeps the point under the pointer where it is.
      const ratio = clamped / scale
      return { x: around.x - (around.x - current.x) * ratio, y: around.y - (around.y - current.y) * ratio }
    })
    setZoom(clamped)
  }, [fit, scale])

  const step = useCallback((direction: 1 | -1) => {
    const next = index + direction
    if (next >= 0 && next < images.length) go(next)
  }, [go, images.length, index])

  const copy = useCallback(async () => {
    if (!ready) return
    try {
      await copyImage(ready)
      setCopied('done')
    } catch (error) {
      setCopied(ipcErrorMessage(error, 'The image could not be copied.'))
    }
  }, [ready])

  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied(null), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.altKey || event.nativeEvent.isComposing) return
    const command = event.ctrlKey || event.metaKey
    const key = event.key
    let handled = true
    if (command && key.toLowerCase() === 'c') void copy()
    else if (command) handled = false
    else if (key === 'ArrowLeft') step(-1)
    else if (key === 'ArrowRight') step(1)
    else if (key === 'Home') go(0)
    else if (key === 'End') go(images.length - 1)
    else if (key === '0') zoomTo(fit)
    else if (key === '1') zoomTo(1)
    else if (key === '+' || key === '=') zoomTo(nextStep(scale, 1))
    else if (key === '-' || key === '_') zoomTo(nextStep(scale, -1))
    else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const stagePoint = (clientX: number, clientY: number): { x: number; y: number } => {
    const box = stageRef.current!.getBoundingClientRect()
    return { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 }
  }

  const onWheel = (event: ReactWheelEvent): void => {
    if (!ready) return
    const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015))
    zoomTo(scale * factor, stagePoint(event.clientX, event.clientY))
  }

  const width = own.width * scale
  const height = own.height * scale
  const pannable = width > stage.width || height > stage.height

  const onPointerDown = (event: ReactPointerEvent): void => {
    if (event.button !== 0 || !pannable) return
    drag.current = { x: event.clientX, y: event.clientY, from: offset, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: ReactPointerEvent): void => {
    const current = drag.current
    if (!current) return
    const dx = event.clientX - current.x
    const dy = event.clientY - current.y
    if (Math.abs(dx) + Math.abs(dy) > 3) current.moved = true
    setOffset({ x: current.from.x + dx, y: current.from.y + dy })
  }
  const onPointerUp = (): void => { drag.current = null }

  const groups = useMemo(() => stripGroups(images), [images])
  const dimensions = formatImageDimensions(own.width || undefined, own.height || undefined)
  const bytes = ready?.size ?? image.size
  const detail = [image.file && image.file !== image.name ? image.file : null, dimensions, bytes ? formatFileSize(bytes) : null].filter(Boolean).join(' · ')
  const percent = `${Math.round(scale * 100)}%`

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-x-0 bottom-0 z-[70] bg-[color-mix(in_oklab,#04060a_92%,transparent)] backdrop-blur-md" style={{ top }} />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        data-testid="image-viewer"
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(event) => { event.preventDefault(); stageRef.current?.focus() }}
        className="fixed inset-x-0 bottom-0 z-[70] flex flex-col text-fg outline-none"
        style={{ top }}
      >
        <DialogPrimitive.Title className="sr-only">{image.name}</DialogPrimitive.Title>
        <div className="flex h-14 shrink-0 items-center gap-3 px-4">
          <div className={cn(CAPSULE, 'min-w-0 gap-2.5 pl-4 pr-1.5')} data-testid="image-viewer-caption">
            <span className="min-w-0 max-w-[22rem] truncate text-[13px] font-medium" title={image.name}>{image.name}</span>
            {detail && <span className="min-w-0 truncate text-xs text-fg-subtle tabular-nums">{detail}</span>}
            {image.reveal && image.source && (
              <button
                type="button"
                data-testid="image-viewer-source"
                title="Close and go to the message"
                onClick={() => { close(); image.reveal?.() }}
                className="flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-active px-2.5 text-xs text-fg-muted transition-colors hover:text-fg"
              >
                <CornerUpLeft aria-hidden className="h-3 w-3" />
                {image.source}
              </button>
            )}
          </div>
          <div className="min-w-0 flex-1 text-center text-[12.5px] tabular-nums text-fg-muted" data-testid="image-viewer-position">
            {images.length > 1 ? `${index + 1} of ${images.length}` : ''}
          </div>
          <div className={cn(CAPSULE, 'shrink-0 gap-0.5 px-1')}>
            <button type="button" className={ROUND_BUTTON} aria-label="Zoom out" title="Zoom out (−)" disabled={!ready} onClick={() => zoomTo(nextStep(scale, -1))}>
              <Minus aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="image-viewer-zoom"
              className="h-7 min-w-[3.25rem] rounded-full px-2 text-xs tabular-nums text-fg transition-colors hover:bg-hover disabled:opacity-40"
              title={zoom === null ? 'Show at its own size (1)' : 'Fit to the window (0)'}
              disabled={!ready}
              onClick={() => zoomTo(zoom === null && fit < 1 ? 1 : fit)}
            >
              {zoom === null ? 'Fit' : percent}
            </button>
            <button type="button" className={ROUND_BUTTON} aria-label="Zoom in" title="Zoom in (+)" disabled={!ready} onClick={() => zoomTo(nextStep(scale, 1))}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
            </button>
            <span aria-hidden className="mx-1 h-4 w-px bg-line-strong" />
            <button type="button" className={ROUND_BUTTON} aria-label="Copy image" title="Copy image (Ctrl+C)" data-testid="image-viewer-copy" disabled={!ready} onClick={() => void copy()}>
              {copied === 'done' ? <Check aria-hidden className="h-3.5 w-3.5 text-ok" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
            </button>
            {image.openFile && (
              <button type="button" className={ROUND_BUTTON} aria-label="Open file" title="Open the file in MDE" data-testid="image-viewer-open-file" onClick={() => { close(); image.openFile?.() }}>
                <FileText aria-hidden className="h-3.5 w-3.5" />
              </button>
            )}
            <span aria-hidden className="mx-1 h-4 w-px bg-line-strong" />
            <DialogPrimitive.Close className={ROUND_BUTTON} aria-label="Close" title="Close (Esc)" data-testid="image-viewer-close">
              <X aria-hidden className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
        </div>

        <div
          ref={setStageRef}
          tabIndex={-1}
          data-testid="image-viewer-stage"
          className={cn('relative min-h-0 flex-1 select-none overflow-hidden outline-none', pannable && (drag.current ? 'cursor-grabbing' : 'cursor-grab'))}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={(event) => {
            // Only the picture zooms on a double click: two quick clicks on an arrow button (which lies on the stage)
            // are a double click too, and zoomed the next picture around the button, off to one side.
            if (!ready || !(event.target instanceof HTMLImageElement)) return
            if (zoom === null || Math.abs(scale - fit) < 0.001) zoomTo(Math.max(1, fit * 2), stagePoint(event.clientX, event.clientY))
            else zoomTo(fit)
          }}
          onClick={(event) => {
            // A click on the empty stage around a fitted picture closes, as a click outside a dialog does.
            if (event.target === event.currentTarget && !pannable) close()
          }}
        >
          {ready ? (
            <img
              key={image.key}
              src={ready.url}
              alt={image.name}
              draggable={false}
              data-testid="image-viewer-image"
              onLoad={(event) => {
                const element = event.currentTarget
                if (!natural.width && element.naturalWidth) setMeasured({ key: image.key, width: element.naturalWidth, height: element.naturalHeight })
              }}
              className="absolute left-1/2 top-1/2 max-w-none rounded-[3px] shadow-[0_30px_80px_rgb(0_0_0/0.6),0_0_0_1px_rgb(255_255_255/0.06)] [image-rendering:auto]"
              style={own.width ? {
                width,
                height,
                transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
                imageRendering: scale >= 2 ? 'pixelated' : undefined,
              } : { transform: 'translate(-50%, -50%)', maxWidth: '90%', maxHeight: '90%' }}
            />
          ) : load.status === 'error' ? (
            <div className="absolute inset-0 grid place-items-center">
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                {image.thumbnail && <img src={image.thumbnail} alt="" className="max-h-48 rounded opacity-60" />}
                <p className="text-[13px] text-fg-muted" data-testid="image-viewer-error">{load.error}</p>
              </div>
            </div>
          ) : (
            <div className="absolute inset-0 grid place-items-center">
              {image.thumbnail
                ? <img src={image.thumbnail} alt="" className="max-h-[60%] max-w-[70%] rounded opacity-70 blur-[1px]" />
                : <LoaderCircle aria-label="Loading" className="h-5 w-5 animate-spin text-fg-subtle motion-reduce:animate-none" />}
            </div>
          )}
          {images.length > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous image"
                title="Previous (←)"
                disabled={index === 0}
                onClick={() => step(-1)}
                className="absolute left-5 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-line bg-panel/80 text-fg backdrop-blur transition-opacity hover:bg-hover disabled:opacity-0"
              >
                <ChevronLeft aria-hidden className="h-[18px] w-[18px]" />
              </button>
              <button
                type="button"
                aria-label="Next image"
                title="Next (→)"
                disabled={index === images.length - 1}
                onClick={() => step(1)}
                className="absolute right-5 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-line bg-panel/80 text-fg backdrop-blur transition-opacity hover:bg-hover disabled:opacity-0"
              >
                <ChevronRight aria-hidden className="h-[18px] w-[18px]" />
              </button>
            </>
          )}
          {copied && copied !== 'done' && (
            <p role="alert" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-panel px-3 py-1 text-xs text-danger">{copied}</p>
          )}
        </div>

        <div className="flex shrink-0 justify-center gap-3.5 px-4 pb-1 pt-2 text-[11.5px] text-fg-subtle" aria-hidden>
          {images.length > 1 && <span><Key>←</Key> <Key>→</Key> browse</span>}
          <span><Key>0</Key> fit</span>
          <span><Key>1</Key> actual size</span>
          <span>wheel to zoom · drag to pan</span>
          <span><Key>Ctrl</Key> <Key>C</Key> copy</span>
          <span><Key>Esc</Key> close</span>
        </div>
        {images.length > 1 ? (
          <div className="flex shrink-0 justify-center overflow-x-auto px-6 pb-4 pt-2 [scrollbar-width:none]" data-testid="image-viewer-strip">
            <div className="flex items-end gap-4">
              {groups.map((group, position) => (
                <div key={`${position}:${group.label}`} className="flex flex-col gap-1.5">
                  <span className="pl-0.5 text-[10.5px] uppercase tracking-[0.04em] text-fg-subtle">{group.label}</span>
                  <div className="flex gap-1.5 p-[3px]">
                    {group.items.map(({ image: item, index: at }) => (
                      <StripThumb key={item.key} image={item} current={at === index} onSelect={() => go(at)} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : <div className="h-4 shrink-0" />}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function Key({ children }: { children: string }): JSX.Element {
  return <kbd className="rounded border border-b-2 border-line-strong px-1 font-mono text-[10.5px] text-fg-muted">{children}</kbd>
}
