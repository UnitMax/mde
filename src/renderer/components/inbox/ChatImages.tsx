import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react'
import { Globe, ImageOff, LoaderCircle } from 'lucide-react'
import type { ChatMessage, ChatPart } from '@shared/types'
import { attachmentImage, folderImage, isImageAttachment, threadImages, userGroup, type ChatImageScope } from '@/lib/chat-images'
import { remoteImageUrl, widthAtHeight } from '@/lib/images'
import { openInSystemBrowser } from '@/lib/web-links'
import { cn } from '@/lib/utils'
import { showImage, type ViewerImage } from '@/store/image-viewer'
import { ImagePeek } from '@/components/images/ImagePeek'
import { useLoadedImage } from '@/components/images/use-loaded-image'

/**
 * The open conversation's pictures, for the image viewer: what is shown where it opens, and every picture of the
 * conversation to step through. `images` is asked for when one is opened, so the conversation's rows do not draw
 * again each time the list changes.
 */
export interface ChatImagesValue {
  scope: ChatImageScope
  images: () => ViewerImage[]
}

export const ChatImagesContext = createContext<ChatImagesValue | null>(null)

/** Opens the viewer at a picture among the conversation's, or on its own where there is no conversation around it. */
function openAmong(context: ChatImagesValue | null, image: ViewerImage, around: ViewerImage[] = [image]): void {
  const all = context?.images() ?? []
  showImage(all.some((item) => item.key === image.key) ? all : around, image.key)
}

/** The height of the tiles above a sent message. */
const SENT_TILE_HEIGHT = 120

/**
 * The pictures the person sent with a message, as tiles above the bubble at a size that can be looked at. A click
 * opens the viewer. Files that are not pictures stay in the bubble.
 */
export function SentImages({ message }: { message: Extract<ChatMessage, { kind: 'user' }> }): JSX.Element | null {
  const context = useContext(ChatImagesContext)
  const scope: ChatImageScope = context?.scope ?? { threadId: '', directory: null }
  const group = userGroup(message.time)
  const images = (message.attachments ?? []).flatMap((attachment) => {
    const image = scope.threadId ? attachmentImage(scope, message, attachment, group) : null
    return image ? [{ attachment, image }] : []
  })
  if (images.length === 0) return null
  return (
    <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5" data-testid="chat-sent-images">
      {images.map(({ attachment, image }) => (
        <button
          key={attachment.id}
          type="button"
          data-testid="chat-sent-image"
          aria-label={`Open ${attachment.name}`}
          title={attachment.name}
          onClick={() => openAmong(context, image, images.map((item) => item.image))}
          className="group/tile relative grid shrink-0 cursor-zoom-in place-items-center overflow-hidden rounded-xl border border-line bg-panel transition-[border-color] hover:border-line-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          style={{ height: SENT_TILE_HEIGHT, width: widthAtHeight(SENT_TILE_HEIGHT, attachment.width, attachment.height, 300) }}
        >
          {attachment.thumbnail
            ? <img src={attachment.thumbnail} alt="" draggable={false} className="h-full w-full object-cover" />
            : <ImageOff aria-hidden className="h-4 w-4 text-fg-subtle" />}
        </button>
      ))}
    </div>
  )
}

/** Whether a sent message has files that are not pictures, which stay in its bubble. */
export function hasOtherFiles(message: Extract<ChatMessage, { kind: 'user' }>): boolean {
  return (message.attachments ?? []).some((attachment) => !isImageAttachment(attachment) || !attachment.thumbnail)
}

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

/**
 * The pictures a tool gave the agent, as small thumbnails at the end of its step's line: they were for the agent to
 * look at, so they stay small. The pointer on one shows it larger; a click opens the viewer.
 */
export function ToolImageThumbs({ part, className }: { part: ToolPart; className?: string }): JSX.Element | null {
  const context = useContext(ChatImagesContext)
  const images = part.images ?? []
  if (images.length === 0) return null
  const all = context?.images() ?? []
  return (
    <span className={cn('flex shrink-0 items-center gap-1', className)} data-testid="chat-tool-images">
      {images.map((image, position) => {
        const entry = all.find((item) => item.key.endsWith(`:${part.id}:${image.index}`)) ?? null
        const label = images.length > 1 ? `${image.name} · ${position + 1} of ${images.length}` : image.name
        return (
          <ImagePeek key={image.index} image={entry} label={label}>
            <button
              type="button"
              data-testid="chat-tool-image"
              aria-label={`Open ${image.name}`}
              disabled={!entry}
              onClick={() => entry && openAmong(context, entry)}
              className="grid h-[22px] w-8 cursor-zoom-in place-items-center overflow-hidden rounded-[5px] border border-line-strong bg-panel transition-[border-color] hover:border-fg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default"
            >
              {image.thumbnail
                ? <img src={image.thumbnail} alt="" draggable={false} className="h-full w-full object-cover" />
                : <ImageOff aria-hidden className="h-3 w-3 text-fg-subtle" />}
            </button>
          </ImagePeek>
        )
      })}
    </span>
  )
}

