import type { InboxStepTransition } from '@/lib/inbox-settings'
import { reducedMotion } from '@/lib/reduced-motion'

/** One of the words of a line. Null where the line has none, such as a step whose subject is not known yet. */
export interface Word {
  text: string
  className?: string
  /** The word is still being written: it grows in place rather than being replaced. */
  growing?: boolean
  /** Which word this is, in a line whose words come and go; else its place in the line says so. Keyed words keep their order. */
  key?: string
  /** How many it stands for, written small after it: "×2". */
  count?: number
  /** How it ended, after it: a tick, or what went wrong in red. */
  mark?: 'ok' | { problem: string }
  /** The tooltip. */
  title?: string
}

/** What a line has room for, for one that chooses its words by it. */
export interface WordRoom {
  /** In pixels; Infinity where it cannot be told. */
  width: number
  /** How wide each of these words would be, margins included. */
  measure: (words: readonly Word[]) => number[]
}

interface Shown {
  word: Word
  element: HTMLElement
  /** Between this word and the next, so that they are read and copied as a line. A flex box draws nothing for it. */
  gap: Text
}

const TICK = 'M20 6 9 17l-5-5'

/** A word's count and mark, as one string to compare. */
const trimmings = (word: Word): string => `${word.count ?? 1}:${word.mark === undefined ? '' : word.mark === 'ok' ? 'ok' : `!${word.mark.problem}`}`

function tick(): HTMLElement {
  const mark = document.createElement('span')
  mark.className = 'swap-tick'
  mark.setAttribute('role', 'img')
  mark.setAttribute('aria-label', 'passed')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', TICK)
  svg.append(path)
  mark.append(' ', svg)
  return mark
}

function small(className: string, text: string): HTMLElement {
  const element = document.createElement('span')
  element.className = className
  element.textContent = text
  return element
}

/** Writes a word into its element: the text, then its count and mark, each with the space before it in its own font. */
function write(element: HTMLElement, word: Word): void {
  element.textContent = word.text
  if (word.count !== undefined && word.count > 1) element.append(small('swap-count', ` ×${word.count}`))
  if (word.mark === 'ok') element.append(tick())
  else if (word.mark) element.append(small('swap-problem', ` ${word.mark.problem}`))
}

/** How fast the wave of a sweep goes, in pixels a millisecond: always the same, so one never catches the one before. */
const SWEEP_SPEED = 0.42
/** The soft edge of the wave (`--sweep-edge` in index.css). */
const SWEEP_EDGE = 22
/** The wave leaves the mark a moment before it reaches the words. */
const SWEEP_LEAD = 90
/** The old word is gone just before the new one comes, so that the two are never read over each other. */
const SWEEP_GAP = 52
/** How long a rolled or dissolved word moves at most, with its delay. */
const SWAP_MS = 480

const wait = (element: HTMLElement): void => void element.offsetWidth

/**
 * The words of one line, each known by its place in it or by a key of its own, and each replaced on its own when it changes: a word that stays the same is not touched, and glides
 * to its new place when the one before it got longer or shorter. A word on its way out keeps its own element until it is
 * gone, and every move starts from what is on screen, so a change in the middle of the last one does not cut it off.
 * The moves themselves are CSS transitions (`.swap-word` in index.css).
 */
export class WordSwap {
  private current = new Map<string, Shown>()
  private readonly slides = new Map<Element, Animation>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private started = false

  constructor(private readonly root: HTMLElement) {
    root.replaceChildren()
  }

  /** Shows these words. `still` puts them there at once, for a change that nothing happened for, such as a resize. */
  show(words: readonly (Word | null)[], transition: InboxStepTransition, still = false): void {
    const animate = this.started && !still && !reducedMotion()
    this.started = true
    this.root.dataset.transition = transition
    const next = new Map<string, Word>()
    words.forEach((word, slot) => {
      if (word?.text) next.set(word.key ?? String(slot), word)
    })
    const stays = (key: string): boolean => {
      const shown = this.current.get(key)
      const word = next.get(key)
      return shown !== undefined && word !== undefined && (shown.word.text === word.text || word.growing === true)
    }
    const moves = [...this.current.keys(), ...next.keys()].some((key) => !stays(key))
      || [...next].some(([key, word]) => trimmings(this.current.get(key)!.word) !== trimmings(word))
    if (moves) this.replace(next, stays, animate, transition)
    else next.forEach((word, key) => this.update(this.current.get(key)!, word))
  }

