import { mkdtempSync, promises as fs, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** `mde-bridge-<process ID>-<random>` in the temporary folder. */
const PREFIX = 'mde-bridge-'
const FOLDER = /^mde-bridge-(\d+)-[A-Za-z0-9]{6}$/

/**
 * A folder of a bridge's own for what Chromium writes. A bridge is a whole Electron, which would otherwise keep files of
 * MDE's data folder open, and Windows moves no folder with an open file in it (`moveDataFolder`).
 */
export function makeBridgeFolder(temp: string = tmpdir()): string {
  return mkdtempSync(join(temp, `${PREFIX}${process.pid}-`))
}

/** Deletes a bridge's folder as far as it can: on Windows Chromium's helper processes may still have files in it open. */
export function removeBridgeFolder(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    // The next bridge or MDE to start deletes the rest.
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Deletes the folders of bridges that are gone. */
export async function removeOldBridgeFolders(temp: string = tmpdir()): Promise<void> {
  for (const name of await fs.readdir(temp).catch(() => [])) {
    const pid = Number(FOLDER.exec(name)?.[1])
    if (!Number.isSafeInteger(pid) || pid <= 0 || running(pid)) continue
    await fs.rm(join(temp, name), { recursive: true, force: true }).catch(() => undefined)
  }
}
