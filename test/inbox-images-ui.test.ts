// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ImageReadResponse } from '../src/shared/types'
import { ChatMessageView } from '../src/renderer/components/inbox/ChatMessageView'
import { ChatImagesProvider, useChatImages } from '../src/renderer/components/inbox/ChatImages'
import { ImageViewer } from '../src/renderer/components/images/ImageViewer'
import { forgetImages } from '../src/renderer/lib/image-cache'
import type { ChatImageScope } from '../src/renderer/lib/chat-images'
import { useImageViewer, type ViewerImage } from '../src/renderer/store/image-viewer'

const DIR = '/home/me/app'
const MODEL = { id: 'm', providerId: 'p' }

let root: Root | undefined
const filesImage = vi.fn(async (request: { path: string }): Promise<ImageReadResponse> => {
  if (request.path.includes('missing')) throw new Error("Error invoking remote method 'files:image': Error: File not found.")
  return { mime: 'image/png', size: 2048, width: 1280, height: 800, bytes: new Uint8Array([1, 2, 3]) }
})
const chatImage = vi.fn(async (): Promise<ImageReadResponse> => ({ mime: 'image/jpeg', size: 4096, width: 800, height: 600, bytes: new Uint8Array([4]) }))
const writeImage = vi.fn(async () => undefined)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { files: { image: filesImage, list: vi.fn(async () => ({ path: '', entries: [], truncated: false })) }, chat: { image: chatImage }, clipboard: { writeText: vi.fn(), writeImage } },
  })
  filesImage.mockClear()
  chatImage.mockClear()
  forgetImages('')
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  act(() => useImageViewer.getState().close())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mount(children: ReactNode): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(children))
  await act(async () => {})
  return container
}

const q = (selector: string, scope: ParentNode = document.body): HTMLElement | null => scope.querySelector<HTMLElement>(selector)
const all = (selector: string, scope: ParentNode = document.body): HTMLElement[] => Array.from(scope.querySelectorAll<HTMLElement>(selector))
const click = (element: HTMLElement | null) => act(async () => { element?.click() })

const scope: ChatImageScope = { threadId: 'ses_one', directory: DIR, openFile: vi.fn(), reveal: vi.fn() }

/** A conversation's messages with what they need to open their pictures, as the thread view gives them. */
function Conversation({ messages }: { messages: ChatMessage[] }): JSX.Element {
  const value = useChatImages(messages, scope)
  const children = [...messages.map((message) => createElement(ChatMessageView, { key: message.id, message, directory: DIR })), createElement(ImageViewer, { key: 'viewer' })]
  return createElement(ChatImagesProvider, { value, children })
}

function reply(text: string, extra: Partial<Extract<ChatMessage, { kind: 'assistant' }>> = {}): ChatMessage {
  return { kind: 'assistant', id: 'msg_reply', time: 2, agent: 'build', model: MODEL, parts: [{ kind: 'text', text }], completed: true, ...extra }
}

