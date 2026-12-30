/**
 * A long paste stays apart from what was typed around it: the message holds it between two tags
 * (`<pasted-text>`), where it was pasted. That is how it is kept in the draft, how it is sent, so the agent can tell
 * the person's own words from what they pasted, and how a sent message holds it. The message box and the
 * conversation show it as a chip; everything that reads a message's text uses the functions below. Offsets are
 * UTF-16 indices, as in `text.slice`.
 */

/** A paste of this many lines or characters becomes a chip: about what fills the message box. */
export const PASTE_CHIP_LINES = 12
export const PASTE_CHIP_CHARS = 1500

/** Text with the closing tag in it is wrapped in a numbered pair (`<pasted-text-2>`), so that it cannot end early. */
const TOKEN = /<(pasted-text(?:-\d+)?)>\n([\s\S]*?)\n<\/\1>/g

/** The longest name a chip goes by. */
const NAME_LIMIT = 60

export interface PastedText {
  start: number
  end: number
  /** The text that was pasted, without the tags. */
  content: string
}

export function pastedTexts(text: string): PastedText[] {
  if (!text.includes('<pasted-text')) return []
  return Array.from(text.matchAll(TOKEN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    content: match[2]!,
  }))
}

/** How a paste is written in a message. */
export function pastedTextToken(content: string): string {
  let tag = 'pasted-text'
  for (let number = 2; content.includes(`</${tag}>`); number += 1) tag = `pasted-text-${number}`
  return `<${tag}>\n${content}\n</${tag}>`
}

/** Whether text is long enough to become a chip when it is pasted. */
export function isLongPaste(text: string): boolean {
  return text.length >= PASTE_CHIP_CHARS || lineCount(text) >= PASTE_CHIP_LINES
}

/** Replaces each paste of a message, tags and all, and leaves the rest as it is. */
export function replacePastedTexts(text: string, replace: (paste: PastedText) => string): string {
  const pastes = pastedTexts(text)
  if (pastes.length === 0) return text
  let result = ''
  let from = 0
  for (const paste of pastes) {
    result += text.slice(from, paste.start) + replace(paste)
    from = paste.end
  }
  return result + text.slice(from)
}

/** The message without the tags, for reading or copying it elsewhere. */
export function withoutPasteTags(text: string): string {
  return replacePastedTexts(text, (paste) => paste.content)
}

/** The message with each paste cut to its name, for a title or a preview. */
export function withPasteNames(text: string): string {
  return replacePastedTexts(text, (paste) => `[${pasteName(paste.content)}]`)
}

/**
 * The message with its pastes blotted out, every offset kept. For reading what the person wrote (files, skills,
 * quotes): a `$PATH` or an `@name` in a pasted log is none of theirs.
 */
export function maskPastedTexts(text: string): string {
  return replacePastedTexts(text, (paste) => '\ufffc'.repeat(paste.end - paste.start))
}

function lineCount(text: string): number {
  return text.replace(/\n+$/, '').split('\n').length
}

/** What a paste is called: its first line that says something, without the marks in front of it. */
export function pasteName(content: string): string {
  // Only the start is looked at: a name from far down would say little about the text.
  for (const line of content.slice(0, 4000).split('\n')) {
    const words = line.replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim()
    if ((words.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) continue
    return words.length > NAME_LIMIT ? `${words.slice(0, NAME_LIMIT - 1).trimEnd()}…` : words
  }
  return 'Pasted text'
}

/** How long a paste is, in lines, or in characters when it is a single one. */
export function pasteSize(content: string): string {
  const lines = lineCount(content)
  if (lines > 1) return `${lines.toLocaleString('en-US')} lines`
  return `${content.length.toLocaleString('en-US')} ${content.length === 1 ? 'character' : 'characters'}`
}

/** Whether a paste reads better in a fixed-width font (code, logs, tables) than as prose. */
export function isFixedWidthPaste(content: string): boolean {
  const sample = content.slice(0, 8000)
  const lines = sample.split('\n').filter((line) => line.trim())
  if (lines.length === 0) return false
  // Indented lines and columns, but not list items under one another, or two spaces after a sentence.
  const aligned = lines.filter((line) => /^(?:\t| {2,})(?![-*•\d])/.test(line) || /[^\s.!?:] {2,}\S/.test(line)).length
  const marks = sample.match(/[{}[\]<>=\\|_;$#/`]/g)?.length ?? 0
  return aligned / lines.length > 0.2 || marks / sample.length > 0.025
}
