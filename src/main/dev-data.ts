import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Where a development build keeps its data, beside the installed app's `mde` folder. */
export const DEV_DATA_FOLDER = 'mde-dev'

/**
 * What a development build starts with from the installed app: MDE's own data. Chromium's caches are left behind, and
 * so are the MCP token and the bridges waiting to be connected again, which belong to one running MDE.
 */
const COPIED = [
  'workspace.json', 'inbox.json', 'inbox-drafts', 'inbox-asides.json', 'inbox-reviews', 'inbox-automations.json',
  'terminal-directories.json', 'browser.json', 'browser-history.json', 'quit.json', 'tool-reviewer.json', 'sandbox.json',
  'sandboxes.json', 'mde-mcp.json', 'voice-model.json',
  // The window's settings and its zoom level.
  'Local Storage', 'Preferences',
]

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
  const file = join(folder, 'inbox-automations.json')
  if (!existsSync(file)) return
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { automations?: { enabled?: boolean }[] }
  if (!Array.isArray(stored.automations)) return
  for (const automation of stored.automations) automation.enabled = false
  writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`)
}

/**
 * The data folder of a development build. The first time it starts as a copy of the installed app's data, with the
 * automations paused; deleting it gives a new copy. Throws, and leaves nothing half copied, when that cannot be made.
 * It runs before Electron is ready, since Chromium opens the folder then.
 */
export function prepareDevData(appData: string, platform: NodeJS.Platform = process.platform): string {
  const folder = join(appData, DEV_DATA_FOLDER)
  if (existsSync(folder)) return folder
  const installed = join(appData, 'mde')
  if (!existsSync(installed)) return folder
  if (dataFolderInUse(installed, platform)) {
    throw new Error('Close MDE once, so that this first development start can copy its data.')
  }
  const partial = `${folder}.partial`
  rmSync(partial, { recursive: true, force: true })
  try {
    mkdirSync(partial, { recursive: true, mode: 0o700 })
    const there = new Set(readdirSync(installed))
    for (const name of COPIED) if (there.has(name)) cpSync(join(installed, name), join(partial, name), { recursive: true })
    pauseAutomations(partial)
    renameSync(partial, folder)
  } catch (error) {
    rmSync(partial, { recursive: true, force: true })
    throw error
  }
  return folder
}
