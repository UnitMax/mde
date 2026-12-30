/*
 * The color math the themes need: WCAG contrast and the oklab mix CSS draws with `color-mix(in oklab, …)`, so a
 * mix chosen here is the color the page shows.
 */

type Rgb = readonly [number, number, number]
type Lab = readonly [number, number, number]

function parseHex(hex: string): Rgb {
  return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255) as unknown as Rgb
}

function toLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function fromLinear(value: number): number {
  return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055
}

function toHex(rgb: readonly number[]): string {
  return `#${rgb.map((value) => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0')).join('')}`
}

/** A color's lightness and its two hue axes in Oklab, where equal distances look about equally large. */
export function toOklab(hex: string): Lab {
  const [r, g, b] = parseHex(hex).map(toLinear) as unknown as Rgb
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

function fromOklab([lightness, a, b]: Lab): string {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return toHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ].map((value) => fromLinear(Math.max(0, value)))
  )
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map(toLinear) as unknown as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

/** `color-mix(in oklab, color percent%, ground)`. */
export function mixOklab(color: string, percent: number, ground: string): string {
  const share = percent / 100
  const [x, y] = [toOklab(color), toOklab(ground)]
  return fromOklab(x.map((value, index) => value * share + y[index]! * (1 - share)) as unknown as Lab)
}

/**
 * How much of `color` to mix into `ground`: `base` percent, or more when that falls short of `floor`, up to the full
 * color (which may still fall short when the color itself does).
 */
export function mixStrengthForContrast(color: string, ground: string, base: number, floor: number): number {
  for (let percent = base; percent < 100; percent++) {
    if (contrastRatio(mixOklab(color, percent, ground), ground) >= floor) return percent
  }
  return 100
}
