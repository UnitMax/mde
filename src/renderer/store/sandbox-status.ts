import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { SandboxState, SandboxSummary } from '@shared/sandbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { sandboxRunning } from '@/lib/sandbox-status'

interface SandboxStatusStore {
  summaries: SandboxSummary[] | null
  refreshing: boolean
  error: string | null
}

const initial: SandboxStatusStore = { summaries: null, refreshing: false, error: null }
export const useSandboxStatus = create<SandboxStatusStore>(() => initial)

function updated(item: SandboxSummary, state?: SandboxState): SandboxSummary {
  if (!state) return item
  // Only Docker can tell us which containers are up.
  return {
    ...item, status: state.status, error: state.error, policyWarning: state.policyWarning,
    questions: state.questions.length, uploaded: state.uploaded, allow: state.allow, directModel: state.directModel,
  }
}

let readers = 0
let overviews = 0
let timer: ReturnType<typeof setInterval>
let unsubscribe: () => void
let duringRead: Map<string, SandboxState> | null = null
let queued = false

/** Coalesce explicit refreshes during a slow Docker read. Timer ticks can simply skip it. */
export function refreshSandboxStatus(): void {
  if (!readers) return
  if (duringRead) {
    queued = true
    return
  }
  const changes = new Map<string, SandboxState>()
  duringRead = changes
  useSandboxStatus.setState({ refreshing: true })
  void window.api.sandbox.list().then(
    (list) => {
      if (duringRead !== changes) return
      const summaries = list.map((item) => updated(item, changes.get(item.sandboxId)))
      useSandboxStatus.setState({ summaries, error: null })
    },
    (failure) => {
      if (duringRead !== changes) return
      useSandboxStatus.setState(({ summaries }) => ({
        summaries: summaries?.map((item) => ({ ...item, containers: 'unknown' as const })) ?? null,
        error: ipcErrorMessage(failure, 'Could not read the sandboxes.'),
      }))
    },
  ).finally(() => {
    if (duringRead !== changes) return
    duringRead = null
    if (queued) {
      queued = false
      refreshSandboxStatus()
    } else {
      useSandboxStatus.setState({ refreshing: false })
    }
  })
}

function schedule(): void {
  clearInterval(timer)
  timer = setInterval(() => {
    if (!duringRead) refreshSandboxStatus()
  }, overviews ? 5000 : 10000)
}

/** All mounted rows, chips and the overview share one list request per interval. */
export function watchSandboxStatus(view: 'sidebar' | 'overview'): () => void {
  if (!window.api?.sandbox?.list) return () => {}
  readers++
  if (view === 'overview') overviews++
  if (readers === 1) {
    unsubscribe = window.api.sandbox.onChanged((state) => {
      duringRead?.set(state.sandboxId, state)
      const { summaries } = useSandboxStatus.getState()
      const previous = summaries?.find((item) => item.sandboxId === state.sandboxId)
      if (!summaries || !previous) return
      useSandboxStatus.setState({ summaries: summaries.map((item) => item === previous ? updated(item, state) : item) })
      if (previous.status !== state.status) refreshSandboxStatus()
    })
    window.addEventListener('focus', refreshSandboxStatus)
  }
  if (readers === 1 || (view === 'overview' && overviews === 1)) {
    schedule()
    refreshSandboxStatus()
  }
  return () => {
    readers--
    if (view === 'overview') overviews--
    if (!readers) {
      clearInterval(timer)
      unsubscribe()
      window.removeEventListener('focus', refreshSandboxStatus)
      duringRead = null
      queued = false
      useSandboxStatus.setState(initial)
    } else if (view === 'overview' && !overviews) {
      schedule()
    }
  }
}

export function useSandboxSummary(id: string | null): SandboxSummary | undefined {
  useEffect(() => id ? watchSandboxStatus('sidebar') : undefined, [id])
  return useSandboxStatus((state) => state.summaries?.find((item) => item.sandboxId === id))
}

/** Every sandbox that runs, those without a thread included. `watch` off (a locked Inbox) reads nothing. */
export function useRunningSandboxes(watch = true): SandboxSummary[] {
  useEffect(() => watch ? watchSandboxStatus('sidebar') : undefined, [watch])
  const summaries = useSandboxStatus((state) => state.summaries)
  return useMemo(() => (summaries ?? []).filter(sandboxRunning), [summaries])
}
