import type { MessageBoxOptions } from 'electron'
import type { SandboxManager } from './manager'

type Ask = (options: MessageBoxOptions) => Promise<number>

export async function confirmSandboxQuit(manager: Pick<SandboxManager, 'quitCandidates' | 'stopForQuit'>, ask: Ask): Promise<boolean> {
  const quitAnyway = async (message: string) => await ask({
    type: 'warning',
    message,
    detail: 'Some sandboxes may keep running after MDE closes.',
    buttons: ['Cancel', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
  }) === 1

  const candidates = await manager.quitCandidates().catch(() => null)
  if (!candidates) return quitAnyway('MDE couldn’t check your sandboxes.')
  const { running, unknown } = candidates
  if (!running.length && !unknown.length) return true

  const response = await ask({
    type: 'warning',
    message: unknown.length ? 'Some sandboxes may still be running'
      : running.length === 1 ? '1 sandbox is still running' : `${running.length} sandboxes are still running`,
    detail: (unknown.length ? 'Docker couldn’t confirm the status of every sandbox. ' : '') +
      'Sandboxes can keep working and changing files after MDE closes. Stopping them preserves their files.',
    buttons: ['Stop all and quit', unknown.length ? 'Quit without stopping' : 'Keep running and quit', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  })
  if (response !== 0) return response === 1
  if (await manager.stopForQuit()) return true
  return quitAnyway('MDE couldn’t stop all sandboxes.')
}
