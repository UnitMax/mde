import { describe, expect, it, vi } from 'vitest'
import { InboxDraftStore, ATTACHMENT_LIMIT, DRAFT_PREVIEW_LIMIT } from '../src/main/inbox/drafts'
import type { Database } from '../src/main/store/database'
import { memoryDatabase, refuseWrites } from './helpers/database'

/** What the database holds for each draft. */
const raw = (db: Database): Record<string, any> =>
  Object.fromEntries(db.all<{ key: string; data: string }>('SELECT key, data FROM draft').map((row) => [row.key, JSON.parse(row.data)]))
const rewrite = (db: Database, key: string, change: (draft: any) => void): void => {
  const draft = raw(db)[key]
  change(draft)
  db.run('UPDATE draft SET data = ? WHERE key = ?', JSON.stringify(draft), key)
}
const copies = (db: Database): string[] => db.all<{ id: string }>('SELECT id FROM attachment ORDER BY id').map((row) => row.id)
/** `clock.now` is what the store takes for the time; tests move it by hand. */
const clock = { now: 1_000 }
function setup() {
  const db = memoryDatabase(['ses_one', 'ses_new', 'ses_count', 'ses_a', 'ses_b', 'ses_c', 'ses_d'])
  return { db, store: new InboxDraftStore(db, () => 'data:image/png;base64,eA==', () => clock.now) }
}
const key = 'thread:ses_one' as const
/** A new thread that was started and not sent. */
const draftKey = 'draft:drf_one' as const
const folder = { folderId: 'fld_one' }

