// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentCommandBar } from '../src/renderer/components/inbox/AgentCommandBar'
import { AGENT_ARRIVAL_MS, TerminalDrawer } from '../src/renderer/components/inbox/TerminalDrawer'
import { BottomTerminal } from '../src/renderer/components/inbox/BottomTerminal'
import { useInboxFloatingTerminal } from '../src/renderer/store/inbox-floating-terminal'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'

let root: Root
let container: HTMLDivElement
const drawer = (): HTMLButtonElement | null => container.querySelector('[data-testid="terminal-drawer"]')
const bottom = (visible: boolean): Promise<void> => act(async () => useInboxFloatingTerminal.setState({ placement: 'bottom', floating: false, visible }))

beforeEach(async () => {
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', undefined)
  useInboxFloatingTerminal.setState({ placement: 'bottom', floating: false, visible: false, rect: null, maximized: false, filledFrom: null })
  useInboxTerminal.setState({ agentArrivals: 0, agentCommands: {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(TerminalDrawer)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('the slim bar of the hidden bottom terminal', () => {
  it('stands in for the bottom panel only while it is hidden', async () => {
    const layout = useInboxTerminal.getState().layout
    // The panel's terminal is not under test here; only which of the two the bottom place draws.
    useInboxTerminal.setState({ layout: { ...layout, panes: [] } })
    await act(async () => root.render(createElement(BottomTerminal)))
    expect(drawer()!.textContent).toContain('Terminal')
    expect(drawer()!.textContent).toContain('F11')
    await act(async () => useInboxFloatingTerminal.setState({ placement: 'floating', floating: true, visible: false }))
    expect(drawer()).toBeNull()
    await act(async () => useInboxFloatingTerminal.setState({ placement: 'sidebar', floating: false, visible: false }))
    expect(drawer()).toBeNull()
    useInboxTerminal.setState({ layout })
  })

  it('shows the terminal again on a click', async () => {
    await act(async () => drawer()!.click())
    expect(useInboxFloatingTerminal.getState()).toMatchObject({ placement: 'bottom', visible: true })
  })

  it('names the panes that have names, and counts them when none has', async () => {
    const layout = useInboxTerminal.getState().layout
    const pane = layout.panes[0]!
    await act(async () => useInboxTerminal.setState({ layout: { ...layout, panes: [pane, { ...pane, terminalId: 'second' }] } }))
    expect(drawer()!.textContent).toContain('2 panes')
    await act(async () => useInboxTerminal.setState({ layout: { ...layout, panes: [{ ...pane, title: 'npm run dev' }, { ...pane, terminalId: 'second' }] } }))
    expect(drawer()!.textContent).toContain('npm run dev')
    expect(drawer()!.textContent).not.toContain('2 panes')
    await act(async () => useInboxTerminal.setState({ layout }))
  })

  it('lights up when an agent opens a terminal while it is hidden, then goes back to its panes', async () => {
    vi.useFakeTimers()
    try {
      expect(drawer()!.dataset.arrival).toBe('false')
      await act(async () => useInboxTerminal.setState({ agentArrivals: 1 }))
      expect(drawer()!.dataset.arrival).toBe('true')
      expect(drawer()!.textContent).toContain('Agent opened a terminal')
      expect(drawer()!.getAttribute('aria-label')).toBe('Agent opened a terminal. Show the terminal (F11)')
      await act(async () => { vi.advanceTimersByTime(AGENT_ARRIVAL_MS) })
      expect(drawer()!.dataset.arrival).toBe('false')
      expect(drawer()!.textContent).not.toContain('Agent opened a terminal')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not replay an arrival the person saw, once the terminal is hidden later', async () => {
    await bottom(true)
    await act(async () => useInboxTerminal.setState({ agentArrivals: 1 }))
    await bottom(false)
    expect(drawer()!.dataset.arrival).toBe('false')
  })

  it('says a command waits for approval until it is answered', async () => {
    await act(async () => useInboxTerminal.setState({ agentCommands: { p1: { command: 'npm run dev', from: null } } }))
    expect(drawer()!.dataset.waiting).toBe('true')
    expect(drawer()!.textContent).toContain('1 command to approve')
    await act(async () => useInboxTerminal.setState({ agentCommands: {} }))
    expect(drawer()!.dataset.waiting).toBe('false')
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
