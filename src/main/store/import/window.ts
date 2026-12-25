import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { isWindowSetting, THEME_SETTING, WINDOW_SETTING_LIMIT, type WindowSettings } from '@shared/window-settings'
import { savedZoomFactor } from '../../zoom'
import { PREFERENCES } from './old-files'
import type { OldWindow } from './write'

/** The same preferences as `THEME_SETTING`, as MDE saved them before there were others than the font. */
const FONT_SETTINGS = 'mde.terminal-font-settings'
const TIMEOUT_MS = 20_000

/** The settings among the entries of an earlier MDE's `localStorage`; choices that are gone are left out. */
export function oldSettings(entries: readonly (readonly [string, string])[]): WindowSettings {
  const known = entries.filter(([key, value]) => isWindowSetting(key) && typeof value === 'string' && value.length <= WINDOW_SETTING_LIMIT)
  const fonts = entries.find(([key]) => key === FONT_SETTINGS)?.[1]
  return { ...(fonts ? { [THEME_SETTING]: fonts } : {}), ...Object.fromEntries(known) }
}

/** An empty page on the window's own origin, whose `localStorage` only a page of that origin can reach. */
async function withPage<Result>(rendererUrl: string, work: (window: BrowserWindow) => Promise<Result>): Promise<Result> {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false } })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      window.loadURL(new URL('old-settings.html', rendererUrl).toString()).then(() => work(window)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The window’s settings could not be read.')), TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
    window.destroy()
  }
}

/**
 * The zoom factor in the text of Chromium's `Preferences` for the host of MDE's page, or null when it was never changed.
 * Read there and not from a page: Chromium files the levels under the folder's path, and finds none in a copied folder.
 */
export function oldZoom(preferences: string, host: string): number | null {
  try {
    const partitions = (JSON.parse(preferences) as { partition?: { per_host_zoom_levels?: Record<string, Record<string, unknown>> } }).partition?.per_host_zoom_levels ?? {}
    const level = Object.values(partitions).map((hosts) => hosts?.[host]).findLast((value) => typeof value === 'number')
    // Each level is a fifth larger than the one before.
    return typeof level === 'number' ? savedZoomFactor(Math.round(1.2 ** level * 100) / 100) : null
  } catch {
    return null
  }
}

export async function readOldWindow(folder: string, rendererUrl: string): Promise<OldWindow> {
  const preferences = await fs.readFile(join(folder, PREFERENCES), 'utf8').catch(() => '')
  const entries = await withPage(rendererUrl, ({ webContents }) =>
    webContents.executeJavaScript('Object.entries(localStorage).filter(([key]) => key.startsWith("mde."))') as Promise<[string, string][]>)
  return { settings: oldSettings(entries), zoom: oldZoom(preferences, new URL(rendererUrl).hostname) }
}

export function clearOldWindow(rendererUrl: string): Promise<void> {
  return withPage(rendererUrl, async ({ webContents }) => {
    await webContents.executeJavaScript('for (const key of Object.keys(localStorage)) if (key.startsWith("mde.")) localStorage.removeItem(key)')
    webContents.session.flushStorageData()
  })
}
