/**
 * Where a quote came from in the conversation. A quote is the text of a selection, and the conversation draws
 * that text with its Markdown formatting, its paragraphs and its lists, so the two agree on the characters but
 * not on the spaces and line breaks between them. A quote is found by its characters alone: the spaces of both
 * are left out of the comparison. The cards that show quotes are not looked in, so a quote is found where it was
 * written, not where it was quoted.
 */

/** The colours of the quotes, one for each place in the message (1–5, then again). Text on them is dark. */
export const QUOTE_COLORS = ['#5b8cff', '#c084fc', '#34d399', '#f59e0b', '#f472b6'] as const

/** The colour of the quote at a place in the message, counted from 0. */
export function quoteColor(index: number): string {
  return QUOTE_COLORS[index % QUOTE_COLORS.length]!
}

/** The name of the highlight that paints the quotes of a colour (see `::highlight` in chat-find.css). */
export function quoteHighlightName(index: number): string {
  return `chat-quote-${(index % QUOTE_COLORS.length) + 1}`
}

/** The highlight that flashes a quote's source when it is jumped to. */
export const QUOTE_FLASH_HIGHLIGHT = 'chat-quote-flash'

/** Marks the cards that show quotes; their text is not where a quote came from. */
export const QUOTE_CARD_SELECTOR = '[data-quote-card]'

/** The text compared: everything but white space. */
export function compact(text: string): string {
  return text.replace(/\s+/g, '')
}

/** The characters of an element's text other than white space, with the text node and place each is at. */
interface Characters {
  text: string
  nodes: Text[]
  /** For each character: which of `nodes` it is in, and where in it. */
  node: number[]
  offset: number[]
}

/** White space, as `\s` matches it, read from a character code without a regular expression for the usual ones. */
function blank(data: string, at: number): boolean {
  const code = data.charCodeAt(at)
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13)
  if (code < 127) return false
  return /\s/.test(data[at]!)
}

