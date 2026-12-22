import { terminalPaneIds } from '@shared/terminal-layouts'
import { create } from 'zustand'
import type { PtyExitInfo, Session } from '@shared/types'
import type { FilesListRequest } from '@shared/ipc'
import { MDE_MCP_TERMINAL_PANE_LIMIT, type AgentTerminalDecisionKind, type AgentTerminalOpenRequest } from '@shared/mde-mcp'
import { INBOX_TERMINAL_SESSION_ID, inboxTerminalSession } from '@shared/inbox-terminal'
import { sandboxPaneId } from '@shared/sandbox-terminal'
import { getInboxTerminalDistro, getInboxTerminalTabs, INBOX_TERMINAL_TAB_LIMIT, INBOX_TERMINAL_TAB_NAME_LIMIT, saveInboxTerminalDistro, saveInboxTerminalTabs } from '@/lib/inbox-settings'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notify, TOAST_URGENT_DURATION_MS } from '@/lib/toasts'
import { useInboxFloatingTerminal } from '@/store/inbox-floating-terminal'
import { useWorkspace } from '@/store/workspace'
import { getTerminalSettings } from '@/terminal/terminal-settings'
import { getTerminalPalette } from '@/theme/themes'
import { MAX_TERMINAL_COUNT } from '@shared/terminal-layouts'
import { disposeRuntimeTerminal } from '@/terminal/dispose'
import { disposeSession, getSession } from '@/terminal/sessions'
import { terminalBufferText } from '@/terminal/read-output'
import { directoryLeafName } from '@/lib/terminal-title'
import { TERMINAL_READ_CHAR_LIMIT, type TerminalReadAnswer, type TerminalReadRequest } from '@shared/terminal-references'
import { focusTerminalWhenReady } from '@/terminal/focus'
import {
  layoutReordered,
  layoutResized,
  layoutTitled
} from '@/terminal/layout-edits'
import {
  removeTerminalPane,
  terminalFocusTargetAfterRemoval,
  type SessionTerminalLayout,
  type TerminalPaneState,
  type TerminalSplitSide,
} from '@/terminal/layout'
import { splitRuntimePane, createRuntimeLayout, defaultSessionTab, randomPaneId, terminalIdForPane } from '@/terminal/tabs'

/** A tab of the Inbox terminal: panes of its own, on screen while the tab is the open one. */
export interface InboxTerminalTab {
  id: string
  /** The name the person gave it; absent, the tab is named after its folder (`inboxTerminalTabName`). */
  name?: string
  layout: SessionTerminalLayout
}

/** The tab there is when nothing was saved. */
export const FIRST_INBOX_TERMINAL_TAB_ID = defaultSessionTab(INBOX_TERMINAL_SESSION_ID).id

/**
 * What a tab is called: the name it was given, or else, as a pane is, its only pane's title or the folder its first
 * pane is in.
 */
export function inboxTerminalTabName(tab: InboxTerminalTab, directories: Readonly<Record<string, string | null | undefined>>): string {
  const first = tab.layout.panes[0]
  const title = tab.layout.panes.length === 1 ? first?.title?.trim() : undefined
  return tab.name || title || directoryLeafName(first ? directories[first.terminalId] : null) || 'Terminal'
}

function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function paneCount(tabs: readonly InboxTerminalTab[]): number {
  return tabs.reduce((count, tab) => count + tab.layout.panes.length, 0)
}

const holdsPane = (terminalId: string) => (tab: InboxTerminalTab): boolean =>
  tab.layout.panes.some((pane) => pane.terminalId === terminalId)

/** A tab with one new pane, whose key no pane had before (see `randomPaneId`). */
function freshTab(id: string): InboxTerminalTab {
  const paneId = randomPaneId([])
  return { id, layout: { tree: { type: 'pane', paneId }, panes: [{ terminalId: terminalIdForPane(INBOX_TERMINAL_SESSION_ID, id, paneId), paneId }] } }
}

