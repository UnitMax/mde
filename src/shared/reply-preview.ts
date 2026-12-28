import { INBOX_PREVIEW_MAX_LENGTH, type ChatMessage } from './types'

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
