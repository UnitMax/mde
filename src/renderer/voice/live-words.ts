/** An element for words as they are dictated: the settled ones, then the end the model may still change. */
export function liveWordsElement(): HTMLElement {
  const element = document.createElement('span')
  element.className = 'live-words'
  element.dataset.testid = 'chat-dictation'
  element.append(document.createElement('span'), document.createElement('span'))
  element.lastElementChild!.className = 'live-words-tentative'
  return element
}

/**
 * Draws the words so far. Settled words only ever grow, so each update adds the new ones (which fade in) to what is
 * drawn instead of drawing it all again. `lead` puts a space before the first.
 */
export function drawLiveWords(element: HTMLElement, committed: string, tentative: string, lead: boolean): void {
  const settled = element.firstElementChild as HTMLElement
  const shown = settled.textContent ?? ''
  const text = (lead && committed ? ' ' : '') + committed
  if (text.startsWith(shown)) {
    if (text.length > shown.length) {
      const added = document.createElement('span')
      added.className = 'live-words-new'
      added.textContent = text.slice(shown.length)
      settled.append(added)
    }
  } else {
    settled.textContent = text
  }
  element.lastElementChild!.textContent = (lead && !committed && tentative ? ' ' : '') + tentative
}

/** The words as they are drawn after the text before them: without a space at their start, and whether one is needed. */
export function liveWords({ committed, tentative }: { committed: string; tentative: string }, before: string): [committed: string, tentative: string, lead: boolean] {
  return [committed.trimStart(), committed.trim() ? tentative : tentative.trimStart(), !!before && !/\s$/.test(before)]
}

/** Words to insert between two texts, with a space on the sides that need one. */
export function spacedWords(text: string, before: string, after: string): string {
  return `${before && !/\s$/.test(before) ? ' ' : ''}${text}${/^\s/.test(after) ? '' : ' '}`
}
