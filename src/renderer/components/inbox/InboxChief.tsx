import { useEffect, useMemo, useState } from 'react'
import { Bot, ClipboardList, LoaderCircle, MailOpen, NotebookPen, Trash2 } from 'lucide-react'
import { CHIEF_TITLE } from '@shared/chief'
import type { MdeMcpStatus } from '@shared/mde-mcp'
import type { InboxThread, OpenCodeModelRef } from '@shared/types'
import { ModelPicker } from '@/components/inbox/ModelPicker'
import { ChiefNotesDialog } from '@/components/inbox/ChiefNotes'
import { DeleteThreadsDialog } from '@/components/inbox/DeleteThreadsDialog'
import { InboxStatusBadge } from '@/components/InboxPanel'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { briefMe, openChief } from '@/lib/chief'
import { inboxProjects, isInboxThreadUnread, shortAge } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { needsYou, needsYouCount, needsYouUrgent, needsYouWords } from '@/lib/needs-you'
import { showSidebar } from '@/lib/go-anywhere-actions'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxDialogs } from '@/store/inbox-dialogs'
import { useWorkspace } from '@/store/workspace'

/** The chief of staff's row above the thread list, and beside it how much needs the person, which opens that list. */
export function InboxChiefRow({ threads, now }: { threads: readonly InboxThread[]; now: number }): JSX.Element {
  const chief = threads.find((thread) => thread.chief)
  const selected = useWorkspace((state) => chief !== undefined && state.selectedInboxThreadId === chief.id)
  const setRead = useWorkspace((state) => state.setInboxThreadRead)
  const starting = useInboxDialogs((state) => state.chief)
  const notes = useInboxDialogs((state) => state.chiefNotes)
  const [deleting, setDeleting] = useState(false)
  const needs = useMemo(() => needsYou(threads), [threads])
  const count = needsYouCount(needs)
  const unread = chief !== undefined && isInboxThreadUnread(chief)
  const busy = chief?.status === 'working' || chief?.status === 'attention'
  return (
    <div className={cn('group flex h-9 shrink-0 items-center rounded-lg border', selected ? 'selected-row' : 'border-transparent hover:bg-hover')}>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={!chief}>
          <button
            type="button"
            data-testid="inbox-chief"
            aria-current={selected || undefined}
            onClick={openChief}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left"
          >
            <Bot aria-hidden="true" className="h-[round(1rem,var(--device-pixel,1px))] w-[round(1rem,var(--device-pixel,1px))] shrink-0 text-accent" />
            <span className={cn('min-w-0 flex-1 truncate text-[13px] text-fg', unread ? 'font-bold' : 'font-medium')}>{chief?.customTitle ?? CHIEF_TITLE}</span>
            {!chief ? <span className="shrink-0 text-[11.5px] text-fg-subtle">Set up</span>
              : busy || chief.status === 'error' ? <InboxStatusBadge thread={chief} elapsed short />
                : <span className="shrink-0 text-[11.5px] tabular-nums text-fg-subtle">{shortAge(chief.lastActivityAt, now)}</span>}
            {unread && <span role="img" aria-label="Unread" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
          </button>
        </ContextMenuTrigger>
        {chief && (
          <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
            <ContextMenuItem disabled={busy} data-testid="inbox-chief-brief" onSelect={() => void briefMe()}>
              <ClipboardList aria-hidden="true" />
              Brief me
            </ContextMenuItem>
            <ContextMenuItem data-testid="inbox-chief-notes" onSelect={() => useInboxDialogs.getState().setChiefNotes(true)}>
              <NotebookPen aria-hidden="true" />
              Notes…
            </ContextMenuItem>
            {unread && (
              <ContextMenuItem onSelect={() => void setRead(chief.id, true)}>
                <MailOpen aria-hidden="true" />
                Mark as read
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem destructive data-testid="inbox-chief-delete" onSelect={() => setDeleting(true)}>
              <Trash2 aria-hidden="true" />
              Delete…
            </ContextMenuItem>
          </ContextMenuContent>
        )}
      </ContextMenu>
      {count > 0 && (
        <button
          type="button"
          data-testid="inbox-chief-needs"
          title={`Needs you: ${needsYouWords(needs)}`}
          aria-label={`Needs you: ${needsYouWords(needs)}`}
          onClick={() => showSidebar('needs')}
          className={cn(
            'mr-1.5 flex h-5 min-w-5 shrink-0 cursor-pointer items-center justify-center rounded-md px-1.5 text-[11.5px] font-medium tabular-nums transition-colors',
            needsYouUrgent(needs) ? 'bg-accent/15 text-accent hover:bg-accent/25' : 'bg-fg/7 text-fg-muted hover:bg-active hover:text-fg',
          )}
        >
          {count}
        </button>
      )}
      {starting && <ChiefDialog onClose={() => useInboxDialogs.getState().setChief(false)} />}
      {notes && chief && <ChiefNotesDialog chief={chief} onClose={() => useInboxDialogs.getState().setChiefNotes(false)} />}
      {deleting && chief && <DeleteThreadsDialog threads={[chief]} onClose={() => setDeleting(false)} />}
    </div>
  )
}

/** Sets the chief of staff up: what it is, its model, and the MDE MCP it needs. */
function ChiefDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const composer = useInboxChat((state) => state.composer)
  const loadOptions = useInboxChat((state) => state.loadOptions)
  // It runs in the OpenCode of the project used last, not in the project.
  const folder = useMemo(() => {
    const projects = inboxProjects(folders).filter((item) => item.target.kind !== 'sandbox')
    return projects.find((item) => item.id === composer.folderId) ?? [...projects].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
  }, [folders, composer.folderId])
  const options = useInboxChat((state) => (folder ? state.options[optionsKey({ folderId: folder.id })] : undefined))
  const [chosen, setChosen] = useState<OpenCodeModelRef | null>(null)
  const model = chosen ?? composer.model ?? null
  const [mcp, setMcp] = useState<MdeMcpStatus | null>(null)
  const [busy, setBusy] = useState<'install' | 'start' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const target = folder?.target
  const distro = target?.kind === 'wsl' ? target.distro : undefined
  const place = useMemo(() => (distro ? { kind: 'wsl' as const, distro } : { kind: 'native' as const }), [distro])

  useEffect(() => { if (folder) void loadOptions({ folderId: folder.id }) }, [folder?.id, loadOptions]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!folder) return
    let gone = false
    window.api.mdeMcp.status(place).then(
      (status) => { if (!gone) setMcp(status) },
      (reason: unknown) => { if (!gone) setError(ipcErrorMessage(reason, 'Could not read OpenCode’s configuration.')) },
    )
    return () => { gone = true }
  }, [folder?.id, place]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (kind: 'install' | 'start', work: () => Promise<void>): Promise<void> => {
    setBusy(kind)
    setError(null)
    try { await work() } catch (reason) {
      setError(ipcErrorMessage(reason, kind === 'install' ? 'Could not install the MDE MCP server.' : 'Could not start the chief of staff.'))
    } finally { setBusy(null) }
  }
  const install = (): Promise<void> => run('install', async () => setMcp(await window.api.mdeMcp.install(place)))
  const start = (): Promise<void> => run('start', async () => {
    if (!folder || !model) return
    const thread = await window.api.chat.startChief({ folderId: folder.id, model })
    const workspace = useWorkspace.getState()
    workspace.upsertInboxThread(thread)
    workspace.selectInboxThread(thread.id)
    onClose()
  })
  const installed = mcp?.state === 'installed'

  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy !== 'start') onClose() }}>
      <DialogContent className="max-w-md" data-testid="chief-dialog">
        <DialogTitle>{CHIEF_TITLE}</DialogTitle>
        <DialogDescription>
          One thread that keeps an overview of all your others. Ask it what needs you, what is running and what came out of it.
        </DialogDescription>
        <ul className="mt-3 list-disc space-y-1 pl-4 text-[12.5px] leading-snug text-fg-muted">
          <li>It reads the messages of your threads, and its model’s provider gets what it reads.</li>
          <li>It can propose new threads, messages, and a second model that checks finished work. Nothing starts or is sent until you approve it.</li>
          <li>It keeps a page of notes on what you tell it to remember, which you can read and change.</li>
          <li>It writes to you when what it sent off is done, when a thread waits long or failed, and with a morning briefing. Each can be turned off under its message box.</li>
          <li>It cannot edit, run commands or answer permissions.</li>
          <li>Of sandbox threads it sees the state, never the title or the conversation.</li>
        </ul>
        {!folder ? (
          <p className="mt-4 text-[12.5px] text-fg-muted" data-testid="chief-no-project">Add a project first: the chief of staff runs in the same OpenCode.</p>
        ) : (
          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between gap-3 text-[13px]">
              <span>Model</span>
              <ModelPicker models={options?.status === 'ready' ? options.value.models : []} value={model} disabled={options?.status !== 'ready' || busy !== null} onChange={setChosen} />
            </div>
            {mcp && !installed && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-bg px-3 py-2 text-[12.5px]" data-testid="chief-mcp">
                <span className="min-w-0 text-fg-muted">{mcp.parseError ? `OpenCode’s configuration (${mcp.file}) cannot be read.` : `It sees your threads through the MDE MCP server, added to ${mcp.file}.`}</span>
                <Button size="sm" variant="secondary" data-testid="chief-install" disabled={busy !== null || Boolean(mcp.parseError)} onClick={() => void install()}>
                  {busy === 'install' ? 'Installing…' : mcp.state === 'outdated' ? 'Update' : 'Install'}
                </Button>
              </div>
            )}
          </div>
        )}
        {error && <p role="alert" data-testid="chief-error" className="mt-3 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={busy === 'start'} onClick={onClose}>Cancel</Button>
          <Button size="sm" data-testid="chief-start" disabled={!folder || !model || !installed || busy !== null} onClick={() => void start()}>
            {busy === 'start' && <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
            {busy === 'start' ? 'Starting…' : 'Start with a briefing'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
