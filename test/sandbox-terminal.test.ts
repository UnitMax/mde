import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxNameOf, sandboxOfPane, sandboxOfTerminal, sandboxPaneId } from '@shared/sandbox-terminal'
import { sandboxTerminalSpec } from '../src/main/sandbox/terminal'
import { SandboxManager } from '../src/main/sandbox/manager'

const SANDBOX = 'sbx0123456789ab'
const inboxPane = (paneId: string) => `inbox-terminal:tab:inbox-terminal:tab:default:pane:${paneId}`

describe('sandbox terminal panes', () => {
  it('names the sandbox in the pane key, and reads it back only from an Inbox terminal pane', () => {
    const paneId = sandboxPaneId(SANDBOX, 'a1b2c3d4e5f6')
    expect(paneId).toBe('sandbox-sbx0123456789ab-a1b2c3d4e5f6')
    expect(sandboxOfPane(paneId)).toBe(SANDBOX)
    expect(sandboxOfTerminal(inboxPane(paneId))).toBe(SANDBOX)
    // A Sessions pane with the same key is an ordinary shell.
    expect(sandboxOfTerminal(`ses-1:tab:default:pane:${paneId}`)).toBeNull()
    expect(sandboxOfTerminal(inboxPane('pane-a1b2c3d4e5f6'))).toBeNull()
    expect(sandboxOfTerminal(inboxPane(`${paneId}x`))).toBeNull()
    expect(sandboxOfPane(undefined)).toBeNull()
    expect(() => sandboxPaneId('sbx../../etc', 'a1b2c3d4e5f6')).toThrow()
    expect(sandboxNameOf(SANDBOX)).toBe('01234567')
  })
})

describe('starting a shell in a sandbox', () => {
  const argv = ['docker', 'exec', '-it', 'mde-sbx-agent', 'bash', '-l']

  it('runs docker exec through env on this computer, so a short PATH still finds Docker', () => {
    expect(sandboxTerminalSpec({ kind: 'native' }, argv, 'linux', { searchPath: '/usr/bin:/usr/local/bin' })).toEqual({
      file: '/usr/bin/env',
      args: ['PATH=/usr/bin:/usr/local/bin', ...argv],
    })
  })

  it('runs it with wsl.exe -e in the sandbox’s distro on Windows, never through a shell', () => {
    const wslExecutable = { file: 'C:\\Windows\\System32\\wsl.exe', cwd: 'C:\\Windows\\System32' }
    expect(sandboxTerminalSpec({ kind: 'wsl', distro: 'Ubuntu' }, argv, 'win32', { wslExecutable, searchPath: '' })).toEqual({
      file: wslExecutable.file,
      cwd: wslExecutable.cwd,
      args: ['-d', 'Ubuntu', '-e', ...argv],
    })
    expect(() => sandboxTerminalSpec({ kind: 'wsl', distro: 'Ubuntu' }, argv, 'linux', { searchPath: '' })).toThrow()
    expect(() => sandboxTerminalSpec({ kind: 'native' }, argv, 'win32', { wslExecutable, searchPath: '' })).toThrow()
  })
})

describe('the sandbox shell command', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

  it('is a login shell as the agent’s user in the project folder of the agent container', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
    dirs.push(dir)
    const file = join(dir, 'sandboxes.json')
    writeFileSync(file, JSON.stringify([{
      id: SANDBOX, host: { kind: 'wsl', distro: 'Ubuntu' }, stack: 'base', folderId: 'fld_1', repository: '/home/me/app', prefix: 'web', base: 'main',
      seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-01234567', createdAt: 1, agentImage: 'a', proxyImage: 'p', allow: [], docker: 'unix:///var/run/docker.sock', password: 'pw', token: 't',
    }]))
    const manager = new SandboxManager({
      file,
      host: { run: async () => { throw new Error('no Docker call expected') } } as never,
      settings: {} as never,
      git: () => { throw new Error('no git') },
      proxyBinary: () => null,
      opencodeBinary: async () => '',
      emit: () => undefined,
    })
    expect(await manager.terminal(SANDBOX)).toEqual({
      host: { kind: 'wsl', distro: 'Ubuntu' },
      argv: ['docker', '--host', 'unix:///var/run/docker.sock', 'exec', '-it', '-u', '1000', '-w', '/workspace/web', '-e', 'TERM=xterm-256color', '-e', 'COLORTERM=truecolor', `mde-${SANDBOX}-agent`, 'bash', '-l'],
    })
    await expect(manager.terminal('sbx999999999999')).rejects.toThrow(/no longer exists/)
  })
})
