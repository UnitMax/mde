import { create } from 'zustand'

interface InboxDialogsStore {
  projects: boolean
  usage: boolean
  setProjects: (open: boolean) => void
  setUsage: (open: boolean) => void
}

/** The Projects and Usage dialogs, opened from the foot of the thread list and from Go anywhere. */
export const useInboxDialogs = create<InboxDialogsStore>((set) => ({
  projects: false,
  usage: false,
  setProjects: (projects) => set({ projects }),
  setUsage: (usage) => set({ usage }),
}))
