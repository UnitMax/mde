import { useMemo } from 'react'
import type { InboxThread } from '@shared/types'
import { createFileLookup, type ChatFileSource } from '@/lib/chat-file-links'
import { useWorkspace } from '@/store/workspace'

/** How the files a thread's replies name are looked up and opened. A thread whose worktree was deleted has none to open. */
export function useThreadFileSource(thread: InboxThread): ChatFileSource | null {
  const removed = thread.worktreeRemovedAt !== undefined
  return useMemo(() => removed ? null : {
    directory: thread.directory,
    exists: createFileLookup((path) => window.api.files.list({ sessionId: thread.id, path })),
    open: ({ path }, beside) => useWorkspace.getState().openFile(thread.id, path, beside || undefined),
  }, [removed, thread.directory, thread.id])
}
