// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../src/renderer/components/SettingsDialog'
import { getTerminalSettings, saveTerminalSettings } from '../src/renderer/terminal/terminal-settings'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { MdeMcpStatus, MdeMcpTerminalSettings, MdeMcpTerminalSettingsUpdate } from '../src/shared/mde-mcp'
import type { InboxThread } from '../src/shared/types'
import type { ThreadMessageSettings, ThreadMessageSettingsUpdate } from '../src/shared/thread-links'
import type { ToolReviewerSettings, ToolReviewerSettingsUpdate, ToolReviewerTestResult } from '../src/shared/tool-reviewer'

const missing: MdeMcpStatus = { state: 'missing', file: '~/.config/opencode/opencode.jsonc', parseError: null }
const mdeMcp = {
  status: vi.fn(async (_req: unknown): Promise<MdeMcpStatus> => missing),
  install: vi.fn(async (_req: unknown): Promise<MdeMcpStatus> => ({ ...missing, state: 'installed' })),
  remove: vi.fn(async (_req: unknown) => missing),
  terminalSettings: vi.fn(async (): Promise<MdeMcpTerminalSettings> => ({ commands: 'ask', allowedUntil: null })),
  threadSettings: vi.fn(async (): Promise<ThreadMessageSettings> => ({ start: 'allow', read: 'ask', messages: 'ask', allowedUntil: null })),
  setThreadSettings: vi.fn(async (req: ThreadMessageSettingsUpdate): Promise<ThreadMessageSettings> => ({ start: 'allow', read: 'ask', messages: 'ask', allowedUntil: null, ...req })),
  revokeThreadReads: vi.fn(async (_req: unknown): Promise<void> => undefined),
  setTerminalSettings: vi.fn(async (req: MdeMcpTerminalSettingsUpdate): Promise<MdeMcpTerminalSettings> => ({ commands: req.commands, allowedUntil: null })),
}

const reviewerOff: ToolReviewerSettings = { baseUrl: '', model: '', askMediumRisk: true, hasKey: false }
const toolReviewer = {
  settings: vi.fn(async (): Promise<ToolReviewerSettings> => reviewerOff),
  save: vi.fn(async (req: ToolReviewerSettingsUpdate): Promise<ToolReviewerSettings> => ({
    baseUrl: req.baseUrl.trim(), model: req.model.trim(), askMediumRisk: req.askMediumRisk, hasKey: typeof req.key === 'string',
  })),
  test: vi.fn(async (): Promise<ToolReviewerTestResult> => ({ ok: true, milliseconds: 1400, verdict: 'ask', by: 'model', risk: 'high', reason: 'Upload.' })),
}

