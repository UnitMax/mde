import { useMemo } from 'react'
import { askingSubagents, subagentTally, type SubagentTally } from '@/lib/subagent-list'
import { useInboxChat } from '@/store/inbox-chat'
import { useUnreportedSubagents } from '@/store/subagent-unreported'

/** The sessions of a thread's subagents that wait for the person. */
export function useAskingSubagents(threadId: string): ReadonlySet<string> {
  const requests = useInboxChat((state) => state.threads[threadId]?.requests)
  return useMemo(() => askingSubagents(requests), [requests])
}

/** The counts of a thread's subagents, the same wherever they are shown. */
export function useSubagentTally(threadId: string): SubagentTally {
  const messages = useInboxChat((state) => state.threads[threadId]?.messages)
  const unreported = useUnreportedSubagents(threadId)
  const asking = useAskingSubagents(threadId)
  return useMemo(() => subagentTally(messages ?? [], unreported, asking), [messages, unreported, asking])
}
