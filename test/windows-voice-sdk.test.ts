import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const { windowsVulkanSdk } = require('../scripts/build-voice.cjs') as {
  windowsVulkanSdk(inherited: string | undefined, readSaved: () => string): string | undefined
}

it('uses the saved Windows SDK when the WSL build inherited an empty or stale environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'voice-sdk-'))
  try {
    const sdk = join(root, 'Vulkan SDK')
    const stale = join(root, 'old')
    await mkdir(join(sdk, 'Bin'), { recursive: true })
    await mkdir(join(sdk, 'Lib'))
    await writeFile(join(sdk, 'Bin', 'glslc.exe'), '')
    const saved = vi.fn(() => [stale, sdk, ''].join('\r\n'))
    expect(windowsVulkanSdk(undefined, saved)).toBeUndefined()
    await writeFile(join(sdk, 'Lib', 'vulkan-1.lib'), '')
    expect(windowsVulkanSdk(undefined, saved)).toBe(sdk)
    expect(windowsVulkanSdk(stale, saved)).toBe(sdk)
    saved.mockClear()
    expect(windowsVulkanSdk(sdk, saved)).toBe(sdk)
    expect(saved).not.toHaveBeenCalled()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
