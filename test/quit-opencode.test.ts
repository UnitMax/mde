import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeOpenCodeServiceRunning, stopNativeOpenCodeService } from '../src/main/opencode/service/discovery'
import { decideOpenCodeQuit } from '../src/main/quit/opencode'
import { QuitSettingsStore } from '../src/main/quit/settings'
import type { QuitOpenCode } from '../src/shared/quit'
import { memoryDatabase } from './helpers/database'

let directory: string
beforeEach(async () => { directory = await fs.mkdtemp(join(tmpdir(), 'mde-quit-test-')) })
afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(directory, { recursive: true, force: true })
})

function dependencies(openCode: QuitOpenCode = 'ask', answer = { response: 0, checkboxChecked: false }) {
  return {
    settings: { get: vi.fn(async () => ({ openCode })), save: vi.fn(async (next: { openCode: QuitOpenCode }) => next) },
    running: vi.fn(async () => true),
    systemQuitting: vi.fn(() => false),
    ask: vi.fn(async () => answer),
  }
}

describe('the question about OpenCode on quitting', () => {
  it('keeps OpenCode by default, stops it when asked, and cancels', async () => {
    const keep = dependencies()
    expect((await decideOpenCodeQuit(keep))?.stop).toBe(false)
    expect(keep.ask).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Quit OpenCode too?', buttons: ['Keep OpenCode Running', 'Quit Both', 'Cancel'], defaultId: 0, cancelId: 2,
    }))
    expect((await decideOpenCodeQuit(dependencies('ask', { response: 1, checkboxChecked: false })))?.stop).toBe(true)
    expect(await decideOpenCodeQuit(dependencies('ask', { response: 2, checkboxChecked: true }))).toBeNull()
  })

  it.each([[0, 'keep'], [1, 'quit']] as const)('saves answer %i only once quitting goes ahead, and only when ticked', async (response, openCode) => {
    const ticked = dependencies('ask', { response, checkboxChecked: true })
    const decision = await decideOpenCodeQuit(ticked)
    expect(ticked.settings.save).not.toHaveBeenCalled()
    await decision!.remember()
    expect(ticked.settings.save).toHaveBeenCalledWith({ openCode })

    const unticked = dependencies('ask', { response, checkboxChecked: false })
    await (await decideOpenCodeQuit(unticked))!.remember()
    expect(unticked.settings.save).not.toHaveBeenCalled()
  })

  it.each([['keep', false], ['quit', true]] as const)('follows a saved "%s" without asking', async (openCode, stop) => {
    const saved = dependencies(openCode)
    expect((await decideOpenCodeQuit(saved))?.stop).toBe(stop)
    expect(saved.ask).not.toHaveBeenCalled()
    expect(saved.running).not.toHaveBeenCalled()
  })

  it('does not ask when OpenCode is not running, its state is unknown, or the computer shuts down', async () => {
    const stopped = { ...dependencies(), running: vi.fn(async () => false) }
    const unknown = { ...dependencies(), running: vi.fn(async () => { throw new Error('timed out') }) }
    const shutdown = { ...dependencies(), systemQuitting: vi.fn(() => true) }
    for (const quiet of [stopped, unknown, shutdown]) {
      expect((await decideOpenCodeQuit(quiet))?.stop).toBe(false)
      expect(quiet.ask).not.toHaveBeenCalled()
    }
  })
})

it('keeps the choice, and asks when there is none or one it does not know', async () => {
  const db = memoryDatabase()
  const store = new QuitSettingsStore(db)
  expect(await store.get()).toEqual({ openCode: 'ask' })
  await store.save({ openCode: 'quit' })
  expect(await new QuitSettingsStore(db).get()).toEqual({ openCode: 'quit' })
  for (const broken of ['nonsense', null, { openCode: 'never' }]) {
    db.saveSetting('quit', broken)
    expect(await store.get()).toEqual({ openCode: 'ask' })
  }
})

describe.skipIf(process.platform === 'win32')('the OpenCode service commands', () => {
  const cli = async (body: string): Promise<string> => {
    const executable = join(directory, 'service cli;literal')
    await fs.writeFile(executable, `#!/bin/sh\n${body}\n`, { mode: 0o700 })
    return executable
  }
  beforeEach(() => vi.stubEnv('SHELL', '/bin/sh'))

  it('reads whether the service runs without starting it', async () => {
    const log = join(directory, 'log')
    vi.stubEnv('MDE_TEST_LOG', log)
    expect(await nativeOpenCodeServiceRunning(await cli('echo "$@" >> "$MDE_TEST_LOG"; echo http://127.0.0.1:49374'))).toBe(true)
    expect(await nativeOpenCodeServiceRunning(await cli('echo stopped'))).toBe(false)
    expect(await fs.readFile(log, 'utf8')).toBe('service status\n')
  })

  it('stops the service, and says when that failed', async () => {
    const log = join(directory, 'log')
    vi.stubEnv('MDE_TEST_LOG', log)
    await stopNativeOpenCodeService(await cli('echo "$@" >> "$MDE_TEST_LOG"'))
    expect(await fs.readFile(log, 'utf8')).toBe('service stop\n')
    await expect(stopNativeOpenCodeService(await cli('exit 1'))).rejects.toThrow('service stop')
    await expect(stopNativeOpenCodeService('bad\nname')).rejects.toThrow('Invalid OpenCode executable')
  })
})
