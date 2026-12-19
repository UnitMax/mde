export interface VoiceOptions {
  device: string
  backend: 'auto' | 'cpu' | 'gpu'
  language: string
  idle: '0' | '5' | '15'
}

export type VoiceGpuStatus =
  | { status: 'cpu-only' | 'missing' }
  | { status: 'available' | 'unavailable' | 'unknown'; api: 'Vulkan' | 'Metal' }

export interface VoiceApi {
  gpuStatus(): Promise<VoiceGpuStatus>
  model(action: 'current' | 'import' | 'forget'): Promise<string>
  devices(): Promise<string[]>
  start(options: VoiceOptions): Promise<void>
  level(): Promise<number>
  stop(): Promise<{ text: string; backend: string }>
  cancel(): Promise<void>
}
