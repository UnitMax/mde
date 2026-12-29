import { create } from 'zustand'
import type { ChatDraftChoice, ChatDraftSummary } from '@shared/types'
import { newDraftId } from '@/lib/inbox-drafts'
import { notifyActionError } from '@/lib/toasts'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

/**
 * The draft the new-thread page edits. `opened` when it was taken from the list, and so stays in it;
 * `choice` is then how it was left, including a worktree or sandbox, which the page brings back.
 */
export interface PageDraft {
  id: string
  opened: boolean
  /** The folder the draft was written for, which its worktree choice belongs to. */
  folderId?: string
  choice?: ChatDraftChoice
}

interface InboxDraftsStore {
  /** The new threads that were started and not sent, newest change first. */
  drafts: ChatDraftSummary[]
  /** The threads in the Inbox with an unsent message in their box. */
  threadDrafts: string[]
  page: PageDraft
  /** Reads the list from the main process; one that was asked for earlier but answers later is dropped. */
  load: () => Promise<ChatDraftSummary[] | undefined>
  /** Opens a draft on the new-thread page to carry on with it. */
  open: (draft: Pick<ChatDraftSummary, 'id'>) => void
  /** The new-thread page was left: what was typed on it is a draft now, and the next visit starts blank. */
  leave: () => void
  /**
   * New thread was chosen while its page is open, or Save as draft: what is typed there is set aside
   * and the page starts blank. False when there was nothing to set aside, and the page is as it was.
   */
  startFresh: () => Promise<boolean>
  /** Opens the new-thread page on a project with one of its sandboxes chosen, setting aside what was typed. */
  openInSandbox: (folderId: string, sandboxId: string) => Promise<void>
  /** Opens the new-thread page on a project with a new worktree cut from `base` chosen, setting aside what was typed. */
  openInWorktree: (folderId: string, base: string) => Promise<void>
  /** Opens the new-thread page on a project with `text` in its box, setting aside what was typed; the ID of its draft. */
  openWithText: (folderId: string, text: string) => Promise<string>
  /** Deletes a draft and the files saved with it. A refusal leaves it where it is. */
  remove: (id: string) => Promise<void>
}

const fresh = (): PageDraft => ({ id: newDraftId(), opened: false })
let loads = 0

export const useInboxDrafts = create<InboxDraftsStore>((set, get) => ({
  drafts: [],
  threadDrafts: [],
  page: fresh(),

  load: async () => {
    const turn = ++loads
    try {
      const list = await window.api.chat.drafts()
      if (turn === loads && Array.isArray(list?.drafts)) {
        set({ drafts: list.drafts, threadDrafts: Array.isArray(list.threads) ? list.threads : [] })
        return list.drafts
      }
    } catch {
      // The list on screen stays; the next change reads it again.
    }
  },

  open: async (row) => {
    // The sidebar may still show an earlier host choice. Read the stored destination before
    // mounting the composer, whose first load can otherwise overwrite it.
    const page = get().page
    if (page.id === row.id) return
    const reading = get().load()
    const turn = loads
    const draft = (await reading)?.find((item) => item.id === row.id)
    if (turn !== loads || page !== get().page) return
    if (!draft) {
      notifyActionError({ label: 'Inbox', title: 'Could not reopen the draft. Check that it is still available and try again.' })
      return
    }
    const chat = useInboxChat.getState()
    // Back in the folder it was written for, unless that is gone; the page then names the one it shows.
    if (chat.folders.some((folder) => folder.id === draft.folderId)) chat.setComposer({ folderId: draft.folderId })
    set({ page: { id: draft.id, opened: true, folderId: draft.folderId, ...(draft.choice ? { choice: draft.choice } : {}) } })
    useWorkspace.getState().selectInboxThread(null)
  },

  leave: () => {
    set({ page: fresh() })
    void get().load()
  },

  openInSandbox: async (folderId, sandboxId) => {
    useInboxChat.getState().setComposer({ folderId })
    // A blank page can already have a host selection. Always give the sandbox its own page.
    set({ page: { ...fresh(), folderId, choice: { sandbox: { existing: sandboxId } } } })
    useWorkspace.getState().selectInboxThread(null)
    await get().load()
  },

  openInWorktree: async (folderId, base) => {
    useInboxChat.getState().setComposer({ folderId })
    set({ page: { ...fresh(), folderId, choice: { worktree: { base } } } })
    useWorkspace.getState().selectInboxThread(null)
    await get().load()
  },

  openWithText: async (folderId, text) => {
    const page: PageDraft = { ...fresh(), folderId }
    // Saved before the page opens, whose box reads its draft as it appears.
    await window.api.chat.draft({ key: `draft:${page.id}`, action: 'text', text, folderId })
    useInboxChat.getState().setComposer({ folderId })
    set({ page })
    useWorkspace.getState().selectInboxThread(null)
    await get().load()
    return page.id
  },

  startFresh: async () => {
    const { page } = get()
    await get().load()
    // A blank page that was never taken from the list has nothing to set aside.
    if (!page.opened && !get().drafts.some((draft) => draft.id === page.id)) return false
    if (get().page.id !== page.id) return false
    set({ page: fresh() })
    return true
  },

  remove: async (id) => {
    await window.api.chat.draft({ key: `draft:${id}`, action: 'clear' })
    if (get().page.id === id) set({ page: fresh() })
    await get().load()
  },
}))
