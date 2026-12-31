import { create } from 'zustand'

interface InboxDialogsStore {
  projects: boolean
  usage: boolean
  /** The setup of the chief of staff, drawn by its row above the thread list. */
  chief: boolean
  /** The chief of staff's notes, drawn there too. */
  chiefNotes: boolean
  setProjects: (open: boolean) => void
  setUsage: (open: boolean) => void
  setChief: (open: boolean) => void
  setChiefNotes: (open: boolean) => void
}

/** The Projects and Usage dialogs, opened from the foot of the thread list and from Go anywhere. */
export const useInboxDialogs = create<InboxDialogsStore>((set) => ({
  projects: false,
  usage: false,
  chief: false,
  chiefNotes: false,
  setProjects: (projects) => set({ projects }),
  setUsage: (usage) => set({ usage }),
  setChief: (chief) => set({ chief }),
  setChiefNotes: (chiefNotes) => set({ chiefNotes }),
}))
