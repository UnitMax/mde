import { ipcMain, type IpcMainEvent } from 'electron'
import { TOAST_SETTINGS_LOAD } from '@shared/desktop-toasts'
import { isWindowSetting, THEME_SETTING, WINDOW_SETTINGS_LOAD, type WindowSetting, type WindowSettings } from '@shared/window-settings'
import { assertIpcSender, type IpcSecurityContext } from './ipc-security'
import type { Database } from './store/database'

/** The settings the window reads and changes, which main only keeps. */
export class WindowSettingsStore {
  constructor(private readonly db: Database) {}

  all(): WindowSettings {
    const rows = this.db.all<{ key: string; value: string }>('SELECT key, value FROM window_setting')
    return Object.fromEntries(rows.filter((row) => isWindowSetting(row.key)).map((row) => [row.key, row.value]))
  }

  get(setting: WindowSetting): string | null {
    return this.db.get<{ value: string }>('SELECT value FROM window_setting WHERE key = ?', setting)?.value ?? null
  }

  /** Keeps a setting; null takes it back to never saved. The window goes on with its choice when that fails. */
  save(setting: WindowSetting, value: string | null): void {
    this.db.attempt('the window settings', () => {
      if (value === null) this.db.run('DELETE FROM window_setting WHERE key = ?', setting)
      else this.db.run('INSERT INTO window_setting VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', setting, value)
    })
  }
}

/**
 * Answers the two windows' preloads, each only for its own page. A synchronous question always gets an answer, or its
 * window would hang: null for anyone else.
 */
export function registerWindowSettingsLoad(settings: WindowSettingsStore, main: IpcSecurityContext, toasts: IpcSecurityContext): void {
  const answer = (channel: string, security: IpcSecurityContext, value: () => unknown): void => {
    ipcMain.on(channel, (event: IpcMainEvent) => {
      let result: unknown = null
      try {
        assertIpcSender(event, security)
        result = value()
      } catch (error) {
        console.warn(`[app] ${channel}: ${error instanceof Error ? error.message : String(error)}`)
      }
      event.returnValue = result
    })
  }
  answer(WINDOW_SETTINGS_LOAD, main, () => settings.all())
  answer(TOAST_SETTINGS_LOAD, toasts, () => settings.get(THEME_SETTING))
}
