// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxExportResult } from '@shared/sandbox'
import { bringBackSandbox, SandboxBringBackDialog, useSandboxBringBack } from '../src/renderer/components/inbox/SandboxBringBack'
import { useToasts } from '../src/renderer/store/toasts'

const conflict: SandboxExportResult = { status: 'conflict', reason: 'changed', branch: 'mde/sandbox-ab12', suggestion: 'mde/sandbox-ab12-2' }
const done: SandboxExportResult = { status: 'done', branch: 'mde/sandbox-ab12-2', commit: 'b'.repeat(40) }
const exportChanges = vi.fn(async (_req: { threadId: string; newBranch?: boolean }): Promise<SandboxExportResult> => conflict)
const dialog = () => document.querySelector('[data-testid="sandbox-bring-back-conflict"]')
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', { sandbox: { exportChanges } })
  exportChanges.mockClear()
  useSandboxBringBack.setState({ pending: null })
  useToasts.setState({ toasts: [] })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(SandboxBringBackDialog)))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('asks before using a new branch when the branch has changes of the person\'s own, and brings back there', async () => {
  await act(async () => { await bringBackSandbox({ threadId: 'ses_one' }) })
  expect(dialog()?.textContent).toContain('mde/sandbox-ab12 has your own changes')
  expect(dialog()?.textContent).toContain('mde/sandbox-ab12-2')
  expect(useToasts.getState().toasts).toEqual([])

  exportChanges.mockResolvedValueOnce(done)
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="sandbox-bring-back-new-branch"]')!.click())
  expect(exportChanges).toHaveBeenLastCalledWith({ threadId: 'ses_one', newBranch: true })
  await vi.waitFor(() => expect(dialog()).toBeNull())
  expect(useToasts.getState().toasts.at(-1)?.title).toBe('Branch mde/sandbox-ab12-2')
})

it('says why when the branch is open in the project, and Cancel changes nothing', async () => {
  exportChanges.mockResolvedValueOnce({ ...conflict, reason: 'checked-out' })
  await act(async () => { await bringBackSandbox({ threadId: 'ses_one' }) })
  expect(dialog()?.textContent).toContain('mde/sandbox-ab12 is open in your project')
  const cancel = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Cancel')!
  await act(async () => cancel.click())
  expect(dialog()).toBeNull()
  expect(exportChanges).toHaveBeenCalledTimes(1)
})
