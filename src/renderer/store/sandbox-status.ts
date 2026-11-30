import { create } from 'zustand'
import type { SandboxState, SandboxSummary } from '@shared/sandbox'

export interface SandboxStatusEntry {
  status: SandboxState['status']
  containers: SandboxSummary['containers']
  questions: number
}

interface SandboxStatusStore {
  byId: Record<string, SandboxStatusEntry>
  /** Reads every sandbox once (one `docker ps` per host), then follows what main reports. */
  load: () => void
}

let started = false

/** How each sandbox is doing, for the thread list's sandbox lines: one reading, then the change events. */
export const useSandboxStatus = create<SandboxStatusStore>((set, get) => ({
  byId: {},
  load: () => {
    if (started || !window.api?.sandbox) return
    started = true
    window.api.sandbox.onChanged((state) => {
      const previous = get().byId[state.sandboxId]
      // What MDE does to its containers shows in the status; between readings that is what Docker says too.
      const containers = state.status === 'running' ? 'running' : state.status === 'stopped' ? 'stopped' : previous?.containers ?? 'unknown'
      set({ byId: { ...get().byId, [state.sandboxId]: { status: state.status, containers, questions: state.questions.length } } })
    })
    window.api.sandbox.list().then(
      (list) => set({ byId: { ...Object.fromEntries(list.map((item) => [item.sandboxId, { status: item.status, containers: item.containers, questions: item.questions }])), ...get().byId } }),
      () => { started = false },
    )
  },
}))
