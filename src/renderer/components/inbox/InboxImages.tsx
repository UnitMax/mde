import { useContext, useMemo } from 'react'
import { ImageOff } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { revealChatMessage, threadImages, type ChatImageScope } from '@/lib/chat-images'
import { useInboxChat } from '@/store/inbox-chat'
import { showImage, type ViewerImage } from '@/store/image-viewer'
import { useWorkspace } from '@/store/workspace'
import { useLoadedImage } from '@/components/images/use-loaded-image'
import { ChatImagesContext } from './ChatImages'

function Tile({ image, onOpen }: { image: ViewerImage; onOpen: () => void }): JSX.Element {
  // A file a reply shows came without a preview; it is loaded for its tile.
  const load = useLoadedImage(image, !image.thumbnail)
  const src = image.thumbnail ?? (load.status === 'ready' ? load.image.url : undefined)
  return (
    <button
      type="button"
      data-testid="inbox-image-tile"
      title={image.file && image.file !== image.name ? `${image.name} — ${image.file}` : image.name}
      aria-label={`Open ${image.name}`}
      onClick={onOpen}
      className="group/tile grid aspect-[4/3] min-w-0 cursor-zoom-in place-items-center overflow-hidden rounded-lg border border-line-strong bg-bg transition-[border-color] hover:border-fg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {src
        ? <img src={src} alt="" draggable={false} className="h-full w-full object-cover transition-transform duration-200 group-hover/tile:scale-[1.03]" />
        : load.status === 'error'
          ? <ImageOff aria-hidden className="h-4 w-4 text-fg-subtle" />
          : null}
    </button>
  )
}

/**
 * Every picture in a thread, by message, as tiles: the ones the person sent, the ones tools gave the agent and the
 * files its replies show. A tile opens the image viewer there, with all of them to step through. It is the Images
 * peek under the header's count and, pinned, a view of the right-hand sidebar.
 */
export function InboxImages({ thread, onOpened }: { thread: InboxThread; onOpened?: () => void }): JSX.Element {
  const messages = useInboxChat((state) => state.threads[thread.id]?.messages)
  const context = useContext(ChatImagesContext)
  const removed = thread.worktreeRemovedAt !== undefined
  const own = useMemo<ChatImageScope>(() => ({
    threadId: thread.id,
    directory: removed ? null : thread.directory,
    ...(removed ? {} : { openFile: (path: string) => useWorkspace.getState().openFile(thread.id, path) }),
    reveal: (messageId: string) => revealChatMessage(thread.id, messageId),
  }), [removed, thread.directory, thread.id])
  // Inside the conversation the conversation's own list is used, so the viewer steps through the same pictures.
  const scope = context && context.scope.threadId === thread.id && !context.scope.sessionId ? context.scope : own
  const images = useMemo(() => threadImages(messages ?? [], scope), [messages, scope])
  const groups = useMemo(() => {
    const result: Array<{ label: string; images: ViewerImage[] }> = []
    for (const image of images) {
      const last = result[result.length - 1]
      if (last?.label === image.group) last.images.push(image)
      else result.push({ label: image.group, images: [image] })
    }
    return result
  }, [images])

  if (images.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-xs text-fg-muted" data-testid="inbox-images-empty">
        No images in this thread yet. Pictures you attach, the ones the agent looks at and the ones it shows you appear here.
      </p>
    )
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-testid="inbox-images">
      {groups.map((group, position) => (
        <section key={`${position}:${group.label}`} aria-label={group.label}>
          <h4 className="px-0.5 pb-1.5 pt-3 text-[10.5px] uppercase tracking-[0.04em] text-fg-subtle">
            {group.label} · {group.images.length}
          </h4>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5">
            {group.images.map((image) => (
              <Tile
                key={image.key}
                image={image}
                onOpen={() => {
                  onOpened?.()
                  showImage(images, image.key)
                }}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
