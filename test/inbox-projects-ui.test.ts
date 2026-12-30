// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { InboxProjectsDialog, type ProjectsDialogStart } from '../src/renderer/components/inbox/InboxProjectsDialog'
import { worktreeFacts, worktreeStanding } from '../src/renderer/lib/inbox-worktrees'
import { ProjectIcon } from '../src/renderer/components/inbox/ProjectIcon'
import { InboxSidebarTools } from '../src/renderer/components/inbox/InboxSidebarTools'
import { useLiveView } from '../src/renderer/store/live-view'
import { useInboxAutomations } from '../src/renderer/store/inbox-automations'
import { useInboxSavedPermissions } from '../src/renderer/store/inbox-saved-permissions'
import { useToasts } from '../src/renderer/store/toasts'
import { INBOX_FOLDER_SYMBOLS } from '../src/shared/inbox-folder-icons'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import type {
  InboxAddFolderRequest,
  InboxFolder,
  InboxFolderIcon,
  InboxFolderSymbol,
  InboxThread,
  InboxUpdateFolderRequest,
  InboxWorktreeEntry,
  InboxWorktreeRemoveRequest,
} from '../src/shared/types'

function folder(id: string, name: string, overrides: Partial<InboxFolder> = {}): InboxFolder {
  return { id, name, directory: `/home/me/${name}`, target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1, ...overrides }
}

function thread(id: string, overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id, title: `Thread ${id}`, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
    createdAt: 1, lastActivityAt: Date.now() - 60_000, readAt: Date.now(), archived: false, status: 'completed',
    ...overrides,
  }
}

const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/ab12cd34', branch: 'mde/ab12cd34', base: 'main' }
const app = folder('fld_app', 'app')
const docs = folder('fld_docs', 'docs', { icon: { kind: 'symbol', id: 'book', color: 'teal' } })
const tree = folder('fld_tree', 'app · mde/ab12cd34', { directory: worktree.root, worktree })

