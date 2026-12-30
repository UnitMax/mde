// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChatCreateRequest,
  ChatDraft,
  ChatDraftRequest,
  ChatDraftChoice,
  ChatDraftList,
  ChatMessagesPage,
  ChatOptions,
  InboxFolder,
  InboxThread,
} from '../src/shared/types'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useInboxMcp } from '../src/renderer/store/inbox-mcp'
import { useWorkspace } from '../src/renderer/store/workspace'
import { messageInput, pressMessageKey, setMessageText } from './helpers/chat-input'

const roots: Root[] = []

const folder = (id: string, name: string): InboxFolder => ({
  id, name, directory: `/home/me/${name}`, target: { kind: 'native' }, createdAt: 1, lastActivityAt: 1, lastUsedAt: 1,
}) as InboxFolder
const app = folder('fld_app', 'app')
const docs = folder('fld_docs', 'docs')

const model = { id: 'free-1', providerId: 'opencode' }
const paid = { id: 'paid-1', providerId: 'opencode' }
const options: ChatOptions = {
  agents: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
  models: [
    { id: 'free-1', providerId: 'opencode', providerName: 'OpenCode', name: 'Free' },
    { id: 'paid-1', providerId: 'opencode', providerName: 'OpenCode', name: 'Paid' },
  ],
  defaultModel: model,
  defaultAgent: 'build',
  skills: [],
}
const repo = {
  repository: true,
  branch: 'main',
  branches: [{ name: 'main', remote: false }, { name: 'feature/login', remote: false }],
}

const existing: InboxThread = {
  id: 'ses_one', title: 'Add numbers', directory: '/home/me/app', target: { kind: 'native' },
  branch: 'main', model, status: 'idle', createdAt: 1, lastActivityAt: Date.now(), readAt: Date.now(), archived: false, folderId: 'fld_app',
}
const created: InboxThread = { ...existing, id: 'ses_new', title: 'Fix the login' }

/** What the main process keeps: a draft's text and the folder it was written for. */
let kept: Map<string, { text: string; folderId?: string; choice?: ChatDraftChoice; updatedAt: number }>
let clock: number

const draft = vi.fn(async (request: ChatDraftRequest): Promise<ChatDraft> => {
  const current = kept.get(request.key)
  if (request.action === 'text') {
    clock += 1
    kept.set(request.key, { text: request.text, folderId: request.folderId ?? current?.folderId, choice: request.choice ?? current?.choice, updatedAt: clock })
  }
  if ((request.action === 'load' || request.action === 'flush') && current && request.folderId) {
    kept.set(request.key, { ...current, folderId: request.folderId, choice: request.choice ?? current.choice })
  }
  if (request.action === 'clear') kept.delete(request.key)
  return { text: kept.get(request.key)?.text ?? '', revision: 1, attachments: [] }
})
const drafts = vi.fn(async (): Promise<ChatDraftList> => ({
  drafts: [...kept.entries()]
    .filter(([key, entry]) => key.startsWith('draft:') && entry.folderId && entry.text.trim())
    .map(([key, entry]) => ({ id: key.slice('draft:'.length), folderId: entry.folderId!, preview: entry.text, attachments: 0, updatedAt: entry.updatedAt, ...(entry.choice ? { choice: entry.choice } : {}) }))
    .sort((a, b) => b.updatedAt - a.updatedAt),
  threads: [...kept.entries()].filter(([key, entry]) => key.startsWith('thread:') && entry.text.trim()).map(([key]) => key.slice('thread:'.length)),
}))
const create = vi.fn(async (request: ChatCreateRequest): Promise<InboxThread> => {
  kept.delete(`draft:${request.draftId}`)
  return created
})
const setComposer = vi.fn(async (composer: unknown) => composer)
const page: ChatMessagesPage = { messages: [], older: null, running: false, pending: [] }
let git: { repository: boolean; branch: string | null; branches: { name: string; remote: boolean }[] }

const api = () => ({
  inbox: {
    setRead: vi.fn(async () => null),
    folders: vi.fn(async () => ({ folders: [app, docs], composer: { folderId: 'fld_app' } })),
    gitInfo: vi.fn(async () => git),
    setComposer,
    changes: vi.fn(),
    setArchived: vi.fn(async () => null),
    remove: vi.fn(),
  },
  clipboard: { writeText: vi.fn(async () => undefined), paste: vi.fn(async () => undefined) },
  chat: {
    draft,
    drafts,
    create,
    options: vi.fn(async () => options),
    messages: vi.fn(async () => page),
    requests: vi.fn(async () => ({ permissions: [], forms: [] })),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
  },
})

async function render(element: Parameters<Root['render']>[0]): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(element))
  return container
}

