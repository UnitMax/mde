// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxDiskUsage, SandboxExportResult, SandboxNetworkEvent, SandboxRule, SandboxSummary } from '@shared/sandbox'
import { SandboxBringBackDialog, useSandboxBringBack } from '../src/renderer/components/inbox/SandboxBringBack'
import { SandboxOverviewDialog } from '../src/renderer/components/inbox/SandboxOverview'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'
import { useSandboxOverview } from '../src/renderer/store/sandbox-overview'
import { useSandboxStatus, watchSandboxStatus } from '../src/renderer/store/sandbox-status'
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
const setRules = vi.fn(async (_req: { sandboxId: string; allow: SandboxRule[] }) => undefined)
const start = vi.fn(async () => undefined)
const setDirectModel = vi.fn(async (_req: { sandboxId: string; on: boolean }) => undefined)
const button = (name: string) => document.querySelector<HTMLButtonElement>(`[data-testid="sandbox-overview-${name}"]`)!
const click = (name: string) => act(async () => button(name).click())
const confirmation = () => document.querySelector('[role="alertdialog"]')
const type = (name: string, value: string) => act(async () => {
  const field = document.querySelector<HTMLInputElement>(`[data-testid="sandbox-overview-${name}"]`)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})
/** Shows the dialog afresh with these sandboxes. */
const show = async (list: SandboxSummary[], events: SandboxNetworkEvent[] = []) => {
  await act(async () => useSandboxOverview.getState().close())
  vi.stubGlobal('api', { ...window.api, sandbox: {
    ...window.api.sandbox,
    list: async () => list,
    state: async ({ sandboxId }: { sandboxId: string }) => ({ ...list.find((item) => item.sandboxId === sandboxId)!, questions: [], events }),
  } })
  await act(async () => useSandboxOverview.getState().show())
}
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
    setRules,
    start,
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
  expect(button('update-models').textContent).toBe('Update from Settings')
  await click('update-models')
  expect(updateModels).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, restart: false })
  expect(useSandboxOverview.getState().modelsUpdated).toEqual({ sandboxId: summary.sandboxId })
})

it('warns about interruption before updating a running sandbox', async () => {
  const running = { ...summary, status: 'running' as const, containers: 'running' as const }
  vi.stubGlobal('api', { sandbox: { ...window.api.sandbox, list: async () => [running] } })
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click())
  expect(button('update-models').textContent).toBe('Update and restart')
  expect(document.body.textContent).toContain('interrupts running tasks and terminals')
  await click('update-models')
  expect(updateModels).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, restart: true })
})

it('turns direct model access on from the overview, off by default', async () => {
  const box = button('direct-model')
  expect(box.getAttribute('aria-checked')).toBe('false')
  expect(document.body.textContent).toContain('only through the broker')
  await act(async () => box.click())
  expect(setDirectModel).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId, on: true })
})

it('shows estimated disk usage and refreshes without changing the sandbox or hiding Delete', async () => {
  const disk = () => document.querySelector('[data-testid="sandbox-overview-disk"]')!.textContent
  expect(diskUsage).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId })
  expect(disk()).toContain('about 2.0 GB')
  expect(disk()).toContain('Workspace1.5 GB')
  expect(disk()).toContain('Agent data400.0 MB')
  diskUsage.mockResolvedValueOnce({ workspace: null, home: 0, settings: 0, containers: 0 })
  await click('refresh-disk')
  expect(disk()).toContain('total unavailable')
  expect(disk()).toContain('WorkspaceUnavailable')
  diskUsage.mockRejectedValueOnce(new Error('offline'))
  await click('refresh-disk')
  expect(disk()).toContain('could not measure')
  expect(button('delete').disabled).toBe(false)
  expect(remove).not.toHaveBeenCalled()
  await click('refresh-disk')
  expect(disk()).toContain('about 2.0 GB')
})

