import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dataUrlBytes, messageImageBytes, parseMessagesPage } from '../src/main/opencode/service/parse'
import { InboxDraftStore } from '../src/main/inbox/drafts'

function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.write('IHDR', 12, 'latin1')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

const shot = png(1280, 800)
const dataUrl = `data:image/png;base64,${shot.toString('base64')}`

/** A read tool's part as OpenCode 2.5 sends it: the picture as a `data:` URL, the file's path as its name. */
const readPart = {
  type: 'tool',
  id: 'call-read',
  name: 'read',
  state: {
    status: 'completed',
    input: { path: '/home/me/app/shot.png' },
    content: [
      { type: 'text', text: 'Image read successfully' },
      { type: 'file', uri: dataUrl, mime: 'image/png', name: '/home/me/app/shot.png' },
    ],
    metadata: { truncated: false },
  },
}

const page = {
  data: [
    { id: 'msg_2', type: 'assistant', time: { created: 2, completed: 3 }, agent: 'build', model: { id: 'm', providerID: 'p' }, content: [readPart] },
    { id: 'msg_1', type: 'user', time: { created: 1 }, text: 'look', files: [{ mime: 'image/png', name: 'mine.png', data: shot.toString('base64') }] },
  ],
}

describe('pictures in OpenCode messages', () => {
  it('gives a tool part its pictures as previews with their size, and keeps the text', () => {
    const result = parseMessagesPage(page, false, 50, () => 'data:image/png;base64,small')
    const assistant = result.messages.find((message) => message.kind === 'assistant')
    const tool = assistant?.kind === 'assistant' ? assistant.parts[0] : undefined
    expect(tool).toMatchObject({
      kind: 'tool',
      output: 'Image read successfully\n[file /home/me/app/shot.png]',
      images: [{ index: 1, name: 'shot.png', path: '/home/me/app/shot.png', mime: 'image/png', size: 33, width: 1280, height: 800, thumbnail: 'data:image/png;base64,small' }],
    })
    const user = result.messages.find((message) => message.kind === 'user')
    expect(user?.kind === 'user' && user.attachments?.[0]).toMatchObject({ id: 'msg_1-0', name: 'mine.png', width: 1280, height: 800, thumbnail: 'data:image/png;base64,small' })
  })

  it('takes no pictures from a tool that has not finished, and none that are not pictures', () => {
    const running = { ...readPart, state: { ...readPart.state, status: 'running' } }
    const pdf = { ...readPart, state: { ...readPart.state, content: [{ type: 'file', uri: 'data:application/pdf;base64,AA==', mime: 'application/pdf', name: 'a.pdf' }] } }
    const result = parseMessagesPage({ data: [{ ...page.data[0], content: [running, { ...pdf, id: 'call-pdf' }] }] }, false, 50)
    const assistant = result.messages[0]
    expect(assistant?.kind === 'assistant' && assistant.parts.map((part) => part.kind === 'tool' && part.images)).toEqual([undefined, undefined])
  })

  it('reads one picture in full from a single message, by its place', () => {
    const tool = { data: page.data[0] }
    expect(messageImageBytes(tool, { partId: 'call-read', index: 1 })?.equals(shot)).toBe(true)
    expect(messageImageBytes(tool, { partId: 'call-read', index: 0 })).toBeNull()
    expect(messageImageBytes(tool, { partId: 'call-other', index: 1 })).toBeNull()
    expect(messageImageBytes({ data: page.data[1] }, { index: 0 })?.equals(shot)).toBe(true)
    expect(messageImageBytes({ data: page.data[1] }, { index: 3 })).toBeNull()
  })

  it('decodes only base64 data URLs', () => {
    expect(dataUrlBytes('data:image/png;base64,AQID')).toEqual(Buffer.from([1, 2, 3]))
    expect(dataUrlBytes('data:image/png;name=a.png;base64,AQID')).toEqual(Buffer.from([1, 2, 3]))
    expect(dataUrlBytes('data:text/plain,hello')).toBeNull()
    expect(dataUrlBytes('file:///home/me/a.png')).toBeNull()
    expect(dataUrlBytes(42)).toBeNull()
  })
})

describe('draft pictures', () => {
  const directories: string[] = []
  afterEach(async () => { for (const path of directories.splice(0)) await fs.rm(path, { recursive: true, force: true }) })

  it('puts the files in a new order, gives their bytes for the viewer and their size with the preview', async () => {
    const path = await fs.mkdtemp(join(tmpdir(), 'mde-draft-images-'))
    directories.push(path)
    const store = new InboxDraftStore(path, () => 'data:image/png;base64,eA==')
    const key = 'thread:ses_one' as const
    await store.add(key, 'a.png', 'image/png', png(10, 20))
    await store.add(key, 'b.txt', 'text/plain', Buffer.from('hello'))
    const [a, b] = (await store.get(key)).attachments
    expect(a).toMatchObject({ name: 'a.png', width: 10, height: 20, thumbnail: 'data:image/png;base64,eA==' })

    await store.order(key, [b!.id, a!.id])
    expect((await store.get(key)).attachments.map((file) => file.name)).toEqual(['b.txt', 'a.png'])
    await expect(store.order(key, [a!.id])).rejects.toThrow('The draft changed')
    await expect(store.order(key, [a!.id, a!.id])).rejects.toThrow('The draft changed')

    expect((await store.bytes(key, a!.id)).equals(png(10, 20))).toBe(true)
    await expect(store.bytes(key, 'nope')).rejects.toThrow('no longer in the draft')
  })
})
