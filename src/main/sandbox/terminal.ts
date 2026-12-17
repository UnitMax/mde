import type { HostTarget } from '@shared/types'
import type { LaunchSpec } from '../pty/launch'
import { assertWindowsExecutablePath, type HostExecutable } from '../windows-executable'
import { buildWslExecArgs } from '../wsl/distros'

/**
 * How a pane starts a shell inside a sandbox: `docker exec` on the machine its Docker runs on, as an argv, never shell
 * text. In WSL that is `wsl.exe -d <distro> -e docker …`; on this computer `env PATH=… docker …`, so Docker is found
 * when MDE was started from the desktop with a short PATH.
 */
export function sandboxTerminalSpec(
  host: HostTarget,
  argv: readonly string[],
  platform: NodeJS.Platform,
  context: { wslExecutable?: HostExecutable; searchPath: string },
): LaunchSpec {
  if (host.kind === 'wsl') {
    if (platform !== 'win32') throw new Error('A sandbox in WSL can only be reached from Windows.')
    const executable = context.wslExecutable
    if (!executable?.cwd) throw new Error('A resolved Windows WSL executable and host directory are required.')
    return {
      file: assertWindowsExecutablePath(executable.file),
      cwd: assertWindowsExecutablePath(executable.cwd, 'Windows host directory'),
      args: buildWslExecArgs(host.distro, argv),
    }
  }
  if (platform === 'win32') throw new Error('Sandboxes on Windows run in WSL.')
  return { file: '/usr/bin/env', args: [`PATH=${context.searchPath}`, ...argv] }
}
