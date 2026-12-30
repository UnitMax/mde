import { create } from 'zustand'
import {
  clampInboxSidebarWidth,
  clampInboxThreadListWidth,
  getInboxCommandNames,
  getInboxExpandFileChanges,
  getInboxFullFilePaths,
  getInboxGroupSteps,
  getInboxDraftsCollapsed,
  getInboxDeleteConversation,
  getInboxNextSuggestion,
  getInboxProjectFilter,
  getInboxPinnedViews,
  getInboxThreadListHidden,
  getInboxThreadListWidth,
  getInboxToolTurns,
  getInboxSidebarWidth,
  getInboxSnoozedOpen,
  getInboxOlderOpen,
  getInboxPreviews,
  getInboxWorkingGroup,
  getInboxTurnChanges,
  getInboxStepTransition,
  getInboxWorkStyle,
  saveInboxCommandNames,
  saveInboxExpandFileChanges,
  saveInboxFullFilePaths,
  saveInboxGroupSteps,
  saveInboxDraftsCollapsed,
  saveInboxDeleteConversation,
  saveInboxNextSuggestion,
  saveInboxProjectFilter,
  saveInboxPinnedViews,
  saveInboxThreadListHidden,
  saveInboxThreadListWidth,
  saveInboxToolTurns,
  saveInboxSidebarWidth,
  saveInboxSnoozedOpen,
  saveInboxOlderOpen,
  saveInboxPreviews,
  saveInboxWorkingGroup,
  saveInboxTurnChanges,
  saveInboxStepTransition,
  saveInboxWorkStyle,
  type InboxPinnableView,
  type InboxStepTransition,
  type InboxWorkStyle,
} from '@/lib/inbox-settings'

export type { InboxPinnableView } from '@/lib/inbox-settings'

interface Store {
  /**
   * The thread list's roomy rows (all but those under Older) show the start of the thread's last reply (a
   * preference, off by default).
   */
  previews: boolean
  setPreviews: (on: boolean) => void
  /** The thread list has the threads at work in a group of their own (a preference, on by default). */
  workingGroup: boolean
  setWorkingGroup: (on: boolean) => void
  /**
   * The thoughts and tool calls between the agent's words are grouped into one line each; off, each is a row of its own
   * (a preference, on by default).
   */
  groupSteps: boolean
  setGroupSteps: (on: boolean) => void
  /** While steps are not grouped, file writes and edits start with their diffs open (a preference, off by default). */
  expandFileChanges: boolean
  setExpandFileChanges: (on: boolean) => void
  /** A file a reply names shows its folders too, not its name alone (a preference, off by default). */
  fullFilePaths: boolean
  setFullFilePaths: (on: boolean) => void
  /** How running work is shown in a conversation (a preference, the M that light runs through by default). */
  workStyle: InboxWorkStyle
  setWorkStyle: (look: InboxWorkStyle) => void
  /** How a line of activity goes from one step to the next (a preference, a wave through it by default). */
  stepTransition: InboxStepTransition
  setStepTransition: (transition: InboxStepTransition) => void
  /**
   * A panel at the end of each turn lists the files the turn changed, with its diffs a click away
   * (a preference, on by default).
   */
  turnChanges: boolean
  setTurnChanges: (on: boolean) => void
  /** A folded line of steps names the commands it ran after its summary (a preference, on by default). */
  commandNames: boolean
  setCommandNames: (on: boolean) => void
  /**
   * After a turn, the thread's model guesses the next message and the message box shows it as ghost text that Tab
   * takes (a preference, on by default). Each guess is one more call to the model.
   */
  nextSuggestion: boolean
  setNextSuggestion: (on: boolean) => void
  /** Whether the box that deletes a thread's OpenCode conversation too starts ticked. */
  deleteConversation: boolean
  setDeleteConversation: (on: boolean) => void
  /**
   * The project the thread list and the drafts are narrowed to: its folder ID, or null for
   * all of them. Kept between runs. An ID with no project behind it (removed since) narrows nothing.
   */
  projectFilter: string | null
  setProjectFilter: (projectId: string | null) => void
  /** The Drafts section is folded up, leaving only its header. */
  draftsCollapsed: boolean
  setDraftsCollapsed: (collapsed: boolean) => void
  /** The Snoozed section is open; it starts folded up to its header. */
  snoozedOpen: boolean
  setSnoozedOpen: (open: boolean) => void
  /** The thread list's Older group is open; it starts folded up to its heading. */
  olderOpen: boolean
  setOlderOpen: (open: boolean) => void
  /** How wide the right-hand sidebar (files, changes, terminal) is, in pixels. */
  sidebarWidth: number
  /** Dragging sets the width without keeping it; `keep` is for the last step, so storage is written once. */
  setSidebarWidth: (width: number, keep?: boolean) => void
  /**
   * The views pinned into the right-hand sidebar, each with its icon there. A view that is not pinned opens as a peek
   * card from its count in the thread header instead. Kept between runs.
   */
  pinned: InboxPinnableView[]
  setPinned: (view: InboxPinnableView, on: boolean) => void
  /** The left-hand sidebar with the thread list is hidden (from the button left of the conversation's title). Kept between runs. */
  threadListHidden: boolean
  setThreadListHidden: (hidden: boolean) => void
  /** How wide the left-hand thread list is, in pixels. Kept between runs. */
  threadListWidth: number
  /** Dragging sets the width without keeping it; `keep` is for the last step, so storage is written once. */
  setThreadListWidth: (width: number, keep?: boolean) => void
  /** The Tools tab shows a header for each message of the person's above the calls answering it (a preference, off by default). */
  toolTurns: boolean
  setToolTurns: (on: boolean) => void
  /** The peek card open under the thread header's counts, or null. Not kept between runs. */
  peek: InboxPinnableView | null
  setPeek: (peek: InboxPinnableView | null) => void
}

