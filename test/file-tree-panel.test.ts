// @vitest-environment happy-dom
import { clearExplorerCaches } from '../src/renderer/lib/file-tree-cache'

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FilesListRequest, TerminalDirectoryRequest } from '../src/shared/ipc'
import { fileRootKey } from '../src/renderer/lib/file-root'
import type { DirectoryContext } from '../src/shared/types'
import { FILE_TREE_DROP_TYPE, readFileTreeDrop } from '../src/renderer/terminal/drop'
import { FileTreePanel } from '../src/renderer/components/FileTreePanel'
import { useWorkspace } from '../src/renderer/store/workspace'

const roots: Root[] = []
const containers: HTMLDivElement[] = []

const list = vi.fn()
const reveal = vi.fn(async () => undefined)
const openInVsCode = vi.fn(async () => undefined)
const revealTreeFolder = vi.fn(async () => undefined)

const session: DirectoryContext = {
  id: 'session-1',
  name: 'App',
  kind: 'native',
  path: '/home/me/app',
  createdAt: '2026-01-01T00:00:00.000Z'
}

async function renderPanel(
  target: DirectoryContext = session,
  fileRoot?: TerminalDirectoryRequest | null,
  openInTerminal?: (folder: FilesListRequest) => Promise<void>,
): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  containers.push(container)

  await act(async () => {
    root.render(createElement(FileTreePanel, { session: target, root: fileRoot, openInTerminal }))
  })

  return container
}

