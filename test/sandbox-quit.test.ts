import { expect, it, vi } from 'vitest'
import { confirmSandboxQuit } from '../src/main/sandbox/quit'

function manager(running = ['one'], unknown: string[] = []) {
  return {
    quitCandidates: vi.fn(async () => ({ running, unknown })),
    stopForQuit: vi.fn(async () => true),
  }
}

it('quits quietly when all sandboxes are stopped', async () => {
  const ask = vi.fn()
  expect(await confirmSandboxQuit(manager([]), ask)).toBe(true)
  expect(ask).not.toHaveBeenCalled()
})

it.each([0, 1, 2])('handles quit dialog button %i before teardown', async (response) => {
  const sandboxes = manager(['one', 'two'])
  const ask = vi.fn(async () => response)
  expect(await confirmSandboxQuit(sandboxes, ask)).toBe(response !== 2)
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({
    message: '2 sandboxes are still running', defaultId: 0, cancelId: 2,
    buttons: ['Stop all and quit', 'Keep running and quit', 'Cancel'],
  }))
  expect(sandboxes.stopForQuit).toHaveBeenCalledTimes(response === 0 ? 1 : 0)
})

it.each([0, 1])('requires an explicit choice after a failed stop (%i)', async (response) => {
  const sandboxes = manager([], ['unknown'])
  sandboxes.stopForQuit.mockResolvedValue(false)
  const ask = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(response)
  expect(await confirmSandboxQuit(sandboxes, ask)).toBe(response === 1)
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ defaultId: 0, cancelId: 0 }))
})

it('allows cancelling quit if the sandbox inventory cannot be read', async () => {
  const sandboxes = manager()
  sandboxes.quitCandidates.mockRejectedValue(new Error('unavailable'))
  expect(await confirmSandboxQuit(sandboxes, async () => 0)).toBe(false)
  expect(sandboxes.stopForQuit).not.toHaveBeenCalled()
})
