import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ImagePlus, X } from 'lucide-react'
import type { ChatAttachment, ChatDraftKey } from '@shared/types'
import { formatFileSize } from '@/lib/file-viewer'
import { cn } from '@/lib/utils'
import { showImage, type ViewerImage } from '@/store/image-viewer'
import { ImagePeek } from '@/components/images/ImagePeek'

/** The type a tile carries while it is dragged to a new place; files dropped from outside carry `Files`. */
const TILE_DRAG_TYPE = 'application/x-mde-attachment'

function extension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && name.length - dot <= 6 ? name.slice(dot + 1) : 'file'
}

/** A draft's pictures for the viewer, read from the draft's saved copies. */
export function draftImages(key: ChatDraftKey, attachments: readonly ChatAttachment[]): ViewerImage[] {
  return attachments.filter((file) => file.mime.startsWith('image/') && file.thumbnail).map((file) => ({
    key: `draft:${key}:${file.id}`,
    name: file.name,
    group: 'Message box',
    ...(file.thumbnail ? { thumbnail: file.thumbnail } : {}),
    mime: file.mime,
    size: file.size,
    ...(file.width ? { width: file.width, height: file.height } : {}),
    read: () => window.api.chat.image({ kind: 'draft', key, attachmentId: file.id }),
  }))
}

/**
 * The files in the message box, in a tray above the text: pictures as tiles, other files as quiet chips. The pointer on
 * a tile shows the picture larger and a click (or Space) opens the viewer; × or Delete removes a file. Tiles and chips
 * can be dragged into another order, which is the order the agent gets them in.
 */
