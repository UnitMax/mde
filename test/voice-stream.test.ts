import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { memoryDatabase } from './helpers/database'

const root = mkdtempSync(join(tmpdir(), 'voice-stream-'))

const { permission, destroyTray } = vi.hoisted(() => ({
  permission: vi.fn(async () => true),
  destroyTray: vi.fn(),
}))
vi.mock('../src/main/voice-tray', () => ({
  recordingTray: () => ({ destroy: destroyTray }),
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => root, getPath: () => root },
  dialog: {},
  systemPreferences: { askForMediaAccess: permission },
  powerMonitor: Object.assign(new EventEmitter(), { getSystemIdleState: vi.fn(() => 'active') }),
}))

// The fake worker answers the helper's protocol: two load lines, then
// requests of kind, sample count and float samples.
let streams = true
let requests: string[] = []
let capture: ReturnType<typeof fakeChild>

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as string | null,
    killed: false,
    kill() {
      if (child.exitCode !== null || child.killed) return
      child.killed = true
      child.stdout.end()
      queueMicrotask(() => child.emit('close', null))
    },
  })
  return child
}

function worker() {
  const child = fakeChild()
  let input = Buffer.alloc(0)
  let header = 2
  let fed = 0
  child.stdin.on('data', (chunk: Buffer) => {
    input = Buffer.concat([input, chunk])
    for (;;) {
      if (header) {
        const end = input.indexOf('\n')
        if (end < 0) return
        input = input.subarray(end + 1)
        if (--header === 0) child.stdout.write('CPU\n' + (streams ? 'stream' : 'offline') + '\n')
        continue
      }
      if (input.length < 8) return
      const kind = String.fromCharCode(input.readUInt32LE(0))
      const bytes = input.readUInt32LE(4) * 4
      if (input.length < 8 + bytes) return
      input = input.subarray(8 + bytes)
      requests.push(kind)
      fed += bytes
      if (kind === 'F') child.stdout.write('Phello\tworld\n')
      if (kind === 'E') child.stdout.write('Tstreamed ' + fed / 4 + '\n')
      if (kind === 'R') child.stdout.write('Toffline ' + bytes / 4 + '\n')
      if (kind !== 'F') fed = 0
    }
  })
  return child
}

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: (_file: string, [mode]: string[]) => {
    if (mode !== 'capture') return worker()
    capture = fakeChild()
    // Ending stdin stops the recorder, which then exits cleanly.
    capture.stdin.on('finish', () => {
      capture.exitCode = 0
      capture.stdout.end()
      capture.emit('close', 0)
    })
    return capture
  },
}))

const { voice } = await import('../src/main/voice')

const contents = Object.assign(new EventEmitter(), {
  isFocused: () => true, isDestroyed: () => false, send: vi.fn(),
})
const owner = contents as unknown as Electron.WebContents
const options = { device: '', backend: 'cpu', language: '', idle: '5' } as const
const audio = (seconds: number) => Buffer.alloc(Math.round(seconds * 16000) * 4)
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  expect(check()).toBe(true)
}

beforeEach(() => {
  mkdirSync(join(root, 'resources', 'voice', 'cpu'), { recursive: true })
  writeFileSync(join(root, 'resources', 'voice', 'cpu', process.platform === 'win32' ? 'voice.exe' : 'voice'), '')
  writeFileSync(join(root, 'model.gguf'), 'GGUF')
  const db = memoryDatabase()
  db.saveSetting('voice-model', join(root, 'model.gguf'))
  voice.configure(db)
  requests = []
  streams = true
})

afterEach(() => {
  voice.cancel()
  vi.useRealTimers()
  vi.clearAllMocks()
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

it('streams audio to a streaming model while recording and finishes the stream on stop', async () => {
  await voice.start(options, owner)
  capture.stdout.write(audio(0.5))
  await until(() => voice.level().committed === 'hello')
  expect(voice.level()).toMatchObject({ committed: 'hello', tentative: 'world' })
  // A pipe read can end inside a sample; the partial bytes wait for the rest.
  capture.stdout.write(audio(0.1).subarray(0, 6))
  capture.stdout.write(audio(0.1).subarray(6))
  await expect(voice.stop()).resolves.toEqual({ text: 'streamed ' + 0.6 * 16000, backend: 'CPU' })
  expect(requests).toContain('F')
  expect(requests.at(-1)).toBe('E')
  expect(requests).not.toContain('R')
})

it('transcribes the whole recording at once when the stream falls too far behind', async () => {
  await voice.start(options, owner)
  capture.stdout.write(audio(0.5))
  await until(() => requests.includes('F'))
  capture.stdout.write(audio(4))
  await expect(voice.stop()).resolves.toEqual({ text: 'offline ' + 4.5 * 16000, backend: 'CPU' })
  expect(requests.slice(-2)).toEqual(['X', 'R'])
})

it('keeps a model that cannot stream to one run after recording', async () => {
  streams = false
  await voice.start(options, owner)
  capture.stdout.write(audio(1))
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(voice.level()).toMatchObject({ committed: '', tentative: '' })
  await expect(voice.stop()).resolves.toEqual({ text: 'offline 16000', backend: 'CPU' })
  expect(requests).toEqual(['R'])
})

it('stops capturing immediately if the renderer crashes and accepts a new recording', async () => {
  await voice.start(options, owner)
  contents.emit('render-process-gone')
  expect(capture.killed).toBe(true)
  expect(destroyTray).toHaveBeenCalledOnce()
  expect(contents.listenerCount('did-start-loading')).toBe(0)
  expect(contents.send).not.toHaveBeenCalled()
  await voice.start(options, owner)
  expect(capture.killed).toBe(false)
})

it('cleans up at the deadline even without a renderer polling or stopping', async () => {
  vi.useFakeTimers()
  await voice.start(options, owner)
  vi.advanceTimersByTime(300_000)
  expect(capture.killed).toBe(true)
  expect(destroyTray).toHaveBeenCalledOnce()
  expect(contents.send).toHaveBeenCalledWith('voice:interrupted', expect.stringContaining('limit'))
  await voice.start(options, owner)
  expect(capture.killed).toBe(false)
})

it.each(['lock-screen', 'suspend'])('discards the recording on %s', async (event) => {
  const { powerMonitor } = await import('electron')
  await voice.start(options, owner)
  capture.stdout.write(audio(0.5))
  powerMonitor.emit(event)
  expect(capture.killed).toBe(true)
  expect(destroyTray).toHaveBeenCalledOnce()
  expect(contents.send).toHaveBeenCalledOnce()
  expect(powerMonitor.listenerCount('lock-screen')).toBe(0)
  expect(powerMonitor.listenerCount('suspend')).toBe(0)
  await expect(voice.stop()).rejects.toThrow('No active recording')
})

it.runIf(process.platform === 'linux')('discards audio when the desktop reports a locked session', async () => {
  const { powerMonitor } = await import('electron')
  vi.useFakeTimers()
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValueOnce('locked')
  await voice.start(options, owner)
  vi.advanceTimersByTime(1000)
  expect(capture.killed).toBe(true)
  expect(destroyTray).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('respects macOS microphone permission and allows retry after denial', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    writeFileSync(join(root, 'resources', 'voice', 'cpu', 'voice'), '')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    permission.mockResolvedValueOnce(false)
    await expect(voice.start(options, owner)).rejects.toThrow('microphone permissions')
    expect(permission).toHaveBeenCalledWith('microphone')
    expect(contents.listenerCount('render-process-gone')).toBe(0)
    await voice.start(options, owner)
    expect(capture.killed).toBe(false)
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})
