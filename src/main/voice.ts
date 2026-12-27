import { recordingTray } from './voice-tray'
import { IpcEvents } from '@shared/ipc'
import { app, dialog, powerMonitor, systemPreferences, type WebContents } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, promises as fs } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { maxRecordingSeconds, type VoiceGpuStatus, type VoiceOptions } from '@shared/voice'
import type { Database } from './store/database'

const helper = (gpu = false): string => join(
  app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
  'voice', gpu ? 'gpu' : 'cpu', process.platform === 'win32' ? 'voice.exe' : 'voice',
)
/** The path of the chosen model. */
const SETTING = 'voice-model'
let settings: Database | undefined
const micError = 'Cannot record. Check microphone permissions and the selected input.'
const modelError = 'Cannot load this model. Import a compatible local GGUF or Whisper BIN file.'
const maxBytes = maxRecordingSeconds * 16000 * 4

export async function checkVoiceModel(path: string): Promise<void> {
  if (!isAbsolute(path) || /[\r\n\0]/.test(path)) throw new Error(modelError)
  const extension = extname(path).toLowerCase()
  if (!['.gguf', '.bin'].includes(extension) || !(await fs.stat(path)).isFile()) throw new Error(modelError)
  const file = await fs.open(path, 'r')
  try {
    const header = Buffer.alloc(4)
    await file.read(header)
    if (header.toString() !== (extension === '.gguf' ? 'GGUF' : 'lmgg')) throw new Error(modelError)
  } finally {
    await file.close()
  }
}

// Pinned LFS object IDs of the suggested files. Other filenames are allowed
// for private conversions and still have to load in the speech engine.
const checksums = new Map([
  ['parakeet-unified-en-0.6b-q8_0.gguf', '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795'],
  ['qwen3-asr-0.6b-q8_0.gguf', 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8'],
  ['ggml-large-v3-turbo.bin', '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69'],
  ['ggml-small.bin', '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'],
])

export async function verifyImport(path: string): Promise<void> {
  await checkVoiceModel(path)
  const expected = checksums.get(basename(path).toLowerCase())
  if (expected) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('hex') !== expected) throw new Error('Model checksum mismatch.')
  }
  // An empty request stream checks the model without opening the microphone.
  const worker = launch('cpu')
  worker.stdout.resume()
  const timer = setTimeout(() => worker.kill(), 90_000)
  const code = await new Promise<number | null>((resolve) => {
    worker.once('close', resolve)
    worker.stdin.end(path + '\n\n')
  })
  clearTimeout(timer)
  if (code !== 0) throw new Error(modelError)
}

function selected(): string {
  const path = settings?.setting(SETTING)
  return typeof path === 'string' ? path : ''
}

