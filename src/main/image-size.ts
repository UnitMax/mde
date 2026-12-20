/**
 * The width and height a picture says it has, read from its header without decoding it, and what kind of picture
 * its first bytes say it is.
 *
 * Decoding a picture takes memory for every pixel, whatever the file's size: a small, highly compressed file can say
 * it is 50,000 by 50,000 pixels and so need about 10 GB. A preview is made only of a picture whose size is known and
 * within `MAX_PREVIEW_PIXELS`.
 */

export interface ImageSize {
  width: number
  height: number
}

/** About 200 MB once decoded; a photo from a phone camera fits. */
export const MAX_PREVIEW_PIXELS = 50_000_000

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function pngSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 24 || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return null
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/** Start-of-frame markers, which carry the size: every SOFn except DHT (C4), JPG (C8) and DAC (CC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function jpegSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    // Any number of 0xFF fill bytes may come before a marker.
    while (bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) return null
    const marker = bytes[offset]!
    offset += 1
    // Markers without a length: TEM and the restart markers. The image data ends at EOI or SOS before any size.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9 || marker === 0xda) return null
    if (offset + 2 > bytes.length) return null
    const length = bytes.readUInt16BE(offset)
    if (length < 2) return null
    if (isStartOfFrame(marker)) {
      if (offset + 7 > bytes.length) return null
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) }
    }
    offset += length
  }
  return null
}

function gifSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 10 || !/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return null
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
}

/** WebP's three kinds: lossy (VP8), lossless (VP8L) and extended (VP8X, which carries the canvas size). */
function webpSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 30 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return null
  const chunk = bytes.toString('latin1', 12, 16)
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return null
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X') {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
  }
  return null
}

function bmpSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  // A BITMAPCOREHEADER (12 bytes) has 16-bit sizes; the later headers 32-bit ones, the height negative when top-down.
  if (bytes.readUInt32LE(14) === 12) return { width: bytes.readUInt16LE(18), height: bytes.readUInt16LE(20) }
  return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) }
}

export function imageSize(bytes: Buffer): ImageSize | null {
  return pngSize(bytes) ?? jpegSize(bytes) ?? gifSize(bytes) ?? webpSize(bytes) ?? bmpSize(bytes)
}

/** The raster kinds MDE shows, by their first bytes. */
function rasterMime(bytes: Buffer): string | null {
  if (pngSize(bytes)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (gifSize(bytes)) return 'image/gif'
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (bmpSize(bytes)) return 'image/bmp'
  return null
}

/** An SVG: text whose first element, after any XML declaration, comments and doctype, is `<svg`. */
function isSvg(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '')
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)
}

/**
 * What kind of picture the bytes are, by what they hold rather than by a file name: PNG, JPEG, GIF, WebP, BMP or SVG.
 * Anything else is null.
 */
export function imageMime(bytes: Buffer): string | null {
  return rasterMime(bytes) ?? (isSvg(bytes) ? 'image/svg+xml' : null)
}

/** A picture checked for showing: its kind and, for a raster one, its size. */
export interface CheckedImage {
  mime: string
  size?: ImageSize
}

/**
 * Checks bytes before they are handed to the renderer to show: a picture of a kind MDE shows, whose header gives a
 * size within `MAX_PREVIEW_PIXELS` (the renderer decodes every pixel too). An SVG has no pixels of its own; it is
 * drawn as an image, which runs none of its scripts and loads nothing. Throws a message for the person otherwise.
 */
export function checkImage(bytes: Buffer): CheckedImage {
  const mime = imageMime(bytes)
  if (!mime) throw new Error('Not an image MDE can show.')
  if (mime === 'image/svg+xml') return { mime }
  const size = imageSize(bytes)
  if (!size || size.width === 0 || size.height === 0) throw new Error('The image could not be read.')
  if (size.width * size.height > MAX_PREVIEW_PIXELS) throw new Error('The image has too many pixels to show.')
  return { mime, size }
}

/** Whether a preview may be made of the picture: one whose header gives a size, neither empty nor too big. */
export function mayPreviewImage(bytes: Buffer): boolean {
  const size = imageSize(bytes)
  if (!size || size.width === 0 || size.height === 0) return false
  return size.width * size.height <= MAX_PREVIEW_PIXELS
}
