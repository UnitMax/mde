import type { ImageReadResponse } from '@shared/types'

/** A picture ready to show: a `blob:` URL of its bytes, with what the main process found out about it. */
export interface LoadedImage {
  url: string
  mime: string
  /** Bytes. */
  size: number
  width?: number
  height?: number
}

/** How many pictures stay loaded; the oldest one used is let go past this. */
const CACHE_SIZE = 48

const cache = new Map<string, Promise<LoadedImage>>()

function release(entry: Promise<LoadedImage>): void {
  void entry.then((image) => URL.revokeObjectURL(image.url), () => undefined)
}

/**
 * Loads a picture once, under a key that says where it is from (`file:<root>:<path>`, `chat:<thread>:…`), and keeps
 * it for the next one to ask: the viewer, a tile and a hover preview of the same picture share one copy. A load that
 * fails is forgotten, so asking again tries again.
 */
export function loadImage(key: string, read: () => Promise<ImageReadResponse>): Promise<LoadedImage> {
  const cached = cache.get(key)
  if (cached) {
    // Used again: it moves to the newest end.
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const entry = read().then((image) => {
    const blob = new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mime })
    return {
      url: URL.createObjectURL(blob),
      mime: image.mime,
      size: image.size,
      ...(image.width ? { width: image.width } : {}),
      ...(image.height ? { height: image.height } : {}),
    }
  })
  cache.set(key, entry)
  entry.catch(() => {
    if (cache.get(key) === entry) cache.delete(key)
  })
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value as string
    release(cache.get(oldest)!)
    cache.delete(oldest)
  }
  return entry
}

/** Lets go of a picture, as when its file may have changed; the next load reads it again. */
export function forgetImage(key: string): void {
  const entry = cache.get(key)
  if (!entry) return
  cache.delete(key)
  release(entry)
}

/** Lets go of every picture whose key starts with `prefix`. */
export function forgetImages(prefix: string): void {
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) forgetImage(key)
}
