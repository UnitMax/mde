// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxDiskUsage, SandboxExportResult, SandboxSummary } from '@shared/sandbox'
import { SandboxBringBackDialog, useSandboxBringBack } from '../src/renderer/components/inbox/SandboxBringBack'
import { SandboxOverviewDialog } from '../src/renderer/components/inbox/SandboxOverview'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useSandboxOverview } from '../src/renderer/store/sandbox-overview'
import { useWorkspace } from '../src/renderer/store/workspace'

const summary: SandboxSummary = {
  sandboxId: 'sbx0123456789ab', branch: 'mde/sandbox-01234567', base: 'main', folderId: 'fld_app',
  stack: 'base', createdAt: 1, host: 'This computer', status: 'stopped', containers: 'stopped',
  questions: 0, uploaded: 0, allow: [], directModel: false, threadIds: [],
}
const diskUsage = vi.fn(async (): Promise<SandboxDiskUsage> => ({
  workspace: 1_500_000_000, home: 400_000_000, settings: 0, containers: 100_000_000,
}))
const remove = vi.fn(async (): Promise<string[]> => [])
const exportChanges = vi.fn(async (): Promise<SandboxExportResult> => ({ status: 'done' as const, branch: summary.branch, commit: 'a'.repeat(40) }))
const updateModels = vi.fn(async () => undefined)
const setDirectModel = vi.fn(async (_req: { sandboxId: string; on: boolean }) => undefined)
const button = (name: string) => document.querySelector<HTMLButtonElement>(`[data-testid="sandbox-overview-${name}"]`)!
const click = (name: string) => act(async () => button(name).click())
const confirmation = () => document.querySelector('[role="alertdialog"]')
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  vi.stubGlobal('api', { sandbox: {
    settings: async () => ({ recipes: [] }),
    list: async () => [summary],
    state: async () => ({ ...summary, questions: [], events: [] }),
    onChanged: () => () => undefined,
    diskUsage,
    exportChanges,
    remove,
    updateModels,
    setDirectModel,
  } })
  useWorkspace.setState({ inboxThreads: [] })
  useInboxChat.setState({ folders: [{
    id: summary.folderId, name: 'App', target: { kind: 'native' }, directory: '/home/me/app', createdAt: 1, lastUsedAt: 1,
  }] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(Fragment, null, createElement(SandboxOverviewDialog), createElement(SandboxBringBackDialog))))
  // The toolbar's menu opens it this way.
  await act(async () => useSandboxOverview.getState().show())
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useSandboxOverview.getState().close()
  useSandboxBringBack.setState({ pending: null })
  vi.unstubAllGlobals()
})

it('offers export and reuse with no Inbox threads and requires a separate confirmation after export', async () => {
  expect(button('new-thread')).toBeTruthy()
  expect(button('export')).toBeTruthy()
  await click('delete')
  expect(confirmation()?.textContent).toContain(summary.branch)
  expect(confirmation()?.textContent).toContain('permanently deletes')
  expect(confirmation()?.textContent).toContain('work you haven’t brought back will be lost')
  await click('delete-export')
  expect(exportChanges).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId })
  expect(remove).not.toHaveBeenCalled()
  expect(confirmation()).toBeNull()
  await click('delete')
  await click('delete-confirm')
  expect(remove).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId })
})

it('blocks deletion during export and keeps the sandbox when export fails', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof exportChanges>>>()
  exportChanges.mockReturnValueOnce(pending.promise)
  await click('delete')
  await click('delete-export')
  expect(button('delete-confirm').disabled).toBe(true)
  await act(async () => pending.reject(new Error('Could not export')))
  expect(confirmation()?.querySelector('[role="alert"]')?.textContent).toBe('Could not export')
  expect(button('delete-export').disabled).toBe(false)
  expect(remove).not.toHaveBeenCalled()
})

