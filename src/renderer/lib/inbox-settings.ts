import { isTerminalLayoutTree } from '@shared/terminal-layouts'
import type { TerminalLayoutNode } from '@shared/types'

export const INBOX_SIDEBAR_CHANGES_STORAGE_KEY = 'mde.inbox-sidebar-changes'
export const INBOX_DRAFTS_COLLAPSED_STORAGE_KEY = 'mde.inbox-drafts-collapsed'
export const INBOX_SNOOZED_OPEN_STORAGE_KEY = 'mde.inbox-snoozed-open'
export const INBOX_PREVIEWS_STORAGE_KEY = 'mde.inbox-previews'
export const INBOX_COMPACT_CHAT_STORAGE_KEY = 'mde.inbox-compact-chat'
export const INBOX_TURN_CHANGES_STORAGE_KEY = 'mde.inbox-turn-changes'
export const INBOX_PINNED_VIEWS_STORAGE_KEY = 'mde.inbox-pinned-views'
export const INBOX_THREAD_LIST_HIDDEN_STORAGE_KEY = 'mde.inbox-thread-list-hidden'
export const INBOX_TOOL_TURNS_STORAGE_KEY = 'mde.inbox-tool-turns'
export const INBOX_COMMAND_NAMES_STORAGE_KEY = 'mde.inbox-command-names'
/** Where the Compact with text layout was kept; read once to carry it over to Every step with grouped steps. */
export const INBOX_COMPACT_TEXT_STORAGE_KEY = 'mde.inbox-compact-text'
export const INBOX_GROUP_STEPS_STORAGE_KEY = 'mde.inbox-group-steps'
export const INBOX_EXPAND_FILE_CHANGES_STORAGE_KEY = 'mde.inbox-expand-file-changes'
export const INBOX_WORK_STYLE_STORAGE_KEY = 'mde.inbox-work-style'
export const INBOX_STEP_TRANSITION_STORAGE_KEY = 'mde.inbox-step-transition'
export const INBOX_FULL_FILE_PATHS_STORAGE_KEY = 'mde.inbox-full-file-paths'
/** The folded lines (Compact, and Every step with grouped steps) draw subagents as their cards instead of folding them into the lines. */
export const INBOX_COMPACT_SUBAGENTS_STORAGE_KEY = 'mde.inbox-compact-subagents'
export const INBOX_NEXT_SUGGESTION_STORAGE_KEY = 'mde.inbox-next-suggestion'
export const INBOX_PROJECT_FILTER_STORAGE_KEY = 'mde.inbox-project-filter'
export const INBOX_SIDEBAR_WIDTH_STORAGE_KEY = 'mde.inbox-sidebar-width'
export const INBOX_THREAD_LIST_WIDTH_STORAGE_KEY = 'mde.inbox-thread-list-width'
export const INBOX_BESIDE_FILE_SHARE_STORAGE_KEY = 'mde.inbox-beside-file-share'
export const INBOX_TERMINAL_LAYOUT_STORAGE_KEY = 'mde.inbox-terminal-layout'
export const INBOX_TERMINAL_DISTRO_STORAGE_KEY = 'mde.inbox-terminal-distro'
export const INBOX_TERMINAL_PLACE_STORAGE_KEY = 'mde.inbox-terminal-place'

/** No saved choice follows the Windows default distribution. */
export function getInboxTerminalDistro(): string | null {
  try {
    return localStorage.getItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY) || null
  } catch {
    return null
  }
}

export function saveInboxTerminalDistro(distro: string | null): void {
  try {
    if (distro === null) localStorage.removeItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY)
    else localStorage.setItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY, distro)
  } catch {
    // A restricted storage environment keeps the choice for this session only.
  }
}

/** The right-hand sidebar is this wide until it is dragged, and never narrower. */
export const INBOX_SIDEBAR_DEFAULT_WIDTH = 260
export const INBOX_SIDEBAR_MIN_WIDTH = 260
export const INBOX_SIDEBAR_MAX_WIDTH = 1200
/** The left-hand thread list is this wide until it is dragged. */
export const INBOX_THREAD_LIST_DEFAULT_WIDTH = 260
export const INBOX_THREAD_LIST_MIN_WIDTH = 220
export const INBOX_THREAD_LIST_MAX_WIDTH = 640
/** However wide the sidebar was set, it leaves the conversation beside it at least this much of the window. */
export const INBOX_CONVERSATION_MIN_WIDTH = 480

/** `on` when it was turned on; off for anything else and when storage cannot be read. */
function readSwitch(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'on'
  } catch {
    return false
  }
}

