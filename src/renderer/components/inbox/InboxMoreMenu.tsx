import { Ellipsis } from 'lucide-react'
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

/** A switch of the menu: its name, and a line on what it does. */
function Switch({ testId, checked, onChange, label, description }: {
  testId: string
  checked: boolean
  onChange: (on: boolean) => void
  label: string
  description: string
}): JSX.Element {
  return (
    <DropdownMenuCheckboxItem data-testid={testId} checked={checked} onCheckedChange={(value) => onChange(value === true)}>
      <span className="min-w-0">
        <span className="block">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{description}</span>
      </span>
    </DropdownMenuCheckboxItem>
  )
}

/** The menu at the end of the Inbox toolbar: the thread list's display settings and the message box's. */
export function InboxMoreMenu(): JSX.Element {
  const sidebarChanges = useInboxChanges((state) => state.sidebarChanges)
  const setSidebarChanges = useInboxChanges((state) => state.setSidebarChanges)
  const previews = useInboxView((state) => state.previews)
  const setPreviews = useInboxView((state) => state.setPreviews)
  const workingGroup = useInboxView((state) => state.workingGroup)
  const setWorkingGroup = useInboxView((state) => state.setWorkingGroup)
  const nextSuggestion = useInboxView((state) => state.nextSuggestion)
  const setNextSuggestion = useInboxView((state) => state.setNextSuggestion)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="inbox-more"
            aria-label="Inbox display settings"
            title="Display settings"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-active data-[state=open]:text-fg"
          >
            <Ellipsis className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="max-h-[min(34rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
        >
          <DropdownMenuLabel>Thread list</DropdownMenuLabel>
          <Switch
            testId="inbox-setting-working"
            checked={workingGroup}
            onChange={setWorkingGroup}
            label="Working section"
            description="Threads at work, or waiting for your answer, in a group above the others. They return to the list when they finish."
          />
          <Switch
            testId="inbox-setting-previews"
            checked={previews}
            onChange={setPreviews}
            label="Preview line"
            description="The start of the last reply under each thread of the last week and each pinned one."
          />
          <Switch
            testId="inbox-setting-changes"
            checked={sidebarChanges}
            onChange={setSidebarChanges}
            label="Git changes"
            description="Each thread’s uncommitted changes, with the files on hover. Reads Git for the threads in view."
          />
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Message box</DropdownMenuLabel>
          <Switch
            testId="inbox-setting-next-suggestion"
            checked={nextSuggestion}
            onChange={setNextSuggestion}
            label="Suggest next message"
            description="Five seconds after a turn ends, the thread’s model guesses your next message and shows it in the empty box. Tab takes it. Costs one model call per turn."
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
