// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { messageInput } from './helpers/chat-input'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatComposer } from '../src/renderer/components/inbox/ChatComposer'
import type { ChatDraft, ChatDraftRequest } from '../src/shared/types'

let dispose: (() => void) | undefined
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => { await act(async () => dispose?.()); vi.unstubAllGlobals(); document.body.innerHTML = '' })
async function setup(fail = false) {
  let draft: ChatDraft = { text: '', revision: 0, attachments: [] }
  const request = vi.fn(async (input: ChatDraftRequest) => {
    if (input.action === 'text') draft = { ...draft, text: input.text, revision: draft.revision + 1 }
    if (input.action === 'add' || input.action === 'tree') draft = { ...draft, revision: draft.revision + 1, attachments: [...draft.attachments, { id: 'file-one', name: input.action === 'add' ? input.name : 'source.ts', mime: 'image/png', size: 3, thumbnail: 'data:image/png;base64,eA==' }] }
    if (input.action === 'remove') draft = { ...draft, revision: draft.revision + 1, attachments: [] }
    return draft
  })
  Object.defineProperty(window, 'api', { configurable: true, value: { chat: { draft: request } } })
  const send = vi.fn(async () => { if (fail) throw new Error('Service unavailable') })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  dispose = () => root.unmount()
  await act(async () => root.render(createElement(ChatComposer, {
    draftKey: 'thread:ses_one', agent: 'build', model: { id: 'm', providerId: 'p' },
    options: { status: 'ready', value: { agents: [], models: [], defaultModel: null, defaultAgent: null, skills: [] } },
    onAgentChange: () => {}, onModelChange: () => {}, onSend: send,
  })))
  return { container, request, send }
}
function image() { return new File([new Uint8Array([1, 2, 3])], 'screen.png', { type: 'image/png' }) }
async function paste(container: HTMLElement) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files: [image()] } })
  await act(async () => messageInput(container).contentDOM.dispatchEvent(event))
}
describe('Inbox attachment inputs', () => {
  it('opens the chooser and stages selected files with removable thumbnails', async () => {
    const { container, request } = await setup()
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!
    const click = vi.spyOn(input, 'click')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Attach files"]')!.click())
    expect(click).toHaveBeenCalled()
    Object.defineProperty(input, 'files', { configurable: true, value: [image()] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'add', name: 'screen.png', data: new Uint8Array([1, 2, 3]) }))
    // A picture is a tile in the tray: its preview, named for the screen reader, with a button that removes it.
    const tile = container.querySelector<HTMLElement>('[data-testid="composer-attachment-image"]')
    expect(tile?.getAttribute('aria-label')).toMatch(/^screen\.png, 3 B\./)
    expect(tile?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,eA==')
    expect(container.querySelector('[role="list"]')?.getAttribute('aria-label')).toBe('Attachments: 1 image · 3 B')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove screen.png"]')!.click())
    expect(container.querySelector('[data-testid="composer-attachment-image"]')).toBeNull()
  })
  it('sends pasted images without text and retains them after failure', async () => {
    const { container, send } = await setup(true)
    await paste(container)
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!
    expect(button.disabled).toBe(false)
    await act(async () => button.click())
    expect(send).toHaveBeenCalledWith('', { attachmentIds: ['file-one'], draftRevision: 2 })
    expect(container.querySelector('[data-testid="composer-attachment-image"] img')).not.toBeNull()
    expect(container.textContent).toContain('Service unavailable')
  })
  it('accepts external file-manager drops', async () => {
    const { container, request } = await setup()
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], items: [], files: [image()], getData: () => '' } })
    await act(async () => container.querySelector('[data-testid="chat-composer"]')!.dispatchEvent(drop))
    expect(drop.defaultPrevented).toBe(true)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'add', name: 'screen.png' }))
  })
  it('accepts MDE sidebar drops through the typed source reference', async () => {
    const { container, request } = await setup()
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['application/x-mde-file-tree-entry'], items: [], getData: () => JSON.stringify({ sessionId: 'fld_app', path: 'src/source.ts' }) } })
    await act(async () => container.querySelector('[data-testid="chat-composer"]')!.dispatchEvent(drop))
    expect(request).toHaveBeenCalledWith({ key: 'thread:ses_one', action: 'tree', sessionId: 'fld_app', path: 'src/source.ts' })
    expect(container.querySelector('[data-testid="composer-attachment-image"]')?.getAttribute('aria-label')).toMatch(/^source\.ts,/)
  })
  it('shows files that are not pictures as chips, and a drop target while files are dragged over the box', async () => {
    const { container, request } = await setup()
    request.mockImplementationOnce(async () => ({ text: '', revision: 1, attachments: [{ id: 'log', name: 'run.log', mime: 'text/plain', size: 2048 }] }))
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], items: [], files: [new File(['x'], 'run.log', { type: 'text/plain' })], getData: () => '' } })
    await act(async () => container.querySelector('[data-testid="chat-composer"]')!.dispatchEvent(drop))
    const chip = container.querySelector('[data-testid="composer-attachment-file"]')
    expect(chip?.textContent).toContain('run.log')
    expect(chip?.textContent).toContain('2.0 KB')
    expect(chip?.textContent).toContain('log')

    const over = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'], items: [] } })
    await act(async () => container.querySelector('[data-testid="chat-composer"]')!.dispatchEvent(over))
    expect(container.querySelector('[data-testid="composer-drop-target"]')?.textContent).toContain('Drop to attach')
  })
  it('puts the files in a new order when one is dragged onto another', async () => {
    const { container, request } = await setup()
    request.mockImplementation(async (input: ChatDraftRequest) => input.action === 'order'
      ? { text: '', revision: 3, attachments: input.ids.map((id) => ({ id, name: `${id}.png`, mime: 'image/png', size: 3, thumbnail: 'data:image/png;base64,eA==' })) }
      : { text: '', revision: 2, attachments: ['a', 'b', 'c'].map((id) => ({ id, name: `${id}.png`, mime: 'image/png', size: 3, thumbnail: 'data:image/png;base64,eA==' })) })
    Object.defineProperty(container.querySelector('input[type=file]')!, 'files', { configurable: true, value: [image()] })
    await act(async () => container.querySelector('input[type=file]')!.dispatchEvent(new Event('change', { bubbles: true })))
    const tiles = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="composer-attachment-image"]'))
    expect(tiles().map((tile) => tile.getAttribute('aria-label')?.split(',')[0])).toEqual(['a.png', 'b.png', 'c.png'])
    const types = ['application/x-mde-attachment']
    const transfer = { types, items: [], setData: () => undefined, effectAllowed: '', dropEffect: '' }
    const fire = async (target: HTMLElement, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      await act(async () => target.dispatchEvent(event))
    }
    await fire(tiles()[0]!, 'dragstart')
    await fire(tiles()[2]!, 'dragover')
    await fire(tiles()[2]!, 'drop')
    expect(request).toHaveBeenCalledWith({ key: 'thread:ses_one', action: 'order', ids: ['b', 'c', 'a'] })
    expect(tiles().map((tile) => tile.getAttribute('aria-label')?.split(',')[0])).toEqual(['b.png', 'c.png', 'a.png'])
  })
})