const q = (selector: string): HTMLElement | null => document.body.querySelector<HTMLElement>(selector)
const page_ = (): { id: string; opened: boolean } => useInboxDrafts.getState().page
const keyOf = (): `draft:${string}` => `draft:${page_().id}`
const text = (): string => messageInput(document.body).state.doc.toString()
const select = async (id: string | null): Promise<void> => { await act(async () => useWorkspace.getState().selectInboxThread(id)) }
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
/** Radix opens its menus on a pointer press; the keyboard route is what happy-dom supports reliably. */
const openMenu = async (trigger: Element): Promise<void> => {
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}
const chooseItem = async (label: string): Promise<void> => {
  const item = await vi.waitFor(() => {
    const found = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((entry) => entry.textContent?.includes(label))
    expect(found).toBeDefined()
    return found!
  })
  await act(async () => item.click())
}
/** Waits until the page knows its agent and model, which is when a draft is told how the thread would start. */
const pickersReady = async (): Promise<void> => {
  await vi.waitFor(() => expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Free'))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('api', api())
  for (const mock of [draft, drafts, create, setComposer]) mock.mockClear()
  kept = new Map()
  clock = 1_000
  git = { repository: false, branch: null, branches: [] }
  useInboxMcp.setState({ entries: {} })
  useWorkspace.setState({
    platform: { platform: 'darwin', isWindows: false },
    inboxThreads: [existing],
    selectedInboxThreadId: null,
    inboxCues: {},
  })
  useInboxChat.setState({
    folders: [app, docs], composer: { folderId: 'fld_app' }, foldersLoaded: true,
    options: {}, threads: {}, recent: [], titleRegenerations: {},
  })
  useInboxDrafts.setState({ drafts: [], page: { id: 'drf_first', opened: false } })
})
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('The new-thread page and its draft', () => {
  it('writes into a draft of its own, and says which folder it is for', async () => {
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(draft).toHaveBeenCalled())
    expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: 'draft:drf_first', action: 'load', folderId: 'fld_app' }))
    // Not the old draft of the folder.
    expect(draft.mock.calls.every(([request]) => request.key === 'draft:drf_first')).toBe(true)
    await setMessageText(messageInput(document.body), 'Fix the login')
    expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: 'draft:drf_first', action: 'text', text: 'Fix the login', folderId: 'fld_app' }))
  })

  it('keeps what is typed when the folder is changed, and moves the draft to the new folder', async () => {
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await setMessageText(messageInput(document.body), 'Fix the login')
    draft.mockClear()
    await act(async () => useInboxChat.getState().setComposer({ folderId: 'fld_docs' }))
    await vi.waitFor(() => expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: 'draft:drf_first', action: 'flush', folderId: 'fld_docs' })))
    expect(text()).toBe('Fix the login')
    expect(kept.get('draft:drf_first')?.folderId).toBe('fld_docs')
    // The same box went on, so nothing was read again for another draft.
    expect(draft.mock.calls.filter(([request]) => request.action === 'load')).toEqual([])
    await setMessageText(messageInput(document.body), 'Fix the login page')
    expect(draft).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'draft:drf_first', action: 'text', text: 'Fix the login page', folderId: 'fld_docs' }))
  })

  it('makes what was typed a draft of the sidebar’s when the page is left, and starts the next visit blank', async () => {
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await setMessageText(messageInput(document.body), 'Fix the login')
    expect(useInboxDrafts.getState().drafts).toEqual([])
    await select('ses_one')
    expect(page_()).not.toEqual({ id: 'drf_first', opened: false })
    expect(page_().opened).toBe(false)
    await vi.waitFor(() => expect(useInboxDrafts.getState().drafts.map((entry) => entry.id)).toEqual(['drf_first']))
    expect(useInboxDrafts.getState().drafts[0]).toMatchObject({ folderId: 'fld_app', preview: 'Fix the login' })
    // Back on the page: a blank box, for another draft.
    await select(null)
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await vi.waitFor(() => expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: keyOf(), action: 'load', folderId: 'fld_app' })))
    expect(keyOf()).not.toBe('draft:drf_first')
    expect(text()).toBe('')
  })

  it('leaves a page where nothing was typed out of the list', async () => {
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(draft).toHaveBeenCalled())
    await select('ses_one')
    await settle()
    expect(useInboxDrafts.getState().drafts).toEqual([])
  })

  it('shows a draft taken from the list, in its folder, to carry on with', async () => {
    kept.set('draft:drf_old', { text: 'Rewrite the parser', folderId: 'fld_docs', updatedAt: 500 })
    await render(createElement('div', null, createElement(InboxPanel), createElement(InboxThreadView)))
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_old"]')).not.toBeNull())
    await act(async () => q('[data-testid="inbox-draft-drf_old"]')!.click())
    await vi.waitFor(() => expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: 'draft:drf_old', action: 'load', folderId: 'fld_docs' })))
    await vi.waitFor(() => expect(text()).toBe('Rewrite the parser'))
    expect(useInboxChat.getState().composer.folderId).toBe('fld_docs')
    expect(q('[data-testid="inbox-folder-picker"]')?.textContent).toContain('docs')
    // More typed there goes to the same draft.
    await setMessageText(messageInput(document.body), 'Rewrite the parser in Rust')
    expect(draft).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'draft:drf_old', action: 'text', text: 'Rewrite the parser in Rust', folderId: 'fld_docs' }))
    expect(q('[data-testid="inbox-draft-drf_old"]')?.getAttribute('aria-current')).toBe('true')
  })

  it('has New thread set aside what is typed and show a blank page, with the first kept in the list', async () => {
    await render(createElement('div', null, createElement(InboxPanel), createElement(InboxThreadView)))
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await setMessageText(messageInput(document.body), 'Fix the login')
    expect(q('[data-testid="inbox-drafts-section"]')).toBeNull()
    await act(async () => q('[data-testid="inbox-new-thread-button"]')!.click())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_first"]')).not.toBeNull())
    await vi.waitFor(() => expect(text()).toBe(''))
    expect(page_().id).not.toBe('drf_first')
    // The old one is a click away, and the blank page does not disturb it.
    await setMessageText(messageInput(document.body), 'Second idea')
    expect(kept.get('draft:drf_first')?.text).toBe('Fix the login')
    expect(kept.get(keyOf())?.text).toBe('Second idea')
    await act(async () => q('[data-testid="inbox-new-thread-button"]')!.click())
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll('[data-testid^="inbox-draft-drf_"]')).filter((row) => !/-delete-/.test(row.getAttribute('data-testid')!))).toHaveLength(2))
    await act(async () => q('[data-testid="inbox-draft-drf_first"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Fix the login'))
  })

  it('starts the thread from the draft, which is then gone from the list', async () => {
    await render(createElement('div', null, createElement(InboxPanel), createElement(InboxThreadView)))
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await vi.waitFor(() => expect(q('[aria-label="Send"]')).not.toBeNull())
    await setMessageText(messageInput(document.body), 'Fix the login')
    // A draft taken from the list is spent the same way.
    const id = page_().id
    await vi.waitFor(() => expect((q('[aria-label="Send"]') as HTMLButtonElement).disabled).toBe(false))
    await act(async () => q('[aria-label="Send"]')!.click())
    await vi.waitFor(() => expect(create).toHaveBeenCalled())
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'fld_app', text: 'Fix the login', draftId: id }))
    await vi.waitFor(() => expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_new'))
    await vi.waitFor(() => expect(page_().id).not.toBe(id))
    await settle()
    expect(useInboxDrafts.getState().drafts).toEqual([])
    expect(q('[data-testid="inbox-drafts-section"]')).toBeNull()
  })
})

