import { useEffect, type RefObject } from 'react'

/** Wheel events further apart than this belong to different gestures. */
const GESTURE_GAP_MS = 200
/** How much of a gesture's earlier movement still counts for its direction, so that it can turn. */
const DIRECTION_MEMORY = 0.8

const scrolls = (overflow: string): boolean => overflow === 'auto' || overflow === 'scroll'

function scrollsDown(element: HTMLElement): boolean {
  return element.scrollHeight > element.clientHeight && scrolls(getComputedStyle(element).overflowY)
}

/** Something that scrolls sideways and not up and down: a wide table, diff, diagram or formula. */
function scrollsSidewaysOnly(element: HTMLElement): boolean {
  return element.scrollWidth > element.clientWidth && scrolls(getComputedStyle(element).overflowX) && !scrollsDown(element)
}

/** Scrolls what is around `box` up or down: the nearest element that can still go that way, `root` at the last. */
function scrollAround(box: HTMLElement, root: HTMLElement, by: number): void {
  for (let element = box.parentElement; element; element = element.parentElement) {
    if (element === root || scrollsDown(element)) {
      const before = element.scrollTop
      element.scrollTop += by
      if (element === root || element.scrollTop !== before) return
    }
  }
}

/**
 * Lets a trackpad scroll `root` up and down from over a wide box in it. Chromium gives a whole gesture, its momentum
 * included, to whatever can take its first step. Fingers rarely start quite straight, and one pixel sideways over a wide
 * table gave the table the gesture: the conversation then did not move until the fingers were lifted and tried again.
 *
 * So a gesture that starts with any sideways movement over such a box is scrolled from here, in the direction it mostly
 * goes. One that starts straight (a mouse wheel always does) stays Chromium's, smooth scrolling and all. The listener
 * is on the box alone and only from when the pointer reaches it: one that can cancel scrolling makes it wait for the
 * page, which the rest of the conversation must not.
 */
export function keepGesturesFromWideBoxes(root: HTMLElement): () => void {
  const watched = new Map<HTMLElement, (event: WheelEvent) => void>()
  const watch = (box: HTMLElement): void => {
    let last = Number.NEGATIVE_INFINITY
    let sideways = 0
    let upright = 0
    const onWheel = (event: WheelEvent): void => {
      // Not cancelable: Chromium is scrolling this gesture already. Shift turns a mouse wheel sideways; Ctrl zooms.
      if (event.defaultPrevented || !event.cancelable || event.shiftKey || event.ctrlKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return
      const going = event.timeStamp - last < GESTURE_GAP_MS
      if ((!going && event.deltaX === 0) || !scrollsSidewaysOnly(box)) return
      event.preventDefault()
      last = event.timeStamp
      sideways = (going ? sideways * DIRECTION_MEMORY : 0) + Math.abs(event.deltaX)
      upright = (going ? upright * DIRECTION_MEMORY : 0) + Math.abs(event.deltaY)
      if (sideways > upright) box.scrollLeft += event.deltaX
      else scrollAround(box, root, event.deltaY)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    watched.set(box, onWheel)
  }
  const onPointerOver = (event: PointerEvent): void => {
    for (const box of watched.keys()) {
      if (!box.isConnected) watched.delete(box)
    }
    let element = event.target instanceof Element ? event.target : null
    for (; element && element !== root; element = element.parentElement) {
      if (element instanceof HTMLElement && !watched.has(element) && scrollsSidewaysOnly(element)) watch(element)
    }
  }
  root.addEventListener('pointerover', onPointerOver, { passive: true })
  return () => {
    root.removeEventListener('pointerover', onPointerOver)
    for (const [box, onWheel] of watched) box.removeEventListener('wheel', onWheel)
    watched.clear()
  }
}

export function useGesturesPastWideBoxes(root: RefObject<HTMLElement | null>): void {
  useEffect(() => (root.current ? keepGesturesFromWideBoxes(root.current) : undefined), [root])
}
