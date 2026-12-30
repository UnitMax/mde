import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Image, Layers, RefreshCw, Terminal, X } from 'lucide-react'
import { ElapsedTime } from '@/components/ElapsedTime'
import { useChipClass, useComposerSize } from '@/components/inbox/composer-toolbar'
import { useBackgroundTasks, type BackgroundTasks } from '@/components/inbox/use-background-tasks'
import { cn } from '@/lib/utils'
import { windowSettings } from '@/lib/window-settings'

const HIDE_UNAVAILABLE_KEY = 'mde.background-tasks-hide-unavailable'

function unavailableHidden(): boolean {
  try { return windowSettings.getItem(HIDE_UNAVAILABLE_KEY) === 'true' } catch { return false }
}

const KINDS = {
  shell: { Icon: Terminal, label: 'Shell process' },
  image: { Icon: Image, label: 'Image generation' },
} as const

/**
 * The tasks OpenCode is running for this thread and its subagents, other than the subagents themselves, as a chip of the status line under the message
 * box: a live dot and how many are running ("2 running", only the number in a tight box). It opens their list as a card above it, each with how long
 * it has been going. Nothing is drawn while there are none.
 */
export function ChatBackgroundTasks({ threadId, watched }: { threadId: string; watched?: BackgroundTasks }): JSX.Element | null {
  // The thread view watches the list for its subagent rows too and hands it down; on its own this watches it itself.
  const own = useBackgroundTasks(watched ? null : threadId)
  const { snapshot, error, refresh } = watched ?? own
  const [stopping, setStopping] = useState<string>()
  const [stopError, setStopError] = useState<string>()
  const stop = async (taskId: string) => {
    setStopping(taskId)
    setStopError(undefined)
    try {
      await window.api.chat.stopBackgroundTask({ threadId, taskId })
    } catch (reason) {
      setStopError(reason instanceof Error ? reason.message : 'Could not stop the background task.')
    } finally {
      setStopping(undefined)
      refresh()
    }
  }
  const [open, setOpen] = useState(false)
  const [hideUnavailable, setHideUnavailable] = useState(unavailableHidden)
  const listId = useId()
  const chip = useChipClass()
  const size = useComposerSize()
  const rootRef = useRef<HTMLDivElement>(null)
  // The card closes on a press outside it or on Escape, as the status line's menus do.
  useEffect(() => {
    if (!open) return undefined
    const away = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  // Subagents have their own count in the thread header, their list and their rows in the conversation, so they are
  // left out here: this is for the shells and image jobs that have no other place. The thread view still reads them
  // from the same list, to tell when a subagent ended without an answer.
  const tasks = (snapshot?.tasks ?? []).filter((task) => task.kind !== 'subagent')
  const unavailable = Boolean(error) || snapshot?.supported === false
  if (!snapshot && !error) return null
  if (unavailable && tasks.length === 0 && hideUnavailable) return null
  if (!unavailable && tasks.length === 0 && !open) return null
  const summary = unavailable ? 'Background task status unavailable' : `${tasks.length} background ${tasks.length === 1 ? 'task' : 'tasks'} running`
  const short = unavailable ? (tasks.length > 0 ? `${tasks.length} last seen` : 'Tasks unknown') : size === 'tight' ? String(tasks.length) : `${tasks.length} running`
  // What is running, so that the closed chip says more than a number.
  const preview = !unavailable ? tasks.map((task) => task.title).join(', ') : ''
  return (
    <div ref={rootRef} data-testid="chat-background-tasks" className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={summary}
        title={`${preview ? `${preview}. ` : ''}Tasks reported by OpenCode for this thread and its subagents`}
        onClick={() => { setOpen(!open); if (!open) refresh() }}
        className={cn(chip, 'shrink-0 px-1.5', open && 'bg-hover text-fg', !unavailable && 'text-fg')}
      >
        {unavailable
          ? <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-warn" />
          : <span aria-hidden className={cn('mx-[3px] h-[7px] w-[7px] shrink-0 rounded-full bg-accent ring-[3px] ring-accent/20')} />}
        <span aria-live="polite" className="whitespace-nowrap tabular-nums">{short}</span>
      </button>
      {open && <div
        id={listId}
        role="region"
        aria-label="Background tasks"
        className="soft-card absolute bottom-full left-0 z-30 mb-2 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-elevated p-1.5"
      >
        <p className="px-2 pb-1 pt-0.5 text-[11px] text-fg-subtle">Running in the background</p>
        {unavailable && <div className="mb-1 px-2 text-xs text-fg-muted">
          <p role={error ? 'alert' : undefined} className="leading-relaxed">
            {error ?? 'This OpenCode version cannot list background tasks. Update OpenCode to enable tracking.'}
            {error && tasks.length > 0 && ' The tasks below were last seen running; their current status is unknown.'}
          </p>
          {/* The ways out sit together under the reason, lined up with its text. */}
          <div className="-ml-1.5 mt-1.5 flex items-center gap-1">
            <button type="button" onClick={refresh} className="flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-accent transition-colors hover:bg-hover">
              <RefreshCw aria-hidden className="h-3 w-3" />Retry
            </button>
            {tasks.length === 0 && <button
              type="button"
              aria-label="Hide unavailable background task message"
              title="Hide this message. Running tasks will still appear when tracking is available."
              onClick={() => {
                setHideUnavailable(true)
                setOpen(false)
                try { windowSettings.setItem(HIDE_UNAVAILABLE_KEY, 'true') } catch { /* Still hidden for this view when storage is unavailable. */ }
              }}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-fg-muted transition-colors hover:bg-hover hover:text-fg"
            ><X aria-hidden className="h-3 w-3" />Hide</button>}
          </div>
        </div>}
        {stopError && <p role="alert" className="px-2 py-1 text-xs text-warn">{stopError}</p>}
        {tasks.length > 0 ? <ul className="max-h-60 overflow-y-auto" aria-label="Running background tasks">
          {tasks.map((task) => {
            const { Icon, label } = KINDS[task.kind as keyof typeof KINDS] ?? { Icon: Layers, label: 'Task' }
            const shell = task.kind === 'shell'
            return <li
              key={task.id}
              className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover/60"
              title={task.startedAt ? `${label}, started ${new Date(task.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : label}
            >
              <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
              <div className="min-w-0 flex-1">
                <p className={cn('break-words text-xs leading-relaxed text-fg', shell && 'inbox-code-font')}>
                  <span className="sr-only">{label}: </span>{task.title}
                  {task.persistent && <span className="ml-1.5 font-sans text-[11px] text-fg-muted">Persistent</span>}
                </p>
                {task.command && task.command !== task.title && <p className="inbox-code-font line-clamp-2 break-all text-[11px] text-fg-muted" title={task.command}>{task.command}</p>}
              </div>
              {task.startedAt ? <ElapsedTime since={task.startedAt} className="mt-0.5 shrink-0 text-[11px] text-fg-subtle" /> : null}
              {!unavailable && <button
                type="button"
                aria-label={`Stop ${task.title}`}
                disabled={stopping !== undefined}
                onClick={() => void stop(task.id)}
                className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
              >{stopping === task.id ? 'Stopping…' : 'Stop'}</button>}
            </li>
          })}
        </ul> : !unavailable && <p role="status" className="px-2 pb-1 text-xs text-fg-muted">No background tasks running.</p>}
      </div>}
    </div>
  )
}
