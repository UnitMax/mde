import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const { usePrebuiltVoice } = require('../scripts/build-voice.cjs') as {
  usePrebuiltVoice(from: string, destination: string, platform?: NodeJS.Platform): void
}

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mde-prebuilt-voice-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const write = (name: string): void => {
  mkdirSync(join(root, 'from', name, '..'), { recursive: true })
  writeFileSync(join(root, 'from', name), 'helper')
}
const use = (platform: NodeJS.Platform): void => usePrebuiltVoice(join(root, 'from'), join(root, 'to'), platform)

it.each([['win32', 'voice.exe'], ['darwin', 'voice']] as const)('takes both voice helpers of an earlier build on %s', (platform, name) => {
  write(`cpu/${name}`)
  write(`gpu/${name}`)
  use(platform)
  expect(readdirSync(join(root, 'to')).map((mode) => [mode, readdirSync(join(root, 'to', mode))])).toEqual([['cpu', [name]], ['gpu', [name]]])
})

it('stops the build when one is missing, or something else is there', () => {
  expect(() => use('win32')).toThrow('must be exactly')
  write('cpu/voice.exe')
  expect(() => use('win32')).toThrow('must be exactly')
  write('gpu/voice.exe')
  write('gpu/other.dll')
  expect(() => use('win32')).toThrow('must be exactly')
  expect(existsSync(join(root, 'to'))).toBe(false)
})
