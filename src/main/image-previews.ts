import { createHash } from 'node:crypto'

/** How much the kept previews may take together, in characters; one is at most 180,000 and usually far less. */
const KEPT_CHARS = 16_000_000
/** How many pictures are remembered at most, those without a preview included. */
const KEPT_PICTURES = 500

/**
 * Remembers the small previews of pictures. An open conversation is read again for every step of the agent, with the
 * pictures in it, and decoding them each time held up the main process, and with it the whole window, for 15 ms a
 * screenshot and more. A picture is known by its bytes, so a changed one is never shown as it was. The previews are
 * kept in memory only, and the ones not used for longest go first.
 */
export function rememberPreviews(
  make: (bytes: Buffer) => string | undefined,
  limits: { chars: number; pictures: number } = { chars: KEPT_CHARS, pictures: KEPT_PICTURES },
): (bytes: Buffer) => string | undefined {
  const kept = new Map<string, string | undefined>()
  let chars = 0
  return (bytes) => {
    const key = createHash('sha256').update(bytes).digest('base64')
    if (kept.has(key)) {
      const preview = kept.get(key)
      // Put last again: the map is in the order of use.
      kept.delete(key)
      kept.set(key, preview)
      return preview
    }
    const preview = make(bytes)
    kept.set(key, preview)
    chars += preview?.length ?? 0
    for (const [oldest, dropped] of kept) {
      if (chars <= limits.chars && kept.size <= limits.pictures) break
      kept.delete(oldest)
      chars -= dropped?.length ?? 0
    }
    return preview
  }
}
