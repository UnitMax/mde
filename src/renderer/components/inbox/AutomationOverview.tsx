import { useMemo, useState } from 'react'
import { upcomingAutomationRuns, type InboxAutomation } from '@shared/automations'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { RunDot } from '@/components/inbox/AutomationRuns'
import { automationRunViews, runToLookAt } from '@/lib/automation-runs'
import { automationName, automationTimeLabel } from '@/lib/automations'
import { clockLabel, weekdayLabel } from '@/lib/time-label'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

const HOUR = 3_600_000
/** From this many runs on the line they are ticks, and from the second number on a band. */
const TICKS_FROM = 15
const BAND_FROM = 61

interface Mark { left: number; label: string }

/** The clock times (every six hours) or the days that fall in what is shown, each where it is on the line. */
function axisMarks(now: number, span: number): Mark[] {
  const start = new Date(now)
  const daily = span > 24 * HOUR
  const marks: Mark[] = [{ left: 0, label: 'Now' }]
  for (let step = 1; step <= 9; step += 1) {
    // Built from the calendar, so a day the clocks change on is as long as it is.
    const at = (daily
      ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + step)
      : new Date(start.getFullYear(), start.getMonth(), start.getDate(), (Math.floor(start.getHours() / 6) + step) * 6)).getTime()
    const left = ((at - now) / span) * 100
    // Too close to "Now" or to the edge, a label has no room.
    if (left > 8 && left < 95) marks.push({ left, label: daily ? weekdayLabel(at) : clockLabel(at) })
  }
  return marks
}

function Track({ runs, now, span, next }: { runs: readonly number[]; now: number; span: number; next: string }): JSX.Element {
  const line = 'before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-line-strong'
  if (runs.length === 0) return <span className={cn('relative flex h-11 flex-1 items-center justify-end', line)}><span className="relative bg-elevated pl-2 text-[11.5px] text-fg-subtle group-hover:bg-hover">{next}</span></span>
  const left = (at: number): string => `${((at - now) / span) * 100}%`
  return (
    <span className={cn('relative h-11 flex-1', line)}>
      {runs.length >= BAND_FROM
        ? <span className="absolute right-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-accent/50" style={{ left: left(runs[0]!) }} />
        : runs.map((at, index) => (
            <span
              key={at}
              style={{ left: left(at) }}
              className={cn('absolute top-1/2 -translate-x-1/2 -translate-y-1/2', runs.length >= TICKS_FROM ? 'h-2 w-0.5 rounded-full bg-accent/60' : cn('h-2 w-2 rounded-full border-[1.5px] border-accent', index === 0 ? 'bg-accent' : 'bg-elevated'))}
            />
          ))}
    </span>
  )
}

/** Everything at once: which runs want a look, and what runs when. */
export function AutomationOverview({ automations, now, onOpen, onOpenThread }: {
  automations: readonly InboxAutomation[]
  now: number
  onOpen: (id: string) => void
  onOpenThread: (threadId: string) => void
}): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  const folders = useInboxChat((state) => state.folders)
  const [week, setWeek] = useState(false)
  const span = (week ? 7 * 24 : 24) * HOUR
  const on = automations.filter((item) => item.enabled).sort((a, b) => a.nextRunAt - b.nextRunAt)
  const paused = automations.length - on.length
  const looks = useMemo(() => automations.flatMap((automation) => {
    const run = runToLookAt(automationRunViews(automation, threads))
    return run ? [{ automation, run }] : []
  }), [automations, threads])
  const marks = axisMarks(now, span)
  const first = on[0]

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-5 pt-5" data-testid="automation-overview">
      <h2 className="pr-9 text-[17px] font-semibold tracking-[-0.01em] text-fg">Coming up</h2>
      <p className="pr-9 pt-0.5 text-[13px] text-fg-muted" data-testid="automation-overview-next">
        {first ? <><span className="text-fg">{automationName(first, 60)}</span> runs {automationTimeLabel(Math.max(first.nextRunAt, now), now)}. </> : 'Everything is paused. '}
        Automations run while MDE is open.
      </p>

      {looks.length > 0 && (
        <section data-testid="automation-looks">
          <h3 className="mb-2 mt-6 text-[13px] font-semibold text-fg">Needs a look</h3>
          <div className="overflow-hidden rounded-xl border border-line">
            {looks.map(({ automation, run }) => (
              <button
                key={automation.id}
                type="button"
                data-testid="automation-look"
                title={run.threadId ? 'Open the thread' : 'Open the automation'}
                onClick={() => (run.threadId ? onOpenThread(run.threadId) : onOpen(automation.id))}
                className="flex w-full items-center gap-3 border-line px-3 py-2.5 text-left transition-colors hover:bg-hover [&+&]:border-t"
              >
                <RunDot state={run.state} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-fg">{run.title}</span>
                  <span className="block truncate text-[11.5px] text-fg-subtle">{automationName(automation)} · {automationTimeLabel(run.at, now, true)}</span>
                </span>
                {run.word && <span className={cn('shrink-0 text-[12px]', run.state === 'failed' ? 'text-danger' : 'text-accent')}>{run.word}</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {on.length > 0 && (
        <section>
          <div className="mb-2 mt-6 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-fg">Schedule</h3>
            <div role="radiogroup" aria-label="How far ahead" className="flex gap-0.5 rounded-md border border-line bg-bg p-0.5">
              {[false, true].map((value) => (
                <button key={String(value)} type="button" role="radio" aria-checked={week === value} data-testid={value ? 'automation-span-week' : 'automation-span-day'} onClick={() => setWeek(value)} className={cn('h-6 rounded px-2 text-xs transition-colors', week === value ? 'bg-active text-fg' : 'text-fg-muted hover:text-fg')}>
                  {value ? '7 days' : '24 hours'}
                </button>
              ))}
            </div>
          </div>
          <div aria-hidden data-testid="automation-axis" className="flex gap-3 px-3 pb-1 text-[11px] tabular-nums text-fg-subtle">
            <span className="w-40 shrink-0" />
            <span className="relative h-4 flex-1">
              {marks.map((mark) => <span key={mark.left} style={{ left: `${mark.left}%` }} className={cn('absolute whitespace-nowrap', mark.left > 0 && '-translate-x-1/2')}>{mark.label}</span>)}
            </span>
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            {on.map((automation) => {
              const folder = folders.find((item) => item.id === automation.folderId)
              const next = automationTimeLabel(Math.max(automation.nextRunAt, now), now)
              return (
                <button
                  key={automation.id}
                  type="button"
                  data-testid="automation-lane"
                  aria-label={`${automationName(automation)}, next run ${next}`}
                  title={`Next run ${next}`}
                  onClick={() => onOpen(automation.id)}
                  className="group flex w-full items-center gap-3 border-line px-3 text-left transition-colors hover:bg-hover [&+&]:border-t"
                >
                  <span className="flex w-40 shrink-0 items-center gap-2 text-[13px] text-fg">
                    <ProjectIcon icon={folder?.icon} name={folder?.name} size="sm" className="shrink-0 text-fg-subtle" />
                    <span className="truncate">{automationName(automation)}</span>
                  </span>
                  <Track runs={upcomingAutomationRuns(automation, now, now + span, BAND_FROM)} now={now} span={span} next={next} />
                </button>
              )
            })}
          </div>
        </section>
      )}
      {paused > 0 && on.length > 0 && <p className="pt-3 text-[12px] text-fg-subtle">{paused === 1 ? '1 more is paused.' : `${paused} more are paused.`}</p>}
    </div>
  )
}
