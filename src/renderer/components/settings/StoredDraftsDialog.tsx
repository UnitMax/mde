import { useEffect, useState } from 'react'
import type { StoredDraftSize } from '@shared/stored-data'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { formatFileSize } from '@/lib/file-viewer'
import { shortAge } from '@/lib/inbox'
import { draftTitle } from '@/lib/inbox-drafts'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useWorkspace } from '@/store/workspace'

const threadId = (draft: StoredDraftSize): string | null => draft.key.startsWith('thread:') ? draft.key.slice('thread:'.length) : null
const draftId = (draft: StoredDraftSize): string => draft.key.slice('draft:'.length)

/** The unsent messages with the room they take, the largest first, to open or delete. Nothing is deleted by itself. */
export function StoredDraftsDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const threads = useWorkspace((state) => state.inboxThreads)
  const [drafts, setDrafts] = useState<StoredDraftSize[] | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    try {
      const list = await window.api.storedData.drafts()
      setDrafts(list)
      setChosen((before) => new Set(list.filter((draft) => before.has(draft.key)).map((draft) => draft.key)))
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not read the unsent messages.'))
    }
  }
  useEffect(() => { void load() }, [])

  const picked = drafts?.filter((draft) => chosen.has(draft.key)) ?? []
  const toggle = (key: string): void => {
    setAsking(false)
    setChosen((before) => {
      const next = new Set(before)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const open = (draft: StoredDraftSize): void => {
    const thread = threadId(draft)
    onClose()
    useWorkspace.getState().closeSettings()
    if (thread) useWorkspace.getState().selectInboxThread(thread)
    else void useInboxDrafts.getState().open({ id: draftId(draft) })
  }

  const remove = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      for (const draft of picked) {
        const thread = threadId(draft)
        if (thread) await useInboxChat.getState().clearDraft(thread)
        else await useInboxDrafts.getState().remove(draftId(draft))
      }
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not delete the message.'))
    }
    void useInboxDrafts.getState().load()
    await load()
    setAsking(false)
    setBusy(false)
  }

  const about = (draft: StoredDraftSize): string => {
    const thread = threads.find((item) => item.id === threadId(draft))
    const folderId = draft.folderId ?? thread?.folderId
    return [
      folders.find((folder) => folder.id === folderId)?.name,
      thread ? `in “${thread.customTitle ?? thread.title}”` : 'new thread',
      draft.files ? `${draft.files} ${draft.files === 1 ? 'file' : 'files'}` : undefined,
      draft.updatedAt ? shortAge(draft.updatedAt) : undefined,
    ].filter(Boolean).join(' · ')
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="flex max-h-[min(36rem,var(--dialog-room))] max-w-[38rem] flex-col p-0" data-testid="stored-drafts-dialog">
        <div className="px-5 pb-3 pt-5">
          <DialogTitle>Unsent messages</DialogTitle>
          <DialogDescription className="mt-1">The largest first. MDE keeps them until you send or delete them.</DialogDescription>
        </div>
        <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto border-y border-line px-5">
          {drafts?.length === 0 && <li className="py-4 text-xs text-fg-muted">There are none.</li>}
          {drafts?.map((draft) => {
            const title = draftTitle({ preview: draft.preview, attachments: draft.files, attachmentName: draft.attachmentName })
            return (
              <li key={draft.key} className="flex items-center gap-3 py-2.5" data-testid="stored-draft">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input type="checkbox" checked={chosen.has(draft.key)} disabled={busy} onChange={() => toggle(draft.key)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-fg">{title}</span>
                    <span className="block truncate text-[12px] text-fg-muted">{about(draft)}</span>
                  </span>
                  <span className="shrink-0 text-[12px] tabular-nums text-fg">{formatFileSize(draft.bytes)}</span>
                </label>
                <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={`Open “${title}”`} onClick={() => open(draft)}>Open</Button>
              </li>
            )
          })}
        </ul>
        <div className="flex items-center gap-2 px-5 py-4">
          <p className="min-w-0 flex-1 text-xs text-fg-muted" role={error ? 'alert' : 'status'}>
            {error ? <span className="text-danger">{error}</span>
              : asking ? <span className="text-fg">This deletes the text and the copies of the files, and cannot be undone.</span>
                : picked.length > 0 ? `${picked.length} selected, ${formatFileSize(picked.reduce((sum, draft) => sum + draft.bytes, 0))}` : ''}
          </p>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => asking ? setAsking(false) : onClose()}>{asking ? 'Cancel' : 'Close'}</Button>
          <Button
            type="button"
            size="sm"
            variant="danger"
            data-testid="stored-drafts-delete"
            disabled={busy || picked.length === 0}
            onClick={() => asking ? void remove() : setAsking(true)}
          >
            {busy ? 'Deleting…' : asking ? 'Delete permanently' : picked.length > 1 ? `Delete ${picked.length} messages…` : 'Delete…'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
