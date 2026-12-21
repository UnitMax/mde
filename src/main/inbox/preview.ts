import { INBOX_PREVIEW_MAX_LENGTH, type ChatMessage, type InboxThread } from '@shared/types'
import type { OpenCodeServiceClient } from '../opencode/service/client'
import { parseMessagesPage } from '../opencode/service/parse'

/** The newest messages read to find the last reply; a turn of many tool calls still ends in one of them. */
const PAGE_SIZE = 20
/** A page too big for the client is asked again with this many. */
const SMALL_PAGE_SIZE = 3

/**
 * Markdown as the plain words someone reads: no code blocks, images, emphasis marks, heading or list markers, table
 * rules, or control characters, on one line. A link keeps its text. Long text is cut at a word, with an ellipsis.
 */
export function plainPreview(markdown: string): string | null {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    // Table rules and thematic breaks.
    .replace(/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    // Underscores only around words, so snake_case names keep theirs.
    .replace(/(?<![\w])(__?)(?=\S)(.+?)(?<=\S)\1(?![\w])/g, '$2')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  if (text.length <= INBOX_PREVIEW_MAX_LENGTH) return text
  const cut = text.slice(0, INBOX_PREVIEW_MAX_LENGTH - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > INBOX_PREVIEW_MAX_LENGTH * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** The text of the newest assistant message that has any, as a preview; messages are oldest first. */
export function lastReplyPreview(messages: readonly ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.kind !== 'assistant') continue
    const text = message.parts.flatMap((part) => (part.kind === 'text' && part.text.trim() ? [part.text] : [])).join('\n\n')
    const preview = text ? plainPreview(text) : null
    if (preview) return preview
  }
  return null
}

/** Reads the thread's newest messages from its OpenCode service and returns the preview of its last reply. */
export async function readThreadPreview(client: Pick<OpenCodeServiceClient, 'request'>, thread: Pick<InboxThread, 'id' | 'target'>): Promise<string | null> {
  const read = async (limit: number): Promise<string | null> => {
    const answer = await client.request(thread.target, 'session.message.list', {
      params: { sessionID: thread.id },
      query: { limit: String(limit), order: 'desc' },
    })
    return lastReplyPreview(parseMessagesPage(answer, false, limit).messages)
  }
  try {
    return await read(PAGE_SIZE)
  } catch (error) {
    // Twenty messages with long tool output can be more than the client takes; the last few still have the reply.
    if (error instanceof Error && error.message === 'The OpenCode service sent more data than MDE accepts.') return read(SMALL_PAGE_SIZE)
    throw error
  }
}