const RESIZE_SAVE_DELAY_MS = 180

/**
 * A new pane of the Inbox terminal never takes the key of one that was closed: an agent given a closed pane to read
 * would otherwise read the new one, which nobody gave it.
 */
function splitInboxPane(
  { id, layout }: InboxTerminalTab,
  sourceTerminalId: string,
  side: TerminalSplitSide,
  newPaneId: (panes: readonly TerminalPaneState[]) => string = randomPaneId,
): SessionTerminalLayout | null {
  return splitRuntimePane(INBOX_TERMINAL_SESSION_ID, id, layout, sourceTerminalId, side, newPaneId)
}

/**
 * The tabs the user last left, with their dividers where they were, or one with a new pane. That pane gets a new key
 * too, as the one of a lost arrangement may be named by a pane given to an agent.
 */
function startingTabs(): { tabs: InboxTerminalTab[]; activeTabId: string } {
  const stored = getInboxTerminalTabs()
  if (stored) {
    return {
      activeTabId: stored.activeTabId,
      tabs: stored.tabs.map(({ id, name, tree }) => ({
        id,
        ...(name ? { name } : {}),
        layout: createRuntimeLayout(INBOX_TERMINAL_SESSION_ID, { id, name: '', layout: { tree, panes: terminalPaneIds(tree).map((paneId) => ({ id: paneId })) } }),
      })),
    }
  }
  const first = { tabs: [freshTab(FIRST_INBOX_TERMINAL_TAB_ID)], activeTabId: FIRST_INBOX_TERMINAL_TAB_ID }
  // Saved at once, so the pane keeps its key, and with it its refs and its folder, at the next start.
  saveTabs(first.tabs, first.activeTabId)
  return first
}

function saveTabs(tabs: readonly InboxTerminalTab[], activeTabId: string): void {
  saveInboxTerminalTabs({
    tabs: tabs.map(({ id, name, layout }) => ({ id, ...(name ? { name } : {}), tree: layout.tree })),
    activeTabId,
  })
}

interface Store {
  distro: string | null
  session: Session | null | undefined
  configuring: boolean
  error: string | null
  configureDistro: (distro: string | null) => Promise<boolean>
  /** The terminal's tabs, in order; there is always at least one. The shells run in the main process. */
  tabs: readonly InboxTerminalTab[]
  activeTabId: string
  /** The open tab's arrangement and panes: always the `layout` of the tab named by `activeTabId`. */
  layout: SessionTerminalLayout
  /**
   * Opens a new tab with one shell, in the home folder or, given one, in a thread's or project's folder, which must be
   * where the terminal runs.
   */
  newTab: (folder?: { root: FilesListRequest; where: Pick<Session, 'kind' | 'distro'> }) => Promise<void>
  /** Opens a tab and gives the pane last used in it the keyboard. */
  selectTab: (tabId: string) => void
  /** Ends a tab's shells. The last tab stays. */
  closeTab: (tabId: string) => void
  /** Names a tab, or, given nothing, lets it be named after its folder again. */
  renameTab: (tabId: string, name: string) => void
  /**
   * Shells have been started in this run: the terminal has been on screen, or an agent opened a pane. Until then the
   * arrangement is only remembered, with nothing running in it.
   */
  started: boolean
  markStarted: () => void
  splitPane: (terminalId: string, side: TerminalSplitSide) => void
  /**
   * Adds a pane whose shell starts in a folder of the Files tree, beside the pane last used. The folder must be
   * where the terminal runs (the same WSL distro, or the host); a folder elsewhere is refused with a reason.
   */
  openInFolder: (folder: FilesListRequest, where: Pick<Session, 'kind' | 'distro'>, side: TerminalSplitSide) => Promise<void>
  /**
   * A pane an agent asked for through the MDE MCP. Main starts its shell (in the background, so it runs while the
   * terminal is hidden); the pane never takes the keyboard and the terminal is not brought into view.
   */
  openForAgent: (request: AgentTerminalOpenRequest) => Promise<void>
  /**
   * Adds a pane whose shell runs inside a sandbox, beside the pane last used, and brings the terminal into view with
   * the keyboard in it. Main starts `docker exec` for it (see `@shared/sandbox-terminal`).
   */
  openSandbox: (sandboxId: string) => void
  /** Commands agents asked to run, waiting for the person's approval, by terminal ID. */
  agentCommands: Record<string, { command: string; from: string | null }>
  /** Answers a waiting command's approval bar. */
  decideAgentCommand: (terminalId: string, decision: AgentTerminalDecisionKind) => void
  /** Counts panes agents opened, so the hidden terminal's reminders can light up for each. */
  agentArrivals: number
  /** Brings the terminal into view, in the sidebar or floating, and gives a pane the keyboard if it is still there. */
  reveal: (terminalId?: string) => void
  resize: (splitId: string, ratio: number) => void
  reorder: (terminalIds: readonly string[]) => void
  titlePane: (terminalId: string, title: string | null) => void
  closePane: (terminalId: string) => void
  /** Which pane has the keyboard, so closing it can hand the keyboard on. */
  paneFocused: (terminalId: string) => void
  /**
   * Gives the keyboard to the pane last used (or the first) while the terminal is on screen: in the sidebar's open
   * Terminal tab, the bottom panel or the shown floating window. False, doing nothing, when no pane can be seen.
   */
  focusShown: () => boolean
  paneExited: (info: PtyExitInfo) => void
  /** Answers main, which reads a pane for an agent: what the pane shows (see `@shared/terminal-references`). */
  answerRead: (request: TerminalReadRequest) => void
  /** Starts listening for shells that end. Returns the function that stops. */
  init: () => () => void
}

