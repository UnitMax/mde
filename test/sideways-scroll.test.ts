// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keepGesturesFromWideBoxes } from '../src/renderer/lib/sideways-scroll'

let root: HTMLElement
let box: HTMLElement
let stop: () => void

function size(element: HTMLElement, sizes: Record<'scrollWidth' | 'clientWidth' | 'scrollHeight' | 'clientHeight', number>): void {
  for (const [name, value] of Object.entries(sizes)) Object.defineProperty(element, name, { configurable: true, value })
}

/** A step of a gesture over the box; says whether Chromium was kept from scrolling it. */
function wheel(deltaX: number, deltaY: number, at: number, more: WheelEventInit = {}): boolean {
  const event = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true, ...more })
  Object.defineProperty(event, 'timeStamp', { value: at })
  // happy-dom's wheel event has no modifier keys.
  for (const key of ['shiftKey', 'ctrlKey'] as const) Object.defineProperty(event, key, { value: more[key] ?? false })
  box.firstElementChild!.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  document.body.innerHTML = '<div style="overflow-y: auto"><div style="overflow-x: auto; overflow-y: hidden"><p>wide</p></div></div>'
  root = document.body.firstElementChild as HTMLElement
  box = root.firstElementChild as HTMLElement
  size(root, { scrollWidth: 700, clientWidth: 700, scrollHeight: 5000, clientHeight: 500 })
  size(box, { scrollWidth: 2000, clientWidth: 700, scrollHeight: 300, clientHeight: 300 })
  root.scrollTop = 1000
  stop = keepGesturesFromWideBoxes(root)
  box.firstElementChild!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
})
afterEach(() => {
  stop()
  document.body.innerHTML = ''
})

describe('a trackpad gesture over a wide box', () => {
  it('scrolls the conversation when it starts a little sideways', () => {
    expect(wheel(1, 0, 1000)).toBe(true)
    for (let step = 1; step <= 5; step += 1) expect(wheel(0, -4, 1000 + step * 16)).toBe(true)
    expect(root.scrollTop).toBe(980)
    expect(box.scrollLeft).toBe(1)
  })

  it('scrolls the box when it goes sideways, and can turn', () => {
    wheel(10, -1, 1000)
    wheel(10, -1, 1016)
    expect([box.scrollLeft, root.scrollTop]).toEqual([20, 1000])
    for (let step = 2; step < 8; step += 1) wheel(0, -10, 1000 + step * 16)
    expect(box.scrollLeft).toBe(20)
    expect(root.scrollTop).toBeLessThan(960)
  })

  it('leaves a straight start, Shift and Ctrl, and a box that fits to Chromium', () => {
    expect(wheel(0, -4, 1000)).toBe(false)
    expect(wheel(100, 0, 2000, { shiftKey: true })).toBe(false)
    expect(wheel(1, -4, 3000, { ctrlKey: true })).toBe(false)
    size(box, { scrollWidth: 700, clientWidth: 700, scrollHeight: 300, clientHeight: 300 })
    expect(wheel(1, -4, 4000)).toBe(false)
  })
})
