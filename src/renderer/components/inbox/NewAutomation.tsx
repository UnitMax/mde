import { useMemo, useRef, useState, type MutableRefObject, useEffect } from 'react'
import { CalendarPlus, LoaderCircle } from 'lucide-react'
import { AUTOMATION_NAME_LIMIT, type AutomationSchedule, type InboxAutomation } from '@shared/automations'
import { composerChoice } from '@shared/inbox-composer'
import { PROMPT_TEXT_LIMIT } from '@shared/prompt-text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MESSAGE_FIELD } from '@/components/inbox/AutomationPage'
import { ScheduleEditor } from '@/components/inbox/AutomationSchedule'
import { AutomationSentence, type AutomationSetup } from '@/components/inbox/AutomationSentence'
import { automationScheduleLabel, formSchedule, scheduleForm, type ScheduleForm } from '@/lib/automations'
import { findModel, initialChoice } from '@/lib/chat'
import { inboxProjects } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxAutomations } from '@/store/inbox-automations'

/** A new automation as far as it is filled in; what was not chosen follows the last choice made in the Inbox. */
export interface AutomationDraft extends Partial<Omit<AutomationSetup, 'schedule'>> {
  name: string
  text: string
  form: ScheduleForm
}

const DEFAULT_SCHEDULE: AutomationSchedule = { kind: 'daily', time: 540 }

export const emptyAutomationDraft = (): AutomationDraft => ({ name: '', text: '', form: scheduleForm(DEFAULT_SCHEDULE) })

const IDEAS: ReadonlyArray<{ name: string; detail: string; schedule: AutomationSchedule; text: string }> = [
  { name: 'Morning triage', detail: 'Sort what came in since yesterday', schedule: { kind: 'daily', time: 540, days: [1, 2, 3, 4, 5] }, text: 'Read the issues opened since yesterday. Group them by area, and say which three matter most today and why.' },
  { name: 'Watch CI', detail: 'Look into a failed run', schedule: { kind: 'interval', minutes: 30 }, text: 'Check the last CI run on the main branch. If it failed, find the cause and propose a fix. If it passed, answer in one line.' },
  { name: 'Weekly changelog', detail: 'Sum up what was merged', schedule: { kind: 'daily', time: 990, days: [5] }, text: 'Write a short changelog of this week from the merged commits, for people who use the project.' },
  { name: 'Tidy the docs', detail: 'Find what no longer matches the code', schedule: { kind: 'daily', time: 540, days: [1] }, text: 'Compare the docs with the code and list what no longer matches, with the file and line of each.' },
]