it('updates the sandbox upload warning while editing rules before saving', async () => {
  await click('rules-edit')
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

it('adds a host with a warning first, and stops allowing one from its row', async () => {
  const rule = { host: 'tools.example.org', port: 0 }
  await show([{ ...summary, allow: [rule] }])
  await type('host', 'not a host!')
  expect(button('host-add').disabled).toBe(true)
  await type('host', 'pastebin.com:443')
  expect(document.body.textContent).toContain('Others can receive uploads through this host')
  expect(setRules).not.toHaveBeenCalled()
  await click('host-add')
  expect(setRules).toHaveBeenLastCalledWith({ sandboxId: summary.sandboxId, allow: [rule, { host: 'pastebin.com', port: 443 }] })
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Stop allowing tools.example.org"]')!.click())
  expect(setRules).toHaveBeenLastCalledWith({ sandboxId: summary.sandboxId, allow: [] })
})

it('puts a refused host in the field without allowing it, only where a rule would help', async () => {
  const event = (id: string, host: string, extra: Partial<SandboxNetworkEvent> = {}): SandboxNetworkEvent =>
    ({ seq: 1, time: 1, kind: 'block', id, host, port: 443, reason: 'not allowed', ...extra })
  await show([{ ...summary, allow: [{ host: '*.covered.example', port: 0 }] }], [
    event('a', 'docs.example.org'),
    event('b', 'a.covered.example'),
    event('c', 'denied.example', { reason: 'denied by a rule' }),
    event('d', 'api.model.example', { reason: 'model host: only through the broker', model: true }),
    event('e', 'fine.example', { kind: 'allow', reason: undefined }),
  ])
  const offers = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="sandbox-network-log"] button'))
  expect(offers.map((item) => item.getAttribute('aria-label'))).toEqual(['Allow docs.example.org…'])
  await act(async () => offers[0]!.click())
  expect(document.querySelector<HTMLInputElement>('[data-testid="sandbox-overview-host"]')!.value).toBe('docs.example.org:443')
  expect(setRules).not.toHaveBeenCalled()
  expect(button('refused-only').textContent).toBe('Refused 4')
  await click('refused-only')
  expect(document.querySelector('[data-testid="sandbox-network-log"]')!.textContent).not.toContain('fine.example')
})

it('groups the sandboxes by state and keeps the shown one when its state changes', async () => {
  const running = { ...summary, sandboxId: 'sbx00000000000a', status: 'running' as const, containers: 'running' as const }
  const other = { ...running, sandboxId: 'sbx00000000000b' }
  const missing = { ...summary, sandboxId: 'sbx00000000000c', containers: 'missing' as const }
  const list = [summary, running, other]
  await show(list)
  const headings = () => Array.from(document.querySelectorAll('nav section'), (item) => item.getAttribute('aria-label'))
  const shown = () => document.querySelector('nav [aria-current="true"]')!.getAttribute('data-testid')
  expect(headings()).toEqual(['Running', 'Stopped'])
  expect(shown()).toBe('sandbox-overview-row-sbx00000000000a')
  list.splice(0, 3, summary, { ...running, status: 'stopped' as never, containers: 'stopped' as never }, other, missing)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click())
  expect(headings()).toEqual(['Needs attention', 'Running', 'Stopped'])
  expect(shown()).toBe('sandbox-overview-row-sbx00000000000a')
})

it('starts a stopped sandbox before opening a terminal in it, and closes', async () => {
  const openSandbox = vi.fn()
  const previous = useInboxTerminal.getState().openSandbox
  useInboxTerminal.setState({ openSandbox })
  await click('terminal')
  expect(start).toHaveBeenCalledExactlyOnceWith({ sandboxId: summary.sandboxId })
  expect(openSandbox).toHaveBeenCalledExactlyOnceWith(summary.sandboxId)
  expect(useSandboxOverview.getState().open).toBe(false)
  useInboxTerminal.setState({ openSandbox: previous })
})

it('opens on the sandbox asked for when the list is already known, and on the first one otherwise', async () => {
  const second = { ...summary, sandboxId: 'sbx00000000000b' }
  const stop = watchSandboxStatus('sidebar')
  await show([summary, second])
  const shown = () => document.querySelector('nav [aria-current="true"]')!.getAttribute('data-testid')
  await act(async () => useSandboxOverview.getState().close())
  expect(useSandboxStatus.getState().summaries).toHaveLength(2)
  await act(async () => useSandboxOverview.getState().show(second.sandboxId))
  expect(shown()).toBe(`sandbox-overview-row-${second.sandboxId}`)
  await act(async () => useSandboxOverview.getState().close())
  await act(async () => useSandboxOverview.getState().show())
  expect(shown()).toBe(`sandbox-overview-row-${summary.sandboxId}`)
  stop()
})
