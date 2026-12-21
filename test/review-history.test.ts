import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REVIEW_HISTORY_LIMIT, REVIEW_REASON_LIMIT, ReviewHistory, parseReviewHistory, type ReviewRecord } from '../src/main/inbox/review-history'

const approval: ReviewRecord = { callId: 'prt_1', by: 'model', decision: 'once', reason: 'Runs the tests.', model: 'm', at: 1_000, ms: 1_200 }
const answer: ReviewRecord = { callId: 'prt_2', by: 'you', decision: 'always', at: 2_000 }

describe('review history', () => {
  let directory = ''
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'mde-review-history-')) })
  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  it('keeps a thread\'s decisions in its own file and reads them back after a restart', async () => {
    const history = new ReviewHistory(directory)
    await history.add('ses_a', approval)
    await history.add('ses_a', answer)
    await history.add('ses_b', answer)
    await history.flush()
    expect((await readdir(directory)).sort()).toEqual(['ses_a.json', 'ses_b.json'])
    expect(await new ReviewHistory(directory).list('ses_a')).toEqual([approval, answer])
  })

  it('saves only who decided, what and why: no command, no files, no messages', async () => {
    const history = new ReviewHistory(directory)
    await history.add('ses_a', approval)
    await history.flush()
    const stored = JSON.parse(await readFile(join(directory, 'ses_a.json'), 'utf8'))
    expect(stored).toEqual({ version: 1, records: [approval] })
  })

  it('cuts a long reason and keeps the newest decisions only', async () => {
    const history = new ReviewHistory(directory)
    await history.add('ses_a', { ...approval, reason: 'x'.repeat(1_000) })
    expect((await history.list('ses_a'))[0]?.reason).toHaveLength(REVIEW_REASON_LIMIT)
    for (let i = 0; i < REVIEW_HISTORY_LIMIT + 5; i += 1) await history.add('ses_a', { ...answer, callId: `prt_${i}` })
    const records = await history.list('ses_a')
    expect(records).toHaveLength(REVIEW_HISTORY_LIMIT)
    expect(records.at(-1)?.callId).toBe(`prt_${REVIEW_HISTORY_LIMIT + 4}`)
    await history.flush()
    expect(await new ReviewHistory(directory).list('ses_a')).toHaveLength(REVIEW_HISTORY_LIMIT)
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
    expect(parseReviewHistory(JSON.stringify({ version: 1, records }))).toEqual([approval, answer])
    expect(parseReviewHistory('not json')).toEqual([])
    expect(parseReviewHistory('{"records":{}}')).toEqual([])
    expect(parseReviewHistory(JSON.stringify({ records: [approval], padding: 'x'.repeat(3 * 1024 * 1024) }))).toEqual([])
  })

  it('starts empty from a file it cannot read', async () => {
    await writeFile(join(directory, 'ses_a.json'), '{"version":1,"records":[{"callId":')
    expect(await new ReviewHistory(directory).list('ses_a')).toEqual([])
  })

  it('never names a file by anything but a thread ID', async () => {
    const history = new ReviewHistory(directory)
    await history.add('../outside', answer)
    await history.add('ses_a/../../x', answer)
    await history.flush()
    await history.remove('../outside')
    expect(await readdir(directory)).toEqual([])
    expect(await readdir(join(directory, '..'))).not.toContain('outside.json')
  })

  it('deletes a thread\'s file with the thread, and a write still running cannot bring it back', async () => {
    const history = new ReviewHistory(directory)
    await history.add('ses_a', approval)
    await history.add('ses_b', answer)
    // Removed while its first write may still run, and with another queued behind it.
    void history.add('ses_a', answer)
    await history.remove('ses_a')
    await history.flush()
    expect(await readdir(directory)).toEqual(['ses_b.json'])
    expect(await history.list('ses_a')).toEqual([])
    // A decision that comes late for the removed thread is not kept.
    await history.add('ses_a', approval)
    await history.flush()
    expect(await readdir(directory)).toEqual(['ses_b.json'])
    expect(await new ReviewHistory(directory).list('ses_b')).toEqual([answer])
  })

  it('waits for removals when flushed, also for one that fails', async () => {
    const history = new ReviewHistory(directory)
    await history.add('ses_a', approval)
    void history.remove('ses_a')
    await history.flush()
    expect(await readdir(directory)).toEqual([])
    // A folder in the file's place cannot be deleted as a file.
    await mkdir(join(directory, 'ses_b.json'))
    const failed = expect(history.remove('ses_b')).rejects.toThrow()
    await history.flush()
    await failed
  })

  it('keeps decisions in memory without a directory', async () => {
    const history = new ReviewHistory(null)
    await history.add('ses_a', answer)
    expect(await history.list('ses_a')).toEqual([answer])
    await history.remove('ses_a')
    expect(await history.list('ses_a')).toEqual([])
  })
})
