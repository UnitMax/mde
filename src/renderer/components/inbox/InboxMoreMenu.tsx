import { useEffect, useState } from 'react'
import { Box, CalendarClock, ChartColumn, Ellipsis, FolderCog } from 'lucide-react'
import type { InboxFolder } from '@shared/types'
import { InboxProjectsDialog } from '@/components/inbox/InboxProjectsDialog'
import { InboxUsageDialog } from '@/components/inbox/InboxUsageDialog'
import { SandboxOverviewDialog } from '@/components/inbox/SandboxOverview'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useInboxAutomations } from '@/store/inbox-automations'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxView } from '@/store/inbox-view'
import { useSandboxOverview } from '@/store/sandbox-overview'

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

/**
 * The one menu at the end of the Inbox toolbar, for what is used now and then: the projects, the sandboxes, the
 * automations and the usage overview, and the Inbox's display settings. Keeping them here leaves the toolbar to
 * search, filter and start a thread.
 */
export function InboxMoreMenu({ project }: { project: InboxFolder | null }): JSX.Element {
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [usageOpen, setUsageOpen] = useState(false)
  const showSandboxes = useSandboxOverview((state) => state.show)
  const loadAutomations = useInboxAutomations((state) => state.load)
  const openAutomations = useInboxAutomations((state) => state.openManager)
  const automationsOn = useInboxAutomations((state) => state.automations.filter((item) => item.enabled).length)
  useEffect(() => { void loadAutomations() }, [loadAutomations])
  const sidebarChanges = useInboxChanges((state) => state.sidebarChanges)
  const setSidebarChanges = useInboxChanges((state) => state.setSidebarChanges)
  const previews = useInboxView((state) => state.previews)
  const setPreviews = useInboxView((state) => state.setPreviews)
  const nextSuggestion = useInboxView((state) => state.nextSuggestion)
  const setNextSuggestion = useInboxView((state) => state.setNextSuggestion)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="inbox-more"
            aria-label="More"
            title="Projects, sandboxes, automations, usage and settings"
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
          <DropdownMenuItem data-testid="inbox-projects-button" onSelect={() => setProjectsOpen(true)}>
            <FolderCog aria-hidden="true" className="h-3.5 w-3.5" />
            Projects
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="sandbox-overview-button" onSelect={() => showSandboxes()}>
            <Box aria-hidden="true" className="h-3.5 w-3.5" />
            Sandboxes
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="inbox-automations-button" data-active={automationsOn > 0 ? automationsOn : undefined} onSelect={() => openAutomations()}>
            <CalendarClock aria-hidden="true" className="h-3.5 w-3.5" />
            Automations
            {automationsOn > 0 && <span className="ml-auto text-[11px] text-fg-subtle">{automationsOn} on</span>}
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="inbox-usage-button" onSelect={() => setUsageOpen(true)}>
            <ChartColumn aria-hidden="true" className="h-3.5 w-3.5" />
            Usage
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Thread list</DropdownMenuLabel>
          <Switch
            testId="inbox-setting-previews"
            checked={previews}
            onChange={setPreviews}
            label="Preview line"
            description="A second line under each thread with the start of its last reply, which tells threads with the same title apart."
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
      <InboxProjectsDialog open={projectsOpen} onOpenChange={setProjectsOpen} />
      <InboxUsageDialog open={usageOpen} onOpenChange={setUsageOpen} project={project} />
      <SandboxOverviewDialog />
    </>
  )
}
