// @vitest-environment happy-dom
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@tiptap/pm/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMarkdown } from '../src/renderer/components/inbox/ChatMarkdown'

/*
 * ChatEditorContent relies on Tiptap internals (see the note at the top of that file). A failure here after a Tiptap
 * upgrade means one of them changed.
 */
const TEXT = 'Before `code`.\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nAfter.'
let root: Root
let container: HTMLDivElement
const settle = async (ms = 0): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) }) }
const blocks = (): Element[] => Array.from(container.querySelectorAll('.chat-code-block'))

describe('chat editor content', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    await settle(5)
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('draws a reply once: its node views are never swapped, on mounting or on leaving', async () => {
    const setProps = vi.spyOn(EditorView.prototype, 'setProps')
    const swaps = (): number => setProps.mock.calls.filter(([props]) => 'nodeViews' in props).length
    await act(async () => root.render(h(ChatMarkdown, { text: TEXT })))
    await settle()
    expect(blocks()).toHaveLength(1)
    expect(swaps()).toBe(0)
    await act(async () => root.render(null))
    expect(swaps()).toBe(0)
  })

  it('shows the code block with its text and its buttons', async () => {
    await act(async () => root.render(h(ChatMarkdown, { text: TEXT })))
    await settle()
    expect(container.querySelectorAll('.chat-markdown')).toHaveLength(1)
    expect(container.textContent).toContain('Before code.')
    expect(blocks()[0]!.querySelector('code')!.textContent).toContain('const a = 1')
    expect(blocks()[0]!.querySelector('[aria-label="Copy code"]')).not.toBeNull()
  })

  it('keeps drawing text that streams in, a new code block included', async () => {
    await act(async () => root.render(h(ChatMarkdown, { text: 'Start' })))
    await act(async () => root.render(h(ChatMarkdown, { text: `Start\n\n${TEXT}` })))
    await settle(200)
    expect(container.textContent).toContain('After.')
    expect(blocks()[0]!.querySelector('[aria-label="Copy code"]')).not.toBeNull()
  })

  it('destroys the editor once the reply is gone', async () => {
    const destroy = vi.spyOn(EditorView.prototype, 'destroy')
    await act(async () => root.render(h(ChatMarkdown, { text: TEXT })))
    await settle(5)
    expect(destroy).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    await settle(5)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('comes up whole in strict mode, which mounts everything twice', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await act(async () => root.render(h(StrictMode, null, h(ChatMarkdown, { text: TEXT }))))
    await settle(5)
    expect(container.querySelectorAll('.chat-markdown')).toHaveLength(1)
    expect(blocks()[0]!.querySelector('[aria-label="Copy code"]')).not.toBeNull()
    expect(errors).not.toHaveBeenCalled()
  })
})
