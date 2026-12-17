// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PermissionModePicker } from '../src/renderer/components/inbox/PermissionModePicker'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('greys out a mode that cannot be chosen here and says why', async () => {
  const onChange = vi.fn()
  const reason = 'In a sandbox, the tool reviewer must run on one of the sandbox\'s model endpoints.'
  await act(async () => root.render(createElement(PermissionModePicker, { value: 'default', onChange, unavailable: { reviewed: reason } })))
  const picker = container.querySelector<HTMLElement>('[data-testid="permission-mode-picker"]')!
  await act(async () => { picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const item = document.body.querySelector<HTMLElement>('[data-testid="permission-mode-reviewed"]')!
  expect(item.hasAttribute('data-disabled')).toBe(true)
  expect(document.body.querySelector('[data-testid="permission-mode-reviewed-unavailable"]')?.textContent).toBe(reason)
  await act(async () => item.click())
  expect(onChange).not.toHaveBeenCalled()
  // Other modes stay as they are.
  expect(document.body.querySelector('[data-testid="permission-mode-read-only"]')?.hasAttribute('data-disabled')).toBe(false)
})