function launch(mode: 'cpu' | 'gpu' | 'capture') {
  const child = spawn(helper(mode === 'gpu'), [mode], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  // Both spawn failure and a broken pipe surface through close / EOF.
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  return child
}

const second = 16000 * 4
const failed = 'Transcription failed. Check the language and model or try a shorter recording.'

class Inference {
  private child
  private lines
  private loading?: Promise<{ backend: string; streams: boolean }>
  private queue: Promise<unknown> = Promise.resolve()
  private timer?: NodeJS.Timeout

  constructor(readonly mode: 'gpu' | 'cpu', readonly path: string, readonly language: string, readonly automatic: boolean) {
    this.child = launch(mode)
    this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]()
    this.child.stdin.write(path + '\n' + language + '\n')
  }

  close(): void {
    clearTimeout(this.timer)
    this.child.kill()
  }

  // The helper names its backend and whether it can stream once the model is loaded.
  ready() {
    this.loading ??= (async () => {
      const backend = (await this.lines.next()).value ?? ''
      const streams = (await this.lines.next()).value === 'stream'
      if (!backend) throw new Error(this.mode === 'cpu' ? modelError : 'GPU unavailable or incompatible model. Try Automatic.')
      return { backend, streams }
    })()
    return this.loading
  }

  // Requests are answered in order, so each waits for the one before it.
  request(kind: 'R' | 'F' | 'E' | 'X', pcm: Buffer = Buffer.alloc(0)): Promise<string> {
    const next = this.queue.then(async () => {
      await this.ready()
      const header = Buffer.alloc(8)
      header.writeUInt32LE(kind.charCodeAt(0))
      header.writeUInt32LE(pcm.length / 4, 4)
      this.child.stdin.write(header)
      this.child.stdin.write(pcm)
      if (kind === 'X') return ''
      const result = await this.lines.next()
      if (result.done) throw new Error(failed)
      return result.value
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  // Keep the model loaded while a recording or transcription needs it.
  hold(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.close(), (maxRecordingSeconds + 60) * 1000)
  }

  release(idle: VoiceOptions['idle']): void {
    clearTimeout(this.timer)
    if (idle === '0') this.close()
    else this.timer = setTimeout(() => this.close(), Number(idle) * 60_000)
  }

  async run(pcm: Buffer, idle: VoiceOptions['idle']) {
    this.hold()
    const { backend } = await this.ready()
    const reply = await this.request('R', pcm)
    if (reply[0] !== 'T') throw new Error(failed)
    this.release(idle)
    return { text: reply.slice(1).trim(), backend }
  }

  get alive(): boolean {
    return !this.child.killed && this.child.exitCode === null && this.child.signalCode === null
  }
}

class Recording {
  readonly chunks: Buffer[] = []
  bytes = 0
  peak = 0
  stopping = false
  child?: ReturnType<typeof launch>
  timeout?: NodeJS.Timeout
  lockCheck?: NodeJS.Timeout
  tray?: ReturnType<typeof recordingTray>
  readonly locked = () => interrupt(this, 'Recording discarded when the computer locked or went to sleep.')
  path = ''
  // Live preview: audio not yet sent to a streaming model, and its latest text.
  unsent: Buffer[] = []
  unsentBytes = 0
  stream?: Inference
  streaming?: Promise<void>
  preview = { committed: '', tentative: '' }
  // Whether the loaded model streams on this backend; unknown until it has loaded.
  streams: boolean | null = null
  // A backend whose model failed to load for the preview is not retried on stop.
  failed?: 'cpu' | 'gpu'

  constructor(readonly options: VoiceOptions, readonly owner: WebContents) {}

  append(chunk: Buffer): void {
    this.bytes += chunk.length
    if (this.bytes > maxBytes) {
      interrupt(this, 'Recording reached the five-minute limit.')
      return
    }
    this.chunks.push(chunk)
    this.unsent.push(chunk)
    this.unsentBytes += chunk.length
    for (let i = 0; i + 4 <= chunk.length; i += 4) {
      this.peak = Math.max(this.peak, Math.abs(chunk.readFloatLE(i)))
    }
  }

  // Whole samples that have not reached the streaming model yet. A pipe read
  // can end inside a sample, so the partial bytes wait for the next one.
  takeUnsent(): Buffer {
    const all = Buffer.concat(this.unsent, this.unsentBytes)
    const whole = all.length - all.length % 4
    this.unsent = whole < all.length ? [all.subarray(whole)] : []
    this.unsentBytes = all.length - whole
    return all.subarray(0, whole)
  }
}

let active: Recording | undefined
let engine: Inference | undefined

function detach(job: Recording): void {
  active = undefined
  clearTimeout(job.timeout)
  clearInterval(job.lockCheck)
  job.tray?.destroy()
  job.tray = undefined
  job.owner.removeListener('destroyed', cancel)
  job.owner.removeListener('did-start-loading', cancel)
  job.owner.removeListener('render-process-gone', cancel)
  powerMonitor.removeListener('lock-screen', job.locked)
  powerMonitor.removeListener('suspend', job.locked)
  job.chunks.length = 0
  job.unsent.length = 0
  job.preview = { committed: '', tentative: '' }
}

function interrupt(job: Recording, reason: string): void {
  if (active !== job) return
  cancel()
  if (!job.owner.isDestroyed()) job.owner.send(IpcEvents.voiceInterrupted, reason)
}

function cancel(): void {
  if (active) {
    const job = active
    detach(job)
    job.child?.kill()
  }
  engine?.close()
  engine = undefined
}

function modesFor(job: Recording): ('cpu' | 'gpu')[] {
  const { backend, language } = job.options
  const reuseCpu = engine?.automatic && engine.alive && engine.mode === 'cpu' && engine.path === job.path && engine.language === language
  const modes: ('cpu' | 'gpu')[] = backend !== 'auto' ? [backend] : reuseCpu ? ['cpu'] : ['gpu', 'cpu']
  return modes.filter((mode) => mode === 'cpu' || backend !== 'auto' || existsSync(helper(true)))
}

function engineFor(job: Recording, mode: 'cpu' | 'gpu'): Inference {
  const { backend, language } = job.options
  if (!engine?.alive || engine.mode !== mode || engine.path !== job.path || engine.language !== language) {
    engine?.close()
    engine = new Inference(mode, job.path, language, backend === 'auto')
  }
  return engine
}

// Load the model while the person speaks. A model that can stream on this
// backend gets the audio as it arrives and returns text for the live preview.
async function preview(job: Recording): Promise<void> {
  const mode = modesFor(job)[0]
  if (!mode) return void (job.streams = false)
  const model = engineFor(job, mode)
  model.hold()
  const ready = await model.ready().catch(() => {
    job.failed = mode
  })
  job.streams = !!ready?.streams
  if (!ready?.streams) return
  while (active === job && !job.stopping && model.alive) {
    if (job.unsentBytes < second / 4) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      continue
    }
    job.stream = model
    const reply = await model.request('F', job.takeUnsent())
    if (reply[0] !== 'P') return void (job.stream = undefined)
    const [committed = '', tentative = ''] = reply.slice(1).split('\t')
    job.preview = { committed, tentative }
  }
}

// Finish the stream with the remaining audio, unless the model fell too far
// behind or failed; then the whole recording is transcribed at once instead.
async function finishStream(job: Recording): Promise<{ text: string; backend: string } | undefined> {
  await job.streaming
  const model = job.stream
  if (!model?.alive || model !== engine) return
  if (job.unsentBytes > 3 * second) {
    void model.request('X').catch(() => undefined)
    return
  }
  try {
    const reply = await model.request('E', job.takeUnsent())
    if (reply[0] !== 'T') return
    model.release(job.options.idle)
    return { text: reply.slice(1).trim(), backend: (await model.ready()).backend }
  } catch {
    return
  }
}

export const voice = {
  /** Called once from main/index.ts with the open database. */
  configure(db: Database): void {
    settings = db
  },
  cancel,
  async model(action: 'current' | 'import' | 'forget') {
    if (action === 'forget') {
      cancel()
      settings?.saveSetting(SETTING, undefined)
      return ''
    }
    if (action === 'import') {
      const result = await dialog.showOpenDialog({
        title: 'Choose a trusted local speech model',
        filters: [{ name: 'Speech model', extensions: ['gguf', 'bin'] }],
        properties: ['openFile'],
      })
      if (!result.canceled) {
        const path = result.filePaths[0]!
        await verifyImport(path)
        cancel()
        settings?.saveSetting(SETTING, path)
      }
    }
    return basename(selected())
  },

  async gpuStatus(): Promise<VoiceGpuStatus> {
    if (!existsSync(helper())) return { status: 'missing' }
    if (!existsSync(helper(true))) return { status: 'cpu-only' }
    const api = process.platform === 'darwin' ? 'Metal' : 'Vulkan'
    try {
      const { stdout } = await promisify(execFile)(helper(true), ['probe'], { timeout: 8000, windowsHide: true })
      const status = stdout.trim()
      if (status === 'available' || status === 'unavailable') return { api, status }
    } catch {
      // Driver initialization or loading the system runtime can fail before the helper responds.
    }
    return { api, status: 'unknown' }
  },

  async devices() {
    const { stdout } = await promisify(execFile)(helper(), ['devices'], { timeout: 10000, windowsHide: true })
    return stdout.split(/\r?\n/).filter(Boolean)
  },

  async start(options: VoiceOptions, owner: WebContents) {
    if (active || !owner.isFocused()) throw new Error('Focus MDE and finish any current recording first.')
    if (!existsSync(helper())) throw new Error('Voice helper missing. Run node scripts/build-voice.cjs and retry.')
    const job = new Recording(options, owner)
    active = job
    owner.once('destroyed', cancel)
    owner.once('did-start-loading', cancel)
    owner.once('render-process-gone', cancel)
    powerMonitor.once('lock-screen', job.locked)
    powerMonitor.once('suspend', job.locked)
    // Electron emits lock-screen on Windows and macOS. Some Linux desktops
    // instead expose the lock through Chromium's idle-state API.
    if (process.platform === 'linux') {
      job.lockCheck = setInterval(() => {
        if (powerMonitor.getSystemIdleState(1) === 'locked') job.locked()
      }, 1000)
    }
    try {
      job.path = selected()
      if (!job.path) throw new Error('Import a model in Settings → Voice first.')
      await checkVoiceModel(job.path).catch(() => { throw new Error(modelError) })
      if (active !== job) throw new Error('Recording cancelled.')
      if (process.platform === 'darwin' && !await systemPreferences.askForMediaAccess('microphone')) throw new Error(micError)
      if (active !== job) throw new Error('Recording cancelled.')
      job.tray = recordingTray(owner, () => interrupt(job, 'Recording discarded.'))
      const child = job.child = launch('capture')
      child.stdin.write(options.device + '\n')
      child.stdout.on('data', (chunk: Buffer) => {
        if (active === job) job.append(chunk)
      })
      child.once('close', () => {
        if (!job.stopping) interrupt(job, micError)
      })
      // Independent of the renderer's normal stop timer, including when its event loop stalls.
      job.timeout = setTimeout(() => interrupt(job, 'Recording reached the five-minute limit.'), maxRecordingSeconds * 1000)
      job.streaming = preview(job).catch(() => { job.stream = undefined })
    } catch (error) {
      if (active === job) cancel()
      throw error
    }
  },

  level() {
    const child = active?.child
    if (!active || !child || child.exitCode !== null || child.killed || child.signalCode !== null) throw new Error(micError)
    const level = active.peak
    active.peak = 0
    return { level, streams: active.streams, ...active.preview }
  },

  async stop() {
    const job = active
    if (!job?.child || job.stopping) throw new Error('No active recording.')
    job.stopping = true
    clearTimeout(job.timeout)
    try {
      // Drain the final audio callback before assembling the utterance.
      const recorder = job.child
      if (recorder.exitCode === null && recorder.signalCode === null && !recorder.killed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => recorder.kill(), 1000)
          recorder.once('close', () => {
            clearTimeout(timer)
            resolve()
          })
          recorder.stdin.end()
        })
      }
      if (active !== job || recorder.exitCode !== 0) throw new Error(micError)
      job.tray?.destroy()
      job.tray = undefined
      if (job.bytes < 6400 || job.bytes > maxBytes) throw new Error(`Record between 0.1 and ${maxRecordingSeconds} seconds of audio.`)
      const streamed = await finishStream(job)
      if (active !== job) throw new Error('Cancelled.')
      if (streamed) return streamed
      const pcm = Buffer.concat(job.chunks, job.bytes - job.bytes % 4)
      job.chunks.length = 0
      const { backend, idle } = job.options
      const modes = modesFor(job)
      for (const mode of modes) {
        if (mode === job.failed && mode !== modes.at(-1)) continue
        const model = engineFor(job, mode)
        try {
          const result = await model.run(pcm, idle)
          if (active !== job) throw new Error('Cancelled.')
          return result
        } catch (error) {
          if (active !== job) throw error
          model.close()
          if (mode === 'cpu' || backend !== 'auto') throw error
        }
      }
      throw new Error(modelError)
    } catch (error) {
      // A failed stop must not leave a partial stream in a warm worker.
      if (active === job) cancel()
      throw error
    } finally {
      if (active === job) detach(job)
    }
  },
}