const withSidebar = (): ReturnType<typeof createElement> => createElement('div', null, createElement(InboxPanel), createElement(InboxThreadView))

describe('Starting threads in the background', () => {
  it('creates successive threads with fresh drafts and keeps the composer focused with the same choices', async () => {
    useInboxChat.setState({ composer: { folderId: 'fld_docs', agent: 'plan', model: paid } })
    for (const id of ['ses_background_one', 'ses_background_two']) {
      create.mockImplementationOnce(async (request) => {
        kept.delete(`draft:${request.draftId}`)
        return { ...created, id, folderId: 'fld_docs', status: 'working' }
      })
    }
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Paid'))
    const usedDrafts: string[] = []
    for (const [index, message] of ['Fix the login', 'Add a dark theme'].entries()) {
      const id = page_().id
      usedDrafts.push(id)
      await setMessageText(messageInput(document.body), message)
      await pressMessageKey(messageInput(document.body), 'Enter', index === 0 ? { ctrlKey: true } : { metaKey: true })
      await vi.waitFor(() => expect(page_().id).not.toBe(id))
      await vi.waitFor(() => expect(text()).toBe(''))
      expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
      expect(q('[data-testid="inbox-new-thread"]')).not.toBeNull()
      expect(q('[data-testid="inbox-folder-picker"]')?.textContent).toContain('docs')
      expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Plan')
      expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Paid')
      await vi.waitFor(() => expect(document.activeElement).toBe(messageInput(document.body).contentDOM))
      expect(create).toHaveBeenNthCalledWith(index + 1, {
        folderId: 'fld_docs', text: message, agent: 'plan', model: paid, draftId: id, attachmentIds: [], draftRevision: 1,
      })
    }
    expect(new Set(usedDrafts).size).toBe(2)
    expect(useWorkspace.getState().inboxThreads.map((thread) => thread.id)).toEqual(expect.arrayContaining(['ses_background_one', 'ses_background_two']))
    expect(q('[data-testid="inbox-thread-ses_background_one"]')).not.toBeNull()
    expect(q('[data-testid="inbox-thread-ses_background_two"]')).not.toBeNull()
    expect(useInboxDrafts.getState().drafts).toEqual([])
    expect(usedDrafts.every((id) => !kept.has(`draft:${id}`))).toBe(true)
  })

  it('consumes a reopened draft and keeps worktree settings ready with a fresh branch name', async () => {
    git = repo
    kept.set('draft:drf_tree', { text: 'Try it on a branch', folderId: 'fld_app', choice: { agent: 'build', model, worktree: { base: 'feature/login', branch: 'topic/x' } }, updatedAt: 900 })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_tree"]')).not.toBeNull())
    await act(async () => q('[data-testid="inbox-draft-drf_tree"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Try it on a branch'))
    await pickersReady()
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    await vi.waitFor(() => expect(page_().id).not.toBe('drf_tree'))
    await vi.waitFor(() => expect(text()).toBe(''))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'drf_tree', worktree: { base: 'feature/login', branch: 'topic/x' } }))
    expect(page_().opened).toBe(false)
    expect(q('[data-testid="inbox-draft-drf_tree"]')).toBeNull()
    expect(q('[data-testid="worktree-mode-picker"]')?.textContent).toBe('New worktree from feature/login')
    await openMenu(q('[data-testid="worktree-mode-picker"]')!)
    expect((q('[data-testid="worktree-branch-name"]') as HTMLInputElement).value).toBe('')
    await setMessageText(messageInput(document.body), 'Another task')
    expect(kept.get(keyOf())?.choice?.worktree).toEqual({ base: 'feature/login' })
  })

  it('keeps the draft and shows the error if creation fails', async () => {
    create.mockRejectedValueOnce(new Error('Model unavailable'))
    await render(createElement(InboxThreadView))
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Keep this task')
    const id = page_().id
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    await vi.waitFor(() => expect(q('[role="alert"]')?.textContent).toContain('Model unavailable'))
    expect(text()).toBe('Keep this task')
    expect(page_().id).toBe(id)
    expect(kept.get(keyOf())?.text).toBe('Keep this task')
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
  })

  it('opens a thread whose first message could not be sent so its draft can be retried', async () => {
    create.mockImplementationOnce(async (request) => {
      kept.delete(`draft:${request.draftId}`)
      kept.set('thread:ses_new', { text: request.text, updatedAt: clock })
      return { ...created, sendError: 'Could not send the first message. Your draft has been kept; try sending again.' }
    })
    await render(createElement(InboxThreadView))
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Retry this task')
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    await vi.waitFor(() => expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_new'))
    await vi.waitFor(() => expect(text()).toBe('Retry this task'))
    expect(q('[role="alert"]')?.textContent).toContain('Could not send the first message')
  })

  it('leaves a different draft opened while creation is pending alone', async () => {
    let finish!: (thread: InboxThread) => void
    create.mockImplementationOnce((request) => new Promise((resolve) => {
      finish = (thread) => { kept.delete(`draft:${request.draftId}`); resolve(thread) }
    }))
    kept.set('draft:drf_other', { text: 'Another idea', folderId: 'fld_app', updatedAt: 900 })
    await render(withSidebar())
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Start this task')
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    expect(create).toHaveBeenCalledTimes(1)
    await act(async () => q('[data-testid="inbox-draft-drf_other"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Another idea'))
    await act(async () => finish(created))
    expect(page_().id).toBe('drf_other')
    expect(text()).toBe('Another idea')
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    expect(useWorkspace.getState().inboxThreads.some((thread) => thread.id === created.id)).toBe(true)
  })
})

