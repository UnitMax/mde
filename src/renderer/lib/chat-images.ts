import type { ChatAttachment, ChatMessage, ChatPart, ChatToolImage } from '@shared/types'
import { fileReference } from '@/lib/chat-file-links'
import { isImagePath, markdownImages, remoteImageUrl } from '@/lib/images'
import type { ViewerImage } from '@/store/image-viewer'

/** How each open conversation scrolls to one of its messages, so a picture opened from anywhere can lead back to it. */
const revealers = new Map<string, (messageId: string) => void>()

/** Lets a conversation be scrolled to its messages from outside it; returns the undoing. */
export function registerChatReveal(threadId: string, reveal: (messageId: string) => void): () => void {
  revealers.set(threadId, reveal)
  return () => { if (revealers.get(threadId) === reveal) revealers.delete(threadId) }
}

/** Scrolls an open conversation to one of its messages; nothing when it is not open. */
export function revealChatMessage(threadId: string, messageId: string): void {
  revealers.get(threadId)?.(messageId)
}

/** The conversation the pictures are in, and what may be done with them. */
export interface ChatImageScope {
  threadId: string
  /** A subagent's conversation inside the thread. */
  sessionId?: string
  /** The thread's folder: a path a reply writes under it is one of its files. Null when it has none (a deleted worktree). */
  directory: string | null
  /** Opens a file of the folder in MDE's file viewer. */
  openFile?: (path: string) => void
  /** Scrolls the conversation to a message. */
  reveal?: (messageId: string) => void
}

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

/** One formatter for all of them: `toLocaleTimeString` makes a new one for each time, which is slow. */
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

