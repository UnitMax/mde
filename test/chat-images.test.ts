import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '../src/shared/types'
import { countThreadImages, threadImages } from '../src/renderer/lib/chat-images'
import { isImagePath, markdownImages, remoteImageUrl, widthAtHeight } from '../src/renderer/lib/images'

const DIR = '/home/me/app'
const MODEL = { id: 'free-1', providerId: 'opencode' }

describe('pictures in a reply', () => {
  it('knows a picture file by its name', () => {
    expect(isImagePath('assets/icon.PNG')).toBe(true)
    expect(isImagePath('C:\\shots\\a.webp')).toBe(true)
    expect(isImagePath('logo.svg')).toBe(true)
    expect(isImagePath('notes.png.txt')).toBe(false)
    expect(isImagePath('.png')).toBe(false)
    expect(isImagePath('src/png')).toBe(false)
  })

  it('finds the pictures Markdown shows, leaving out what is written as code', () => {
    const text = [
      'Before and after:',
      '![Before](shots/before.png) ![After](<shots/after one.png> "the fix")',
      '`![not](inline.png)`',
      '```md',
      '![not](fenced.png)',
      '```',
      '![chart \\[p95\\]](docs/latency.png)',
      'A [link](a.png), not a picture.',
    ].join('\n')
    expect(markdownImages(text)).toEqual([
      { alt: 'Before', src: 'shots/before.png' },
      { alt: 'After', src: 'shots/after one.png' },
      { alt: 'chart [p95]', src: 'docs/latency.png' },
    ])
    expect(markdownImages('no pictures here')).toEqual([])
  })

  it('tells a web address of a picture, which MDE never fetches itself, from a path', () => {
    expect(remoteImageUrl('https://example.com/a.png')).toBe('https://example.com/a.png')
    expect(remoteImageUrl(' HTTP://example.com/a b.png ')).toBe('http://example.com/a%20b.png')
    expect(remoteImageUrl('file:///home/me/app/a.png')).toBeNull()
    expect(remoteImageUrl('data:image/png;base64,AAAA')).toBeNull()
    expect(remoteImageUrl('assets/a.png')).toBeNull()
  })

  it('sizes a tile at a height from the picture’s own shape', () => {
    expect(widthAtHeight(120, 1280, 800)).toBe(192)
    expect(widthAtHeight(120, 390, 844)).toBe(55)
    expect(widthAtHeight(120, 4000, 500, 300)).toBe(300)
    expect(widthAtHeight(120, 100, 10_000)).toBe(40)
    expect(widthAtHeight(120)).toBe(120)
  })
})

function user(id: string, time: number, files: ChatMessage extends infer M ? M extends { kind: 'user'; attachments?: infer A } ? A : never : never): ChatMessage {
  return { kind: 'user', id, time, text: 'look', attachments: files }
}

function assistant(id: string, time: number, parts: Extract<ChatMessage, { kind: 'assistant' }>['parts']): ChatMessage {
  return { kind: 'assistant', id, time, agent: 'build', model: MODEL, parts, completed: true }
}