/** `off` when it was turned off; on for anything else, and when storage cannot be read. */
function readSwitchOnByDefault(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off'
  } catch {
    return true
  }
}

function writeSwitch(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? 'on' : 'off')
  } catch {
    // A restricted storage environment keeps the choice for this session only.
  }
}

/** Whether each thread in the Inbox list shows its Git changes. Off unless it was turned on, and off when unreadable. */
export function getInboxSidebarChanges(): boolean {
  return readSwitch(INBOX_SIDEBAR_CHANGES_STORAGE_KEY)
}

export function saveInboxSidebarChanges(on: boolean): void {
  writeSwitch(INBOX_SIDEBAR_CHANGES_STORAGE_KEY, on)
}

/**
 * Whether each row of the thread list has a second line with the start of the thread's last reply, which tells apart
 * threads with the same title. Off unless turned on.
 */
export function getInboxPreviews(): boolean {
  return readSwitch(INBOX_PREVIEWS_STORAGE_KEY)
}

export function saveInboxPreviews(on: boolean): void {
  writeSwitch(INBOX_PREVIEWS_STORAGE_KEY, on)
}

/**
 * Whether chat conversations use the Compact layout rather than Every step. On unless turned off.
 *
 * The layout Compact with text is gone; it was Every step with its steps grouped in all but name, and a choice of it
 * is carried over to that, once.
 */
export function getInboxCompactChat(): boolean {
  try {
    if (localStorage.getItem(INBOX_COMPACT_TEXT_STORAGE_KEY) !== null) {
      const withText = readSwitch(INBOX_COMPACT_TEXT_STORAGE_KEY) && readSwitchOnByDefault(INBOX_COMPACT_CHAT_STORAGE_KEY)
      localStorage.removeItem(INBOX_COMPACT_TEXT_STORAGE_KEY)
      if (withText) {
        writeSwitch(INBOX_COMPACT_CHAT_STORAGE_KEY, false)
        writeSwitch(INBOX_GROUP_STEPS_STORAGE_KEY, true)
      }
    }
  } catch {
    // A restricted storage environment has nothing to carry over.
  }
  return readSwitchOnByDefault(INBOX_COMPACT_CHAT_STORAGE_KEY)
}

export function saveInboxCompactChat(on: boolean): void {
  writeSwitch(INBOX_COMPACT_CHAT_STORAGE_KEY, on)
}

/** Whether compact mode sums up each turn's file changes in a panel at its end. On unless turned off. */
export function getInboxTurnChanges(): boolean {
  return readSwitchOnByDefault(INBOX_TURN_CHANGES_STORAGE_KEY)
}

export function saveInboxTurnChanges(on: boolean): void {
  writeSwitch(INBOX_TURN_CHANGES_STORAGE_KEY, on)
}

/** Whether a folded line of steps names the commands it ran ("Ran 2 commands · echo, curl"). On unless turned off. */
export function getInboxCommandNames(): boolean {
  return readSwitchOnByDefault(INBOX_COMMAND_NAMES_STORAGE_KEY)
}

export function saveInboxCommandNames(on: boolean): void {
  writeSwitch(INBOX_COMMAND_NAMES_STORAGE_KEY, on)
}

/**
 * Whether the Every step layout groups the thoughts and tool calls between the agent's words into one line each. Off
 * unless turned on. Read after `getInboxCompactChat`, which may carry Compact with text over to it.
 */
export function getInboxGroupSteps(): boolean {
  return readSwitch(INBOX_GROUP_STEPS_STORAGE_KEY)
}

export function saveInboxGroupSteps(on: boolean): void {
  writeSwitch(INBOX_GROUP_STEPS_STORAGE_KEY, on)
}

/** Whether the Every step layout shows file writes and edits with their diffs open. Off unless turned on. */
export function getInboxExpandFileChanges(): boolean {
  return readSwitch(INBOX_EXPAND_FILE_CHANGES_STORAGE_KEY)
}

export function saveInboxExpandFileChanges(on: boolean): void {
  writeSwitch(INBOX_EXPAND_FILE_CHANGES_STORAGE_KEY, on)
}

/** Whether a file a reply names shows the folders it was written with, rather than its name alone. Off unless turned on. */
export function getInboxFullFilePaths(): boolean {
  return readSwitch(INBOX_FULL_FILE_PATHS_STORAGE_KEY)
}

export function saveInboxFullFilePaths(on: boolean): void {
  writeSwitch(INBOX_FULL_FILE_PATHS_STORAGE_KEY, on)
}

