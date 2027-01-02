// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenCodeData, StoredData, StoredDraftSize } from '../src/shared/stored-data'
import type { ChatDraftRequest, InboxThread } from '../src/shared/types'
import { SettingsDialog } from '../src/renderer/components/SettingsDialog'
import { useSideChats } from '../src/renderer/store/side-chats'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useWorkspace } from '../src/renderer/store/workspace'

vi.mock('../src/renderer/terminal/sessions', () => ({ applyTerminalSettings: vi.fn(), fitSession: () => ({ cols: 80, rows: 24 }), getSession: () => undefined }))

const full: StoredData = {
  drafts: { count: 2, files: 3, bytes: 3 * 1024 * 1024 },
  sideChats: { count: 4, threads: 2, bytes: 2048 },
  threads: { count: 12, bytes: 1024 },
  todo: { tasks: 1, automations: 0, bytes: 512 },
  browser: { pages: 3, bytes: 1024 * 1024 },
  keys: { reviewer: 1, sandboxes: 1 },
  damaged: [{ name: 'mde.db.damaged-17', bytes: 4096 }],
  earlier: [],
  sandboxes: 1,
}
const empty: StoredData = {
  drafts: { count: 0, files: 0, bytes: 0 }, sideChats: { count: 0, threads: 0, bytes: 0 }, threads: { count: 0, bytes: 0 },
  todo: { tasks: 0, automations: 0, bytes: 0 }, browser: { pages: 0, bytes: 0 }, keys: { reviewer: 0, sandboxes: 0 }, damaged: [], earlier: [], sandboxes: 0,
}
const messages: StoredDraftSize[] = [
  { key: 'draft:drf_1', preview: 'Customer logs', files: 2, attachmentName: 'a.log', bytes: 3 * 1024 * 1024, folderId: 'fld_app', updatedAt: Date.now() - 86_400_000 * 3 },
  { key: 'thread:ses_one', preview: '', files: 1, attachmentName: 'shot.png', bytes: 2048 },
]

let root: Root
let stored: StoredData
let places: OpenCodeData[]
let unsent: StoredDraftSize[]
const read = vi.fn(async () => stored)
const openCode = vi.fn(async () => places)
const clearSideChats = vi.fn(async () => { stored = { ...stored, sideChats: empty.sideChats } })
const removeDamaged = vi.fn(async () => { stored = { ...stored, damaged: [] } })
const removeEarlier = vi.fn(async ({ place }: { place: string }) => { stored = { ...stored, earlier: stored.earlier.filter((item) => item.place !== place) } })
const revealOpenCode = vi.fn(async () => undefined)
const draft = vi.fn(async (request: ChatDraftRequest) => { unsent = unsent.filter((item) => item.key !== request.key); return { text: '', revision: 0, attachments: [] } })

const q = (selector: string): HTMLElement | null => document.body.querySelector<HTMLElement>(selector)
const row = (id: string): string => q(`[data-testid="${id}"]`)?.textContent ?? ''
const click = (element: HTMLElement | null | undefined): Promise<void> => act(async () => element!.click())
const button = (scope: string, name: string): HTMLElement | undefined =>
  Array.from(document.body.querySelectorAll<HTMLElement>(`${scope} button`)).find((item) => item.textContent === name)

