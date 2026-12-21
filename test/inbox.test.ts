import { describe, expect, it } from 'vitest'
import type { InboxGitInfo, InboxThread } from '../src/shared/types'
import {
  countUnreadInboxThreads,
  defaultWorktreeBase,
  inboxFileRoot,
  inboxFolderLabel,
  inboxLocked,
  inboxModelLabel,
  inboxStatusChip,
  inboxThreadHome,
  inboxThreadWorking,
  inboxWorktreeShared,
  sessionAge,
  shortAge,
  inboxThreadGroups,
  inboxThreadNeedsYou,
  visibleInboxThreads
} from '../src/renderer/lib/inbox'

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'native' },
    branch: 'main',
    status: 'completed',
    createdAt: 1,
    lastActivityAt: 10,
    readAt: 0,
    archived: false,
    folderId: 'fld_app',
    ...overrides
  }
}

describe('inbox list helpers', () => {
  it('finds threads by their custom name or their current OpenCode title', () => {
    const custom = thread({ customTitle: 'Release checklist' })
    expect(visibleInboxThreads([custom], 'all', 'checklist')).toEqual([custom])
    expect(visibleInboxThreads([custom], 'all', 'login')).toEqual([custom])
  })

  it('shows compact ages while retaining full dates separately', () => {
    const now = Date.UTC(2026, 0, 1)
    expect(sessionAge(now, now)).toBe('Just now')
    expect(sessionAge(now - 120_000, now)).toBe('2m ago')
    expect(sessionAge(now - 7_200_000, now)).toBe('2h ago')
    expect(sessionAge(now - 172_800_000, now)).toBe('2d ago')
    expect(sessionAge(NaN, now)).toBe('Unknown')
    expect([0, 120_000, 7_200_000, 172_800_000, 400 * 86_400_000].map((ago) => shortAge(now - ago, now))).toEqual(['now', '2m', '2h', '2d', '1y'])
  })

  const threads = [
    thread({ id: 'ses_read', title: 'Read work', readAt: 20, lastActivityAt: 15 }),
    thread({ id: 'ses_unread', title: 'Unread work', lastActivityAt: 30, branch: 'feature/login' }),
    thread({ id: 'ses_question', title: 'Question', status: 'attention', attentionReason: 'question', lastActivityAt: 20,
      model: { id: 'claude-sonnet', providerId: 'anthropic' } }),
    thread({ id: 'ses_archived', title: 'Archived', archived: true, lastActivityAt: 40 })
  ]

  it('filters by mailbox and sorts newest first', () => {
    const ids = (filter: Parameters<typeof visibleInboxThreads>[1]) =>
      visibleInboxThreads(threads, filter, '').map((item) => item.id)
    expect(ids('all')).toEqual(['ses_unread', 'ses_question', 'ses_read'])
    expect(ids('unread')).toEqual(['ses_unread', 'ses_question'])
    expect(ids('archived')).toEqual(['ses_archived'])
  })

  it('searches title, folder, branch and model', () => {
    const ids = (query: string) => visibleInboxThreads(threads, 'all', query).map((item) => item.id)
    expect(ids('feature')).toEqual(['ses_unread'])
    expect(ids('anthropic')).toEqual(['ses_question'])
    expect(ids('read work')).toEqual(['ses_unread', 'ses_read'])
    expect(ids('nothing-matches')).toEqual([])
  })

  it('puts pinned threads first, then sorts each group by activity with a stable tie break', () => {
    const list = [
      thread({ id: 'ses_new', lastActivityAt: 100 }),
      thread({ id: 'ses_pin_a', lastActivityAt: 10, pinned: true }),
      thread({ id: 'ses_old', lastActivityAt: 5, pinned: false }),
      thread({ id: 'ses_pin_b', lastActivityAt: 10, pinned: true }),
      thread({ id: 'ses_pin_new', lastActivityAt: 20, pinned: true }),
    ]
    const expected = ['ses_pin_new', 'ses_pin_b', 'ses_pin_a', 'ses_new', 'ses_old']
    expect(visibleInboxThreads(list, 'all', '').map((item) => item.id)).toEqual(expected)
    expect(visibleInboxThreads([...list].reverse(), 'all', '').map((item) => item.id)).toEqual(expected)
    expect(list[0]?.id).toBe('ses_new')
  })

  it('keeps pins subject to search, unread and parked filters', () => {
    const list = [
      thread({ id: 'ses_read', pinned: true, readAt: 20 }),
      thread({ id: 'ses_question', pinned: true, status: 'attention', attentionReason: 'question', readAt: 20 }),
      thread({ id: 'ses_parked', pinned: true, archived: true }),
      thread({ id: 'ses_match', pinned: true, title: 'Parser' }),
    ]
    const ids = (filter: Parameters<typeof visibleInboxThreads>[1], query = '') =>
      visibleInboxThreads(list, filter, query).map((item) => item.id)
    expect(ids('all')).toEqual(['ses_read', 'ses_question', 'ses_match'])
    expect(ids('unread')).toEqual(['ses_question', 'ses_match'])
    expect(ids('archived')).toEqual(['ses_parked'])
    expect(ids('all', 'parser')).toEqual(['ses_match'])
  })

  it('counts unread threads outside the archive', () => {
    expect(countUnreadInboxThreads(threads)).toBe(2)
  })

  it('includes questions and permissions in Unread after they have been opened, until they are resolved', () => {
    const list = [
      thread({ id: 'ses_question', status: 'attention', attentionReason: 'question', readAt: 20 }),
      thread({ id: 'ses_permission', title: 'Approve install', status: 'attention', attentionReason: 'permission', readAt: 20 }),
      thread({ id: 'ses_unread', lastActivityAt: 30 }),
      thread({ id: 'ses_read', readAt: 20 }),
      thread({ id: 'ses_parked', status: 'attention', archived: true }),
    ]
    expect(visibleInboxThreads(list, 'unread', '').map((item) => item.id))
      .toEqual(['ses_unread', 'ses_question', 'ses_permission'])
    expect(visibleInboxThreads(list, 'unread', 'approve').map((item) => item.id)).toEqual(['ses_permission'])
    const resolved = list.map((item) => item.status === 'attention' ? { ...item, status: 'working' as const } : item)
    expect(visibleInboxThreads(resolved, 'unread', '').map((item) => item.id)).toEqual(['ses_unread'])
  })

  it('labels folders, models and statuses', () => {
    expect(inboxFolderLabel('/home/me/app/')).toBe('app')
    expect(inboxFolderLabel('C:\\src\\app')).toBe('app')
    expect(inboxFolderLabel('/')).toBe('/')
    expect(inboxModelLabel(undefined)).toBeNull()
    expect(inboxModelLabel({ id: 'gpt-x', providerId: 'openai', variant: 'high' })).toBe('gpt-x (high)')
    expect(inboxStatusChip(thread({ status: 'attention', attentionReason: 'permission' }))?.label).toBe('Needs permission')
    expect(inboxStatusChip(thread({ status: 'attention', attentionReason: 'question' }))?.label).toBe('Needs input')
    expect(inboxStatusChip(thread({ status: 'completed' }))).toEqual({ label: 'Done', tone: 'ok' })
    expect(inboxStatusChip(thread({ status: 'error' }))?.label).toBe('Failed')
    expect(inboxStatusChip(thread({ status: 'working' }))?.label).toBe('Working')
    expect(inboxStatusChip(thread({ status: 'idle' }))).toBeNull()
  })

  it('is locked except on macOS and on Windows with WSL', () => {
    const mac = { platform: 'darwin', isWindows: false }
    const windows = { platform: 'win32', isWindows: true }
    expect(inboxLocked(null, false)).toBe(true)
    expect(inboxLocked({ platform: 'linux', isWindows: false }, false)).toBe(true)
    expect(inboxLocked(windows, false)).toBe(true)
    expect(inboxLocked(windows, true)).toBe(false)
    expect(inboxLocked(mac, false)).toBe(false)
  })
})

