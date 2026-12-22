import type { InboxStepTransition } from '@/lib/inbox-settings'
import { reducedMotion } from '@/lib/reduced-motion'

/** One of the words of a line. Null where the line has none, such as a step whose subject is not known yet. */
export interface Word {
  text: string
  className?: string
  /** The word is still being written: it grows in place rather than being replaced. */
  growing?: boolean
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
 * The words of one line, each replaced on its own when it changes: a word that stays the same is not touched, and glides
 * to its new place when the one before it got longer or shorter. A word on its way out keeps its own element until it is
 * gone, and every move starts from what is on screen, so a change in the middle of the last one does not cut it off.
 * The moves themselves are CSS transitions (`.swap-word` in index.css).
 */
export class WordSwap {
  private readonly current: Array<{ word: Word; element: HTMLElement } | null>
  private readonly gaps: Text[]
  private readonly slides = new Map<Element, Animation>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private started = false

  constructor(private readonly root: HTMLElement, slots: number) {
    this.current = Array.from({ length: slots }, () => null)
    // Between the words, so that they are read and copied as a line. A flex box draws nothing for them.
    this.gaps = Array.from({ length: slots - 1 }, () => document.createTextNode(''))
    root.replaceChildren(...this.gaps)
  }

  show(words: readonly (Word | null)[], transition: InboxStepTransition): void {
    const animate = this.started && !reducedMotion()
    this.started = true
    this.root.dataset.transition = transition
    const next = this.root.nextElementSibling
    const changes = this.current.map((shown, slot) => {
      const word = words[slot] ?? null
      if (shown && word && shown.word.text !== word.text && word.growing) shown.element.textContent = word.text
      const changed = (shown?.word.text ?? '') !== (word?.text ?? '') && !(shown && word?.growing)
      if (!changed && shown && word) {
        this.dress(shown.element, word)
        shown.word = word
      }
      return changed
    })
    if (changes.includes(true)) this.replace(words, changes, animate, transition, next)
    this.gaps.forEach((gap, index) => {
      gap.data = this.current[index] && this.current[index + 1] ? ' ' : ''
    })
  }

  dispose(): void {
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.slides.forEach((slide) => slide.cancel())
    this.slides.clear()
    this.root.replaceChildren()
  }

  private replace(words: readonly (Word | null)[], changes: readonly boolean[], animate: boolean, transition: InboxStepTransition, next: Element | null): void {
    const base = this.root.getBoundingClientRect().left
    const before = this.current.map((shown) => shown?.element.getBoundingClientRect())
    const nextBefore = next?.getBoundingClientRect().left
    const arrivals: { element: HTMLElement; slot: number }[] = []
    const departures: { element: HTMLElement; left: number; width: number }[] = []
    changes.forEach((changed, slot) => {
      if (!changed) return
      const old = this.current[slot]
      const word = words[slot] ?? null
      if (old) {
        if (animate) {
          const place = before[slot]!
          this.stopSlide(old.element)
          old.element.dataset.leaving = ''
          old.element.setAttribute('aria-hidden', 'true')
          old.element.style.left = `${place.left - base}px`
          old.element.style.width = `${Math.ceil(place.width)}px`
          departures.push({ element: old.element, left: place.left - base, width: place.width })
        } else old.element.remove()
      }
      this.current[slot] = null
      if (!word?.text) return
      const element = document.createElement('span')
      element.textContent = word.text
      this.dress(element, word)
      this.root.insertBefore(element, this.gaps[slot] ?? null)
      this.current[slot] = { word, element }
      if (animate) arrivals.push({ element, slot })
    })
    this.syncShimmer()
    if (!animate) return
    this.current.forEach((shown, slot) => {
      if (shown && !changes[slot] && before[slot]) this.slide(shown.element, before[slot]!.left, transition)
    })
    if (next && nextBefore !== undefined) this.slide(next, nextBefore, transition)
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
    for (const shown of this.current) {
      if (!shown?.element.classList.contains('chat-shimmer')) continue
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