  /** What there is room for from `left`, in pixels of the window, to the end of the line. */
  room(left: number): WordRoom {
    const { right } = this.root.getBoundingClientRect()
    return {
      width: right > 0 ? Math.max(0, right - left) : Infinity,
      measure: (words) => {
        const probe = document.createElement('span')
        probe.className = 'swap-probe'
        probe.setAttribute('aria-hidden', 'true')
        const elements = words.map((word) => {
          const element = document.createElement('span')
          this.dress(element, word)
          write(element, word)
          return element
        })
        probe.append(...elements)
        this.root.append(probe)
        const widths = elements.map((element) => element.getBoundingClientRect().width + (parseFloat(getComputedStyle(element).marginLeft) || 0))
        probe.remove()
        return widths
      },
    }
  }

  dispose(): void {
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.slides.forEach((slide) => slide.cancel())
    this.slides.clear()
    this.current.clear()
    this.root.replaceChildren()
  }

  /** Brings a word that stays up to date in its place. */
  private update(shown: Shown, word: Word): void {
    if (shown.word.text !== word.text || trimmings(shown.word) !== trimmings(word)) write(shown.element, word)
    this.dress(shown.element, word)
    shown.word = word
  }

  private replace(next: ReadonlyMap<string, Word>, stays: (key: string) => boolean, animate: boolean, transition: InboxStepTransition): void {
    const after = this.root.nextElementSibling
    const base = this.root.getBoundingClientRect().left
    const before = new Map(Array.from(this.current, ([key, shown]) => [key, shown.element.getBoundingClientRect()]))
    const afterBefore = after?.getBoundingClientRect().left
    const arrivals: { element: HTMLElement; slot: number }[] = []
    const departures: { element: HTMLElement; left: number; width: number }[] = []
    const old = this.current
    const staying = new Set([...old.keys()].filter(stays))
    old.forEach(({ element, gap }, key) => {
      if (staying.has(key)) return
      gap.remove()
      if (!animate) return
      const place = before.get(key)!
      this.stopSlide(element)
      element.dataset.leaving = ''
      element.setAttribute('aria-hidden', 'true')
      element.removeAttribute('title')
      element.style.left = `${place.left - base}px`
      element.style.width = `${Math.ceil(place.width)}px`
      departures.push({ element, left: place.left - base, width: place.width })
    })
    const entries = Array.from(next)
    this.current = new Map()
    entries.forEach(([key, word], slot) => {
      const shown = old.get(key)
      if (shown && staying.has(key)) {
        this.update(shown, word)
        this.current.set(key, shown)
        return
      }
      const element = document.createElement('span')
      write(element, word)
      this.dress(element, word)
      // Where the word it takes the place of was; one that is new to the line goes before the next that was there.
      const follower = shown ? undefined : entries.slice(slot + 1).find(([other]) => staying.has(other))
      if (shown) shown.element.after(element)
      else this.root.insertBefore(element, follower ? old.get(follower[0])!.element : null)
      const gap = document.createTextNode('')
      element.after(gap)
      this.current.set(key, { word, element, gap })
      if (animate) arrivals.push({ element, slot })
    })
    if (!animate) old.forEach(({ element }, key) => {
      if (!staying.has(key)) element.remove()
    })
    const list = Array.from(this.current.values())
    list.forEach((shown, index) => {
      shown.gap.data = index < list.length - 1 ? ' ' : ''
    })
    this.syncShimmer()
    if (!animate) return
    staying.forEach((key) => this.slide(old.get(key)!.element, before.get(key)!.left, transition))
    if (after && afterBefore !== undefined) this.slide(after, afterBefore, transition)
    if (transition === 'sweep') this.sweep(arrivals, departures, base)
    else this.move(arrivals, departures)
  }