describe('How a draft would start', () => {
  it('is told to the draft once the agent and model are known, and not before', async () => {
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(draft).toHaveBeenCalled())
    // The first thing asked, before OpenCode has said what there is to choose from, carries no choice.
    expect(draft.mock.calls[0]![0]).not.toHaveProperty('choice')
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    expect(draft).toHaveBeenLastCalledWith({ key: 'draft:drf_first', action: 'text', text: 'Fix the login', folderId: 'fld_app', choice: { agent: 'build', model } })
    expect(kept.get('draft:drf_first')?.choice).toEqual({ agent: 'build', model })
  })

  it('follows the agent and the model when they are picked, with nothing else changed', async () => {
    await render(createElement(InboxThreadView))
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    draft.mockClear()
    // Build leaves the box's edge as it is; Plan wears its colour there.
    expect(q('[data-testid="chat-composer"]')?.hasAttribute('data-agent-tint')).toBe(false)
    await act(async () => q('[data-testid="chat-agent-plan"]')!.click())
    await vi.waitFor(() => expect(q('[data-testid="chat-composer"]')?.hasAttribute('data-agent-tint')).toBe(true))
    await vi.waitFor(() => expect(draft).toHaveBeenCalledWith(expect.objectContaining({ key: 'draft:drf_first', action: 'flush', choice: { agent: 'plan', model } })))
    expect(kept.get('draft:drf_first')).toMatchObject({ text: 'Fix the login', choice: { agent: 'plan', model } })
    await openMenu(q('[data-testid="chat-model-picker"]')!)
    await chooseItem('Paid')
    await vi.waitFor(() => expect(kept.get('draft:drf_first')?.choice).toEqual({ agent: 'plan', model: paid }))
  })

  it('brings a draft’s agent and model back when it is opened, whatever was chosen last elsewhere', async () => {
    kept.set('draft:drf_plan', { text: 'Plan the migration', folderId: 'fld_app', choice: { agent: 'plan', model: paid }, updatedAt: 900 })
    kept.set('draft:drf_build', { text: 'Fix the bug', folderId: 'fld_app', choice: { agent: 'build', model }, updatedAt: 800 })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_plan"]')).not.toBeNull())
    await act(async () => q('[data-testid="inbox-draft-drf_plan"]')!.click())
    await vi.waitFor(() => expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Plan'))
    expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Paid')
    await vi.waitFor(() => expect(text()).toBe('Plan the migration'))
    // The next one has its own, though the last pick elsewhere was Plan.
    useInboxChat.getState().setComposer({ agent: 'plan', model: paid })
    await act(async () => q('[data-testid="inbox-draft-drf_build"]')!.click())
    await vi.waitFor(() => expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Build'))
    expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Free')
    // Typing there keeps its choice, and the first one is left as it was.
    await vi.waitFor(() => expect(text()).toBe('Fix the bug'))
    await setMessageText(messageInput(document.body), 'Fix the bug today')
    expect(kept.get('draft:drf_build')?.choice).toEqual({ agent: 'build', model })
    expect(kept.get('draft:drf_plan')?.choice).toEqual({ agent: 'plan', model: paid })
  })

  it('leaves a draft without a choice following the last one made, and a blank page too', async () => {
    kept.set('draft:drf_old', { text: 'Before choices were kept', folderId: 'fld_app', updatedAt: 900 })
    useInboxChat.setState({ composer: { folderId: 'fld_app', agent: 'plan', model: paid } })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_old"]')).not.toBeNull())
    await vi.waitFor(() => expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Plan'))
    await act(async () => q('[data-testid="inbox-draft-drf_old"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Before choices were kept'))
    expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Plan')
    expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Paid')
  })

  it('falls back to the defaults for an agent or a model that OpenCode no longer offers', async () => {
    kept.set('draft:drf_gone', { text: 'Old', folderId: 'fld_app', choice: { agent: 'retired', model: { id: 'old-model', providerId: 'opencode' } }, updatedAt: 900 })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_gone"]')).not.toBeNull())
    await act(async () => q('[data-testid="inbox-draft-drf_gone"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Old'))
    expect(q('[data-testid="chat-agent-picker"] [aria-checked="true"]')?.textContent).toContain('Build')
    expect(q('[data-testid="chat-model-picker"]')?.textContent).toContain('Free')
    // What the draft now says is what is shown.
    await vi.waitFor(() => expect(kept.get('draft:drf_gone')?.choice).toEqual({ agent: 'build', model }))
  })

  describe('in a new worktree', () => {
    const modePicker = (): HTMLElement | null => q('[data-testid="worktree-mode-picker"]')
    const branchPicker = (): HTMLElement | null => q('[data-testid="worktree-branch-picker"]')
    /** The branch and the name are in the menu of the place. */
    const openPlace = async (): Promise<void> => { if (!branchPicker()) await openMenu(modePicker()!) }
    const branchName = (): HTMLInputElement => q('[data-testid="worktree-branch-name"]') as HTMLInputElement

    it('is remembered with the draft once chosen, with the branch it is cut from and the name typed', async () => {
      git = repo
      await render(createElement(InboxThreadView))
      await vi.waitFor(() => expect(modePicker()).not.toBeNull())
      await pickersReady()
      await setMessageText(messageInput(document.body), 'Fix the login')
      expect(kept.get('draft:drf_first')?.choice).toEqual({ agent: 'build', model })
      await openMenu(modePicker()!)
      await chooseItem('New worktree')
      await vi.waitFor(() => expect(kept.get('draft:drf_first')?.choice).toEqual({ agent: 'build', model, worktree: { base: 'main' } }))
      await openMenu(branchPicker()!)
      await chooseItem('feature/login')
      await vi.waitFor(() => expect(kept.get('draft:drf_first')?.choice?.worktree).toEqual({ base: 'feature/login' }))
      // A name that is not a branch name yet is kept as typed, and saving the text goes on.
      const input = branchName()
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'topic/')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await vi.waitFor(() => expect(kept.get('draft:drf_first')?.choice?.worktree).toEqual({ base: 'feature/login', branch: 'topic/' }))
      // Back in the folder itself, the draft says so.
      await openPlace()
      await chooseItem('This folder')
      await vi.waitFor(() => expect(kept.get('draft:drf_first')?.choice).toEqual({ agent: 'build', model }))
    })

    it('comes back when the draft is opened, and the page that follows starts in the folder', async () => {
      git = repo
      kept.set('draft:drf_tree', { text: 'Try it on a branch', folderId: 'fld_app', choice: { agent: 'build', model, worktree: { base: 'feature/login', branch: 'topic/x' } }, updatedAt: 900 })
      await render(withSidebar())
      await vi.waitFor(() => expect(q('[data-testid="inbox-draft-worktree-drf_tree"]')).not.toBeNull())
      expect(q('[data-testid="inbox-draft-worktree-drf_tree"]')?.getAttribute('title')).toContain('feature/login')
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('main'))
      await act(async () => q('[data-testid="inbox-draft-drf_tree"]')!.click())
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('topic/x from feature/login'))
      await openPlace()
      expect(branchPicker()?.textContent).toBe('Fromfeature/login')
      expect(branchName().value).toBe('topic/x')
      await vi.waitFor(() => expect(text()).toBe('Try it on a branch'))
      // Sending starts the thread there.
      await pickersReady()
      await vi.waitFor(() => expect((q('[aria-label="Send"]') as HTMLButtonElement).disabled).toBe(false))
      await act(async () => q('[aria-label="Send"]')!.click())
      await vi.waitFor(() => expect(create).toHaveBeenCalled())
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'drf_tree', worktree: { base: 'feature/login', branch: 'topic/x' } }))
    })

    it('starts a blank page in the folder itself, however the last one was set up', async () => {
      git = repo
      kept.set('draft:drf_tree', { text: 'Try it on a branch', folderId: 'fld_app', choice: { agent: 'build', model, worktree: { base: 'main' } }, updatedAt: 900 })
      await render(withSidebar())
      await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_tree"]')).not.toBeNull())
      await act(async () => q('[data-testid="inbox-draft-drf_tree"]')!.click())
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('New worktree from main'))
      await act(async () => q('[data-testid="inbox-new-thread-button"]')!.click())
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('main'))
      expect(kept.get('draft:drf_tree')?.choice?.worktree).toEqual({ base: 'main' })
    })

    it('uses Git’s default when the branch it was cut from is gone, and keeps the draft’s word until changed', async () => {
      git = repo
      kept.set('draft:drf_tree', { text: 'Try it', folderId: 'fld_app', choice: { agent: 'build', model, worktree: { base: 'deleted-branch' } }, updatedAt: 900 })
      await render(withSidebar())
      await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_tree"]')).not.toBeNull())
      await act(async () => q('[data-testid="inbox-draft-drf_tree"]')!.click())
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('New worktree from main'))
    })

    it('is dropped when the page is given another folder, whose branches are others', async () => {
      git = repo
      kept.set('draft:drf_tree', { text: 'Try it', folderId: 'fld_app', choice: { agent: 'build', model, worktree: { base: 'feature/login' } }, updatedAt: 900 })
      await render(withSidebar())
      await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_tree"]')).not.toBeNull())
      await act(async () => q('[data-testid="inbox-draft-drf_tree"]')!.click())
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('New worktree from feature/login'))
      await pickersReady()
      await act(async () => useInboxChat.getState().setComposer({ folderId: 'fld_docs' }))
      await vi.waitFor(() => expect(modePicker()?.textContent).toBe('main'))
      await vi.waitFor(() => expect(kept.get('draft:drf_tree')).toMatchObject({ folderId: 'fld_docs', choice: { agent: 'build', model } }))
      expect(kept.get('draft:drf_tree')?.choice).not.toHaveProperty('worktree')
    })

    it('is not remembered for a folder that is itself a worktree', async () => {
      git = repo
      const tree = { ...app, id: 'fld_tree', name: 'app · mde/1', worktree: { repository: '/home/me/app', root: '/home/me/app', branch: 'mde/1', base: 'main' } } as InboxFolder
      useInboxChat.setState({ folders: [app, docs, tree], composer: { folderId: 'fld_tree' } })
      kept.set('draft:drf_x', { text: 'Try it', folderId: 'fld_tree', choice: { agent: 'build', model, worktree: { base: 'main' } }, updatedAt: 900 })
      await render(withSidebar())
      await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_x"]')).not.toBeNull())
      await act(async () => q('[data-testid="inbox-draft-drf_x"]')!.click())
      await vi.waitFor(() => expect(q('[data-testid="worktree-fixed"]')).not.toBeNull())
      await pickersReady()
      await vi.waitFor(() => expect(kept.get('draft:drf_x')?.choice).toEqual({ agent: 'build', model }))
    })
  })
})