/** How the Inbox sidebar is laid out, as the user last left it. */
export const useInboxView = create<Store>((set) => ({
  previews: getInboxPreviews(),
  setPreviews: (on) => {
    saveInboxPreviews(on)
    set({ previews: on })
  },
  workingGroup: getInboxWorkingGroup(),
  setWorkingGroup: (on) => {
    saveInboxWorkingGroup(on)
    set({ workingGroup: on })
  },
  nextSuggestion: getInboxNextSuggestion(),
  setNextSuggestion: (on) => {
    saveInboxNextSuggestion(on)
    set({ nextSuggestion: on })
  },
  deleteConversation: getInboxDeleteConversation(),
  setDeleteConversation: (on) => {
    saveInboxDeleteConversation(on)
    set({ deleteConversation: on })
  },
  projectFilter: getInboxProjectFilter(),
  setProjectFilter: (projectId) => {
    saveInboxProjectFilter(projectId)
    set({ projectFilter: projectId })
  },
  groupSteps: getInboxGroupSteps(),
  setGroupSteps: (on) => {
    saveInboxGroupSteps(on)
    set({ groupSteps: on })
  },
  fullFilePaths: getInboxFullFilePaths(),
  setFullFilePaths: (on) => {
    saveInboxFullFilePaths(on)
    set({ fullFilePaths: on })
  },
  workStyle: getInboxWorkStyle(),
  setWorkStyle: (look) => {
    saveInboxWorkStyle(look)
    set({ workStyle: look })
  },
  stepTransition: getInboxStepTransition(),
  setStepTransition: (transition) => {
    saveInboxStepTransition(transition)
    set({ stepTransition: transition })
  },
  expandFileChanges: getInboxExpandFileChanges(),
  setExpandFileChanges: (on) => {
    saveInboxExpandFileChanges(on)
    set({ expandFileChanges: on })
  },
  turnChanges: getInboxTurnChanges(),
  setTurnChanges: (on) => {
    saveInboxTurnChanges(on)
    set({ turnChanges: on })
  },
  commandNames: getInboxCommandNames(),
  setCommandNames: (on) => {
    saveInboxCommandNames(on)
    set({ commandNames: on })
  },
  draftsCollapsed: getInboxDraftsCollapsed(),
  setDraftsCollapsed: (collapsed) => {
    saveInboxDraftsCollapsed(collapsed)
    set({ draftsCollapsed: collapsed })
  },
  snoozedOpen: getInboxSnoozedOpen(),
  olderOpen: getInboxOlderOpen(),
  setSnoozedOpen: (open) => {
    saveInboxSnoozedOpen(open)
    set({ snoozedOpen: open })
  },
  setOlderOpen: (open) => {
    saveInboxOlderOpen(open)
    set({ olderOpen: open })
  },
  sidebarWidth: getInboxSidebarWidth(),
  setSidebarWidth: (width, keep = true) => {
    const next = clampInboxSidebarWidth(width)
    if (keep) saveInboxSidebarWidth(next)
    set({ sidebarWidth: next })
  },
  pinned: getInboxPinnedViews(),
  setPinned: (view, on) => set((state) => {
    if (state.pinned.includes(view) === on) return state
    const pinned = on ? [...state.pinned, view] : state.pinned.filter((item) => item !== view)
    saveInboxPinnedViews(pinned)
    // A view pinned is in the sidebar now, so its peek closes.
    return { pinned, peek: state.peek === view ? null : state.peek }
  }),
  threadListHidden: getInboxThreadListHidden(),
  setThreadListHidden: (hidden) => {
    saveInboxThreadListHidden(hidden)
    set({ threadListHidden: hidden })
  },
  threadListWidth: getInboxThreadListWidth(),
  setThreadListWidth: (width, keep = true) => {
    const next = clampInboxThreadListWidth(width)
    if (keep) saveInboxThreadListWidth(next)
    set({ threadListWidth: next })
  },
  toolTurns: getInboxToolTurns(),
  setToolTurns: (on) => {
    saveInboxToolTurns(on)
    set({ toolTurns: on })
  },
  peek: null,
  setPeek: (peek) => set({ peek }),
}))
