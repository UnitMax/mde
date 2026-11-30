import { create } from 'zustand'
import type { ChatDraftChoice, ChatDraftSummary } from '@shared/types'
import { newDraftId } from '@/lib/inbox-drafts'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

/**
 * The draft the new-thread page edits. `opened` when it was taken from the list, and so stays in it;
 * `choice` is then how it was left (the agent, the model, a worktree), which the page brings back.
 */
export interface PageDraft {
  id: string
  opened: boolean
  /** The folder the draft was written for, which its worktree choice belongs to. */
  folderId?: string
  choice?: ChatDraftChoice
  /** An existing sandbox of `folderId` to start the thread in, when the page was opened from the sandbox overview. */
  sandbox?: string
}

interface InboxDraftsStore {
  /** The new threads that were started and not sent, newest change first. */
  drafts: ChatDraftSummary[]
  /** The threads in the Inbox with an unsent message in their box. */
  threadDrafts: string[]
  page: PageDraft
  /** Reads the list from the main process; one that was asked for earlier but answers later is dropped. */
  load: () => Promise<void>
  /** Opens a draft on the new-thread page to carry on with it. */
  open: (draft: ChatDraftSummary) => void
  /** The new-thread page was left: what was typed on it is a draft now, and the next visit starts blank. */
  leave: () => void
  /**
   * New thread was chosen while its page is open, or Save as draft: what is typed there is set aside
   * and the page starts blank. False when there was nothing to set aside, and the page is as it was.
   */
  startFresh: () => Promise<boolean>
  /** Opens the new-thread page on a project with one of its sandboxes chosen, setting aside what was typed. */
  openInSandbox: (folderId: string, sandboxId: string) => Promise<void>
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
      if (turn === loads && Array.isArray(list?.drafts)) set({ drafts: list.drafts, threadDrafts: Array.isArray(list.threads) ? list.threads : [] })
    } catch {
      // The list on screen stays; the next change reads it again.
    }
  },

  open: (draft) => {
    const chat = useInboxChat.getState()
    // Back in the folder it was written for, unless that is gone; the page then names the one it shows.
    if (chat.folders.some((folder) => folder.id === draft.folderId)) chat.setComposer({ folderId: draft.folderId })
    set({ page: { id: draft.id, opened: true, folderId: draft.folderId, ...(draft.choice ? { choice: draft.choice } : {}) } })
    useWorkspace.getState().selectInboxThread(null)
    // The page that was open may have held something typed a moment ago.
    void get().load()
  },

  leave: () => {
    set({ page: fresh() })
    void get().load()
  },

  openInSandbox: async (folderId, sandboxId) => {
    await get().startFresh()
    useInboxChat.getState().setComposer({ folderId })
    set({ page: { ...get().page, folderId, sandbox: sandboxId } })
    useWorkspace.getState().selectInboxThread(null)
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
