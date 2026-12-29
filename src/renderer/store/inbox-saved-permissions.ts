import { create } from 'zustand'
import type { ChatSavedPermission, ChatSavedPermissionsRequest } from '@shared/types'
import { ipcErrorMessage } from '@/lib/ipc-error'

export interface SavedPermissionsEntry {
  /** False until the first answer; the list is kept when a later read fails. */
  loaded: boolean
  permissions: ChatSavedPermission[]
  error: string | null
  /** Approvals being forgotten right now. */
  removing: Record<string, true>
}

interface SavedPermissionsStore {
  /** By thread, or by a project's own folder (`fld_…`): the approvals OpenCode saved for that project. */
  entries: Record<string, SavedPermissionsEntry>
  load: (placeId: string) => Promise<void>
  remove: (placeId: string, id: string) => Promise<void>
  /** Keeps a list fresh while it is on screen (and when the window comes back into focus). */
  watch: (placeId: string) => () => void
}

const EMPTY: SavedPermissionsEntry = { loaded: false, permissions: [], error: null, removing: {} }
const inflight = new Map<string, Promise<void>>()
/** Bumped by each removal, so a read that began before cannot bring a forgotten approval back on screen. */
const revisions = new Map<string, number>()
const watched = new Map<string, number>()
let focusAttached = false

const placeOf = (id: string): ChatSavedPermissionsRequest => (id.startsWith('fld_') ? { folderId: id } : { threadId: id })

export const useInboxSavedPermissions = create<SavedPermissionsStore>((set, get) => {
  const patch = (placeId: string, change: (entry: SavedPermissionsEntry) => Partial<SavedPermissionsEntry>): void =>
    set((state) => {
      const entry = state.entries[placeId] ?? EMPTY
      return { entries: { ...state.entries, [placeId]: { ...entry, ...change(entry) } } }
    })

  return {
    entries: {},

    load: (placeId) => {
      const running = inflight.get(placeId)
      if (running) return running
      const revision = revisions.get(placeId) ?? 0
      let again = false
      const reading = (async () => {
        try {
          const { permissions } = await window.api.chat.savedPermissions(placeOf(placeId))
          if ((revisions.get(placeId) ?? 0) !== revision) {
            again = true
            return
          }
          patch(placeId, (entry) => ({
            loaded: true,
            error: null,
            permissions: permissions.filter((item) => !entry.removing[item.id]),
          }))
        } catch (reason) {
          patch(placeId, () => ({ loaded: true, error: ipcErrorMessage(reason, 'Could not read the saved permissions.') }))
        }
      })().finally(() => {
        if (inflight.get(placeId) === reading) inflight.delete(placeId)
        // A removal ran while this was read; its answer may still hold the removed approval, so read once more.
        if (again) void get().load(placeId)
      })
      inflight.set(placeId, reading)
      return reading
    },

    remove: async (placeId, id) => {
      revisions.set(placeId, (revisions.get(placeId) ?? 0) + 1)
      patch(placeId, (entry) => ({ removing: { ...entry.removing, [id]: true }, error: null }))
      try {
        await window.api.chat.removeSavedPermission({ ...placeOf(placeId), id })
        patch(placeId, (entry) => ({ permissions: entry.permissions.filter((item) => item.id !== id) }))
      } catch (reason) {
        patch(placeId, () => ({ error: ipcErrorMessage(reason, 'Could not remove the saved permission.') }))
      } finally {
        patch(placeId, (entry) => {
          const { [id]: _done, ...removing } = entry.removing
          return { removing }
        })
        revisions.set(placeId, (revisions.get(placeId) ?? 0) + 1)
      }
    },

    watch: (placeId) => {
      watched.set(placeId, (watched.get(placeId) ?? 0) + 1)
      if (!focusAttached) {
        focusAttached = true
        // An OpenCode terminal on the same project can save approvals while MDE is in the background.
        window.addEventListener('focus', () => {
          for (const id of watched.keys()) void get().load(id)
        })
      }
      void get().load(placeId)
      return () => {
        const count = (watched.get(placeId) ?? 1) - 1
        if (count > 0) watched.set(placeId, count)
        else watched.delete(placeId)
      }
    },
  }
})

/** How many approvals a thread's project has saved; 0 until they are read. */
export function useSavedPermissionCount(threadId: string | undefined): number {
  return useInboxSavedPermissions((state) => (threadId ? state.entries[threadId]?.permissions.length ?? 0 : 0))
}