describe('pictures in the conversation', () => {
  it('shows the pictures the person sent above the bubble, at a real size, and opens them', async () => {
    const message: ChatMessage = {
      kind: 'user', id: 'msg_user', time: 1, text: 'Fix the error message',
      attachments: [
        { id: 'msg_user-0', name: 'login.png', mime: 'image/png', size: 900, thumbnail: 'data:image/png;base64,AA==', width: 1280, height: 800 },
        { id: 'msg_user-1', name: 'run.log', mime: 'text/plain', size: 2048 },
      ],
    }
    const view = await mount(createElement(Conversation, { messages: [message] }))
    const tile = q('[data-testid="chat-sent-image"]', view)!
    expect(tile.style.height).toBe('120px')
    expect(tile.style.width).toBe('192px')
    // The file that is no picture stays in the bubble, as a chip.
    expect(q('[data-testid="chat-sent-file"]', view)?.textContent).toContain('run.log')
    expect(q('[data-chat-message="msg_user"]', view)?.textContent).not.toContain('login.png')

    await click(tile)
    await act(async () => {})
    expect(q('[data-testid="image-viewer"]')).not.toBeNull()
    expect(chatImage).toHaveBeenCalledWith({ kind: 'message', threadId: 'ses_one', messageId: 'msg_user', index: 0 })
    expect(q('[data-testid="image-viewer-caption"]')?.textContent).toContain('login.png')
  })

  it('draws the picture files a reply shows side by side, and says why one is not shown', async () => {
    const view = await mount(createElement(Conversation, {
      messages: [reply('Before and after:\n\n![Before](shots/before.png) ![After](shots/after.png)\n\n![Gone](shots/missing.png)\n\n![Elsewhere](/etc/a.png)')],
    }))
    await act(async () => {})
    const row = q('.chat-image-row', view)
    expect(row?.getAttribute('data-count')).toBe('2')
    const cards = all('[data-testid="chat-reply-image"]', view)
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Open Before', 'Open After'])
    expect(cards[0]!.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
    expect(filesImage).toHaveBeenCalledWith({ sessionId: 'ses_one', path: 'shots/before.png' })
    const notes = all('[data-testid="chat-missing-image"]', view).map((note) => note.textContent)
    expect(notes[0]).toContain('File not found.')
    expect(notes[1]).toContain('/etc/a.png is not a picture in this folder')

    await click(cards[1]!)
    expect(useImageViewer.getState().open?.images.map((image) => image.name)).toEqual(['Before', 'After', 'Gone'])
    expect(useImageViewer.getState().open?.index).toBe(1)
  })

  it('folds a line of more than four pictures behind "+N" on the fourth', async () => {
    const line = Array.from({ length: 6 }, (_, index) => `![Page ${index + 1}](shots/p${index + 1}.png)`).join(' ')
    const view = await mount(createElement(Conversation, { messages: [reply(line)] }))
    await act(async () => {})
    expect(q('.chat-image-row', view)?.getAttribute('data-count')).toBe('4')
    const cards = all('[data-testid="chat-reply-image"]', view)
    expect(cards).toHaveLength(4)
    expect(cards[3]!.textContent).toBe('+2')
    await click(cards[3]!)
    // All six are in the viewer, so the folded ones are a step away.
    expect(useImageViewer.getState().open?.images).toHaveLength(6)
  })

  it('never loads a web picture: it offers the system browser instead', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const view = await mount(createElement(Conversation, { messages: [reply('![diagram](https://example.com/diagram.png)')] }))
    const card = q('[data-testid="chat-remote-image"]', view)
    expect(card?.textContent).toContain('diagram · remote image not loaded')
    expect(card?.textContent).toContain('https://example.com/diagram.png')
    expect(card?.querySelector('img')).toBeNull()
    expect(filesImage).not.toHaveBeenCalled()
    await click(q('[data-testid="chat-remote-image-open"]', view))
    expect(open).toHaveBeenCalledWith('https://example.com/diagram.png', '_blank', 'noopener,noreferrer')
  })

  it('puts the pictures a tool gave the agent small on its line, and opens them among the others', async () => {
    const message = reply('', {
      parts: [{
        kind: 'tool', id: 'call-shot', name: 'read', status: 'completed', input: '{"path":"/home/me/app/shot.png"}', output: 'Image read successfully',
        images: [{ index: 1, name: 'shot.png', path: `${DIR}/shot.png`, mime: 'image/jpeg', size: 400, width: 800, height: 600, thumbnail: 'data:image/jpeg;base64,AA==' }],
      }],
    })
    const view = await mount(createElement(Conversation, { messages: [message] }))
    const thumb = q('[data-testid="chat-tool-image"]', view)!
    expect(thumb.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AA==')
    await click(thumb)
    await act(async () => {})
    expect(chatImage).toHaveBeenCalledWith({ kind: 'tool', threadId: 'ses_one', messageId: 'msg_reply', partId: 'call-shot', index: 1 })
    expect(q('[data-testid="image-viewer-caption"]')?.textContent).toContain('shot.png')
  })
})

function images(count: number): ViewerImage[] {
  return Array.from({ length: count }, (_, index) => ({
    key: `test:${index}`,
    name: `Picture ${index + 1}`,
    group: index < 2 ? 'You · 14:28' : 'Agent · 14:30',
    thumbnail: 'data:image/png;base64,AA==',
    read: async () => ({ mime: 'image/png', size: 1024 * (index + 1), width: 400, height: 300, bytes: new Uint8Array([index]) }),
  }))
}

describe('the image viewer', () => {
  it('steps through the pictures with the arrows, by group in the filmstrip, and closes on Escape', async () => {
    await mount(createElement(ImageViewer))
    await act(async () => useImageViewer.getState().show(images(3), 0))
    await act(async () => {})
    const viewer = q('[data-testid="image-viewer"]')!
    expect(q('[data-testid="image-viewer-position"]')?.textContent).toBe('1 of 3')
    expect(q('[data-testid="image-viewer-image"]')?.getAttribute('src')).toMatch(/^blob:/)
    expect(q('[data-testid="image-viewer-caption"]')?.textContent).toContain('400 × 300')
    expect(all('[data-testid="image-viewer-strip"] span').map((label) => label.textContent).filter(Boolean)).toEqual(['You · 14:28', 'Agent · 14:30'])

    const key = (name: string) => act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })) })
    await key('ArrowRight')
    await key('ArrowRight')
    await key('ArrowRight')
    expect(q('[data-testid="image-viewer-position"]')?.textContent).toBe('3 of 3')
    await key('Home')
    expect(useImageViewer.getState().open?.index).toBe(0)
    await click(all('[data-testid="image-viewer-thumb"]')[1]!)
    expect(useImageViewer.getState().open?.index).toBe(1)

    await key('Escape')
    expect(useImageViewer.getState().open).toBeNull()
    expect(q('[data-testid="image-viewer"]')).toBeNull()
  })

  it('zooms from fitted to the picture\'s own size and back with 1 and 0', async () => {
    await mount(createElement(ImageViewer))
    await act(async () => useImageViewer.getState().show(images(1), 0))
    await act(async () => {})
    const viewer = q('[data-testid="image-viewer"]')!
    const zoom = () => q('[data-testid="image-viewer-zoom"]')?.textContent
    expect(zoom()).toBe('Fit')
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })) })
    expect(zoom()).toBe('100%')
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true })) })
    expect(zoom()).toBe('125%')
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })) })
    // Fitted into a stage the test does not lay out, the picture's own size is the most it is drawn at.
    expect(zoom()).not.toBe('125%')
    // One picture has no filmstrip and no position.
    expect(q('[data-testid="image-viewer-strip"]')).toBeNull()
    expect(q('[data-testid="image-viewer-position"]')?.textContent).toBe('')
  })

  it('zooms on a double click on the picture only, not on two quick clicks on an arrow', async () => {
    await mount(createElement(ImageViewer))
    await act(async () => useImageViewer.getState().show(images(3), 0))
    await act(async () => {})
    const zoom = () => q('[data-testid="image-viewer-zoom"]')?.textContent
    const next = q('[aria-label="Next image"]')!
    await click(next)
    await act(async () => { next.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 1200, clientY: 400 })) })
    expect(useImageViewer.getState().open?.index).toBe(1)
    expect(zoom()).toBe('Fit')
    await act(async () => { q('[data-testid="image-viewer-image"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(zoom()).not.toBe('Fit')
  })

  it('closes and leads back to the message a picture is in', async () => {
    const reveal = vi.fn()
    await mount(createElement(ImageViewer))
    await act(async () => useImageViewer.getState().show([{ ...images(1)[0]!, reveal, source: 'Agent · 14:30' }], 0))
    await click(q('[data-testid="image-viewer-source"]'))
    expect(reveal).toHaveBeenCalled()
    expect(useImageViewer.getState().open).toBeNull()
  })
})
