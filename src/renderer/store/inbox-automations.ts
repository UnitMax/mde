import { create } from 'zustand'
import type { AutomationSaveRequest, InboxAutomation } from '@shared/automations'

/** What can be changed about an automation. `undefined` clears an optional field; one that is left out stays. */
export type AutomationPatch = { [Key in Exclude<keyof AutomationSaveRequest, 'id'>]?: AutomationSaveRequest[Key] | undefined }

/** The whole save request an automation makes with a change in it. */
function changedRequest(automation: InboxAutomation, patch: AutomationPatch): AutomationSaveRequest {
  const { id, name, folderId, text, agent, model, permissionMode, worktree, sameThread, schedule } = automation
  const merged = { id, name, folderId, text, agent, model, permissionMode, worktree, sameThread, schedule, ...patch }
  if (merged.permissionMode === 'default') merged.permissionMode = undefined
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as unknown as AutomationSaveRequest
}

interface InboxAutomationsStore {
  automations: InboxAutomation[]
  loaded: boolean
  /** The manager dialog: shut, showing the list, or showing one automation. */
  manager: { open: boolean; editId?: string }
  /** Reads the list, and from then on follows what the main process says about it. */
  load: () => Promise<void>
  save: (request: AutomationSaveRequest) => Promise<InboxAutomation>
  /** Changes part of an automation. Changes are made one after another, each on what the one before it left. */
  change: (id: string, patch: AutomationPatch) => Promise<void>
  remove: (id: string) => Promise<void>
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  /** Starts a thread now, once the changes under way are saved. The automation comes back with what happened: the thread, or why there is none. */
  run: (id: string) => Promise<InboxAutomation | null>
  openManager: (editId?: string) => void
  closeManager: () => void
}

let following = false
/** The last change under way, which the next one waits for. */
let changing: Promise<void> = Promise.resolve()

export const useInboxAutomations = create<InboxAutomationsStore>((set, get) => {
  const put = (automation: InboxAutomation | null): void => {
    if (!automation) return
    const list = get().automations
    set({ automations: list.some((item) => item.id === automation.id) ? list.map((item) => (item.id === automation.id ? automation : item)) : [...list, automation] })
  }
  return {
    automations: [],
    loaded: false,
    manager: { open: false },

    load: async () => {
      // A window without the Inbox's bridge (such as a test page) has none to show.
      if (!window.api?.automations) return
      if (!following) {
        following = true
        // Everything that changes them (a run, another save) arrives here with the whole list.
        window.api.automations.onChanged?.((automations) => {
          if (Array.isArray(automations)) set({ automations, loaded: true })
        })
      }
      try {
        const automations = await window.api.automations.list()
        if (Array.isArray(automations)) set({ automations, loaded: true })
      } catch {
        // The list on screen stays; the next change brings it.
      }
    },

    save: async (request) => {
      const saved = await window.api.automations.save(request)
      put(saved)
      return saved
    },

    change: (id, patch) => {
      const change = changing.catch(() => {}).then(async () => {
        const automation = get().automations.find((item) => item.id === id)
        // Deleted in the meantime: there is nothing left to change.
        if (automation) await get().save(changedRequest(automation, patch))
      })
      changing = change
      // One that failed has been reported to whoever made it, and must not stop a later run.
      change.catch(() => { if (changing === change) changing = Promise.resolve() })
      return change
    },

    remove: async (id) => {
      await window.api.automations.remove({ id })
      set({ automations: get().automations.filter((item) => item.id !== id) })
    },

    setEnabled: async (id, enabled) => {
      put(await window.api.automations.setEnabled({ id, enabled }))
    },

    run: async (id) => {
      // A change that fails leaves the run undone, instead of starting it with what was there before.
      await changing
      const after = await window.api.automations.run({ id })
      put(after)
      return after
    },

    openManager: (editId) => {
      set({ manager: { open: true, ...(editId ? { editId } : {}) } })
      void get().load()
    },
    closeManager: () => set({ manager: { open: false } }),
  }
})

/** For tests: the next `load` subscribes again. */
export function resetInboxAutomationsFollowing(): void {
  following = false
}
