import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarClock, Plus } from 'lucide-react'
import type { InboxAutomation } from '@shared/automations'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AutomationOverview } from '@/components/inbox/AutomationOverview'
import { AutomationPage } from '@/components/inbox/AutomationPage'
import { RunDot } from '@/components/inbox/AutomationRuns'
import { useNow } from '@/components/inbox/AutomationSchedule'
import { NavRow } from '@/components/inbox/DialogNav'
import { emptyAutomationDraft, NewAutomation, type AutomationDraft } from '@/components/inbox/NewAutomation'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { automationRunViews, latestRun, runToLookAt } from '@/lib/automation-runs'
import { automationName, automationShortTime } from '@/lib/automations'
import { goToThread } from '@/lib/inbox-navigation'
import { useInboxAutomations } from '@/store/inbox-automations'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

type View = { kind: 'overview' } | { kind: 'new' } | { kind: 'page'; id: string }

function AutomationNavRow({ automation, current, now, onClick }: { automation: InboxAutomation; current: boolean; now: number; onClick: () => void }): JSX.Element {
  const folder = useInboxChat((state) => state.folders.find((item) => item.id === automation.folderId))
  const threads = useWorkspace((state) => state.inboxThreads)
  const runs = useMemo(() => automationRunViews(automation, threads), [automation, threads])
  const look = runToLookAt(runs) ?? (latestRun(runs)?.state === 'working' ? latestRun(runs) : undefined)
  const name = automationName(automation)
  return (
    <NavRow
      testId="automation-row"
      current={current}
      icon={<ProjectIcon icon={folder?.icon} name={folder?.name} size="md" />}
      label={name}
      title={`${name} · ${folder?.name ?? 'Removed project'}`}
      onClick={onClick}
      end={(
        <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums text-fg-subtle">
          {look && <><RunDot state={look.state} className="h-1.5 w-1.5" /><span className="sr-only">{look.word ?? look.state}</span></>}
          {automation.enabled && automationShortTime(Math.max(automation.nextRunAt, now), now)}
        </span>
      )}
    />
  )
}

/**
 * The automations: what comes up and what wants a look, a page for each to change in place, and one to make another.
 * Laid out like Settings and Projects, with the pages in a list on the left.
 */
export function InboxAutomationsDialog(): JSX.Element {
  const { open, editId } = useInboxAutomations((state) => state.manager)
  const closeManager = useInboxAutomations((state) => state.closeManager)
  const automations = useInboxAutomations((state) => state.automations)
  const loaded = useInboxAutomations((state) => state.loaded)
  const [view, setView] = useState<View>({ kind: 'overview' })
  // Kept while the dialog is closed: a look at a thread must not cost what was written.
  const [draft, setDraft] = useState<AutomationDraft>(emptyAutomationDraft)
  const escape = useRef<(() => boolean) | null>(null)
  const leaving = useRef(false)
  const navRef = useRef<HTMLElement>(null)
  const now = useNow()

  useLayoutEffect(() => {
    if (!open) return
    leaving.current = false
    setView(editId ? { kind: 'page', id: editId } : { kind: 'overview' })
  }, [open, editId])

  const sorted = useMemo(() => [...automations].sort((a, b) => automationName(a).localeCompare(automationName(b))), [automations])
  const groups = [
    { label: 'On', items: sorted.filter((item) => item.enabled) },
    { label: 'Paused', items: sorted.filter((item) => !item.enabled) },
  ].filter((group) => group.items.length > 0)
  // The page of one that is gone gives way to the overview, and without any there is only one thing to do.
  const automation = view.kind === 'page' ? automations.find((item) => item.id === view.id) : undefined
  const shown = loaded && automations.length === 0 ? 'new' : view.kind === 'page' && !automation ? 'overview' : view.kind

  const openThread = (threadId: string): void => {
    leaving.current = true
    closeManager()
    goToThread(threadId)
  }
  const onNavKey = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const rows = Array.from(navRef.current?.querySelectorAll<HTMLElement>('[data-nav]') ?? [])
    const at = rows.indexOf(document.activeElement as HTMLElement)
    rows[Math.min(Math.max(at + (event.key === 'ArrowDown' ? 1 : -1), 0), rows.length - 1)]?.focus()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) closeManager() }}>
      <DialogContent
        data-testid="inbox-automations"
        className="flex h-[min(42rem,var(--dialog-room))] w-[calc(100vw-3rem)] max-w-[60rem] overflow-hidden rounded-2xl border-line p-0"
        // Escape first closes what is open on the page; the next one closes the dialog.
        onEscapeKeyDown={(event) => {
          if (document.activeElement?.hasAttribute('data-own-escape') || escape.current?.()) event.preventDefault()
        }}
        // A thread that was opened has the keyboard next.
        onCloseAutoFocus={(event) => { if (leaving.current) event.preventDefault() }}
      >
        <DialogTitle className="sr-only">Automations</DialogTitle>
        <DialogDescription className="sr-only">Messages that start a new thread on a schedule.</DialogDescription>
        <nav ref={navRef} aria-label="Automations" onKeyDown={onNavKey} className="flex w-56 shrink-0 flex-col border-r border-line bg-panel p-3">
          <NavRow
            testId="automation-nav-overview"
            current={shown === 'overview'}
            icon={<CalendarClock aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />}
            label="Coming up"
            onClick={() => setView({ kind: 'overview' })}
          />
          <div data-testid="inbox-automation-list" className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-1">
            {groups.map((group) => (
              <div key={group.label} role="group" aria-label={group.label} className="contents">
                <div className="shrink-0 px-2.5 pb-1.5 pt-3 text-[11px] font-medium text-fg-subtle">{group.label}</div>
                {group.items.map((item) => (
                  <AutomationNavRow key={item.id} automation={item} current={shown === 'page' && automation?.id === item.id} now={now} onClick={() => setView({ kind: 'page', id: item.id })} />
                ))}
              </div>
            ))}
          </div>
          <NavRow
            testId="automation-nav-new"
            current={shown === 'new'}
            icon={<Plus aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />}
            label="New automation"
            onClick={() => setView({ kind: 'new' })}
          />
        </nav>
        {shown === 'overview' && loaded && <AutomationOverview automations={automations} now={now} onOpen={(id) => setView({ kind: 'page', id })} onOpenThread={openThread} />}
        {shown === 'new' && (
          <NewAutomation
            draft={draft}
            onChange={setDraft}
            escape={escape}
            first={automations.length === 0}
            onCreated={(made) => {
              setDraft(emptyAutomationDraft())
              setView({ kind: 'page', id: made.id })
            }}
          />
        )}
        {shown === 'page' && automation && (
          <AutomationPage key={automation.id} automation={automation} now={now} escape={escape} onOpenThread={openThread} onDeleted={() => setView({ kind: 'overview' })} />
        )}
      </DialogContent>
    </Dialog>
  )
}
