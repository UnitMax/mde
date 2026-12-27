import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { HostTarget } from '@shared/types'
import { nativeLoginShell } from '../native-environment'
import { buildLaunchSpec, type LaunchSpec } from '../pty/launch'
import { resolveWslExecutable, type HostExecutable } from '../windows-executable'
import { decodeWslOutput, wslEnv } from '../wsl/distros'
import { targetSession } from './service/discovery'

const TIMEOUT_MS = 30_000

export interface OpenCodeDataFolder {
  path: string
  bytes: number
}

/** Prints OpenCode's data folder and its size in KiB between markers, from the shell that also starts OpenCode. It only reads. */
export function dataFolderLaunch(target: HostTarget, marker: string, hostExecutable?: HostExecutable): { spec: LaunchSpec; marker: string } {
  const script = [
    'mde_data="${XDG_DATA_HOME:-$HOME/.local/share}/opencode"',
    '[ -d "$mde_data" ] || exit 3',
    'mde_size=$(du -sk -- "$mde_data" 2>/dev/null | cut -f1)',
    'printf "\\n%s\\n%s\\n%s\\n%s\\n" "$1" "$mde_size" "$mde_data" "$1"',
  ].join('\n')
  const native = target.kind === 'native'
  const spec = buildLaunchSpec(targetSession(target), {
    platform: native ? 'darwin' : 'win32',
    windowsExecutable: hostExecutable,
    defaultShell: native ? nativeLoginShell() : undefined,
    workingDirectory: '/',
    agent: { executable: '/bin/sh', args: ['-c', script, 'mde-opencode-data', marker] },
  })
  return { spec, marker }
}

/** The folder and size in what the script printed, whatever a login script printed around it; null when it is not there. */
export function parseDataFolder(output: string, marker: string): OpenCodeDataFolder | null {
  const lines = output.split(/\r?\n/)
  const start = lines.indexOf(marker)
  const [size = '', path = '', end] = lines.slice(start + 1)
  if (start < 0 || end !== marker || !/^\d{1,15}$/.test(size) || !path.startsWith('/')) return null
  return { path, bytes: Number(size) * 1024 }
}

/** Where OpenCode keeps its conversations in a place, and how much room they take; null when there is none or it cannot be read. */
export async function openCodeDataFolder(target: HostTarget): Promise<OpenCodeDataFolder | null> {
  const native = target.kind === 'native'
  const { spec, marker } = dataFolderLaunch(target, `__MDE_OPENCODE_DATA_${randomUUID()}__`, native ? undefined : resolveWslExecutable('win32'))
  return new Promise((resolve) => {
    execFile(spec.file, spec.args, {
      env: native ? process.env : wslEnv(), cwd: spec.cwd, encoding: 'buffer', timeout: TIMEOUT_MS, maxBuffer: 256 * 1024, windowsHide: true,
    }, (error, stdout) => resolve(error ? null : parseDataFolder(native ? stdout.toString('utf8') : decodeWslOutput(stdout), marker)))
  })
}
