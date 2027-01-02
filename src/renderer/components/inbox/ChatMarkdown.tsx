import { memo, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { useEditor } from '@tiptap/react'
import { TriangleAlert } from 'lucide-react'
import { CHAT_TEXT_LIMIT } from '@shared/chat-limits'
import { ChatCodeBlock } from '@/components/inbox/ChatCodeBlock'
import { ChatEditorContent, prepareChatEditor } from '@/components/inbox/ChatEditorContent'
import { ChatImage } from '@/components/inbox/ChatImageNode'
import { ChatImagesContext, type ChatImagesValue } from '@/components/inbox/ChatImages'
import { ImagePeekCard, PEEK_DELAY_MS } from '@/components/images/ImagePeek'
import { folderImage } from '@/lib/chat-images'
import { showImage, type ViewerImage } from '@/store/image-viewer'
import { ChatFileSourceContext } from '@/components/inbox/mcp-context'
import { ChatFileLinks, type ChatFileSource } from '@/lib/chat-file-links'
import { externalLinkUrl } from '@/lib/file-viewer'
import { openWebLink } from '@/lib/web-links'
import { linkedThread, markdownPreviewExtensions } from '@/lib/markdown-extensions'
import { openThreadFromToast } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxView } from '@/store/inbox-view'

/** Streaming text is re-parsed at most this often. */
const MARKDOWN_UPDATE_MS = 120
/** A streamed redraw waits at least this many times as long as the last one took. */
const REDRAW_COST_FACTOR = 4

/**
 * The Markdown a reply is drawn from. The parser keeps blank lines at either end as empty paragraphs, which drew a
 * line's worth of room under a text that ended in "\n\n" (as text before a tool call often does), so they are cut.
 * Only whole blank lines go at the start, so an indented first line keeps its indent.
 */
export function chatMarkdownSource(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
}