describe('Inbox saved drafts', () => {
  it.each([
    { base: 'feature/login', stack: 'custom:go' } as const,
    { base: 'main', stack: 'python' } as const,
    { existing: 'sbx0123456789ab' },
  ])('restores sandbox intent after a restart before agent or model options are available %j', async (sandbox) => {
    const { db, store } = setup()
    await store.text(draftKey, 'Keep isolated', { ...folder, choice: { sandbox } })
    await store.save()
    const reopened = new InboxDraftStore(db)
    expect((await reopened.list())[0]?.choice).toEqual({ sandbox })
    await reopened.setMeta(draftKey, { choice: { agent: 'build' } })
    expect((await new InboxDraftStore(db).list())[0]?.choice).toEqual({ agent: 'build' })
  })

  it('keeps damaged sandbox choices blocked instead of discarding the target', async () => {
    const { store, db } = setup()
    await store.text(draftKey, 'Keep isolated', { ...folder, choice: { sandbox: { existing: 'bad' } } })
    await store.save()
    const reopened = new InboxDraftStore(db)
    expect((await reopened.list())[0]?.choice).toEqual({ sandbox: { unresolved: true } })
    await expect(reopened.checkSandbox(draftKey, folder.folderId, undefined)).rejects.toThrow(/sandbox selection/)
  })

  it('keeps typing in memory and writes it only when asked to save, or once typing has paused', async () => {
    const db = memoryDatabase(['ses_one'])
    const store = new InboxDraftStore(db, undefined, undefined, 30)
    await store.text(key, 'First words')
    await store.text(key, 'First words, and more')
    expect((await store.get(key)).text).toBe('First words, and more')
    expect(raw(db)).toEqual({})
    await store.save()
    expect((await new InboxDraftStore(db).get(key)).text).toBe('First words, and more')
    // Left alone, the newest text is written by itself.
    await store.text(key, 'Typed and left')
    await vi.waitFor(async () => expect((await new InboxDraftStore(db).get(key)).text).toBe('Typed and left'))
  })

  it('does not fail a change when it cannot be written, and writes it the next time', async () => {
    const { db, store } = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await store.text(key, 'Kept')
      await store.save()
      const allow = refuseWrites(db)
      await store.text(key, 'Kept and changed')
      await store.save()
      await store.move(key, 'thread:ses_new')
      await store.save()
      expect((await store.get('thread:ses_new')).text).toBe('Kept and changed')
      expect(raw(db)[key].text).toBe('Kept')
      // Said once, with nothing of the draft in it.
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]![0])).not.toContain('Kept')
      allow()
      await store.flush()
      expect(Object.entries(raw(db)).map(([owner, draft]) => [owner, draft.text])).toEqual([['thread:ses_new', 'Kept and changed']])
    } finally { warn.mockRestore() }
  })

  it('keeps an attachment available when explicit removal fails and allows a retry', async () => {
    const { db, store } = setup()
    await store.add(key, 'a.txt', 'text/plain', new Uint8Array([1]))
    const id = (await store.get(key)).attachments[0]!.id
    const allow = refuseWrites(db)
    await expect(store.remove(key, id)).rejects.toThrow()
    expect(await store.bytes(key, id)).toEqual(Buffer.from([1]))
    allow()
    await store.flush()
    expect(copies(db)).toEqual([id])
    await store.remove(key, id)
    expect(copies(db)).toEqual([])
  })

  it('does not add a file it could not write, since its bytes are held nowhere else', async () => {
    const { db, store } = setup()
    await store.text(key, 'Typed')
    const allow = refuseWrites(db)
    await expect(store.add(key, 'note.txt', 'text/plain', new Uint8Array([1]))).rejects.toThrow('Could not save a copy of note.txt')
    expect(await store.get(key)).toMatchObject({ text: 'Typed', attachments: [] })
    allow()
    await store.add(key, 'note.txt', 'text/plain', new Uint8Array([1]))
    expect(await new InboxDraftStore(db).get(key)).toMatchObject({ text: 'Typed', attachments: [{ name: 'note.txt' }] })
  })

  it('keeps the draft of a thread the database does not have from holding up the others', async () => {
    const { db, store } = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.text('thread:ses_gone', 'A last key after the thread was deleted')
    await store.text(key, 'Written')
    await store.save()
    expect(Object.keys(raw(db))).toEqual([key])
    expect(warn).not.toHaveBeenCalled()
    // Once the thread is there, so is its draft.
    db.run('INSERT INTO thread VALUES (?, ?)', 'ses_gone', '{}')
    await store.save()
    expect(Object.keys(raw(db)).sort()).toEqual(['thread:ses_gone', key].sort())
    warn.mockRestore()
  })

  it('restores a new thread draft with its chosen agent, and forgets a chat interface an older version saved', async () => {
    const { db, store } = setup()
    const choice = { mode: 'terminal', agent: 'plan', model: { id: 'm', providerId: 'p' } }
    await store.text(draftKey, 'Review this', { ...folder, choice })
    await store.save()
    expect((await new InboxDraftStore(db).list())[0]?.choice).toEqual({ agent: 'plan', model: { id: 'm', providerId: 'p' } })
  })

  it('restores a new thread draft with its permission mode, and forgets one it does not know', async () => {
    const { db, store } = setup()
    await store.text(draftKey, 'Look around', { ...folder, choice: { agent: 'build', permissionMode: 'read-only' } })
    await store.save()
    expect((await new InboxDraftStore(db).list())[0]?.choice).toEqual({ agent: 'build', permissionMode: 'read-only' })
    rewrite(db, draftKey, (draft) => { draft.choice.permissionMode = 'everything' })
    expect((await new InboxDraftStore(db).list())[0]?.choice).toEqual({ agent: 'build' })
  })

  it('restores copied contents and text after restarting, independently of the original', async () => {
    const { db, store } = setup()
    const bytes = new Uint8Array([1, 2, 3])
    await store.text(key, 'Explain this')
    await store.add(key, 'screenshot.png', 'image/png', bytes)
    bytes.fill(0)
    const restarted = new InboxDraftStore(db)
    const draft = await restarted.get(key)
    expect(draft.text).toBe('Explain this')
    expect(draft.attachments[0]).toMatchObject({ name: 'screenshot.png', size: 3 })
    expect(await restarted.files(key, [draft.attachments[0]!.id], draft.revision)).toEqual([{ name: 'screenshot.png', uri: 'data:application/octet-stream;base64,AQID' }])
  })

  it('puts text above the draft in one step, and leaves an empty or oversized addition alone', async () => {
    const { db, store } = setup()
    await store.prepend(key, 'Restored message')
    expect((await store.get(key)).text).toBe('Restored message')
    const first = await store.get(key)
    await store.text(key, 'Something I was typing')
    await store.prepend(key, 'Second restored')
    expect((await store.get(key)).text).toBe('Second restored\n\nSomething I was typing')
    expect((await store.get(key)).revision).toBeGreaterThan(first.revision)
    // Blank text changes nothing, not even the revision a send is checked against.
    const before = await store.get(key)
    await store.prepend(key, '  \n ')
    expect(await store.get(key)).toEqual(before)
    // A draft that would pass the limit stays as it was.
    await expect(store.prepend(key, 'x'.repeat(100_000))).rejects.toThrow('too long')
    expect(await store.get(key)).toEqual(before)
    // And what was written survives a restart.
    expect((await new InboxDraftStore(db).get(key)).text).toBe('Second restored\n\nSomething I was typing')
  })

  it('puts text above the newest text, including a keystroke saved a moment before', async () => {
    const { store } = setup()
    await store.text(key, 'typed')
    // Neither call has finished when the other is made, as when typing and a revert overlap.
    const typed = store.text(key, 'typed more')
    const added = store.prepend(key, 'Restored')
    await Promise.all([typed, added])
    expect((await store.get(key)).text).toBe('Restored\n\ntyped more')
  })

  it('rejects stale revisions and attachments from another draft', async () => {
    const { store } = setup()
    await store.add(key, 'file.bin', 'application/octet-stream', new Uint8Array([4]))
    const draft = await store.get(key)
    await expect(store.files('thread:ses_other', [draft.attachments[0]!.id], draft.revision)).rejects.toThrow('draft changed')
    await store.text(key, 'newer edit')
    await store.remove(key, undefined, draft.revision)
    expect((await store.get(key)).text).toBe('newer edit')
    await expect(store.files(key, [draft.attachments[0]!.id], draft.revision)).rejects.toThrow('draft changed')
  })

  it('moves a new-chat draft into its created thread and cleans copies on successful send', async () => {
    const { db, store } = setup()
    await store.add(draftKey, 'file.txt', 'text/plain', new Uint8Array([4]), folder)
    await store.move(draftKey, 'thread:ses_new')
    expect((await store.get(draftKey)).attachments).toEqual([])
    expect(await store.list()).toEqual([])
    const draft = await store.get('thread:ses_new')
    await store.remove('thread:ses_new', undefined, draft.revision)
    expect(copies(db)).toEqual([])
  })

  it('takes a file along to the created thread, over whatever its box held', async () => {
    const { db, store } = setup()
    await store.add('thread:ses_new', 'old.txt', 'text/plain', new Uint8Array([1]))
    await store.add(draftKey, 'file.txt', 'text/plain', new Uint8Array([4, 5]), folder)
    await store.move(draftKey, 'thread:ses_new')
    const { attachments, revision } = await new InboxDraftStore(db).get('thread:ses_new')
    expect(attachments.map((file) => file.name)).toEqual(['file.txt'])
    expect(copies(db)).toEqual([attachments[0]!.id])
    expect(await new InboxDraftStore(db).files('thread:ses_new', [attachments[0]!.id], revision)).toEqual([{ name: 'file.txt', uri: 'data:application/octet-stream;base64,BAU=' }])
  })

  it('keeps a missing attachment visible and reports it when sending', async () => {
    const { db, store } = setup()
    await store.add(key, 'gone.txt', 'text/plain', new Uint8Array([1]))
    const draft = await store.get(key)
    db.run('UPDATE attachment SET bytes = NULL WHERE id = ?', draft.attachments[0]!.id)
    expect((await new InboxDraftStore(db).get(key)).attachments).toHaveLength(1)
    await expect(store.files(key, [draft.attachments[0]!.id], draft.revision)).rejects.toThrow('missing')
  })

  it('enforces combined size and count without dropping accepted files', async () => {
    const { store } = setup()
    await store.add(key, 'large', 'application/octet-stream', new Uint8Array(ATTACHMENT_LIMIT))
    await expect(store.add(key, 'extra', 'text/plain', new Uint8Array([1]))).rejects.toThrow('20 MiB')
    expect((await store.get(key)).attachments).toHaveLength(1)
    for (let index = 0; index < 10; index++) await store.add('thread:ses_count', 'empty', 'text/plain', new Uint8Array())
    await expect(store.add('thread:ses_count', 'extra', 'text/plain', new Uint8Array())).rejects.toThrow('10 files')
  })

  it('leaves a row it cannot understand alone, and opens the other drafts', async () => {
    const { db, store } = setup()
    await store.text(key, 'Fine')
    await store.save()
    db.run('INSERT INTO draft VALUES (?, ?, ?)', 'draft:drf_bad', null, '{broken')
    const reopened = new InboxDraftStore(db)
    expect((await reopened.get(key)).text).toBe('Fine')
    await reopened.text(key, 'Changed')
    await reopened.save()
    expect(db.get('SELECT data FROM draft WHERE key = ?', 'draft:drf_bad')).toEqual({ data: '{broken' })
  })
})

