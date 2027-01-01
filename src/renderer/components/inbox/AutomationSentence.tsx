import { useEffect, useMemo, useRef } from 'react'
import { Bot, CalendarClock, Check, Folder, FolderGit2, MessageSquarePlus, MessagesSquare } from 'lucide-react'
import type { AutomationSchedule } from '@shared/automations'
import type { ThreadPermissionMode } from '@shared/permission-modes'
import type { OpenCodeModelRef } from '@shared/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ChipPlaceContext } from '@/components/inbox/composer-toolbar'
import { ModelPicker } from '@/components/inbox/ModelPicker'
import { PermissionModePicker } from '@/components/inbox/PermissionModePicker'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { BranchPicker, useInboxGit } from '@/components/inbox/WorktreeBar'
import { automationScheduleLabel } from '@/lib/automations'
import { findModel, orderAgents } from '@/lib/chat'
import { defaultWorktreeBase, inboxProjects } from '@/lib/inbox'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'

/** What an automation runs with, and when. */
export interface AutomationSetup {
  folderId: string
  /** Null while nothing can be chosen yet. */
  agent: string | null
  model: OpenCodeModelRef | null
  permissionMode?: ThreadPermissionMode
  worktree?: { base: string }
  /** Every run goes on in the same thread. */
  sameThread?: true
  schedule: AutomationSchedule
}

export type AutomationSetupPatch = { [Key in keyof AutomationSetup]?: AutomationSetup[Key] | undefined }

const CHIP =
  'inline-flex h-7 min-w-0 max-w-full shrink items-center gap-1.5 rounded-md bg-hover px-2 text-[13px] font-medium text-fg transition-colors ' +
  'hover:bg-active data-[state=open]:bg-active disabled:pointer-events-none disabled:opacity-60'

/**
 * When, where and with what an automation runs, as one sentence whose parts are changed by clicking them:
 * "Weekdays at 9:00 in mde with Build, Opus, asking first, in the project folder".
 */