/** The stored choice when it is one of `choices`, else the first of them: also when storage cannot be read. */
function readChoice<T extends string>(key: string, choices: readonly [T, ...T[]]): T {
  try {
    const stored = localStorage.getItem(key)
    return choices.find((choice) => choice === stored) ?? choices[0]
  } catch {
    return choices[0]
  }
}

function writeChoice(key: string, choice: string): void {
  try {
    localStorage.setItem(key, choice)
  } catch {
    // A restricted storage environment keeps the choice for this session only.
  }
}

/** How running work is shown: an M that light runs through, an M that turns into a sign for the work, or a grid of dots. */
export type InboxWorkStyle = 'stroke' | 'morph' | 'dots'

/** The M that light runs through unless another was chosen, and when the stored choice is unknown or unreadable. */
export function getInboxWorkStyle(): InboxWorkStyle {
  return readChoice(INBOX_WORK_STYLE_STORAGE_KEY, ['stroke', 'morph', 'dots'])
}

export function saveInboxWorkStyle(look: InboxWorkStyle): void {
  writeChoice(INBOX_WORK_STYLE_STORAGE_KEY, look)
}

/** How a line of activity goes from one step to the next: a wave through it, the changed word rolling up, or melting. */
export type InboxStepTransition = 'sweep' | 'roll' | 'dissolve'

/** The wave unless another was chosen. */
export function getInboxStepTransition(): InboxStepTransition {
  return readChoice(INBOX_STEP_TRANSITION_STORAGE_KEY, ['sweep', 'roll', 'dissolve'])
}

export function saveInboxStepTransition(transition: InboxStepTransition): void {
  writeChoice(INBOX_STEP_TRANSITION_STORAGE_KEY, transition)
}

export function getInboxCompactSubagents(): boolean {
  return readSwitch(INBOX_COMPACT_SUBAGENTS_STORAGE_KEY)
}

export function saveInboxCompactSubagents(on: boolean): void {
  writeSwitch(INBOX_COMPACT_SUBAGENTS_STORAGE_KEY, on)
}

/**
 * Whether a finished turn suggests the next message as ghost text in the message box. Off unless it was turned on:
 * each guess is a model call the person pays for.
 */
export function getInboxNextSuggestion(): boolean {
  return readSwitch(INBOX_NEXT_SUGGESTION_STORAGE_KEY)
}

export function saveInboxNextSuggestion(on: boolean): void {
  writeSwitch(INBOX_NEXT_SUGGESTION_STORAGE_KEY, on)
}

/** The project the thread list is narrowed to, as the user last left it: its folder ID, or none. */
export function getInboxProjectFilter(): string | null {
  try {
    return localStorage.getItem(INBOX_PROJECT_FILTER_STORAGE_KEY) || null
  } catch {
    return null
  }
}

export function saveInboxProjectFilter(projectId: string | null): void {
  try {
    if (projectId === null) localStorage.removeItem(INBOX_PROJECT_FILTER_STORAGE_KEY)
    else localStorage.setItem(INBOX_PROJECT_FILTER_STORAGE_KEY, projectId)
  } catch {
    // A restricted storage environment keeps the choice for this session only.
  }
}

/** Whether the Drafts section is folded up. Open unless it was folded, and open when unreadable. */
export function getInboxDraftsCollapsed(): boolean {
  return readSwitch(INBOX_DRAFTS_COLLAPSED_STORAGE_KEY)
}

export function saveInboxDraftsCollapsed(collapsed: boolean): void {
  writeSwitch(INBOX_DRAFTS_COLLAPSED_STORAGE_KEY, collapsed)
}

/** Whether the Snoozed section is open. Folded unless it was opened, and folded when unreadable. */
export function getInboxSnoozedOpen(): boolean {
  return readSwitch(INBOX_SNOOZED_OPEN_STORAGE_KEY)
}

export function saveInboxSnoozedOpen(open: boolean): void {
  writeSwitch(INBOX_SNOOZED_OPEN_STORAGE_KEY, open)
}

/** A width in pixels the sidebar can have, whatever was stored or dragged to. */
export function clampInboxSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return INBOX_SIDEBAR_DEFAULT_WIDTH
  return Math.round(Math.min(Math.max(width, INBOX_SIDEBAR_MIN_WIDTH), INBOX_SIDEBAR_MAX_WIDTH))
}

/** A width in pixels the thread list can have, whatever was stored or dragged to. */
export function clampInboxThreadListWidth(width: number): number {
  if (!Number.isFinite(width)) return INBOX_THREAD_LIST_DEFAULT_WIDTH
  return Math.round(Math.min(Math.max(width, INBOX_THREAD_LIST_MIN_WIDTH), INBOX_THREAD_LIST_MAX_WIDTH))
}

