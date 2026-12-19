import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkVoiceModel, verifyImport } from '../src/main/voice'
import { assertIpcPayload } from '../src/main/ipc-validation'
import { IpcChannels } from '../src/shared/ipc'

describe('local model import', () => {
  it('checks the file type, format and known model digest before loading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'speech-'))
    try {
      const file = join(dir, 'custom.gguf')
      await writeFile(file, 'GGUF')
      await expect(checkVoiceModel(file)).resolves.toBeUndefined()
      await writeFile(file, 'lmgg')
      await expect(checkVoiceModel(file)).rejects.toThrow()
      const whisper = join(dir, 'ggml-small.bin')
      await writeFile(whisper, 'lmgg')
      await expect(verifyImport(whisper)).rejects.toThrow(/checksum/)
      await expect(checkVoiceModel('local.bin')).rejects.toThrow()
      await expect(checkVoiceModel(file + '\nmodel.gguf')).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never accepts a renderer-supplied path, executable, or additional protocol line', () => {
    const options = { device: '', backend: 'auto', language: '', idle: '5' }
    for (const patch of [{ device: 'input\nextra' }, { language: 'en\n' }, { backend: 'cuda' }, { path: '/model' }, { idle: '-1' }]) {
      expect(() => assertIpcPayload(IpcChannels.voiceStart, { ...options, ...patch })).toThrow()
    }
    expect(() => assertIpcPayload(IpcChannels.voiceModel, '/model')).toThrow()
  })
})

it('keeps the native helper on the same recording limit as the app', async () => {
  const { readFile } = await import('node:fs/promises')
  const { maxRecordingSeconds } = await import('../src/shared/voice')
  expect(await readFile('native/voice/main.cpp', 'utf8')).toContain(`samples > 16000 * ${maxRecordingSeconds} `)
})