  private sweep(
    arrivals: readonly { element: HTMLElement; slot: number }[],
    departures: readonly { element: HTMLElement; left: number; width: number }[],
    base: number,
  ): void {
    for (const { element, left, width } of departures) {
      const { style } = element
      // One that had come to rest is all there; one still coming in goes on doing so ahead of the wave that takes it.
      if (element.dataset.moving === undefined) {
        style.setProperty('--in-time', '0ms')
        style.setProperty('--in-wait', '0ms')
        style.setProperty('--swap-in', `${width + SWEEP_EDGE}px`)
        element.dataset.moving = ''
      }
      const start = SWEEP_LEAD + Math.max(0, left) / SWEEP_SPEED
      const time = (width + SWEEP_EDGE) / SWEEP_SPEED
      style.setProperty('--out-time', `${time}ms`)
      style.setProperty('--out-wait', `${start}ms`)
      wait(element)
      style.setProperty('--swap-out', `${width + SWEEP_EDGE}px`)
      this.later(start + time + 60, () => element.remove())
    }
    for (const { element } of arrivals) {
      const { style } = element
      const place = element.getBoundingClientRect()
      const start = SWEEP_LEAD + Math.max(0, place.left - base) / SWEEP_SPEED + (departures.length > 0 ? SWEEP_GAP : 0)
      const time = (place.width + SWEEP_EDGE) / SWEEP_SPEED
      element.dataset.moving = ''
      style.setProperty('--in-time', `${time}ms`)
      style.setProperty('--in-wait', `${start}ms`)
      wait(element)
      style.setProperty('--swap-in', `${place.width + SWEEP_EDGE}px`)
      this.later(start + time + 60, () => {
        // At rest it needs no mask, and may grow past the width it came in with.
        if (element.dataset.leaving === undefined) this.rest(element)
      })
    }
  }

  private move(arrivals: readonly { element: HTMLElement; slot: number }[], departures: readonly { element: HTMLElement }[]): void {
    for (const { element } of departures) this.later(SWAP_MS, () => element.remove())
    for (const { element, slot } of arrivals) {
      element.dataset.entering = ''
      element.style.setProperty('--in-wait', `${slot * 45}ms`)
    }
    wait(this.root)
    for (const { element } of arrivals) {
      delete element.dataset.entering
      element.dataset.moving = ''
      this.later(SWAP_MS, () => {
        if (element.dataset.leaving === undefined) this.rest(element)
      })
    }
  }

  private rest(element: HTMLElement): void {
    delete element.dataset.moving
    element.removeAttribute('style')
  }

  private dress(element: HTMLElement, word: Word): void {
    const name = `swap-word ${word.className ?? ''}`.trim()
    if (element.className !== name) element.className = name
    if (word.title) element.title = word.title
    else element.removeAttribute('title')
  }

  /** Lets an element that was at `from` glide to where it is now, from wherever a slide under way had got it. */
  private slide(element: Element, from: number, transition: InboxStepTransition): void {
    this.stopSlide(element)
    const off = from - element.getBoundingClientRect().left
    if (Math.abs(off) < 0.5 || typeof element.animate !== 'function') return
    const slide = element.animate([{ transform: `translateX(${off}px)` }, { transform: 'none' }], {
      duration: 380,
      // Where the word before it got shorter, that one has to go first, or the two run into each other.
      delay: off > 0 ? (transition === 'sweep' ? 200 : 110) : 0,
      fill: 'backwards',
      easing: 'cubic-bezier(0.2, 0.75, 0.2, 1)',
    })
    this.slides.set(element, slide)
    slide.onfinish = () => {
      if (this.slides.get(element) === slide) this.slides.delete(element)
    }
  }

  private stopSlide(element: Element): void {
    this.slides.get(element)?.cancel()
    this.slides.delete(element)
  }

  /** Every shimmer runs on one clock, so a word that takes the place of another shimmers on where that one was. */
  private syncShimmer(): void {
    for (const shown of this.current.values()) {
      if (!shown.element.classList.contains('chat-shimmer')) continue
      for (const animation of shown.element.getAnimations?.() ?? []) {
        if ((animation as CSSAnimation).animationName === 'mde-shimmer') animation.startTime = 0
      }
    }
  }

  private later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      run()
    }, ms)
    this.timers.add(timer)
  }
}
