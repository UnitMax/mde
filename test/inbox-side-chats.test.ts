import { describe, expect, it, vi } from 'vitest'
import { recentTurns, SIDE_ANSWER_LIMIT, SIDE_CHAT_LIMIT, SIDE_PREAMBLE, SideChats, sideChatNote, sidePrompt } from '../src/main/inbox/side-chats'
import { sideChatTitle } from '../src/shared/side-chats'
import { memoryDatabase, refuseWrites } from './helpers/database'

const said = (chatId: string, question: string, answer = 'Because.'): { chatId: string; question: string; answer: string } => ({ chatId, question, answer })

describe('the kept side chats', () => {
  it('keeps the questions of each side chat, oldest first, across a restart', () => {
    let clock = 100
    const db = memoryDatabase(['ses_one', 'ses_two'])
    const chats = new SideChats(db, () => clock)
    expect(chats.list('ses_one')).toEqual([])
    const first = chats.add('ses_one', { ...said('a', 'Why?'), messageId: 'msg_2', sourceId: 'msg_1' })
    chats.add('ses_one', said('b', 'Something else?'))
    // The order is the one they were asked in, whatever the clock says.
    clock = 50
    chats.add('ses_one', said('a', 'And then?'))
    chats.add('ses_two', said('c', 'Other?'))
    expect(first).toMatchObject({ chatId: 'a', question: 'Why?', answer: 'Because.', askedAt: 100, messageId: 'msg_2', sourceId: 'msg_1' })

    const again = new SideChats(db)
    expect(again.list('ses_one').map((turn) => turn.question)).toEqual(['Why?', 'Something else?', 'And then?'])
    expect(again.list('ses_one', 'a').map((turn) => turn.question)).toEqual(['Why?', 'And then?'])
    expect(again.list('ses_one', 'c')).toEqual([])
    expect(again.list('ses_one')[0]).toEqual(first)
    // Nothing is made up for a question whose place is not known.
    expect(again.list('ses_two')[0]).not.toHaveProperty('messageId')
  })

  it('lets the side chat left alone the longest go when there are too many, whole, and cuts a runaway answer short', () => {
    const chats = new SideChats(memoryDatabase(['ses_one', 'ses_two']))
    chats.add('ses_two', said('mine', 'Mine?'))
    for (let index = 0; index < SIDE_CHAT_LIMIT; index += 1) chats.add('ses_one', said(`chat ${index}`, `Question ${index}?`, 'x'.repeat(index === 5 ? SIDE_ANSWER_LIMIT + 10 : 1)))
    // The oldest is gone on with, so the one after it is now the one left alone.
    chats.add('ses_one', said('chat 0', 'Once more?'))
    chats.add('ses_one', said('new', 'New?'))
    const kept = new Set(chats.list('ses_one').map((turn) => turn.chatId))
    expect(kept.size).toBe(SIDE_CHAT_LIMIT)
    expect(kept.has('chat 1')).toBe(false)
    expect(chats.list('ses_one', 'chat 0')).toHaveLength(2)
    expect(chats.list('ses_one', 'chat 5')[0]!.answer).toHaveLength(SIDE_ANSWER_LIMIT)
    expect(chats.list('ses_two')).toHaveLength(1)
  })

  it('goes with its thread, and is not kept for one that is gone', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase(['ses_one', 'ses_two'])
    const chats = new SideChats(db)
    chats.add('ses_one', said('a', 'Why?'))
    chats.add('ses_two', said('b', 'Other?'))
    db.run('DELETE FROM thread WHERE id = ?', 'ses_one')
    // An answer that comes after its thread was deleted is still shown, and kept nowhere.
    expect(chats.add('ses_one', said('a', 'Late?'))).toMatchObject({ answer: 'Because.' })
    expect(db.all('SELECT thread_id FROM side_turn')).toEqual([{ thread_id: 'ses_two' }])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('deletes one side chat, which a late answer does not bring back, or all of them', () => {
    const chats = new SideChats(memoryDatabase(['ses_one']))
    chats.add('ses_one', said('a', 'Why?'))
    chats.add('ses_one', said('b', 'Other?'))
    chats.remove('ses_one', 'a')
    chats.add('ses_one', said('a', 'Late?'))
    expect(chats.list('ses_one').map((turn) => turn.chatId)).toEqual(['b'])
    chats.clear()
    expect(chats.list('ses_one')).toEqual([])
  })

  it('does not fail a question when it cannot be written, and says so once without what it says', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase(['ses_one'])
    refuseWrites(db)
    const chats = new SideChats(db)
    expect(chats.add('ses_one', said('a', 'Why?'))).toMatchObject({ question: 'Why?' })
    chats.add('ses_one', said('a', 'Again?'))
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]![0])).not.toContain('Why?')
    warn.mockRestore()
  })
})

describe('what the model is given of a side chat', () => {
  it('is the question alone at first, and then what was said before it as well', () => {
    expect(sidePrompt([], 'Why?')).toBe(`${SIDE_PREAMBLE}\nWhy?`)
    const prompt = sidePrompt([{ question: 'Why?', answer: 'Because.' }], 'And then?')
    expect(prompt.startsWith(SIDE_PREAMBLE)).toBe(true)
    expect(prompt).toContain('<user>\nWhy?\n</user>\n<you>\nBecause.\n</you>')
    expect(prompt.endsWith('And then?')).toBe(true)
  })

  it('is only the newest part of one that has grown long', () => {
    const turns = ['one', 'two', 'three'].map((question) => ({ question, answer: 'x'.repeat(40) }))
    expect(recentTurns(turns, 90).map((turn) => turn.question)).toEqual(['two', 'three'])
    expect(recentTurns(turns).map((turn) => turn.question)).toEqual(['one', 'two', 'three'])
  })

  it('tells a thread continued from it not to act by itself, nor to take up what the original is working on', () => {
    const turns = [{ question: 'Why?', answer: 'Because.' }]
    expect(sideChatNote(turns)).toContain('wait for what the user asks next')
    expect(sideChatNote(turns)).not.toContain('request-in-original-thread')
    expect(sideChatNote(turns, 'Add retries')).toMatch(/Do not do it here[^]*Add retries/)
  })

  it('is named after its first question, without the passage it is about', () => {
    expect(sideChatTitle('Why  SQLite?\nAnd the index?')).toBe('Why SQLite?')
    expect(sideChatTitle('> up to six times\n> with jitter\n\n---\n\nWhy jitter?')).toBe('Why jitter?')
    expect(sideChatTitle('> only a passage')).toBe('About a quote')
    expect(sideChatTitle('x'.repeat(200))).toHaveLength(80)
  })
})
