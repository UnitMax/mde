import type { WorkPattern } from '@/lib/chat-tools'

/** A pixel of the 5×5 grid the M is drawn on: its column, then its row. */
export type Pixel = readonly [number, number]

/** The M's thirteen pixels in the order a pen would draw it: up the left leg, through the middle, down the right one. */
export const M_PIXELS: readonly Pixel[] = [
  [0, 4], [0, 3], [0, 2], [0, 1], [0, 0], [1, 1], [2, 2], [3, 1], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4],
]

/** A quarter turn of the grid, clockwise. */
const turn = ([column, row]: Pixel): Pixel => [4 - row, column]

/** A shape and the two it turns into, a quarter turn each. */
function turning(shape: readonly Pixel[]): Pixel[][] {
  const turned = shape.map(turn)
  return [[...shape], turned, turned.map(turn)]
}

/**
 * What the M turns into for each kind of work: three shapes one after the other. Each lists all thirteen pixels, some
 * of them on the same place where the shape needs fewer.
 */
const SHAPES: Record<WorkPattern, Pixel[][]> = {
  // A ring that turns around a dot.
  think: turning([
    [1, 0], [2, 0], [3, 0], [4, 1], [4, 2], [4, 3], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [0, 1], [2, 2],
  ]),
  // A prompt whose cursor types.
  run: ([[2, 2], [3, 3], [3, 4]] as const).map(([first, last]): Pixel[] => [
    [0, 0], [1, 1], [2, 2], [1, 3], [0, 4],
    [2, 4], [2, 4], [first, 4], [first, 4], [first, 4], [last, 4], [last, 4], [last, 4],
  ]),
  // Three lines of text, the short one a different one each time.
  read: ([
    [[3, 0], [4, 0], [3, 2], [4, 2]],
    [[3, 4], [4, 4], [3, 2], [4, 2]],
    [[3, 4], [4, 4], [3, 0], [4, 0]],
  ] as const).map((ends): Pixel[] => [
    [0, 0], [1, 0], [2, 0], [0, 2], [1, 2], [2, 2], [0, 4], [1, 4], [2, 4], ...ends,
  ]),
  // A plus whose arms go round.
  write: turning([
    [2, 0], [2, 1], [4, 2], [3, 2], [2, 4], [2, 3], [0, 2], [1, 2], [2, 2], [2, 2], [2, 2], [2, 2], [2, 2],
  ]),
}

/** Which pixel of the shape each pixel of the M goes to, swapped about until the ways are short, so few cross. */
function pairing(shape: readonly Pixel[]): number[] {
  const cost = (from: number, to: number): number =>
    (M_PIXELS[from]![0] - shape[to]![0]) ** 2 + (M_PIXELS[from]![1] - shape[to]![1]) ** 2
  const order = shape.map((_, index) => index)
  let swapped = true
  while (swapped) {
    swapped = false
    for (let a = 0; a < order.length; a++) {
      for (let b = a + 1; b < order.length; b++) {
        const [toA, toB] = [order[a]!, order[b]!]
        if (cost(a, toB) + cost(b, toA) < cost(a, toA) + cost(b, toB)) {
          order[a] = toB
          order[b] = toA
          swapped = true
        }
      }
    }
  }
  return order
}

function route(pattern: WorkPattern): Pixel[][] {
  const shapes = SHAPES[pattern]
  const order = pairing(shapes[0]!)
  return M_PIXELS.map((_, index) => shapes.map((shape) => shape[order[index]!]!))
}

/** For each kind of work, the three places each pixel of the M goes to before it comes back. */
export const MORPH_ROUTES: Record<WorkPattern, Pixel[][]> = {
  think: route('think'),
  run: route('run'),
  read: route('read'),
  write: route('write'),
}
