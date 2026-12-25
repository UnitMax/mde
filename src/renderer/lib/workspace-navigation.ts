import { windowSettings } from '@/lib/window-settings'

export interface WorkspaceNavigation {
  selectedInboxThreadId: string | null
  selectedTodoProjectId: string | null
}

export const WORKSPACE_NAVIGATION_STORAGE_KEY = 'mde.workspace-navigation'

/** A missing or unreadable preference opens the new-thread page, as on a fresh install. */
export function getWorkspaceNavigation(): WorkspaceNavigation {
  try {
    const value: unknown = JSON.parse(windowSettings.getItem(WORKSPACE_NAVIGATION_STORAGE_KEY) ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      return {
        selectedInboxThreadId: typeof record.selectedInboxThreadId === 'string' && /^ses_[A-Za-z0-9_-]{1,200}$/.test(record.selectedInboxThreadId)
          ? record.selectedInboxThreadId
          : null,
        selectedTodoProjectId: typeof record.selectedTodoProjectId === 'string' ? record.selectedTodoProjectId : null,
      }
    }
  } catch { /* Storage can be unavailable or contain an invalid value. */ }
  return { selectedInboxThreadId: null, selectedTodoProjectId: null }
}

/** Save on navigation, so closing the window needs no final asynchronous write. */
export function saveWorkspaceNavigation(navigation: WorkspaceNavigation): void {
  try {
    windowSettings.setItem(WORKSPACE_NAVIGATION_STORAGE_KEY, JSON.stringify(navigation))
  } catch { /* Navigation still works when storage is unavailable. */ }
}
