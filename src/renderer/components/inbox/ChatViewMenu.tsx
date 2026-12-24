import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useInboxView } from '@/store/inbox-view'

/** One switch of the menu: its name, and a line on what it does. The menu stays open, so that several can be changed. */
function Option({
  testId,
  checked,
  onChange,
  label,
  detail,
  under = false,
}: {
  testId: string
  checked: boolean
  onChange: (on: boolean) => void
  label: string
  detail: string
  /** It belongs to the switch above it, and is set in under it. */
  under?: boolean
}): JSX.Element {
  const item = (
    <DropdownMenuCheckboxItem
      data-testid={testId}
      checked={checked}
      onCheckedChange={(on) => onChange(on === true)}
      onSelect={(event) => event.preventDefault()}
    >
      <span className="min-w-0">
        <span className="block">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{detail}</span>
      </span>
    </DropdownMenuCheckboxItem>
  )
  return under ? <div className="pl-6">{item}</div> : item
}

/**
 * How conversations are shown, in the thread's header. Under the switch that groups the steps is the one switch that
 * goes with its state: what the grouped lines name, or whether the rows of file changes start open. The other is left
 * out rather than grayed out, and keeps its choice.
 */
export function ChatViewMenu(): JSX.Element {
  const groupSteps = useInboxView((state) => state.groupSteps)
  const setGroupSteps = useInboxView((state) => state.setGroupSteps)
  const commandNames = useInboxView((state) => state.commandNames)
  const setCommandNames = useInboxView((state) => state.setCommandNames)
  const expandFileChanges = useInboxView((state) => state.expandFileChanges)
  const setExpandFileChanges = useInboxView((state) => state.setExpandFileChanges)
  const turnChanges = useInboxView((state) => state.turnChanges)
  const setTurnChanges = useInboxView((state) => state.setTurnChanges)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          className="shrink-0 text-fg-muted data-[state=open]:bg-active"
          data-testid="chat-view-menu"
          aria-label="View options"
          title="View options"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-72">
        <Option
          testId="inbox-setting-group-steps"
          checked={groupSteps}
          onChange={setGroupSteps}
          label="Group tool calls"
          detail="Steps in a row share one line"
        />
        {groupSteps ? (
          <Option
            under
            testId="inbox-setting-command-names"
            checked={commandNames}
            onChange={setCommandNames}
            label="Command and tool names"
            detail="Shows what ran and how it ended"
          />
        ) : (
          <Option
            under
            testId="inbox-setting-expand-file-changes"
            checked={expandFileChanges}
            onChange={setExpandFileChanges}
            label="Expand file changes"
            detail="Each edit shows its diff"
          />
        )}
        <Option
          testId="inbox-setting-turn-changes"
          checked={turnChanges}
          onChange={setTurnChanges}
          label="Changes after each turn"
          detail="Lists the changed files under the reply"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
