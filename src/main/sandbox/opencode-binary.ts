import { randomUUID } from 'node:crypto'
import type { HostTarget } from '@shared/types'
import { execFile } from '../exec-host'
import { nativeLoginShell } from '../native-environment'
import { targetSession } from '../opencode/service/discovery'
import { buildLaunchSpec } from '../pty/launch'
import { resolveWslExecutable } from '../windows-executable'
import { decodeWslOutput, wslEnv } from '../wsl/distros'

/**
 * Finds the OpenCode executable that sandbox images copy: the one the configured name resolves to in the host's
 * login shell (where OpenCode's installer puts it on the PATH), with links followed. It must be a Linux build, so a
 * sandbox runs the same OpenCode the Inbox already uses on that host.
 */
export async function resolveOpenCodeBinary(host: HostTarget, executable: string): Promise<string> {
  if (!executable.trim() || /[\u0000-\u001f\u007f]/.test(executable)) throw new Error('Invalid OpenCode executable.')
  const marker = randomUUID()
  const begin = `__MDE_OPENCODE_PATH_BEGIN_${marker}__`
  const end = `__MDE_OPENCODE_PATH_END_${marker}__`
  const script = [
    'p=$(command -v -- "$1") || exit 69',
    'p=$(readlink -f -- "$p") || exit 70',
    '[ "$(uname -s)" = Linux ] || exit 71',
    'printf "\\n%s\\n%s\\n%s\\n" "$2" "$p" "$3"',
  ].join('\n')
  const native = host.kind === 'native'
  const spec = buildLaunchSpec(targetSession(host), {
    platform: native ? 'darwin' : 'win32',
    windowsExecutable: native ? undefined : resolveWslExecutable('win32'),
    defaultShell: native ? nativeLoginShell() : undefined,
    workingDirectory: '/',
    agent: { executable: '/bin/sh', args: ['-c', script, 'mde-opencode-path', executable, begin, end] },
  })
  const { stdout, code } = await new Promise<{ stdout: string; code: number }>((resolve) => {
    execFile(spec.file, spec.args, { env: native ? process.env : wslEnv(), cwd: spec.cwd, encoding: 'buffer', timeout: 45_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, raw) => {
      resolve({ stdout: native ? raw.toString('utf8') : decodeWslOutput(raw), code: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })
    })
  })
  if (code === 71) throw new Error('Sandboxes need a Linux OpenCode on the host that runs Docker.')
  const start = stdout.indexOf(begin)
  const finish = stdout.indexOf(end, start + begin.length)
  const path = start >= 0 && finish > start ? stdout.slice(start + begin.length, finish).trim() : ''
  if (code !== 0 || !path.startsWith('/') || /[\u0000-\u001f]/.test(path)) throw new Error('Could not find the OpenCode executable to put into the sandbox. Check the OpenCode executable in Settings.')
  return path
}
