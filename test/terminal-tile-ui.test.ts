// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const terminal = vi.hoisted(() => ({ focusWhenShown: vi.fn() }))
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  InboxTerminal: () => null,
  focusInboxTerminalWhenShown: terminal.focusWhenShown,
}))

import { AgentCommandBar } from '../src/renderer/components/inbox/AgentCommandBar'
import { AGENT_ARRIVAL_MS, TerminalTile } from '../src/renderer/components/inbox/TerminalTile'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxFloatingTerminal } from '../src/renderer/store/inbox-floating-terminal'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'

let root: Root
let container: HTMLDivElement
const tile = (): HTMLElement | null => container.querySelector('[data-testid="terminal-tile"]')
const face = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('[data-testid="terminal-tile-toggle"]')!
const bottom = (visible: boolean): Promise<void> => act(async () => useInboxFloatingTerminal.setState({ placement: 'bottom', floating: false, visible }))
const layout = useInboxTerminal.getState().layout

beforeEach(async () => {
  localStorage.clear()
  terminal.focusWhenShown.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useInboxFloatingTerminal.setState({ placement: 'bottom', floating: false, visible: false, rect: null, maximized: false, filledFrom: null })
  useInboxTerminal.setState({ agentArrivals: 0, agentCommands: {}, started: true, layout })
  useInboxView.setState({ terminalTile: true })
  useInboxChanges.setState({ tab: 'files' })
  useWorkspace.setState({ fileTreeCollapsed: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(TerminalTile)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('the terminal tile', () => {
  it('is there only once shells run, and only while the setting is on', async () => {
    expect(tile()).not.toBeNull()
    await act(async () => useInboxTerminal.setState({ started: false }))
    expect(tile()).toBeNull()
    await act(async () => useInboxTerminal.setState({ started: true }))
    await act(async () => useInboxView.getState().setTerminalTile(false))
    expect(tile()).toBeNull()
    expect(localStorage.getItem('mde.inbox-terminal-tile')).toBe('off')
    await act(async () => useInboxView.getState().setTerminalTile(true))
    // Every shell ended: nothing to show.
    await act(async () => useInboxTerminal.setState({ layout: { ...layout, panes: layout.panes.map((pane) => ({ ...pane, exited: true })) } }))
    expect(tile()).toBeNull()
  })

  it('shows and hides the terminal where it is, taking the keyboard as it shows', async () => {
    expect(face().getAttribute('aria-pressed')).toBe('false')
    expect(face().getAttribute('aria-label')).toBe('Show the terminal, in the bottom panel (F11). Right-click to move it')
    await act(async () => face().click())
    expect(useInboxFloatingTerminal.getState()).toMatchObject({ placement: 'bottom', visible: true })
    expect(terminal.focusWhenShown).toHaveBeenCalledTimes(1)
    expect(face().getAttribute('aria-pressed')).toBe('true')
    expect(face().dataset.shown).toBe('true')
    await act(async () => face().click())
    expect(useInboxFloatingTerminal.getState().visible).toBe(false)
    // In the sidebar, it opens and closes the sidebar on Terminal.
    await act(async () => useInboxFloatingTerminal.setState({ placement: 'sidebar', visible: false }))
    await act(async () => face().click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(face().getAttribute('aria-pressed')).toBe('true')
    await act(async () => face().click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  })

  it('opens the places only on a right-click, moves the terminal to the one chosen, and closes with Escape or outside', async () => {
    const places = (): HTMLElement | null => container.querySelector('[data-testid="terminal-tile-places"]')
    const rightClick = (): Promise<void> => act(async () => { face().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    // Focus and hover open nothing.
    await act(async () => { face().focus() })
    await act(async () => { face().dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })) })
    expect(places()).toBeNull()
    await rightClick()
    expect(face().getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-testid="terminal-tile-place-bottom"]')!.getAttribute('aria-checked')).toBe('true')
    await act(async () => container.querySelector<HTMLElement>('[data-testid="terminal-tile-place-floating"]')!.click())
    expect(useInboxFloatingTerminal.getState()).toMatchObject({ placement: 'floating', visible: true })
    expect(places()).toBeNull()
    await rightClick()
    await act(async () => { places()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(places()).toBeNull()
    await rightClick()
    await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    expect(places()).toBeNull()
  })

  it('counts the panes when there are several', async () => {
    expect(container.querySelector('[data-testid="terminal-tile-panes"]')).toBeNull()
    const pane = layout.panes[0]!
    await act(async () => useInboxTerminal.setState({ layout: { ...layout, panes: [pane, { ...pane, terminalId: 'second' }] } }))
    expect(container.querySelector('[data-testid="terminal-tile-panes"]')!.textContent).toBe('2')
  })

  it('marks an agent\'s terminal that arrives while hidden, until the terminal is shown', async () => {
    vi.useFakeTimers()
    try {
      await act(async () => useInboxTerminal.setState({ agentArrivals: 1 }))
      expect(container.querySelector('[data-testid="terminal-tile-news"]')).not.toBeNull()
      expect(face().getAttribute('aria-label')).toContain('An agent opened a terminal. Show the terminal')
      await act(async () => { vi.advanceTimersByTime(AGENT_ARRIVAL_MS) })
      expect(face().getAttribute('aria-label')).not.toContain('An agent opened a terminal')
      // The dot stays until the terminal is seen.
      expect(container.querySelector('[data-testid="terminal-tile-news"]')).not.toBeNull()
      await bottom(true)
      expect(container.querySelector('[data-testid="terminal-tile-news"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not mark an arrival the person saw, once the terminal is hidden later', async () => {
    await bottom(true)
    await act(async () => useInboxTerminal.setState({ agentArrivals: 1 }))
    await bottom(false)
    expect(container.querySelector('[data-testid="terminal-tile-news"]')).toBeNull()
  })

  it('marks a command that waits for approval until it is answered', async () => {
    await act(async () => useInboxTerminal.setState({ agentCommands: { p1: { command: 'npm run dev', from: null } } }))
    expect(container.querySelector('[data-testid="terminal-tile-news"]')).not.toBeNull()
    expect(face().getAttribute('aria-label')).toContain('A command waits for approval.')
    await act(async () => useInboxTerminal.setState({ agentCommands: {} }))
    expect(container.querySelector('[data-testid="terminal-tile-news"]')).toBeNull()
  })
})

describe('the approval bar of a command an agent asked to run', () => {
  it('shows the command exactly and answers with the button pressed', async () => {
    const decide = vi.fn(async () => {})
    vi.stubGlobal('api', { agentTerminals: { decide } })
    await act(async () => root.render(createElement(AgentCommandBar, { terminalId: 'p1' })))
    expect(container.querySelector('[data-testid="agent-command-bar"]')).toBeNull()
    await act(async () => useInboxTerminal.setState({ agentCommands: { p1: { command: 'npm run dev -- --host', from: 'Fix login' } } }))
    expect(container.querySelector('[data-testid="agent-command-text"]')!.textContent).toBe('npm run dev -- --host')
    expect(container.textContent).toContain('An agent in Fix login wants to run:')
    await act(async () => (container.querySelector('[data-testid="agent-command-run-hour"]') as HTMLButtonElement).click())
    expect(decide).toHaveBeenCalledWith({ terminalId: 'p1', decision: 'run-for-hour' })
    expect(container.querySelector('[data-testid="agent-command-bar"]')).toBeNull()
  })

  it('declines without running', async () => {
    const decide = vi.fn(async () => {})
    vi.stubGlobal('api', { agentTerminals: { decide } })
    await act(async () => useInboxTerminal.setState({ agentCommands: { p1: { command: 'make', from: null } } }))
    await act(async () => root.render(createElement(AgentCommandBar, { terminalId: 'p1' })))
    await act(async () => (container.querySelector('[data-testid="agent-command-cancel"]') as HTMLButtonElement).click())
    expect(decide).toHaveBeenCalledWith({ terminalId: 'p1', decision: 'cancel' })
  })
})
