/** Go anywhere (Ctrl+O): what it offers before anything is typed, and how what is typed is matched. */

import type { InboxThread } from '@shared/types'
import { foldCase, matchTerms, type SearchTerms } from '@shared/text-search'
import { inboxThreadNeedsYou, visibleInboxThreads } from '@/lib/inbox'

export const RECENT_ROWS = 5
export const NEEDS_YOU_ROWS = 3

/** Any match in the title counts more than one that needs the other words. */
const TITLE = 10

export interface Match<T> {
  entry: T
  quality: number
}

/** How well a title matches; one that begins with what was typed is what was meant most often. */
export function titleQuality(title: string, terms: SearchTerms): number | null {
  const folded = foldCase(title)
  const match = matchTerms(folded, terms)
  return match && TITLE + match.quality + (folded.startsWith(terms.phrase) ? 1 : 0)
}

/**
 * The entries that have every word, best first and otherwise in the order given. The words of the title are found
 * anywhere in it; the other words (`keywords`) by their beginning, so that a letter or two do not find everything.
 */
export function matchEntries<T extends { title: string; keywords?: string }>(entries: readonly T[], terms: SearchTerms): Array<Match<T>> {
  return entries
    .flatMap((entry) => {
      const quality = titleQuality(entry.title, terms)
      if (quality !== null) return [{ entry, quality }]
      const title = foldCase(entry.title)
      const others = foldCase(entry.keywords ?? '').split(/\s+/)
      return terms.words.every((word) => title.includes(word) || others.some((other) => other.startsWith(word))) ? [{ entry, quality: 1 }] : []
    })
    .sort((a, b) => b.quality - a.quality)
}

/**
 * The threads offered before anything is typed: those that were open last (`recent`), filled up with the newest of the
 * list, and any that wait for the person and are not among them. The open thread is not a place to go. The first is
 * the thread opened before this one, so Enter goes back to it.
 */
export function startingThreads(threads: readonly InboxThread[], recent: readonly string[], openId: string | null): { recent: InboxThread[]; needsYou: InboxThread[] } {
  const listed = visibleInboxThreads(threads, 'all').filter((thread) => thread.id !== openId)
  const opened = recent.flatMap((id) => listed.find((thread) => thread.id === id) ?? [])
  const newest = [...listed].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const first = [...new Set([...opened, ...newest])].slice(0, RECENT_ROWS)
  return { recent: first, needsYou: listed.filter((thread) => inboxThreadNeedsYou(thread) && !first.includes(thread)).slice(0, NEEDS_YOU_ROWS) }
}