describe('ProjectIcon', () => {
  const markup = (icon?: InboxFolderIcon, size?: 'sm' | 'md' | 'lg', name?: string): string =>
    renderToStaticMarkup(createElement(ProjectIcon, { icon, size, name }))

  it('draws a different picture for every built-in icon, and the plain folder when there is none', () => {
    // Without its own marker, so only what is drawn is compared: a wrong id-to-drawing mapping shows up as a repeat.
    const drawn = (id: InboxFolderSymbol): string => markup({ kind: 'symbol', id }).replace(/ data-icon="[^"]*"/, '')
    expect(new Set(INBOX_FOLDER_SYMBOLS.map((option) => drawn(option.id))).size).toBe(INBOX_FOLDER_SYMBOLS.length)
    const picture = (html: string): string => html.slice(html.indexOf('<svg'))
    expect(picture(markup(undefined))).toBe(picture(drawn('folder')))
  })

  it('stands a picture on a ground of its own, of the color chosen, or, for the plain folder, of the project\'s name', () => {
    const ground = (html: string): string => /--tile:([^";]*)[";]/.exec(html)![1]!
    expect(ground(markup({ kind: 'symbol', id: 'bug' }))).not.toBe(ground(markup({ kind: 'symbol', id: 'rocket' })))
    expect(ground(markup({ kind: 'symbol', id: 'bug' }, 'md', 'app'))).toBe(ground(markup({ kind: 'symbol', id: 'bug' }, 'md', 'docs')))
    expect(ground(markup({ kind: 'symbol', id: 'bug', color: 'red' }))).toBe('#ef4444')
    expect(ground(markup(undefined, 'md', 'app'))).not.toBe(ground(markup(undefined, 'md', 'docs')))
    expect(ground(markup(undefined, 'md', ''))).toBe('oklch(0.6 0.02 260)')
    expect(markup({ kind: 'symbol', id: 'bug' }, 'sm')).toContain('--tile-size:0.75rem')
    expect(markup({ kind: 'symbol', id: 'bug' }, 'lg')).toContain('--tile-size:1.25rem')
  })

  it('shows an emoji as text that assistive technology skips, and never as markup', () => {
    const html = markup({ kind: 'emoji', emoji: '🚀' })
    expect(html).toContain('>🚀</span>')
    expect(html).toContain('aria-hidden="true"')
    expect(markup({ kind: 'emoji', emoji: '<b>x</b>' })).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
})

describe('ProjectIcon monogram', () => {
  const markup = (icon: InboxFolderIcon, name: string): string =>
    renderToStaticMarkup(createElement(ProjectIcon, { icon, name }))

  it('letters itself from the project name and hues itself from it, so a rename changes both', () => {
    const html = markup({ kind: 'monogram' }, 'OpenCode')
    expect(html).toContain('data-icon="monogram"')
    expect(html).toContain('>OC</span>')
    expect(html).toMatch(/--project-mark-hue:\d+/)
    expect(markup({ kind: 'monogram' }, 'my app')).toContain('>MA</span>')
  })

  it('uses letters and a tint set by hand instead', () => {
    const html = markup({ kind: 'monogram', text: 'Xy', color: 'red' }, 'OpenCode')
    expect(html).toContain('>Xy</span>')
    expect(html).toContain('--project-mark-color:#ef4444')
    expect(html).toContain('data-tinted="true"')
    expect(html).not.toContain('--project-mark-hue')
  })
})

describe('Inbox project manager', () => {
  let root: Root
  let container: HTMLDivElement
  const addFolder = vi.fn()
  const updateFolder = vi.fn()
  const removeFolder = vi.fn()
  const folderStatus = vi.fn()
  const gitInfo = vi.fn()
  const savedPermissions = vi.fn(async () => ({ permissions: [] }))

  const q = (testId: string): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  const all = (testId: string): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
  const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
  const click = async (element: Element | null): Promise<void> => {
    if (!element) throw new Error('Nothing to click')
    await act(async () => (element as HTMLElement).click())
  }
  const type = async (input: HTMLInputElement, value: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
    )
    if (!found) throw new Error(`No button ${label}`)
    return found
  }
  const names = (): string[] => all('inbox-project-row-name').map((item) => item.textContent ?? '')
  const row = (name: string): HTMLElement => {
    const found = all('inbox-project-row').find((item) => item.querySelector('[data-testid="inbox-project-row-name"]')?.textContent === name)
    if (!found) throw new Error(`No project ${name}`)
    return found
  }
  const rowIcon = (name: string): string | null | undefined => row(name).querySelector('[data-testid="project-icon"]')?.getAttribute('data-icon')
  const nameField = (): HTMLInputElement => q('inbox-project-name-field') as HTMLInputElement
  const rename = async (value: string): Promise<void> => {
    await act(async () => nameField().focus())
    await type(nameField(), value)
  }
  const press = async (element: Element, key: string): Promise<void> => {
    await act(async () => { element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  }
  /** Opens the ⋯ menu, which Radix does on pointerdown. */
  const menu = async (): Promise<void> => {
    await act(async () => { q('inbox-project-more')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })) })
  }
  const askRemove = async (name: string): Promise<void> => {
    await click(row(name))
    await menu()
    await click(q('inbox-project-remove-button'))
  }
  const open = async (): Promise<void> => {
    await act(async () => root.render(createElement(InboxProjectsDialog, { open: true, onOpenChange })))
    await settle()
  }
  const onOpenChange = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('api', { inbox: { addFolder, updateFolder, removeFolder, folderStatus, gitInfo, worktrees: vi.fn(async () => []) }, chat: { savedPermissions }, paths: { browse: vi.fn(async () => null), resolve: vi.fn() } })
    addFolder.mockReset().mockImplementation(async (request: InboxAddFolderRequest) => ({
      ...folder('fld_new', request.name ?? 'new', { directory: request.path }),
      ...(request.icon ? { icon: request.icon } : {}),
    }))
    updateFolder.mockReset().mockImplementation(async (request: InboxUpdateFolderRequest) => {
      const current = useInboxChat.getState().folders.find((item) => item.id === request.id)!
      const { icon: _icon, ...rest } = current
      return { ...rest, ...(request.name ? { name: request.name } : {}), ...(request.icon ? { icon: request.icon } : request.icon === undefined && current.icon ? { icon: current.icon } : {}) }
    })
    removeFolder.mockReset().mockResolvedValue(undefined)
    folderStatus.mockReset().mockResolvedValue({ repository: true, branch: 'main', changes: 2 })
    gitInfo.mockReset().mockResolvedValue({ repository: true, branch: 'main', branches: [{ name: 'main', remote: false }] })
    useToasts.setState({ toasts: [] })
    onOpenChange.mockReset()
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: [
        thread('ses_a'),
        thread('ses_b'),
        thread('ses_c', { folderId: 'fld_docs', directory: '/home/me/docs' }),
        // In a worktree of app: it belongs to app, not to the worktree's entry.
        thread('ses_d', { folderId: 'fld_tree', directory: worktree.root, worktree }),
      ],
      selectedInboxThreadId: null,
    })
    useInboxChat.setState({ folders: [docs, tree, app], composer: { folderId: 'fld_app' }, foldersLoaded: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('lists the projects by name, opens on the one being worked in, and leaves out worktrees', async () => {
    await open()
    expect(names()).toEqual(['app', 'docs'])
    expect(row('app').getAttribute('aria-current')).toBe('page')
    expect(nameField().value).toBe('app')
    expect(q('inbox-project-place')?.textContent).toBe('/home/me/app · 3 threads')
    expect(rowIcon('app')).toBe('folder')
    expect(rowIcon('docs')).toBe('book')
    expect(row('docs').querySelector<HTMLElement>('[data-testid="project-icon"]')!.style.getPropertyValue('--tile')).toBe('#14a3a0')
    await click(row('docs'))
    expect(q('inbox-project-place')?.textContent).toBe('/home/me/docs · 1 thread')
  })

  it('says so when there are no projects, and offers to add one', async () => {
    useInboxChat.setState({ folders: [] })
    await open()
    expect(q('inbox-projects-empty')?.textContent).toContain('No projects yet')
    expect(q('inbox-project-add')).not.toBeNull()
  })

  it('names the WSL distro of a project that lives in one', async () => {
    useInboxChat.setState({ folders: [folder('fld_wsl', 'api', { directory: '/home/me/api', target: { kind: 'wsl', distro: 'Ubuntu-24.04' } })] })
    await open()
    expect(q('inbox-project-place')?.textContent).toContain('/home/me/api · Ubuntu-24.04')
  })

  it('shows the branch and changes of its folder, and offers no worktree without Git', async () => {
    await open()
    expect(q('inbox-project-folder')?.textContent).toContain('main')
    expect(q('inbox-project-changes')?.textContent).toBe('2 changed files')
    expect(q('inbox-project-new-worktree')).not.toBeNull()
    folderStatus.mockResolvedValue({ repository: false, branch: null, changes: null })
    await click(row('docs'))
    await settle()
    expect(q('inbox-project-changes')).toBeNull()
    expect(q('inbox-project-new-worktree')).toBeNull()
  })

  it('starts a thread in the project, and closes', async () => {
    useWorkspace.setState({ selectedInboxThreadId: 'ses_a' })
    await open()
    await click(row('docs'))
    await click(q('inbox-project-new-thread'))
    await settle()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    expect(useInboxChat.getState().composer.folderId).toBe('fld_docs')
  })

  it('starts a thread in a new worktree cut from the branch the folder is on', async () => {
    await open()
    await click(row('docs'))
    await settle()
    await click(q('inbox-project-new-worktree'))
    await settle()
    expect(gitInfo).toHaveBeenCalledWith({ folderId: 'fld_docs' })
    expect(useInboxChat.getState().composer.folderId).toBe('fld_docs')
    expect(useInboxDrafts.getState().page.choice).toEqual({ worktree: { base: 'main' } })
  })

  it('says so when there is no branch to cut a worktree from', async () => {
    gitInfo.mockResolvedValue({ repository: true, branch: null, branches: [] })
    await open()
    await click(q('inbox-project-new-worktree'))
    await settle()
    expect(JSON.stringify(useToasts.getState().toasts)).toContain('no branch to start a worktree from')
  })

  it('counts the automations of this project only', async () => {
    useInboxAutomations.setState({ automations: [
      { id: 'a', folderId: 'fld_app', enabled: true }, { id: 'b', folderId: 'fld_app', enabled: false }, { id: 'c', folderId: 'fld_docs', enabled: true },
    ] as never })
    try {
      await open()
      expect(q('inbox-project-automations')?.textContent).toContain('1 of 2 on')
      await click(row('docs'))
      expect(q('inbox-project-automations')?.textContent).toContain('1 on')
    } finally {
      useInboxAutomations.setState({ automations: [] })
    }
  })

  it('shows what is always allowed in the project, and Escape goes back to its page', async () => {
    await open()
    expect(q('inbox-project-allowed')?.textContent).toContain('Nothing saved')
    expect(savedPermissions).toHaveBeenCalledWith({ folderId: 'fld_app' })
    await click(q('inbox-project-allowed'))
    expect(q('inbox-project-approvals')).not.toBeNull()
    await press(q('inbox-project-approvals')!, 'Escape')
    expect(q('inbox-project-approvals')).toBeNull()
    expect(q('inbox-project-page')).not.toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('finds a project by name or folder, and Escape clears the search before it closes', async () => {
    await open()
    const search = q('inbox-projects-search') as HTMLInputElement
    await type(search, 'DOC')
    expect(names()).toEqual(['docs'])
    await press(search, 'Enter')
    expect(nameField().value).toBe('docs')
    await type(search, 'nothing like it')
    expect(names()).toEqual([])
    expect(document.body.textContent).toContain('Nothing by that name.')
    await act(async () => search.focus())
    await press(search, 'Escape')
    expect(names()).toEqual(['app', 'docs'])
    expect(onOpenChange).not.toHaveBeenCalled()
    await press(search, 'Escape')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  describe('editing in place', () => {
    it('renames with Enter, trimmed, and keeps the order by name', async () => {
      await open()
      await click(row('docs'))
      await rename('  Documentation ')
      expect(updateFolder).not.toHaveBeenCalled()
      await press(nameField(), 'Enter')
      await settle()
      expect(updateFolder).toHaveBeenCalledTimes(1)
      expect(updateFolder).toHaveBeenCalledWith({ id: 'fld_docs', name: 'Documentation' })
      expect(names()).toEqual(['app', 'Documentation'])
      expect(rowIcon('Documentation')).toBe('book')
    })

    it('keeps the old name on Escape, without closing, and when it was emptied', async () => {
      await open()
      await rename('Changed')
      await press(nameField(), 'Escape')
      expect(nameField().value).toBe('app')
      expect(onOpenChange).not.toHaveBeenCalled()
      await rename('   ')
      await act(async () => nameField().blur())
      expect(nameField().value).toBe('app')
      expect(updateFolder).not.toHaveBeenCalled()
    })

    it('keeps a name that was still being typed when the dialog closes', async () => {
      await open()
      await rename('Typed')
      await act(async () => root.render(createElement(InboxProjectsDialog, { open: false, onOpenChange })))
      await settle()
      expect(updateFolder).toHaveBeenCalledTimes(1)
      expect(updateFolder).toHaveBeenCalledWith({ id: 'fld_app', name: 'Typed' })
    })

    it('says what went wrong and shows the name it still has', async () => {
      updateFolder.mockRejectedValueOnce(new Error("Error invoking remote method 'inbox:folders-update': Error: That project is no longer in the Inbox."))
      await open()
      await rename('Renamed')
      await press(nameField(), 'Enter')
      await settle()
      expect(nameField().value).toBe('app')
      expect(JSON.stringify(useToasts.getState().toasts)).toContain('That project is no longer in the Inbox.')
    })

    it('changes the icon at once, and Escape closes only the picker', async () => {
      await open()
      await click(row('docs'))
      expect(q('inbox-project-icon-panel')).toBeNull()
      await click(q('inbox-project-icon-button'))
      expect(q('project-symbol-book')?.getAttribute('aria-pressed')).toBe('true')
      expect(q('project-color-teal')?.getAttribute('aria-pressed')).toBe('true')
      await click(q('project-symbol-rocket'))
      // The tint goes with it to the next icon.
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_docs', icon: { kind: 'symbol', id: 'rocket', color: 'teal' } })
      expect(rowIcon('docs')).toBe('rocket')
      await click(q('project-color-none'))
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_docs', icon: { kind: 'symbol', id: 'rocket' } })
      await click(q('project-icon-reset'))
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_docs', icon: null })
      expect(rowIcon('docs')).toBe('folder')
      await press(q('inbox-project-icon-panel')!, 'Escape')
      expect(q('inbox-project-icon-panel')).toBeNull()
      expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('takes a single emoji only', async () => {
      await open()
      await click(q('inbox-project-icon-button'))
      await click(q('project-icon-tab-emoji'))
      const input = q('project-emoji-input') as HTMLInputElement
      await type(input, '🚀🚀')
      expect(document.body.textContent).toContain('Use a single emoji.')
      expect(updateFolder).not.toHaveBeenCalled()
      await type(input, '🛠️')
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_app', icon: { kind: 'emoji', emoji: '🛠️' } })
      expect(row('app').querySelector('[data-testid="project-icon"]')?.textContent).toBe('🛠️')
      await click(button('Emoji 🚀'))
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_app', icon: { kind: 'emoji', emoji: '🚀' } })
    })

    it('letters a monogram from the name, or takes letters set by hand', async () => {
      await open()
      await click(row('docs'))
      await click(q('inbox-project-icon-button'))
      await click(q('project-icon-tab-monogram'))
      expect(row('docs').querySelector('[data-testid="project-icon"]')?.textContent).toBe('DO')
      const input = q('project-monogram-input') as HTMLInputElement
      await type(input, 'ABCD')
      expect(document.body.textContent).toContain('Use up to 3 letters or digits.')
      await type(input, 'Dx')
      expect(updateFolder).toHaveBeenLastCalledWith({ id: 'fld_docs', icon: { kind: 'monogram', text: 'Dx', color: 'teal' } })
      expect(row('docs').querySelector('[data-testid="project-icon"]')?.textContent).toBe('Dx')
    })

    it('shows another project when the one shown is removed from under it', async () => {
      await open()
      await click(row('docs'))
      await act(async () => useInboxChat.setState({ folders: [app] }))
      expect(names()).toEqual(['app'])
      expect(nameField().value).toBe('app')
    })
  })

  describe('adding', () => {
    const addForm = async (): Promise<void> => {
      await open()
      await click(q('inbox-project-add'))
    }

    it('adds a folder with the name and icon chosen for it, and shows it in the list', async () => {
      await addForm()
      expect(document.body.textContent).toContain('Add a project')
      await type(document.body.querySelector<HTMLInputElement>('#inbox-folder-path')!, '/home/me/web')
      // The folder's own name is what the name field offers until another is typed.
      expect(document.body.querySelector<HTMLInputElement>('#inbox-folder-name')!.placeholder).toBe('web')
      await type(document.body.querySelector<HTMLInputElement>('#inbox-folder-name')!, 'Website')
      await click(q('project-symbol-web'))
      await click(q('project-color-green'))
      await click(document.body.querySelector('form button[type="submit"]'))

      expect(addFolder).toHaveBeenCalledWith({
        kind: 'native', path: '/home/me/web', name: 'Website', icon: { kind: 'symbol', id: 'web', color: 'green' },
      })
      // On its page, and in the list.
      expect(nameField().value).toBe('Website')
      expect(names()).toContain('Website')
      expect(rowIcon('Website')).toBe('web')
    })

    it('sends no name or icon when none was chosen, so the folder keeps its own name', async () => {
      await addForm()
      await type(document.body.querySelector<HTMLInputElement>('#inbox-folder-path')!, '/home/me/plain')
      await click(document.body.querySelector('form button[type="submit"]'))
      expect(addFolder).toHaveBeenCalledWith({ kind: 'native', path: '/home/me/plain' })
    })

    it('stays in the form with the reason when the folder cannot be added', async () => {
      addFolder.mockRejectedValueOnce(new Error('That folder does not exist.'))
      await addForm()
      await type(document.body.querySelector<HTMLInputElement>('#inbox-folder-path')!, '/home/me/nowhere')
      await click(document.body.querySelector('form button[type="submit"]'))
      expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('That folder does not exist.')
      expect((document.body.querySelector('#inbox-folder-path') as HTMLInputElement).value).toBe('/home/me/nowhere')
      expect(q('inbox-project-page')).toBeNull()
    })

    it('goes back to a project without adding when it is cancelled', async () => {
      await addForm()
      await click(button('Cancel'))
      expect(q('inbox-project-page')).not.toBeNull()
      expect(addFolder).not.toHaveBeenCalled()
    })
  })

  describe('removing', () => {
    it('asks first, says what stays, and removes the project once confirmed', async () => {
      await open()
      await askRemove('docs')
      const confirm = document.body.querySelector('[role="alertdialog"]')!
      expect(confirm.textContent).toContain('Remove “docs” from the Inbox?')
      expect(confirm.textContent).toContain('Its threads stay in the Inbox')
      expect(removeFolder).not.toHaveBeenCalled()
      await click(q('inbox-project-remove-confirm'))
      await settle()
      expect(removeFolder).toHaveBeenCalledWith({ id: 'fld_docs' })
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
      expect(names()).toEqual(['app'])
    })

    it('keeps the project when it is cancelled', async () => {
      await open()
      await askRemove('docs')
      await click(button('Cancel'))
      await settle()
      expect(removeFolder).not.toHaveBeenCalled()
      expect(names()).toEqual(['app', 'docs'])
    })

    it('shows the reason and keeps asking when the removal fails', async () => {
      removeFolder.mockRejectedValueOnce(new Error('Disk is read-only.'))
      await open()
      await askRemove('docs')
      await click(q('inbox-project-remove-confirm'))
      await settle()
      expect(document.body.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toBe('Disk is read-only.')
      expect(names()).toEqual(['app', 'docs'])
    })
  })

  it('starts at the project being worked in again each time it is opened', async () => {
    await open()
    await click(row('docs'))
    await type(q('inbox-projects-search') as HTMLInputElement, 'doc')
    await act(async () => root.render(createElement(InboxProjectsDialog, { open: false, onOpenChange })))
    await open()
    expect(nameField().value).toBe('app')
    expect(names()).toEqual(['app', 'docs'])
  })
})

describe('Inbox sidebar with projects', () => {
  let root: Root
  let container: HTMLDivElement
  const q = (testId: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  const render = async (): Promise<void> => { await act(async () => root.render(createElement(InboxPanel))) }

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('api', {
      inbox: { changes: vi.fn(), setRead: vi.fn(async () => null), setArchived: vi.fn(async () => null), remove: vi.fn(), folders: vi.fn(), setComposer: vi.fn(async (value: unknown) => value) },
      chat: { drafts: vi.fn(async () => ({ drafts: [], threads: [] })), draft: vi.fn(async () => ({ text: '', revision: 0, attachments: [] })) },
    })
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: [
        thread('ses_a'),
        thread('ses_c', { folderId: 'fld_docs', directory: '/home/me/docs' }),
        thread('ses_d', { folderId: 'fld_tree', directory: worktree.root, worktree }),
        thread('ses_gone', { folderId: 'fld_removed', directory: '/home/me/removed' }),
      ],
      selectedInboxThreadId: null,
      inboxCues: {},
    })
    useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files', sidebarChanges: false })
    useInboxView.setState({ draftsCollapsed: false, projectFilter: null })
    useInboxDrafts.setState({ drafts: [], page: { id: 'drf_page', opened: false } })
    useInboxChat.setState({
      folders: [folder('fld_app', 'app', { icon: { kind: 'emoji', emoji: '🚀' } }), docs, tree],
      composer: { folderId: 'fld_app' },
      foldersLoaded: true,
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  // With more than one project in view, a row has its project's icon in front of the title, named in its tooltip.
  const project = (id: string): { icon: Element | null; label: string | undefined } => ({
    icon: q(`inbox-thread-project-icon-${id}`),
    label: q(`inbox-thread-project-icon-${id}`)?.parentElement?.getAttribute('title') ?? undefined,
  })

  it('shows each thread’s project with its icon, in place of the plain folder', async () => {
    await render()
    expect(project('ses_a').label).toBe('app')
    expect(project('ses_a').icon?.getAttribute('data-icon')).toBe('emoji')
    expect(project('ses_a').icon?.textContent).toBe('🚀')
    expect(project('ses_c').label).toBe('docs')
    expect(project('ses_c').icon?.getAttribute('data-icon')).toBe('book')
  })

  it('letters a monogram from the project’s name in the thread list', async () => {
    useInboxChat.setState({ folders: [folder('fld_app', 'OpenCode', { icon: { kind: 'monogram' } }), docs, tree] })
    await render()
    expect(project('ses_a').icon?.getAttribute('data-icon')).toBe('monogram')
    expect(project('ses_a').icon?.textContent).toBe('OC')
  })

  it('shows the project’s name rather than the folder’s, so a rename is seen', async () => {
    useInboxChat.setState({ folders: [folder('fld_app', 'Main application'), docs, tree] })
    await render()
    expect(project('ses_a').label).toBe('Main application')
  })

  it('gives a thread in a worktree the name and icon of the project the worktree was cut from', async () => {
    await render()
    expect(project('ses_d').label).toBe('app')
    expect(project('ses_d').icon?.getAttribute('data-icon')).toBe('emoji')
  })

  it('falls back to the folder’s own name and the plain folder once the project was removed', async () => {
    await render()
    expect(project('ses_gone').label).toBe('removed')
    expect(project('ses_gone').icon?.getAttribute('data-icon')).toBe('folder')
    await act(async () => useInboxChat.setState({ folders: [docs, tree] }))
    expect(project('ses_a').label).toBe('app')
    expect(project('ses_a').icon?.getAttribute('data-icon')).toBe('folder')
    // The worktree thread loses its project with it.
    expect(project('ses_d').icon?.getAttribute('data-icon')).toBe('folder')
  })

  it('opens the live view from its button at the foot of the thread list', async () => {
    await act(async () => root.render(createElement(InboxSidebarTools)))
    const button = document.body.querySelector<HTMLElement>('[data-testid="live-view-button"]')!
    expect(button.getAttribute('title')).toBe('Live view (F8)')
    await act(async () => button.click())
    expect(useLiveView.getState().open).toBe(true)
    useLiveView.getState().close()
  })

  it('opens the project manager from its button at the foot of the thread list', async () => {
    await act(async () => root.render(createElement(InboxSidebarTools)))
    expect(document.body.querySelector('[data-testid="inbox-projects"]')).toBeNull()
    const item = document.body.querySelector<HTMLElement>('[data-testid="inbox-projects-button"]')!
    expect(item.getAttribute('aria-label')).toBe('Projects')
    await act(async () => item.click())
    expect(document.body.querySelector('[data-testid="inbox-projects"]')).not.toBeNull()
    expect(document.body.querySelectorAll('[data-testid="inbox-project-row"]')).toHaveLength(2)
  })
})

describe('Worktrees of a project', () => {
  let root: Root
  let container: HTMLDivElement
  const worktrees = vi.fn()
  const removeWorktree = vi.fn()
  const folders = vi.fn()
  const onOpenChange = vi.fn()
  const orphanRoot = '/home/me/.mde/worktrees/app-abc/ffff0000'
  const used: InboxWorktreeEntry = { target: { kind: 'native' }, root: worktree.root, repository: '/home/me/app', branch: worktree.branch, base: 'main', createdAt: 1, missing: false, changes: 3, unmerged: 4 }
  const orphan: InboxWorktreeEntry = { target: { kind: 'native' }, root: orphanRoot, repository: '/home/me/app', branch: 'mde/ffff0000', missing: false, changes: 0, unmerged: 0 }

  const q = (testId: string): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  const all = (testId: string): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
  const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
  const click = async (element: Element | null | undefined): Promise<void> => {
    if (!element) throw new Error('Nothing to click')
    await act(async () => (element as HTMLElement).click())
  }
  const row = (branch: string): HTMLElement => {
    const found = all('inbox-worktree-row').find((item) => item.querySelector('[data-testid="inbox-worktree-branch"]')?.textContent === branch)
    if (!found) throw new Error(`No worktree ${branch}`)
    return found
  }
  const open = async (start?: ProjectsDialogStart): Promise<void> => {
    await act(async () => root.render(createElement(InboxProjectsDialog, { open: true, onOpenChange, ...(start ? { start } : {}) })))
    await settle()
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    worktrees.mockReset().mockResolvedValue([orphan, used])
    removeWorktree.mockReset().mockImplementation(async (request: InboxWorktreeRemoveRequest) => ({ threads: request.root === worktree.root ? ['ses_d'] : [] }))
    folders.mockReset().mockResolvedValue({ folders: [app], composer: {} })
    onOpenChange.mockReset()
    useToasts.setState({ toasts: [] })
    vi.stubGlobal('api', { inbox: { worktrees, removeWorktree, folders, folderStatus: vi.fn(async () => ({ repository: true, branch: 'main', changes: 0 })) }, chat: { savedPermissions: vi.fn(async () => ({ permissions: [] })) }, paths: { browse: vi.fn(async () => null), resolve: vi.fn() } })
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: [
        thread('ses_a'),
        thread('ses_d', { title: 'Fix the toasts', folderId: 'fld_tree', directory: worktree.root, worktree, createdAt: 2 }),
        // Kept from an earlier deletion: it is not one of the worktree's threads any more.
        thread('ses_old', { title: 'Old one', directory: orphanRoot, worktree: { ...worktree, root: orphanRoot }, worktreeRemovedAt: 5, archived: true }),
      ],
      selectedInboxThreadId: null,
    })
    useInboxSavedPermissions.setState({ entries: {} })
    useInboxChat.setState({ folders: [app, tree], composer: {}, foldersLoaded: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('draws every worktree under its project, with what is in it and the threads that run in it', async () => {
    await open()
    expect(worktrees).toHaveBeenCalledTimes(1)
    const busy = row('mde/ab12cd34')
    expect(busy.querySelector('[data-testid="inbox-worktree-state"]')?.textContent).toBe('3 changed files·4 commits only here')
    expect(busy.querySelector('[data-testid="inbox-worktree-rail"]')?.getAttribute('data-shape')).toBe('out')
    expect(busy.textContent).toContain('Fix the toasts')
    const done = row('mde/ffff0000')
    expect(done.textContent).toContain('No thread uses it')
    expect(done.textContent).not.toContain('Old one')
    expect(done.querySelector('[data-testid="inbox-worktree-state"]')?.textContent).toBe('Nothing to lose')
    expect(done.querySelector('[data-testid="inbox-worktree-rail"]')?.getAttribute('data-shape')).toBe('back')
    expect(q('inbox-project-folder')?.textContent).toContain('Thread ses_a')
  })

  it('opens on a worktree when asked, and opens a thread from it', async () => {
    await open({ projectId: 'fld_app', worktree: `native\0${worktree.root}` })
    expect(row('mde/ab12cd34').hasAttribute('data-focused')).toBe(true)
    expect(row('mde/ffff0000').hasAttribute('data-focused')).toBe(false)
    expect(row('mde/ab12cd34').textContent).toContain('Cut from main')
    await click(row('mde/ab12cd34').querySelector('[data-testid="inbox-worktree-thread"]'))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_d')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('finds a worktree by its branch', async () => {
    await open()
    const search = q('inbox-projects-search') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'ffff')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(all('inbox-project-branch-name').map((item) => item.textContent)).toEqual(['mde/ffff0000'])
    await click(q('inbox-project-branch'))
    expect(row('mde/ffff0000').hasAttribute('data-focused')).toBe(true)
  })

  it('asks in the row, warns about changes, and keeps the branch unless asked', async () => {
    await open()
    await click(row('mde/ab12cd34').querySelector('[data-testid="inbox-worktree-delete"]'))
    expect(q('inbox-worktree-ask')?.textContent).toContain('Its thread is kept to read')
    expect(q('inbox-worktree-ask-changes')?.textContent).toContain('3 changed files will be lost')
    expect(q('inbox-worktree-ask')?.textContent).toContain('loses 4 commits no other branch has')
    expect(removeWorktree).not.toHaveBeenCalled()
    await click(q('inbox-worktree-ask-confirm'))
    await settle()
    expect(removeWorktree).toHaveBeenCalledWith({ target: { kind: 'native' }, root: worktree.root, force: true })
    expect(q('inbox-worktree-ask')).toBeNull()
    // The list and the folder chooser are read again.
    expect(worktrees).toHaveBeenCalledTimes(2)
    expect(folders).toHaveBeenCalled()
  })

  it('deletes the branch when asked, does not force a clean worktree, and says when Git kept the branch', async () => {
    removeWorktree.mockResolvedValue({ threads: [], branchError: 'Could not delete the branch: not found' })
    await open()
    await click(row('mde/ffff0000').querySelector('[data-testid="inbox-worktree-delete"]'))
    expect(q('inbox-worktree-ask-changes')).toBeNull()
    await click(q('inbox-worktree-ask-branch'))
    await click(q('inbox-worktree-ask-confirm'))
    await settle()
    expect(removeWorktree).toHaveBeenCalledWith({ target: { kind: 'native' }, root: orphanRoot, deleteBranch: true })
    expect(q('inbox-worktree-ask')).toBeNull()
    expect(JSON.stringify(useToasts.getState().toasts)).toContain('not found')
  })

  it('keeps asking, with the reason, when it could not be deleted', async () => {
    removeWorktree.mockRejectedValue(new Error('It has new changes.'))
    await open()
    await click(row('mde/ffff0000').querySelector('[data-testid="inbox-worktree-delete"]'))
    await click(q('inbox-worktree-ask-confirm'))
    await settle()
    expect(q('inbox-worktree-ask-error')?.textContent).toBe('mde/ffff0000: It has new changes.')
  })

  it('will not delete while a thread in it is running, and leads to that thread', async () => {
    useWorkspace.setState({ inboxThreads: [thread('ses_d', { title: 'Fix the toasts', directory: worktree.root, worktree, status: 'working' })] })
    await open()
    await click(row('mde/ab12cd34').querySelector('[data-testid="inbox-worktree-delete"]'))
    expect(q('inbox-worktree-ask')?.textContent).toContain('An agent is working in it.')
    expect(q('inbox-worktree-ask-confirm')).toBeNull()
    await click(all('inbox-worktree-ask')[0]!.querySelectorAll('button')[1])
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_d')
  })

  describe('tidying up', () => {
    const ticks = (): boolean[] => all('inbox-tidy-tick').map((box) => (box as HTMLInputElement).checked)
    const tidy = async (): Promise<void> => {
      await open()
      await click(q('inbox-projects-tidy'))
      await settle()
    }

    it('ticks what has nothing to lose, and deletes it without asking again', async () => {
      await tidy()
      expect(q('inbox-tidy-free')?.textContent).toContain('mde/ffff0000')
      expect(q('inbox-tidy-look')?.textContent).toContain('mde/ab12cd34')
      expect(ticks()).toEqual([true, false])
      expect(q('inbox-tidy-delete')?.textContent).toBe('Delete 1 worktree')
      expect(removeWorktree).not.toHaveBeenCalled()
      await click(q('inbox-tidy-delete'))
      await settle()
      expect(removeWorktree.mock.calls).toEqual([[{ target: { kind: 'native' }, root: orphanRoot }]])
      expect(q('inbox-tidy-ask')).toBeNull()
    })

    it('asks once more when work would be lost, and Cancel deletes nothing', async () => {
      await tidy()
      await click(all('inbox-tidy-tick')[1])
      await click(q('inbox-tidy-branches'))
      expect(q('inbox-tidy-summary')?.textContent).toBe('Loses 3 changed files and 4 commits')
      await click(q('inbox-tidy-delete'))
      expect(q('inbox-tidy-ask')?.textContent).toContain('3 changed files and 4 commits will be lost for good.')
      await click(all('inbox-tidy-ask')[0]!.querySelector('button'))
      expect(removeWorktree).not.toHaveBeenCalled()
      await click(q('inbox-tidy-delete'))
      await click(q('inbox-tidy-confirm'))
      await settle()
      expect(removeWorktree.mock.calls.map(([request]) => request)).toEqual([
        { target: { kind: 'native' }, root: worktree.root, force: true, deleteBranch: true },
        { target: { kind: 'native' }, root: orphanRoot, deleteBranch: true },
      ])
    })

    it('leaves alone what was unticked, and one an agent works in cannot be ticked', async () => {
      useWorkspace.setState({ inboxThreads: [thread('ses_d', { title: 'Fix the toasts', directory: worktree.root, worktree, status: 'working' })] })
      await tidy()
      expect(q('inbox-tidy-busy')?.textContent).toContain('mde/ab12cd34')
      expect(ticks()).toEqual([true])
      await click(q('inbox-tidy-tick'))
      expect((q('inbox-tidy-delete') as HTMLButtonElement).disabled).toBe(true)
    })

    it('unticks a worktree that has got work in it since', async () => {
      await tidy()
      worktrees.mockResolvedValue([{ ...orphan, changes: 1 }, used])
      await click(document.body.querySelector('[data-testid="inbox-worktree-tidy"] button[aria-label="Look again"]'))
      await settle()
      expect(ticks()).toEqual([false, false])
      expect(q('inbox-worktrees-tidy')?.textContent).toContain('All tidy')
    })

    it('shows what Git refused', async () => {
      removeWorktree.mockResolvedValue({ threads: [], branchError: 'Could not delete the branch mde/ffff0000: not found' })
      await tidy()
      await click(q('inbox-tidy-branches'))
      await click(q('inbox-tidy-delete'))
      await settle()
      expect(q('inbox-tidy-error')?.textContent).toContain('not found')
    })

    it('opens here for a worktree whose project was removed from the Inbox', async () => {
      useInboxChat.setState({ folders: [] })
      await open({ worktree: `native\0${orphanRoot}` })
      expect(all('inbox-tidy-row').map((item) => item.hasAttribute('data-focused'))).toEqual([true, false])
    })
  })
})

describe('worktreeStanding', () => {
  const entry: InboxWorktreeEntry = { target: { kind: 'native' }, root: worktree.root, repository: '/home/me/app', branch: 'mde/x', missing: false, changes: 0, unmerged: 0 }
  const inside = (status: InboxThread['status']): InboxThread[] => [thread('ses_d', { directory: worktree.root, worktree, status })]

  it('calls a worktree free only when Git says nothing would be lost', () => {
    expect(worktreeStanding(entry, [])).toBe('free')
    expect(worktreeStanding(entry, inside('completed'))).toBe('free')
    expect(worktreeStanding({ ...entry, missing: true, changes: null, unmerged: null }, [])).toBe('free')
    for (const unsure of [{ changes: 1 }, { unmerged: 1 }, { changes: null }, { unmerged: null }]) {
      expect(worktreeStanding({ ...entry, ...unsure }, [])).toBe('look')
    }
  })

  it('calls it busy while an agent works in it or waits, whatever is in it', () => {
    expect(worktreeStanding(entry, inside('working'))).toBe('busy')
    expect(worktreeStanding(entry, inside('attention'))).toBe('busy')
  })

  it('says what is in it in a few words', () => {
    const facts = (over: Partial<InboxWorktreeEntry>): string[] => worktreeFacts({ ...entry, ...over }).map((fact) => fact.text)
    expect(facts({})).toEqual(['Nothing to lose'])
    expect(facts({ missing: true, changes: 4 })).toEqual(['Folder is gone'])
    expect(facts({ changes: 1, unmerged: 2 })).toEqual(['1 changed file', '2 commits only here'])
    expect(facts({ changes: null, unmerged: null })).toEqual(['Changes unknown', 'Commits unknown'])
    expect(facts({ branch: undefined, unmerged: null })).toEqual(['Not on a branch'])
  })
})
