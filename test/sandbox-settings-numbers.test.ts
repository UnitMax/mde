import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { IpcChannels } from '../src/shared/ipc'
import { ipcPayloadValidators } from '../src/main/ipc-validation'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import {
  SANDBOX_DEFAULT_SETTINGS,
  SANDBOX_NUMBERS,
  sandboxNumberValid,
  type SandboxNumber,
  type SandboxSettingsUpdate,
} from '../src/shared/sandbox'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function settingsStore(): SandboxSettingsStore {
  const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-numbers-'))
  dirs.push(dir)
  return new SandboxSettingsStore(join(dir, 'sandbox.json'), {
    available: () => true,
    encrypt: (text) => Buffer.from(text),
    decrypt: (data) => data.toString(),
  })
}

const update = (key: SandboxNumber, value: number): SandboxSettingsUpdate => ({
  ...SANDBOX_DEFAULT_SETTINGS,
  images: { ...SANDBOX_DEFAULT_SETTINGS.images, base: { ...SANDBOX_DEFAULT_SETTINGS.images.base } },
  endpoints: [],
  upstream: null,
  [key]: value,
})

/** Each Settings number at and just past its limits, with whether it should be taken. */
const fixtures = (Object.keys(SANDBOX_NUMBERS) as SandboxNumber[]).flatMap((key) => {
  const { min, max } = SANDBOX_NUMBERS[key]
  return [
    { key, value: min, ok: true },
    { key, value: max, ok: true },
    { key, value: min - 1, ok: false },
    { key, value: max + 1, ok: false },
    { key, value: min + 0.5, ok: false },
  ]
})

describe('Settings → Sandboxes numbers', () => {
  it('keeps whole CPUs and the memory cap where saving puts them', () => {
    expect(SANDBOX_NUMBERS.cpus).toMatchObject({ min: 1, max: 256 })
    expect(SANDBOX_NUMBERS.memoryMb).toMatchObject({ min: 512, max: 262_144 })
  })

  it.each(fixtures)('$key = $value: the shared check, IPC and saving agree ($ok)', async ({ key, value, ok }) => {
    expect(sandboxNumberValid(key, value)).toBe(ok)
    expect(ipcPayloadValidators[IpcChannels.sandboxSave](update(key, value))).toBe(ok)
    const saving = settingsStore().save(update(key, value))
    if (ok) await expect(saving).resolves.toMatchObject({ [key]: value })
    else await expect(saving).rejects.toThrow(/must be a whole number from/)
  })
})
