import { Check, ChevronDown, FolderOpen, House, Plus, X } from 'lucide-react'
import { TerminalTabStrip, type StripTab } from '@/components/inbox/TerminalTabStrip'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useInboxRoot } from '@/lib/inbox-root'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { inboxTerminalTabName, useInboxTerminal } from '@/store/inbox-terminal'
import { useWorkspace } from '@/store/workspace'

const NEW_TAB_BUTTON = 'shrink-0 text-fg-subtle hover:text-fg data-[state=open]:bg-active data-[state=open]:text-fg'

type NewTabFolder = Parameters<ReturnType<typeof useInboxTerminal.getState>['newTab']>[0]

function openTab(folder?: NewTabFolder): void {
  void useInboxTerminal.getState().newTab(folder).catch((error: unknown) => {
    notifyActionError({ label: 'No new tab', title: ipcErrorMessage(error, 'MDE could not open the tab.') })
  })
}

/** The thread's or project's folder, where a tab can be opened in it; a sandbox's or a deleted worktree's cannot be. */
function useTabFolder(): { label: string; name: string; folder: NonNullable<NewTabFolder> } | null {
  const root = useInboxRoot()
  const thread = useWorkspace((state) => state.inboxThreads.find((item) => item.id === root?.id))
  if (!root || thread?.worktreeRemovedAt !== undefined || thread?.target.kind === 'sandbox') return null
  return {
    label: thread ? 'This thread’s folder' : 'This project’s folder',
    name: root.name,
    folder: { root: { sessionId: root.id, path: '' }, where: root },
  }
}

/** The choice of where a new tab starts, beside the button that opens one at home. */
function NewTabMenu(): JSX.Element | null {
  const place = useTabFolder()
  if (!place) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className={`-ml-1 w-4 ${NEW_TAB_BUTTON}`} title="Choose where a new tab starts" aria-label="Choose where a new tab starts" data-testid="terminal-new-tab-menu">
          <ChevronDown aria-hidden className="h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      {/* The new tab's shell takes the keyboard, so the menu does not take it back. */}
      <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={(event) => event.preventDefault()}>
        <DropdownMenuLabel>New tab in</DropdownMenuLabel>
        <DropdownMenuItem data-testid="terminal-new-tab-folder" onSelect={() => openTab(place.folder)}>
          <FolderOpen aria-hidden />
          {place.label}
          <DropdownMenuHint className="min-w-0 shrink truncate">{place.name}</DropdownMenuHint>
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="terminal-new-tab-home" onSelect={() => openTab()}>
          <House aria-hidden />
          Home
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The tabs where there is no room for a strip: the open one's name, which opens the list. */
function TabPicker({ tabs, activeTabId }: { tabs: readonly StripTab[]; activeTabId: string }): JSX.Element {
  const at = tabs.findIndex((tab) => tab.id === activeTabId)
  const waiting = tabs.some((tab) => tab.waiting && tab.id !== activeTabId)
  const active = tabs[at]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="terminal-tab-picker"
          aria-label={`Terminal tab ${active?.name ?? ''}, ${at + 1} of ${tabs.length}${waiting ? ', another tab waits for you' : ''}`}
          className="flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-fg hover:bg-hover data-[state=open]:bg-active"
        >
          <span className="truncate">{active?.name}</span>
          {tabs.length > 1 && <span className="shrink-0 font-normal tabular-nums text-fg-subtle">{at + 1} of {tabs.length}</span>}
          {waiting && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
          <ChevronDown aria-hidden className="h-3 w-3 shrink-0 text-fg-subtle" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60" onCloseAutoFocus={(event) => event.preventDefault()}>
        {tabs.map((tab) => (
          <DropdownMenuItem
            key={tab.id}
            data-testid={`terminal-tab-choice-${tab.id}`}
            aria-current={tab.id === activeTabId || undefined}
            onSelect={() => useInboxTerminal.getState().selectTab(tab.id)}
          >
            <span className="min-w-0 truncate">{tab.name}</span>
            {tab.id === activeTabId && <Check aria-hidden className="ml-auto" />}
            {tab.waiting && tab.id !== activeTabId && <span role="img" aria-label="Waits for you" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
          </DropdownMenuItem>
        ))}
        {tabs.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-testid="terminal-tab-close" onSelect={() => useInboxTerminal.getState().closeTab(activeTabId)}>
              <X aria-hidden />
              Close this tab
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The Inbox terminal's tabs, in its header: a strip where there is room, and the open tab's name with a list in a narrow
 * sidebar. A new tab starts at home, or, from the menu beside the button, in the folder of the open thread or project.
 */
export function TerminalTabs(): JSX.Element {
  const stored = useInboxTerminal((state) => state.tabs)
  const activeTabId = useInboxTerminal((state) => state.activeTabId)
  const commands = useInboxTerminal((state) => state.agentCommands)
  const directories = useWorkspace((state) => state.terminalDirectories)
  const tabs = stored.map((tab) => ({
    id: tab.id,
    name: inboxTerminalTabName(tab, directories),
    waiting: tab.layout.panes.some((pane) => pane.terminalId in commands),
  }))
  const { selectTab, closeTab, renameTab } = useInboxTerminal.getState()
  return (
    <div className="flex min-w-0 flex-1 items-center">
      <TerminalTabStrip
        className="@max-[34rem]/terminal-header:hidden"
        tabs={tabs}
        activeTabId={activeTabId}
        label="Terminal tabs"
        onSelect={selectTab}
        onAdd={() => openTab()}
        onRename={renameTab}
        onClose={closeTab}
      >
        <NewTabMenu />
      </TerminalTabStrip>
      <div className="flex min-w-0 items-center gap-1 @min-[34rem]/terminal-header:hidden">
        <TabPicker tabs={tabs} activeTabId={activeTabId} />
        <Button variant="ghost" size="icon-sm" className={NEW_TAB_BUTTON} title="New terminal tab" aria-label="New terminal tab" data-testid="terminal-new-tab" onClick={() => openTab()}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
        </Button>
        <NewTabMenu />
      </div>
    </div>
  )
}