it('updates the selected sandbox without starting a stopped agent', async () => {
  expect(button('update-models').textContent).toBe('Update models from Settings')
  await click('update-models')
  expect(updateModels).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, restart: false })
  expect(useSandboxOverview.getState().modelsUpdated).toEqual({ sandboxId: summary.sandboxId })
})

it('warns about interruption before updating a running sandbox', async () => {
  const running = { ...summary, status: 'running' as const, containers: 'running' as const }
  vi.stubGlobal('api', { sandbox: { ...window.api.sandbox, list: async () => [running] } })
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click())
  expect(button('update-models').textContent).toContain('restart agent')
  expect(document.body.textContent).toContain('interrupts running tasks and terminals')
  await click('update-models')
  expect(updateModels).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, restart: true })
})

it('turns direct model access on from the overview, off by default', async () => {
  const box = document.querySelector<HTMLInputElement>('[data-testid="sandbox-overview-direct-model"]')!
  expect(box.checked).toBe(false)
  expect(document.body.textContent).toContain('only through the broker')
  await act(async () => box.click())
  expect(setDirectModel).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, on: true })
})

it('shows estimated disk usage and refreshes without changing the sandbox or hiding Delete', async () => {
  const disk = () => document.querySelector('[data-testid="sandbox-overview-disk"]')!.textContent
  expect(diskUsage).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId })
  expect(disk()).toContain('About 2.0 GB total')
  expect(disk()).toContain('Workspace1.5 GB')
  expect(disk()).toContain('Agent data400.0 MB')
  diskUsage.mockResolvedValueOnce({ workspace: null, home: 0, settings: 0, containers: 0 })
  await click('refresh-disk')
  expect(disk()).toContain('Total unavailable')
  expect(disk()).toContain('WorkspaceUnavailable')
  diskUsage.mockRejectedValueOnce(new Error('offline'))
  await click('refresh-disk')
  expect(disk()).toContain('could not measure')
  expect(button('delete').disabled).toBe(false)
  expect(remove).not.toHaveBeenCalled()
  await click('refresh-disk')
  expect(disk()).toContain('About 2.0 GB total')
})

it('updates the sandbox upload warning while editing rules before saving', async () => {
  const rules = document.querySelector<HTMLTextAreaElement>('[data-testid="sandbox-overview-rules"]')!
  const edit = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(rules, value)
    rules.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await edit('pastebin.com:443')
  expect(document.body.textContent).toContain('receive uploads through pastebin.com')
  expect(button('rules-save').disabled).toBe(false)
  await edit('tools.example.org')
  expect(document.body.textContent).not.toContain('receive uploads')
  expect(document.body.textContent).toContain('any destination you allow')
})

it.each(['confirm', 'cancel'])('dismisses Delete before a branch conflict and keeps the sandbox on %s', async (choice) => {
  const suggestion = summary.branch + '-2'
  exportChanges.mockResolvedValueOnce({ status: 'conflict', reason: 'checked-out', branch: summary.branch, suggestion })
  await click('delete')
  await click('delete-export')
  expect(button('delete-confirm')).toBeNull()
  const conflict = document.querySelector('[data-testid="sandbox-bring-back-conflict"]')!
  expect(conflict.textContent).toContain(suggestion)
  if (choice === 'confirm') {
    exportChanges.mockResolvedValueOnce({ status: 'done', branch: suggestion, commit: 'a'.repeat(40) })
    await act(async () => conflict.querySelector<HTMLButtonElement>('[data-testid="sandbox-bring-back-new-branch"]')!.click())
    expect(exportChanges).toHaveBeenLastCalledWith({ sandboxId: summary.sandboxId, newBranch: true })
  } else {
    await act(async () => Array.from(conflict.querySelectorAll('button')).find((item) => item.textContent === 'Cancel')!.click())
    expect(exportChanges).toHaveBeenCalledTimes(1)
  }
  expect(confirmation()).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  await click('delete')
  expect(button('delete-confirm')).toBeTruthy()
})
