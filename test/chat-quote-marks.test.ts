// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { compact, findQuoteRange, quoteColor, quoteHighlightName, quoteNeedles, quoteOccurrence, quoteSearchElements } from '../src/renderer/lib/chat-quote-marks'

function conversation(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.append(root)
  return root
}

afterEach(() => { document.body.innerHTML = '' })

describe('finding where a quote came from', () => {
  it('matches across the spaces, paragraphs and formatting the conversation draws', () => {
    const root = conversation('<div data-chat-message="a"><p>The <code>token</code> is</p><p>checked   twice.</p></div>')
    const range = findQuoteRange([root.firstElementChild!], 'The token is\n\nchecked twice.')
    // The range runs over both paragraphs, which have no break between them in the text of the page.
    expect(range!.toString()).toBe('The token ischecked   twice.')
  })

  it('takes the first place, or the last with `last`', () => {
    const root = conversation('<div data-chat-message="a"><p>same words</p></div><div data-chat-message="b"><p>same words</p></div>')
    const elements = quoteSearchElements(root, {})
    expect(findQuoteRange(elements, 'same words')!.startContainer.parentElement!.parentElement!.dataset.chatMessage).toBe('a')
    expect(findQuoteRange(elements, 'same words', true)!.startContainer.parentElement!.parentElement!.dataset.chatMessage).toBe('b')
  })

  it('looks past the cards that show quotes, unless the text is nowhere else', () => {
    const root = conversation('<div data-chat-message="a"><p>first words</p></div><div data-chat-message="b"><blockquote data-quote-card>first words</blockquote><p>only here</p><blockquote data-quote-card>card only</blockquote></div>')
    const elements = quoteSearchElements(root, {})
    expect((findQuoteRange(elements, 'first words', true)!.startContainer.parentElement as HTMLElement).tagName).toBe('P')
    expect((findQuoteRange(elements, 'card only')!.startContainer.parentElement as HTMLElement).tagName).toBe('BLOCKQUOTE')
  })

  it('falls back to the longest line of a quote that runs across messages', () => {
    const root = conversation('<div data-chat-message="a"><p>end of one message</p></div><div data-chat-message="b"><p>start of the next one</p></div>')
    expect(findQuoteRange(quoteSearchElements(root, {}), 'one message\nstart of the next one')!.toString()).toBe('start of the next one')
    expect(quoteNeedles('a\nlonger line\nmid line')).toEqual(['alongerlinemidline', 'longerline'])
    expect(quoteNeedles('  \n ')).toEqual([])
  })

  it('looks in the message a quote was taken from, else before a sent message, else everywhere', () => {
    const root = conversation('<div data-chat-message="a"></div><div data-chat-message="b"><div data-chat-message="inner"></div></div><div data-chat-message="c"></div>')
    const ids = (elements: HTMLElement[]): (string | undefined)[] => elements.map((element) => element.dataset.chatMessage)
    expect(ids(quoteSearchElements(root, { messageId: 'b' }))).toEqual(['b'])
    expect(ids(quoteSearchElements(root, { messageId: 'gone' }))).toEqual(['a', 'b', 'c'])
    expect(ids(quoteSearchElements(root, { before: 'c' }))).toEqual(['a', 'b'])
    expect(ids(quoteSearchElements(root, {}))).toEqual(['a', 'b', 'c'])
  })

  it('finds the place the selection was made at when the same words are in the message more than once', () => {
    const root = conversation('<div data-chat-message="a"><table><tr><td>Linux WSL2</td></tr></table><p>This is the WSL2 kernel</p></div>')
    const message = root.firstElementChild!
    const range = document.createRange()
    const text = message.querySelector('p')!.firstChild!
    range.setStart(text, 'This is the '.length)
    range.setEnd(text, 'This is the WSL2'.length)
    const occurrence = quoteOccurrence(message, range, 'WSL2')
    expect(occurrence).toBe(1)
    expect(findQuoteRange([message], 'WSL2', false, occurrence)!.startContainer).toBe(text)
    // Without it, the first place; with one past the last, the first too.
    expect(findQuoteRange([message], 'WSL2')!.startContainer.parentElement!.tagName).toBe('TD')
    expect(findQuoteRange([message], 'WSL2', false, 5)!.startContainer.parentElement!.tagName).toBe('TD')
    // A selection that does not start at the quote has no place.
    range.setStart(text, 0)
    expect(quoteOccurrence(message, range, 'WSL2')).toBeUndefined()
  })

  it('gives each place its colour, again after five', () => {
    expect(quoteColor(0)).toBe(quoteColor(5))
    expect(quoteHighlightName(0)).toBe('chat-quote-1')
    expect(quoteHighlightName(6)).toBe('chat-quote-2')
    expect(compact(' a \n b\tc ')).toBe('abc')
  })
})
