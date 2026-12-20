/**
 * Pictures in MDE: which file names are pictures, the pictures a reply's Markdown shows, and how a picture's size is
 * written. Kept free of the DOM so it can be tested on its own.
 */

/** File extensions MDE shows as a picture. The main process checks the bytes again before any are shown. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'])

/** Whether a file name or path names a picture MDE shows. */
export function isImagePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

/** A picture a reply's Markdown shows, `![alt](src)`, as written. */
export interface MarkdownImage {
  alt: string
  src: string
}

/** Fenced code blocks and inline code, which show `![…](…)` as text rather than as a picture. */
const CODE = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)|`+[^`\n]*`+/g
/** `![alt](src)` and `![alt](<src>)`, with an optional title after the source. */
const IMAGE = /!\[((?:[^\]\\]|\\.)*)\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g

/**
 * The pictures a reply's Markdown shows, in order; what is written as code is left out. Each source is given as
 * written: whether it names a file of the folder, a web address or nothing MDE can show is for the caller to tell.
 */
export function markdownImages(text: string): MarkdownImage[] {
  if (!text.includes('![')) return []
  const prose = text.replace(CODE, (match) => ' '.repeat(match.length))
  const images: MarkdownImage[] = []
  for (const match of prose.matchAll(IMAGE)) {
    const raw = match[2]!
    const src = raw.startsWith('<') ? raw.slice(1, -1).trim() : raw
    if (src) images.push({ alt: match[1]!.replace(/\\(.)/g, '$1'), src })
  }
  return images
}

/** A web address of a picture (`http:` or `https:`), which MDE never fetches itself; null for anything else. */
export function remoteImageUrl(src: string): string | null {
  const text = src.trim()
  if (!/^https?:\/\//i.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** 1280 × 800 */
export function formatImageDimensions(width?: number, height?: number): string | null {
  return width && height ? `${width} × ${height}` : null
}

/** The width a picture takes at a given height, from its own size; a square when its size is unknown. */
export function widthAtHeight(height: number, width?: number, ownHeight?: number, max = Number.POSITIVE_INFINITY): number {
  if (!width || !ownHeight) return height
  return Math.max(Math.round(height / 3), Math.min(max, Math.round((height * width) / ownHeight)))
}