/** How wide the Inbox's thread list was left. The default when never set, and when unreadable. */
export function getInboxThreadListWidth(): number {
  try {
    const stored = localStorage.getItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY)
    return stored === null ? INBOX_THREAD_LIST_DEFAULT_WIDTH : clampInboxThreadListWidth(Number(stored))
  } catch {
    return INBOX_THREAD_LIST_DEFAULT_WIDTH
  }
}

export function saveInboxThreadListWidth(width: number): void {
  try {
    localStorage.setItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY, String(clampInboxThreadListWidth(width)))
  } catch {
    // A restricted storage environment keeps the width for this session only.
  }
}

/** What can be pinned into the right-hand sidebar instead of opening as a peek from the thread header's counts. */
export type InboxPinnableView = 'changes' | 'tools' | 'subagents' | 'images'
const PINNABLE: readonly InboxPinnableView[] = ['changes', 'tools', 'subagents', 'images']

/** The views pinned into the right-hand sidebar, in their order. None unless pinned, and none when unreadable. */
export function getInboxPinnedViews(): InboxPinnableView[] {
  try {
    const stored = localStorage.getItem(INBOX_PINNED_VIEWS_STORAGE_KEY)
    if (!stored) return []
    return PINNABLE.filter((view) => stored.split(',').includes(view))
  } catch {
    return []
  }
}

export function saveInboxPinnedViews(views: readonly InboxPinnableView[]): void {
  try {
    localStorage.setItem(INBOX_PINNED_VIEWS_STORAGE_KEY, views.join(','))
  } catch {
    // A restricted storage environment keeps the choice for this session only.
  }
}

/** Whether the Inbox's left-hand sidebar (the thread list) is hidden, giving the conversation its room. Shown unless hidden. */
export function getInboxThreadListHidden(): boolean {
  return readSwitch(INBOX_THREAD_LIST_HIDDEN_STORAGE_KEY)
}

export function saveInboxThreadListHidden(hidden: boolean): void {
  writeSwitch(INBOX_THREAD_LIST_HIDDEN_STORAGE_KEY, hidden)
}

/** Whether the Tools tab groups its calls under the messages they answered; off by default, a flat list. */
export function getInboxToolTurns(): boolean {
  return readSwitch(INBOX_TOOL_TURNS_STORAGE_KEY)
}

export function saveInboxToolTurns(on: boolean): void {
  writeSwitch(INBOX_TOOL_TURNS_STORAGE_KEY, on)
}

/** How wide the Inbox's right-hand sidebar was left. The default when never set, and when unreadable. */
export function getInboxSidebarWidth(): number {
  try {
    const stored = localStorage.getItem(INBOX_SIDEBAR_WIDTH_STORAGE_KEY)
    return stored === null ? INBOX_SIDEBAR_DEFAULT_WIDTH : clampInboxSidebarWidth(Number(stored))
  } catch {
    return INBOX_SIDEBAR_DEFAULT_WIDTH
  }
}

export function saveInboxSidebarWidth(width: number): void {
  try {
    localStorage.setItem(INBOX_SIDEBAR_WIDTH_STORAGE_KEY, String(clampInboxSidebarWidth(width)))
  } catch {
    // A restricted storage environment keeps the width for this session only.
  }
}

/** The share of the conversation area a file opened beside the conversation takes: half unless changed. */
export const INBOX_BESIDE_FILE_DEFAULT_SHARE = 0.5
export const INBOX_BESIDE_FILE_MIN_SHARE = 0.2
export const INBOX_BESIDE_FILE_MAX_SHARE = 0.8
/** Neither the conversation nor the file beside it gets narrower than this, whatever share was set. */
export const INBOX_BESIDE_MIN_WIDTH = 280

export function clampInboxBesideFileShare(share: number): number {
  if (!Number.isFinite(share)) return INBOX_BESIDE_FILE_DEFAULT_SHARE
  return Math.round(Math.min(Math.max(share, INBOX_BESIDE_FILE_MIN_SHARE), INBOX_BESIDE_FILE_MAX_SHARE) * 1000) / 1000
}

export function getInboxBesideFileShare(): number {
  try {
    const stored = localStorage.getItem(INBOX_BESIDE_FILE_SHARE_STORAGE_KEY)
    return stored === null ? INBOX_BESIDE_FILE_DEFAULT_SHARE : clampInboxBesideFileShare(Number(stored))
  } catch {
    return INBOX_BESIDE_FILE_DEFAULT_SHARE
  }
}

