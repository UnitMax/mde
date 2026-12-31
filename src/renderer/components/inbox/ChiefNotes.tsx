import { useState } from 'react'
import { NotebookPen } from 'lucide-react'
import { CHIEF_NOTES_LIMIT } from '@shared/chief'
import type { InboxThread } from '@shared/types'
import { useChipClass } from '@/components/inbox/composer-toolbar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useInboxDialogs } from '@/store/inbox-dialogs'
import { useWorkspace } from '@/store/workspace'

/** Opens what the chief of staff keeps in mind, under its message box. */
export function ChiefNotesChip(): JSX.Element {
  const chip = useChipClass()
  return (
    <button type="button" data-testid="chief-notes" className={cn(chip, 'shrink-0 gap-1 px-1.5')} title="What it keeps in mind. You can read and change it" onClick={() => useInboxDialogs.getState().setChiefNotes(true)}>
      <NotebookPen aria-hidden className="h-[round(0.875rem,var(--device-pixel,1px))] w-[round(0.875rem,var(--device-pixel,1px))]" />
      Notes
    </button>
  )
}

export function ChiefNotesDialog({ chief, onClose }: { chief: InboxThread; onClose: () => void }): JSX.Element {
  const current = chief.chiefNotes ?? ''
  /** What the page showed when the person began to type; until then it follows the chief. */
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const text = draft?.text ?? current
  const changed = draft !== null && draft.text !== draft.base
  const moved = changed && draft.base !== current
  const save = async (): Promise<void> => {
    if (!changed) return onClose()
    setSaving(true)
    setError(null)
    try {
      const thread = await window.api.chat.saveChiefNotes({ notes: draft.text, base: current })
      if (thread) useWorkspace.getState().upsertInboxThread(thread)
      onClose()
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not save the notes.'))
      setSaving(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      {/* Typed text is not lost to a click beside the page. */}
      <DialogContent className="max-w-xl" data-testid="chief-notes-dialog" onInteractOutside={(event) => { if (changed) event.preventDefault() }}>
        <DialogTitle>Notes of the chief of staff</DialogTitle>
        <DialogDescription>
          What it keeps in mind, one line each. Its conversation is shortened over time, but these stay. It adds what you tell it to remember.
        </DialogDescription>
        <textarea
          autoFocus
          data-testid="chief-notes-text"
          aria-label="Notes"
          placeholder={'- The skateboard game matters most this week\n- Start threads in worktrees'}
          className="mt-3 block max-h-[50vh] min-h-48 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2.5 text-[13px] leading-[20px] text-fg outline-none [field-sizing:content] placeholder:text-fg-subtle focus-visible:border-accent"
          value={text}
          maxLength={CHIEF_NOTES_LIMIT}
          disabled={saving}
          onChange={(event) => setDraft({ base: draft?.base ?? current, text: event.target.value })}
        />
        {moved && (
          <div role="status" data-testid="chief-notes-moved" className="mt-2 rounded-lg border border-line bg-panel px-3 py-2 text-[12.5px] text-fg-muted">
            <p>The chief of staff changed its notes while you were typing. Saving replaces them. They now say:</p>
            <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap text-fg">{current || '(nothing)'}</p>
          </div>
        )}
        {error && <p role="alert" data-testid="chief-notes-error" className="mt-2 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button size="sm" data-testid="chief-notes-save" disabled={saving || !changed} onClick={() => void save()}>{moved ? 'Replace' : 'Save'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
