import { useState } from 'react'
import { upcomingAutomationRuns, type InboxAutomation } from '@shared/automations'
import { automationRunViews, type AutomationRunState, type AutomationRunView } from '@/lib/automation-runs'
import { automationShortTime, automationTimeLabel } from '@/lib/automations'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

const RUNS_SHOWN = 8
const RHYTHM_PAST = 10
const RHYTHM_NEXT = 3
const FAR = 60 * 86_400_000

const DOT: Record<AutomationRunState, string> = {
  working: 'border-[1.5px] border-accent border-r-transparent motion-safe:animate-spin',
  attention: 'bg-accent',
  done: 'bg-ok',
  failed: 'bg-danger',
  skipped: 'border-[1.5px] border-dashed border-fg-subtle',
  gone: 'bg-fg-subtle/50',
}
const STATE_NAME: Record<AutomationRunState, string> = {
  working: 'Working', attention: 'Needs you', done: 'Done', failed: 'Failed', skipped: 'Skipped', gone: 'Thread gone',
}
const WORD_TONE: Partial<Record<AutomationRunState, string>> = { attention: 'text-accent', failed: 'text-danger' }

/** How a run went, as a dot. It is decoration: what it says stands beside it in words. */
export function RunDot({ state, className }: { state: AutomationRunState; className?: string }): JSX.Element {
  return <span aria-hidden title={STATE_NAME[state]} className={cn('h-2 w-2 shrink-0 rounded-full', DOT[state], className)} />
}

/** The latest runs as dots up to now, and the next ones as rings after it. */
function Rhythm({ automation, runs, now }: { automation: InboxAutomation; runs: readonly AutomationRunView[]; now: number }): JSX.Element {
  const past = runs.slice(0, RHYTHM_PAST).reverse()
  const next = upcomingAutomationRuns(automation, now, now + FAR, RHYTHM_NEXT)
  const said = `${past.length === 0 ? 'No runs yet' : `The last ${past.length === 1 ? 'run' : `${past.length} runs`}: ${past.map((run) => STATE_NAME[run.state].toLowerCase()).join(', ')}`}. ${next[0] ? `Next ${automationTimeLabel(next[0], now)}.` : 'Paused.'}`
  return (
    <div role="img" aria-label={said} data-testid="automation-rhythm" className="flex items-start pt-1">
      {past.map((run) => (
        <span key={run.key} title={`${run.title}, ${automationTimeLabel(run.at, now, true)}`} className="relative flex h-4 w-6 shrink-0 items-center justify-center before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-line-strong">
          <span className="relative flex rounded-full bg-elevated p-[3px]"><RunDot state={run.state} /></span>
        </span>
      ))}
      <span className="flex w-10 shrink-0 flex-col items-center">
        <span className="h-4 w-0.5 rounded-full bg-fg-muted" />
        <span className="pt-1 text-[11px] text-fg-muted">Now</span>
      </span>
      {next.map((at) => (
        <span key={at} title={automationTimeLabel(at, now)} className="flex w-14 shrink-0 flex-col items-center">
          <span className="relative flex h-4 w-full items-center justify-center before:absolute before:inset-x-0 before:top-1/2 before:border-t before:border-dashed before:border-line-strong">
            <span className="relative flex bg-elevated p-[3px]"><span className="h-2 w-2 rounded-full border-[1.5px] border-accent" /></span>
          </span>
          <span className="pt-1 text-[11px] tabular-nums text-fg-subtle">{automationShortTime(at, now)}</span>
        </span>
      ))}
      {next.length === 0 && <span className="pl-1 text-[12px] leading-4 text-fg-subtle">Paused</span>}
    </div>
  )
}

const ROW = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[13px]'

function RunRow({ run, now, onOpen }: { run: AutomationRunView; now: number; onOpen: (threadId: string) => void }): JSX.Element {
  const { threadId } = run
  const inside = (
    <>
      <RunDot state={run.state} />
      <span className={cn('min-w-0 flex-1 truncate', run.state === 'skipped' || run.state === 'gone' ? 'text-fg-subtle' : run.unread ? 'font-medium text-fg' : 'text-fg')}>
        {run.title}
        {run.state === 'done' && <span className="sr-only">, done</span>}
      </span>
      {run.word && <span className={cn('shrink-0 text-[12px] text-fg-muted', WORD_TONE[run.state])}>{run.word}</span>}
      <span className="shrink-0 text-[11.5px] tabular-nums text-fg-subtle">{automationTimeLabel(run.at, now, true)}</span>
    </>
  )
  return threadId
    ? <button type="button" data-testid="automation-run-row" data-state={run.state} title="Open the thread" onClick={() => onOpen(threadId)} className={cn(ROW, 'transition-colors hover:bg-hover')}>{inside}</button>
    : <div data-testid="automation-run-row" data-state={run.state} title={run.title} className={ROW}>{inside}</div>
}

/** What became of an automation's runs: the rhythm of them, and a line for each that leads to its thread. */
export function AutomationRuns({ automation, now, onOpenThread }: { automation: InboxAutomation; now: number; onOpenThread: (threadId: string) => void }): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  const runs = automationRunViews(automation, threads)
  const [all, setAll] = useState(false)
  const shown = all ? runs : runs.slice(0, RUNS_SHOWN)
  return (
    <section data-testid="automation-runs">
      <h3 className="mb-2 mt-6 text-[13px] font-semibold text-fg">
        Runs
        {automation.runs > 0 && <span className="pl-1.5 text-[11.5px] font-normal tabular-nums text-fg-subtle">{automation.runs}</span>}
      </h3>
      {(runs.length > 0 || automation.enabled) && <Rhythm automation={automation} runs={runs} now={now} />}
      {runs.length === 0
        ? <p className="mt-3 text-[13px] text-fg-muted">It has not run yet. Each run shows up here.</p>
        : (
            <div className="-mx-2.5 mt-2.5">
              {shown.map((run) => <RunRow key={run.key} run={run} now={now} onOpen={onOpenThread} />)}
              {runs.length > shown.length && (
                <button type="button" data-testid="automation-runs-more" onClick={() => setAll(true)} className={cn(ROW, 'text-fg-muted transition-colors hover:bg-hover hover:text-fg')}>
                  Show {runs.length - shown.length} more
                </button>
              )}
            </div>
          )}
    </section>
  )
}
