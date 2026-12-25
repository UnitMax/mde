import { promises as fs } from 'node:fs'
import { isQuitOpenCode, type QuitSettings } from '@shared/quit'
import { writeJsonAtomic } from '../store/atomic-json'

export const QUIT_SETTINGS_FILE = 'quit.json'

/** `quit.json` in MDE's data folder. Kept in main, which needs it while the window is closing. */
export class QuitSettingsStore {
  constructor(private readonly file: string) {}

  /** A file that is missing or unreadable means asking, which never does anything unasked. */
  async get(): Promise<QuitSettings> {
    try {
      const value = JSON.parse(await fs.readFile(this.file, 'utf8')) as { openCode?: unknown } | null
      if (isQuitOpenCode(value?.openCode)) return { openCode: value.openCode }
    } catch {
      // Not saved yet, or not JSON.
    }
    return { openCode: 'ask' }
  }

  async save(settings: QuitSettings): Promise<QuitSettings> {
    const next: QuitSettings = { openCode: settings.openCode }
    await writeJsonAtomic(this.file, next)
    return next
  }
}
