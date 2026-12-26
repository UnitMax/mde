import { isQuitOpenCode, type QuitSettings } from '@shared/quit'
import type { Database } from '../store/database'

const SETTING = 'quit'

/** What quitting does with OpenCode. Kept in main, which needs it while the window is closing. */
export class QuitSettingsStore {
  constructor(private readonly db: Database) {}

  /** Never saved, or not one of the choices, means asking, which never does anything unasked. */
  async get(): Promise<QuitSettings> {
    const value = this.db.setting(SETTING) as { openCode?: unknown } | null | undefined
    return { openCode: isQuitOpenCode(value?.openCode) ? value.openCode : 'ask' }
  }

  async save(settings: QuitSettings): Promise<QuitSettings> {
    const next: QuitSettings = { openCode: settings.openCode }
    this.db.saveSetting(SETTING, next)
    return next
  }
}
