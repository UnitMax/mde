// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SANDBOX_DEFAULT_SETTINGS, type SandboxSettings, type SandboxSettingsUpdate } from '../src/shared/sandbox'
import { SandboxSettingsPanel } from '../src/renderer/components/inbox/SandboxSettings'
import { useSandboxRecipes } from '../src/renderer/store/sandbox-recipes'

let root: Root
let saved: SandboxSettingsUpdate | null
const settings: SandboxSettings = {
  ...SANDBOX_DEFAULT_SETTINGS,
  recipes: [{ id: 'go', name: 'Go', image: 'golang:1-bookworm', packages: ['make'], env: [{ name: 'GOTOOLCHAIN', value: 'local' }], files: [] }],
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  saved = null
  vi.stubGlobal('api', {
    sandbox: {
      onChanged: vi.fn(() => () => undefined),
      settings: vi.fn(async () => settings),
      save: vi.fn(async (update: SandboxSettingsUpdate) => {
        saved = update
        return { ...settings, recipes: update.recipes }
      }),
    },
  })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const field = <T extends Element>(id: string): T => document.querySelector<T>(`[data-testid="${id}"]`)!
const saveButton = (): HTMLButtonElement => field('sandbox-settings-save')

function input(label: string): HTMLInputElement {
  const field = Array.from(document.querySelectorAll('label')).find((item) => item.firstChild?.textContent === label)
  return field!.querySelector('input')!
}

it('distinguishes a saved edit from unconfirmed network access and clears the alert on recovery', async () => {
  const sandboxId = 'sbx000000000001'
  vi.mocked(window.api.sandbox.save).mockResolvedValueOnce({
    ...settings,
    policyWarnings: { [sandboxId]: 'Network access paused. Retrying.' },
  })
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  await type(field('sandbox-recipe-name'), 'Edited')
  await act(async () => saveButton().click())
  expect(document.body.textContent).toContain('Settings saved.')
  expect(document.body.textContent).not.toContain('use it at once')
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(sandboxId)
  expect(document.body.textContent).toContain('Network access paused.')
  const onChanged = vi.mocked(window.api.sandbox.onChanged).mock.calls[0]![0]
  act(() => onChanged({
    sandboxId, status: 'running', stack: 'base', base: 'main', branch: 'work',
    questions: [], events: [], allow: [], directModel: false, uploaded: 0,
  }))
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('warns before clearing saved credentials and accepts replacements for the final destinations', async () => {
  vi.mocked(window.api.sandbox.settings).mockResolvedValueOnce({
    ...settings,
    endpoints: [{ id: 'models', name: 'Models', baseUrl: 'https://models.example/v1', models: [{ id: 'coder' }], hasKey: true }],
    upstream: { url: 'http://proxy.example:3128', username: 'user', hasPassword: true, bypass: [] },
  })
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  const key = input('API key')
  const password = input('Password')
  expect(key.placeholder).toContain('Saved')
  expect(password.placeholder).toBe('Saved')

  await type(input('Base URL'), 'https://other.example/v1')
  await type(input('User name'), 'other')
  expect(key.placeholder).toBe('None')
  expect(password.placeholder).toBe('')
  expect(document.body.textContent).toContain('clear the saved API key')
  expect(document.body.textContent).toContain('clear the saved password')

  await type(input('Base URL'), 'https://MODELS.example:443/v1/')
  await type(input('User name'), 'user')
  expect(document.body.textContent).not.toContain('clear the saved')
  expect(key.placeholder).toContain('Saved')
  expect(password.placeholder).toBe('Saved')

  await type(key, 'first-key')
  await type(password, 'first-password')
  await type(input('ID'), 'other')
  await type(input('Proxy URL'), 'http://other.example:3128')
  expect(key.value).toBe('')
  expect(password.value).toBe('')
  expect(document.body.textContent).toContain('clear the saved API key')
  expect(document.body.textContent).toContain('clear the saved password')
  await type(key, 'new-key')
  await type(password, 'new-password')
  expect(document.body.textContent).not.toContain('clear the saved')
  await act(async () => saveButton().click())
  expect(saved?.endpoints[0]).toMatchObject({ id: 'other', key: 'new-key' })
  expect(saved?.upstream).toMatchObject({ url: 'http://other.example:3128', password: 'new-password' })
})

it('warns while a refused host also covers a model endpoint', async () => {
  vi.mocked(window.api.sandbox.settings).mockResolvedValueOnce({
    ...settings,
    endpoints: [{ id: 'models', name: 'Our models', baseUrl: 'https://llm.example.net/v1', models: [{ id: 'coder' }], hasKey: false }],
  })
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  const warning = () => document.querySelector('[data-testid="sandbox-deny-models"]')?.textContent
  expect(warning()).toBeUndefined()
  await type(field('sandbox-deny'), '*.example.net')
  expect(warning()).toContain('also refuses your model endpoint Our models. No sandbox can use it then.')
  await type(field('sandbox-deny'), 'other.example.net')
  expect(warning()).toBeUndefined()
})

it('refuses CPU and memory values that saving would refuse, before sending them', async () => {
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  await type(input('CPUs'), '1.5')
  await act(async () => saveButton().click())
  expect(document.body.textContent).toContain('The CPUs must be a whole number from 1 to 256.')
  expect(window.api.sandbox.save).not.toHaveBeenCalled()

  await type(input('CPUs'), '4')
  await type(input('Memory (MB)'), '300000')
  await act(async () => saveButton().click())
  expect(document.body.textContent).toContain('The memory must be a whole number from 512 to 262144.')
  expect(window.api.sandbox.save).not.toHaveBeenCalled()

  await type(input('Memory (MB)'), '8192')
  await act(async () => saveButton().click())
  expect(saved).toMatchObject({ cpus: 4, memoryMb: 8192 })
})

it('edits a saved recipe, keeps its ID fixed, and hands the new names to the rest of the app', async () => {
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  expect(document.querySelectorAll('[data-testid="sandbox-recipe"]')).toHaveLength(1)
  expect(field<HTMLInputElement>('sandbox-recipe-id').disabled).toBe(true)

  await type(field('sandbox-recipe-env'), 'GOTOOLCHAIN=local\nHOME=/x')
  expect(field('sandbox-settings-problem').textContent).toContain('MDE sets HOME itself')
  expect(saveButton().disabled).toBe(true)

  await type(field('sandbox-recipe-env'), 'GOTOOLCHAIN=local\nGOPROXY=https://go.example')
  await type(field('sandbox-recipe-name'), 'Go (company)')
  await type(field('sandbox-recipe-packages'), 'make, pkg-config')
  await act(async () => field<HTMLButtonElement>('sandbox-recipe-add-file').click())
  const path = document.querySelector<HTMLInputElement>('[data-testid="sandbox-recipe-file"] input')!
  await type(path, '/home/agent/.config/go/env')
  await type(document.querySelector<HTMLTextAreaElement>('[data-testid="sandbox-recipe-file"] textarea')!, 'GOFLAGS=-mod=mod\n')
  expect(saveButton().disabled).toBe(false)
  await act(async () => saveButton().click())

  expect(saved?.recipes).toEqual([{
    id: 'go',
    name: 'Go (company)',
    image: 'golang:1-bookworm',
    packages: ['make', 'pkg-config'],
    env: [{ name: 'GOTOOLCHAIN', value: 'local' }, { name: 'GOPROXY', value: 'https://go.example' }],
    files: [{ path: '/home/agent/.config/go/env', content: 'GOFLAGS=-mod=mod\n' }],
  }])
  expect(useSandboxRecipes.getState().recipes).toEqual([{ id: 'go', name: 'Go (company)' }])
})

it('warns about sending data to any allowed host and highlights upload services separately from broad rules', async () => {
  await act(async () => root.render(createElement(SandboxSettingsPanel)))
  const allow = field<HTMLTextAreaElement>('sandbox-allow')
  await type(allow, 'tools.example.org')
  expect(document.body.textContent).toContain('any destination you allow')
  expect(document.body.textContent).not.toContain('receive uploads')
  await type(allow, 'github.com:443\ngithub.com:80\n*.example.org')
  expect(document.body.textContent).toContain('receive uploads through github.com.')
  expect(document.body.textContent).toContain('Broad access through *.example.org')
  expect(saved).toBeNull()
})
