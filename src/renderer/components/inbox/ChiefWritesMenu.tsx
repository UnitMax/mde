import { CHIEF_TOPICS, type ChiefTopic } from '@shared/chief'
import type { InboxThread } from '@shared/types'
import { HoverChevron, useChipClass } from '@/components/inbox/composer-toolbar'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

const TOPICS: Record<ChiefTopic, { label: string; detail: string }> = {
  reports: { label: 'What it sent off', detail: 'When a thread you let it start or message is done, failed or asks.' },
  alerts: { label: 'Threads that stand still', detail: 'When one waits for you for 15 minutes, or failed and you have not looked.' },
  morning: { label: 'Morning briefing', detail: 'Once a day between 8 and 12, if anything happened since the day before.' },
}

/** What the chief of staff writes about without being asked, under its message box. */
export function ChiefWritesMenu({ chief }: { chief: InboxThread }): JSX.Element {
  const chip = useChipClass()
  const muted = chief.chiefWatch?.muted ?? []
  const set = (topic: ChiefTopic, on: boolean): void => {
    void window.api.chat.muteChief({ muted: on ? muted.filter((item) => item !== topic) : [...muted, topic] }).then(
      (thread) => { if (thread) useWorkspace.getState().upsertInboxThread(thread) },
      (reason: unknown) => notifyActionError({ label: 'Chief of staff', title: ipcErrorMessage(reason, 'Could not change this.') }),
    )
  }
  const all = muted.length === 0
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid="chief-writes" className={cn(chip, 'shrink-0 px-1.5')} title="It reads your threads and proposes. Choose what it writes about by itself">
          {all ? 'Writes by itself' : muted.length === CHIEF_TOPICS.length ? 'Only answers' : 'Writes by itself about some things'}
          <HoverChevron />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-72" data-testid="chief-writes-menu">
        <p className="px-[9px] pb-1 pt-1 text-[11px] text-fg-subtle">Writes to you without being asked about</p>
        {CHIEF_TOPICS.map((topic) => (
          <DropdownMenuCheckboxItem
            key={topic}
            data-testid={`chief-writes-${topic}`}
            checked={!muted.includes(topic)}
            onCheckedChange={(on) => set(topic, on === true)}
            onSelect={(event) => event.preventDefault()}
          >
            <span className="min-w-0">
              <span className="block">{TOPICS[topic].label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{TOPICS[topic].detail}</span>
            </span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
