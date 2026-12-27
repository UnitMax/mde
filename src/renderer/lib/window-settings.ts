import type { WindowSetting } from '@shared/window-settings'

/** Where the settings are held: what the preload was given, with the changes since. */
let held: Map<string, string> | null = null

function settings(): Map<string, string> | null {
  const api = typeof window === 'undefined' ? undefined : window.api?.windowSettings
  if (!api) return null
  return held ??= new Map(Object.entries(api.initial))
}

/**
 * The window's settings, in the shape of `localStorage` and read as directly. They are in MDE's database: the preload
 * brings all of them before the page runs, and each change goes to the main process. A page without the API, as in
 * tests, has `localStorage` in its place.
 */
export const windowSettings = {
  getItem(setting: WindowSetting): string | null {
    const all = settings()
    return all ? all.get(setting) ?? null : localStorage.getItem(setting)
  },
  setItem(setting: WindowSetting, value: string): void {
    const all = settings()
    if (!all) return localStorage.setItem(setting, value)
    if (all.get(setting) === value) return
    all.set(setting, value)
    void window.api.windowSettings.save(setting, value).catch(() => undefined)
  },
  removeItem(setting: WindowSetting): void {
    const all = settings()
    if (!all) return localStorage.removeItem(setting)
    if (all.delete(setting)) void window.api.windowSettings.save(setting, null).catch(() => undefined)
  },
}
