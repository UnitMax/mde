import { withPasteNames } from './pasted-text'

/** Names a side chat after its first question: the first line written, without the passages quoted before it. */
export function sideChatTitle(question: string): string {
  const line = withPasteNames(question).split('\n').map((text) => text.trim()).find((text) => text && !text.startsWith('>') && text !== '---')
  const title = line?.replace(/\s+/g, ' ') ?? 'About a quote'
  return title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title
}

/** Marks the context OpenCode is given of a side chat that a thread was continued from (its `metadata.source`). */
export const SIDE_CHAT_SOURCE = 'mde-side-chat'
