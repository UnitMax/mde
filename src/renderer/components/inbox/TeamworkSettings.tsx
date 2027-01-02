import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { MDE_MCP_MAX_DEPTH, MDE_MCP_SPAWNS_PER_MINUTE } from '@shared/mde-mcp'
import { THREAD_HOPS_LIMIT, type ThreadMessageSettings, type ThreadMessageSettingsUpdate, type ThreadReadsRevoke } from '@shared/thread-links'
import type { InboxThread } from '@shared/types'
import { SettingRow, SettingsGroup } from '@/components/settings/settings-ui'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { threadDisplayTitle } from '@/lib/toasts'
import { useWorkspace } from '@/store/workspace'

type Ability = 'start' | 'read' | 'messages'

const ABILITIES: { [K in Ability]: { title: string; description: string; keywords: string; choices: [ThreadMessageSettings[K], string][] } } = {
  start: {
    title: 'Start new threads',
    description: 'A new thread has the same permissions as the one that started it. You see it in the Inbox like your own.',
    keywords: 'agent thread create spawn teamwork mcp permission security never',
    choices: [['allow', 'Allowed'], ['never', 'Never']],
  },
  read: {
    title: 'Read other threads',
    description: 'What you and the agent wrote there, without tool calls. It goes to the model provider of the thread that reads it.',
    keywords: 'agent thread ask approval teamwork mcp permission security never access',
    choices: [['ask', 'Ask me for each thread'], ['never', 'Never']],
  },
  messages: {
    title: 'Send messages to other threads',
    description: 'A message starts the other thread’s agent. It is marked as not written by you.',
    keywords: 'agent thread message send ask approval teamwork mcp permission security never',
    choices: [['ask', 'Ask me first'], ['send', 'Send without asking'], ['never', 'Never']],
  },
}

const RULES = [
  'Agents cannot answer the permission requests of another thread.',
  'You are always asked about a message when the other thread may do more without asking than the sender, or when MDE cannot tell.',
  `You are also asked after ${THREAD_HOPS_LIMIT} messages between agents in a row.`,
  'Parked threads can be read, but not written to. Threads in sandboxes are out of reach.',
  'When you stop an agent, messages for it wait until you write in that thread.',
  `Agents start at most ${MDE_MCP_SPAWNS_PER_MINUTE} threads a minute, and a started thread can start others up to ${MDE_MCP_MAX_DEPTH} levels deep.`,
]