export function ComposerAttachments({ draftKey, attachments, disabled, onRemove, onReorder }: {
  draftKey: ChatDraftKey
  attachments: readonly ChatAttachment[]
  disabled: boolean
  onRemove: (id: string) => void
  onReorder: (ids: string[]) => void
}): JSX.Element | null {
  const images = useMemo(() => draftImages(draftKey, attachments), [draftKey, attachments])
  const [dragged, setDragged] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const tray = useRef<HTMLDivElement>(null)
  if (attachments.length === 0) return null

  const open = (id: string): void => {
    const key = `draft:${draftKey}:${id}`
    if (images.some((image) => image.key === key)) showImage(images, key)
  }
  // After a removal the keyboard moves to the file that took its place, or the one before it.
  const remove = (id: string): void => {
    const index = attachments.findIndex((file) => file.id === id)
    onRemove(id)
    requestAnimationFrame(() => {
      const items = tray.current?.querySelectorAll<HTMLElement>('[data-attachment-tile]')
      items?.[Math.min(index, items.length - 1)]?.focus()
    })
  }
  const onKeyDown = (event: KeyboardEvent, file: ChatAttachment): void => {
    if (disabled) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      remove(file.id)
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      open(file.id)
    }
  }
  const drop = (event: DragEvent, target: string): void => {
    if (!dragged || !event.dataTransfer.types.includes(TILE_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    const ids = attachments.map((file) => file.id).filter((id) => id !== dragged)
    const at = ids.indexOf(target)
    const from = attachments.findIndex((file) => file.id === dragged)
    const to = attachments.findIndex((file) => file.id === target)
    // Dropped on a later file it goes after it, on an earlier one before it.
    ids.splice(to > from ? at + 1 : at, 0, dragged)
    setDragged(null)
    setOver(null)
    if (ids.some((id, index) => id !== attachments[index]!.id)) onReorder(ids)
  }
  const dragProps = (file: ChatAttachment) => ({
    draggable: !disabled,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData(TILE_DRAG_TYPE, file.id)
      event.dataTransfer.effectAllowed = 'move'
      setDragged(file.id)
    },
    onDragEnd: () => { setDragged(null); setOver(null) },
    onDragOver: (event: DragEvent) => {
      if (!dragged || !event.dataTransfer.types.includes(TILE_DRAG_TYPE)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      if (over !== file.id) setOver(file.id)
    },
    onDrop: (event: DragEvent) => drop(event, file.id),
  })

  const imageCount = images.length
  const otherCount = attachments.length - imageCount
  const total = attachments.reduce((sum, file) => sum + file.size, 0)
  const summary = [
    imageCount ? `${imageCount} ${imageCount === 1 ? 'image' : 'images'}` : null,
    otherCount ? `${otherCount} ${otherCount === 1 ? 'file' : 'files'}` : null,
    formatFileSize(total),
  ].filter(Boolean).join(' · ')

  return (
    <div className="px-3 pt-3" data-testid="composer-attachments">
      <div ref={tray} role="list" aria-label={`Attachments: ${summary}`} className="flex flex-wrap items-end gap-2">
        {attachments.map((file) => {
          const image = images.find((item) => item.key === `draft:${draftKey}:${file.id}`) ?? null
          const tileClass = cn(
            'group/tile relative shrink-0 outline-none transition-[opacity,box-shadow] focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-elevated',
            dragged === file.id && 'opacity-40',
            over === file.id && dragged !== file.id && 'ring-2 ring-accent/70',
          )
          const removeButton = (
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              aria-label={`Remove ${file.name}`}
              title="Remove (Delete)"
              data-testid="composer-attachment-remove"
              onClick={(event) => { event.stopPropagation(); remove(file.id) }}
              className="absolute -right-1.5 -top-1.5 z-10 grid h-[18px] w-[18px] place-items-center rounded-full border border-line-strong bg-elevated text-fg-muted opacity-0 shadow transition-opacity hover:text-fg group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100 disabled:hidden"
            >
              <X aria-hidden className="h-2.5 w-2.5" strokeWidth={2.5} />
            </button>
          )
          if (image) {
            return (
              <ImagePeek key={file.id} image={image} label={`${file.name} · ${formatFileSize(file.size)}`} hint={<kbd className="rounded border border-b-2 border-line-strong px-1 font-mono text-[10px]">Space</kbd>}>
                <div
                  role="listitem"
                  tabIndex={0}
                  data-attachment-tile=""
                  data-testid="composer-attachment-image"
                  aria-label={`${file.name}, ${formatFileSize(file.size)}. Space opens it, Delete removes it.`}
                  onClick={() => open(file.id)}
                  onKeyDown={(event) => onKeyDown(event, file)}
                  className={cn(tileClass, 'h-16 w-16 cursor-zoom-in rounded-[10px]')}
                  {...dragProps(file)}
                >
                  <img src={file.thumbnail} alt="" draggable={false} className="h-full w-full rounded-[10px] border border-line-strong object-cover" />
                  {removeButton}
                </div>
              </ImagePeek>
            )
          }
          return (
            <div
              key={file.id}
              role="listitem"
              tabIndex={0}
              data-attachment-tile=""
              data-testid="composer-attachment-file"
              title={`${file.name} (${file.size.toLocaleString()} bytes)`}
              aria-label={`${file.name}, ${formatFileSize(file.size)}. Delete removes it.`}
              onKeyDown={(event) => onKeyDown(event, file)}
              className={cn(tileClass, 'flex h-16 max-w-56 items-center gap-2.5 rounded-[10px] border border-line-strong bg-hover/40 pl-2.5 pr-3 text-xs')}
              {...dragProps(file)}
            >
              <span className="grid h-9 w-7 shrink-0 place-items-center rounded-[5px] bg-active font-mono text-[9px] uppercase text-fg-muted">{extension(file.name)}</span>
              <span className="min-w-0">
                <span className="block truncate text-fg">{file.name}</span>
                <span className="text-[11px] text-fg-subtle">{formatFileSize(file.size)}</span>
              </span>
              {removeButton}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Shown over the message box while files are dragged over it. */
export function ComposerDropTarget(): JSX.Element {
  return (
    <div
      aria-hidden
      data-testid="composer-drop-target"
      className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-1 rounded-2xl border-[1.5px] border-dashed border-accent bg-[color-mix(in_oklab,var(--color-accent)_10%,var(--color-elevated))] text-[13px] text-fg"
    >
      <ImagePlus className="mb-0.5 h-5 w-5 text-accent" />
      Drop to attach
      <span className="text-[11.5px] text-fg-muted">Images and files · up to 10 · 20 MB</span>
    </div>
  )
}
