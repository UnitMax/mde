import type { LivePoint } from '../scene'

export type Random = () => number

export interface Bolt {
  main: LivePoint[]
  /** The forks, each with how far along the bolt (0 to 1) it leaves it. */
  forks: Array<{ at: number; points: LivePoint[] }>
}

const between = (random: Random, low: number, high: number): number => low + (high - low) * random()

/** A path that is rough at every scale: each pass splits every stretch in two and moves the middle aside, by less each time. */
export function jaggedPath(random: Random, from: LivePoint, to: LivePoint, passes: number, roughness: number): LivePoint[] {
  let points = [from, to]
  let spread = roughness
  for (let pass = 0; pass < passes; pass += 1) {
    const next = [points[0]!]
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!
      const b = points[index]!
      const offset = (random() - 0.5) * 2 * spread
      // Sideways to the stretch, in proportion to its length.
      next.push({ x: (a.x + b.x) / 2 - (b.y - a.y) * offset, y: (a.y + b.y) / 2 + (b.x - a.x) * offset }, b)
    }
    points = next
    spread *= 0.74
  }
  return points
}

/** A bolt of lightning with `forks` side branches that reach on in its own direction. The same random source always makes the same one. */
export function makeBolt(random: Random, from: LivePoint, to: LivePoint, forks: number): Bolt {
  const main = jaggedPath(random, from, to, 7, 0.17)
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  const heading = Math.atan2(to.y - from.y, to.x - from.x)
  return {
    main,
    forks: Array.from({ length: forks }, () => {
      const index = Math.floor(between(random, 0.1, 0.8) * (main.length - 1))
      const origin = main[index]!
      const angle = heading + (random() < 0.5 ? -1 : 1) * between(random, 0.3, 0.95)
      const reach = length * between(random, 0.1, 0.32)
      const end = { x: origin.x + Math.cos(angle) * reach, y: origin.y + Math.sin(angle) * reach }
      return { at: index / (main.length - 1), points: jaggedPath(random, origin, end, 5, 0.22) }
    }),
  }
}