function treeItem(container: HTMLElement, path: string): HTMLElement {
  const item = container.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`)
  if (!item) throw new Error(`No tree item for ${path}`)
  return item
}

describe('FileTreePanel', () => {
  beforeEach(() => {
    clearExplorerCaches()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { files: { list }, paths: { revealTerminal: reveal, openTerminalInVsCode: openInVsCode, revealTreeFolder } }
    })
    list.mockReset()
    reveal.mockClear()
    openInVsCode.mockClear()
    revealTreeFolder.mockClear()
    list.mockImplementation(async ({ path }: { path: string }) => {
      if (path === '') {
        return {
          path,
          entries: [
            { name: 'src', kind: 'directory' },
            { name: 'README.md', kind: 'file' }
          ],
          truncated: false
        }
      }
      if (path === 'src') {
        return { path, entries: [{ name: 'index.ts', kind: 'file' }], truncated: false }
      }
      throw new Error("Error invoking remote method 'files:list': Error: Folder not found.")
    })
    useWorkspace.setState({ statuses: { 'pane-1': 'running', 'pane-2': 'running' }, openFiles: {}, fileTreeCollapsed: false, platform: null, wslAvailable: false })
  })

  afterEach(() => {
    act(() => {
      roots.splice(0).forEach((root) => root.unmount())
    })
    containers.splice(0).forEach((container) => container.remove())
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'api')
    vi.unstubAllGlobals()
  })

  it('lists the session root and loads a folder when it is expanded', async () => {
    const container = await renderPanel()

    expect(list).toHaveBeenCalledWith({ sessionId: 'session-1', path: '' })
    const src = treeItem(container, 'src')
    expect(src.getAttribute('aria-expanded')).toBe('false')
    expect(treeItem(container, 'README.md').getAttribute('aria-expanded')).toBeNull()

    await act(async () => {
      src.click()
    })

    expect(list).toHaveBeenCalledWith({ sessionId: 'session-1', path: 'src' })
    expect(treeItem(container, 'src').getAttribute('aria-expanded')).toBe('true')
    expect(treeItem(container, 'src/index.ts').textContent).toBe('index.ts')

    await act(async () => {
      treeItem(container, 'src').click()
    })
    expect(container.querySelector('[data-path="src/index.ts"]')).toBeNull()
  })

  it('preloads only the active root while collapsed and reuses it on open', async () => {
    useWorkspace.setState({ fileTreeCollapsed: true })
    const root = { terminalId: 'pane-1', directory: '/workspace/current' }
    const container = await renderPanel(session, root)
    expect(list).toHaveBeenCalledExactlyOnceWith({ ...root, path: '' })
    await act(async () => useWorkspace.setState({ fileTreeCollapsed: false }))
    expect(treeItem(container, 'src').getAttribute('aria-expanded')).toBe('false')
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('restores expanded folders and scroll position across collapse', async () => {
    const container = await renderPanel()
    await act(async () => treeItem(container, 'src').click())
    const tree = container.querySelector<HTMLElement>('[role="tree"]')!
    tree.scrollTop = 42
    tree.dispatchEvent(new Event('scroll'))
    await act(async () => useWorkspace.setState({ fileTreeCollapsed: true }))
    await act(async () => useWorkspace.setState({ fileTreeCollapsed: false }))
    expect(treeItem(container, 'src/index.ts')).toBeTruthy()
    expect(container.querySelector('[role="tree"]')?.scrollTop).toBe(42)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('reopens stale rows immediately and applies the new listing when it arrives', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10000)
    try {
      const container = await renderPanel()
      await act(async () => useWorkspace.setState({ fileTreeCollapsed: true }))
      now.mockReturnValue(16000)
      let finish!: (value: unknown) => void
      list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      await act(async () => useWorkspace.setState({ fileTreeCollapsed: false }))
      expect(list).toHaveBeenCalledTimes(2)
      expect(treeItem(container, 'README.md')).toBeTruthy()
      await act(async () => finish({ entries: [{ name: 'new.ts', kind: 'file' }], truncated: false }))
      expect(treeItem(container, 'new.ts')).toBeTruthy()
      expect(container.textContent).not.toContain('README.md')
    } finally {
      now.mockRestore()
    }
  })

  it('keeps entries visible during refresh and after a refresh error', async () => {
    const container = await renderPanel()
    let reject!: (reason: Error) => void
    list.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh files"]')!.click())
    expect(treeItem(container, 'README.md')).toBeTruthy()
    expect(container.textContent).not.toContain('Loading')
    await act(async () => reject(new Error('Offline')))
    expect(treeItem(container, 'README.md')).toBeTruthy()
    expect(container.textContent).toContain('Refresh failed')
  })

  it('reveals an active file and filters cached entries without changing expansion or listing folders', async () => {
    const container = await renderPanel()
    await act(async () => useWorkspace.getState().openFile(session.id, 'src/index.ts'))
    expect(treeItem(container, 'src/index.ts').getAttribute('aria-selected')).toBe('true')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse all folders"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Filter files"]')!.click())
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'INDEX')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(treeItem(container, 'src/index.ts')).toBeTruthy()
    expect(container.textContent).not.toContain('README.md')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(treeItem(container, 'src').getAttribute('aria-expanded')).toBe('false')
    expect(list).toHaveBeenCalledTimes(2)
    await act(async () => treeItem(container, 'src').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
    expect(document.activeElement).toBe(treeItem(container, 'README.md'))
  })

  it('opens a clicked file in the viewer and marks its row', async () => {
    useWorkspace.setState({ openFiles: {} })
    const container = await renderPanel()
    await act(async () => {
      treeItem(container, 'README.md').click()
    })
    expect(list).toHaveBeenCalledTimes(1)
    expect(useWorkspace.getState().openFiles).toEqual({ 'session-1': 'README.md' })
    expect(treeItem(container, 'README.md').getAttribute('aria-selected')).toBe('true')
  })

  it.each(['src', 'README.md'])('drags %s with its source session and a preview', async (path) => {
    const container = await renderPanel()
    const item = treeItem(container, path)
    const data = new Map<string, string>()
    const transfer = {
      effectAllowed: 'none',
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      setDragImage: vi.fn(),
    }
    const event = new Event('dragstart', { bubbles: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await act(async () => { item.dispatchEvent(event) })

    expect(item.getAttribute('draggable')).toBe('true')
    expect(transfer.effectAllowed).toBe('copy')
    expect(data.has(FILE_TREE_DROP_TYPE)).toBe(true)
    expect(readFileTreeDrop(transfer)).toEqual({ sessionId: session.id, path })
    const preview = transfer.setDragImage.mock.calls[0]?.[0] as HTMLElement
    expect(preview.textContent).toBe(path)
    expect(preview.querySelector('svg')).not.toBeNull()
    expect(item.className).toContain('opacity-40')
    expect(useWorkspace.getState().openFiles).toEqual({})
    expect(list).toHaveBeenCalledTimes(1)

    await act(async () => { item.dispatchEvent(new Event('dragend', { bubbles: true })) })
    expect(document.querySelector('.file-tree-drag-preview')).toBeNull()
    expect(item.className).not.toContain('opacity-40')
  })

  it('waits for terminal startup before reading its directory', async () => {
    useWorkspace.setState({ statuses: {} })
    const root = { terminalId: 'pane-1', directory: '/workspace/current' }
    const container = await renderPanel(session, root)
    expect(list).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Loading')
    await act(async () => useWorkspace.getState().setStatus('pane-1', 'running'))
    expect(list).toHaveBeenCalledWith({ ...root, path: '' })
    expect(container.textContent).toContain('README.md')
  })

  it('reserves the panel while its terminal directory is unknown without listing the session folder', async () => {
    const container = await renderPanel(session, null)
    const panelClass = container.querySelector('[data-testid="file-tree-panel"]')?.className
    expect(panelClass).toContain('w-[260px]')
    expect(container.textContent).toContain('Loading')
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Refresh files"]')?.disabled).toBe(true)
    expect(container.querySelector('[aria-label="Open folder in File Explorer"]')).toBeNull()
    expect(list).not.toHaveBeenCalled()

    const root = { terminalId: 'pane-1', directory: '/workspace/current' }
    await act(async () => roots.at(-1)!.render(createElement(FileTreePanel, { session, root })))
    expect(container.querySelector('[data-testid="file-tree-panel"]')?.className).toBe(panelClass)
    expect(list).toHaveBeenCalledExactlyOnceWith({ ...root, path: '' })
    expect(container.textContent).toContain('README.md')
  })

  it('lists, opens and drags files from the selected terminal directory', async () => {
    const root = { terminalId: 'pane-2', directory: '/workspace/other' }
    const container = await renderPanel(session, root)
    expect(list).toHaveBeenCalledWith({ ...root, path: '' })
    expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Files in /workspace/other')
    await act(async () => treeItem(container, 'README.md').click())
    expect(useWorkspace.getState().openFiles).toEqual({ [fileRootKey(root)]: 'README.md' })
    const values = new Map<string, string>()
    const transfer = { setData: (key: string, value: string) => values.set(key, value), getData: (key: string) => values.get(key) ?? '', setDragImage: vi.fn() }
    const drag = new Event('dragstart', { bubbles: true })
    Object.defineProperty(drag, 'dataTransfer', { value: transfer })
    await act(async () => treeItem(container, 'README.md').dispatchEvent(drag))
    expect(readFileTreeDrop(transfer)).toEqual({ ...root, path: 'README.md' })
  })

  it('resets expansion and ignores stale listings when the selected terminal changes directory', async () => {
    let finish: (value: unknown) => void = () => undefined
    const oldRoot = { terminalId: 'pane-1', directory: '/workspace/old' }
    const container = await renderPanel(session, oldRoot)
    list.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await act(async () => treeItem(container, 'src').click())
    const next = { terminalId: 'pane-2', directory: '/workspace/new' }
    list.mockResolvedValueOnce({ entries: [{ name: 'new.ts', kind: 'file' }], truncated: false })
    await act(async () => roots.at(-1)!.render(createElement(FileTreePanel, { session, root: next })))
    await act(async () => finish({ entries: [{ name: 'old.ts', kind: 'file' }], truncated: false }))
    expect(list).toHaveBeenLastCalledWith({ ...next, path: '' })
    expect(container.textContent).toContain('new.ts')
    expect(container.textContent).not.toContain('old.ts')
    expect(container.querySelector('[data-path="src"]')).toBeNull()
  })

  it('shows listing errors without the IPC prefix', async () => {
    list.mockRejectedValueOnce(new Error("Error invoking remote method 'files:list': Error: DirectoryContext folder not found."))
    const container = await renderPanel()
    expect(container.textContent).toContain('DirectoryContext folder not found.')
    expect(container.textContent).not.toContain('invoking remote method')
  })

  it('collapses into a rail and expands again', async () => {
    const container = await renderPanel()
    const collapse = container.querySelector<HTMLButtonElement>('[aria-label="Collapse files"]')

    await act(async () => {
      collapse?.click()
    })
    expect(container.querySelector('[role="tree"]')).toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Expand files"]')?.click()
    })
    expect(container.querySelector('[role="tree"]')).not.toBeNull()
  })

  it('labels the panel Files and opens the terminal folder in File Explorer', async () => {
    const container = await renderPanel(session, { terminalId: 'pane-1', directory: '/home/me/current' })
    expect(container.querySelector('[data-testid="file-tree-panel"]')?.textContent).toContain('Files')
    expect(container.querySelector('[aria-label="Open folder in VS Code"]')).toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Open folder in File Explorer"]')?.click()
    })
    expect(reveal).toHaveBeenCalledWith('pane-1')
  })

  it('opens a WSL terminal folder in VS Code on Windows', async () => {
    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true }, wslAvailable: true })
    const container = await renderPanel({ ...session, kind: 'wsl', distro: 'Ubuntu-24.04' }, { terminalId: 'pane-1', directory: '/home/me/current' })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Open folder in VS Code"]')?.click()
    })
    expect(openInVsCode).toHaveBeenCalledWith('pane-1')
  })

  it('opens a right-clicked folder, a file\'s folder, or the root from empty space in File Explorer', async () => {
    const fileRoot = { terminalId: 'pane-1', directory: '/home/me/current' }
    const container = await renderPanel(session, fileRoot)
    await act(async () => treeItem(container, 'src').click())

    const rightClickAndOpen = async (element: Element, label: string): Promise<void> => {
      await act(async () => {
        element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
      })
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((candidate) => candidate.textContent?.trim() === label)
      if (!item) throw new Error(`Missing menu item: ${label}`)
      await act(async () => item.click())
    }

    await rightClickAndOpen(treeItem(container, 'src'), 'Open folder in File Explorer')
    expect(revealTreeFolder).toHaveBeenLastCalledWith({ ...fileRoot, path: 'src' })

    await rightClickAndOpen(treeItem(container, 'src/index.ts'), 'Open containing folder in File Explorer')
    expect(revealTreeFolder).toHaveBeenLastCalledWith({ ...fileRoot, path: 'src' })

    await rightClickAndOpen(container.querySelector('[role="tree"]')!, 'Open folder in File Explorer')
    expect(revealTreeFolder).toHaveBeenLastCalledWith({ ...fileRoot, path: '' })
    expect(revealTreeFolder).toHaveBeenCalledTimes(3)
  })

  it('opens a new terminal in a right-clicked folder and shows why when it cannot', async () => {
    const fileRoot = { terminalId: 'pane-1', directory: '/home/me/current' }
    const openInTerminal = vi.fn(async (_folder: FilesListRequest) => {})
    const container = await renderPanel(session, fileRoot, openInTerminal)
    await act(async () => treeItem(container, 'src').click())

    const rightClickAndOpen = async (element: Element, label: string): Promise<void> => {
      await act(async () => {
        element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
      })
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((candidate) => candidate.textContent?.trim() === label)
      if (!item) throw new Error(`Missing menu item: ${label}`)
      await act(async () => item.click())
    }

    await rightClickAndOpen(treeItem(container, 'src'), 'Open in Terminal')
    expect(openInTerminal).toHaveBeenLastCalledWith({ ...fileRoot, path: 'src' })
    await rightClickAndOpen(treeItem(container, 'src/index.ts'), 'Open containing folder in Terminal')
    expect(openInTerminal).toHaveBeenLastCalledWith({ ...fileRoot, path: 'src' })
    await rightClickAndOpen(container.querySelector('[role="tree"]')!, 'Open in Terminal')
    expect(openInTerminal).toHaveBeenLastCalledWith({ ...fileRoot, path: '' })

    openInTerminal.mockRejectedValueOnce(new Error("Error invoking remote method 'pty:start-in-folder': Error: Folder not found."))
    await rightClickAndOpen(treeItem(container, 'src'), 'Open in Terminal')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Folder not found.')
  })

  describe('in the Inbox', () => {
    const inboxRender = async (): Promise<HTMLElement> => {
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      containers.push(container)
      await act(async () => root.render(createElement(FileTreePanel, { session, browseOnly: true })))
      return container
    }
    const middleClick = (element: Element) => act(async () => {
      element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 }))
      element.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })
    const rightClick = (element: Element) => act(async () => {
      element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
    })
    const menuItem = (label: string): HTMLElement => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((candidate) => candidate.textContent?.trim() === label)
      if (!item) throw new Error(`Missing menu item: ${label}`)
      return item
    }

    beforeEach(() => useWorkspace.setState({ openFiles: {}, besideFiles: {} }))

    it('keeps middle-clicked paths in order and reselects an existing preview', async () => {
      const container = await inboxRender()
      await middleClick(treeItem(container, 'README.md'))
      await act(async () => treeItem(container, 'src').click())
      await middleClick(treeItem(container, 'src/index.ts'))
      await middleClick(treeItem(container, 'README.md'))
      const state = useWorkspace.getState()
      expect(state.fileTabs[session.id]?.paths).toEqual(['README.md', 'src/index.ts'])
      expect(state.openFiles[session.id]).toBe('README.md')
      expect(state.besideFiles[session.id]).toBe(true)
    })

    it('opens a middle-clicked file beside the chat, and a plain click keeps it there', async () => {
      const container = await inboxRender()
      await middleClick(treeItem(container, 'src'))
      expect(useWorkspace.getState().openFiles).toEqual({})
      await middleClick(treeItem(container, 'README.md'))
      expect(useWorkspace.getState().openFiles).toEqual({ 'session-1': 'README.md' })
      expect(useWorkspace.getState().besideFiles).toEqual({ 'session-1': true })

      await act(async () => treeItem(container, 'src').click())
      await act(async () => treeItem(container, 'src/index.ts').click())
      expect(useWorkspace.getState().openFiles).toEqual({ 'session-1': 'src/index.ts' })
      expect(useWorkspace.getState().besideFiles).toEqual({ 'session-1': true })

      // Closed, the next click opens over the conversation again.
      act(() => useWorkspace.getState().closeFile('session-1'))
      expect(useWorkspace.getState().besideFiles).toEqual({})
      await act(async () => treeItem(container, 'README.md').click())
      expect(useWorkspace.getState().besideFiles).toEqual({})
    })

    it('opens a right-clicked file beside the chat or over it, and offers neither for a folder', async () => {
      const container = await inboxRender()
      await rightClick(treeItem(container, 'README.md'))
      await act(async () => menuItem('Open beside the chat').click())
      expect(useWorkspace.getState().openFiles).toEqual({ 'session-1': 'README.md' })
      expect(useWorkspace.getState().besideFiles).toEqual({ 'session-1': true })

      await rightClick(treeItem(container, 'README.md'))
      await act(async () => menuItem('Open').click())
      expect(useWorkspace.getState().besideFiles).toEqual({})

      await rightClick(treeItem(container, 'src'))
      const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())
      expect(labels).not.toContain('Open beside the chat')
      expect(labels).not.toContain('Open')
    })
  })

  it('retains a middle-clicked terminal file without offering chat placement', async () => {
    useWorkspace.setState({ openFiles: {}, besideFiles: {} })
    const container = await renderPanel(session, { terminalId: 'pane-1', directory: '/home/me/current' })
    await act(async () => {
      treeItem(container, 'README.md').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })
    const key = fileRootKey({ terminalId: 'pane-1', directory: '/home/me/current' })
    expect(useWorkspace.getState().fileTabs[key]?.paths).toEqual(['README.md'])
    expect(useWorkspace.getState().besideFiles).toEqual({})
    await act(async () => {
      treeItem(container, 'README.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
    })
    const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())
    expect(labels).not.toContain('Open beside the chat')
  })

  it('offers no terminal item when the host has none', async () => {
    const container = await renderPanel(session, { terminalId: 'pane-1', directory: '/home/me/current' })
    await act(async () => {
      container.querySelector('[role="tree"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
    })
    const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())
    expect(labels).toEqual(['Open folder in File Explorer'])
  })
})
