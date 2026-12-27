import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ setPath: vi.fn(), exit: vi.fn(), getVersion: () => '0.2.1' }))
vi.mock('electron', () => ({ app: electron }))
const bridge = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../src/main/mcp/bridge', async (original) => ({ ...await original<object>(), runBridge: bridge.run }))

import { makeBridgeFolder, removeBridgeFolder, removeOldBridgeFolders } from '../src/main/mcp/bridge-folder'
import { startMcpBridge } from '../src/main/mcp/bridge-main'
import type { BridgeOptions } from '../src/main/mcp/bridge'

let temp = ''
beforeEach(() => { temp = mkdtempSync(join(tmpdir(), 'mde-bridge-test-')) })
afterEach(() => rmSync(temp, { recursive: true, force: true }))

describe('the folder of an MCP bridge', () => {
  it('is its own, and goes with what Chromium wrote', () => {
    const [one, two] = [makeBridgeFolder(temp), makeBridgeFolder(temp)]
    expect(one).not.toBe(two)
    mkdirSync(join(one, 'ShaderCache'))
    writeFileSync(join(one, 'ShaderCache', 'index'), '')
    removeBridgeFolder(one)
    expect(readdirSync(temp)).toEqual([basename(two)])
  })

  it('is deleted later when its bridge is gone, and never while one runs or when it is something else', async () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    const mine = basename(makeBridgeFolder(temp))
    const others = [`mde-bridge-${gone}`, 'mde-bridge-0-abcdef', `mde-bridge-${gone}-abcdef-notes`, 'mde-sandbox-abcdef']
    for (const name of [`mde-bridge-${gone}-abcdef`, ...others]) mkdirSync(join(temp, name))
    await removeOldBridgeFolders(temp)
    expect(readdirSync(temp).sort()).toEqual([mine, ...others].sort())
    await expect(removeOldBridgeFolders(join(temp, 'missing'))).resolves.toBeUndefined()
  })
})

describe('starting a bridge', () => {
  it('gives Chromium that folder, and follows MDE’s data folder when it moves', async () => {
    const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug }
    const [exits, errors] = [process.listeners('exit'), process.stdout.listeners('error')]
    let options: BridgeOptions | undefined
    bridge.run.mockImplementation((given: BridgeOptions) => { options = given; return new Promise(() => undefined) })
    const [before, after] = [join(temp, 'Roaming'), join(temp, 'Local')]
    for (const [folder, digit] of [[before, 'a'], [after, 'b']] as const) {
      mkdirSync(folder)
      writeFileSync(join(folder, 'mcp-token'), digit.repeat(64))
    }
    let current = before
    try {
      startMcpBridge(['mde', '--mcp-bridge'], () => current)
      const own = electron.setPath.mock.calls.find(([name]) => name === 'userData')![1] as string
      expect(electron.setPath.mock.calls).toEqual([['userData', own], ['sessionData', own]])
      expect(basename(own)).toMatch(new RegExp(`^mde-bridge-${process.pid}-`))
      expect(await options!.readToken()).toBe('a'.repeat(64))
      current = after
      expect(await options!.readToken()).toBe('b'.repeat(64))
      const added = process.listeners('exit').filter((listener) => !exits.includes(listener))
      expect(added).toHaveLength(1)
      ;(added[0] as () => void)()
      expect(existsSync(own)).toBe(false)
      process.removeListener('exit', added[0]!)
    } finally {
      Object.assign(console, log)
      for (const listener of process.stdout.listeners('error')) if (!errors.includes(listener)) process.stdout.removeListener('error', listener as () => void)
      ;(options?.input as { destroy?(): void } | undefined)?.destroy?.()
    }
  })
})
