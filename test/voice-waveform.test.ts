import { expect, it } from 'vitest'
import { createWaveformMeter } from '../src/renderer/voice/waveform'

it('keeps quiet background noise flat and gives soft speech visible peaks', () => {
  const meter = createWaveformMeter()
  for (let i = 0; i < 40; i++) expect(meter(0.003)).toBe(0)
  expect(meter(0.01)).toBeGreaterThan(0.4)
  expect(meter(0.02)).toBeGreaterThan(0.7)
})

it('adapts to microphone volume and recovers when the speaker gets quieter', () => {
  const meter = createWaveformMeter()
  for (let i = 0; i < 30; i++) meter(0.5)
  expect(meter(0.5)).toBeCloseTo(0.9)
  for (let i = 0; i < 5; i++) meter(0.03)
  expect(meter(0.03)).toBeLessThan(0.3)
  for (let i = 0; i < 30; i++) meter(0.03)
  expect(meter(0.03)).toBeCloseTo(0.9)
})

it('responds immediately to a loud click without losing the next words', () => {
  const meter = createWaveformMeter()
  for (let i = 0; i < 30; i++) meter(0.03)
  expect(meter(1)).toBe(1)
  expect(meter(0.03)).toBeGreaterThan(0.85)
})

it('decays smoothly to below the visible minimum during a pause', () => {
  const meter = createWaveformMeter()
  const peak = meter(0.1)
  expect(meter(0)).toBeCloseTo(peak / 2)
  meter(0)
  meter(0)
  expect(meter(0)).toBeLessThan(0.1)
})
