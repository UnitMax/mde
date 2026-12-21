// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalDirectoryRequest } from '../src/shared/ipc'
import type { FileReadResponse, Session } from '../src/shared/types'
import { useWorkspace } from '../src/renderer/store/workspace'
import { FileViewer } from '../src/renderer/components/FileViewer'
import { languageForPath } from '../src/renderer/lib/code-languages'
import { firstMatchFrom, seedQuery } from '../src/renderer/lib/file-find'
import {
  CODE_WRAP_STORAGE_KEY,
  externalLinkUrl,
  formatFileSize,
  isMarkdownPath,
  resolveRelativeLink
} from '../src/renderer/lib/file-viewer'
import { saveTerminalSettings, TERMINAL_SETTINGS_STORAGE_KEY } from '../src/renderer/terminal/terminal-settings'
import {
  getMarkdownPreviewWidth,
  MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY,
  saveMarkdownPreviewWidth
} from '../src/renderer/lib/markdown-preview-width'

const roots: Root[] = []
const containers: HTMLDivElement[] = []
const read = vi.fn()
const image = vi.fn()
const list = vi.fn()
const writeText = vi.fn(async (_text: string): Promise<void> => undefined)
let closeListener: (() => void) | null = null
const fileViewer = {
  setOpen: vi.fn(async (_open: boolean): Promise<void> => undefined),
  onClose: vi.fn((listener: () => void) => {
    closeListener = listener
    return () => { if (closeListener === listener) closeListener = null }
  })
}

const session: Session = {
  id: 'session-1',
  name: 'App',
  kind: 'native',
  createdAt: '2026-01-01T00:00:00.000Z'
}

function file(overrides: Partial<FileReadResponse> = {}): FileReadResponse {
  return { path: 'README.md', content: '', size: 0, binary: false, tooLarge: false, ...overrides }
}

async function renderViewer(
  path: string,
  handlers: { onOpenFile?: (path: string) => void; onClose?: () => void; root?: TerminalDirectoryRequest; beside?: boolean; onPlace?: (beside: boolean) => void } = {}
): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  containers.push(container)

  await act(async () => {
    root.render(
      createElement(FileViewer, {
        session,
        root: handlers.root,
        path,
        onOpenFile: handlers.onOpenFile ?? (() => undefined),
        onClose: handlers.onClose ?? (() => undefined),
        ...(handlers.beside !== undefined ? { beside: handlers.beside } : {}),
        ...(handlers.onPlace ? { onPlace: handlers.onPlace } : {}),
      })
    )
  })
  // Let the language chunk load and apply.
  await act(async () => {})
  return container
}

async function rightClick(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2,
    }))
  })
}

function menuItem(label: string): HTMLElement {
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    .find((candidate) => candidate.textContent?.trim() === label)
  if (!item) throw new Error(`Missing menu item: ${label}`)
  return item
}

async function choose(label: string): Promise<void> {
  await act(async () => menuItem(label).click())
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull())
}