/** Read-only Markdown for assistant replies and reasoning; the main process checks external links. */
export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  variant = 'message',
  label,
  truncated = false,
}: {
  text: string
  variant?: 'message' | 'reasoning'
  /** The accessible name of the text, for Markdown that is neither a message nor reasoning. */
  label?: string
  /** The text was cut at `CHAT_TEXT_LIMIT`; a note under it says so. */
  truncated?: boolean
}): JSX.Element {
  // Read when the editor looks names up and when one is clicked, so a new source needs no new editor.
  const files = useContext(ChatFileSourceContext)
  const imagesRef = useRef<ChatImagesValue | null>(null)
  imagesRef.current = useContext(ChatImagesContext)
  // The picture a file chip names, while the pointer rests on the chip.
  const [peek, setPeek] = useState<{ image: ViewerImage; anchor: DOMRect } | null>(null)
  const fullPaths = useInboxView((view) => view.fullFilePaths)
  const peekTimer = useRef<number | null>(null)
  useEffect(() => () => { if (peekTimer.current !== null) window.clearTimeout(peekTimer.current) }, [])
  useEffect(() => {
    if (!peek) return
    const hide = (): void => setPeek(null)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('pointerdown', hide, true)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('pointerdown', hide, true)
    }
  }, [peek])
  const filesRef = useRef<ChatFileSource | null>(files)
  filesRef.current = files
  const editor = useEditor(
    {
      extensions: [
        ...markdownPreviewExtensions().filter((extension) => extension.name !== 'codeBlock'),
        ChatCodeBlock,
        ChatImage,
        ChatFileLinks.configure({ source: filesRef }),
      ],
      content: chatMarkdownSource(text),
      contentType: 'markdown',
      editable: false,
      injectCSS: false,
      editorProps: {
        attributes: {
          class: variant === 'reasoning' ? 'markdown-prose chat-markdown' : 'markdown-prose chat-markdown chat-reply',
          'aria-label': label ?? (variant === 'reasoning' ? 'Assistant reasoning' : 'Assistant message'),
        },
      },
      immediatelyRender: true,
      // With ChatEditorContent below: draws the reply once instead of three times. Relies on Tiptap internals; see there.
      onBeforeCreate: prepareChatEditor,
      shouldRerenderOnTransaction: false,
    },
    [],
  )
  const latest = useRef(text)
  latest.current = text

  // The editor starts with the text it is given, so only a change to it needs the editor to be filled again. Redrawing
  // what is already drawn would replace its nodes under a selection or a search match for nothing.
  // While text streams in, it is redrawn on a steady beat rather than once the stream pauses, and the beat slows as the
  // text grows: each redraw parses all of it, so the wait is a few times what the last one took, which keeps a long
  // reply from taking up the renderer.
  const drawn = useRef(text)
  const redrawCost = useRef(0)
  const timer = useRef<number | null>(null)
  useEffect(() => {
    if (drawn.current === text || timer.current !== null) return
    timer.current = window.setTimeout(() => {
      timer.current = null
      if (drawn.current === latest.current) return
      const started = performance.now()
      drawn.current = latest.current
      editor.commands.setContent(chatMarkdownSource(latest.current), { contentType: 'markdown', emitUpdate: false })
      redrawCost.current = performance.now() - started
    }, Math.max(MARKDOWN_UPDATE_MS, redrawCost.current * REDRAW_COST_FACTOR))
  }, [text, editor])
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])

  /** A file of the thread's folder that the reply names, clicked or chosen with the keyboard: it opens in the viewer. */
  const fileChip = (target: HTMLElement): HTMLElement | null | undefined =>
    target.closest<HTMLElement>('[data-file-path]') ?? target.closest('a')?.querySelector<HTMLElement>('[data-file-path]')
  // A picture opens in the image viewer instead, among the conversation's pictures; the middle button still opens
  // its file beside the conversation.
  const chipImage = (chip: HTMLElement | null | undefined): ViewerImage | null => {
    const path = chip?.dataset.filePath
    const context = imagesRef.current
    if (!path || chip?.dataset.fileImage === undefined || !context) return null
    const image = folderImage(context.scope, path, '', 'Reply')
    return image ? context.images().find((item) => item.key === image.key) ?? image : null
  }
  const openFile = (target: HTMLElement, beside = false): boolean => {
    const chip = fileChip(target)
    const path = chip?.dataset.filePath
    if (!path || !filesRef.current) return false
    const image = beside ? null : chipImage(chip)
    if (image) {
      const all = imagesRef.current?.images() ?? []
      showImage(all.some((item) => item.key === image.key) ? all : [image], image.key)
      return true
    }
    const line = Number(chip.dataset.fileLine)
    filesRef.current.open(line > 0 ? { path, line } : { path }, beside)
    return true
  }

  // The middle button opens a file beside the conversation. Held down on a file, it would start scrolling instead.
  const onMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.button === 1 && filesRef.current && fileChip(event.target as HTMLElement)) event.preventDefault()
  }
  const onAuxClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.button === 1 && openFile(event.target as HTMLElement, true)) event.preventDefault()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' || !(event.target as HTMLElement).matches('[data-file-path]')) return
    event.preventDefault()
    openFile(event.target as HTMLElement)
  }

  const onPointerOver = (event: MouseEvent<HTMLDivElement>): void => {
    const chip = fileChip(event.target as HTMLElement)
    if (peekTimer.current !== null) window.clearTimeout(peekTimer.current)
    peekTimer.current = null
    const image = chipImage(chip)
    if (!image || !chip) {
      if (peek) setPeek(null)
      return
    }
    if (peek?.image.key === image.key) return
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = null
      setPeek({ image, anchor: chip.getBoundingClientRect() })
    }, PEEK_DELAY_MS)
  }
  const onPointerLeave = (): void => {
    if (peekTimer.current !== null) window.clearTimeout(peekTimer.current)
    peekTimer.current = null
    setPeek(null)
  }

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (openFile(event.target as HTMLElement)) {
      event.preventDefault()
      return
    }
    const anchor = (event.target as HTMLElement).closest('a')
    if (!anchor) return
    event.preventDefault()
    const href = anchor.getAttribute('href')
    if (!href) return
    const threadId = linkedThread(href)
    if (threadId) {
      openThreadFromToast(threadId)
      return
    }
    const external = externalLinkUrl(href)
    if (external) openWebLink(external)
  }

  return (
    <>
    <div
      className={cn(
        'min-w-0 break-words',
        // Reasoning is shown on the rail of its row, which is its left edge. The line height comes after the size:
        // cn treats a text size as also setting the line height, so it would drop a leading class placed before it.
        variant === 'reasoning' ? 'text-[13px] text-fg-muted' : 'text-[14px] leading-[1.65] text-[var(--chat-text)]',
      )}
      onClick={onClick}
      onPointerOver={onPointerOver}
      onPointerLeave={onPointerLeave}
      onMouseDown={onMouseDown}
      onAuxClick={onAuxClick}
      onKeyDown={onKeyDown}
      // The agent's replies are searched; its reasoning is not.
      data-chat-searchable={variant === 'message' ? '' : undefined}
      // The files it names show their folders too (see `.chat-file-dir` in index.css).
      data-full-paths={fullPaths ? '' : undefined}
    >
      <ChatEditorContent editor={editor} />
    </div>
    {truncated && <TruncatedNote variant={variant} />}
    {peek && createPortal(<ImagePeekCard image={peek.image} anchor={peek.anchor} />, document.body)}
    </>
  )
})

/**
 * Under a reply or reasoning cut at the limit. It names the exact limit, so that it reads as what it nearly always is:
 * a sign that the agent went wrong, not that MDE lost text it should have shown.
 */
function TruncatedNote({ variant }: { variant: 'message' | 'reasoning' }): JSX.Element {
  return (
    <p role="note" data-testid="chat-text-truncated" className="mt-2 flex items-start gap-1.5 rounded-md border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-[12px] text-fg-muted">
      <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" />
      <span>
        {variant === 'reasoning' ? 'This reasoning' : 'This reply'} is longer than {CHAT_TEXT_LIMIT.toLocaleString('en-US')} characters
        (1 MiB), the most MDE shows, so the rest is not shown. Ordinary replies are a few thousand characters; one this
        long usually means something went wrong, such as an agent stuck repeating itself.
      </span>
    </p>
  )
}
