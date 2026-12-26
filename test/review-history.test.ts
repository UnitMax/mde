import { describe, expect, it, vi } from 'vitest'
import { REVIEW_HISTORY_LIMIT, REVIEW_REASON_LIMIT, ReviewHistory, reviewRecord, type ReviewRecord } from '../src/main/inbox/review-history'
import { memoryDatabase, refuseWrites } from './helpers/database'

const approval: ReviewRecord = { callId: 'prt_1', by: 'model', decision: 'once', reason: 'Runs the tests.', model: 'm', at: 1_000, ms: 1_200 }
const answer: ReviewRecord = { callId: 'prt_2', by: 'you', decision: 'always', at: 2_000 }

describe('review history', () => {
  it('keeps a thread\'s decisions and reads them back after a restart', () => {
    const db = memoryDatabase(['ses_a', 'ses_b'])
    const history = new ReviewHistory(db)
    history.add('ses_a', approval)
    history.add('ses_a', answer)
    history.add('ses_b', answer)
    expect(new ReviewHistory(db).list('ses_a')).toEqual([approval, answer])
    expect(new ReviewHistory(db).list('ses_b')).toEqual([answer])
  })

  it('saves only who decided, what and why: no command, no files, no messages', () => {
    const db = memoryDatabase(['ses_a'])
    new ReviewHistory(db).add('ses_a', approval)
    expect(db.all('SELECT thread_id, data FROM review')).toEqual([{ thread_id: 'ses_a', data: JSON.stringify(approval) }])
  })

  it('cuts a long reason and keeps the newest decisions only', () => {
    const history = new ReviewHistory(memoryDatabase(['ses_a', 'ses_b']))
    history.add('ses_b', answer)
    history.add('ses_a', { ...approval, reason: 'x'.repeat(1_000) })
    expect(history.list('ses_a')[0]?.reason).toHaveLength(REVIEW_REASON_LIMIT)
    for (let i = 0; i < REVIEW_HISTORY_LIMIT + 5; i += 1) history.add('ses_a', { ...answer, callId: `prt_${i}` })
    const records = history.list('ses_a')
    expect(records).toHaveLength(REVIEW_HISTORY_LIMIT)
    expect(records.at(-1)?.callId).toBe(`prt_${REVIEW_HISTORY_LIMIT + 4}`)
    expect(history.list('ses_b')).toEqual([answer])
  })

  it('drops anything MDE would not have written', () => {
    const records = [
      approval,
      { ...approval, by: 'model', decision: 'always' },
      { ...approval, by: 'someone' },
      { ...approval, decision: 'maybe' },
      { ...approval, reason: 'x'.repeat(REVIEW_REASON_LIMIT + 1) },
      { ...approval, callId: '' },
      { ...approval, at: -1 },
      { ...approval, ms: 'fast' },
      { ...approval, model: 42 },
      null,
      'prt_1',
      answer,
    ]
    expect(records.map(reviewRecord).filter(Boolean)).toEqual([approval, answer])
    const db = memoryDatabase(['ses_a'])
    db.run('INSERT INTO review (thread_id, data) VALUES (?, ?)', 'ses_a', '{"callId":')
    expect(new ReviewHistory(db).list('ses_a')).toEqual([])
  })

  it('goes with its thread, and a decision that comes late for one is not kept', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase(['ses_a', 'ses_b'])
    const history = new ReviewHistory(db)
    history.add('ses_a', approval)
    history.add('ses_b', answer)
    db.run('DELETE FROM thread WHERE id = ?', 'ses_a')
    history.add('ses_a', approval)
    expect(history.list('ses_a')).toEqual([])
    expect(db.all('SELECT thread_id FROM review')).toEqual([{ thread_id: 'ses_b' }])
    expect(warn).not.toHaveBeenCalled()
    refuseWrites(db)
    expect(() => history.add('ses_b', approval)).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('keeps decisions in memory without a database', () => {
    const history = new ReviewHistory(null)
    history.add('ses_a', answer)
    expect(history.list('ses_a')).toEqual([answer])
    history.forget('ses_a')
    expect(history.list('ses_a')).toEqual([])
  })
})
