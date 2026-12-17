// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxState, SandboxSummary } from '@shared/sandbox'
import { refreshSandboxStatus, useSandboxStatus, watchSandboxStatus } from '../src/renderer/store/sandbox-status'

const running = { sandboxId: 'one', status: 'running', containers: 'running', questions: 0 } as SandboxSummary
const list = vi.fn<() => Promise<SandboxSummary[]>>()
const off = vi.fn()
let changed: (state: SandboxState) => void
const current = () => useSandboxStatus.getState().summaries?.[0]
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  list.mockReset().mockResolvedValue([running])
  off.mockClear()
  vi.stubGlobal('api', { sandbox: {
    list,
    onChanged(listener: typeof changed) {
      changed = listener
      return off
    },
  } })
  stop = watchSandboxStatus('sidebar')
})

afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shares a ten-second poll, switching to five only while the overview is open', async () => {
  const removeRow = watchSandboxStatus('sidebar')
  await tick(9999)
  expect(list).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(list).toHaveBeenCalledTimes(2)
  const close = watchSandboxStatus('overview')
  await tick(10000)
  expect(list).toHaveBeenCalledTimes(5)
  close()
  removeRow()
  await tick(9999)
  expect(list).toHaveBeenCalledTimes(5)
  await tick(1)
  expect(list).toHaveBeenCalledTimes(6)
  stop()
  stop = () => {}
  window.dispatchEvent(new Event('focus'))
  await tick(20000)
  expect(list).toHaveBeenCalledTimes(6)
  expect(off).toHaveBeenCalledOnce()
})

it('reconciles external stops, failed reads, recovery on focus and deletion', async () => {
  await tick()
  list.mockResolvedValueOnce([{ ...running, containers: 'stopped' }]).mockRejectedValueOnce(new Error('offline'))
  await tick(10000)
  expect(current()?.containers).toBe('stopped')
  await tick(10000)
  expect(current()?.containers).toBe('unknown')
  window.dispatchEvent(new Event('focus'))
  await tick()
  expect(current()?.containers).toBe('running')
  expect(useSandboxStatus.getState().error).toBeNull()
  list.mockResolvedValueOnce([])
  await tick(10000)
  expect(current()).toBeUndefined()
})

it('keeps live questions during a slow read without inferring container state or overlapping polls', async () => {
  await tick()
  let finish!: (value: SandboxSummary[]) => void
  list.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await tick(30000)
  expect(list).toHaveBeenCalledTimes(2)
  changed({ sandboxId: 'one', status: 'running', questions: [{}] } as SandboxState)
  expect(current()?.questions).toBe(1)
  finish([{ ...running, containers: 'partly' }])
  await tick()
  expect(current()).toMatchObject({ containers: 'partly', questions: 1 })
  changed({ sandboxId: 'one', status: 'stopped', questions: [] } as unknown as SandboxState)
  expect(current()?.containers).toBe('partly')
  expect(list).toHaveBeenCalledTimes(3)
  refreshSandboxStatus()
  refreshSandboxStatus()
  await tick()
  expect(list).toHaveBeenCalledTimes(4)
})
