import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserHistory } from '../src/main/browser-history'
import type { Database } from '../src/main/store/database'
import { BROWSER_HISTORY_LIMIT, matchBrowserHistory, type BrowserHistoryEntry } from '../src/shared/browser'
import { memoryDatabase, refuseWrites } from './helpers/database'

let db: Database
let clock: number
beforeEach(() => {
  db = memoryDatabase()
  clock = 1000
})

const make = (): BrowserHistory => new BrowserHistory(db, () => clock++)

describe('BrowserHistory', () => {
  it('keeps each page once, newest first, with the title it last had, also after a restart', () => {
    const history = make()
    history.visit('http://localhost:3000/', 'http://localhost:3000/')
    history.retitle('http://localhost:3000/', 'App')
    history.visit('http://localhost:3000/settings', 'App')
    history.visit('http://localhost:3000/', '')
    // A page that is not in the history has no title to change.
    history.retitle('http://localhost:9000/', 'Other')
    expect(make().list()).toEqual([
      { url: 'http://localhost:3000/', title: 'App', visitedAt: 1002 },
      { url: 'http://localhost:3000/settings', title: 'App', visitedAt: 1001 },
    ])
    // Not a web page, or not the address the browser would open: not kept.
    history.visit('about:blank', '')
    history.visit('data:text/html,hi', '')
    history.visit('http://localhost:3000', '')
    expect(history.list()).toHaveLength(2)
  })

  it('keeps at most the limit, letting go of the pages opened longest ago', () => {
    const history = make()
    for (let index = 0; index <= BROWSER_HISTORY_LIMIT; index += 1) history.visit(`http://localhost:3000/${index}`, '')
    expect(db.get('SELECT count(*) AS count FROM browser_page')).toEqual({ count: BROWSER_HISTORY_LIMIT })
    expect(history.list()[0]!.url).toBe(`http://localhost:3000/${BROWSER_HISTORY_LIMIT}`)
    expect(history.list().some((entry) => entry.url === 'http://localhost:3000/0')).toBe(false)
  })

  it('clears every page, and says when it could not', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const history = make()
    history.visit('http://localhost:3000/', 'App')
    const allow = refuseWrites(db)
    expect(() => history.clear()).toThrow()
    // Opening a page is no reason to fail.
    history.visit('http://localhost:4000/', 'Docs')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    allow()
    history.clear()
    expect(history.list()).toEqual([])
  })
})

describe('matchBrowserHistory', () => {
  const entries: BrowserHistoryEntry[] = [
    { url: 'http://localhost:5173/login', title: 'Sign in', visitedAt: 3 },
    { url: 'http://localhost:3000/', title: 'Dashboard', visitedAt: 2 },
    { url: 'https://gitlab.test/group/app', title: 'App · GitLab', visitedAt: 1 },
  ]
  it('matches every word in the address or the title, ignoring case, in history order', () => {
    expect(matchBrowserHistory(entries, '', 10)).toEqual(entries)
    expect(matchBrowserHistory(entries, 'LOCALHOST', 10).map((entry) => entry.visitedAt)).toEqual([3, 2])
    expect(matchBrowserHistory(entries, 'gitlab app', 10)).toEqual([entries[2]])
    expect(matchBrowserHistory(entries, 'sign 3000', 10)).toEqual([])
    expect(matchBrowserHistory(entries, '', 1)).toEqual([entries[0]])
  })
})
