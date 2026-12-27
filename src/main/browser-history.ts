import {
  BROWSER_HISTORY_LIMIT,
  BROWSER_HISTORY_TITLE_LIMIT,
  browserUrl,
  type BrowserHistoryEntry,
} from '@shared/browser'
import type { Database } from './store/database'

const title = (value: string): string => value.trim().slice(0, BROWSER_HISTORY_TITLE_LIMIT)

/**
 * The pages opened in the MDE browser, newest first and once per address, so the address field can offer them again.
 * Clearing the browsing data clears it.
 */
export class BrowserHistory {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  list(): BrowserHistoryEntry[] {
    return this.db.all<{ url: string; title: string; visited_at: number }>(
      'SELECT url, title, visited_at FROM browser_page ORDER BY visited_at DESC, rowid DESC LIMIT ?', BROWSER_HISTORY_LIMIT,
    ).map(({ url, title: name, visited_at: visitedAt }) => ({ url, title: name, visitedAt }))
  }

  /** A page was opened: it moves to the top, with the title it has so far. Only http and https pages are kept. */
  visit(url: string, name: string): void {
    if (browserUrl(url) !== url) return
    // Chromium gives the address as the title of a page that has none (yet).
    const given = name === url ? '' : title(name)
    this.db.attempt('the browser history', () => {
      this.db.run(`INSERT INTO browser_page VALUES (?, ?, ?) ON CONFLICT (url) DO UPDATE
        SET title = CASE excluded.title WHEN '' THEN title ELSE excluded.title END, visited_at = excluded.visited_at`, url, given, this.now())
      this.db.run(
        'DELETE FROM browser_page WHERE url NOT IN (SELECT url FROM browser_page ORDER BY visited_at DESC, rowid DESC LIMIT ?)', BROWSER_HISTORY_LIMIT,
      )
    })
  }

  /** A page's title arrived or changed. */
  retitle(url: string, name: string): void {
    const next = name === url ? '' : title(name)
    if (!next) return
    this.db.attempt('the browser history', () => this.db.run('UPDATE browser_page SET title = ? WHERE url = ? AND title <> ?', next, url, next))
  }

  /** Forgets every page, or throws. */
  clear(): void {
    this.db.run('DELETE FROM browser_page')
  }
}