describe('Save as draft', () => {
  const button = (): HTMLButtonElement => q('[data-testid="chat-save-draft"]') as HTMLButtonElement
  const saved = (): HTMLElement | null => q('[data-testid="inbox-draft-saved"]')

  it('is offered once there is something to keep, and says which keys do it', async () => {
    await render(createElement(InboxThreadView))
    await pickersReady()
    expect(button()).toBeNull()
    await setMessageText(messageInput(document.body), '   ')
    expect(button()).toBeNull()
    await setMessageText(messageInput(document.body), 'Fix the login')
    await vi.waitFor(() => expect(button()).not.toBeNull())
    expect(button().getAttribute('aria-label')).toBe('Save as draft')
    expect(button().title).toBe('Save as draft (⌘S)')
  })

  it('says Ctrl where that is the key', async () => {
    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true }, wslAvailable: true })
    await render(createElement(InboxThreadView))
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    await vi.waitFor(() => expect(button()?.title).toBe('Save as draft (Ctrl+S)'))
  })

  it('sets what is typed aside, starts a blank page, and says where it went', async () => {
    await render(withSidebar())
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    const first = page_().id
    await act(async () => button().click())
    await vi.waitFor(() => expect(page_().id).not.toBe(first))
    await vi.waitFor(() => expect(text()).toBe(''))
    expect(kept.get(`draft:${first}`)?.text).toBe('Fix the login')
    await vi.waitFor(() => expect(q(`[data-testid="inbox-draft-${first}"]`)).not.toBeNull())
    expect(saved()?.getAttribute('role')).toBe('status')
    expect(saved()?.textContent).toContain('Saved as a draft')
    // The blank page is ready to write in, and has nothing to save yet.
    expect(button()).toBeNull()
  })

  it('does the same from the keyboard, with Cmd+S', async () => {
    await render(withSidebar())
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    const first = page_().id
    const event = await pressMessageKey(messageInput(document.body), 's', { metaKey: true })
    expect(event.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(page_().id).not.toBe(first))
    await vi.waitFor(() => expect(q(`[data-testid="inbox-draft-${first}"]`)).not.toBeNull())
    await setMessageText(messageInput(document.body), 'Second idea')
    const second = page_().id
    await pressMessageKey(messageInput(document.body), 'S', { metaKey: true })
    await vi.waitFor(() => expect(page_().id).not.toBe(second))
    await vi.waitFor(() => expect(q(`[data-testid="inbox-draft-${second}"]`)).not.toBeNull())
  })

  it('leaves other combinations with S alone, and does nothing on an empty box', async () => {
    await render(withSidebar())
    await pickersReady()
    const first = page_().id
    const empty = await pressMessageKey(messageInput(document.body), 's', { metaKey: true })
    expect(empty.defaultPrevented).toBe(true)
    await setMessageText(messageInput(document.body), 'Fix the login')
    for (const init of [{ metaKey: true, shiftKey: true }, { metaKey: true, altKey: true }, {}]) {
      const event = await pressMessageKey(messageInput(document.body), 's', init)
      expect(event.defaultPrevented).toBe(false)
    }
    await settle()
    expect(page_().id).toBe(first)
    expect(saved()).toBeNull()
    expect(text()).toBe('Fix the login')
  })

  it('goes away by itself after a few seconds', async () => {
    await render(withSidebar())
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Fix the login')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => button().click())
      await vi.waitFor(() => expect(saved()).not.toBeNull())
      await act(async () => { vi.advanceTimersByTime(3900) })
      expect(saved()).not.toBeNull()
      await act(async () => { vi.advanceTimersByTime(200) })
      expect(saved()).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('takes an opened draft away from the page too, and the draft stays in the list', async () => {
    kept.set('draft:drf_old', { text: 'Rewrite the parser', folderId: 'fld_app', updatedAt: 900 })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-draft-drf_old"]')).not.toBeNull())
    await act(async () => q('[data-testid="inbox-draft-drf_old"]')!.click())
    await vi.waitFor(() => expect(text()).toBe('Rewrite the parser'))
    await vi.waitFor(() => expect(button().disabled).toBe(false))
    await act(async () => button().click())
    await vi.waitFor(() => expect(text()).toBe(''))
    expect(page_().id).not.toBe('drf_old')
    expect(kept.get('draft:drf_old')?.text).toBe('Rewrite the parser')
    expect(q('[data-testid="inbox-draft-drf_old"]')?.getAttribute('aria-current')).toBeNull()
  })

  it('is not in the box of an existing thread, whose text is kept as it is typed', async () => {
    useWorkspace.setState({ selectedInboxThreadId: 'ses_one' })
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(q('[data-testid="chat-input"]')).not.toBeNull())
    expect(button()).toBeNull()
    // Cmd+S is nothing there.
    const event = await pressMessageKey(messageInput(document.body), 's', { metaKey: true })
    expect(event.defaultPrevented).toBe(false)
  })
})