describe('file viewer helpers', () => {

  it('resolves relative Markdown links inside the session only', () => {
    expect(resolveRelativeLink('docs/guide.md', 'setup.md')).toBe('docs/setup.md')
    expect(resolveRelativeLink('docs/guide.md', './img/../api.md#auth')).toBe('docs/api.md')
    expect(resolveRelativeLink('docs/guide.md', '../README.md')).toBe('README.md')
    expect(resolveRelativeLink('README.md', 'my%20notes.md')).toBe('my notes.md')
    expect(resolveRelativeLink('README.md', '../outside.md')).toBeNull()
    expect(resolveRelativeLink('README.md', '/etc/passwd')).toBeNull()
    expect(resolveRelativeLink('README.md', '#heading')).toBeNull()
    expect(resolveRelativeLink('README.md', 'file:///etc/passwd')).toBeNull()
    expect(resolveRelativeLink('README.md', 'javascript:alert(1)')).toBeNull()
    expect(resolveRelativeLink('README.md', 'a%5Cb.md')).toBeNull()
  })

  it('accepts only web URLs as external links', () => {
    expect(externalLinkUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(externalLinkUrl('http://example.com')).toBe('http://example.com/')
    expect(externalLinkUrl('file:///etc/passwd')).toBeNull()
    expect(externalLinkUrl('docs/a.md')).toBeNull()
  })

  it('recognizes Markdown files and formats sizes', () => {
    expect(isMarkdownPath('docs/README.MD')).toBe(true)
    expect(isMarkdownPath('notes.mdx')).toBe(true)
    expect(isMarkdownPath('src/md.ts')).toBe(false)
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB')
  })

  it('remembers the Markdown preview width and falls back to centered', () => {
    expect(getMarkdownPreviewWidth()).toBe('centered')

    saveMarkdownPreviewWidth('full')
    expect(localStorage.getItem(MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY)).toBe('full')
    expect(getMarkdownPreviewWidth()).toBe('full')

    localStorage.setItem(MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY, 'wide')
    expect(getMarkdownPreviewWidth()).toBe('centered')
  })

  it('treats unavailable storage as the centered default without throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })

    expect(getMarkdownPreviewWidth()).toBe('centered')
    expect(() => saveMarkdownPreviewWidth('full')).not.toThrow()
  })

  it('starts a file search at the first match from the top of the view', () => {
    expect(firstMatchFrom([], 5)).toBe(-1)
    expect(firstMatchFrom([2, 10, 30], 0)).toBe(0)
    expect(firstMatchFrom([2, 10, 30], 10)).toBe(1)
    expect(firstMatchFrom([2, 10, 30], 11)).toBe(2)
    expect(firstMatchFrom([2, 10, 30], 31)).toBe(2)
  })

  it('takes only a single, short selected line as the search query', () => {
    expect(seedQuery('  value  ')).toBe('value')
    expect(seedQuery('one\ntwo')).toBe('')
    expect(seedQuery('x'.repeat(201))).toBe('')
  })

  it('maps file names to syntaxes and falls back to plain text', () => {
    expect(languageForPath('src/App.tsx')?.name).toBe('TSX')
    expect(languageForPath('scripts/build.MJS')?.name).toBe('JavaScript')
    expect(languageForPath('Cargo.toml')?.name).toBe('TOML')
    expect(languageForPath('docker/Dockerfile')?.name).toBe('Dockerfile')
    expect(languageForPath('Dockerfile.dev')?.name).toBe('Dockerfile')
    expect(languageForPath('install.ps1')?.name).toBe('PowerShell')
    expect(languageForPath('LICENSE')).toBeNull()
    expect(languageForPath('.gitignore')).toBeNull()
    expect(languageForPath('notes.txt')).toBeNull()
  })
})

