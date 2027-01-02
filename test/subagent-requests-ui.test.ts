// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SubagentRequests } from '../src/renderer/components/inbox/SubagentView'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import type { ChatPermission } from '../src/shared/types'

const permission = (id: string, sessionId?: string): ChatPermission => ({
  id, action: 'shell', resources: [`echo ${id}`], revision: `rev-${id}`, ...(sessionId ? { subagent: { sessionId, title: sessionId } } : {}),
})
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('shows what subagents ask in a subagent\'s view, its own first, and answers it there', async () => {
  const replyPermission = vi.fn(async () => {})
  useInboxChat.setState({
    replyPermission,
    threads: { ses_one: { requests: { permissions: [permission('thread'), permission('other', 'ses_b'), permission('own', 'ses_a')], forms: [] } } as never },
  })
  await act(async () => root.render(createElement(SubagentRequests, { threadId: 'ses_one', sessionId: 'ses_a' })))
  const cards = Array.from(container.querySelectorAll('[data-subagent]'))
  expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual(['chat-permission-own', 'chat-permission-other'])
  expect(container.textContent).not.toContain('echo thread')
  const allow = Array.from(cards[0]!.querySelectorAll('button')).find((button) => button.textContent?.includes('Allow once'))!
  await act(async () => allow.click())
  expect(replyPermission).toHaveBeenCalledWith('ses_one', 'own', 'once', 'rev-own')
})
