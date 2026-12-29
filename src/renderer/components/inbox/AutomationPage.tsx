import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { CircleAlert, LoaderCircle, Play, Trash2 } from 'lucide-react'
import { AUTOMATION_NAME_LIMIT, sameAutomationSchedule, type InboxAutomation } from '@shared/automations'
import { PROMPT_TEXT_LIMIT } from '@shared/prompt-text'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { AutomationRuns } from '@/components/inbox/AutomationRuns'
import { ScheduleEditor } from '@/components/inbox/AutomationSchedule'
import { AutomationSentence } from '@/components/inbox/AutomationSentence'
import { InlineName } from '@/components/inbox/InlineName'
import { automationName, automationStatusLine, automationTitle, formSchedule, scheduleForm, type ScheduleForm } from '@/lib/automations'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { useInboxAutomations, type AutomationPatch } from '@/store/inbox-automations'

/** How long a schedule rests before it is saved, so that typing "30" does not first save "every 3 hours". */
const SCHEDULE_SAVE_MS = 500

export const MESSAGE_FIELD =
  'block max-h-72 min-h-24 w-full resize-none field-sizing-content rounded-[10px] border border-line bg-bg px-3 py-2.5 text-[13px] leading-normal text-fg outline-none transition-colors ' +
  'placeholder:text-fg-subtle hover:border-line-strong focus:border-accent/60 focus:ring-2 focus:ring-accent/25'

function useChange(id: string): (patch: AutomationPatch) => void {
  const change = useInboxAutomations((state) => state.change)
  return (patch) => {
    change(id, patch).catch((reason: unknown) => notifyActionError({ label: 'Not saved', title: ipcErrorMessage(reason, 'Could not change the automation.') }))
  }
}

/** The schedule, saved while it is edited: whenever the fields add up to one, and at the latest when they are left. */
function PageSchedule({ automation }: { automation: InboxAutomation }): JSX.Element {
  const change = useChange(automation.id)
  const [form, setForm] = useState<ScheduleForm>(() => scheduleForm(automation.schedule))
  const latest = useRef({ change, form, schedule: automation.schedule })
  latest.current = { change, form, schedule: automation.schedule }
  const touched = useRef(false)
  const save = (): void => {
    if (!touched.current) return
    touched.current = false
    const result = formSchedule(latest.current.form)
    if ('schedule' in result && !sameAutomationSchedule(result.schedule, latest.current.schedule)) latest.current.change({ schedule: result.schedule })
  }
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    if (!touched.current) return undefined
    const timer = window.setTimeout(() => saveRef.current(), SCHEDULE_SAVE_MS)
    return () => window.clearTimeout(timer)
  }, [form])
  useEffect(() => () => saveRef.current(), [])
  return (
    <div className="mt-3 rounded-xl border border-line-strong bg-panel p-3.5">
      <ScheduleEditor form={form} automation={automation} onChange={(next) => { touched.current = true; setForm(next) }} />
    </div>
  )
}

/** The message, saved when the field is left. Not while it is typed: a run could then start with half of it. */
function PageMessage({ automation }: { automation: InboxAutomation }): JSX.Element {
  const change = useChange(automation.id)
  const [draft, setDraft] = useState<string | null>(null)
  const latest = useRef({ change, draft, text: automation.text })
  latest.current = { change, draft, text: automation.text }
  const keep = (): void => {
    const text = latest.current.draft
    latest.current.draft = null
    if (text !== null && text.trim() && text !== latest.current.text) latest.current.change({ text })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => keep(), [])
  const empty = draft !== null && !draft.trim()
  return (
    <section>
      <h3 className="mb-2 mt-5 text-[13px] font-semibold text-fg">Message</h3>
      <textarea
        aria-label="Message"
        data-testid="automation-text"
        maxLength={PROMPT_TEXT_LIMIT}
        value={draft ?? automation.text}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => { keep(); setDraft(null) }}
        className={MESSAGE_FIELD}
      />
      {empty && <p role="status" data-testid="automation-text-empty" className="pt-1.5 text-[12px] text-fg-muted">Every run needs a message. Left empty, the old one stays.</p>}
    </section>
  )
}

