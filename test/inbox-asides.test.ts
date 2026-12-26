import { describe, expect, it, vi } from 'vitest'
import { ASIDE_ANSWER_LIMIT, ASIDE_HISTORY_LIMIT, InboxAsideHistory } from '../src/main/inbox/asides'
import { memoryDatabase, refuseWrites } from './helpers/database'

describe('the side question history', () => {
  it('keeps answered questions per thread, oldest first, across a restart', () => {
    let clock = 100
    const db = memoryDatabase(['ses_one', 'ses_two'])
    // The same moment for all: the order is the one they were asked in.
    const history = new InboxAsideHistory(db, () => clock)
    expect(history.list('ses_one')).toEqual([])
    const first = history.add('ses_one', 'Why?', 'Because.')
    history.add('ses_one', 'And then?', 'Nothing.')
    clock = 50
    history.add('ses_one', 'Once more?', 'No.')
    history.add('ses_two', 'Other?', 'Yes.')
    expect(first).toMatchObject({ question: 'Why?', answer: 'Because.', askedAt: 100 })
    expect(first.id).toBeTruthy()

    const again = new InboxAsideHistory(db)
    expect(again.list('ses_one').map((entry) => entry.question)).toEqual(['Why?', 'And then?', 'Once more?'])
    expect(again.list('ses_two')).toHaveLength(1)
    expect(again.list('ses_one')[0]).toEqual(first)
  })

  it('keeps only the newest of a thread, and cuts a runaway answer short', () => {
    const history = new InboxAsideHistory(memoryDatabase(['ses_one', 'ses_two']))
    history.add('ses_two', 'Mine?', 'Yes.')
    for (let index = 0; index < ASIDE_HISTORY_LIMIT + 3; index += 1) history.add('ses_one', `Question ${index}?`, 'x'.repeat(index === 5 ? ASIDE_ANSWER_LIMIT + 10 : 1))
    const kept = history.list('ses_one')
    expect(kept).toHaveLength(ASIDE_HISTORY_LIMIT)
    expect(kept[0]!.question).toBe('Question 3?')
    expect(kept.find((entry) => entry.question === 'Question 5?')!.answer).toHaveLength(ASIDE_ANSWER_LIMIT)
    expect(history.list('ses_two')).toHaveLength(1)
  })

  it('goes with its thread, leaves the others, and is not kept for a thread that is gone', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase(['ses_one', 'ses_two'])
    const history = new InboxAsideHistory(db)
    history.add('ses_one', 'Why?', 'Because.')
    history.add('ses_two', 'Other?', 'Yes.')
    db.run('DELETE FROM thread WHERE id = ?', 'ses_one')
    expect(history.list('ses_one')).toEqual([])
    // An answer that comes after its thread was deleted is still shown, and kept nowhere.
    expect(history.add('ses_one', 'Late?', 'Yes.')).toMatchObject({ answer: 'Yes.' })
    expect(db.all('SELECT thread_id FROM aside')).toEqual([{ thread_id: 'ses_two' }])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('does not fail a question when it cannot be written, and says so once without what it says', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase(['ses_one'])
    refuseWrites(db)
    const history = new InboxAsideHistory(db)
    expect(history.add('ses_one', 'Why?', 'Because.')).toMatchObject({ question: 'Why?' })
    history.add('ses_one', 'Again?', 'Yes.')
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]![0])).not.toContain('Why?')
    warn.mockRestore()
  })
})
