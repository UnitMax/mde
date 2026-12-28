import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import type { HostTarget } from '@shared/types'
import { execFile } from '../exec-host'
import { resolveWslExecutable } from '../windows-executable'
import { buildWslExecArgs, runWslCommand, wslEnv } from '../wsl/distros'
import { uncPathFor } from '../wsl/paths'

export interface HostResult {
  stdout: string
  stderr: string
  code: number
}

export interface HostRunOptions {
  timeoutMs?: number
  maxBuffer?: number
}

/** A command that keeps running, with its standard input and output as one stream. */
export interface SandboxPipe {
  stream: Duplex
  /** Once the command has ended, however that came about, also when it could not be started. */
  exited: Promise<{ code: number; stderr: string }>
  /** Ends its input, which ends the command, and stops one that goes on. */
  close(): void
}

/**
 * The machine a sandbox's Docker runs on: this computer, or the WSL distro of the project on Windows. Commands are
 * argument lists, never shell text, so names and paths are data. Files MDE writes for Docker (build contexts, the
 * workspace bundle) go into a temporary folder on that machine.
 */
export interface SandboxHost {
  run(host: HostTarget, argv: string[], options?: HostRunOptions): Promise<HostResult>
  /** Starts a command that talks through its input and output for as long as it runs. */
  open(host: HostTarget, argv: string[]): SandboxPipe
  /** Makes a fresh temporary folder on the host and returns its path there. */
  tempDir(host: HostTarget): Promise<string>
  removeTempDir(host: HostTarget, path: string): Promise<void>
  writeFile(host: HostTarget, path: string, contents: string | Buffer, mode?: number): Promise<void>
  /** Copies a file of this computer (MDE's own resources) to a path on the host. */
  copyIn(host: HostTarget, source: string, path: string, mode?: number): Promise<void>
}

const TEMP_NAME = /^mde-sandbox-[A-Za-z0-9]{6,}$/
/** Where Docker usually is when MDE was started from the desktop, whose PATH can be short. */
const EXTRA_PATH = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

/** MDE's PATH with the usual Docker places added. */
export function nativeSearchPath(): string {
  const path = (process.env.PATH ?? '').split(':').filter(Boolean)
  return [...path, ...EXTRA_PATH.filter((entry) => !path.includes(entry))].join(':')
}

function nativeEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PATH: nativeSearchPath(), LC_ALL: 'C' }
}

function checkedTemp(path: string): string {
  const name = path.split('/').at(-1) ?? ''
  if (!path.startsWith('/') || !TEMP_NAME.test(name) || path.includes('..')) throw new Error('Unexpected temporary folder.')
  return path
}

function hostPath(host: HostTarget, path: string): string {
  return host.kind === 'wsl' ? uncPathFor(host.distro, path) : path
}

const MAX_STDERR = 4096
const CLOSE_GRACE_MS = 2_000

function openPipe(file: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd?: string }): SandboxPipe {
  const child = spawn(file, args, { ...options, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-MAX_STDERR) })
  const exited = new Promise<{ code: number; stderr: string }>((resolve) => {
    child.once('error', (error) => resolve({ code: 1, stderr: error.message }))
    child.once('close', (code) => resolve({ code: code ?? 1, stderr }))
  })
  const stream = Duplex.from({ writable: child.stdin, readable: child.stdout }) as Duplex
  // A command that ends early breaks the pipe; `exited` says so.
  stream.on('error', () => undefined)
  return {
    stream,
    exited,
    close() {
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), CLOSE_GRACE_MS)
      timer.unref()
      void exited.then(() => clearTimeout(timer))
    },
  }
}

export const defaultSandboxHost: SandboxHost = {
  open(host, argv) {
    if (host.kind === 'wsl') {
      const executable = resolveWslExecutable()
      return openPipe(executable.file, buildWslExecArgs(host.distro, argv), { env: wslEnv(), ...(executable.cwd ? { cwd: executable.cwd } : {}) })
    }
    const [file, ...args] = argv
    return openPipe(file!, args, { env: nativeEnv() })
  },
  async run(host, argv, options = {}) {
    const timeoutMs = options.timeoutMs ?? 60_000
    if (host.kind === 'wsl') {
      return runWslCommand(host.distro, argv, { timeoutMs, ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}) })
    }
    const [file, ...args] = argv
    return new Promise((resolve) => {
      execFile(file!, args, { encoding: 'utf8', env: nativeEnv(), timeout: timeoutMs, maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
        resolve({ stdout, stderr: stderr || (error && typeof error.code !== 'number' ? error.message : ''), code })
      })
    })
  },
  async tempDir(host) {
    if (host.kind === 'native') return checkedTemp(await fs.mkdtemp(join(tmpdir(), 'mde-sandbox-')))
    const result = await runWslCommand(host.distro, ['mktemp', '-d', '/tmp/mde-sandbox-XXXXXXXX'])
    if (result.code !== 0) throw new Error(`Could not make a temporary folder in ${host.distro}.`)
    return checkedTemp(result.stdout.trim())
  },
  async removeTempDir(host, path) {
    const dir = checkedTemp(path)
    if (host.kind === 'native') await fs.rm(dir, { recursive: true, force: true })
    else await runWslCommand(host.distro, ['rm', '-rf', '--', dir])
  },
  async writeFile(host, path, contents, mode = 0o644) {
    await fs.writeFile(hostPath(host, path), contents, { mode })
  },
  async copyIn(host, source, path, mode = 0o755) {
    await fs.copyFile(source, hostPath(host, path))
    if (host.kind === 'native') await fs.chmod(path, mode)
    else await runWslCommand(host.distro, ['chmod', mode.toString(8), '--', path])
  },
}