/** Settings → MDE MCP: what agents may do with other threads, what the person let each of them read, and what always holds. */
export function TeamworkSettings(): JSX.Element {
  const [settings, setSettings] = useState<ThreadMessageSettings | null>(null)
  const [error, setError] = useState<{ at: Ability; text: string } | null>(null)

  useEffect(() => {
    let live = true
    window.api.mdeMcp.threadSettings()
      .then((value) => { if (live) setSettings(value) })
      .catch((failure: unknown) => { if (live) setError({ at: 'start', text: ipcErrorMessage(failure, 'MDE could not read these settings.') }) })
    return () => { live = false }
  }, [])

  const change = async (at: Ability, update: ThreadMessageSettingsUpdate): Promise<void> => {
    setError(null)
    try {
      setSettings(await window.api.mdeMcp.setThreadSettings(update))
    } catch (failure) {
      setError({ at, text: ipcErrorMessage(failure, 'MDE could not change this setting.') })
    }
  }

  const until = settings?.messages === 'ask' && settings.allowedUntil !== null
    ? new Date(settings.allowedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null
  const row = (ability: Ability, testId: string): JSX.Element => {
    const { title, description, keywords, choices } = ABILITIES[ability]
    return (
      <SettingRow testId={testId} title={title} description={description} keywords={keywords} control={
        <Select value={settings?.[ability] ?? ''} disabled={!settings} onValueChange={(value) => void change(ability, { [ability]: value })}>
          <SelectTrigger id={testId} className="w-56" data-testid={`${testId}-select`} aria-label={title}>
            <SelectValue placeholder="…" />
          </SelectTrigger>
          <SelectContent>
            {choices.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      }>
        {ability === 'messages' && until && (
          <p className="mt-1 flex items-center gap-2 text-[11px] text-fg-muted" data-testid="mde-mcp-thread-allowed">
            Messages are sent without asking until {until}.
            <Button type="button" variant="ghost" size="sm" onClick={() => void change('messages', { allowedUntil: null })}>
              Ask again now
            </Button>
          </p>
        )}
        {error?.at === ability && <p role="alert" className="mt-1 text-[11px] text-danger">{error.text}</p>}
      </SettingRow>
    )
  }

  return (
    <>
      <SettingsGroup title="Teamwork" description="What an agent in one thread may do with your other threads.">
        <SettingRow
          testId="mde-mcp-thread-list"
          title="See your other threads"
          description="Titles, projects, branches and whether they are working. An agent can also be told once when a thread stops."
          keywords="agent thread list watch teamwork mcp permission security"
          control={<span className="text-[12px] text-fg-muted">Always allowed</span>}
        />
        {row('start', 'mde-mcp-thread-start')}
        {row('read', 'mde-mcp-thread-read')}
        {row('messages', 'mde-mcp-thread-messages')}
      </SettingsGroup>
      <SettingsGroup title="Access you’ve given">
        <ThreadReadsSetting off={settings?.read === 'never'} />
      </SettingsGroup>
      <SettingsGroup title="What always holds">
        <SettingRow title="Limits on teamwork" keywords="agent thread rules security permission sandbox parked safety mcp" stacked>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12px] leading-snug text-fg-muted marker:text-fg-subtle" data-testid="mde-mcp-thread-rules">
            {RULES.map((rule) => <li key={rule}>{rule}</li>)}
          </ul>
        </SettingRow>
      </SettingsGroup>
    </>
  )
}

/** A thread's name, which leaves Settings and opens it. */
function ThreadName({ thread }: { thread: InboxThread }): JSX.Element {
  const name = threadDisplayTitle(thread)
  return (
    <button
      type="button"
      title={`Open ${name}`}
      className="min-w-0 cursor-pointer truncate text-left text-[12.5px] text-fg hover:underline"
      onClick={() => {
        useWorkspace.getState().closeSettings()
        useWorkspace.getState().selectInboxThread(thread.id)
      }}
    >
      {name}
    </button>
  )
}

/** The threads that may read others, each with a way to take that back. */
function ThreadReadsSetting({ off }: { off: boolean }): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const readers = threads.filter((thread) => thread.links?.reads)
  const revoke = async (request: ThreadReadsRevoke): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.api.mdeMcp.revokeThreadReads(request)
    } catch (failure) {
      setError(ipcErrorMessage(failure, 'MDE could not take this back.'))
    } finally {
      setBusy(false)
    }
  }
  const remove = (label: string, request: ThreadReadsRevoke): JSX.Element => (
    <Button type="button" variant="ghost" size="sm" className="shrink-0" disabled={busy} aria-label={label} onClick={() => void revoke(request)}>Remove</Button>
  )
  return (
    <SettingRow
      testId="mde-mcp-thread-reads"
      title="Threads that may read others"
      description={readers.length === 0
        ? 'None. A thread appears here once you allow its agent to read another one.'
        : off ? 'Without effect while reading other threads is set to Never.'
          : 'Once removed, the agent has to ask again. What it has read stays in its conversation.'}
      keywords="agent thread access allowed approval revoke remove take back teamwork mcp permission security"
      stacked
    >
      {readers.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {readers.map((thread) => {
            const reads = thread.links!.reads!
            const name = threadDisplayTitle(thread)
            const shown = open === thread.id && reads !== 'all'
            return (
              <li key={thread.id} className="py-1.5" data-testid="mde-mcp-thread-reader">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex min-w-0 flex-1"><ThreadName thread={thread} /></div>
                  {reads === 'all'
                    ? <span className="shrink-0 text-[12px] text-fg-muted">All threads</span>
                    : (
                      <button
                        type="button"
                        aria-expanded={shown}
                        data-testid="mde-mcp-thread-reads-show"
                        className="flex shrink-0 cursor-pointer items-center gap-1 rounded text-[12px] text-fg-muted hover:text-fg"
                        onClick={() => setOpen(shown ? null : thread.id)}
                      >
                        {reads.length === 1 ? '1 thread' : `${reads.length} threads`}
                        <ChevronRight aria-hidden className={`h-[round(0.75rem,var(--device-pixel,1px))] w-[round(0.75rem,var(--device-pixel,1px))] transition-transform motion-reduce:transition-none ${shown ? 'rotate-90' : ''}`} />
                      </button>
                    )}
                  {remove(`Remove what ${name} may read`, { threadId: thread.id })}
                </div>
                {shown && (
                  <ul className="mb-1 ml-1 border-l border-line pl-3">
                    {reads.map((id) => {
                      const other = threads.find((item) => item.id === id)
                      const title = other ? threadDisplayTitle(other) : 'Deleted thread'
                      return (
                        <li key={id} className="flex min-w-0 items-center gap-3" data-testid="mde-mcp-thread-read-item">
                          <div className="flex min-w-0 flex-1">{other ? <ThreadName thread={other} /> : <span className="text-[12.5px] text-fg-muted">{title}</span>}</div>
                          {remove(`${name} may no longer read ${title}`, { threadId: thread.id, readId: id })}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {readers.length > 1 && (
        <div className="mt-1.5 flex justify-end">
          <Button type="button" variant="secondary" size="sm" disabled={busy} data-testid="mde-mcp-thread-reads-clear" onClick={() => void revoke({})}>Remove all</Button>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-[11px] text-danger">{error}</p>}
    </SettingRow>
  )
}