function clock(time: number): string {
  return CLOCK.format(time)
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** A picture's place among a sent message's files: the number its attachment ID ends with (`<message>-<index>`). */
export function attachmentIndex(attachment: ChatAttachment): number | null {
  const match = /-(\d+)$/.exec(attachment.id)
  return match ? Number(match[1]) : null
}

export function isImageAttachment(attachment: ChatAttachment): boolean {
  return attachment.mime.startsWith('image/')
}

/** The key of a file of the thread's folder in the image cache, shared by every place that shows it. */
export function folderImageKey(threadId: string, path: string): string {
  return `file:${threadId}:${path}`
}

/** A picture the person sent with a message. */
export function attachmentImage(scope: ChatImageScope, message: Extract<ChatMessage, { kind: 'user' }>, attachment: ChatAttachment, group: string): ViewerImage | null {
  const index = attachmentIndex(attachment)
  if (index === null || !isImageAttachment(attachment)) return null
  const { threadId, sessionId } = scope
  return {
    key: `chat:${threadId}:${sessionId ?? ''}:${message.id}:file-${index}`,
    name: attachment.name,
    group,
    ...(attachment.thumbnail ? { thumbnail: attachment.thumbnail } : {}),
    mime: attachment.mime,
    size: attachment.size,
    ...(attachment.width ? { width: attachment.width, height: attachment.height } : {}),
    read: () => window.api.chat.image({ kind: 'message', threadId, ...(sessionId ? { sessionId } : {}), messageId: message.id, index }),
    ...(scope.reveal ? { reveal: () => scope.reveal?.(message.id), source: group } : {}),
  }
}

/** A picture a tool gave the agent. */
export function toolImage(scope: ChatImageScope, messageId: string, part: ToolPart, image: ChatToolImage, group: string): ViewerImage {
  const { threadId, sessionId } = scope
  const reference = image.path && scope.directory ? fileReference(image.path, scope.directory) : null
  const openFile = scope.openFile
  return {
    key: `chat:${threadId}:${sessionId ?? ''}:${messageId}:${part.id}:${image.index}`,
    name: image.name,
    ...(reference ? { file: reference.path } : {}),
    group,
    ...(image.thumbnail ? { thumbnail: image.thumbnail } : {}),
    mime: image.mime,
    ...(image.size ? { size: image.size } : {}),
    ...(image.width ? { width: image.width, height: image.height } : {}),
    read: () => window.api.chat.image({ kind: 'tool', threadId, ...(sessionId ? { sessionId } : {}), messageId, partId: part.id, index: image.index }),
    ...(reference && openFile ? { openFile: () => openFile(reference.path) } : {}),
    ...(scope.reveal ? { reveal: () => scope.reveal?.(messageId), source: group } : {}),
  }
}

/**
 * A picture a reply shows that is a file of the thread's folder (`![alt](src)` or a path it names), or null for
 * anything else: a web address, a path outside the folder, a file that is no picture.
 */
export function folderImage(scope: ChatImageScope, src: string, alt: string, group: string, messageId?: string): ViewerImage | null {
  if (!scope.directory || remoteImageUrl(src)) return null
  const reference = fileReference(src, scope.directory)
  if (!reference || !isImagePath(reference.path)) return null
  const { threadId } = scope
  const path = reference.path
  const openFile = scope.openFile
  return {
    key: folderImageKey(threadId, path),
    name: alt.trim() || baseName(path),
    file: path,
    group,
    read: () => window.api.files.image({ sessionId: threadId, path }),
    ...(openFile ? { openFile: () => openFile(path) } : {}),
    ...(scope.reveal && messageId ? { reveal: () => scope.reveal?.(messageId), source: group } : {}),
  }
}

/** The group label of the person's message, and of the agent's turn that follows it. */
export function userGroup(time: number): string {
  return `You · ${clock(time)}`
}

/**
 * Every picture of a conversation, in order: the ones the person sent, the ones tools gave the agent, and the files of
 * the folder its replies show. Pictures of the agent's whole turn share one group, named by when the turn began. A
 * file shown more than once is listed once, where it is first shown. It runs for every bit of text that streams in, so
 * a group is named only once a picture needs it.
 */
export function threadImages(messages: readonly ChatMessage[], scope: ChatImageScope): ViewerImage[] {
  const images: ViewerImage[] = []
  const seen = new Set<string>()
  const add = (image: ViewerImage | null): void => {
    if (!image || seen.has(image.key)) return
    seen.add(image.key)
    images.push(image)
  }
  let turn: string | null = null
  let turnStart: number | null = null
  const turnGroup = (): string => (turn ??= `Agent · ${clock(turnStart!)}`)
  for (const message of messages) {
    if (message.kind === 'user') {
      turn = null
      turnStart = null
      if (!message.attachments?.length) continue
      const group = userGroup(message.time)
      for (const attachment of message.attachments) add(attachmentImage(scope, message, attachment, group))
      continue
    }
    if (message.kind !== 'assistant') continue
    turnStart ??= message.time
    for (const part of message.parts) {
      if (part.kind === 'tool') for (const image of part.images ?? []) add(toolImage(scope, message.id, part, image, turnGroup()))
      else if (part.kind === 'text') for (const { src, alt } of markdownImages(part.text)) add(folderImage(scope, src, alt, turnGroup(), message.id))
    }
  }
  return images
}

/**
 * How many pictures a conversation has, as its count in the header says without knowing the folder: the ones the
 * person sent, the ones tools gave the agent, and the picture files (not web addresses) its replies show, each once.
 */
export function countThreadImages(messages: readonly ChatMessage[]): number {
  let count = 0
  const shown = new Set<string>()
  for (const message of messages) {
    if (message.kind === 'user') count += (message.attachments ?? []).filter((file) => isImageAttachment(file) && attachmentIndex(file) !== null).length
    else if (message.kind === 'assistant') {
      for (const part of message.parts) {
        if (part.kind === 'tool') count += part.images?.length ?? 0
        else if (part.kind === 'text') {
          for (const { src } of markdownImages(part.text)) {
            if (remoteImageUrl(src) || !isImagePath(src.split(/[?#]/)[0] ?? '') || shown.has(src)) continue
            shown.add(src)
            count += 1
          }
        }
      }
    }
  }
  return count
}
