/**
 * Quoting in a chat. A quote is text of the conversation that rides along with a message, with what the person
 * answers to it. Written down it is a Markdown block quote (`> ` before each line) with the answer after it, and
 * what is written to the whole message comes last, after a rule (`joinPairs`). That is how it is kept in the
 * draft, how it is sent (the agent reads ordinary quotes and text), and how a sent message holds it. The message
 * box shows the quotes at the start of the draft as cards of their own, each with a line for its answer, and
 * leaves them out of the text being typed; the conversation shows the quotes of a sent message as cards too. All
 * of it reads quotes with the functions below, so they agree on what a quote is.
 */

import { maskPastedTexts } from '@shared/pasted-text'
import { cleanPromptText, PROMPT_TEXT_LIMIT } from '@shared/prompt-text'

/** The text of a selection as it is quoted: no space at the ends of lines, and no blank lines around it or two in a row. */
export function tidySelection(selection: string): string {
  // Tool output can carry terminal colour codes, which a message must not hold.
  return cleanPromptText(selection)
    .replace(/\r\n?/g, '\n')
    // A rendered page gives non-breaking spaces where a space would be collapsed.
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '')
}

/** The selection as a block quote, or null when there is nothing in it to quote. */
export function quoteBlock(selection: string): string | null {
  const text = tidySelection(selection)
  if (!text.trim()) return null
  return text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
}

/** The longest message the main process takes, and the longest draft it keeps. */
export const MESSAGE_TEXT_LIMIT = PROMPT_TEXT_LIMIT

/** A quote with what was answered to it, as the message box keeps them: the answer may be empty. */
export interface QuotePair {
  quote: string
  note: string
}

/**
 * The line that sets what is written to the whole message apart from the answer to the last quote, in a message
 * that starts with quotes. A Markdown rule, so the agent reads it as the break it is.
 */
export const QUOTE_BODY_SEPARATOR = '---'

/** An answer as it is kept: without the blank lines and the spaces at its ends. */
function tidyNote(note: string): string {
  return note.replace(/^(?:[ \t]*\n)+/, '').trimEnd()
}

/**
 * The message as it is kept and sent when each quote may have an answer: each quote as a block quote with its
 * answer after it, then, after a rule, what was written to the whole message. A blank line between each.
 * Without quotes it is what was written, unchanged.
 */
export function joinPairs(pairs: readonly QuotePair[], body: string): string {
  const blocks: string[] = []
  for (const pair of pairs) {
    const block = quoteBlock(pair.quote)
    if (block === null) continue
    blocks.push(block)
    const note = tidyNote(pair.note)
    if (note.trim()) blocks.push(note)
  }
  if (!body) return blocks.join('\n\n')
  return blocks.length ? [...blocks, QUOTE_BODY_SEPARATOR, body].join('\n\n') : body
}

/**
 * The reverse of `joinPairs`: the quotes a message starts with, each with the text written after it up to the
 * next quote (its answer), and what follows the rule after the last answer. Text after the last quote with no
 * rule is that quote's answer, so a message written as quotes and then text reads as an answer to the last
 * quote. A message that does not start with a quote has none, and is all body. `body` is always the end of
 * `text`, so a place in `text` can be moved into it by taking away the difference in length.
 */