function characters(root: Element, skipCards: boolean): Characters {
  const chars: string[] = []
  const nodes: Text[] = []
  const node: number[] = []
  const offset: number[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (item) => (skipCards && item.parentElement?.closest(QUOTE_CARD_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  for (let item = walker.nextNode() as Text | null; item; item = walker.nextNode() as Text | null) {
    const data = item.data
    const index = nodes.push(item) - 1
    let from = -1
    for (let at = 0; at < data.length; at += 1) {
      if (blank(data, at)) {
        if (from >= 0) chars.push(data.slice(from, at))
        from = -1
        continue
      }
      if (from < 0) from = at
      node.push(index)
      offset.push(at)
    }
    if (from >= 0) chars.push(data.slice(from))
  }
  return { text: chars.join(''), nodes, node, offset }
}

/**
 * The text a quote is looked for by: all of it, then, when it is not found as a whole (it ran across two
 * messages, or part of it is drawn as something other than text), its longest line.
 */
export function quoteNeedles(quote: string): string[] {
  const whole = compact(quote)
  if (!whole) return []
  const lines = quote.split('\n').map(compact).filter((line) => line.length >= 6)
  const longest = lines.sort((a, b) => b.length - a.length)[0]
  return longest && longest !== whole ? [whole, longest] : [whole]
}

/**
 * The range a quote is drawn at inside the elements, looked through in order: the first place it is found, or
 * the last with `last`. `occurrence` picks which of the places in the first element that has the quote, counted
 * from 0, as `quoteOccurrence` gave it for the selection it was taken from: the same words can be in a message
 * more than once. Null when it is not drawn there. The cards that show quotes are looked in only when it is
 * nowhere else, for a quote of a quote.
 */
export function findQuoteRange(elements: readonly Element[], quote: string, last = false, occurrence?: number): Range | null {
  return findIn(elements, quote, last, true, occurrence) ?? findIn(elements, quote, last, false, occurrence)
}

/** Where the `count`th place of the needle in the text is (from 0), or the first when there are not that many. */
function nthIndex(text: string, needle: string, count: number): number {
  const first = text.indexOf(needle)
  let at = first
  for (let seen = 0; seen < count && at >= 0; seen += 1) at = text.indexOf(needle, at + 1)
  return at >= 0 ? at : first
}

function findIn(elements: readonly Element[], quote: string, last: boolean, skipCards: boolean, occurrence?: number): Range | null {
  const needles = quoteNeedles(quote)
  if (needles.length === 0) return null
  const texts = elements.map((element) => characters(element, skipCards))
  for (const [which, needle] of needles.entries()) {
    const order = last ? [...texts].reverse() : texts
    for (const { text, nodes, node, offset } of order) {
      const at = which === 0 && occurrence !== undefined ? nthIndex(text, needle, occurrence)
        : last ? text.lastIndexOf(needle) : text.indexOf(needle)
      if (at < 0) continue
      const end = at + needle.length - 1
      const range = document.createRange()
      range.setStart(nodes[node[at]!]!, offset[at]!)
      range.setEnd(nodes[node[end]!]!, offset[end]! + 1)
      return range
    }
  }
  return null
}

/**
 * Which of the places of the quote in the element the selection is, counted from 0 (see `findQuoteRange`), or
 * undefined when the selection does not start at one of them.
 */
export function quoteOccurrence(element: Element, selection: Range, quote: string): number | undefined {
  const needle = compact(quote)
  if (!needle) return undefined
  const { text, nodes, node, offset } = characters(element, true)
  // The first character at or after the start of the selection; the characters are in document order.
  let low = 0
  let high = node.length
  while (low < high) {
    const middle = (low + high) >> 1
    let side: number
    try {
      side = selection.comparePoint(nodes[node[middle]!]!, offset[middle]!)
    } catch {
      return undefined
    }
    if (side < 0) low = middle + 1
    else high = middle
  }
  let count = 0
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    if (at === low) return count
    if (at > low) return undefined
    count += 1
  }
  return undefined
}

/** The messages of the conversation drawn under `root`, in order (`data-chat-message` in the markup). */
export function messageElements(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-chat-message]'))
    // A message inside a message (a subagent's, drawn in its row) is looked through with the outer one.
    .filter((element) => !element.parentElement?.closest('[data-chat-message]'))
}

/**
 * Where to look for a quote: the message it was taken from when that is known and drawn, else the messages
 * before `before` (a sent message looks back from itself), else all of them; the newest first is the caller's
 * choice (`findQuoteRange(..., true)`).
 */
export function quoteSearchElements(root: ParentNode, source: { messageId?: string; before?: string }): HTMLElement[] {
  const all = messageElements(root)
  if (source.messageId) {
    const own = all.filter((element) => element.dataset.chatMessage === source.messageId)
    if (own.length > 0) return own
  }
  if (source.before) {
    const index = all.findIndex((element) => element.dataset.chatMessage === source.before)
    if (index >= 0) return all.slice(0, index)
  }
  return all
}

/** The Custom Highlight API, missing in some places (tests). */
function registry(): { set: (name: string, value: unknown) => void; delete: (name: string) => void } | undefined {
  return typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: { set: (name: string, value: unknown) => void; delete: (name: string) => void } }).highlights : undefined
}

/** Paints the quotes' sources, each in the colour of its place; a place without a range paints nothing. */
export function paintQuoteSources(ranges: readonly (Range | null)[]): void {
  const highlights = registry()
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Highlight) return
  for (let color = 0; color < QUOTE_COLORS.length; color += 1) {
    const mine = ranges.filter((range, index): range is Range => range !== null && index % QUOTE_COLORS.length === color)
    if (mine.length > 0) highlights.set(quoteHighlightName(color), new Highlight(...mine))
    else highlights.delete(quoteHighlightName(color))
  }
}

/** The highlight of the passage the open side chat is about. */
export const SIDE_SOURCE_HIGHLIGHT = 'chat-side-source'

/** Marks the passage the open side chat is about, or none. */
export function paintSideSource(range: Range | null): void {
  const highlights = registry()
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Highlight) return
  if (range) highlights.set(SIDE_SOURCE_HIGHLIGHT, new Highlight(range))
  else highlights.delete(SIDE_SOURCE_HIGHLIGHT)
}

/** Flashes the range for a moment, as the place a jump landed on. */
export function flashQuoteSource(range: Range, ms = 1400): () => void {
  const highlights = registry()
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Highlight) return () => undefined
  highlights.set(QUOTE_FLASH_HIGHLIGHT, new Highlight(range))
  const timer = setTimeout(() => highlights.delete(QUOTE_FLASH_HIGHLIGHT), ms)
  return () => {
    clearTimeout(timer)
    highlights.delete(QUOTE_FLASH_HIGHLIGHT)
  }
}
