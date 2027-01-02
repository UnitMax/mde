// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../src/renderer/components/SettingsDialog'
import { SHORTCUT_COMMANDS } from '../src/shared/shortcuts'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import { windowSettings } from '../src/renderer/lib/window-settings'

vi.mock('../src/renderer/terminal/sessions', () => ({
  applyTerminalSettings: vi.fn(),
  fitSession: () => ({ cols: 80, rows: 24 }),
  getSession: () => undefined,
}))

let root: Root
let container: HTMLDivElement

const q = (selector: string): HTMLElement | null => document.body.querySelector<HTMLElement>(selector)
const tabs = (): string[] => Array.from(document.body.querySelectorAll<HTMLElement>('[role="tab"][id^="terminal-settings-tab-"]')).map((tab) => tab.textContent ?? '')
const panel = (): HTMLElement => q('#terminal-settings-panel')!

async function show(section: 'appearance' | 'inbox' = 'appearance'): Promise<void> {
  useWorkspace.setState({ settingsDialog: { open: true, section } })
  await act(async () => root.render(createElement(SettingsDialog, { terminalIds: [] })))
}

async function type(value: string): Promise<void> {
  const input = q('[data-testid="settings-search"]') as HTMLInputElement
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  // Every panel is drawn while searching and reads its own data; anything this test does not name is refused.
  const known: Record<string, Record<string, unknown>> = { windowChrome: { set: vi.fn(async () => undefined) }, pty: { resize: vi.fn() } }
  vi.stubGlobal('api', new Proxy(known, {
    get: (target, area: string) => target[area] ?? new Proxy({}, {
      get: (_inner, name: string) => name.startsWith('on') ? () => () => undefined : () => Promise.reject(new Error('Not in this test.')),
    }),
  }))
  useWorkspace.setState({ platform: { platform: 'linux', isWindows: false }, wslAvailable: false, distros: [] })
  useInboxView.setState({ nextSuggestion: false })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Settings', () => {
  it.each([
    [{ status: 'cpu-only' }, 'CPU-only build. Automatic will use CPU.'],
    [{ status: 'available', api: 'Vulkan' }, 'Vulkan included. Compatible GPU detected. Automatic prefers GPU'],
    [{ status: 'unavailable', api: 'Metal' }, 'Metal included. No compatible GPU detected. Automatic will use CPU.'],
    [{ status: 'unknown', api: 'Vulkan' }, 'Vulkan included. GPU availability could not be verified.'],
  ] as const)('reports voice acceleration for %o', async (status, expected) => {
    const gpuStatus = vi.fn(async () => status)
    Object.assign(window.api, { voice: { gpuStatus, model: async () => '' } })
    await show()
    await type('parakeet')
    expect(gpuStatus).not.toHaveBeenCalled()
    await type('gpu')
    expect(panel().textContent).toContain(expected)
  })


  it('finds local speech models and voice controls', async () => {
    await show()
    for (const [query, label] of [['parakeet', 'Import local file'], ['vulkan', 'Hardware acceleration'], ['push to talk', 'Hold to record'], ['speech to text', 'Voice dictation'], ['vram', 'Unload idle model'], ['audio device', 'Microphone'], ['language hint', 'Speech language'], ['hotkey', 'Dictation shortcut']] as const) {
      await type(query)
      expect(panel().textContent).toContain(label)
    }
  })

  it('lists its sections in three groups, About last, without OpenCode where OpenCode does not run', async () => {
    await show()
    expect(tabs()).toEqual(['Appearance', 'Notifications', 'Voice', 'Keyboard shortcuts', 'Stored data', 'Inbox', 'Terminal', 'Browser', 'Sandboxes', 'About MDE'])
    expect(q('nav[aria-label="Settings"]')?.textContent).toContain('Workspace')
  })

  it('finds a setting in any section by its words, marks them, and keeps it working there', async () => {
    await show()
    await type('suggest next')
    expect(panel().textContent).toContain('Results for “suggest next”')
    const row = q('[data-testid="settings-inbox-next-suggestion"]')!
    expect(row).not.toBeNull()
    expect(row.querySelectorAll('mark').length).toBeGreaterThan(0)
    // The other Inbox switches do not match, and nothing of Appearance does.
    expect(q('[data-testid="settings-inbox-working"]')).toBeNull()
    expect(q('[data-testid="terminal-cards"]')).toBeNull()
    expect(q('[data-testid="theme-picker"]')).toBeNull()
    // No tab is the current one while searching.
    expect(q('[role="tab"][aria-selected="true"]')).toBeNull()
    await act(async () => row.click())
    expect(useInboxView.getState().nextSuggestion).toBe(true)
    expect(row.getAttribute('aria-checked')).toBe('true')
  })

  it('finds what is stored and the switch for deleting conversations, by words only their keywords have', async () => {
    useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } as never })
    await show()
    for (const [query, id] of [['attachments', 'stored-drafts'], ['btw', 'stored-side-chats'], ['cookies', 'stored-browser'], ['credentials', 'stored-keys'], ['transcripts', 'stored-opencode'], ['remove permanently', 'stored-delete-conversation']] as const) {
      await type(query)
      expect(q(`[data-testid="${id}"]`)).not.toBeNull()
    }
    await act(async () => q('[data-testid="stored-delete-conversation"]')!.click())
    expect(useInboxView.getState().deleteConversation).toBe(true)
    expect(windowSettings.getItem('mde.inbox-delete-conversation')).toBe('on')
    useInboxView.setState({ deleteConversation: false })
  })

  it('finds what an earlier version left, by a word only its keywords have', async () => {
    const none = { count: 0, bytes: 0 }
    Object.assign(window.api, { storedData: { openCode: async () => [], read: async () => ({
      drafts: { ...none, files: 0 }, sideChats: { ...none, threads: 0 }, threads: none, todo: { tasks: 0, automations: 0, bytes: 0 },
      browser: { pages: 0, bytes: 0 }, keys: { reviewer: 0, sandboxes: 0 }, damaged: [], earlier: [{ place: 'data', bytes: 1 }], sandboxes: 0,
    }) } })
    await show()
    await type('downgrade')
    expect(q('[data-testid="stored-earlier"]')).not.toBeNull()
  })

  it('finds the full file paths switch of the Inbox, by its name and by a word only its keywords have', async () => {
    useInboxView.setState({ fullFilePaths: false })
    await show()
    for (const query of ['full file paths', 'folder']) {
      await type(query)
      expect(q('[data-testid="settings-inbox-full-file-paths"]')).not.toBeNull()
    }
    await act(async () => q('[data-testid="settings-inbox-full-file-paths"]')!.click())
    expect(useInboxView.getState().fullFilePaths).toBe(true)
    useInboxView.setState({ fullFilePaths: false })
  })

  it('finds the working animation by its name and by words only its keywords have, and changes it', async () => {
    useInboxView.setState({ workStyle: 'stroke' })
    await show()
    for (const query of ['working animation', 'spinner', 'pixel']) {
      await type(query)
      expect(q('[data-testid="settings-inbox-work-style"]')).not.toBeNull()
    }
    expect(q('[data-testid="work-style-stroke"]')!.getAttribute('aria-checked')).toBe('true')
    await act(async () => q('[data-testid="work-style-morph"]')!.click())
    expect(useInboxView.getState().workStyle).toBe('morph')
    expect(windowSettings.getItem('mde.inbox-work-style')).toBe('morph')
    expect(q('[data-testid="work-style-morph"]')!.getAttribute('aria-checked')).toBe('true')
    // Each tile plays its own look, whichever is chosen.
    expect(q('[data-testid="work-style-dots"] [data-testid="work-mark"]')!.getAttribute('data-look')).toBe('dots')
    useInboxView.setState({ workStyle: 'stroke' })
  })

  it('finds the step transition by its name and by words only its keywords have, and changes it', async () => {
    await show()
    for (const query of ['step transition', 'smooth', 'fade']) {
      await type(query)
      expect(q('[data-testid="settings-inbox-step-transition"]')).not.toBeNull()
    }
    expect(q('[data-testid="step-transition-sweep"]')!.getAttribute('aria-checked')).toBe('true')
    await act(async () => q('[data-testid="step-transition-roll"]')!.click())
    expect(useInboxView.getState().stepTransition).toBe('roll')
    expect(windowSettings.getItem('mde.inbox-step-transition')).toBe('roll')
    // Each tile plays its own.
    expect(q('[data-testid="step-transition-dissolve"] .swap-words')!.dataset.transition).toBe('dissolve')
    useInboxView.setState({ stepTransition: 'sweep' })
  })

  it('finds single settings inside the larger panels, and a row by a word only its keywords have', async () => {
    await show()
    await type('volume')
    expect(q('[data-testid="alert-volume"]')).not.toBeNull()
    expect(q('[data-testid="alert-toasts"]')).toBeNull()
    await type('webrtc')
    expect(q('[data-testid="browser-webrtc"]')).not.toBeNull()
    expect(q('[data-testid="browser-enabled"]')).toBeNull()
    await type('osc52')
    expect(q('[data-testid="terminal-osc52-policy"]')).not.toBeNull()
  })

  it('finds the switch for the details in toasts, which is on by default', async () => {
    await show()
    await type('allow reject answer')
    const row = q('[data-testid="alert-toast-details"]')!
    expect(row.getAttribute('aria-checked')).toBe('true')
    expect(q('[data-testid="alert-toasts"]')).toBeNull()
    await act(async () => row.click())
    expect(row.getAttribute('aria-checked')).toBe('false')
  })

  it('finds the desktop toasts switch on Windows and macOS only, by words only its keywords have', async () => {
    await show()
    await type('always on top')
    expect(q('[data-testid="alert-desktop-toasts"]')).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
    await show()
    await type('always on top')
    const row = q('[data-testid="alert-desktop-toasts"]')!
    expect(row).not.toBeNull()
    expect(q('[data-testid="alert-toasts"]')).toBeNull()
    expect(row.getAttribute('aria-checked')).toBe('true')
    await act(async () => row.click())
    expect(row.getAttribute('aria-checked')).toBe('false')
    await type('toasts outside')
    expect(q('[data-testid="alert-desktop-toasts"]')).not.toBeNull()
    await act(async () => useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } }))
    expect(q('[data-testid="alert-desktop-toasts"]')).not.toBeNull()
  })

  it('finds each of the tool reviewer\'s built-in approvals on its own, and all of them by what they are', async () => {
    useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } })
    Object.assign(window.api, { toolReviewer: { settings: async () => ({ baseUrl: '', model: '', askMediumRisk: true, hasKey: false }) } })
    await show()
    await type('git reading')
    expect(q('[data-testid="tool-reviewer-rule-git-reads"]')).not.toBeNull()
    expect(q('[data-testid="tool-reviewer-rule-edits"]')).toBeNull()
    await type('auto approve')
    for (const id of ['edits', 'file-writes', 'read-commands', 'git-reads']) expect(q(`[data-testid="tool-reviewer-rule-${id}"]`), id).not.toBeNull()
  })

  it('finds what quitting does with OpenCode on macOS only, by words only its keywords have', async () => {
    Object.assign(window.api, { quit: { settings: async () => ({ openCode: 'keep' }) } })
    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
    await show()
    await type('when quitting')
    expect(q('[data-testid="quit-opencode"]')).toBeNull()
    await act(async () => useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } }))
    for (const query of ['when quitting', 'exit', 'dock indicator']) {
      await type(query)
      expect(q('[data-testid="quit-opencode"]'), query).not.toBeNull()
      expect(q('[data-testid="opencode-executable"]'), query).toBeNull()
    }
    expect(q('[data-testid="quit-opencode-choice"]')?.textContent).toContain('Keep OpenCode running')
  })

  it('finds keyboard shortcuts by what they do', async () => {
    await show()
    const rows = (): string[] => Array.from(document.body.querySelectorAll('[data-testid^="keyboard-shortcut-row-"]'))
      .map((row) => row.getAttribute('data-testid')!.slice('keyboard-shortcut-row-'.length))
    // By name, by a word only its keywords have, and by its keys.
    for (const [query, id] of [['git graph', 'git-graph'], ['microphone', 'dictate'], ['ctrl+shift+g', 'git-graph']] as const) {
      await type(query)
      expect(rows(), query).toContain(id)
      expect(rows().length, query).toBeLessThan(8)
    }
    // Every command can be found by its name, and so can the keys that are fixed.
    for (const command of SHORTCUT_COMMANDS) {
      await type(command.title)
      expect(rows(), command.title).toContain(command.id)
    }
    await type('split a terminal')
    expect(q('[data-testid="fixed-shortcut"]')?.textContent).toContain('Split a terminal')
    // The list's own search field steps aside for the Settings search.
    expect(q('[data-testid="keyboard-shortcuts-search"]')).toBeNull()
  })

  it('says when nothing matches', async () => {
    await show()
    await type('zzzz nothing')
    expect(q('[data-setting-match]')).toBeNull()
    expect(panel().textContent).toContain('No setting matches')
  })

  it('clears the search with Escape before anything else, and with a section chosen on the left', async () => {
    await show()
    await type('font')
    const input = q('[data-testid="settings-search"]') as HTMLInputElement
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(input.value).toBe('')
    expect(q('[role="dialog"]')).not.toBeNull()
    await type('font')
    await act(async () => q('#terminal-settings-tab-inbox')!.click())
    expect(input.value).toBe('')
    expect(q('#terminal-settings-tab-inbox')?.getAttribute('aria-selected')).toBe('true')
  })

  it('has the switches of the Inbox toolbar’s menu in an Inbox section', async () => {
    await show('inbox')
    expect(panel().textContent).toContain('Thread list')
    const previews = q('[data-testid="settings-inbox-previews"]')!
    const before = useInboxView.getState().previews
    await act(async () => previews.click())
    expect(useInboxView.getState().previews).toBe(!before)
    await act(async () => useInboxView.getState().setPreviews(before))
    await act(async () => q('[data-testid="settings-inbox-working"]')!.click())
    expect(useInboxView.getState().workingGroup).toBe(false)
    await act(async () => useInboxView.getState().setWorkingGroup(true))
    expect(q('[data-testid="inbox-search-parked-setting"]')).not.toBeNull()
  })

  it('finds the Working section by what it does', async () => {
    await show()
    await type('running active')
    expect(q('[data-testid="settings-inbox-working"]')).not.toBeNull()
    expect(q('[data-testid="settings-inbox-previews"]')).toBeNull()
  })

  it('finds the preview line by a word only its keywords have', async () => {
    await show()
    await type('snippet')
    expect(q('[data-testid="settings-inbox-previews"]')).not.toBeNull()
    expect(q('[data-testid="settings-inbox-changes"]')).toBeNull()
  })
})