describe('Settings → OpenCode', () => {
  let root: Root
  let container: HTMLDivElement

  const entry = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-testid="opencode-config-entry"]')
  const show = async (platform: 'darwin' | 'win32' | 'linux', section: 'opencode' | 'mcp' = 'opencode'): Promise<void> => {
    useWorkspace.setState({
      platform: { platform, isWindows: platform === 'win32' },
      settingsDialog: { open: true, section },
      opencodeConfigDialog: { open: false },
    })
    await act(async () => root.render(createElement(SettingsDialog, { terminalIds: [] })))
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('api', { pty: { resize: vi.fn() }, wsl: { distros: vi.fn(async () => []) }, mdeMcp, toolReviewer, quit: { settings: async () => ({ openCode: 'ask' }), save: async (req: unknown) => req } })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it.each(['darwin', 'win32'] as const)('offers the editor on %s, where OpenCode runs', async (platform) => {
    await show(platform)
    expect(entry()?.textContent).toContain('OpenCode configuration')
    expect(entry()?.querySelector('button')?.textContent).toBe('Edit configuration…')
  })

  const sectionTabs = (): string[] =>
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="tab"]')).map((tab) => tab.textContent ?? '')
  const executable = (): HTMLInputElement | null =>
    document.body.querySelector<HTMLInputElement>('[data-testid="opencode-executable"]')
  const typeExecutable = async (value: string): Promise<void> => {
    const input = executable()!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('offers nothing on a platform without the Inbox', async () => {
    await show('linux')
    expect(sectionTabs()).not.toContain('OpenCode')
    expect(sectionTabs()).not.toContain('MDE MCP')
    expect(entry()).toBeNull()
    expect(executable()).toBeNull()
  })

  it.each(['darwin', 'win32'] as const)('lists the OpenCode section on %s', async (platform) => {
    await show(platform)
    expect(sectionTabs()).toContain('OpenCode')
    expect(sectionTabs()).toContain('MDE MCP')
    expect(sectionTabs()).not.toContain('Agents')
  })

  it('shows the saved executable and stores an edited one', async () => {
    saveTerminalSettings({ ...getTerminalSettings(), openCodeExecutable: 'opencode' })
    await show('darwin')
    expect(executable()?.value).toBe('opencode')
    await typeExecutable('/opt/opencode/bin/opencode')
    expect(getTerminalSettings().openCodeExecutable).toBe('/opt/opencode/bin/opencode')
    expect(document.body.querySelector('[data-testid="opencode-executable-error"]')).toBeNull()
  })

  it('explains an empty executable', async () => {
    await show('darwin')
    await typeExecutable('   ')
    expect(document.body.querySelector('[data-testid="opencode-executable-error"]')?.textContent)
      .toContain('Enter an executable name.')
  })

  it('swaps Settings for the editor when asked', async () => {
    await show('darwin')
    await act(async () => entry()!.querySelector<HTMLButtonElement>('button')!.click())
    expect(useWorkspace.getState().settingsDialog.open).toBe(false)
    expect(useWorkspace.getState().opencodeConfigDialog).toEqual({ open: true, returnTo: 'opencode' })
    // Closing the editor goes back to where it was opened from.
    await act(async () => useWorkspace.getState().closeOpenCodeConfig())
    expect(useWorkspace.getState().opencodeConfigDialog.open).toBe(false)
    expect(useWorkspace.getState().settingsDialog).toEqual({ open: true, section: 'opencode' })
  })

  describe('Tool reviewer', () => {
    const field = (id: string): HTMLInputElement => document.body.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
    const button = (id: string): HTMLButtonElement | null => document.body.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    const type = async (id: string, value: string): Promise<void> => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      await act(async () => {
        setValue.call(field(id), value)
        field(id).dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    beforeEach(() => {
      toolReviewer.settings.mockClear()
      toolReviewer.save.mockClear()
      toolReviewer.test.mockClear()
    })

    it('saves the endpoint, model and key, and never shows the key again', async () => {
      await show('darwin')
      expect(button('tool-reviewer-save')?.disabled).toBe(true)
      await type('tool-reviewer-url', 'https://openrouter.ai/api/v1')
      await type('tool-reviewer-model', 'vendor/model:free')
      await type('tool-reviewer-key', 'sk-test-1')
      await act(async () => button('tool-reviewer-save')!.click())
      expect(toolReviewer.save).toHaveBeenCalledWith({ baseUrl: 'https://openrouter.ai/api/v1', model: 'vendor/model:free', askMediumRisk: true, reviewAll: false, key: 'sk-test-1' })
      expect(field('tool-reviewer-key').value).toBe('')
      expect(field('tool-reviewer-key').placeholder).toContain('Saved')
      expect(button('tool-reviewer-remove-key')).not.toBeNull()
    })

    it('turns built-in approval rules off one by one, and greys them out while routine actions go to the model', async () => {
      toolReviewer.settings.mockResolvedValueOnce({ baseUrl: 'https://example.com', model: 'm', askMediumRisk: true, hasKey: true })
      await show('darwin')
      for (const id of ['edits', 'file-writes', 'read-commands', 'git-reads']) {
        expect(button(`tool-reviewer-rule-${id}`)?.getAttribute('aria-checked')).toBe('true')
      }
      await act(async () => button('tool-reviewer-rule-git-reads')!.click())
      await act(async () => button('tool-reviewer-rule-edits')!.click())
      expect(button('tool-reviewer-rule-edits')?.getAttribute('aria-checked')).toBe('false')
      await act(async () => button('tool-reviewer-save')!.click())
      expect(toolReviewer.save).toHaveBeenCalledWith({ baseUrl: 'https://example.com', model: 'm', askMediumRisk: true, reviewAll: false, disabledRules: ['edits', 'git-reads'] })
      await act(async () => button('tool-reviewer-all')!.click())
      expect(button('tool-reviewer-rule-read-commands')?.disabled).toBe(true)
      expect(button('tool-reviewer-rule-read-commands')?.getAttribute('aria-checked')).toBe('false')
    })

    it('says what is wrong with the URL before saving', async () => {
      await show('darwin')
      await type('tool-reviewer-url', 'http://reviewer.example/v1')
      await type('tool-reviewer-model', 'm')
      expect(document.body.querySelector('[data-testid="tool-reviewer-problem"]')?.textContent).toContain('https')
      expect(button('tool-reviewer-save')?.disabled).toBe(true)
    })

    it('tests an unsaved policy and restores the default', async () => {
      toolReviewer.settings.mockResolvedValueOnce({ baseUrl: 'https://example.com', model: 'm', askMediumRisk: true, hasKey: true })
      await show('darwin')
      const area = document.querySelector<HTMLTextAreaElement>('[data-testid="tool-reviewer-prompt"]')!
      const initial = area.value
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Ask before uploads.')
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => button('tool-reviewer-test')!.click())
      expect(toolReviewer.test).toHaveBeenCalledWith({ sample: 'tests', customPrompt: 'Ask before uploads.', reviewAll: true, askMediumRisk: true })
      expect(toolReviewer.save).not.toHaveBeenCalled()
      await act(async () => button('tool-reviewer-reset')!.click())
      expect(area.value).toBe(initial)
      await type('tool-reviewer-url', 'https://other.example')
      expect(document.body.textContent).toContain('removes the previous API key')
      expect(button('tool-reviewer-test')!.disabled).toBe(true)
    })

    it('tests the saved reviewer and shows how long it took, or why it failed', async () => {
      toolReviewer.settings.mockResolvedValueOnce({ baseUrl: 'http://localhost:11434/v1', model: 'llama', askMediumRisk: true, hasKey: false })
      await show('darwin')
      await act(async () => button('tool-reviewer-test')!.click())
      expect(document.body.querySelector('[data-testid="tool-reviewer-test-result"]')?.textContent).toBe('Ask me · Model · high risk · 1.4 s. Upload.')
      toolReviewer.test.mockResolvedValueOnce({ ok: false, reason: 'The reviewer refused the API key.' })
      await act(async () => button('tool-reviewer-test')!.click())
      expect(document.body.querySelector('[data-testid="tool-reviewer-test-result"]')?.textContent).toBe('The reviewer refused the API key.')
    })
  })

  describe('MDE MCP', () => {
    const card = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-testid="mde-mcp-settings"]')
    const button = (id: string): HTMLButtonElement | null => document.body.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    beforeEach(() => {
      mdeMcp.status.mockClear()
      mdeMcp.install.mockClear()
      mdeMcp.remove.mockClear()
    })

    it('installs it in this computer’s OpenCode and then offers to remove it', async () => {
      await show('darwin', 'mcp')
      expect(mdeMcp.status).toHaveBeenCalledWith({ kind: 'native' })
      expect(card()?.textContent).toContain('Not installed.')
      expect(button('mde-mcp-remove')).toBeNull()
      await act(async () => button('mde-mcp-install')!.click())
      expect(mdeMcp.install).toHaveBeenCalledWith({ kind: 'native' })
      expect(card()?.textContent).toContain('Installed.')
      expect(button('mde-mcp-install')).toBeNull()
      await act(async () => button('mde-mcp-remove')!.click())
      expect(mdeMcp.remove).toHaveBeenCalledWith({ kind: 'native' })
      expect(card()?.textContent).toContain('Not installed.')
    })

    it('offers to update an entry that starts another copy of MDE', async () => {
      mdeMcp.status.mockResolvedValueOnce({ ...missing, state: 'outdated' })
      await show('darwin', 'mcp')
      expect(button('mde-mcp-install')?.textContent).toBe('Update')
      expect(button('mde-mcp-remove')).not.toBeNull()
    })

    it('leaves a file it cannot read alone and says why', async () => {
      mdeMcp.status.mockResolvedValueOnce({ ...missing, parseError: 'ValueExpected at offset 9' })
      await show('darwin', 'mcp')
      expect(card()?.textContent).toContain('cannot be read (ValueExpected at offset 9)')
      expect(button('mde-mcp-install')).toBeNull()
    })

    it('says until when commands in agents\' terminals run without asking, and asks again on request', async () => {
      mdeMcp.terminalSettings.mockResolvedValueOnce({ commands: 'ask', allowedUntil: Date.now() + 30 * 60_000 })
      await show('darwin', 'mcp')
      const setting = document.body.querySelector<HTMLElement>('[data-testid="mde-mcp-terminal-commands"]')!
      expect(setting.textContent).toContain('Commands in terminals agents open')
      expect(setting.textContent).toContain('Ask me first')
      expect(setting.textContent).toContain('run without asking until')
      const again = Array.from(setting.querySelectorAll('button')).find((item) => item.textContent === 'Ask again now')!
      await act(async () => again.click())
      expect(mdeMcp.setTerminalSettings).toHaveBeenCalledWith({ commands: 'ask', allowedUntil: null })
      expect(setting.textContent).not.toContain('run without asking until')
    })

    it('says until when agents may write to other threads without asking, and asks again on request', async () => {
      mdeMcp.threadSettings.mockResolvedValueOnce({ start: 'allow', read: 'ask', messages: 'ask', allowedUntil: Date.now() + 30 * 60_000 })
      await show('darwin', 'mcp')
      const setting = document.body.querySelector<HTMLElement>('[data-testid="mde-mcp-thread-messages"]')!
      expect(setting.textContent).toContain('Ask me first')
      const again = Array.from(setting.querySelectorAll('button')).find((item) => item.textContent === 'Ask again now')!
      await act(async () => again.click())
      expect(mdeMcp.setThreadSettings).toHaveBeenCalledWith({ allowedUntil: null })
      expect(setting.textContent).not.toContain('without asking until')
    })

    it('lists who may read which threads, takes it back, and says what always holds', async () => {
      const thread = (id: string, links?: InboxThread['links']): InboxThread => ({
        id, title: `Title ${id}`, directory: '/home/me/app', target: { kind: 'native' }, branch: null, status: 'completed',
        createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: 'fld_app', ...(links ? { links } : {}),
      })
      useWorkspace.setState({ inboxThreads: [] })
      await show('darwin', 'mcp')
      const setting = document.body.querySelector<HTMLElement>('[data-testid="mde-mcp-thread-reads"]')!
      expect(setting.textContent).toContain('None.')
      await act(async () => useWorkspace.setState({ inboxThreads: [thread('ses_a', { reads: 'all' }), thread('ses_b', { reads: ['ses_a', 'ses_c'] }), thread('ses_c')] }))
      expect(setting.querySelectorAll('[data-testid="mde-mcp-thread-reader"]')).toHaveLength(2)
      expect(setting.textContent).toContain('All threads')
      await act(async () => button('mde-mcp-thread-reads-show')!.click())
      const click = (label: string) => act(async () => setting.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
      await click('Title ses_b may no longer read Title ses_c')
      await click('Remove what Title ses_a may read')
      await act(async () => button('mde-mcp-thread-reads-clear')!.click())
      expect(mdeMcp.revokeThreadReads.mock.calls).toEqual([[{ threadId: 'ses_b', readId: 'ses_c' }], [{ threadId: 'ses_a' }], [{}]])
      expect(document.body.querySelector('[data-testid="mde-mcp-thread-rules"]')?.textContent).toContain('Agents cannot answer the permission requests')
      useWorkspace.setState({ inboxThreads: [] })
    })

    it('shows what went wrong', async () => {
      mdeMcp.install.mockRejectedValueOnce(new Error("Error invoking remote method 'mde-mcp:install': Error: Disk full"))
      await show('darwin', 'mcp')
      await act(async () => button('mde-mcp-install')!.click())
      expect(document.body.querySelector('[data-testid="mde-mcp-error"]')?.textContent).toContain('Disk full')
    })

    it('works in the default WSL distro on Windows', async () => {
      useWorkspace.setState({
        distros: [{ name: 'Debian', isDefault: false }, { name: 'Ubuntu-24.04', isDefault: true }],
        refreshDistros: vi.fn(async () => {}),
      } as never)
      await show('win32', 'mcp')
      expect(mdeMcp.status).toHaveBeenCalledWith({ kind: 'wsl', distro: 'Ubuntu-24.04' })
      expect(button('mde-mcp-distro')).not.toBeNull()
    })
  })
})