describe('inboxThreadGroups', () => {
  // Noon on a Wednesday, so that yesterday and the rest of the week are other days of the same week.
  const now = new Date(2026, 11, 16, 12, 0).getTime()
  const at = (day: number, hour = 9): number => new Date(2026, 11, day, hour).getTime()
  const groups = (list: InboxThread[]): Array<[string, string[]]> =>
    inboxThreadGroups(list, now).map((group) => [group.label, group.threads.map((item) => item.id)])

  it('says which threads wait for the person: an answer or a permission always, a failure until it is seen', () => {
    expect([
      thread({ status: 'attention', attentionReason: 'question', readAt: 99 }),
      thread({ status: 'attention', attentionReason: 'permission', readAt: 99 }),
      thread({ status: 'error', readAt: 0 }),
      thread({ status: 'error', readAt: 99 }),
      thread({ status: 'attention', archived: true }),
      thread({ status: 'working' }),
      thread({ status: 'completed', readAt: 0 }),
    ].map(inboxThreadNeedsYou)).toEqual([true, true, true, false, false, false, false])
  })

  it('puts what needs you first, then what is working, what is pinned, and the rest by day', () => {
    expect(groups([
      thread({ id: 'ses_today', lastActivityAt: at(16) }),
      thread({ id: 'ses_ask', status: 'attention', attentionReason: 'question', lastActivityAt: at(16, 8) }),
      thread({ id: 'ses_run', status: 'working', lastActivityAt: at(1) }),
      thread({ id: 'ses_pin', pinned: true, lastActivityAt: at(2) }),
      thread({ id: 'ses_yesterday', lastActivityAt: at(15, 23) }),
      thread({ id: 'ses_week', lastActivityAt: at(10, 0) }),
      thread({ id: 'ses_older', lastActivityAt: at(9, 23) }),
      thread({ id: 'ses_failed', status: 'error', readAt: 0, lastActivityAt: at(3) }),
    ])).toEqual([
      ['Needs you', ['ses_ask', 'ses_failed']],
      ['Working', ['ses_run']],
      ['Pinned', ['ses_pin']],
      ['Today', ['ses_today']],
      ['Yesterday', ['ses_yesterday']],
      ['This week', ['ses_week']],
      ['Older', ['ses_older']],
    ])
  })

  it('puts a pinned thread that is working or waiting in that group, and a seen failure back in its day', () => {
    expect(groups([
      thread({ id: 'ses_pinned_run', pinned: true, status: 'working', lastActivityAt: at(16) }),
      thread({ id: 'ses_pinned_ask', pinned: true, status: 'attention', attentionReason: 'permission', lastActivityAt: at(16) }),
      thread({ id: 'ses_seen_failure', status: 'error', readAt: at(16, 11), lastActivityAt: at(16, 10) }),
    ])).toEqual([
      ['Needs you', ['ses_pinned_ask']],
      ['Working', ['ses_pinned_run']],
      ['Today', ['ses_seen_failure']],
    ])
  })

  it('puts the run that began last first, and keeps the order it was given everywhere else', () => {
    expect(groups([
      thread({ id: 'ses_old_run', status: 'working', workingSince: 100, lastActivityAt: at(16, 11) }),
      thread({ id: 'ses_new_run', status: 'working', workingSince: 300, lastActivityAt: at(1) }),
      thread({ id: 'ses_unknown', status: 'working', lastActivityAt: 200 }),
      thread({ id: 'ses_b', lastActivityAt: at(16, 10) }),
      thread({ id: 'ses_a', lastActivityAt: at(16, 11) }),
    ])).toEqual([
      ['Working', ['ses_new_run', 'ses_unknown', 'ses_old_run']],
      ['Today', ['ses_b', 'ses_a']],
    ])
  })

  it('leaves out the groups with nothing in them, and has none for no threads', () => {
    expect(groups([thread({ id: 'ses_older', lastActivityAt: at(1) })])).toEqual([['Older', ['ses_older']]])
    expect(inboxThreadGroups([], now)).toEqual([])
  })

  it('does not count a parked thread as working or waiting', () => {
    expect(groups([
      thread({ id: 'ses_parked_run', status: 'working', archived: true, lastActivityAt: at(16) }),
      thread({ id: 'ses_parked_ask', status: 'attention', archived: true, lastActivityAt: at(16) }),
    ])).toEqual([['Today', ['ses_parked_run', 'ses_parked_ask']]])
  })

  it('says which threads are working', () => {
    expect([
      thread({ status: 'working' }),
      thread({ status: 'working', archived: true }),
      thread({ status: 'completed' }),
      thread({ status: 'attention' }),
    ].map(inboxThreadWorking)).toEqual([true, false, false, false])
  })
})

