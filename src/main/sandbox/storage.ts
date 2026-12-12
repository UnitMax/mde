import { promises as fs } from 'node:fs'

/** Only a missing file is a first run. Never replace unreadable data with defaults. */
export async function readSandboxFile<T>(file: string, label: string, parse: (value: unknown) => T, initial: T): Promise<T> {
  try {
    return parse(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial
    throw new Error(`Could not read sandbox ${label}. Check the file and its permissions before retrying.`)
  }
}
