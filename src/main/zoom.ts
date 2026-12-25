import type { ShortcutInput, ShortcutKeys } from './shortcut-keys'

export const DEFAULT_ZOOM_FACTOR = 1
export const MIN_ZOOM_FACTOR = 0.5
export const MAX_ZOOM_FACTOR = 2
export const ZOOM_STEP = 0.1

/** The setting the window's zoom factor is kept in. */
export const ZOOM_SETTING = 'zoom'

export type ZoomAction = 'in' | 'out' | 'reset'

const ACTIONS = { 'zoom-in': 'in', 'zoom-out': 'out', 'zoom-reset': 'reset' } as const

/** Returns the zoom action represented by a browser keyboard event. */
export function getZoomAction(input: ShortcutInput, keys: ShortcutKeys): ZoomAction | null {
  const id = keys.find(input, ['zoom-in', 'zoom-out', 'zoom-reset'])
  return id && ACTIONS[id]
}

export function adjustZoomFactor(factor: number, action: ZoomAction): number {
  if (action === 'reset') return DEFAULT_ZOOM_FACTOR

  const delta = action === 'in' ? ZOOM_STEP : -ZOOM_STEP
  const next = Math.round((factor + delta) * 100) / 100
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, next))
}

/** The zoom factor that was saved, or null when none was, or not one MDE sets. */
export function savedZoomFactor(value: unknown): number | null {
  return typeof value === 'number' && value >= MIN_ZOOM_FACTOR && value <= MAX_ZOOM_FACTOR ? value : null
}