describe('A thread with an unsent message', () => {
  it('is marked in the sidebar once the thread is left, and not while it is open', async () => {
    useWorkspace.setState({ selectedInboxThreadId: 'ses_one' })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] .cm-content')).not.toBeNull())
    await setMessageText(messageInput(document.body), 'And then add a test')
    // Its box is in front of you, so the row has nothing to add.
    expect(q('[data-testid="inbox-thread-draft-ses_one"]')).toBeNull()
    expect(kept.get('thread:ses_one')?.text).toBe('And then add a test')
    await select(null)
    await vi.waitFor(() => expect(q('[data-testid="inbox-thread-draft-ses_one"]')).not.toBeNull())
    expect(q('[data-testid="inbox-thread-draft-ses_one"] [aria-label="Unsent message"]')).not.toBeNull()
    // Opening it again shows its text, and takes the marker away.
    await select('ses_one')
    await vi.waitFor(() => expect(text()).toBe('And then add a test'))
    expect(q('[data-testid="inbox-thread-draft-ses_one"]')).toBeNull()
  })

  it('loses the mark when the message is sent or the box is emptied', async () => {
    kept.set('thread:ses_one', { text: 'Unsent', updatedAt: 1 })
    await render(withSidebar())
    await vi.waitFor(() => expect(q('[data-testid="inbox-thread-ses_one"]')).not.toBeNull())
    await vi.waitFor(() => expect(q('[data-testid="inbox-thread-draft-ses_one"]')).not.toBeNull())
    await select('ses_one')
    await vi.waitFor(() => expect(text()).toBe('Unsent'))
    await setMessageText(messageInput(document.body), '')
    await select(null)
    await vi.waitFor(() => expect(useInboxDrafts.getState().threadDrafts).toEqual([]))
    expect(q('[data-testid="inbox-thread-draft-ses_one"]')).toBeNull()
  })
})