let focused: string | null = null
/** The pane last used in each tab, which takes the keyboard when the tab is opened again. */
const lastUsed = new Map<string, string>()
let saveTimer: number | undefined

/**
 * The Inbox's one terminal. It belongs to no thread: whichever thread is open, the same shells are there, and
 * they keep running while the sidebar shows something else. The arrangement and preferred WSL distro are
 * remembered between runs, not the shells.
 */
export const useInboxTerminal = create<Store>((set, get) => {
  /** The one place the tabs change, so `layout` is always the open tab's. */
  const write = (tabs: readonly InboxTerminalTab[], activeTabId = get().activeTabId, settle = true): void => {
    const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]!
    set({ tabs, activeTabId: active.id, layout: active.layout })
    window.clearTimeout(saveTimer)
    const save = (): void => saveTabs(get().tabs, get().activeTabId)
    if (settle) save()
    else saveTimer = window.setTimeout(save, RESIZE_SAVE_DELAY_MS)
  }

  /** Changes one tab's arrangement: the open one's, unless another is named. */
  const commit = (next: SessionTerminalLayout, settle = true, tabId = get().activeTabId): void =>
    write(get().tabs.map((tab) => tab.id === tabId ? { ...tab, layout: next } : tab), undefined, settle)

  const activeTab = (): InboxTerminalTab => get().tabs.find((tab) => tab.id === get().activeTabId)!

  const hasRoom = (): boolean => paneCount(get().tabs) < MAX_TERMINAL_COUNT

  /** The Inbox terminal's shells run in one place; a folder elsewhere cannot be opened there. */
  const requireSamePlace = async (where: Pick<Session, 'kind' | 'distro'>): Promise<void> => {
    const session = await readySession()
    if (session.kind === where.kind && (session.kind !== 'wsl' || session.distro === where.distro)) return
    const name = (place: Pick<Session, 'kind' | 'distro'>): string =>
      place.kind === 'wsl' ? `in WSL (${place.distro ?? 'no distribution'})` : useWorkspace.getState().platform?.isWindows ? 'on Windows' : 'on this computer'
    throw new Error(`This folder is ${name(where)}, but the Inbox terminal runs ${name(session)}.`)
  }

  /** Ends a pane's shell and everything that points at it. */
  const endPane = (terminalId: string): void => {
    disposeRuntimeTerminal(terminalId)
    forgetReferences(terminalId)
    dropAgentCommand(terminalId)
  }

  const focusTab = (tab: InboxTerminalTab): void => {
    const target = tab.layout.panes.find((pane) => pane.terminalId === lastUsed.get(tab.id)) ?? tab.layout.panes[0]
    if (!target) return
    focused = target.terminalId
    focusTerminalWhenReady(target.terminalId)
  }

  /** Hands the keyboard to the pane next to one that went. */
  const focusAfterRemoval = (previous: SessionTerminalLayout, removed: string[], next: SessionTerminalLayout): void => {
    const target = terminalFocusTargetAfterRemoval(previous.panes, removed, focused)
    if (!target || !next.panes.some((pane) => pane.terminalId === target)) return
    focused = target
    focusTerminalWhenReady(target)
  }

  /** Panes agents asked for whose shells main is starting, not in the layout yet. */
  let agentPanesOpening = 0

  /** An agent given a pane that was closed reads nothing more through it, even from a pane that comes later. */
  const forgetReferences = (terminalId: string): void => {
    void window.api.terminalReferences.forget({ terminalIds: [terminalId] }).catch(() => undefined)
  }

  const dropAgentCommand = (terminalId: string): void => {
    if (!(terminalId in get().agentCommands)) return
    const { [terminalId]: _dropped, ...rest } = get().agentCommands
    set({ agentCommands: rest })
  }

  /** The Inbox terminal's session, configuring the WSL distro first if the terminal has not been shown yet. */
  const readySession = async (): Promise<Session> => {
    const platform = useWorkspace.getState().platform
    let session = platform?.isWindows ? get().session : inboxTerminalSession(platform?.platform ?? '', [])
    if (platform?.isWindows && session === undefined) {
      await get().configureDistro(get().distro)
      session = get().session
    }
    if (!session) throw new Error(get().error ?? 'The terminal needs a WSL distribution, and none was found.')
    return session
  }

  const starting = startingTabs()

  return {
    distro: getInboxTerminalDistro(),
    session: undefined,
    configuring: false,
    error: null,

    configureDistro: async (distro) => {
      if (get().configuring) return false
      set({ configuring: true, error: null })
      try {
        const { session, changed } = await window.api.pty.configureInbox({ distro })
        if (changed) {
          const workspace = useWorkspace.getState()
          for (const pane of get().tabs.flatMap((tab) => tab.layout.panes)) {
            disposeSession(pane.terminalId)
            workspace.clearExit(pane.terminalId)
            workspace.setStatus(pane.terminalId, 'none')
            workspace.setTerminalDirectory({ terminalId: pane.terminalId, directory: null })
          }
          focused = null
          set({ agentCommands: {} })
          write(get().tabs.map((tab) => ({ ...tab, layout: { ...tab.layout, panes: tab.layout.panes.map(({ exited: _exited, ...pane }) => pane) } })))
        }
        saveInboxTerminalDistro(distro)
        set({ distro, session, configuring: false })
        return true
      } catch (error) {
        set({ configuring: false, error: ipcErrorMessage(error, 'Could not change the sidebar terminal distribution.') })
        return false
      }
    },

    ...starting,
    layout: starting.tabs.find((tab) => tab.id === starting.activeTabId)!.layout,
    started: false,
    markStarted: () => { if (!get().started) set({ started: true }) },

    splitPane: (terminalId, side) => {
      const previous = get().layout
      const next = hasRoom() ? splitInboxPane(activeTab(), terminalId, side) : null
      if (!next) return
      commit(next)
      const added = next.panes.find((pane) => !previous.panes.includes(pane))
      if (added) focusTerminalWhenReady(added.terminalId)
    },

    openInFolder: async (folder, where, side) => {
      await requireSamePlace(where)
      const previous = get().layout
      const source = previous.panes.find((pane) => pane.terminalId === focused) ?? previous.panes.at(-1)
      const next = source && hasRoom() ? splitInboxPane(activeTab(), source.terminalId, side) : null
      const added = next?.panes.find((pane) => !previous.panes.includes(pane))
      if (!next || !added) throw new Error('The terminal has no room for another pane.')
      await window.api.pty.startInFolder({ terminalId: added.terminalId, sessionId: INBOX_TERMINAL_SESSION_ID, folder })
      // Panes added or closed meanwhile would make this pane's place stale; start over from what is there now.
      if (get().layout !== previous) return get().openInFolder(folder, where, side)
      commit(next)
      focused = added.terminalId
      focusTerminalWhenReady(added.terminalId)
    },

    newTab: async (folder) => {
      const id = `tab-${randomHex()}`
      const tab = freshTab(id)
      const refuseWhenFull = (): void => {
        if (get().tabs.length >= INBOX_TERMINAL_TAB_LIMIT || !hasRoom()) throw new Error('The terminal has no room for another tab. Close one first.')
      }
      refuseWhenFull()
      if (folder) {
        await requireSamePlace(folder.where)
        await window.api.pty.startInFolder({ terminalId: tab.layout.panes[0]!.terminalId, sessionId: INBOX_TERMINAL_SESSION_ID, folder: folder.root })
        // Other tabs may have been opened while main checked the folder.
        refuseWhenFull()
      }
      write([...get().tabs, tab], id)
      focusTab(tab)
    },

    selectTab: (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId)
      if (!tab) return
      if (tabId !== get().activeTabId) write(get().tabs, tabId)
      focusTab(tab)
    },

    closeTab: (tabId) => {
      const tabs = get().tabs
      const index = tabs.findIndex((tab) => tab.id === tabId)
      if (index < 0 || tabs.length === 1) return
      const rest = tabs.filter((tab) => tab.id !== tabId)
      const open = tabId === get().activeTabId
      for (const pane of tabs[index]!.layout.panes) endPane(pane.terminalId)
      lastUsed.delete(tabId)
      write(rest, open ? (tabs[index + 1] ?? tabs[index - 1])!.id : undefined)
      if (open) focusTab(activeTab())
    },

    renameTab: (tabId, name) => {
      const named = name.trim().slice(0, INBOX_TERMINAL_TAB_NAME_LIMIT)
      write(get().tabs.map((tab) => {
        if (tab.id !== tabId) return tab
        const { name: _name, ...rest } = tab
        return named ? { ...rest, name: named } : rest
      }))
    },

    agentCommands: {},
    agentArrivals: 0,

    reveal: (terminalId) => {
      const workspace = useWorkspace.getState()
      if (workspace.activeWorkspaceView !== 'inbox') workspace.setWorkspaceView('inbox')
      useInboxFloatingTerminal.getState().show()
      const tab = terminalId ? get().tabs.find(holdsPane(terminalId)) : undefined
      if (terminalId && tab) {
        if (tab.id !== get().activeTabId) write(get().tabs, tab.id)
        focused = terminalId
        lastUsed.set(tab.id, terminalId)
        focusTerminalWhenReady(terminalId)
      }
    },

    openForAgent: async (request) => {
      let claimed: string | null = null
      try {
        await readySession()
        // Floating or at the bottom, the pane goes beside the last one; in the narrow sidebar, below it. It is placed by the last
        // pane rather than the one in use, so it never lands in the middle of what the person is working in.
        const side: TerminalSplitSide = useInboxFloatingTerminal.getState().placement !== 'sidebar' ? 'right' : 'bottom'
        const tab = activeTab()
        const previous = tab.layout
        const open = paneCount(get().tabs) + agentPanesOpening
        // Panes other requests are still opening count too: each is checked before main starts its shell, and main
        // tells the agent it is open as soon as it has started.
        if (open >= MDE_MCP_TERMINAL_PANE_LIMIT) {
          throw new Error(`The Inbox terminal already has ${open} panes, which is as many as agents may open into. The person has to close one first.`)
        }
        const source = previous.panes.at(-1)
        const next = source && splitInboxPane(tab, source.terminalId, side)
        const added = next?.panes.find((pane) => !previous.panes.includes(pane))
        if (!source || !next || !added) throw new Error('The Inbox terminal has no room for another pane. The person has to close one first.')
        agentPanesOpening += 1
        try {
          await window.api.agentTerminals.claim({
            requestId: request.requestId,
            terminalId: added.terminalId,
            palette: getTerminalPalette(getTerminalSettings().theme),
          })
        } finally {
          agentPanesOpening -= 1
        }
        claimed = added.terminalId
        // The layout may have changed while main started the shell: split what is there now. If that names another
        // pane than the one main started, the shell is ended rather than shown in the wrong place.
        const latest = get().tabs.find((item) => item.id === tab.id)
        const settled = latest?.layout === previous ? next : latest && splitInboxPane(latest, source.terminalId, side, () => added.paneId!)
        if (!settled?.panes.some((pane) => pane.terminalId === added.terminalId && !latest?.layout.panes.includes(pane))) {
          disposeRuntimeTerminal(added.terminalId)
          return
        }
        commit(layoutTitled(settled, added.terminalId, request.title) ?? settled, true, tab.id)
        get().markStarted()
        const waiting = request.approval && request.command !== null
        set({
          agentArrivals: get().agentArrivals + 1,
          ...(waiting
            ? { agentCommands: { ...get().agentCommands, [added.terminalId]: { command: request.command!, from: request.from } } }
            : {}),
        })
        const from = request.from ? `From ${request.from}` : undefined
        notify(waiting
          ? {
              key: `terminal:${added.terminalId}`,
              tone: 'accent',
              icon: 'approval',
              label: 'Command waits for approval',
              title: request.command!,
              detail: from ? `${request.title} · ${from}` : request.title,
              duration: TOAST_URGENT_DURATION_MS,
              onOpen: () => get().reveal(added.terminalId),
            }
          : {
              key: `terminal:${added.terminalId}`,
              tone: 'muted',
              icon: 'agent-terminal',
              label: 'Agent opened a terminal',
              title: request.title,
              ...(from ? { detail: from } : {}),
              onOpen: () => get().reveal(added.terminalId),
            })
      } catch (error) {
        // Main already told the agent when it refused the claim itself.
        if (claimed === null) {
          void window.api.agentTerminals.refuse({ requestId: request.requestId, reason: ipcErrorMessage(error, 'MDE could not open the terminal.') }).catch(() => undefined)
        }
      }
    },

    openSandbox: (sandboxId) => {
      const side: TerminalSplitSide = useInboxFloatingTerminal.getState().placement !== 'sidebar' ? 'right' : 'bottom'
      const previous = get().layout
      const source = previous.panes.find((pane) => pane.terminalId === focused) ?? previous.panes.at(-1)
      const next = source && hasRoom() ? splitInboxPane(activeTab(), source.terminalId, side, (panes) => {
        const used = new Set(panes.map((pane) => pane.paneId))
        for (;;) {
          const paneId = sandboxPaneId(sandboxId, randomHex())
          if (!used.has(paneId)) return paneId
        }
      }) : null
      const added = next?.panes.find((pane) => !previous.panes.includes(pane))
      if (!next || !added) throw new Error('The terminal has no room for another pane. Close one first.')
      commit(next)
      get().reveal(added.terminalId)
    },

    decideAgentCommand: (terminalId, decision) => {
      if (!(terminalId in get().agentCommands)) return
      dropAgentCommand(terminalId)
      void window.api.agentTerminals.decide({ terminalId, decision }).catch(() => undefined)
    },

    resize: (splitId, ratio) => commit(layoutResized(get().layout, splitId, ratio), false),

    reorder: (terminalIds) => {
      const next = layoutReordered(get().layout, terminalIds)
      if (next) commit(next)
    },

    titlePane: (terminalId, title) => {
      const next = layoutTitled(get().layout, terminalId, title)
      if (next) commit(next)
    },

    closePane: (terminalId) => {
      const previous = get().layout
      const next = removeTerminalPane(previous, terminalId)
      if (!next) return
      endPane(terminalId)
      commit(next)
      focusAfterRemoval(previous, [terminalId], next)
    },

    paneFocused: (terminalId) => {
      focused = terminalId
      const tab = get().tabs.find(holdsPane(terminalId))
      if (tab) lastUsed.set(tab.id, terminalId)
    },

    focusShown: () => {
      // A pane's screen is on the page only while its terminal is mounted, and has boxes only while it is not hidden.
      const shown = get().layout.panes
        .map((pane) => pane.terminalId)
        .filter((terminalId) => {
          const container = getSession(terminalId)?.container
          return container !== undefined && container.isConnected && container.getClientRects().length > 0
        })
      const target = shown.find((terminalId) => terminalId === focused) ?? shown[0]
      if (!target) return false
      getSession(target)!.term.focus()
      return true
    },

    paneExited: (info) => {
      if (info.sessionId !== INBOX_TERMINAL_SESSION_ID) return
      const tab = get().tabs.find(holdsPane(info.terminalId))
      if (!tab) return
      const previous = tab.layout
      // A command can no longer run in a shell that has gone.
      if (info.terminalId in get().agentCommands) get().decideAgentCommand(info.terminalId, 'cancel')
      // A tab goes with its last shell; the last tab's stays, showing that it ended, so there is something to restart.
      if (previous.panes.length === 1) {
        if (get().tabs.length > 1) {
          get().closeTab(tab.id)
          return
        }
        commit({ ...previous, panes: previous.panes.map((pane) => ({ ...pane, exited: true })) })
        return
      }
      const next = removeTerminalPane(previous, info.terminalId)
      if (!next) return
      endPane(info.terminalId)
      commit(next, true, tab.id)
      if (tab.id === get().activeTabId) focusAfterRemoval(previous, [info.terminalId], next)
    },

    answerRead: (request) => {
      const reply = (answer: TerminalReadAnswer): void => { void window.api.terminalReferences.answer(answer).catch(() => undefined) }
      const pane = get().tabs.flatMap((tab) => tab.layout.panes).find((item) => item.terminalId === request.terminalId)
      if (!pane) {
        reply({ requestId: request.requestId, error: 'That terminal was closed. The person can drag the terminal they mean into the chat again.' })
        return
      }
      const directory = useWorkspace.getState().terminalDirectories[request.terminalId] ?? null
      const title = pane.title?.trim() || (directoryLeafName(directory) ?? 'terminal')
      const session = getSession(request.terminalId)
      if (!session) {
        reply({ requestId: request.requestId, error: `The terminal "${title}" has not been opened since MDE started, so it shows nothing yet.` })
        return
      }
      const { text, totalLines } = terminalBufferText(session.term.buffer.active, request.lines)
      reply({
        requestId: request.requestId,
        reading: { title, directory, running: !pane.exited, totalLines, text: text.length > TERMINAL_READ_CHAR_LIMIT ? text.slice(-TERMINAL_READ_CHAR_LIMIT) : text },
      })
    },

    init: () => {
      const stopExits = window.api.pty.onExit((info) => get().paneExited(info))
      const stopAgents = window.api.agentTerminals.onOpen((request) => { void get().openForAgent(request) })
      const stopReads = window.api.terminalReferences.onRead((request) => get().answerRead(request))
      return () => {
        stopExits()
        stopAgents()
        stopReads()
      }
    },
  }
})
