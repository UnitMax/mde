/** Text search shared by the conversation's find bar and the thread list's titles (renderer) and the conversations (main). */

/**
 * `text` with its case folded, every letter staying where it is, so an offset in one is the same place in the other.
 * A letter that would change length when lowercased (a dotted capital I) is kept as it is.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase()
  if (lower.length === text.length) return lower
  let folded = ''
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index]!.toLowerCase()
    folded += letter.length === 1 ? letter : text[index]!
  }
  return folded
}

/** Where `query` occurs in `text`, ignoring case, as start offsets of matches that do not overlap. */
export function findOffsets(text: string, query: string): number[] {
  if (!query) return []
  const haystack = foldCase(text)
  const needle = foldCase(query)
  const offsets: number[] = []
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) offsets.push(at)
  return offsets
}

/** What was typed, ready to be looked for: a text matches when it has every word, in any order. */
export interface SearchTerms {
  /** The words as they were typed, with single spaces. */
  phrase: string
  /** Each word once, the longest first: it is the rarest, so a text without it is passed over soonest. */
  words: readonly string[]
}

/** The words of a query with their case folded, or null when nothing was typed. */
export function searchTerms(query: string): SearchTerms | null {
  const words = foldCase(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  return { phrase: words.join(' '), words: [...new Set(words)].sort((a, b) => b.length - a.length) }
}

/** Whether a text that has all of `next`'s words must have all of `previous`'s: the query was typed on. */
export function narrowsSearch(previous: SearchTerms, next: SearchTerms): boolean {
  return previous.words.every((word) => next.words.some((longer) => longer.includes(word)))
}

function isWordCharacter(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false
  const code = text.charCodeAt(index)
  if (code < 128) return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95
  return /[\p{L}\p{N}]/u.test(text[index]!)
}

/** Occurrences looked at to find one that is a whole word; a text full of the word inside others is not read to its end. */
const MAX_OCCURRENCES = 64
/** How much a match of the phrase counts over one of its words apart from each other. */
const PHRASE = 3

/** Where `needle` stands best in `text`: 2 as a whole word, 1 at the start of one, 0 inside one. */
function bestPlace(text: string, needle: string): { at: number; fit: number } | null {
  let best: { at: number; fit: number } | null = null
  let at = text.indexOf(needle)
  for (let seen = 0; at !== -1 && seen < MAX_OCCURRENCES; seen += 1) {
    const fit = isWordCharacter(text, at - 1) ? 0 : isWordCharacter(text, at + needle.length) ? 1 : 2
    if (!best || fit > best.fit) best = { at, fit }
    if (fit === 2) break
    at = text.indexOf(needle, at + needle.length)
  }
  return best
}

export interface TextMatch {
  /** Higher is better: the phrase before its words apart, and in both a whole word before a part of one. */
  quality: number
  /** The stretch to show: the phrase, or the longest word. */
  at: number
  length: number
}

/** How well `folded` (see `foldCase`) matches, or null when a word is missing. */
export function matchTerms(folded: string, terms: SearchTerms): TextMatch | null {
  for (const word of terms.words) if (!folded.includes(word)) return null
  const phrase = bestPlace(folded, terms.phrase)
  if (phrase) return { quality: PHRASE + phrase.fit, at: phrase.at, length: terms.phrase.length }
  let quality = PHRASE
  let longest = 0
  terms.words.forEach((word, index) => {
    const place = bestPlace(folded, word)!
    if (index === 0) longest = place.at
    quality = Math.min(quality, place.fit)
  })
  return { quality, at: longest, length: terms.words[0]!.length }
}

/** `text` cut where the words stand in it, for marking them; the pieces in order make up the whole text. */
export function markTerms(text: string, terms: SearchTerms | null): Array<{ text: string; marked: boolean }> {
  if (!terms) return [{ text, marked: false }]
  const folded = foldCase(text)
  const ranges = terms.words
    .flatMap((word) => {
      const found: Array<[number, number]> = []
      for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + word.length)) found.push([at, at + word.length])
      return found
    })
    .sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const pieces: Array<{ text: string; marked: boolean }> = []
  let end = 0
  for (const [from, to] of ranges) {
    if (to <= end) continue
    const start = Math.max(from, end)
    const last = pieces[pieces.length - 1]
    // Words right after each other are marked as one.
    if (start === end && last?.marked) last.text += text.slice(start, to)
    else {
      if (start > end) pieces.push({ text: text.slice(end, start), marked: false })
      pieces.push({ text: text.slice(start, to), marked: true })
    }
    end = to
  }
  if (end < text.length) pieces.push({ text: text.slice(end), marked: false })
  return pieces
}