describe('FileViewer', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.defineProperty(window, 'api', { configurable: true, value: { files: { read, image, list }, clipboard: { writeText }, fileViewer } })
    read.mockReset()
    image.mockReset()
    list.mockReset()
    list.mockResolvedValue({ path: '', entries: [], truncated: false })
    writeText.mockReset()
    writeText.mockResolvedValue(undefined)
    window.getSelection()?.removeAllRanges()
    localStorage.clear()
  })

  afterEach(() => {
    act(() => {
      roots.splice(0).forEach((root) => root.unmount())
    })
    containers.splice(0).forEach((container) => container.remove())
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'api')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reads the selected terminal root instead of the session launch folder', async () => {
    read.mockResolvedValue(file({ content: '# Current folder' }))
    useWorkspace.setState({ statuses: { 'pane-2': 'running' } })
    const root = { terminalId: 'pane-2', directory: '/workspace/current' }
    const container = await renderViewer('README.md', { root })
    expect(read).toHaveBeenCalledWith({ ...root, path: 'README.md' })
    expect(container.textContent).toContain('Current folder')
  })

  it('previews Markdown with tables and task lists, and toggles to the source', async () => {
    const markdown = '# Title\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n'
    read.mockResolvedValue(file({ content: markdown, size: markdown.length }))

    const container = await renderViewer('docs/README.md')

    expect(read).toHaveBeenCalledWith({ sessionId: 'session-1', path: 'docs/README.md' })
    const preview = container.querySelector('.markdown-preview')
    expect(preview?.querySelector('h1')?.textContent).toBe('Title')
    expect(preview?.querySelectorAll('td')).toHaveLength(2)
    expect(preview?.querySelector('ul[data-type="taskList"]')).not.toBeNull()
    expect(preview?.querySelector('[contenteditable="true"]')).toBeNull()

    const source = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Source')
    await act(async () => {
      source?.click()
    })
    await act(async () => {})
    expect(container.querySelector('.markdown-preview')).toBeNull()
    expect(container.querySelector('[data-testid="code-viewer"] .cm-content')?.textContent).toContain('# Title')
  })

  it('switches the Markdown preview between a centered column and the full page', async () => {
    const markdown = '# Title\n\nSome text\n'
    read.mockResolvedValue(file({ content: markdown, size: markdown.length }))
    const button = (container: HTMLElement, label: string): HTMLButtonElement | undefined =>
      Array.from(container.querySelectorAll('button')).find(
        (candidate) => candidate.getAttribute('aria-label') === label
      )

    let container = await renderViewer('docs/README.md')
    expect(container.querySelector('.markdown-preview')?.getAttribute('data-width')).toBe('centered')
    expect(button(container, 'Centered')?.getAttribute('aria-pressed')).toBe('true')
    expect(button(container, 'Full width')?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => {
      button(container, 'Full width')?.click()
    })
    expect(container.querySelector('.markdown-preview')?.getAttribute('data-width')).toBe('full')
    expect(button(container, 'Full width')?.getAttribute('aria-pressed')).toBe('true')
    expect(button(container, 'Centered')?.getAttribute('aria-pressed')).toBe('false')
    expect(localStorage.getItem(MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY)).toBe('full')
    // Switching the width must not rebuild the document.
    expect(container.querySelector('.markdown-preview h1')?.textContent).toBe('Title')

    // A fresh viewer, even for another file, starts in the remembered width.
    container = await renderViewer('docs/other.md')
    expect(container.querySelector('.markdown-preview')?.getAttribute('data-width')).toBe('full')

    await act(async () => {
      button(container, 'Centered')?.click()
    })
    expect(container.querySelector('.markdown-preview')?.getAttribute('data-width')).toBe('centered')
    expect(localStorage.getItem(MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY)).toBe('centered')
  })

  it('offers the width control only while previewing Markdown', async () => {
    const markdown = '# Title\n'
    read.mockResolvedValue(file({ content: markdown, size: markdown.length }))
    const hasWidthControl = (container: HTMLElement): boolean =>
      container.querySelector('[aria-label="Markdown preview width"]') !== null

    const container = await renderViewer('README.md')
    expect(hasWidthControl(container)).toBe(true)

    const source = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Source')
    await act(async () => {
      source?.click()
    })
    await act(async () => {})
    expect(hasWidthControl(container)).toBe(false)

    const preview = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Preview')
    await act(async () => {
      preview?.click()
    })
    expect(hasWidthControl(container)).toBe(true)

    read.mockResolvedValue(file({ path: 'src/index.ts', content: 'const a = 1\n', size: 12 }))
    expect(hasWidthControl(await renderViewer('src/index.ts'))).toBe(false)
  })

  it('starts centered when the stored width is not recognised', async () => {
    localStorage.setItem(MARKDOWN_PREVIEW_WIDTH_STORAGE_KEY, 'huge')
    read.mockResolvedValue(file({ content: '# Title\n', size: 8 }))

    const container = await renderViewer('README.md')

    expect(container.querySelector('.markdown-preview')?.getAttribute('data-width')).toBe('centered')
  })

  it('shows code read-only with line numbers', async () => {
    read.mockResolvedValue(file({ path: 'src/index.ts', content: 'const a = 1\nconst b = 2\n', size: 24 }))

    const container = await renderViewer('src/index.ts')

    const viewer = container.querySelector('[data-testid="code-viewer"]')
    expect(viewer?.querySelector('.cm-content')?.textContent).toContain('const b = 2')
    expect(viewer?.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false')
    expect(viewer?.querySelector('.cm-lineNumbers')).not.toBeNull()
    expect(container.textContent).not.toContain('Preview')
  })

  it.each(['src/index.ts', 'README.md'])('selects and copies the entire source of %s, including lines outside the viewport', async (path) => {
    const content = Array.from({ length: 1000 }, (_, index) => `const value${index} = ${index}`).join('\n') + '\n'
    read.mockResolvedValue(file({ path, content, size: content.length }))
    const container = await renderViewer(path)
    if (path.endsWith('.md')) {
      const source = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Source')!
      await act(async () => source.click())
    }
    const host = container.querySelector('[data-testid="code-viewer"]')!
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
    expect(host.textContent).not.toContain('value999')

    await rightClick(view.contentDOM)
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim()))
      .toEqual(['Copy', 'Select all'])
    expect(menuItem('Copy').hasAttribute('data-disabled')).toBe(true)
    await choose('Select all')
    expect(view.state.selection.main.from).toBe(0)
    expect(view.state.selection.main.to).toBe(content.length)
    await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM))

    await rightClick(view.contentDOM)
    await choose('Copy')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(content)
    expect(view.state.doc.toString()).toBe(content)
  })

  it('copies just the selected source text and preserves the selection after the menu closes', async () => {
    read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello world', size: 11 }))
    const container = await renderViewer('notes.txt')
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!
    await act(async () => view.dispatch({ selection: { anchor: 6, head: 11 } }))

    await rightClick(view.contentDOM)
    await choose('Copy')
    expect(writeText).toHaveBeenCalledExactlyOnceWith('world')
    expect(view.state.selection.main.from).toBe(6)
    expect(view.state.selection.main.to).toBe(11)
    await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM))
  })

  it('copies the Markdown selection captured before the menu took focus', async () => {
    read.mockResolvedValue(file({ content: '# Title\n\nHello **world**.', size: 25 }))
    const container = await renderViewer('README.md')
    const word = container.querySelector('.markdown-preview strong')!
    window.getSelection()!.selectAllChildren(word)

    await rightClick(word)
    expect(menuItem('Copy').hasAttribute('data-disabled')).toBe(false)
    window.getSelection()!.removeAllRanges()
    await choose('Copy')
    expect(writeText).toHaveBeenCalledExactlyOnceWith('world')
  })

  it('selects only the rendered Markdown contents, then copies them without source markup or the toolbar', async () => {
    read.mockResolvedValue(file({ content: '# Title\n\nHello **world**.', size: 25 }))
    const container = await renderViewer('README.md')
    const preview = container.querySelector('.markdown-preview')!

    // A selection outside the document must not be offered for copying.
    window.getSelection()!.selectAllChildren(container.querySelector('[title="README.md"]')!)
    await rightClick(preview)
    expect(menuItem('Copy').hasAttribute('data-disabled')).toBe(true)
    await choose('Select all')
    const selected = window.getSelection()!.toString()
    expect(selected).toContain('Title')
    expect(selected).toContain('Hello world.')
    expect(selected).not.toContain('README.md')
    expect(selected).not.toContain('Preview')
    expect(selected).not.toContain('**')
    expect(preview.contains(window.getSelection()!.anchorNode)).toBe(true)
    expect(preview.contains(window.getSelection()!.focusNode)).toBe(true)

    await rightClick(preview)
    await choose('Copy')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(selected)
  })

  it.each(['empty.txt', 'empty.md'])('disables Copy and Select all for an empty file: %s', async (path) => {
    read.mockResolvedValue(file({ path }))
    const container = await renderViewer(path)
    await rightClick(container.querySelector('.markdown-preview, [data-testid="code-viewer"]')!)
    expect(menuItem('Copy').hasAttribute('data-disabled')).toBe(true)
    expect(menuItem('Select all').hasAttribute('data-disabled')).toBe(true)
  })

  it('shows clipboard errors and clears them after a successful copy', async () => {
    read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello', size: 5 }))
    writeText.mockRejectedValueOnce(new Error("Error invoking remote method 'clipboard:write-text': Error: Clipboard unavailable."))
    const container = await renderViewer('notes.txt')
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!
    await act(async () => view.dispatch({ selection: { anchor: 0, head: 5 } }))

    await rightClick(view.contentDOM)
    await choose('Copy')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Clipboard unavailable.')
    expect(view.state.doc.toString()).toBe('hello')

    await rightClick(view.contentDOM)
    await choose('Copy')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(writeText).toHaveBeenLastCalledWith('hello')
  })

  it('uses the code preview font setting and follows changes to it', async () => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { check: (query: string) => query.includes('Fira Code') || query.includes('JetBrains Mono') }
    })
    try {
      localStorage.setItem(TERMINAL_SETTINGS_STORAGE_KEY, JSON.stringify({ family: 'JetBrains Mono', codeFamily: 'Fira Code' }))
      read.mockResolvedValue(file({ path: 'src/index.ts', content: 'const a = 1\n', size: 12 }))

      const container = await renderViewer('src/index.ts')
      const scroller = container.querySelector('[data-testid="code-viewer"] .cm-scroller')
      expect(scroller).not.toBeNull()
      expect(getComputedStyle(scroller!).fontFamily).toContain('Fira Code')

      await act(async () => {
        saveTerminalSettings({
          ...JSON.parse(localStorage.getItem(TERMINAL_SETTINGS_STORAGE_KEY)!),
          codeFamily: 'JetBrains Mono'
        })
      })
      expect(getComputedStyle(scroller!).fontFamily).toContain('JetBrains Mono')
    } finally {
      delete (document as { fonts?: unknown }).fonts
    }
  })

  it('explains binary, oversized, and unreadable files', async () => {
    read.mockResolvedValueOnce(file({ path: 'a.bin', content: null, binary: true, size: 10 }))
    let container = await renderViewer('a.bin')
    expect(container.textContent).toContain('Binary file — preview not available.')

    read.mockResolvedValueOnce(file({ path: 'big.log', content: null, tooLarge: true, size: 3 * 1024 * 1024 }))
    container = await renderViewer('big.log')
    expect(container.textContent).toContain('File is 3.0 MB; previews are limited to 2 MB.')

    read.mockRejectedValueOnce(new Error("Error invoking remote method 'files:read': Error: File not found."))
    container = await renderViewer('gone.txt')
    expect(container.textContent).toContain('File not found.')
    expect(container.textContent).not.toContain('invoking remote method')
  })

  it('shows a picture as one, never reading it as text, with the folder\'s other pictures a key away', async () => {
    image.mockResolvedValue({ mime: 'image/png', size: 2048, width: 640, height: 480, bytes: new Uint8Array([0x89, 0x50]) })
    list.mockResolvedValue({ path: 'assets', entries: [
      { name: 'b.png', kind: 'file' }, { name: 'a.svg', kind: 'file' }, { name: 'notes.txt', kind: 'file' }, { name: 'icons', kind: 'directory' },
    ], truncated: false })
    const onOpenFile = vi.fn()
    const container = await renderViewer('assets/b.png', { onOpenFile })
    await act(async () => {})

    expect(read).not.toHaveBeenCalled()
    expect(image).toHaveBeenCalledWith({ sessionId: 'session-1', path: 'assets/b.png' })
    expect(container.querySelector('[data-testid="image-file-image"]')?.getAttribute('src')).toMatch(/^blob:/)
    expect(container.querySelector('[data-testid="image-file-meta"]')?.textContent).toBe('640 × 480 · PNG · 2.0 KB')
    expect(container.textContent).toContain('2 of 2 pictures in assets/')

    // ← opens the picture before it in the folder, in the order the tree shows.
    container.querySelector<HTMLElement>('[data-testid="file-viewer"]')?.focus()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(onOpenFile).toHaveBeenCalledWith('assets/a.svg')
  })

  it('opens relative links in the viewer and web links through window.open', async () => {
    const markdown = '[Setup](setup.md) and [Site](https://example.com/docs)\n'
    read.mockResolvedValue(file({ content: markdown, size: markdown.length }))
    const onOpenFile = vi.fn()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    const container = await renderViewer('docs/guide.md', { onOpenFile })
    const links = container.querySelectorAll<HTMLAnchorElement>('.markdown-preview a')

    await act(async () => {
      links[0]?.click()
      links[1]?.click()
    })
    expect(onOpenFile).toHaveBeenCalledWith('docs/setup.md')
    expect(open).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer')
  })

  it('reloads and closes from the header', async () => {
    read.mockResolvedValue(file({ path: 'a.txt', content: 'one', size: 3 }))
    const onClose = vi.fn()
    const container = await renderViewer('a.txt', { onClose })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Reload file"]')?.click()
    })
    expect(read).toHaveBeenCalledTimes(2)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Close file"]')?.click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('wraps long source lines unless turned off, and remembers the choice', async () => {
    localStorage.clear()
    read.mockResolvedValue(file({ path: 'a.txt', content: 'x'.repeat(500), size: 500 }))
    const container = await renderViewer('a.txt')
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="file-viewer-wrap"]')!
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.cm-content')?.classList.contains('cm-lineWrapping')).toBe(true)
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(container.querySelector('.cm-content')?.classList.contains('cm-lineWrapping')).toBe(false)
    expect(localStorage.getItem(CODE_WRAP_STORAGE_KEY)).toBe('off')

    read.mockResolvedValue(file({ path: 'b.md', content: '# Title', size: 7 }))
    const markdown = await renderViewer('b.md')
    expect(markdown.querySelector('[data-testid="file-viewer-wrap"]')).toBeNull()
    const modes = markdown.querySelector('[aria-label="Markdown view"]')!
    await act(async () => modes.querySelectorAll('button')[1]!.click())
    expect(modes.previousElementSibling?.getAttribute('aria-label')).toBe('Wrap long lines')
    expect(modes.parentElement?.classList.contains('h-9')).toBe(true)
    localStorage.clear()
  })

  async function renderTabs() {
    read.mockImplementation(async ({ path }: { path: string }) => file({ path, content: '# Hi' }))
    const files = useWorkspace.getState()
    const id = session.id
    function Host() {
      const path = useWorkspace(state => state.openFiles[id])
      return path ? createElement(FileViewer, {
        session, path, beside: true,
        onOpenFile: next => files.openFile(id, next),
        onClose: () => files.closeFile(id),
      }) : null
    }
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(createElement(Host)))
    const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    return { container, button }
  }

  it('reuses the preview slot after selecting a retained tab', async () => {
    const files = useWorkspace.getState()
    const id = session.id
    files.openFile(id, 'lorem.txt', true)
    files.openFile(id, 'mandelbrot.py')
    const { container, button } = await renderTabs()
    const paths = () => Array.from(container.querySelectorAll('[aria-label="Open files"] [aria-pressed]'),
      item => item.getAttribute('aria-label'))
    await act(async () => files.openFile(id, 'life.py'))
    expect(paths()).toEqual(['lorem.txt', 'life.py'])
    await act(async () => button('lorem.txt').click())
    expect(paths()).toEqual(['lorem.txt', 'life.py'])
    await act(async () => files.openFile(id, 'mandelbrot.py'))
    expect(paths()).toEqual(['lorem.txt', 'mandelbrot.py'])
    await act(async () => files.closeFile(id))
  })

  it('switches tabs, remembers source mode and closes individual previews before the viewer', async () => {
    const files = useWorkspace.getState()
    const id = session.id
    files.openFile(id, 'a/readme.md', true)
    files.openFile(id, 'b/readme.md', true)
    files.openFile(id, 'notes.txt', true)
    const { container, button } = await renderTabs()
    await act(async () => button('a/readme.md').click())
    expect(button('a/readme.md').getAttribute('aria-pressed')).toBe('true')
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[aria-label="Markdown view"] button')[1]!.click())
    await act(async () => button('b/readme.md').click())
    expect(container.querySelector('[aria-label="Wrap long lines"]')).toBeNull()
    await act(async () => button('a/readme.md').click())
    expect(button('Wrap long lines')).toBeTruthy()
    await act(async () => button('Close notes.txt').click())
    expect(useWorkspace.getState().openFiles[id]).toBe('a/readme.md')
    await act(async () => closeListener?.())
    expect(useWorkspace.getState().openFiles[id]).toBe('b/readme.md')
    expect(container.querySelector('[aria-label="Open files"]')).toBeNull()
    await act(async () => button('Close file').click())
    expect(useWorkspace.getState().fileTabs[id]).toBeUndefined()
    expect(useWorkspace.getState().besideFiles[id]).toBeUndefined()
    expect(container.querySelector('[data-testid="file-viewer"]')).toBeNull()
  })

  it('moves beside the chat and back only where the host offers it', async () => {
    read.mockResolvedValue(file({ path: 'a.txt', content: 'one', size: 3 }))
    const plain = await renderViewer('a.txt')
    expect(plain.querySelector('[data-testid="file-viewer-place"]')).toBeNull()

    const onPlace = vi.fn()
    const over = await renderViewer('a.txt', { onPlace })
    const toBeside = over.querySelector<HTMLButtonElement>('[data-testid="file-viewer-place"]')!
    expect(toBeside.getAttribute('aria-label')).toBe('Open beside the chat')
    await act(async () => toBeside.click())
    expect(onPlace).toHaveBeenLastCalledWith(true)

    const beside = await renderViewer('a.txt', { onPlace, beside: true })
    expect(beside.querySelector('[data-testid="file-viewer"]')?.hasAttribute('data-beside')).toBe(true)
    const header = (container: HTMLElement) => container.querySelector('[data-testid="file-viewer"]')!.firstElementChild!
    expect(header(over).className).toBe(header(beside).className)
    const toOver = beside.querySelector<HTMLButtonElement>('[data-testid="file-viewer-place"]')!
    expect(toOver.getAttribute('aria-label')).toBe('Expand over the chat')
    await act(async () => toOver.click())
    expect(onPlace).toHaveBeenLastCalledWith(false)
  })

  describe('closing (Escape, Ctrl+W)', () => {
    const escape = (target: EventTarget) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })

    it('closes on Escape in the viewer, and tells the main process while it is open', async () => {
      read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello' }))
      fileViewer.setOpen.mockClear()
      const onClose = vi.fn()
      const container = await renderViewer('notes.txt', { onClose })
      expect(fileViewer.setOpen).toHaveBeenLastCalledWith(true)
      const viewer = container.querySelector<HTMLElement>('[tabindex]')!
      viewer.focus()
      await escape(viewer)
      expect(onClose).toHaveBeenCalledTimes(1)
      act(() => roots.splice(0).forEach((root) => root.unmount()))
      expect(fileViewer.setOpen).toHaveBeenLastCalledWith(false)
    })

    it('beside the chat, closes only on an Escape pressed in it', async () => {
      read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello' }))
      const onClose = vi.fn()
      const container = await renderViewer('notes.txt', { onClose, beside: true, onPlace: () => undefined })
      const chat = document.createElement('button')
      document.body.append(chat)
      chat.focus()
      await escape(chat)
      ;(document.activeElement as HTMLElement | null)?.blur()
      await escape(document.body)
      expect(onClose).not.toHaveBeenCalled()
      const viewer = container.querySelector<HTMLElement>('[data-testid="file-viewer"]')!
      viewer.focus()
      await escape(viewer)
      expect(onClose).toHaveBeenCalledTimes(1)
      chat.remove()
    })

    it('closes when the main process passes on Ctrl+W', async () => {
      read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello' }))
      const onClose = vi.fn()
      await renderViewer('notes.txt', { onClose })
      act(() => closeListener?.())
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('leaves Escape to a text field, a terminal, an open dialog and the search bar', async () => {
      read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello' }))
      const onClose = vi.fn()
      const container = await renderViewer('notes.txt', { onClose })
      const outside = document.createElement('div')
      outside.innerHTML = '<textarea id="box"></textarea><div class="xterm"><textarea id="term"></textarea></div>'
      document.body.append(outside)
      for (const id of ['box', 'term']) {
        const field = document.getElementById(id)!
        field.focus()
        await escape(field)
      }
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      document.body.append(dialog)
      const viewer = container.querySelector<HTMLElement>('[tabindex]')!
      viewer.focus()
      await escape(viewer)
      dialog.remove()
      await act(async () => {
        viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))
      })
      const input = container.querySelector<HTMLInputElement>('[data-testid="file-find-input"]')!
      await escape(input)
      expect(container.querySelector('[data-testid="file-find"]')).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
      outside.remove()
    })
  })

  describe('find (Ctrl+F)', () => {
    const findInput = (container: HTMLElement): HTMLInputElement | null =>
      container.querySelector<HTMLInputElement>('[data-testid="file-find-input"]')
    const findStatus = (container: HTMLElement): string =>
      container.querySelector('[data-testid="file-find-status"]')?.textContent ?? ''
    const press = (init: KeyboardEventInit, target: EventTarget = document.activeElement ?? document.body): Promise<void> =>
      act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) })
    const type = async (container: HTMLElement, value: string): Promise<void> => {
      await act(async () => {
        const field = findInput(container)!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      // Typing waits a moment before it searches.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    }

    it('searches the whole source, including lines that are not drawn, and steps through the matches', async () => {
      const content = Array.from({ length: 1000 }, (_, index) => `const value${index} = ${index}`).join('\n')
      read.mockResolvedValue(file({ path: 'src/index.ts', content, size: content.length }))
      const container = await renderViewer('src/index.ts')
      const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!
      expect(container.querySelector('[data-testid="file-find"]')).toBeNull()

      await press({ key: 'f', ctrlKey: true })
      expect(document.activeElement).toBe(findInput(container))
      // Case does not matter; value99, value990 … value999 match.
      await type(container, 'VALUE99')
      expect(findStatus(container)).toBe('1 of 11')

      await press({ key: 'Enter' }, findInput(container)!)
      expect(findStatus(container)).toBe('2 of 11')
      await press({ key: 'Enter', shiftKey: true }, findInput(container)!)
      await press({ key: 'Enter', shiftKey: true }, findInput(container)!)
      expect(findStatus(container)).toBe('11 of 11')
      // The last match is far below the first lines, yet it is marked once the view has gone to it.
      await vi.waitFor(() => expect(view.contentDOM.querySelector('.cm-searchMatch-selected')?.textContent).toBe('value99'))

      await press({ key: 'Escape' }, findInput(container)!)
      expect(container.querySelector('[data-testid="file-find"]')).toBeNull()
      expect(view.contentDOM.querySelector('.cm-searchMatch')).toBeNull()
    })

    it('starts with the selected source text as the query', async () => {
      read.mockResolvedValue(file({ path: 'notes.txt', content: 'hello world, world', size: 18 }))
      const container = await renderViewer('notes.txt')
      const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!
      await act(async () => view.dispatch({ selection: { anchor: 6, head: 11 } }))
      view.focus()

      await press({ key: 'f', ctrlKey: true })
      expect(findInput(container)?.value).toBe('world')
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
      expect(findStatus(container)).toBe('1 of 2')
    })

    it('searches the rendered Markdown and keeps the query when switching to the source', async () => {
      read.mockResolvedValue(file({ content: '# Title\n\nSome **bold** text and more text.', size: 40 }))
      const container = await renderViewer('README.md')

      await press({ key: 'f', ctrlKey: true })
      await type(container, 'text')
      expect(findStatus(container)).toBe('1 of 2')
      // Markup is not text in the preview.
      await type(container, '**bold')
      expect(findStatus(container)).toBe('No results')

      const source = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Source')!
      await act(async () => source.click())
      await act(async () => {})
      expect(findInput(container)?.value).toBe('**bold')
      expect(findStatus(container)).toBe('1 of 1')
    })

    it('leaves Ctrl+F alone while the focus is outside the viewer', async () => {
      read.mockResolvedValue(file({ path: 'a.txt', content: 'one', size: 3 }))
      const container = await renderViewer('a.txt')
      const outside = document.createElement('input')
      document.body.append(outside)
      outside.focus()

      await press({ key: 'f', ctrlKey: true }, outside)
      expect(container.querySelector('[data-testid="file-find"]')).toBeNull()
      outside.remove()
    })
  })
})
