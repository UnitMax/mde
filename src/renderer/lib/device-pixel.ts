/**
 * Keeps `--device-pixel` on the document: one pixel of the screen as a CSS length, which at a display scale of 175% is
 * 0.571px. Small drawings round their parts to it (`round(2px, var(--device-pixel))`), or parts of one size come out
 * one screen pixel larger or smaller by where they happen to be. Follows the display scale and the zoom.
 */
export function trackDevicePixel(): () => void {
  let query: MediaQueryList | null = null
  const update = (): void => {
    query?.removeEventListener('change', update)
    const scale = window.devicePixelRatio || 1
    document.documentElement.style.setProperty('--device-pixel', `${1 / scale}px`)
    // Matches only this scale, so it changes once, when the scale does.
    query = window.matchMedia(`(resolution: ${scale}dppx)`)
    query.addEventListener('change', update)
  }
  update()
  return () => query?.removeEventListener('change', update)
}