describe('inbox worktree helpers', () => {
  const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'main' }
  const inWorktree = (overrides: Partial<InboxThread> = {}): InboxThread =>
    thread({ directory: worktree.root, worktree, ...overrides })

  it('labels a worktree thread by the folder it belongs to', () => {
    expect(inboxThreadHome(thread())).toBe('/home/me/app')
    expect(inboxThreadHome(inWorktree())).toBe('/home/me/app')
    expect(inboxFileRoot(thread()).name).toBe('app')
    const root = inboxFileRoot(inWorktree())
    // The file tree opens the worktree's own files, under the folder's name.
    expect(root).toMatchObject({ name: 'app', path: worktree.root })
  })

  it('knows when another thread runs in the same worktree', () => {
    const mine = inWorktree()
    expect(inboxWorktreeShared(mine, [mine])).toBe(false)
    expect(inboxWorktreeShared(mine, [mine, inWorktree({ id: 'ses_fork' })])).toBe(true)
    expect(inboxWorktreeShared(mine, [mine, thread({ id: 'ses_plain' })])).toBe(false)
    expect(inboxWorktreeShared(mine, [mine, inWorktree({ id: 'ses_other', target: { kind: 'wsl', distro: 'Ubuntu' } })])).toBe(false)
    expect(inboxWorktreeShared(thread(), [thread(), inWorktree({ id: 'ses_fork' })])).toBe(false)
  })

  describe('default worktree base', () => {
    const info = (branch: string | null, ...names: string[]): InboxGitInfo => ({
      repository: true,
      branch,
      branches: names.map((name) => ({ name, remote: name.includes('/') && name.startsWith('origin') })),
    })

    it('starts from the current branch when it is a local one', () => {
      expect(defaultWorktreeBase(info('feature', 'main', 'feature'))).toBe('feature')
    })

    it('falls back to main, then master, then the first local branch', () => {
      expect(defaultWorktreeBase(info(null, 'dev', 'main', 'master'))).toBe('main')
      expect(defaultWorktreeBase(info(null, 'dev', 'master'))).toBe('master')
      expect(defaultWorktreeBase(info(null, 'dev', 'topic'))).toBe('dev')
    })

    it('uses a remote-tracking branch only when there is no local one, and none when there is no branch', () => {
      expect(defaultWorktreeBase(info(null, 'origin/main'))).toBe('origin/main')
      expect(defaultWorktreeBase(info('gone', 'origin/main', 'main'))).toBe('main')
      expect(defaultWorktreeBase(info(null))).toBeNull()
    })
  })
})