export function saveInboxBesideFileShare(share: number): void {
  try {
    localStorage.setItem(INBOX_BESIDE_FILE_SHARE_STORAGE_KEY, String(clampInboxBesideFileShare(share)))
  } catch {
    // A restricted storage environment keeps the share for this session only.
  }
}

/** Only pane identities, split directions and divider ratios are kept between runs. */
export interface StoredTerminalTab {
  id: string
  /** The name the person gave it; absent, the tab is named after its folder. */
  name?: string
  tree: TerminalLayoutNode
}

export interface StoredTerminalTabs {
  tabs: StoredTerminalTab[]
  activeTabId: string
}

/** More tabs than anyone keeps open; each has at least one shell. */
export const INBOX_TERMINAL_TAB_LIMIT = 20
export const INBOX_TERMINAL_TAB_NAME_LIMIT = 80

function parseTab(value: unknown): StoredTerminalTab | null {
  if (!value || typeof value !== 'object') return null
  const { id, name, tree } = value as Record<string, unknown>
  if (typeof id !== 'string' || !/^[A-Za-z0-9:_-]{1,100}$/.test(id) || !isTerminalLayoutTree(tree)) return null
  const named = typeof name === 'string' ? name.trim().slice(0, INBOX_TERMINAL_TAB_NAME_LIMIT) : ''
  return { id, ...(named ? { name: named } : {}), tree }
}

export function parseStoredTerminalTabs(raw: string | null): StoredTerminalTabs | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return null
    const { tabs: stored, activeTabId } = value as Record<string, unknown>
    if (!Array.isArray(stored) || stored.length === 0 || stored.length > INBOX_TERMINAL_TAB_LIMIT) return null
    const tabs = stored.map(parseTab)
    // Two tabs with one ID would share their shells.
    if (!tabs.every((tab) => tab !== null) || new Set(tabs.map((tab) => tab.id)).size !== tabs.length) return null
    return { tabs, activeTabId: tabs.find((tab) => tab.id === activeTabId)?.id ?? tabs[0]!.id }
  } catch {
    return null
  }
}

export function getInboxTerminalTabs(): StoredTerminalTabs | null {
  try {
    return parseStoredTerminalTabs(localStorage.getItem(INBOX_TERMINAL_LAYOUT_STORAGE_KEY))
  } catch {
    return null
  }
}

export function saveInboxTerminalTabs(value: StoredTerminalTabs): void {
  try {
    localStorage.setItem(INBOX_TERMINAL_LAYOUT_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // A restricted storage environment keeps the layout for this session only.
  }
}

/**
 * Where the terminal is in the Inbox: a view of the right-hand sidebar, a panel along the bottom of the conversation, or
 * dropping down over the window.
 */
export type InboxTerminalPlacement = 'sidebar' | 'bottom' | 'drop-down'

/** The bottom panel's height: never less than this, and never so tall the conversation above gets under its minimum. */
export const INBOX_BOTTOM_TERMINAL_MIN_HEIGHT = 120
export const INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT = 300
export const INBOX_CONVERSATION_MIN_HEIGHT = 200

/** Where the terminal is, and how the bottom panel was left. */
export interface StoredTerminalPlace {
  placement: InboxTerminalPlacement
  bottomHeight: number
  /** The bottom panel was put away when last left, so it starts hidden. */
  bottomHidden: boolean
}

export const DEFAULT_TERMINAL_PLACE: StoredTerminalPlace = {
  placement: 'sidebar',
  bottomHeight: INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT,
  bottomHidden: false,
}

const PLACEMENTS: readonly InboxTerminalPlacement[] = ['sidebar', 'bottom', 'drop-down']

export function getTerminalPlace(): StoredTerminalPlace {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(INBOX_TERMINAL_PLACE_STORAGE_KEY) ?? 'null')
    if (!value || typeof value !== 'object') return DEFAULT_TERMINAL_PLACE
    const { placement, bottomHeight, bottomHidden } = value as Record<string, unknown>
    return {
      placement: PLACEMENTS.find((item) => item === placement) ?? 'sidebar',
      bottomHeight: typeof bottomHeight === 'number' && Number.isFinite(bottomHeight)
        ? Math.max(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT, Math.round(bottomHeight))
        : INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT,
      bottomHidden: bottomHidden === true,
    }
  } catch {
    return DEFAULT_TERMINAL_PLACE
  }
}

export function saveTerminalPlace(value: StoredTerminalPlace): void {
  try {
    localStorage.setItem(INBOX_TERMINAL_PLACE_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // A restricted storage environment keeps the place for this session only.
  }
}
