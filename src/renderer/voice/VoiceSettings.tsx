import { useEffect, useState } from 'react'
import { Mic } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SwitchRow } from '@/components/ui/switch'
import type { VoiceGpuStatus, VoiceOptions } from '@shared/voice'
import { SettingRow, SettingsGroup, SettingsPage, useSettingVisible } from '@/components/settings/settings-ui'
import { cancel, preferences, state } from './dictation'

const models = [
  ['Parakeet Unified English Q8_0 · NVIDIA Open Model License', 'handy-computer/parakeet-unified-en-0.6b-gguf'],
  ['Whisper Small / Turbo · MIT', 'ggerganov/whisper.cpp'],
  ['Qwen3 ASR Q8_0 · Apache 2.0', 'handy-computer/Qwen3-ASR-0.6B-gguf'],
]

function choice(title: string, value: string, entries: Record<string, string>, change: (key: string) => void) {
  return <select aria-label={title} className="h-8 max-w-52 rounded border border-line-strong bg-elevated px-2 text-xs text-fg" value={value} onChange={(event) => change(event.target.value)}>
    {Object.entries(entries).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
  </select>
}

const hardwareKeywords = 'gpu cpu vulkan metal support availability automatic fallback last used'

function hardwareDescription(gpu: VoiceGpuStatus | null | undefined, mode: VoiceOptions['backend']): string {
  if (gpu === null) return 'Could not check GPU support.'
  if (!gpu) return 'Checking GPU support…'
  if (gpu.status === 'missing') return 'The voice helper is missing. Dictation is unavailable.'
  const support = !('api' in gpu) ? 'CPU-only build.'
    : gpu.status === 'available' ? gpu.api + ' included. Compatible GPU detected.'
    : gpu.status === 'unavailable' ? gpu.api + ' included. No compatible GPU detected.'
    : gpu.api + ' included. GPU availability could not be verified.'
  if (mode === 'cpu') return support + ' CPU selected.'
  const unavailable = gpu.status === 'cpu-only' || gpu.status === 'unavailable'
  if (mode === 'gpu') return support + (unavailable ? ' Choose Automatic or CPU to dictate.' : ' GPU only, without CPU fallback.')
  return support + (unavailable ? ' Automatic will use CPU.' : ' Automatic prefers GPU and falls back to CPU if needed.')
}

export function VoiceSettings({ searching }: { searching: boolean }) {
  const options = preferences()
  const update = preferences.setState
  const backend = state((s) => s.backend)
  const showHardware = useSettingVisible(['Hardware acceleration', hardwareKeywords])
  const [gpu, setGpu] = useState<VoiceGpuStatus | null>()
  useEffect(() => {
    if (!showHardware) return
    let disposed = false
    void window.api.voice.gpuStatus().then((result) => {
      if (!disposed) setGpu(result)
    }).catch(() => {
      if (!disposed) setGpu(null)
    })
    return () => { disposed = true }
  }, [showHardware])
  const [model, setModel] = useState('')
  const [devices, setDevices] = useState<string[]>([])
  const [deviceError, setDeviceError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void window.api.voice.model('current').then(setModel).catch(() => undefined)
  }, [])
  async function findInputs() {
    try {
      const inputs = await window.api.voice.devices()
      setDevices(inputs)
      setDeviceError(inputs.length ? '' : 'No microphones found.')
    } catch {
      setDeviceError('Could not list inputs. Check the voice helper and microphone permissions.')
    }
  }

  async function select(action: 'import' | 'forget') {
    setBusy(true)
    setError('')
    try {
      if (state.getState().target) cancel()
      setModel(await window.api.voice.model(action))
    } catch (reason) {
      setError(String(reason).includes('checksum mismatch') ? 'Checksum mismatch. Check the source of the model file.' :
        'Could not load the model. Check the voice helper and choose a compatible GGUF or Whisper BIN file.')
    } finally {
      setBusy(false)
    }
  }

  return <SettingsPage title="Voice" searching={searching} icon={<Mic className="size-4" />} description="Dictate into an Inbox message or review text before pasting into a terminal.">
    <SettingsGroup title="Local dictation">
      <SwitchRow label="Voice dictation" testId="voice-enabled" checked={options.enabled} keywords="speech to text microphone"
        description="Recording continues in the background, even when minimized, for up to five minutes. Audio stays in memory. Press Escape in MDE to discard."
        onClick={() => {
          if (options.enabled) cancel()
          update({ enabled: !options.enabled })
        }} />
      <SettingRow title="Speech model" stacked keywords="import local file gguf bin parakeet whisper qwen" testId="voice-model"
        description="Choose a trusted .gguf or Whisper .bin file. Keep it in place. These links open model pages in your browser."
        control={<div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void select('import')}>{busy ? 'Checking model…' : 'Import local file'}</Button>
            <span className="truncate" title={model}>{model || 'No model selected'}</span>
            {model && !busy && <Button variant="ghost" size="sm" onClick={() => void select('forget')}>Forget</Button>}
          </div>
          {error && <p role="alert" className="text-danger">{error}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {models.map(([name, path]) => <a key={path} className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" href={'https://huggingface.co/' + path + '/tree/main'}>{name}</a>)}
          </div>
        </div>} />
      <SettingRow title="Hardware acceleration" keywords={hardwareKeywords} description={<span role="status">
        {hardwareDescription(gpu, options.backend)}{backend && ' Last used ' + backend + '.'}
      </span>}
        control={choice('Hardware acceleration', options.backend, { auto: 'Automatic', cpu: 'CPU', gpu: 'GPU' }, (key) => update({ backend: key as typeof options.backend }))} />
      <SettingRow title="Unload idle model" keywords="memory timeout vram" control={choice('Unload idle model', options.idle, { '0': 'Immediately', '5': 'After 5 minutes', '15': 'After 15 minutes' }, (key) => update({ idle: key as typeof options.idle }))} />
    </SettingsGroup>
    <SettingsGroup title="Recording">
      <SettingRow title="Microphone" keywords="audio device input" stacked description={deviceError} control={<div className="flex items-center gap-2">
        {choice('Microphone', options.device, { '': 'System default', ...Object.fromEntries([...devices, options.device].filter(Boolean).map((d) => [d, d])) }, (device) => update({ device }))}
        <Button size="sm" variant="secondary" onClick={() => void findInputs()}>Find inputs</Button>
      </div>} />
      <SettingRow title="Speech language" description="Use automatic detection unless your model supports a language hint."
        control={choice('Speech language', options.language, { '': 'Automatic', en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', zh: 'Chinese', ja: 'Japanese' }, (language) => update({ language }))} />
      <SettingRow title="Dictation shortcut" keywords="hotkey keyboard" control={choice('Dictation shortcut', options.shortcut, { M: 'Ctrl+Shift+M', D: 'Ctrl+Shift+D' }, (key) => update({ shortcut: key === 'M' ? 'M' : 'D' }))} />
      <SwitchRow label="Hold to record" description="Release the shortcut to transcribe. Otherwise press it again to stop." keywords="toggle push to talk" testId="voice-hold" checked={options.hold} onClick={() => update({ hold: !options.hold })} />
    </SettingsGroup>
  </SettingsPage>
}
