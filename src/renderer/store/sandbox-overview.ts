import { create } from 'zustand'

interface SandboxOverviewStore {
  /** Shut, or open on one sandbox (or on the first when none is named). */
  open: boolean
  sandboxId: string | null
  show: (sandboxId?: string) => void
  close: () => void
}

/** The sandbox overview dialog, which the Inbox toolbar and a thread's sandbox bar both open. */
export const useSandboxOverview = create<SandboxOverviewStore>((set) => ({
  open: false,
  sandboxId: null,
  show: (sandboxId) => set({ open: true, sandboxId: sandboxId ?? null }),
  close: () => set({ open: false }),
}))
