import type { WorkPattern } from '@/lib/chat-tools'
import { reducedMotion } from '@/lib/reduced-motion'
import { M_PIXELS, pairPixels, WORK_SHAPES, type Pixel } from '@/lib/work-mark'

const M_HOLD_MS = 1150
const SIGN_HOLD_MS = 950
const TURN_HOLD_MS = 760
/** How long the M stands when work begins, before it first turns into a sign. */
const START_MS = 320

/**
 * Moves the pixels of the M that changes shape: to the three shapes of the work, back to the M, and round again. It
 * only says where each pixel goes; the way there is a CSS transition, so a new kind of work sends the pixels to its sign
 * from wherever they are, with no way back through the M.
 */
export class MorphPlayer {
  private places: readonly Pixel[] = M_PIXELS
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly pixels: readonly HTMLElement[]) {}

  play(pattern: WorkPattern, first: boolean): void {
    this.stop()
    if (reducedMotion()) return
    const shapes = WORK_SHAPES[pattern]
    let step = 0
    let order: readonly number[] = []
    const next = (): void => {
      const at = step % 4
      if (at === 3) this.go(M_PIXELS, pairPixels(this.places, M_PIXELS))
      else {
        // The shapes of a sign follow one another pixel by pixel; only the first is reached the shortest way.
        if (at === 0) order = pairPixels(this.places, shapes[0]!)
        this.go(shapes[at]!, order)
      }
      step++
      this.timer = setTimeout(next, at === 3 ? M_HOLD_MS : at === 0 ? SIGN_HOLD_MS : TURN_HOLD_MS)
    }
    if (first) this.timer = setTimeout(next, START_MS)
    else next()
  }

  stop(): void {
    clearTimeout(this.timer)
  }

  private go(shape: readonly Pixel[], order: readonly number[]): void {
    this.places = this.pixels.map((pixel, index) => {
      const place = shape[order[index]!]!
      pixel.style.setProperty('--c', String(place[0]))
      pixel.style.setProperty('--r', String(place[1]))
      return place
    })
  }
}
