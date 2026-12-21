/**
 * How a code block of a reply is laid out: each line of the code is a box of its own, so that a line too long for the
 * column goes on under its own indent, and does not read as a new line of code. The boxes are a mark on the text, which
 * leaves the text itself, and every place in it, as it was: selection, search, quotes and copying see the code alone.
 */

import { Mark } from '@tiptap/core'
import { languageForFence } from '@/lib/code-languages'

export const CODE_LINE_MARK = 'chatCodeLine'

/** As wide as a tab is drawn (`tab-size` of `.chat-code-block` in index.css). */
const TAB_WIDTH = 4
/** How much further in than its own indent a line goes on. */
const CONTINUED = 2
/** A line indented deeper than this goes on no further in, so that it keeps some width. */
const MAX_INDENT = 24
/** A longer block (the limit of its coloring, too) is not laid out by line; its lines still wrap. */
const MAX_LINED_CHARS = 200_000

/** Code that takes up more rows than this is folded to its first ones (`.chat-code-fold` in index.css). */
export const FOLD_ROWS = 25
/** About how many characters fit in a row, to tell how many rows a long line takes. */
const ROW_CHARS = 90

/** How far in the rest of a wrapped line starts, in characters. */
export function lineHang(line: string): number {
  let indent = 0
  let tabs = false
  for (const char of line) {
    if (char === ' ') indent += 1
    else if (char === '\t') {
      indent += TAB_WIDTH - (indent % TAB_WIDTH)
      tabs = true
    } else break
  }
  const hang = Math.min(indent, MAX_INDENT) + CONTINUED
  // Tab stops are counted from where the rest of the line starts, so with tabs that has to be on a tab stop.
  return tabs || line.includes('\t') ? Math.ceil(hang / TAB_WIDTH) * TAB_WIDTH : hang
}

/** The code by line, each with the line break that ends it. */
export function codeLines(code: string): string[] {
  return code.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export function lineCount(code: string): number {
  return codeLines(code).length
}

/** Whether the code is long enough to be folded: many lines, or a few so long that they wrap into many. */
export function foldsCode(code: string): boolean {
  let rows = 0
  for (const line of codeLines(code)) {
    rows += Math.max(1, Math.ceil((line.length - 1) / ROW_CHARS))
    if (rows > FOLD_ROWS) return true
  }
  return false
}

/** What a block's language is called, or null when its fence names none (or only says that it is text). */
export function languageLabel(fence: string | null | undefined): string | null {
  const known = languageForFence(fence ?? '')
  if (known) return known.name
  const name = fence?.trim().split(/\s+/, 1)[0] ?? ''
  return !name || /^(?:text|txt|plain|plaintext|output|none)$/i.test(name) ? null : name.slice(0, 24)
}

interface TextJson {
  type: string
  text: string
  marks?: Array<{ type: string; attrs: { line: number; hang: number } }>
}

/** The text of a code block, one marked piece per line. */
export function linedText(code: string): TextJson[] {
  if (!code) return []
  if (code.length > MAX_LINED_CHARS) return [{ type: 'text', text: code }]
  return codeLines(code).map((text, line) => ({
    type: 'text',
    text,
    // The number keeps two lines with the same indent from being taken as one.
    marks: [{ type: CODE_LINE_MARK, attrs: { line, hang: lineHang(text) } }],
  }))
}

export const ChatCodeLine = Mark.create({
  name: CODE_LINE_MARK,
  inclusive: false,
  addAttributes: () => ({ line: { default: 0, rendered: false }, hang: { default: CONTINUED, rendered: false } }),
  renderHTML: ({ mark }) => ['span', { class: 'chat-code-line', style: `--hang:${Number(mark.attrs.hang)}` }, 0],
})
