import { CalendarClock } from 'lucide-react'
import { automationName } from '@/lib/automations'
import { useInboxAutomations } from '@/store/inbox-automations'

/** The mark in the thread list of a thread an automation started, which came without anyone asking for it just then. */
export function AutomationThreadMark({ threadId, automationId }: { threadId: string; automationId: string }): JSX.Element {
  const name = useInboxAutomations((state) => {
    const automation = state.automations.find((item) => item.id === automationId)
    return automation && automationName(automation, 48)
  })
  return (
    <span title={name ? `Started by the automation “${name}”` : 'Started by an automation'} data-testid={`inbox-thread-automation-mark-${threadId}`}>
      <CalendarClock role="img" aria-label="Started by an automation" className="h-3 w-3 shrink-0" />
    </span>
  )
}
