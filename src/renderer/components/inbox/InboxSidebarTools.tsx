import { useEffect } from 'react'
import { Activity, Box, CalendarClock, ChartColumn, FolderCog } from 'lucide-react'
import { InboxProjectsDialog } from '@/components/inbox/InboxProjectsDialog'
import { InboxUsageDialog } from '@/components/inbox/InboxUsageDialog'
import { SandboxOverviewDialog } from '@/components/inbox/SandboxOverview'
import { inboxProjects } from '@/lib/inbox'
import { useInboxAutomations } from '@/store/inbox-automations'
import { useInboxDialogs } from '@/store/inbox-dialogs'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxView } from '@/store/inbox-view'
import { useLiveView } from '@/store/live-view'
import { useShortcutLabel } from '@/store/shortcuts'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useRunningSandboxes } from '@/store/sandbox-status'
import { useInboxLock } from '@/lib/inbox-root'

export const SIDEBAR_FOOTER_BUTTON =
  'relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg'

/**
 * The Inbox's tools at the foot of the thread list, used now and then: the projects, the sandboxes (with how many
 * run), the automations (a dot while any are on), the usage overview and the live view.
 */
export function InboxSidebarTools(): JSX.Element {
  // Usage opens on the project the Inbox is narrowed to, if it is.
  const projectId = useInboxView((state) => state.projectFilter)
  const project = useInboxChat((state) => (projectId && inboxProjects(state.folders).find((folder) => folder.id === projectId)) || null)
  const projectsOpen = useInboxDialogs((state) => state.projects)
  const usageOpen = useInboxDialogs((state) => state.usage)
  const { setProjects: setProjectsOpen, setUsage: setUsageOpen } = useInboxDialogs.getState()
  const showLive = useLiveView((state) => state.show)
  const liveKey = useShortcutLabel('live-view')
  const showSandboxes = useSandboxOverview((state) => state.show)
  const loadAutomations = useInboxAutomations((state) => state.load)
  const openAutomations = useInboxAutomations((state) => state.openManager)
  const automationsOn = useInboxAutomations((state) => state.automations.filter((item) => item.enabled).length)
  const sandboxesRunning = useRunningSandboxes(!useInboxLock()).length
  const sandboxesLabel = sandboxesRunning === 0 ? 'Sandboxes' : `Sandboxes (${sandboxesRunning} running)`
  useEffect(() => { void loadAutomations() }, [loadAutomations])
  const automationsLabel = automationsOn === 0 ? 'Automations' : `Automations (${automationsOn} on)`

  return (
    <>
      <button type="button" data-testid="inbox-projects-button" aria-label="Projects" title="Projects" onClick={() => setProjectsOpen(true)} className={SIDEBAR_FOOTER_BUTTON}>
        <FolderCog aria-hidden="true" className="h-4 w-4" />
      </button>
      <button type="button" data-testid="sandbox-overview-button" aria-label={sandboxesLabel} title={sandboxesLabel} onClick={() => showSandboxes()} className={SIDEBAR_FOOTER_BUTTON}>
        <Box aria-hidden="true" className="h-4 w-4" />
        {sandboxesRunning > 0 && (
          <span aria-hidden="true" data-testid="sandbox-running-count" className="absolute -right-0.5 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-ok px-1 text-[10px] font-semibold leading-none tabular-nums text-panel ring-2 ring-panel">
            {sandboxesRunning}
          </span>
        )}
      </button>
      <button
        type="button"
        data-testid="inbox-automations-button"
        data-active={automationsOn > 0 ? automationsOn : undefined}
        aria-label={automationsLabel}
        title={automationsLabel}
        onClick={() => openAutomations()}
        className={SIDEBAR_FOOTER_BUTTON}
      >
        <CalendarClock aria-hidden="true" className="h-4 w-4" />
        {automationsOn > 0 && <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" />}
      </button>
      <button type="button" data-testid="inbox-usage-button" aria-label="Usage" title="Usage" onClick={() => setUsageOpen(true)} className={SIDEBAR_FOOTER_BUTTON}>
        <ChartColumn aria-hidden="true" className="h-4 w-4" />
      </button>
      <button type="button" data-testid="live-view-button" aria-label="Live view" aria-keyshortcuts={liveKey.aria} title={`Live view${liveKey.hint}`} onClick={showLive} className={SIDEBAR_FOOTER_BUTTON}>
        <Activity aria-hidden="true" className="h-4 w-4" />
      </button>
      <InboxProjectsDialog open={projectsOpen} onOpenChange={setProjectsOpen} />
      <InboxUsageDialog open={usageOpen} onOpenChange={setUsageOpen} project={project} />
      <SandboxOverviewDialog />
    </>
  )
}