describe('Inbox new-thread drafts', () => {
  const other = 'draft:drf_two' as const
  const third = 'draft:drf_three' as const

  it('lists the new threads that hold something, the newest change first, with what a row shows', async () => {
    const { store } = setup()
    clock.now = 1_000
    await store.text(draftKey, '\n  Fix the login redirect\nthen add a test', folder)
    clock.now = 2_000
    await store.add(other, 'screen.png', 'image/png', new Uint8Array([1]), { folderId: 'fld_two' })
    await store.add(other, 'second.png', 'image/png', new Uint8Array([2]), { folderId: 'fld_two' })
    // A thread's own draft is not a new thread, however much it holds.
    await store.text(key, 'A follow-up I was typing')
    expect(await store.list()).toEqual([
      { id: 'drf_two', folderId: 'fld_two', preview: '', attachments: 2, attachmentName: 'screen.png', updatedAt: 2_000 },
      { id: 'drf_one', folderId: 'fld_one', preview: 'Fix the login redirect\nthen add a test', attachments: 0, updatedAt: 1_000 },
    ])
    // Changing the older one puts it first.
    clock.now = 3_000
    await store.text(draftKey, 'Fix the login redirect, and add a test', folder)
    expect((await store.list()).map((draft) => draft.id)).toEqual(['drf_one', 'drf_two'])
  })

  it('sends only the start of a long text to the list', async () => {
    const { store } = setup()
    await store.text(draftKey, 'x'.repeat(DRAFT_PREVIEW_LIMIT + 500), folder)
    expect((await store.list())[0]!.preview).toHaveLength(DRAFT_PREVIEW_LIMIT)
    // The draft itself is whole.
    expect((await store.get(draftKey)).text).toHaveLength(DRAFT_PREVIEW_LIMIT + 500)
  })

  it('does not keep a new thread that was emptied, or one that never had a word', async () => {
    const { db, store } = setup()
    await store.text(draftKey, '', folder)
    expect(await store.list()).toEqual([])
    // Nothing was kept, so there is nothing to write either.
    await store.save()
    expect(raw(db)).toEqual({})
    await store.text(draftKey, 'Something', folder)
    await store.text(draftKey, '   \n', folder)
    expect(await store.list()).toEqual([])
    await store.save()
    expect(raw(db)).toEqual({})
    // Taking the last file off leaves it empty too, and the copy goes.
    await store.add(draftKey, 'a.txt', 'text/plain', new Uint8Array([1]), folder)
    const { attachments } = await store.get(draftKey)
    await store.remove(draftKey, attachments[0]!.id)
    expect(await store.list()).toEqual([])
    expect(copies(db)).toEqual([])
    // A thread's draft is not given the same treatment: it keeps its revision count.
    await store.text(key, '')
    expect((await store.get(key)).revision).toBe(1)
  })

  it('remembers the folder and the time through a restart, and gives the composer only the draft', async () => {
    const { db, store } = setup()
    clock.now = 5_000
    await store.text(draftKey, 'Carry on', folder)
    expect(await store.get(draftKey)).toEqual({ revision: 1, text: 'Carry on', attachments: [] })
    await store.save()
    const restarted = new InboxDraftStore(db, undefined, () => 9_000)
    expect(await restarted.list()).toEqual([{ id: 'drf_one', folderId: 'fld_one', preview: 'Carry on', attachments: 0, updatedAt: 5_000 }])
  })

  it('moves a draft to another folder, and leaves a missing one or one already there alone', async () => {
    const { db, store } = setup()
    clock.now = 1_000
    await store.setMeta(draftKey, { folderId: 'fld_two' })
    expect(await store.list()).toEqual([])
    await store.text(draftKey, 'Hello', folder)
    clock.now = 2_000
    await store.setMeta(draftKey, { folderId: 'fld_one' })
    expect((await store.list())[0]).toMatchObject({ folderId: 'fld_one', updatedAt: 1_000 })
    await store.setMeta(draftKey, { folderId: 'fld_two' })
    expect((await store.list())[0]).toMatchObject({ folderId: 'fld_two', updatedAt: 2_000 })
    expect((await new InboxDraftStore(db).list())[0]).toMatchObject({ folderId: 'fld_two' })
    // A thread's draft has no folder to move.
    await store.text(key, 'Hi')
    await store.setMeta(key, { folderId: 'fld_two' })
    await store.save()
    expect(raw(db)[key]).not.toHaveProperty('folderId')
  })

  it('keeps a new thread that belongs to no thread, and drops the draft of a thread that is deleted', async () => {
    const { db, store } = setup()
    await store.text(draftKey, 'Still mine', folder)
    await store.add(key, 'copy', 'text/plain', new Uint8Array([1]))
    await store.save()
    db.run('DELETE FROM thread WHERE id = ?', 'ses_one')
    expect(Object.keys(raw(db))).toEqual([draftKey])
    expect(copies(db)).toEqual([])
    const restarted = new InboxDraftStore(db)
    expect((await restarted.list()).map((draft) => draft.id)).toEqual(['drf_one'])
    expect((await restarted.get(key)).attachments).toEqual([])
  })

  describe('how a draft would start', () => {
    const model = { id: 'free-1', providerId: 'opencode' }
    const choice = { agent: 'build', model, worktree: { base: 'main', branch: 'topic/x' } }

    it('is kept with the draft, listed for a row, and still there after a restart', async () => {
      const { db, store } = setup()
      await store.text(draftKey, 'Try it', { ...folder, choice })
      expect((await store.list())[0]).toMatchObject({ id: 'drf_one', choice })
      await store.save()
      expect((await new InboxDraftStore(db).list())[0]!.choice).toEqual(choice)
      // The composer is given the text and files only.
      expect(await store.get(draftKey)).toEqual({ revision: 1, text: 'Try it', attachments: [] })
    })

    it('is replaced as a whole by the next one, so leaving a worktree takes it away', async () => {
      const { store } = setup()
      await store.text(draftKey, 'Try it', { ...folder, choice })
      await store.text(draftKey, 'Try it again', { ...folder, choice: { agent: 'plan', model } })
      expect((await store.list())[0]!.choice).toEqual({ agent: 'plan', model })
    })

    it('is kept when a change says nothing about it, as before the options were known', async () => {
      const { store } = setup()
      await store.text(draftKey, 'Try it', { ...folder, choice })
      await store.text(draftKey, 'Try it harder', folder)
      expect((await store.list())[0]).toMatchObject({ preview: 'Try it harder', choice })
    })

    it('is not stored for a thread, whose box has no start to choose', async () => {
      const { db, store } = setup()
      await store.text(key, 'Hi', { choice })
      await store.save()
      expect(raw(db)[key]).not.toHaveProperty('choice')
    })

    it('can be changed on its own, which counts as a change but only when it is one', async () => {
      const { db, store } = setup()
      clock.now = 1_000
      await store.text(draftKey, 'Try it', { ...folder, choice })
      clock.now = 2_000
      await store.setMeta(draftKey, { choice })
      expect((await store.list())[0]!.updatedAt).toBe(1_000)
      await store.setMeta(draftKey, { choice: { ...choice, agent: 'plan' } })
      expect((await store.list())[0]).toMatchObject({ updatedAt: 2_000, folderId: 'fld_one', choice: { ...choice, agent: 'plan' } })
      // Nothing is made of a draft that is not there, and saying nothing changes nothing.
      clock.now = 3_000
      await store.setMeta('draft:drf_none', { folderId: 'fld_one', choice })
      await store.setMeta(draftKey, { folderId: 'fld_one' })
      expect((await store.list()).map((draft) => [draft.id, draft.updatedAt])).toEqual([['drf_one', 2_000]])
      expect(Object.keys(raw(db))).toEqual([draftKey])
    })

    it('loses only what is damaged of what was stored', async () => {
      const { db, store } = setup()
      await store.text(draftKey, 'One', { ...folder, choice })
      await store.text(other, 'Two', { folderId: 'fld_two', choice })
      await store.text(third, 'Three', { folderId: 'fld_three', choice })
      await store.save()
      rewrite(db, draftKey, (draft) => { draft.choice = { agent: 7, model: { id: 'free-1' }, worktree: { base: '' }, extra: true } })
      rewrite(db, other, (draft) => { draft.choice = 'build' })
      rewrite(db, third, (draft) => { draft.choice = { agent: 'plan', model: { id: 'x'.repeat(600), providerId: 'opencode' }, worktree: { base: 'main', branch: 5 } } })
      const list = await new InboxDraftStore(db).list()
      const byId = Object.fromEntries(list.map((draft) => [draft.id, draft]))
      expect(Object.keys(byId).sort()).toEqual(['drf_one', 'drf_three', 'drf_two'])
      expect(byId.drf_one).not.toHaveProperty('choice')
      expect(byId.drf_two).not.toHaveProperty('choice')
      expect(byId.drf_three!.choice).toEqual({ agent: 'plan', worktree: { base: 'main' } })
      expect(byId.drf_three!.preview).toBe('Three')
    })
  })

  describe('threads with an unsent message', () => {
    it('are the ones whose box holds text or a file, and not one a sent message emptied', async () => {
      const { store } = setup()
      expect(await store.threadIds()).toEqual([])
      await store.text('thread:ses_b', 'Second thought')
      await store.add('thread:ses_a', 'a.txt', 'text/plain', new Uint8Array([1]))
      await store.text('thread:ses_c', 'Typed')
      await store.text('thread:ses_c', '  \n')
      await store.text('thread:ses_d', '')
      // A new thread is a draft of its own, listed elsewhere.
      await store.text(draftKey, 'A new one', folder)
      expect(await store.threadIds()).toEqual(['ses_a', 'ses_b'])
    })
  })

  it('refuses a folder that is not a folder id', async () => {
    const { db, store } = setup()
    await store.text(draftKey, 'Hello', folder)
    await store.save()
    rewrite(db, draftKey, (draft) => { draft.folderId = '../outside' })
    expect(await new InboxDraftStore(db).list()).toEqual([])
  })
})
