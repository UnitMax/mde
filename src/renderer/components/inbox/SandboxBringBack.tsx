import { useState } from 'react'
import { create } from 'zustand'
import type { SandboxExportResult, SandboxRef } from '@shared/sandbox'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notify, notifyActionError } from '@/lib/toasts'

type Done = Extract<SandboxExportResult, { status: 'done' }>
type Conflict = Extract<SandboxExportResult, { status: 'conflict' }>

/** A Bring back that left the branch alone, waiting for the person to choose a new branch or nothing. */
export const useSandboxBringBack = create<{ pending: { ref: SandboxRef; conflict: Conflict } | null }>(() => ({ pending: null }))

function announce(result: Done): void {
  notify({ tone: 'ok', icon: 'done', label: 'Changes brought back', title: `Branch ${result.branch}`, detail: `At ${result.commit.slice(0, 10)}. Your checkout was not changed.` })
}

/**
 * Brings a sandbox's work back to the project and says so in a toast. When the branch is open in a worktree or has
 * commits MDE did not put there, main leaves it alone; this then asks whether to use a new branch instead. Answers
 * the done result, or null when nothing was brought back (yet).
 */
export function bringBackSandbox(ref: SandboxRef, newBranch = false): Promise<Done | null> {
  return window.api.sandbox.exportChanges(newBranch ? { ...ref, newBranch: true } : ref).then(
    (result) => {
      if (result.status === 'conflict') {
        useSandboxBringBack.setState({ pending: { ref, conflict: result } })
        return null
      }
      announce(result)
      return result
    },
    (reason) => {
      notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(reason, 'Could not bring the changes back.') })
      return null
    },
  )
}

/** Why the branch was left alone, in the person's words. */
export function conflictText(conflict: Conflict): { title: string; detail: string } {
  return conflict.reason === 'checked-out'
    ? {
        title: `${conflict.branch} is open in your project`,
        detail: 'A folder of the project has this branch checked out. Moving it would leave that folder’s files behind, and Git would show changes you did not make.',
      }
    : {
        title: `${conflict.branch} has your own changes`,
        detail: 'The branch changed since the last Bring back, for example by a commit of yours. Moving it would drop those commits.',
      }
}

/** Asks where a Bring back that found its branch in use should go; mounted once for the whole window. */
export function SandboxBringBackDialog(): JSX.Element {
  const pending = useSandboxBringBack((state) => state.pending)
  const [busy, setBusy] = useState(false)
  const close = (): void => useSandboxBringBack.setState({ pending: null })
  const text = pending ? conflictText(pending.conflict) : null
  const confirm = (): void => {
    if (!pending) return
    setBusy(true)
    void bringBackSandbox(pending.ref, true).then((result) => {
      // A second conflict (the new branch appeared in between) replaced `pending` with a fresh question.
      if (result) close()
    }).finally(() => setBusy(false))
  }
  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open && !busy) close() }}>
      <AlertDialogContent data-testid="sandbox-bring-back-conflict">
        <AlertDialogTitle>{text?.title}</AlertDialogTitle>
        <AlertDialogDescription>
          {text?.detail} Bring the sandbox’s work back to <span className="font-mono text-fg">{pending?.conflict.suggestion}</span> instead? {pending?.conflict.branch} stays as it is.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button size="sm" onClick={confirm} disabled={busy} data-testid="sandbox-bring-back-new-branch">
            Bring back to {pending?.conflict.suggestion}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
