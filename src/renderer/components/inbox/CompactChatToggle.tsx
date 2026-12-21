import { List, ListCollapse, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useInboxView } from '@/store/inbox-view'

/** How a chat conversation is laid out: compact, or every step in place. */
export type ChatLayout = 'compact' | 'full'

const LAYOUTS: ReadonlyArray<{ value: ChatLayout; label: string; detail: string; icon: LucideIcon }> = [
  {
    value: 'compact',
    label: 'Compact',
    detail: 'While the agent works you see its words and what it is doing now; a finished turn folds away, its answer showing.',
    icon: ListCollapse,
  },
  { value: 'full', label: 'Every step', detail: 'Each thought, tool call and text stays in place.', icon: List },
]

/** One switch of the menu: its name, and a line on what it does. */
function Option({
  testId,
  checked,
  onChange,
  label,
  detail,
  disabled = false,
}: {
  testId: string
  checked: boolean
  onChange: (on: boolean) => void
  label: string
  detail: string
  /** Grayed out, where it does not apply to the layout chosen; it keeps its place so the menu does not shift. */
  disabled?: boolean
}): JSX.Element {
  return (
    <DropdownMenuCheckboxItem data-testid={testId} disabled={disabled} checked={checked} onCheckedChange={(on) => onChange(on === true)}>
      <span className="min-w-0">
        <span className="block">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{detail}</span>
      </span>
    </DropdownMenuCheckboxItem>
  )
}

/**
 * Chooses how the conversation is laid out, in the thread's header, and under it every switch of either layout, those
 * that do not apply to the chosen one grayed out. Compact folds each stretch of thoughts and tool calls into a line and, once a turn is over, the turn under its
 * time; Every step leaves everything in place, and can group the steps between the agent's words into lines and open
 * file changes. Subagents and command names concern the lines, so in Every step they apply only while it groups.
 */
export function CompactChatToggle(): JSX.Element {
  const compact = useInboxView((state) => state.compactChat)
  const setCompact = useInboxView((state) => state.setCompactChat)
  const groupSteps = useInboxView((state) => state.groupSteps)
  const setGroupSteps = useInboxView((state) => state.setGroupSteps)
  const expandFileChanges = useInboxView((state) => state.expandFileChanges)
  const setExpandFileChanges = useInboxView((state) => state.setExpandFileChanges)
  const commandNames = useInboxView((state) => state.commandNames)
  const setCommandNames = useInboxView((state) => state.setCommandNames)
  const showSubagents = useInboxView((state) => state.compactSubagents)
  const setShowSubagents = useInboxView((state) => state.setCompactSubagents)
  const turnChanges = useInboxView((state) => state.turnChanges)
  const setTurnChanges = useInboxView((state) => state.setTurnChanges)
  const layout: ChatLayout = compact ? 'compact' : 'full'
  const current = LAYOUTS.find((option) => option.value === layout)!
  const Icon = current.icon
  const lines = compact || groupSteps
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          className={cn('shrink-0 text-fg-muted data-[state=open]:bg-active', compact && 'bg-active text-fg')}
          data-testid="chat-compact-toggle"
          data-layout={layout}
          aria-label={`Layout: ${current.label}`}
          title={`Layout: ${current.label}`}
        >
          <Icon className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-72">
        <DropdownMenuLabel>Layout</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={layout} onValueChange={(value) => setCompact(value === 'compact')} aria-label="Conversation layout">
          {LAYOUTS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} data-testid={`chat-layout-${option.value}`} className="items-start">
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  <option.icon className="h-3.5 w-3.5 text-fg-subtle" aria-hidden="true" />
                  {option.label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{option.detail}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Compact</DropdownMenuLabel>
        <Option
          testId="inbox-setting-turn-changes"
          disabled={!compact}
          checked={turnChanges}
          onChange={setTurnChanges}
          label="Changes after each turn"
          detail="A panel at the end of each turn lists the files it edited, wrote and deleted, with their diffs."
        />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Every step</DropdownMenuLabel>
        <Option
          testId="inbox-setting-group-steps"
          disabled={compact}
          checked={groupSteps}
          onChange={setGroupSteps}
          label="Group tool calls"
          detail="The thinking and tool calls between the agent's words become one line each; the words stay."
        />
        <Option
          testId="inbox-setting-expand-file-changes"
          disabled={compact}
          checked={expandFileChanges}
          onChange={setExpandFileChanges}
          label="Expand file changes"
          detail="File writes and edits show their diff. Off, each is a line with its counts that opens on a click."
        />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Folded lines</DropdownMenuLabel>
        <Option
          testId="inbox-setting-compact-subagents"
          disabled={!lines}
          checked={showSubagents}
          onChange={setShowSubagents}
          label="Subagents"
          detail="Each subagent stays a card of its own, with its model and state, instead of folding into a line."
        />
        <Option
          testId="inbox-setting-command-names"
          disabled={!lines}
          checked={commandNames}
          onChange={setCommandNames}
          label="Command and tool names"
          detail="A folded line names the commands and tools it ran, such as echo, git status or mde.show_view."
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
