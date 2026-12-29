import { execFile } from 'node:child_process'
import type { OpenCodeTarget } from '@shared/types'
import { resolveWindowsNetsh } from '../../windows-executable'

export interface PortRange {
  start: number
  end: number
}

const NETSH_TIMEOUT_MS = 5_000
const NETSH_MAX_BYTES = 256 * 1024
/** Below 49152, where Windows takes the blocks it reserves by itself. */
const FIRST_SUGGESTED_PORT = 39124
const LAST_SUGGESTED_PORT = 49151

/** The ranges in netsh's table. Only its numbers are read, because the words around them are translated. */
export function parseReservedPorts(output: string): PortRange[] {
  const ranges: PortRange[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d{1,5})\s+(\d{1,5})\s*\*?\s*$/.exec(line)
    if (!match) continue
    const start = Number(match[1])
    const end = Number(match[2])
    if (start >= 1 && start <= end && end <= 65_535) ranges.push({ start, end })
  }
  return ranges
}

/** What to tell the person when Windows reserved the service's port, or undefined when it did not. */
export function reservedPortMessage(ranges: readonly PortRange[], url: string, distro: string, executable: string): string | undefined {
  const reserved = (port: number): boolean => ranges.some((range) => port >= range.start && port <= range.end)
  const port = Number(new URL(url).port)
  if (!port || !reserved(port)) return undefined
  let free = FIRST_SUGGESTED_PORT
  while (free <= LAST_SUGGESTED_PORT && reserved(free)) free += 1
  if (free > LAST_SUGGESTED_PORT) return undefined
  // A path that would need quoting is left to the shell's own lookup.
  const command = /^[A-Za-z0-9_./~+-]+$/.test(executable) ? executable : 'opencode'
  return `Windows has reserved port ${port}, so MDE cannot reach OpenCode. To move OpenCode to another port, ` +
    `run this in a ${distro} terminal (it stops agents that are running): ` +
    `${command} service set port ${free} && ${command} service restart`
}

function readReservedPorts(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      resolveWindowsNetsh(),
      ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'],
      { encoding: 'latin1', timeout: NETSH_TIMEOUT_MS, maxBuffer: NETSH_MAX_BYTES, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
  })
}

/**
 * Whether a WSL service cannot be reached because Windows reserved its port. Hyper-V sets blocks of ports aside,
 * others after each restart, and WSL cannot forward one of them. Undefined when that is not it, or cannot be told.
 */
export async function explainReservedPort(
  target: OpenCodeTarget,
  url: string,
  executable: string,
  read: () => Promise<string> = readReservedPorts,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (platform !== 'win32' || target.kind !== 'wsl') return undefined
  try {
    return reservedPortMessage(parseReservedPorts(await read()), url, target.distro, executable)
  } catch {
    return undefined
  }
}
