import { describe, expect, it } from 'vitest'
import { checkImage, imageMime, imageSize, mayPreviewImage, MAX_PREVIEW_PIXELS } from '../src/main/image-size'

function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'latin1')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

function gif(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(13)
  bytes.write('GIF89a', 0, 'latin1')
  bytes.writeUInt16LE(width, 6)
  bytes.writeUInt16LE(height, 8)
  return bytes
}

function webp(kind: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number): Buffer {
  const bytes = Buffer.alloc(40)
  bytes.write('RIFF', 0, 'latin1')
  bytes.write('WEBP', 8, 'latin1')
  bytes.write(kind, 12, 'latin1')
  if (kind === 'VP8X') {
    bytes.writeUIntLE(width - 1, 24, 3)
    bytes.writeUIntLE(height - 1, 27, 3)
  } else if (kind === 'VP8L') {
    bytes[20] = 0x2f
    bytes.writeUInt32LE((width - 1) | ((height - 1) << 14), 21)
  } else {
    bytes[23] = 0x9d
    bytes[24] = 0x01
    bytes[25] = 0x2a
    bytes.writeUInt16LE(width, 26)
    bytes.writeUInt16LE(height, 28)
  }
  return bytes
}

function bmp(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(54)
  bytes.write('BM', 0, 'latin1')
  bytes.writeUInt32LE(40, 14)
  bytes.writeInt32LE(width, 18)
  bytes.writeInt32LE(height, 22)
  return bytes
}

function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([head, body])
}

function jpeg(width: number, height: number, frame = 0xc0): Buffer {
  const sof = Buffer.alloc(15)
  sof[0] = 8
  sof.writeUInt16BE(height, 1)
  sof.writeUInt16BE(width, 3)
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    // Fill bytes before a marker are allowed.
    Buffer.from([0xff]),
    segment(0xdb, Buffer.alloc(65)),
    segment(0xc4, Buffer.alloc(20)),
    segment(frame, sof),
    Buffer.from([0xff, 0xda]),
  ])
}

describe('imageSize', () => {
  it('reads the size of a PNG from its header', () => {
    expect(imageSize(png(640, 480))).toEqual({ width: 640, height: 480 })
  })

  it('reads the size of a baseline or progressive JPEG, past the segments before it', () => {
    expect(imageSize(jpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 })
    expect(imageSize(jpeg(1200, 800, 0xc2))).toEqual({ width: 1200, height: 800 })
  })

  it('reads the size of a GIF, a WebP of each kind and a BMP', () => {
    expect(imageSize(gif(320, 200))).toEqual({ width: 320, height: 200 })
    expect(imageSize(webp('VP8X', 1600, 900))).toEqual({ width: 1600, height: 900 })
    expect(imageSize(webp('VP8L', 64, 32))).toEqual({ width: 64, height: 32 })
    expect(imageSize(webp('VP8 ', 800, 600))).toEqual({ width: 800, height: 600 })
    expect(imageSize(bmp(100, -50))).toEqual({ width: 100, height: 50 })
  })

  it('knows no size for other or broken data', () => {
    expect(imageSize(Buffer.from('GIF89a'))).toBeNull()
    expect(imageSize(png(1, 1).subarray(0, 20))).toBeNull()
    expect(imageSize(jpeg(10, 10).subarray(0, 30))).toBeNull()
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xda]))).toBeNull()
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]))).toBeNull()
  })
})

describe('mayPreviewImage', () => {
  it('allows an ordinary picture and a large phone photo', () => {
    expect(mayPreviewImage(png(1920, 1080))).toBe(true)
    expect(mayPreviewImage(jpeg(8064, 6048))).toBe(true)
  })

  it('refuses a small file that says it has a huge number of pixels', () => {
    expect(mayPreviewImage(png(50_000, 50_000))).toBe(false)
    expect(mayPreviewImage(jpeg(65_535, 65_535))).toBe(false)
    expect(mayPreviewImage(png(MAX_PREVIEW_PIXELS + 1, 1))).toBe(false)
  })

  it('refuses a picture with no pixels or of unknown size', () => {
    expect(mayPreviewImage(png(0, 100))).toBe(false)
    expect(mayPreviewImage(Buffer.from('not an image'))).toBe(false)
  })
})

describe('imageMime and checkImage', () => {
  it('tells the kind of a picture from its bytes, not from a name', () => {
    expect(imageMime(png(1, 1))).toBe('image/png')
    expect(imageMime(jpeg(1, 1))).toBe('image/jpeg')
    expect(imageMime(gif(1, 1))).toBe('image/gif')
    expect(imageMime(webp('VP8X', 1, 1))).toBe('image/webp')
    expect(imageMime(bmp(1, 1))).toBe('image/bmp')
    expect(imageMime(Buffer.from('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml')
    expect(imageMime(Buffer.from('<html><svg></svg></html>'))).toBeNull()
    expect(imageMime(Buffer.from('plain text'))).toBeNull()
  })

  it('passes a picture to show with its size, and refuses one that is no picture or has too many pixels', () => {
    expect(checkImage(png(640, 480))).toEqual({ mime: 'image/png', size: { width: 640, height: 480 } })
    // An SVG has no pixels of its own; it is drawn as an image, which runs no script.
    expect(checkImage(Buffer.from('<svg viewBox="0 0 10 10"></svg>'))).toEqual({ mime: 'image/svg+xml' })
    expect(() => checkImage(Buffer.from('#!/bin/sh'))).toThrow('Not an image MDE can show.')
    expect(() => checkImage(png(50_000, 50_000))).toThrow('too many pixels')
    expect(() => checkImage(png(0, 10))).toThrow('could not be read')
  })
})