export function leadingPairs(text: string): { pairs: QuotePair[]; body: string } {
  const lines = scan(text)
  if (!lines[0] || lines[0].markEnd === null) return { pairs: [], body: text }
  const pairs: QuotePair[] = []
  let index = 0
  while (index < lines.length) {
    const run: string[] = []
    for (; index < lines.length && lines[index]!.markEnd !== null; index += 1) {
      const line = lines[index]!
      run.push(line.text.slice(line.markEnd! - line.from))
    }
    const quote = run.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')
    const written: string[] = []
    let rule = -1
    for (; index < lines.length && lines[index]!.markEnd === null; index += 1) {
      const line = lines[index]!
      if (!line.code && line.text.trim() === QUOTE_BODY_SEPARATOR) {
        rule = index
        break
      }
      written.push(line.text)
    }
    const note = tidyNote(written.join('\n'))
    if (quote.trim()) pairs.push({ quote, note })
    else if (note && pairs.length > 0) {
      // An empty quote has nothing to answer: what follows it goes on with the answer before.
      const last = pairs[pairs.length - 1]!
      last.note = last.note ? `${last.note}\n\n${note}` : note
    }
    if (rule >= 0) {
      const body = lines.slice(rule + 1).map((line) => line.text).join('\n').replace(/^\n+/, '')
      return pairs.length > 0 ? { pairs, body } : { pairs: [], body: text }
    }
  }
  return pairs.length > 0 ? { pairs, body: '' } : { pairs: [], body: text }
}

/** Up to three spaces, then the `>` and one space after it if there is one. */
const QUOTE_MARK = /^ {0,3}> ?/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

interface ScannedLine {
  text: string
  from: number
  to: number
  /** Where the quote mark ends, for a line that is quoted. */
  markEnd: number | null
  /** Whether the line is code: a fence of a fenced code block or a line inside one. */
  code: boolean
}

/**
 * The lines of the text, each with whether it is quoted. A line is quoted when it starts with `>`, unless
 * it is in a fenced code block, where `>` is code. A paste is part of the line it is in, whatever it holds. A line after a quote that has no `>` is not part of it.
 */
function scan(text: string): ScannedLine[] {
  const lines: ScannedLine[] = []
  let from = 0
  let fence: string | null = null
  for (const line of maskPastedTexts(text).split('\n')) {
    const to = from + line.length
    let markEnd: number | null = null
    let code = fence !== null
    if (fence) {
      const close = FENCE.exec(line)
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length && !line.slice(close[0].length).trim()) fence = null
    } else {
      const mark = QUOTE_MARK.exec(line)
      if (mark) markEnd = from + mark[0].length
      else {
        fence = FENCE.exec(line)?.[1] ?? null
        code = fence !== null
      }
    }
    lines.push({ text: text.slice(from, to), from, to, markEnd, code })
    from = to + 1
  }
  return lines
}

/** The quoted lines of the text, as where each starts and ends and where its `>` ends; the message box marks these. */
export function quoteLines(text: string): { from: number; to: number; markEnd: number }[] {
  return scan(text).flatMap((line) => (line.markEnd === null ? [] : [{ from: line.from, to: line.to, markEnd: line.markEnd }]))
}

export type QuoteSegment = { kind: 'text' | 'quote'; text: string }

/**
 * The message cut into its quotes and what is written around them, in order, for showing the quotes as
 * quotes. A quote is the quoted lines in a row, without their marks. The blank lines that set a quote
 * apart from the text around it are left out. A message with no quote is one piece of text, unchanged.
 */
export function splitQuotes(text: string): QuoteSegment[] {
  const lines = scan(text)
  if (!lines.some((line) => line.markEnd !== null)) return [{ kind: 'text', text }]
  const groups: { quoted: boolean; lines: string[] }[] = []
  for (const line of lines) {
    const quoted = line.markEnd !== null
    const last = groups[groups.length - 1]
    const content = quoted ? line.text.slice(line.markEnd! - line.from) : line.text
    if (last && last.quoted === quoted) last.lines.push(content)
    else groups.push({ quoted, lines: [content] })
  }
  const segments: QuoteSegment[] = []
  groups.forEach((group, index) => {
    let body = group.lines.join('\n')
    // The blank lines between a quote and the text beside it belong to neither.
    if (group.quoted || index > 0) body = body.replace(/^\n+/, '')
    if (group.quoted || index < groups.length - 1) body = body.replace(/\n+$/, '')
    if (body.trim()) segments.push({ kind: group.quoted ? 'quote' : 'text', text: body })
  })
  return segments
}