/** One automation: its settings as a sentence, its message, and its runs. What is changed is saved at once. */
export function AutomationPage({ automation, now, escape, onOpenThread, onDeleted }: {
  automation: InboxAutomation
  now: number
  /** What Escape closes on the page before it closes the dialog; true when there was something. */
  escape: MutableRefObject<(() => boolean) | null>
  onOpenThread: (threadId: string) => void
  onDeleted: () => void
}): JSX.Element {
  const { id } = automation
  const change = useChange(id)
  const { run, setEnabled, remove } = useInboxAutomations.getState()
  const [scheduling, setScheduling] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState<'run' | 'switch' | 'delete' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const deleteRef = useRef<HTMLButtonElement>(null)
  const name = automationName(automation)

  const stopAsking = (): void => {
    setAsking(false)
    requestAnimationFrame(() => deleteRef.current?.focus())
  }
  useEffect(() => {
    escape.current = () => {
      if (asking) stopAsking()
      else if (scheduling) setScheduling(false)
      else return false
      return true
    }
    return () => { escape.current = null }
  }, [escape, asking, scheduling])

  const act = (kind: 'run' | 'switch' | 'delete', work: () => Promise<unknown>, fallback: string): void => {
    setBusy(kind)
    setError(null)
    work().catch((reason: unknown) => setError(ipcErrorMessage(reason, fallback))).finally(() => setBusy(null))
  }
  const runNow = (): void => act('run', () => run(id), 'Could not start the thread.')
  const problem = error ?? automation.lastError

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="automation-editor">
      <header className="shrink-0 border-b border-line px-5 pb-4 pt-5">
        <div className="flex items-center gap-3 pr-9">
          <Switch
            checked={automation.enabled}
            disabled={busy === 'switch'}
            aria-label={automation.enabled ? `Pause ${name}` : `Turn on ${name}`}
            title={automation.enabled ? 'On. Click to pause.' : 'Paused. Click to turn on.'}
            data-testid="automation-enabled"
            onCheckedChange={(next) => act('switch', () => setEnabled(id, next), 'Could not change the automation.')}
          />
          <InlineName
            label="Name"
            testId="automation-name"
            value={name}
            maxLength={AUTOMATION_NAME_LIMIT}
            // Cleared, it goes by its message again.
            onKeep={(next) => change({ name: next && next !== automationTitle(automation.text) ? next : undefined })}
          />
        </div>
        <div className="mt-3.5">
          <AutomationSentence
            setup={automation}
            scheduleOpen={scheduling}
            onToggleSchedule={() => setScheduling(!scheduling)}
            onChange={({ agent, model, ...patch }) => change({ ...patch, ...(agent ? { agent } : {}), ...(model ? { model } : {}) })}
          />
        </div>
        {scheduling && <PageSchedule automation={automation} />}
        <div className="mt-4 flex items-center gap-3">
          <Button type="button" data-testid="automation-run" disabled={busy !== null} title="Start a thread now and keep the schedule" onClick={runNow}>
            {busy === 'run' ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
            Run now
          </Button>
          <p data-testid="automation-next" className="min-w-0 flex-1 truncate text-[13px] text-fg-muted">{automationStatusLine(automation, now)}</p>
          <Button ref={deleteRef} type="button" variant="ghost" size="icon" data-testid="automation-remove" aria-label={`Delete ${name}`} title="Delete" aria-expanded={asking} className="hover:text-danger" onClick={() => setAsking(!asking)}>
            <Trash2 aria-hidden className="h-4 w-4" />
          </Button>
        </div>
        {asking && (
          <div role="group" aria-label="Delete the automation" data-testid="automation-remove-ask" className="mt-3 flex flex-wrap items-center gap-2 rounded-[10px] border border-danger/50 bg-danger/5 py-2 pl-3.5 pr-2">
            <p className="min-w-48 flex-1 text-[13px] text-fg">Delete this automation? The threads it started stay in the Inbox.</p>
            <Button type="button" variant="ghost" size="sm" autoFocus onClick={stopAsking}>Cancel</Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={busy === 'delete'}
              data-testid="automation-remove-confirm"
              onClick={() => act('delete', () => remove(id).then(onDeleted), 'Could not delete the automation.')}
            >
              Delete
            </Button>
          </div>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        {problem && (
          <div role="alert" data-testid="automation-error" className="mt-4 flex items-center gap-2.5 rounded-[10px] bg-danger/10 py-2 pl-3 pr-2 text-[13px] text-fg">
            <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-danger" />
            <span className="min-w-0 flex-1 break-words">{problem}</span>
            <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={runNow}>Try now</Button>
          </div>
        )}
        <PageMessage automation={automation} />
        <AutomationRuns automation={automation} now={now} onOpenThread={onOpenThread} />
      </div>
    </div>
  )
}
