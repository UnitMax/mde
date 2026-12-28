import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, InboxThread } from '../src/shared/types'
import { INBOX_PREVIEW_MAX_LENGTH } from '../src/shared/types'
import { InboxStore, validateInboxThread } from '../src/main/inbox/store'
import { InboxRecorder } from '../src/main/inbox/recorder'
import { readThreadPreview } from '../src/main/inbox/preview'
import { lastReplyPreview, plainPreview } from '../src/shared/reply-preview'
import { memoryDatabase } from './helpers/database'

describe('plainPreview', () => {
  it('reads Markdown as the plain words, on one line', () => {
    expect(plainPreview('# Done\n\nI **added** `left-pad` to [package.json](./package.json).\n\n- one\n- two')).toBe('Done I added left-pad to package.json. one two')
    expect(plainPreview('> quoted\n1. first\n2) second')).toBe('quoted first second')
    expect(plainPreview('*soft* and ~~gone~~ and __strong__ and _lean_')).toBe('soft and gone and strong and lean')
  })

  it('keeps the underscores of names and leaves code blocks, images and table rules out', () => {
    expect(plainPreview('Ran mde_create_thread and foo_bar_baz.')).toBe('Ran mde_create_thread and foo_bar_baz.')
    expect(plainPreview('Before\n```ts\nconst a = 1\n```\nafter ![shot](a.png)')).toBe('Before after')
    expect(plainPreview('| a | b |\n|---|:-:|\n| 1 | 2 |')).toBe('a b 1 2')
    // An unclosed fence, as a reply cut off mid-block has, takes the rest with it.
    expect(plainPreview('Here:\n```\nnever closed')).toBe('Here:')
  })

  it('drops control characters and is nothing for text with no words', () => {
    expect(plainPreview('a\u0007b\u009bc')).toBe('a b c')
    expect(plainPreview('```\nonly code\n```')).toBeNull()
    expect(plainPreview('   ')).toBeNull()
  })

  it('cuts long text at a word, with an ellipsis, within the limit', () => {
    const long = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ')
    const preview = plainPreview(long)!
    expect(preview.length).toBeLessThanOrEqual(INBOX_PREVIEW_MAX_LENGTH)
    expect(preview.endsWith('…')).toBe(true)
    expect(long.startsWith(preview.slice(0, -1))).toBe(true)
    expect(preview.slice(0, -1).endsWith(' ')).toBe(false)
    // One long word is cut where the limit is.
    expect(plainPreview('x'.repeat(400))).toBe(`${'x'.repeat(INBOX_PREVIEW_MAX_LENGTH - 1)}…`)
  })
})

const assistant = (id: string, ...texts: string[]): ChatMessage => ({
  kind: 'assistant', id, time: 1, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true,
  parts: texts.map((text, index) => ({ kind: 'text', id: `${id}_${index}`, text })),
} as unknown as ChatMessage)
const user = (id: string, text: string): ChatMessage => ({ kind: 'user', id, time: 1, text } as unknown as ChatMessage)

describe('lastReplyPreview', () => {
  it('is the newest assistant message that says something, not the person’s', () => {
    expect(lastReplyPreview([assistant('a1', 'Old reply.'), user('u1', 'Thanks'), assistant('a2', 'First part.', 'Second part.'), assistant('a3')])).toBe('First part. Second part.')
    expect(lastReplyPreview([user('u1', 'Hello')])).toBeNull()
    expect(lastReplyPreview([])).toBeNull()
  })
})

describe('readThreadPreview', () => {
  const thread = { id: 'ses_one', target: { kind: 'native' } } as Pick<InboxThread, 'id' | 'target'>

  it('asks the service for the newest messages of the thread', async () => {
    const request = vi.fn(async () => ({ data: [] }))
    expect(await readThreadPreview({ request } as never, thread)).toBeNull()
    expect(request).toHaveBeenCalledWith(thread.target, 'session.message.list', {
      params: { sessionID: 'ses_one' },
      query: { limit: '20', order: 'desc' },
    })
  })

  it('asks for fewer when the newest are more than the client accepts, and gives up on other errors', async () => {
    const tooBig = new Error('The OpenCode service sent more data than MDE accepts.')
    const request = vi.fn().mockRejectedValueOnce(tooBig).mockResolvedValueOnce({ data: [] })
    await readThreadPreview({ request } as never, thread)
    expect(request).toHaveBeenLastCalledWith(thread.target, 'session.message.list', { params: { sessionID: 'ses_one' }, query: { limit: '3', order: 'desc' } })
    await expect(readThreadPreview({ request: vi.fn().mockRejectedValue(new Error('down')) } as never, thread)).rejects.toThrow('down')
  })
})

