import { ATTENTION_COUNT_LIMIT, type AlertKind } from '@shared/taskbar-attention'

/**
 * Windows draws a taskbar overlay icon at 16 x 16 device-independent pixels. Electron scales every overlay to 16
 * real pixels and Windows enlarges it on a scaled display, so a bigger drawing would gain nothing.
 */
export const BADGE_SIZE = 16

type Color = readonly [number, number, number]
type Point = readonly [number, number]
type Line = readonly Point[]

/** The disc behind the number, and the number's colour: dark on the yellow, white on the others. */
const BADGE_COLORS: Record<AlertKind, { disc: Color; ink: Color }> = {
  failed: { disc: [209, 36, 47], ink: [255, 255, 255] },
  input: { disc: [255, 193, 20], ink: [36, 26, 0] },
  done: { disc: [15, 132, 62], ink: [255, 255, 255] }
}

/** The box the digits below are drawn in. */
const GLYPH_WIDTH = 6
const GLYPH_HEIGHT = 10

/** An arc of an ellipse as short straight lines, from one angle to another (degrees, clockwise from the right). */
function arc(centerX: number, centerY: number, radiusX: number, radiusY: number, from: number, to: number): Line {
  const steps = 24
  return Array.from({ length: steps + 1 }, (_, step): Point => {
    const angle = ((from + ((to - from) * step) / steps) * Math.PI) / 180
    return [centerX + radiusX * Math.cos(angle), centerY + radiusY * Math.sin(angle)]
  })
}

/** Each digit as the lines a pen would draw. */
const DIGITS: Record<string, readonly Line[]> = {
  '0': [arc(3, 5, 3, 5, 0, 360)],
  '1': [[[0.7, 1.9], [3.2, 0], [3.2, 10]]],
  '2': [[...arc(3, 2.9, 2.8, 2.9, -165, 35), [0.2, 10], [6, 10]]],
  '3': [arc(2.8, 2.6, 2.6, 2.6, -150, 90), arc(2.8, 7.4, 3, 2.6, -90, 150)],
  '4': [[[4.4, 10], [4.4, 0], [0, 7.2], [6, 7.2]]],
  '5': [[[5.5, 0], [0.9, 0], [0.5, 4.6], ...arc(2.8, 6.9, 3.1, 3.1, -125, 145)]],
  '6': [arc(3, 6.9, 2.9, 3.1, 0, 360), [[4.7, 0], [2.2, 3], [0.4, 5.7]]],
  '7': [[[0, 0], [6, 0], [2.1, 10]]],
  '8': [arc(3, 2.5, 2.5, 2.5, 0, 360), arc(3, 7.4, 3, 2.6, 0, 360)],
  '9': [arc(3, 3.1, 2.9, 3.1, 0, 360), [[1.3, 10], [3.8, 7], [5.6, 4.3]]]
}

/** How big the digits are on the badge and how thick their lines, for a number of one digit and of two. */
const ONE_DIGIT = { width: 4.7, height: 7.9, gap: 0, stroke: 1.95 }
const TWO_DIGITS = { width: 3.7, height: 6.7, gap: 2.3, stroke: 1.5 }

/** The number's lines in badge pixels, in the middle of the badge. */
function numberLines(text: string, size: typeof ONE_DIGIT): Line[] {
  const left = (BADGE_SIZE - text.length * size.width - (text.length - 1) * size.gap) / 2
  const top = (BADGE_SIZE - size.height) / 2
  return Array.from(text).flatMap((digit, index) =>
    (DIGITS[digit] ?? []).map((line) =>
      line.map(([x, y]): Point => [
        left + index * (size.width + size.gap) + (x / GLYPH_WIDTH) * size.width,
        top + (y / GLYPH_HEIGHT) * size.height
      ])
    )
  )
}

/** Whether a point is within `reach` of a line, which is what gives the lines their thickness and round ends. */
function touches(x: number, y: number, line: Line, reach: number): boolean {
  for (let index = 1; index < line.length; index += 1) {
    const [startX, startY] = line[index - 1]!
    const [endX, endY] = line[index]!
    const alongX = endX - startX
    const alongY = endY - startY
    const length = alongX * alongX + alongY * alongY
    const part = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - startX) * alongX + (y - startY) * alongY) / length))
    const dx = x - startX - alongX * part
    const dy = y - startY - alongY * part
    if (dx * dx + dy * dy <= reach * reach) return true
  }
  return false
}

/** Each pixel is looked at in this many places across and down, so that every edge is smooth. */
const SAMPLES = 6

/**
 * The badge as raw pixels (BGRA, premultiplied, row by row), which `nativeImage.createFromBitmap` takes: a
 * coloured disc with the number on it. Drawn here so that no image file or font has to ship with the app.
 */
export function badgeBitmap(tone: AlertKind, count: number): Buffer {
  const { disc, ink } = BADGE_COLORS[tone]
  const text = String(Math.max(0, Math.min(ATTENTION_COUNT_LIMIT, Math.floor(count))))
  const size = text.length === 1 ? ONE_DIGIT : TWO_DIGITS
  const lines = numberLines(text, size)
  const bitmap = Buffer.alloc(BADGE_SIZE * BADGE_SIZE * 4)
  const radius = BADGE_SIZE / 2
  for (let y = 0; y < BADGE_SIZE; y += 1) {
    for (let x = 0; x < BADGE_SIZE; x += 1) {
      let covered = 0
      let inked = 0
      for (let sampleY = 0; sampleY < SAMPLES; sampleY += 1) {
        for (let sampleX = 0; sampleX < SAMPLES; sampleX += 1) {
          const pointX = x + (sampleX + 0.5) / SAMPLES
          const pointY = y + (sampleY + 0.5) / SAMPLES
          if ((pointX - radius) ** 2 + (pointY - radius) ** 2 > radius * radius) continue
          covered += 1
          if (lines.some((line) => touches(pointX, pointY, line, size.stroke / 2))) inked += 1
        }
      }
      const samples = SAMPLES * SAMPLES
      const channel = (index: 0 | 1 | 2): number =>
        Math.round((disc[index] * (covered - inked) + ink[index] * inked) / samples)
      const offset = (y * BADGE_SIZE + x) * 4
      bitmap[offset] = channel(2)
      bitmap[offset + 1] = channel(1)
      bitmap[offset + 2] = channel(0)
      bitmap[offset + 3] = Math.round((covered / samples) * 255)
    }
  }
  return bitmap
}
