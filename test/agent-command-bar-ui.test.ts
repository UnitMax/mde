// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentCommandBar } from '../src/renderer/components/inbox/AgentCommandBar'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useInboxTerminal.setState({ agentCommands: {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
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
