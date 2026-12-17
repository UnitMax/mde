import { Settings } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxView } from '@/store/inbox-view'

/** A gear at the end of the Inbox toolbar, with the Inbox's display settings. */
export function InboxSettingsMenu(): JSX.Element {
  const sidebarChanges = useInboxChanges((state) => state.sidebarChanges)
  const setSidebarChanges = useInboxChanges((state) => state.setSidebarChanges)
  const workingSection = useInboxView((state) => state.workingSection)
  const setWorkingSection = useInboxView((state) => state.setWorkingSection)
  const sandboxRows = useInboxView((state) => state.sandboxRows)
  const setSandboxRows = useInboxView((state) => state.setSandboxRows)
  const titleIcons = useInboxView((state) => state.titleIcons)
  const setTitleIcons = useInboxView((state) => state.setTitleIcons)
  const modelQuickSwitch = useInboxView((state) => state.modelQuickSwitch)
  const setModelQuickSwitch = useInboxView((state) => state.setModelQuickSwitch)
  const nextSuggestion = useInboxView((state) => state.nextSuggestion)
  const setNextSuggestion = useInboxView((state) => state.setNextSuggestion)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="inbox-settings"
          aria-label="Inbox settings"
          title="Inbox settings"
          className="ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-active data-[state=open]:text-fg"
        >
          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-64">
        <DropdownMenuLabel>Thread list</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-changes"
          checked={sidebarChanges}
          onCheckedChange={(checked) => setSidebarChanges(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Git changes</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              Each thread&rsquo;s uncommitted changes, with the files on hover. Reads Git for the threads in view.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-working"
          checked={workingSection}
          onCheckedChange={(checked) => setWorkingSection(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Working section</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              Threads that are working move from the list to a section below it, and come back when they stop.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-sandbox-rows"
          checked={sandboxRows}
          onCheckedChange={(checked) => setSandboxRows(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Sandboxes</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              A line under each sandbox thread: which sandbox it runs in, whether it is running, and connections waiting for an answer.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-title-icons"
          checked={titleIcons}
          onCheckedChange={(checked) => setTitleIcons(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Project icons</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              Shows each project&rsquo;s icon in front of the thread title, instead of beside the project name.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Message box</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-quick-switch"
          checked={modelQuickSwitch}
          onCheckedChange={(checked) => setModelQuickSwitch(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Model quick switch</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              Shows up to five favorite models as buttons above the message box. Star models in the model menu.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          data-testid="inbox-setting-next-suggestion"
          checked={nextSuggestion}
          onCheckedChange={(checked) => setNextSuggestion(checked === true)}
        >
          <span className="min-w-0">
            <span className="block">Suggest next message</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
              Five seconds after a turn ends, the thread&rsquo;s model guesses your next message and shows it in the empty box. Tab takes it. Costs one model call per turn.
            </span>
          </span>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