describe('the recorder and previews', () => {
  const folder = { id: 'fld_app', name: 'app', directory: '/home/me/app', target: { kind: 'native' as const }, createdAt: 1, lastUsedAt: 1 }
  function setup(readPreview: (thread: InboxThread) => Promise<string | null>) {
    const store = new InboxStore(memoryDatabase())
    const changed: InboxThread[] = []
    const read = vi.fn(readPreview)
    const recorder = new InboxRecorder(store, { now: () => 1_000, readBranch: async () => 'main', onChanged: (thread) => changed.push(thread), readPreview: read })
    recorder.recordChatThread({ id: 'ses_one', title: 'Fix login', folder, model: { id: 'm', providerId: 'p' } })
    recorder.setPreviews(true, [])
    const emit = (type: string) => recorder.applyServiceEvent({ type, data: { sessionID: 'ses_one' } })
    return { store, recorder, changed, read, emit }
  }

  it('reads the last reply when a turn ends or stops to ask, not while it works', async () => {
    const { store, read, emit } = setup(async () => 'Fixed the login form.')
    emit('session.execution.started')
    expect(read).not.toHaveBeenCalled()
    emit('session.execution.succeeded')
    await vi.waitFor(() => expect(store.get('ses_one')?.preview).toBe('Fixed the login form.'))
    emit('session.execution.started')
    emit('form.created')
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })

  it('keeps what it had when the service has nothing to say or fails', async () => {
    let answer: string | null | Error = 'First.'
    const { store, emit } = setup(async () => {
      if (answer instanceof Error) throw answer
      return answer
    })
    emit('session.execution.succeeded')
    await vi.waitFor(() => expect(store.get('ses_one')?.preview).toBe('First.'))
    answer = null
    emit('session.execution.started')
    emit('session.execution.succeeded')
    answer = new Error('down')
    emit('session.execution.started')
    emit('session.execution.failed')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.get('ses_one')?.preview).toBe('First.')
  })

  it('reads the previews the list asks for once each, and none for threads it does not know or that have one', async () => {
    const { store, recorder, read } = setup(async (thread) => `Said in ${thread.id}.`)
    recorder.setPreviews(true, ['ses_one', 'ses_unknown'])
    await vi.waitFor(() => expect(store.get('ses_one')?.preview).toBe('Said in ses_one.'))
    expect(read).toHaveBeenCalledTimes(1)
    recorder.setPreviews(true, ['ses_one'])
    store.put({ ...store.get('ses_one')!, preview: undefined })
    recorder.setPreviews(true, ['ses_one'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads nothing while the line is off, deletes every preview when it is turned off, and reads them again when it is turned on', async () => {
    const { store, recorder, changed, read, emit } = setup(async (thread) => `Said in ${thread.id}.`)
    recorder.setPreviews(false, [])
    emit('session.execution.succeeded')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(read).not.toHaveBeenCalled()
    store.put({ ...store.get('ses_one')!, preview: 'Old.' })
    recorder.setPreviews(true, [])
    changed.length = 0
    recorder.setPreviews(false, ['ses_one'])
    expect(store.get('ses_one')).not.toHaveProperty('preview')
    expect(changed.map((thread) => thread.preview)).toEqual([undefined])
    recorder.setPreviews(true, ['ses_one'])
    await vi.waitFor(() => expect(store.get('ses_one')?.preview).toBe('Said in ses_one.'))
  })

  it('reads a preview again when asked after a failed read, as when a sandbox was stopped', async () => {
    let fail = true
    const { store, recorder, read } = setup(async () => {
      if (fail) throw new Error('not running')
      return 'Now it runs.'
    })
    recorder.setPreviews(true, ['ses_one'])
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    fail = false
    recorder.setPreviews(true, ['ses_one'])
    await vi.waitFor(() => expect(store.get('ses_one')?.preview).toBe('Now it runs.'))
  })

  it('drops a preview that arrives after the line was turned off', async () => {
    let release: (value: string) => void = () => {}
    const { store, recorder, emit } = setup(() => new Promise((resolve) => { release = resolve }))
    emit('session.execution.succeeded')
    recorder.setPreviews(false, [])
    release('Too late.')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.get('ses_one')).not.toHaveProperty('preview')
  })

  it('gives a fork the preview of the thread it was forked from', () => {
    const { store, recorder } = setup(async () => null)
    store.put({ ...store.get('ses_one')!, preview: 'Source reply.' })
    expect(recorder.recordForkedThread({ id: 'ses_fork', source: store.get('ses_one')! }).preview).toBe('Source reply.')
  })

  it('keeps a stored preview, and drops one that is too long or has control characters', () => {
    const stored = { ...setup(async () => null).store.get('ses_one')! }
    expect(validateInboxThread({ ...stored, preview: 'Fine.' })?.preview).toBe('Fine.')
    expect(validateInboxThread({ ...stored, preview: 'x'.repeat(INBOX_PREVIEW_MAX_LENGTH + 1) })).not.toHaveProperty('preview')
    expect(validateInboxThread({ ...stored, preview: 'bad\u0000' })).not.toHaveProperty('preview')
    expect(validateInboxThread({ ...stored, preview: 42 })).not.toHaveProperty('preview')
    expect(validateInboxThread({ ...stored, preview: 'x'.repeat(INBOX_PREVIEW_MAX_LENGTH + 1) })).not.toBeNull()
  })
})
