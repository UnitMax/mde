import type { ChiefProposal } from '@shared/chief'
import type { InboxThread } from '@shared/types'
import { inboxThreadListed, isInboxThreadUnread } from './inbox'

/** What waits for the person, in the order it is worth looking at. */
export interface NeedsYou {
  /** Agents that asked and cannot go on without an answer, the longest waiting first. */
  waiting: InboxThread[]
  /** What the chief of staff proposed, the oldest first. */
  proposed: readonly ChiefProposal[]
  /** Failures not looked at yet, the newest first. */
  failed: InboxThread[]
  /** Finished, or back from a snooze, and not looked at yet, the newest first. */
  ready: InboxThread[]
}

const newestFirst = (a: InboxThread, b: InboxThread): number => b.lastActivityAt - a.lastActivityAt || (a.id < b.id ? 1 : -1)

/**
 * The threads that need the person, worked out from what MDE records of each. Parked and snoozed ones are left out,
 * since they were put away on purpose. A question stays until it is answered; a failure or a result until it was seen.
 */
export function needsYou(threads: readonly InboxThread[]): NeedsYou {
  const listed = threads.filter(inboxThreadListed)
  const unread = listed.filter(isInboxThreadUnread)
  return {
    waiting: listed.filter((thread) => thread.status === 'attention').sort((a, b) => newestFirst(b, a)),
    proposed: threads.find((thread) => thread.chief)?.proposals ?? [],
    failed: unread.filter((thread) => thread.status === 'error').sort(newestFirst),
    ready: unread.filter((thread) => thread.status === 'completed' || (thread.woke && thread.status === 'idle')).sort(newestFirst),
  }
}

export function needsYouCount({ waiting, proposed, failed, ready }: NeedsYou): number {
  return waiting.length + proposed.length + failed.length + ready.length
}

/** Whether something stands still until the person acts, or went wrong. */
export function needsYouUrgent({ waiting, proposed, failed }: NeedsYou): boolean {
  return waiting.length + proposed.length + failed.length > 0
}

/** What there is, in words: "2 waiting, 1 failed, 3 ready". */
export function needsYouWords({ waiting, proposed, failed, ready }: NeedsYou): string {
  return [
    waiting.length > 0 && `${waiting.length} waiting`,
    proposed.length > 0 && `${proposed.length} proposed`,
    failed.length > 0 && `${failed.length} failed`,
    ready.length > 0 && `${ready.length} ready`,
  ].filter(Boolean).join(', ') || 'All clear'
}
