// Longest recording; the native helper enforces the same bound (native/voice/main.cpp).
export const maxRecordingSeconds = 300

export interface VoiceOptions {
  device: string
  backend: 'auto' | 'cpu' | 'gpu'
  language: string
  idle: '0' | '5' | '15'
}

export type VoiceGpuStatus =
  | { status: 'cpu-only' | 'missing' }
  | { status: 'available' | 'unavailable' | 'unknown'; api: 'Vulkan' | 'Metal' }

// Microphone peak since the last poll and the live preview, when the model streams.
export interface VoiceLevel {
  level: number
  /** Whether the model shows words while recording; null until it has loaded. */
  streams: boolean | null
  committed: string
  tentative: string
}

export interface VoiceApi {
  onInterrupted(listener: (reason: string) => void): () => void
  gpuStatus(): Promise<VoiceGpuStatus>
  model(action: 'current' | 'import' | 'forget'): Promise<string>
  devices(): Promise<string[]>
  start(options: VoiceOptions): Promise<void>
  level(): Promise<VoiceLevel>
  stop(): Promise<{ text: string; backend: string }>
  cancel(): Promise<void>
}