/** The page that makes an automation: the same sentence as on an automation's own page, and some ideas to start from. */
export function NewAutomation({ draft, onChange, escape, first, onCreated }: {
  draft: AutomationDraft
  onChange: (draft: AutomationDraft) => void
  escape: MutableRefObject<(() => boolean) | null>
  /** There are no automations yet, so the page says what one is. */
  first: boolean
  onCreated: (automation: InboxAutomation) => void
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const composer = useInboxChat((state) => state.composer)
  const save = useInboxAutomations((state) => state.save)
  const projects = useMemo(() => inboxProjects(folders), [folders])
  const folder = folders.find((item) => item.id === draft.folderId) ?? projects.find((item) => item.id === composer.folderId) ?? projects[0]
  const options = useInboxChat((state) => (folder ? state.options[optionsKey({ folderId: folder.id })] : undefined))
  const [scheduling, setScheduling] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    escape.current = () => {
      if (!scheduling) return false
      setScheduling(false)
      return true
    }
    return () => { escape.current = null }
  }, [escape, scheduling])

  const ready = options?.status === 'ready' ? options.value : null
  const initial = useMemo(() => (ready ? initialChoice(ready, composerChoice(composer, false)) : null), [ready, composer])
  // A choice the project does not offer gives way to one it does.
  const agent = draft.agent && (!ready || ready.agents.some((item) => item.id === draft.agent)) ? draft.agent : initial?.agent ?? null
  const model = draft.model && (!ready || findModel(ready.models, draft.model)) ? draft.model : initial?.model ?? null
  const schedule = formSchedule(draft.form)
  // While the fields add up to nothing, the sentence keeps the last schedule they did.
  const lastSchedule = useRef<AutomationSchedule>(DEFAULT_SCHEDULE)
  if ('schedule' in schedule) lastSchedule.current = schedule.schedule
  const text = draft.text.trim()
  const missing = !text ? 'Write what every run should do.'
    : 'problem' in schedule ? schedule.problem
      : !agent || !model ? (options?.status === 'error' ? options.error : 'Reading the models…')
        : null

  const create = (): void => {
    if (missing || busy || !folder || !agent || !model || 'problem' in schedule) return
    const name = draft.name.trim()
    setBusy(true)
    setError(null)
    save({
      ...(name ? { name } : {}),
      folderId: folder.id,
      text: draft.text,
      agent,
      model,
      ...(draft.permissionMode && draft.permissionMode !== 'default' ? { permissionMode: draft.permissionMode } : {}),
      ...(draft.worktree ? { worktree: draft.worktree } : {}),
      ...(draft.sameThread ? { sameThread: draft.sameThread } : {}),
      schedule: schedule.schedule,
    })
      .then(onCreated, (reason: unknown) => setError(ipcErrorMessage(reason, 'Could not save the automation.')))
      .finally(() => setBusy(false))
  }

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-5 pt-5" data-testid={first ? 'inbox-automations-empty' : 'automation-new'}>
      <h2 className="pr-9 text-[17px] font-semibold tracking-[-0.01em] text-fg">New automation</h2>
      <p className="pr-9 pt-0.5 text-[13px] text-fg-muted">A message that goes to an agent on a schedule, while MDE is open.</p>
      {!folder ? (
        <p className="mt-4 text-[13px] text-fg-muted">Add a project to the Inbox first: every run works in one.</p>
      ) : (
        <>
          <textarea
            ref={messageRef}
            autoFocus
            aria-label="Message"
            placeholder="What should every run do?"
            data-testid="automation-new-text"
            maxLength={PROMPT_TEXT_LIMIT}
            value={draft.text}
            onChange={(event) => onChange({ ...draft, text: event.target.value })}
            className={`${MESSAGE_FIELD} mt-4`}
          />
          <div className="mt-3">
            <AutomationSentence
              setup={{ folderId: folder.id, agent, model, schedule: lastSchedule.current, ...(draft.permissionMode ? { permissionMode: draft.permissionMode } : {}), ...(draft.worktree ? { worktree: draft.worktree } : {}), ...(draft.sameThread ? { sameThread: draft.sameThread } : {}) }}
              scheduleOpen={scheduling}
              onToggleSchedule={() => setScheduling(!scheduling)}
              onChange={({ schedule: _schedule, agent: nextAgent, ...patch }) => onChange({ ...draft, folderId: folder.id, ...patch, ...(nextAgent ? { agent: nextAgent } : {}) })}
            />
          </div>
          {scheduling && (
            <div className="mt-3 rounded-xl border border-line-strong bg-panel p-3.5">
              <ScheduleEditor form={draft.form} onChange={(form) => onChange({ ...draft, form })} />
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <Input
              aria-label="Name"
              placeholder="Name (optional)"
              data-testid="automation-new-name"
              maxLength={AUTOMATION_NAME_LIMIT}
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              className="w-52"
            />
            <Button type="button" data-testid="automation-create" disabled={busy || missing !== null} title={missing ?? undefined} onClick={create}>
              {busy ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" /> : <CalendarPlus aria-hidden className="h-3.5 w-3.5" />}
              Create
            </Button>
            {text && missing && <span role="status" className="min-w-0 flex-1 text-[12px] text-fg-muted">{missing}</span>}
          </div>
          {error && <p role="alert" data-testid="automation-new-error" className="mt-2.5 text-[12px] text-danger">{error}</p>}
          <h3 className="mb-2 mt-7 text-[13px] font-semibold text-fg">Ideas to start from</h3>
          <div className="grid grid-cols-2 gap-2">
            {IDEAS.map((idea) => (
              <button
                key={idea.name}
                type="button"
                data-testid="automation-idea"
                title="Fill in the form with this"
                onClick={() => {
                  onChange({ ...draft, name: idea.name, text: idea.text, form: scheduleForm(idea.schedule) })
                  messageRef.current?.focus()
                }}
                className="min-w-0 rounded-[10px] border border-line px-3 py-2.5 text-left transition-colors hover:bg-hover"
              >
                <span className="block truncate text-[13px] text-fg">{idea.name}</span>
                <span className="block truncate text-[11.5px] text-fg-subtle">{idea.detail}</span>
                <span className="block truncate pt-1 text-[11.5px] text-accent">{automationScheduleLabel(idea.schedule)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