describe('Sandbox draft destinations', () => {
  const existing = 'sbx0123456789ab'
  const sandbox = { base: 'feature/login', stack: 'custom:go' } as const
  const summary = { sandboxId: existing, folderId: app.id, stack: 'base', branch: 'mde/sandbox-test', containers: 'running', threadIds: [] }
  const problem = () => q('[data-testid="sandbox-destination"]')
  const mode = () => q('[data-testid="worktree-mode-picker"]')
  const sandboxApi = () => ({
    availability: vi.fn(async () => ({ available: true, configured: true })),
    models: vi.fn(async () => [{ id: 'company', name: 'Company', models: [{ id: 'original' }] }]),
    list: vi.fn(async () => [summary]),
    // The thread list and the Sandboxes button follow which sandboxes run.
    onChanged: () => () => undefined,
    settings: vi.fn(async () => ({
      recipes: [{ id: 'go', name: 'Go' }],
      endpoints: [{ id: 'company', name: 'Company', models: [{ id: 'coder' }] }],
    })),
  })
  let checks: ReturnType<typeof sandboxApi>
  beforeEach(() => {
    git = repo
    checks = sandboxApi()
    vi.stubGlobal('api', { ...api(), sandbox: checks })
  })

  function restore(target: ChatDraftChoice['sandbox'], folderId = app.id) {
    const id = 'drf_box'
    const choice = { sandbox: target }
    kept.set('draft:' + id, { text: 'Isolate this', folderId, choice, updatedAt: 900 })
    useInboxDrafts.setState({ page: { id, folderId, opened: true, choice } })
  }

  it('reads the latest sandbox selection before opening a stale sidebar row', async () => {
    const entry = { text: 'Isolate this', folderId: app.id, updatedAt: 900 }
    kept.set('draft:drf_box', entry)
    await render(withSidebar())
    const row = await vi.waitFor(() => {
      const item = q('[data-testid="inbox-draft-drf_box"]')
      expect(item).not.toBeNull()
      return item!
    })
    kept.set('draft:drf_box', { ...entry, choice: { sandbox } })
    await act(async () => row.click())
    await vi.waitFor(() => expect(mode()?.textContent).toBe('New sandbox from feature/login'))
    expect(kept.get(keyOf())?.choice?.sandbox).toEqual(sandbox)
  })

  it('saves a selected stack and branch and reopens them through the sidebar for background send', async () => {
    await render(withSidebar())
    await pickersReady()
    await setMessageText(messageInput(document.body), 'Isolate this')
    await openMenu(mode()!)
    await chooseItem('Sandbox')
    await vi.waitFor(() => expect(problem()).toBeNull())
    await openMenu(q('[data-testid="sandbox-stack-picker"]')!)
    await chooseItem('Go')
    await openMenu(q('[data-testid="worktree-branch-picker"]')!)
    await chooseItem('feature/login')
    expect(kept.get(keyOf())?.choice?.sandbox).toEqual(sandbox)
    await pressMessageKey(messageInput(document.body), 's', { metaKey: true })
    await vi.waitFor(() => expect(mode()?.textContent).toBe('main'))
    await act(async () => q('[data-testid="inbox-draft-drf_first"]')!.click())
    await vi.waitFor(() => expect(mode()?.textContent).toBe('New sandbox from feature/login'))
    await openMenu(mode()!)
    expect(q('[data-testid="worktree-branch-picker"]')?.textContent).toContain('feature/login')
    expect(q('[data-testid="sandbox-stack-picker"]')?.textContent).toContain('Go')
    await pressMessageKey(messageInput(document.body), 'Enter', { ctrlKey: true })
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0]).toMatchObject({ sandbox, model: { id: 'coder', providerId: 'company' } })
  })

  it('blocks Enter, background send and /goal until Git and sandbox discovery both finish', async () => {
    restore({ existing })
    let finishGit!: (result: typeof repo) => void
    let finishList!: (items: typeof summary[]) => void
    vi.mocked(window.api.inbox.gitInfo).mockImplementationOnce(() => new Promise((resolve) => { finishGit = resolve }))
    checks.list.mockImplementationOnce(() => new Promise((resolve) => { finishList = resolve }))
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(text()).toBe('Isolate this'))
    expect(problem()?.textContent).toContain('Checking')
    const box = messageInput(document.body)
    await pressMessageKey(box, 'Enter')
    await pressMessageKey(box, 'Enter', { ctrlKey: true })
    await setMessageText(box, '/goal Keep isolated')
    await pressMessageKey(box, 'Enter')
    expect(text()).toBe('/goal Keep isolated')
    expect(kept.get(keyOf())?.choice?.sandbox).toEqual({ existing })
    await act(async () => finishGit(repo))
    await vi.waitFor(() => expect(checks.list).toHaveBeenCalled())
    await pressMessageKey(box, 'Enter')
    expect(create).not.toHaveBeenCalled()
    await act(async () => finishList([summary]))
    await vi.waitFor(() => expect(problem()).toBeNull())
    await pressMessageKey(box, 'Enter')
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0]).toMatchObject({ goal: true, text: 'Keep isolated', sandbox: { existing }, model: { id: 'original', providerId: 'company' } })
  })

  it('keeps the existing ID if the sandbox is deleted until a new sandbox is explicitly chosen', async () => {
    restore({ existing })
    checks.list.mockResolvedValue([])
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(problem()?.textContent).toContain('no longer available'))
    await pressMessageKey(messageInput(document.body), 'Enter')
    expect(create).not.toHaveBeenCalled()
    expect(kept.get(keyOf())?.choice?.sandbox).toEqual({ existing })
    expect(mode()?.textContent).toBe('Choose a sandbox')
    await openMenu(mode()!)
    const picker = q('[data-testid="sandbox-choice"]')!
    expect(picker.textContent).toContain('Choose sandbox')
    await openMenu(picker)
    await chooseItem('New sandbox')
    await pressMessageKey(messageInput(document.body), 'Enter')
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0].sandbox).toEqual({ base: 'main', stack: 'base' })
  })

  it('keeps a removed project’s draft untargeted until the user chooses the folder itself', async () => {
    restore(sandbox, 'fld_removed')
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(problem()?.textContent).toContain('another project'))
    await pressMessageKey(messageInput(document.body), 'Enter')
    expect(create).not.toHaveBeenCalled()
    expect(kept.get(keyOf())).toMatchObject({ folderId: 'fld_removed', choice: { sandbox } })
    await act(async () => q('[data-testid="sandbox-use-host"]')!.click())
    await pickersReady()
    await pressMessageKey(messageInput(document.body), 'Enter')
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0]).toMatchObject({ folderId: app.id, text: 'Isolate this' })
    expect(create.mock.calls[0]![0].sandbox).toBeUndefined()
  })

  it.each(['git', 'list', 'settings', 'availability', 'missing', 'unknown', 'models', 'removed-provider', 'branch', 'recipe'])('keeps the draft blocked after a %s failure', async (failure) => {
    const target = ['missing', 'unknown', 'models', 'removed-provider'].includes(failure) ? { existing } : sandbox
    if (failure === 'models') checks.models.mockRejectedValue(new Error('Read failed'))
    if (failure === 'removed-provider') checks.models.mockResolvedValue([{ id: 'old', name: 'Old', models: [{ id: 'original' }] }])
    restore(target)
    if (failure === 'git') vi.mocked(window.api.inbox.gitInfo).mockRejectedValueOnce(new Error('Git failed'))
    if (failure === 'list' || failure === 'settings' || failure === 'availability') checks[failure].mockRejectedValue(new Error('Unavailable'))
    if (failure === 'branch') git = { ...repo, branches: [{ name: 'main', remote: false }] }
    if (failure === 'recipe') checks.settings.mockResolvedValue({ ...await checks.settings(), recipes: [] })
    if (failure === 'missing' || failure === 'unknown') checks.list.mockResolvedValue([{ ...summary, containers: failure }])
    await render(createElement(InboxThreadView))
    await vi.waitFor(() => expect(problem()?.querySelector('[role="alert"]')).toBeTruthy())
    const box = messageInput(document.body)
    await pressMessageKey(box, 'Enter')
    await setMessageText(box, '/goal Stay here')
    await pressMessageKey(box, 'Enter')
    expect(create).not.toHaveBeenCalled()
    expect(text()).toBe('/goal Stay here')
    expect(kept.get(keyOf())?.choice?.sandbox).toEqual(target)
  })

  it('opens the requested sandbox from a blank host page and keeps it blocked on a project switch', async () => {
    await render(createElement(InboxThreadView))
    await pickersReady()
    await act(async () => useInboxDrafts.getState().openInSandbox(app.id, existing))
    await vi.waitFor(() => expect(mode()?.getAttribute('title')).toBe('Works in the sandbox on mde/sandbox-test'))
    await openMenu(mode()!)
    expect(q('[data-testid="sandbox-joined-branch"]')?.textContent).toBe('Works on mde/sandbox-test.')
    await setMessageText(messageInput(document.body), 'Keep this in the sandbox')
    await act(async () => useInboxChat.getState().setComposer({ folderId: docs.id }))
    expect(problem()?.textContent).toContain('another project')
    await pressMessageKey(messageInput(document.body), 'Enter')
    expect(create).not.toHaveBeenCalled()
    expect(kept.get(keyOf())).toMatchObject({ folderId: app.id, choice: { sandbox: { existing } } })
  })
})
