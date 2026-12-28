/**
 * Whether a quote is Markdown, and its first words without the Markdown marks. A quote is mostly text selected in the
 * conversation, which has no marks, or terminal output, where a mark is only a character; an answer of a side chat is
 * added as the Markdown it was written in. A quote does not say which it is once it is in a draft or a sent message, so
 * it is told by marks that plain text hardly ever has.
 */

/** Marks inside a line. Bold stands at the edge of words, so that the stars of file patterns are none. */
const BOLD = /(?<![\w*/\\])\*\*(?=[^\s*])([^\n]{0,400}?[^\s*])\*\*(?![\w*/\\])/
const ITALIC = /(?<![\w*/\\])\*(?=[^\s*])([^*\n]{0,400}?[^\s*])\*(?![\w*/\\])/
const CODE = /(?<!`)`([^`\n]{1,400})`(?!`)/
const LINK = /!?\[([^\]\n]{0,400})\]\([^)\s]{1,2000}(?:\s+"[^"\n]{0,400}")?\)/
const FENCE = /^ {0,3}(?:```|~~~)/m
/** One # alone also starts a comment in many languages. */
const HEADING = /^ {0,3}#{2,6}\s+\S/m
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*\|[ \t|:-]*$/m
/** A line set in that is no list item: laid out by hand, as compiler messages are, which also put names in backticks. */
const LAID_OUT = /^[ \t]+(?![-*+][ \t]|\d+[.)][ \t]|\s)/m

/** Only so much of a long quote is looked at. */
const LOOKED_AT = 20_000

export function isMarkdownQuote(quote: string): boolean {
  const text = quote.slice(0, LOOKED_AT)
  return FENCE.test(text) || HEADING.test(text) || TABLE_RULE.test(text) || BOLD.test(text) || LINK.test(text) || (CODE.test(text) && !LAID_OUT.test(text))
}

/** A run of the preview's text. */
export interface QuoteRun {
  text: string
  style?: 'strong' | 'em' | 'code'
}

/** More than the lines of a shut card hold. */
const PREVIEW_LENGTH = 700

const INLINE = new RegExp(`${BOLD.source}|${CODE.source}|${LINK.source}|${ITALIC.source}`, 'g')

/** The runs of a line: bold, italics and code as such, a link as its text. */
function runsOf(line: string, style?: 'strong' | 'em'): QuoteRun[] {
  const runs: QuoteRun[] = []
  const add = (text: string, how?: QuoteRun['style']): void => { if (text) runs.push(how ? { text, style: how } : { text }) }
  let end = 0
  for (const match of line.matchAll(INLINE)) {
    add(line.slice(end, match.index), style)
    const [, bold, code, link, italic] = match
    if (bold !== undefined) runs.push(...runsOf(bold, 'strong'))
    else if (code !== undefined) add(code.trim(), 'code')
    else if (link) runs.push(...runsOf(link, style))
    else if (italic !== undefined) runs.push(...runsOf(italic, style ?? 'em'))
    end = match.index + match[0].length
  }
  add(line.slice(end), style)
  return runs
}

/** The start of a Markdown quote as one run of text: its lines after each other, with a dot between list items and the like. */
export function quotePreview(quote: string): QuoteRun[] {
  const runs: QuoteRun[] = []
  let length = 0
  let fenced = false
  for (const raw of quote.slice(0, PREVIEW_LENGTH * 3).split('\n')) {
    if (length > PREVIEW_LENGTH) break
    if (/^\s*(?:```|~~~)/.test(raw)) {
      fenced = !fenced
      continue
    }
    if (!fenced && (/^\s*(?:[-*_][ \t]*){3,}$/.test(raw) || /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|[ \t|:-]*$/.test(raw))) continue
    const line = fenced ? raw.trim() : raw
      .replace(/^\s*(?:>\s?)*/, '')
      .replace(/^(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
      .replace(/^\||\|\s*$/g, '')
      .replace(/\s*\|\s*/g, ' · ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!line) continue
    const before = runs.at(-1)?.text ?? ''
    // A line of prose goes on with the one before it; anything else stands alone.
    if (before) runs.push({ text: /[.!?:;,…]$/.test(before) || /^\p{Ll}/u.test(line) ? ' ' : ' · ' })
    runs.push(...(fenced ? [{ text: line, style: 'code' as const }] : runsOf(line)))
    length += line.length
  }
  return runs
}

/** A quote as one plain line, for a folded card. */
export function quoteLine(quote: string): string {
  return isMarkdownQuote(quote) ? quotePreview(quote).map((run) => run.text).join('') : quote.slice(0, PREVIEW_LENGTH).replace(/\s+/g, ' ')
}
