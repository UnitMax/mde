import { useMemo } from 'react'
import type { DirectoryContext } from '@shared/types'
import { inboxFileRoot, inboxLocked } from '@/lib/inbox'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

/** True where the Inbox cannot be used. */
export function useInboxLock(): boolean {
  const platform = useWorkspace((state) => state.platform)
  const wslAvailable = useWorkspace((state) => state.wslAvailable)
  return inboxLocked(platform, wslAvailable)
}

/**
 * The folder the Inbox is about: the open thread's, or the one a new thread would start in. Null outside the Inbox and
 * when there is no project.
 */
export function useInboxRoot(): DirectoryContext | null {
  const view = useWorkspace((state) => state.activeWorkspaceView)
  const threads = useWorkspace((state) => state.inboxThreads)
  const selectedId = useWorkspace((state) => state.selectedInboxThreadId)
  const folders = useInboxChat((state) => state.folders)
  const folderId = useInboxChat((state) => state.composer.folderId)
  const lock = useInboxLock()
  return useMemo(() => {
    if (view !== 'inbox' || lock) return null
    const thread = threads.find((item) => item.id === selectedId)
    if (thread) return inboxFileRoot(thread)
    const folder = folders.find((item) => item.id === folderId) ?? folders[0]
    return folder ? inboxFileRoot(folder) : null
  }, [view, lock, threads, selectedId, folders, folderId])
}