export function AutomationSentence({ setup, onChange, scheduleOpen, onToggleSchedule }: {
  setup: AutomationSetup
  onChange: (patch: AutomationSetupPatch) => void
  /** The schedule is edited under the sentence, where there is room for it. */
  scheduleOpen: boolean
  onToggleSchedule: () => void
}): JSX.Element {
  const { folderId, agent, model, worktree } = setup
  const folders = useInboxChat((state) => state.folders)
  const options = useInboxChat((state) => state.options[optionsKey({ folderId })])
  const loadOptions = useInboxChat((state) => state.loadOptions)
  const folder = folders.find((item) => item.id === folderId)
  const [git, reloadGit, gitLoading] = useInboxGit(folder?.id, 'automation')
  useEffect(() => {
    if (folder) void loadOptions({ folderId: folder.id })
  }, [folder?.id, loadOptions]) // eslint-disable-line react-hooks/exhaustive-deps

  const projects = useMemo(() => {
    const list = inboxProjects(folders).sort((a, b) => a.name.localeCompare(b.name))
    // One made in a worktree's folder on the New thread page keeps that as a choice.
    return folder?.worktree ? [folder, ...list] : list
  }, [folders, folder])
  const ready = options?.status === 'ready' ? options.value : null
  const agents = useMemo(() => orderAgents(ready?.agents ?? []), [ready])
  const agentMissing = Boolean(ready && agent && !agents.some((item) => item.id === agent))
  const modelMissing = Boolean(ready && model && !findModel(ready.models, model))
  const defaultBase = git && !folder?.worktree ? defaultWorktreeBase(git) : null
  const noWorktree = folder?.worktree ? 'This is a worktree already.' : gitLoading ? 'Reading the project…' : git ? 'This repository has no branches yet.' : 'This project is not a Git repository.'
  const baseMissing = Boolean(worktree && git && !gitLoading && !git.branches.some((branch) => branch.name === worktree.base))

  // Of two projects chosen in a row, the later one counts, whichever is read first.
  const choosing = useRef(0)
  useEffect(() => () => { choosing.current += 1 }, [])
  const chooseProject = async (id: string): Promise<void> => {
    const turn = ++choosing.current
    if (id === folderId) return
    if (!worktree) return onChange({ folderId: id })
    // A branch belongs to its repository: the other project's own takes its place.
    const info = await Promise.resolve().then(() => window.api.inbox.gitInfo({ folderId: id })).catch(() => null)
    if (turn !== choosing.current) return
    const base = info?.repository ? defaultWorktreeBase(info) : null
    onChange({ folderId: id, worktree: base ? { base } : undefined })
  }

  return (
    <div data-testid="automation-sentence">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-[13px] text-fg-muted">
        <button
          type="button"
          data-testid="automation-schedule"
          aria-expanded={scheduleOpen}
          title="Change when it runs"
          onClick={onToggleSchedule}
          className={cn(CHIP, 'bg-accent/10 text-accent hover:bg-accent/20', scheduleOpen && 'bg-accent/20')}
        >
          <CalendarClock aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{automationScheduleLabel(setup.schedule)}</span>
        </button>
        <span>in</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" data-testid="automation-project" title={folder?.directory ?? 'Its project was removed from the Inbox'} aria-label={`Project: ${folder?.name ?? 'removed'}`} className={cn(CHIP, !folder && 'text-danger')}>
              <ProjectIcon icon={folder?.icon} name={folder?.name} size="sm" />
              <span className="truncate">{folder?.name ?? 'Removed project'}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
            {projects.map((item) => (
              <DropdownMenuItem key={item.id} title={item.directory} data-testid={`automation-project-${item.id}`} onSelect={() => void chooseProject(item.id)}>
                <ProjectIcon icon={item.icon} name={item.name} size="sm" />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {item.id === folderId && <Check aria-hidden className="text-accent" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span>with</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!ready}>
            <button type="button" data-testid="automation-agent" title="The agent" aria-label={`Agent: ${agent ?? 'none'}`} className={cn(CHIP, agentMissing && 'text-danger')}>
              <Bot aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
              <span className="truncate">{agents.find((item) => item.id === agent)?.name ?? agent ?? 'Agent'}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
            {agents.map((item) => (
              <DropdownMenuItem key={item.id} data-testid={`automation-agent-${item.id}`} onSelect={() => onChange({ agent: item.id })}>
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {item.id === agent && <Check aria-hidden className="text-accent" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <ModelPicker models={ready?.models ?? []} value={model} disabled={!ready} onChange={(next) => onChange({ model: next })} className={cn(CHIP, 'pr-2 [&>svg:last-child]:hidden', modelMissing && '[&_span]:text-danger')} />
        <ChipPlaceContext.Provider value="status">
          <PermissionModePicker value={setup.permissionMode ?? 'default'} onChange={(mode) => onChange({ permissionMode: mode })} named className={CHIP} />
        </ChipPlaceContext.Provider>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" data-testid="automation-place" aria-label={`Where each run works: ${worktree ? 'a new worktree' : 'the project folder'}`} className={CHIP}>
              {worktree ? <FolderGit2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" /> : <Folder aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
              <span className="truncate">{worktree ? 'New worktree' : folder?.worktree ? 'Worktree' : 'Project folder'}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuItem tall data-testid="automation-place-folder" onSelect={() => onChange({ worktree: undefined })}>
              <span className="min-w-0 flex-1">
                <span className="block">Project folder</span>
                <span className="block text-[11px] leading-snug text-fg-subtle">Work in the folder as it is, on its current branch.</span>
              </span>
              {!worktree && <Check aria-hidden className="mt-0.5 text-accent" />}
            </DropdownMenuItem>
            <DropdownMenuItem tall disabled={!worktree && !defaultBase} data-testid="automation-place-worktree" onSelect={() => { if (!worktree && defaultBase) onChange({ worktree: { base: defaultBase } }) }}>
              <span className="min-w-0 flex-1">
                <span className="block">New worktree</span>
                <span className="block text-[11px] leading-snug text-fg-subtle">{!worktree && !defaultBase ? noWorktree : setup.sameThread ? 'Its thread gets a new branch in a checkout of its own.' : 'Each run gets a new branch in a checkout of its own.'}</span>
              </span>
              {worktree && <Check aria-hidden className="mt-0.5 text-accent" />}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {worktree && (
          <BranchPicker
            branches={git?.branches ?? []}
            current={git?.branch ?? null}
            value={worktree.base}
            onChange={(base) => onChange({ worktree: { base } })}
            {...(git ? { folderId, onFetched: reloadGit } : {})}
            disabled={!git}
            className={cn(CHIP, '[&>svg:last-child]:hidden', baseMissing && 'text-danger')}
          />
        )}
        <span>in</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" data-testid="automation-thread" aria-label={`Where each run is written: ${setup.sameThread ? 'the same thread' : 'a new thread'}`} className={CHIP}>
              {setup.sameThread ? <MessagesSquare aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" /> : <MessageSquarePlus aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
              <span className="truncate">{setup.sameThread ? 'The same thread' : 'A new thread'}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuItem tall data-testid="automation-thread-new" onSelect={() => onChange({ sameThread: undefined })}>
              <span className="min-w-0 flex-1">
                <span className="block">A new thread each time</span>
                <span className="block text-[11px] leading-snug text-fg-subtle">Every run starts without knowing the ones before it.</span>
              </span>
              {!setup.sameThread && <Check aria-hidden className="mt-0.5 text-accent" />}
            </DropdownMenuItem>
            <DropdownMenuItem tall data-testid="automation-thread-same" onSelect={() => onChange({ sameThread: true })}>
              <span className="min-w-0 flex-1">
                <span className="block">The same thread</span>
                <span className="block text-[11px] leading-snug text-fg-subtle">Every run goes on where the last one ended and knows what was said. Long threads cost more to run.</span>
              </span>
              {setup.sameThread && <Check aria-hidden className="mt-0.5 text-accent" />}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {(agentMissing || modelMissing || baseMissing) && (
        <p data-testid="automation-missing" className="mt-2 text-[12px] text-danger">
          {`${[agentMissing && 'The agent', modelMissing && 'The model', baseMissing && 'The branch'].filter(Boolean).join(' and ')} is not offered in this project. Choose another.`
            .replace(/^(.*) and (.*) is not/, (_all, first: string, last: string) => `${first} and ${last.toLowerCase()} are not`)}
        </p>
      )}
    </div>
  )
}
