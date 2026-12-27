import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { STANDBY_SETTING } from './mcp/standby'
import { DATABASE_FILE, openDatabase } from './store/database'
import { isOldFile, LOCAL_STORAGE, OLD_DATA, PREFERENCES } from './store/import/old-files'

/** Where a development build keeps its data, beside the installed app's `mde` folder. */
export const DEV_DATA_FOLDER = 'mde-dev'

/**
 * What a development build starts with from the installed app: MDE's own data, in the database or in the files of an
 * earlier version. Chromium's caches are left behind, and so are the MCP token and the bridges waiting to be connected
 * again, which belong to one running MDE.
 */
function copied(name: string, database: boolean): boolean {
  if (database) return name === DATABASE_FILE || name === `${DATABASE_FILE}-wal`
  return (isOldFile(name) && name !== OLD_DATA.standby) || name === LOCAL_STORAGE || name === PREFERENCES
}

/** Whether an MDE is running with this data folder, going by the marks Chromium leaves while it does. */
export function dataFolderInUse(folder: string, platform: NodeJS.Platform = process.platform): boolean {
  // Deleted by Windows itself when the process ends, however it ends.
  if (platform === 'win32') return existsSync(join(folder, 'lockfile'))
  let pid: number
  try {
    // A link to `<host>-<process ID>`, which a crash leaves behind.
    pid = Number(/-(\d+)$/.exec(readlinkSync(join(folder, 'SingletonLock')))?.[1])
  } catch {
    return false
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Both apps would start the same threads if the copy's automations ran too. */
function pauseAutomations(folder: string): void {
  const database = join(folder, DATABASE_FILE)
  if (existsSync(database)) {
    const db = openDatabase(database)
    db.run("UPDATE automation SET data = json_set(data, '$.enabled', json('false'))")
    db.saveSetting(STANDBY_SETTING, undefined)
    db.close()
    return
  }
  const file = join(folder, OLD_DATA.automations)
  if (!existsSync(file)) return
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { automations?: { enabled?: boolean }[] }
  if (!Array.isArray(stored.automations)) return
  for (const automation of stored.automations) automation.enabled = false
  writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`)
}

/**
 * The data folder of a development build, in `home`. The first time it starts as a copy of the installed app's data, with the
 * automations paused; deleting it gives a new copy. Throws, and leaves nothing half copied, when that cannot be made.
 * It runs before Electron is ready, since Chromium opens the folder then.
 */
export function prepareDevData(home: string, platform: NodeJS.Platform = process.platform, installed: string = join(home, 'mde')): string {
  const folder = join(home, DEV_DATA_FOLDER)
  if (existsSync(folder)) return folder
  if (!existsSync(installed)) return folder
  if (dataFolderInUse(installed, platform)) {
    throw new Error('Close MDE once, so that this first development start can copy its data.')
  }
  const partial = `${folder}.partial`
  rmSync(partial, { recursive: true, force: true })
  try {
    mkdirSync(partial, { recursive: true, mode: 0o700 })
    const names = readdirSync(installed)
    const database = names.includes(DATABASE_FILE)
    for (const name of names) if (copied(name, database)) cpSync(join(installed, name), join(partial, name), { recursive: true })
    pauseAutomations(partial)
    renameSync(partial, folder)
  } catch (error) {
    rmSync(partial, { recursive: true, force: true })
    throw error
  }
  return folder
}