describe('the pictures of a conversation', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window')
  })

  const messages: ChatMessage[] = [
    user('msg_1', Date.UTC(2026, 0, 1, 14, 28), [
      { id: 'msg_1-0', name: 'login.png', mime: 'image/png', size: 900, thumbnail: 'data:image/png;base64,AA==', width: 1280, height: 800 },
      { id: 'msg_1-1', name: 'run.log', mime: 'text/plain', size: 20 },
    ]),
    assistant('msg_2', Date.UTC(2026, 0, 1, 14, 30), [
      { kind: 'tool', id: 'call-read', name: 'read', status: 'completed', input: '{}', images: [{ index: 1, name: 'shot.png', path: `${DIR}/shots/shot.png`, mime: 'image/jpeg', size: 400 }] },
      { kind: 'text', text: 'Before ![Before](shots/before.png) and ![remote](https://example.com/x.png) and ![outside](/etc/a.png)' },
    ]),
    assistant('msg_3', Date.UTC(2026, 0, 1, 14, 31), [
      { kind: 'text', text: 'Again: ![same](shots/before.png) and ![After](./shots/after.png)' },
    ]),
  ]

  it('lists them in order, by turn, each picture file once, and none from the web or outside the folder', () => {
    const openFile = vi.fn()
    const reveal = vi.fn()
    const images = threadImages(messages, { threadId: 'ses_one', directory: DIR, openFile, reveal })
    expect(images.map((image) => [image.key, image.name, image.file ?? null])).toEqual([
      ['chat:ses_one::msg_1:file-0', 'login.png', null],
      ['chat:ses_one::msg_2:call-read:1', 'shot.png', 'shots/shot.png'],
      ['file:ses_one:shots/before.png', 'Before', 'shots/before.png'],
      ['file:ses_one:shots/after.png', 'After', 'shots/after.png'],
    ])
    // The person's message is one group; the agent's whole turn, over two messages, is another.
    expect(new Set(images.map((image) => image.group)).size).toBe(2)
    expect(images[0]!.group).toMatch(/^You · /)
    expect(images[1]!.group).toMatch(/^Agent · /)
    expect(images[3]!.group).toBe(images[1]!.group)
    expect(images[0]).toMatchObject({ width: 1280, height: 800, thumbnail: 'data:image/png;base64,AA==' })

    images[1]!.openFile?.()
    expect(openFile).toHaveBeenCalledWith('shots/shot.png')
    images[3]!.reveal?.()
    expect(reveal).toHaveBeenCalledWith('msg_3')
    expect(images[0]!.openFile).toBeUndefined()
  })

  it('reads each in full from where it is: the conversation or the folder', async () => {
    const image = vi.fn(async () => ({ mime: 'image/png', size: 1, bytes: new Uint8Array([1]) }))
    const filesImage = vi.fn(async () => ({ mime: 'image/png', size: 1, bytes: new Uint8Array([1]) }))
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: { chat: { image }, files: { image: filesImage } } } })
    const images = threadImages(messages, { threadId: 'ses_one', sessionId: 'ses_child', directory: DIR })
    await images[0]!.read()
    await images[1]!.read()
    await images[2]!.read()
    expect(image).toHaveBeenNthCalledWith(1, { kind: 'message', threadId: 'ses_one', sessionId: 'ses_child', messageId: 'msg_1', index: 0 })
    expect(image).toHaveBeenNthCalledWith(2, { kind: 'tool', threadId: 'ses_one', sessionId: 'ses_child', messageId: 'msg_2', partId: 'call-read', index: 1 })
    expect(filesImage).toHaveBeenCalledWith({ sessionId: 'ses_one', path: 'shots/before.png' })
  })

  it('has no picture files of a folder that is gone, and counts without one', () => {
    expect(threadImages(messages, { threadId: 'ses_one', directory: null }).map((image) => image.key)).toEqual([
      'chat:ses_one::msg_1:file-0',
      'chat:ses_one::msg_2:call-read:1',
    ])
    // The count does not know the folder: it counts every picture file a reply shows (once, even one outside the
    // folder), but no web address.
    expect(countThreadImages(messages)).toBe(5)
  })

  it('formats no times for a conversation without pictures', () => {
    const format = vi.spyOn(Intl.DateTimeFormat.prototype as { readonly format: unknown }, 'format', 'get')
    const clock = vi.spyOn(Date.prototype, 'toLocaleTimeString')
    threadImages([
      { kind: 'user', id: 'msg_1', time: 1, text: 'Hi' },
      { kind: 'assistant', id: 'msg_2', time: 2, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true, parts: [{ kind: 'text', text: 'Hello' }] },
    ], { threadId: 'ses_one', directory: DIR })
    expect(format).not.toHaveBeenCalled()
    expect(clock).not.toHaveBeenCalled()
    format.mockRestore()
    clock.mockRestore()
  })
})