/** A row of thumbnails for every picture in a run of steps, for its folded line. */
export function StepImageThumbs({ parts }: { parts: readonly { kind: string }[] }): JSX.Element | null {
  const tools = parts.filter((part): part is ToolPart => part.kind === 'tool' && ((part as ToolPart).images?.length ?? 0) > 0)
  if (tools.length === 0) return null
  return (
    <span className="mt-1 flex shrink-0 items-center gap-1 pl-1.5" data-testid="chat-step-images">
      {tools.slice(0, 4).map((part) => <ToolImageThumbs key={part.id} part={{ ...part, images: part.images!.slice(0, 4) }} />)}
    </span>
  )
}

/** A web picture a reply shows: never fetched by MDE, which only offers to open it in the system browser. */
export function RemoteImageCard({ url, alt }: { url: string; alt: string }): JSX.Element {
  return (
    <span className="chat-image-card chat-image-note" data-testid="chat-remote-image" contentEditable={false}>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-active text-fg-subtle">
        <Globe aria-hidden className="h-4 w-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-fg-muted">{alt.trim() ? `${alt.trim()} · remote image not loaded` : 'Remote image not loaded'}</span>
        <span className="inbox-code-font truncate text-[11.5px] text-fg-subtle" title={url}>{url}</span>
      </span>
      <button
        type="button"
        data-testid="chat-remote-image-open"
        title="Opens the address in your web browser; MDE itself never loads it"
        onClick={() => openInSystemBrowser(url)}
        className="shrink-0 rounded-lg border border-line-strong px-2.5 py-1 text-xs text-fg transition-colors hover:bg-hover"
      >
        Open in browser
      </button>
    </span>
  )
}

function MissingImageCard({ label, detail }: { label: string; detail: string }): JSX.Element {
  return (
    <span className="chat-image-card chat-image-note" data-testid="chat-missing-image">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-active text-fg-subtle">
        <ImageOff aria-hidden className="h-4 w-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-fg-muted">{label}</span>
        <span className="inbox-code-font truncate text-[11.5px] text-fg-subtle" title={detail}>{detail}</span>
      </span>
    </span>
  )
}

/**
 * A picture a reply shows with `![alt](src)`: a file of the thread's folder is drawn as a card (side by side with the
 * others of its line, see the `chat-image-row` style), a web picture is a card that offers the browser, and anything
 * else says why it is not shown. `more` is how many pictures of the line are folded behind this one.
 */
export function ReplyImage({ src, alt, more = 0 }: { src: string; alt: string; more?: number }): JSX.Element {
  const context = useContext(ChatImagesContext)
  const remote = remoteImageUrl(src)
  const scope = context?.scope
  const fallback = scope && !remote ? folderImage(scope, src, alt, 'Reply') : null
  const image = fallback ? context?.images().find((item) => item.key === fallback.key) ?? fallback : null
  const load = useLoadedImage(image)
  if (remote) return <RemoteImageCard url={remote} alt={alt} />
  if (!image) return <MissingImageCard label={alt.trim() || 'Image not shown'} detail={scope?.directory ? `${src} is not a picture in this folder` : src} />
  if (load.status === 'error') return <MissingImageCard label={load.error} detail={image.file ?? src} />
  const width = load.status === 'ready' ? load.image.width : undefined
  const height = load.status === 'ready' ? load.image.height : undefined
  return (
    <button
      type="button"
      data-testid="chat-reply-image"
      aria-label={`Open ${image.name}`}
      title={image.file ?? image.name}
      onClick={() => openAmong(context, image)}
      className="chat-image-card chat-image-picture"
      style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}
    >
      {load.status === 'ready'
        ? <img src={load.image.url} alt={image.name} draggable={false} />
        : <LoaderCircle aria-label="Loading" className="h-4 w-4 animate-spin text-fg-subtle motion-reduce:animate-none" />}
      {more > 0 && <span className="chat-image-more" aria-label={`${more} more`}>+{more}</span>}
    </button>
  )
}

/**
 * What a conversation gives its rows for its pictures. The value keeps its identity while the scope does: the list is
 * read through it when a picture is opened.
 */
export function useChatImages(messages: readonly ChatMessage[], scope: ChatImageScope): ChatImagesValue {
  const images = useMemo(() => threadImages(messages, scope), [messages, scope])
  const latest = useRef(images)
  latest.current = images
  return useMemo(() => ({ scope, images: () => latest.current }), [scope])
}

/** Gives the conversation's rows what they need to open its pictures. */
export function ChatImagesProvider({ value, children }: { value: ChatImagesValue | null; children: ReactNode }): JSX.Element {
  return <ChatImagesContext.Provider value={value}>{children}</ChatImagesContext.Provider>
}