async function show(platform: 'darwin' | 'win32' | 'linux' = 'darwin'): Promise<void> {
  useWorkspace.setState({ platform: { platform, isWindows: platform === 'win32' } as never, settingsDialog: { open: true, section: 'stored-data' } })
  await act(async () => root.render(createElement(SettingsDialog)))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  stored = full
  unsent = messages
  places = [{ target: { kind: 'native' }, state: 'measured', bytes: 32 * 1024 * 1024 }]
  const known: Record<string, Record<string, unknown>> = {
    storedData: { read, openCode, clearSideChats, removeDamaged, removeEarlier, revealOpenCode, drafts: async () => unsent, reveal: vi.fn(async () => undefined) },
    chat: { draft, drafts: async () => ({ drafts: [], threads: [] }) },
  }
  vi.stubGlobal('api', new Proxy(known, {
    get: (target, area: string) => target[area] ?? new Proxy({}, {
      get: (_inner, name: string) => name.startsWith('on') ? () => () => undefined : () => Promise.reject(new Error('Not in this test.')),
    }),
  }))
  useWorkspace.setState({ inboxThreads: [{ id: 'ses_one', title: 'Fix login', folderId: 'fld_app', target: { kind: 'native' } } as InboxThread] })
  useInboxChat.setState({ folders: [{ id: 'fld_app', name: 'web-app' }] as never, draftReloads: {} })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Settings, Stored data', () => {
  it('says how much there is of each kind, and offers only what can be done', async () => {
    await show()
    expect(q('[data-testid="stored-total"]')!.textContent).toBe('4.0 MB kept by MDE')
    expect(row('stored-drafts')).toBe('Unsent messages2 messages with copies of 3 files3.0 MBReview…')
    expect(row('stored-side-chats')).toContain('4 in 2 threads.')
    expect(row('stored-threads')).toBe('Thread detailsTitles, previews, review decisions and teamwork of 12 threads1.0 KB')
    expect(row('stored-todo')).toContain('1 to-do and 0 automations')
    expect(row('stored-keys')).toContain('2 API keys and passwords, encrypted by your system')
    expect(row('stored-opencode')).toContain('32.0 MB')
    expect(row('stored-sandboxes')).toContain('One, with its own')
    await click(button('[data-testid="stored-keys"]', 'Sandboxes'))
    expect(q('[role="tab"][aria-selected="true"]')?.textContent).toBe('Sandboxes')
  })

  it('has nothing to press where nothing is stored', async () => {
    stored = empty
    await show()
    expect(row('stored-drafts')).toContain('None')
    for (const id of ['stored-drafts', 'stored-side-chats', 'stored-browser', 'stored-keys']) expect(q(`[data-testid="${id}"] button`)).toBeNull()
    expect(q('[data-testid="stored-damaged"]')).toBeNull()
    expect(q('[data-testid="stored-sandboxes"]')).toBeNull()
  })

  it('names each WSL distribution, and says why one is not measured', async () => {
    places = [{ target: { kind: 'wsl', distro: 'Ubuntu' }, state: 'measured', bytes: 1024 }, { target: { kind: 'wsl', distro: 'Debian' }, state: 'stopped', bytes: 0 }]
    await show('win32')
    const rows = Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="stored-opencode"]'))
    expect(rows.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Conversations in Ubuntu'), expect.stringContaining('WSL is not running'),
    ])
    expect(rows[1]!.querySelector('button')).toBeNull()
    await click(rows[0]!.querySelector('button'))
    expect(revealOpenCode).toHaveBeenCalledWith({ kind: 'wsl', distro: 'Ubuntu' })
  })

  it('says nothing about OpenCode where the Inbox does not run', async () => {
    await show('linux')
    expect(q('[data-testid="stored-opencode"]')).toBeNull()
    expect(openCode).not.toHaveBeenCalled()
  })

  it('deletes side questions and damaged copies only after asking, and measures again', async () => {
    useSideChats.setState({ threads: { ses_one: { turns: [{ id: 'a', chatId: 'c', question: 'Q', answer: 'A', askedAt: 1 }], asking: {}, open: 'c', quotes: {}, drafts: {}, unseen: [] } } })
    await show()
    await click(q('[data-testid="stored-side-chats-clear"]'))
    expect(clearSideChats).not.toHaveBeenCalled()
    await click(q('[data-testid="stored-confirm"]'))
    expect(clearSideChats).toHaveBeenCalledOnce()
    // An open thread does not go on showing them.
    expect(useSideChats.getState().threads.ses_one!.turns).toEqual([])
    expect(row('stored-side-chats')).toContain('None')
    await click(button('[data-testid="stored-damaged"]', 'Delete…'))
    removeDamaged.mockRejectedValueOnce(new Error('The file is in use.'))
    await click(q('[data-testid="stored-confirm"]'))
    expect(q('[role="alertdialog"] [role="alert"]')?.textContent).toBe('The file is in use.')
    await click(q('[data-testid="stored-confirm"]'))
    expect(removeDamaged).toHaveBeenLastCalledWith({ name: 'mde.db.damaged-17' })
    expect(q('[data-testid="stored-damaged"]')).toBeNull()
  })

  it('shows what an earlier version left in each place, and deletes one after asking', async () => {
    stored = { ...empty, earlier: [{ place: 'data', bytes: 2048 }, { place: 'roaming', bytes: 1024 * 1024 }] }
    await show('win32')
    const rows = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="stored-earlier"]'))
    expect(q('[data-testid="stored-total"]')!.textContent).toBe('1.0 MB kept by MDE')
    expect(rows().map((item) => item.textContent)).toEqual([expect.stringContaining('2.0 KB'), expect.stringContaining('%APPDATA%\\mde')])
    await click(rows()[1]!.querySelector('button'))
    expect(removeEarlier).not.toHaveBeenCalled()
    expect(q('[role="alertdialog"]')!.textContent).toContain('with everything in it')
    await click(q('[data-testid="stored-confirm"]'))
    expect(removeEarlier).toHaveBeenCalledExactlyOnceWith({ place: 'roaming' })
    expect(rows()).toHaveLength(1)
  })

  it('lists the unsent messages, and deletes the chosen ones after a second press', async () => {
    await show()
    await click(q('[data-testid="stored-drafts-review"]'))
    const rows = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="stored-draft"]'))
    expect(rows().map((item) => item.querySelector('label')!.textContent)).toEqual([
      'Customer logsweb-app · new thread · 2 files · 3d3.0 MB', 'shot.pngweb-app · in “Fix login” · 1 file2.0 KB',
    ])
    const remove = q('[data-testid="stored-drafts-delete"]') as HTMLButtonElement
    expect(remove.disabled).toBe(true)
    for (const item of rows()) await click(item.querySelector('input'))
    expect(remove.textContent).toBe('Delete 2 messages…')
    await click(remove)
    expect(draft).not.toHaveBeenCalled()
    expect(q('[data-testid="stored-drafts-dialog"]')!.textContent).toContain('cannot be undone')
    await click(remove)
    expect(draft.mock.calls.map(([request]) => request)).toEqual([{ key: 'draft:drf_1', action: 'clear' }, { key: 'thread:ses_one', action: 'clear' }])
    expect(rows()).toEqual([])
    // The thread's box reads its draft again, but does not take the keyboard.
    expect(useInboxChat.getState().draftReloads.ses_one).toEqual({ id: 1, caret: null })
  })

  it('opens a message where it was written', async () => {
    const open = vi.spyOn(useInboxDrafts.getState(), 'open').mockImplementation(async () => undefined)
    await show()
    await click(q('[data-testid="stored-drafts-review"]'))
    await click(q('[aria-label="Open “shot.png”"]'))
    expect(useWorkspace.getState()).toMatchObject({ selectedInboxThreadId: 'ses_one', settingsDialog: { open: false } })
    open.mockRestore()
  })
})
