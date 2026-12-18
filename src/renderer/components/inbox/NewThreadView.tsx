import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, ChevronDown, FolderCog, FolderPlus, Trash2 } from 'lucide-react'
import type { ChatDraftChoice, ChatModel, InboxFolder, InboxGitBranch, OpenCodeModelRef } from '@shared/types'
import { sandboxRecipeId, type SandboxAvailability, type SandboxModelProvider, type SandboxSettings, type SandboxStack, type SandboxSummary } from '@shared/sandbox'
import { worktreeBranchConflict, worktreeBranchProblem } from '@shared/worktree-branch'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AddInboxFolderDialog } from '@/components/inbox/AddInboxFolderDialog'
import { ChatComposer, type ChatComposerHandle } from '@/components/inbox/ChatComposer'
import { registerNewThreadInput } from '@/lib/inbox-thread-input'
import { ChipPlaceContext } from '@/components/inbox/composer-toolbar'
import { ComposerBar } from '@/components/inbox/ComposerBar'
import { ComposerDock } from '@/components/inbox/ComposerDock'
import { ModelQuickSwitch } from '@/components/inbox/ModelQuickSwitch'
import { InboxProjectsDialog } from '@/components/inbox/InboxProjectsDialog'
import { McpChip } from '@/components/inbox/McpChip'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { PermissionModePicker } from '@/components/inbox/PermissionModePicker'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useSandboxReviewerProblem } from '@/components/inbox/sandbox-reviewer'
import type { ThreadPermissionMode } from '@shared/permission-modes'
import { nextAutomationRun, type AutomationSchedule, type InboxAutomation } from '@shared/automations'
import { AutomationPicker, useNow } from '@/components/inbox/AutomationSchedule'
import { automationScheduleInSentence, automationScheduleLabel, automationTimeLabel } from '@/lib/automations'
import { useInboxAutomations } from '@/store/inbox-automations'
import { WorktreeBar, useInboxGit, type WorktreeMode } from '@/components/inbox/WorktreeBar'
import { composerChoice, rememberChoice } from '@shared/inbox-composer'
import { findModel, initialChoice } from '@/lib/chat'
import { newThreadCommands } from '@/lib/slash-commands'
import { defaultWorktreeBase, inboxThreadFolder, inboxWorktreeSource } from '@/lib/inbox'
import { optionsKey, useInboxChat, type OptionsState } from '@/store/inbox-chat'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxDrafts, type PageDraft } from '@/store/inbox-drafts'

/** Why the chosen name cannot be used for the new branch, judged from what the page already knows. */
function worktreeBranchError(branches: InboxGitBranch[], name: string): string | null {
  return worktreeBranchProblem(name) ?? worktreeBranchConflict(name, branches.filter((branch) => !branch.remote).map((branch) => branch.name))
}

/** The tooltip of the folder in the heading: where it is and, for a worktree, what it was cut from. */
function folderTitle(folder: InboxFolder, folders: InboxFolder[]): string {
  const place = `${folder.directory}${folder.target.kind === 'wsl' ? ` (${folder.target.distro})` : ''}`
  if (!folder.worktree) return place
  return `Worktree of ${inboxWorktreeSource(folder.worktree, folder.target, folders)}, based on ${folder.worktree.base}\n${place}`
}

/** One folder in the chooser; a worktree says so, and which folder and branch it was based on. */
function FolderItem({
  item,
  folders,
  onChoose,
  onRemove,
}: {
  item: InboxFolder
  folders: InboxFolder[]
  onChoose: (id: string) => void
  onRemove: (id: string) => void
}): JSX.Element {
  const worktree = item.worktree
  return (
    <DropdownMenuItem
      onSelect={() => onChoose(item.id)}
      className="group items-start"
      title={folderTitle(item, folders)}
      data-testid={worktree ? 'inbox-worktree-folder' : 'inbox-folder-item'}
    >
      {!worktree && <ProjectIcon icon={item.icon} size="md" className="mt-0.5 text-fg-muted" />}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="block truncate">{worktree ? worktree.branch : item.name}</span>
          {worktree && (
            <span className="shrink-0 rounded bg-hover px-1 text-[10px] font-medium uppercase tracking-wide text-fg-muted">Worktree</span>
          )}
        </span>
        <span className="block truncate text-[11px] text-fg-subtle">
          {worktree
            ? `Based on ${worktree.base} in ${inboxWorktreeSource(worktree, item.target, folders)}`
            : `${item.directory}${item.target.kind === 'wsl' ? ` · ${item.target.distro}` : ''}`}
        </span>
      </span>
      <button
        type="button"
        aria-label={`Remove ${item.name} from the Inbox`}
        title={worktree ? 'Remove from the Inbox (the worktree stays on disk)' : 'Remove from the Inbox'}
        className="invisible mt-0.5 rounded p-0.5 text-fg-subtle hover:text-danger group-data-[highlighted]:visible"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onRemove(item.id)
        }}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </DropdownMenuItem>
  )
}

/** The agent and model picked on one page; what was not picked follows the last choice made anywhere. */
interface Picked {
  pageId: string
  permissionMode?: ThreadPermissionMode
  agent?: string
  model?: OpenCodeModelRef
  /** Set when the page makes an automation: sending then saves it instead of starting a thread. */
  schedule?: AutomationSchedule
}

const pickedFrom = (choice: ChatDraftChoice | undefined): Omit<Picked, 'pageId'> => ({
  ...(choice?.permissionMode ? { permissionMode: choice.permissionMode } : {}),
  ...(choice?.agent ? { agent: choice.agent } : {}),
  ...(choice?.model ? { model: choice.model } : {}),
})

/** Where the thread would run, as picked on one page and for one folder. */
interface Where {
  page: PageDraft
  unresolved?: boolean
  folderId: string | undefined
  mode: WorktreeMode
  /** The branch the worktree or sandbox is cut from, once one was picked or restored; Git's default until then. */
  base: string | null
  /** The new branch's name; empty means MDE picks one (`mde/<id>`). */
  branch: string
  /** The image a sandbox starts from; matters in a sandbox only. */
  stack?: SandboxStack
  /** An existing sandbox of the folder to start the thread in, instead of a new one. */
  existing?: string | null
}

/** The agents OpenCode has built in: a sandbox has none of the host's own configuration. */
const SANDBOX_AGENTS = new Set(['build', 'plan'])

/**
 * What the box offers for a sandbox thread: the models configured for this sandbox (the only providers its
 * OpenCode has) and OpenCode's built-in agents. Skills come from the host's folder, which the sandbox cannot see.
 */
function sandboxOptions(host: OptionsState | undefined, providers: SandboxModelProvider[] | null): OptionsState | undefined {
  if (!host || host.status !== 'ready') return host
  if (!providers) return { status: 'loading' }
  const models: ChatModel[] = providers.flatMap((endpoint) => endpoint.models.map((item) => ({
    id: item.id,
    providerId: endpoint.id,
    providerName: endpoint.name,
    name: item.name || item.id,
    ...(item.contextLimit ? { contextLimit: item.contextLimit } : {}),
    ...(item.outputLimit ? { outputLimit: item.outputLimit } : {}),
  })))
  if (!models.length) return { status: 'error', error: 'Set up an inference endpoint for sandboxes in Settings first.' }
  const agents = host.value.agents.filter((item) => SANDBOX_AGENTS.has(item.id))
  return {
    status: 'ready',
    value: {
      agents,
      models,
      defaultModel: { id: models[0]!.id, providerId: models[0]!.providerId },
      defaultAgent: agents.some((item) => item.id === 'build') ? 'build' : agents[0]?.id ?? null,
      skills: [],
    },
  }
}

function whereFrom(page: PageDraft, folderId: string | undefined): Where {
  const sandbox = page.choice?.sandbox
  if (sandbox) {
    const target = { page, folderId: page.folderId, mode: 'sandbox' as const, branch: '' }
    if ('existing' in sandbox) return { ...target, base: null, existing: sandbox.existing }
    if ('base' in sandbox) return { ...target, base: sandbox.base, stack: sandbox.stack }
    return { ...target, base: null, unresolved: true }
  }
  const worktree = page.folderId === folderId ? page.choice?.worktree : undefined
  return worktree
    ? { page, folderId, mode: 'worktree', base: worktree.base, branch: worktree.branch ?? '' }
    : { page, folderId, mode: 'current', base: null, branch: '' }
}

/** Keep results scoped to the current selection, even when two drafts are in the same project. */
function useSandboxInfo(folderId: string | null, selected: boolean, existing: string | null) {
  const updated = useSandboxOverview((state) => state.modelsUpdated?.sandboxId === existing ? state.modelsUpdated : null)
  const request = useMemo(() => ({ folderId, selected, existing, updated }), [folderId, selected, existing, updated])
  const [result, setResult] = useState<{
    request: typeof request
    availability: SandboxAvailability
    list: SandboxSummary[] | null
    modelError?: string
    providers: SandboxModelProvider[] | null
    settings: SandboxSettings | null
  } | null>(null)
  useEffect(() => {
    if (!folderId) return
    let cancelled = false
    const read = async (): Promise<void> => {
      try {
        const [availability, list, settings] = await Promise.all([
          window.api.sandbox.availability({ folderId }),
          selected ? window.api.sandbox.list() : null,
          selected ? window.api.sandbox.settings() : null,
        ])
        const project = list?.filter((item) => item.folderId === folderId) ?? null
        const match = project?.find((item) => item.sandboxId === existing)
        let providers: SandboxModelProvider[] | null = settings?.endpoints ?? null
        let modelError: string | undefined
        if (existing) {
          providers = null
          if (!cancelled && match && match.containers !== 'missing' && match.containers !== 'unknown') {
            try {
              const configured = await window.api.sandbox.models({ sandboxId: existing })
              // Removed providers have no route through the broker, even if OpenCode still lists them.
              providers = configured.filter((provider) => settings?.endpoints.some((item) => item.id === provider.id))
              if (!providers.length) modelError = 'Update models from Settings in the Sandboxes overview.'
            } catch (error) {
              modelError = ipcErrorMessage(error, 'Could not read the sandbox models.')
            }
          }
        }
        if (!cancelled) setResult({ request, availability, list: project, settings, providers, modelError })
      } catch (error) {
        const reason = ipcErrorMessage(error, 'Could not check sandboxes for this project.')
        if (!cancelled) setResult({ request, availability: { available: false, configured: false, reason }, list: null, settings: null, providers: null })
      }
    }
    void read()
    return () => { cancelled = true }
  }, [request, folderId, selected, existing])
  return result?.request === request ? result : null
}

/** The Inbox's start page: pick a folder, a model and an agent, and describe the work. */
export function NewThreadView(): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const loaded = useInboxChat((state) => state.foldersLoaded)
  const composer = useInboxChat((state) => state.composer)
  const setComposer = useInboxChat((state) => state.setComposer)
  const removeFolder = useInboxChat((state) => state.removeFolder)
  const loadOptions = useInboxChat((state) => state.loadOptions)
  const createThread = useInboxChat((state) => state.createThread)
  // The draft this page writes into. Leaving the page makes what was typed a draft of the sidebar's, and the next visit a blank one.
  const page = useInboxDrafts((state) => state.page)
  const startFresh = useInboxDrafts((state) => state.startFresh)
  useEffect(() => () => useInboxDrafts.getState().leave(), [])
  // Text sent from the Inbox terminal's right-click menu becomes a quote in the box. The box is not there until a
  // project is chosen, so text that arrives before then waits for it.
  const composerHandle = useRef<ChatComposerHandle>(null)
  const quotesWaiting = useRef<string[]>([])
  const attachWaitingQuotes = (): void => {
    const box = composerHandle.current
    if (box) for (const text of quotesWaiting.current.splice(0)) box.quote(text)
  }
  useEffect(() => registerNewThreadInput((text) => {
    quotesWaiting.current.push(text)
    attachWaitingQuotes()
  }), [])
  useEffect(attachWaitingQuotes)
  const [adding, setAdding] = useState(false)
  const [managing, setManaging] = useState(false)
  const plainFolders = useMemo(() => folders.filter((item) => !item.worktree), [folders])
  const worktreeFolders = useMemo(() => folders.filter((item) => item.worktree), [folders])
  // Without a remembered choice, a real folder comes first: a worktree is something to pick on purpose.
  const folder = folders.find((item) => item.id === composer.folderId) ?? plainFolders[0] ?? folders[0] ?? null
  const hostOptions = useInboxChat((state) => (folder ? state.options[optionsKey({ folderId: folder.id })] : undefined))
  const folderId = folder?.id
  const headingIcon = folder
    ? (folder.worktree ? inboxThreadFolder({ folderId: folder.id, worktree: folder.worktree, target: folder.target }, folders) : folder)?.icon
    : undefined
  const [git, refreshGit, gitLoading] = useInboxGit(folderId, page.id)

  // What was picked on this page. A draft taken from the list brings back how it was left; a blank page has
  // picked nothing, and follows the last choice made anywhere. Kept per page, so another page starts over.
  const [picked, setPicked] = useState<Picked>(() => ({ pageId: page.id, ...pickedFrom(page.choice) }))
  const pick: Picked = picked.pageId === page.id ? picked : { pageId: page.id, ...pickedFrom(page.choice) }
  const permissionMode = pick.permissionMode ?? 'default'
  // Sandbox intent belongs to the draft, even while the folder list or Git is unavailable.
  const [where, setWhere] = useState<Where>(() => whereFrom(page, folderId))
  const here = where.page !== page ? whereFrom(page, folderId)
    : where.mode !== 'sandbox' && where.folderId !== folderId
      ? { page, folderId, mode: 'current' as const, base: null, branch: '' }
      : where
  const setHere = (patch: Partial<Where>): void => setWhere({ ...here, ...patch, folderId })
  const sandboxing = here.mode === 'sandbox'
  const sandboxReviewer = useSandboxReviewerProblem(sandboxing)
  const otherProject = sandboxing && here.folderId !== folderId
  const defaultBase = useMemo(() => (git ? defaultWorktreeBase(git) : null), [git])
  const base = here.base && (sandboxing || git?.branches.some((branch) => branch.name === here.base)) ? here.base : defaultBase
  const locked = Boolean(folder?.worktree)
  const choosing = git !== null && !locked && here.mode === 'worktree'
  const chosenBranch = here.branch.trim()
  const branchProblem = git && choosing && chosenBranch ? worktreeBranchError(git.branches, chosenBranch) : null
  const worktree = choosing && base ? { base, ...(chosenBranch ? { branch: chosenBranch } : {}) } : undefined
  const gitFolder = git && folder && !locked ? folder.id : null
  const stack = here.stack ?? 'base'
  const existing = here.existing ?? null
  const info = useSandboxInfo(gitLoading ? null : gitFolder, sandboxing, sandboxing ? existing : null)
  const recipe = sandboxRecipeId(stack)
  const sandbox = existing ? { existing } : base && !here.unresolved ? { base, stack } : undefined
  const checking = gitLoading || Boolean(gitFolder && !info)
  const needsDestination = otherProject || Boolean(here.unresolved)
  const sandboxProblem = (): string | null => {
    if (!sandboxing) return null
    if (otherProject) return 'This draft belongs to another project. Choose where to run it here or return to its original project.'
    if (locked) return 'This worktree cannot run the selected sandbox. Choose a project or switch to the current directory.'
    if (checking) return 'Checking the sandbox destination…'
    if (!git) return 'Could not verify the Git project for this sandbox.'
    if (!info?.availability.available) return info?.availability.reason || 'Sandboxes are unavailable here.'
    if (!info.availability.configured || !info.settings) return 'Set up a sandbox model endpoint in Settings first.'
    if (here.unresolved) return 'The saved sandbox selection could not be read. Choose a destination.'
    if (existing) {
      const match = info.list?.find((item) => item.sandboxId === existing)
      if (!match || match.containers === 'missing') return 'This sandbox is no longer available. Choose another sandbox or create a new one.'
      if (match.containers === 'unknown') return 'Docker could not verify the selected sandbox.'
      if (match.policyWarning) return match.policyWarning
      if (info.modelError) return info.modelError
    } else {
      if (!base || !git.branches.some((branch) => branch.name === base)) return 'The sandbox base branch is unavailable. Choose a branch.'
      if (recipe && !info.settings.recipes.some((item) => item.id === recipe)) return 'The sandbox recipe is unavailable. Choose another stack.'
    }
    return null
  }
  const problem = branchProblem ?? sandboxProblem()
  const options = sandboxing ? sandboxOptions(hostOptions, info?.providers ?? null) : hostOptions

  useEffect(() => {
    if (folder) void loadOptions({ folderId: folder.id })
  }, [folder, loadOptions])

  const ready = options?.status === 'ready' ? options.value : null
  const initial = useMemo(() => (ready ? initialChoice(ready, composerChoice(composer, sandboxing)) : null), [ready, composer, sandboxing])
  const agent = pick.agent && ready?.agents.some((item) => item.id === pick.agent) ? pick.agent : initial?.agent ?? null
  const model = pick.model && ready && findModel(ready.models, pick.model)
    ? initialChoice(ready, { model: pick.model }).model
    : initial?.model ?? null

  const chooseAgent = (next: string): void => {
    setPicked({ ...pick, agent: next })
    setComposer(rememberChoice(composer, sandboxing, { agent: next }))
  }
  const chooseModel = (next: OpenCodeModelRef): void => {
    setPicked({ ...pick, model: next })
    // A sandbox endpoint's model exists only in sandboxes, so it is remembered for sandbox pages alone.
    setComposer(rememberChoice(composer, sandboxing, { model: next }))
  }
  // The permissions are picked for this page only: every fresh page starts with the default ones, and only a draft keeps another mode.
  const choosePermissionMode = (next: ThreadPermissionMode): void => setPicked({ ...pick, permissionMode: next })
  // So is running it again and again: every fresh page starts a thread once.
  const schedule = pick.schedule ?? null
  const chooseSchedule = (next: AutomationSchedule | null): void => {
    const { schedule: _previous, ...rest } = pick
    setPicked(next ? { ...rest, schedule: next } : rest)
  }
  const automationCount = useInboxAutomations((state) => state.automations.length)
  const saveAutomation = useInboxAutomations((state) => state.save)
  const openAutomations = useInboxAutomations((state) => state.openManager)
  const now = useNow()
  // The strip under the box holds how the thread starts: on a schedule, with which permissions, with the folder's MCP
  // servers (a new worktree loads its own, so then they are shown but not switched). A sandbox has no MCP servers.
  const pickers = (
    <ChipPlaceContext.Provider value="status">
      <AutomationPicker value={schedule} onChange={chooseSchedule} count={automationCount} onManage={() => openAutomations()} />
      <PermissionModePicker value={permissionMode} onChange={choosePermissionMode} {...(sandboxReviewer ? { unavailable: { reviewed: sandboxReviewer } } : {})} />
      {folder && !sandboxing && <McpChip place={{ request: { folderId: folder.id }, target: folder.target, directory: folder.directory }} readOnly={choosing} />}
    </ChipPlaceContext.Provider>
  )

  // Both send paths require a resolved sandbox. Only a deliberate host selection can omit it.
  const destination = () => {
    if (problem) throw new Error(problem)
    if (!sandboxing) return worktree ? { worktree } : {}
    if (!sandbox) throw new Error('Choose a sandbox before sending.')
    return { sandbox }
  }

  // `/goal` starts the thread with a goal instead of a message, where and how a message would start it. The other
  // commands work on a conversation, which a thread that is not started does not have yet.
  const startWithGoal = async (objective: string): Promise<void> => {
    if (!folder) return
    if (schedule) throw new Error('An automation cannot start with a goal. Turn off the schedule, or write what every run should do.')
    if (!agent || !model) throw new Error('Choose an agent and a model first.')
    await createThread({ folderId: folder.id, text: objective, goal: true, agent, model, draftId: page.id, ...destination(), ...(permissionMode !== 'default' ? { permissionMode } : {}) })
  }
  const commands = newThreadCommands(startWithGoal)

  // Persist the intended sandbox before Git, Docker or model options have answered.
  const savedBase = here.base ?? base
  const choice: ChatDraftChoice | undefined = sandboxing || (agent && model)
    ? {
        agent: agent ?? pick.agent,
        model: model ?? pick.model,
        ...(permissionMode !== 'default' ? { permissionMode } : {}),
        ...(sandboxing ? { sandbox: sandbox ?? { unresolved: true } } : {}),
        ...(!locked && here.mode === 'worktree' && savedBase ? { worktree: { base: savedBase, ...(chosenBranch ? { branch: chosenBranch } : {}) } } : {}),
      }
    : undefined
  const choiceKey = JSON.stringify(choice)
  const draftMeta = useMemo(
    () => (folderId && !otherProject ? { folderId, ...(choice ? { choice } : {}) } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [folderId, otherProject, choiceKey],
  )

  // Save as draft: what is typed is set aside and the page starts blank. The sidebar's Drafts section has it
  // from then on, which may be folded or hidden, so the page says so for a moment.
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 4000)
    return () => window.clearTimeout(timer)
  }, [saved])
  const saveDraft = (): void => {
    void startFresh().then((done) => { if (done) setSaved(true) })
  }
  // An automation that was just saved is out of sight too (it has no thread yet), so the page says when it first runs.
  const [scheduledNow, setScheduledNow] = useState<InboxAutomation | null>(null)
  useEffect(() => {
    if (!scheduledNow) return
    const timer = window.setTimeout(() => setScheduledNow(null), 10_000)
    return () => window.clearTimeout(timer)
  }, [scheduledNow])

  return (
    <div className="flex h-full min-h-0 flex-col items-center overflow-y-auto px-6" data-testid="inbox-new-thread">
      <div className="flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 py-10">
        <div className="text-center">
          <h1 className="text-[28px] font-semibold tracking-tight text-fg">
            {folder ? (
              <>
                {schedule ? 'What should run in' : 'What should we build in'}{' '}
                {/* The name and the question mark stay together; a very long name is cut short, its tooltip has it all. */}
                <span className="whitespace-nowrap">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        data-testid="inbox-folder-picker"
                        title={folderTitle(folder, folders)}
                        className="inline-flex max-w-[min(28rem,70vw)] items-baseline gap-1 rounded align-bottom underline decoration-fg-subtle decoration-dotted decoration-2 underline-offset-[6px] outline-none hover:decoration-fg-muted focus-visible:ring-2 focus-visible:ring-accent/60"
                      >
                        {/* A worktree's entry has no picture of its own; the project it was cut from has. */}
                        <ProjectIcon icon={headingIcon} size="lg" className="self-center text-fg-muted" />
                        <span className="truncate">{folder.name}</span>
                        <ChevronDown className="h-4 w-4 shrink-0 self-center text-fg-subtle" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="center" className="w-80">
                      <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
                        {plainFolders.map((item) => (
                          <FolderItem key={item.id} item={item} folders={folders} onChoose={(id) => setComposer({ folderId: id })} onRemove={(id) => void removeFolder(id)} />
                        ))}
                        {worktreeFolders.length > 0 && (
                          <>
                            {plainFolders.length > 0 && <DropdownMenuSeparator />}
                            <p className="px-2 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide text-fg-subtle">Worktrees</p>
                            {worktreeFolders.map((item) => (
                              <FolderItem key={item.id} item={item} folders={folders} onChoose={(id) => setComposer({ folderId: id })} onRemove={(id) => void removeFolder(id)} />
                            ))}
                          </>
                        )}
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem data-testid="inbox-folder-add" onSelect={() => setAdding(true)}>
                        <FolderPlus className="h-3.5 w-3.5" />
                        Add project…
                      </DropdownMenuItem>
                      <DropdownMenuItem data-testid="inbox-folder-manage" onSelect={() => setManaging(true)}>
                        <FolderCog className="h-3.5 w-3.5" />
                        Manage projects…
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  ?
                </span>
              </>
            ) : (
              'What should we build?'
            )}
          </h1>
          {loaded && !folder && (
            <div className="mt-4 flex flex-col items-center gap-3">
              <p className="text-[13px] text-fg-muted">Add a project, a folder for OpenCode to work in.</p>
              <Button onClick={() => setAdding(true)}>
                <FolderPlus className="h-3.5 w-3.5" />
                Add a project
              </Button>
            </div>
          )}
        </div>
        {folder && (
          // The tray and the box are one piece, so they sit in a wrapper of their own: the column's gap would float the tray.
          <div>
          <ComposerDock>
            {ready && <ModelQuickSwitch models={ready.models} value={model} onChange={chooseModel} />}
          </ComposerDock>
          <ChatComposer
            ref={composerHandle}
            // The draft stays with the page when its folder is changed, so what was typed is not lost to the switch.
            key={page.id}
            draftKey={`draft:${page.id}`}
            draftMeta={draftMeta}
            fileScope={{ folderId: folder.id }}
            terminalDrops={!sandboxing}
            onSaveDraft={saveDraft}
            allowBackgroundSend
            autoFocus
            options={options}
            agent={agent}
            model={model}
            onAgentChange={chooseAgent}
            onModelChange={chooseModel}
            onRetryOptions={() => void loadOptions({ folderId: folder.id }, true)}
            placeholder={schedule ? 'Describe what every run should do' : 'Describe what you want to build or change'}
            scheduled={schedule ? { label: 'Schedule', title: `Save as an automation: ${automationScheduleLabel(schedule)}` } : undefined}
            disabled={otherProject}
            sendBlocked={Boolean(problem) || (sandboxing && (!agent || !model))}
            commands={commands}
            // The strip under the box is there for every folder: whether it runs on a schedule, and in a Git folder where it runs.
            // The schedule comes first so that it keeps its place when Git's answer adds the rest.
            footer={git && !(sandboxing && (locked || needsDestination)) ? (
              <WorktreeBar
                info={git}
                folderId={folder.id}
                onFetched={refreshGit}
                locked={locked}
                mode={locked ? 'current' : here.mode}
                base={base}
                branchName={here.branch}
                branchProblem={branchProblem}
                // Choosing a worktree takes the branch it is cut from along, so the draft remembers it though Git's default may change.
                onModeChange={(next) => setHere({ mode: next, ...(next !== 'current' ? { base: here.base ?? base } : {}) })}
                sandbox={gitFolder ? info?.availability ?? null : undefined}
                stack={stack}
                onStackChange={(next) => setHere({ stack: next })}
                sandboxes={info?.list ?? null}
                existing={existing}
                onExistingChange={(next) => setHere({ existing: next, base: here.base ?? defaultBase })}
                onBaseChange={(next) => setHere({ base: next })}
                onBranchNameChange={(next) => setHere({ branch: next })}
              >
                {pickers}
              </WorktreeBar>
            ) : (
              <ComposerBar testId="thread-bar" className="justify-start">
                <div className="flex min-w-0 items-center gap-1">{pickers}</div>
              </ComposerBar>
            )}
            onSend={async (text, { background, ...attachments } = {}) => {
              if (!agent || !model) return
              if (schedule && sandboxing) throw new Error('An automation cannot run in a sandbox yet. Turn off the schedule, or start it in the folder or a worktree.')
              if (schedule) {
                // Every run starts from the words alone: a file saved with this draft would be gone after the first.
                if (attachments.attachmentIds?.length) throw new Error('An automation cannot carry attached files. Remove them, or name files in the project with @.')
                if (!text.trim()) throw new Error('Write what every run should do.')
                const made = await saveAutomation({
                  folderId: folder.id,
                  text,
                  agent,
                  model,
                  ...(permissionMode !== 'default' ? { permissionMode } : {}),
                  // Each run names its own branch: one name could only be used once.
                  ...(worktree ? { worktree: { base: worktree.base } } : {}),
                  schedule,
                })
                // The words live in the automation now; left as a draft they would look unsent.
                await window.api.chat.draft({ key: `draft:${page.id}`, action: 'clear' }).catch(() => undefined)
                setScheduledNow(made)
                setSaved(false)
                if (useInboxDrafts.getState().page.id === page.id) useInboxDrafts.getState().leave()
                return
              }
              await createThread({ folderId: folder.id, text, agent, model, draftId: page.id, ...attachments, ...destination(), ...(permissionMode !== 'default' ? { permissionMode } : {}) }, { background })
              const drafts = useInboxDrafts.getState()
              if (background && drafts.page.id === page.id) {
                drafts.leave()
                // Keep where the next thread runs, but give its worktree a fresh branch name.
                setWhere({ ...here, page: useInboxDrafts.getState().page, branch: '' })
              }
            }}
          />
          {sandboxing && problem && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted" data-testid="sandbox-destination">
              <span role={checking ? 'status' : 'alert'} className="min-w-48 flex-1">Sandbox · {problem}</span>
              {!checking && !locked && (
                <Button type="button" size="sm" variant="ghost" onClick={refreshGit}>Retry</Button>
              )}
              {needsDestination && gitFolder && defaultBase && (
                <Button type="button" size="sm" variant="secondary" onClick={() => setWhere({ page, folderId, mode: 'sandbox', base: defaultBase, branch: '' })}>
                  New sandbox in {folder.name}
                </Button>
              )}
              {(!git || locked || needsDestination) && (
                <Button type="button" size="sm" variant="secondary" data-testid="sandbox-use-host" onClick={() => setWhere({ page, folderId, mode: 'current', base: null, branch: '' })}>
                  Use current directory
                </Button>
              )}
            </div>
          )}
          </div>
        )}
        {schedule && !scheduledNow && (
          <p data-testid="inbox-automation-hint" className="-mt-3 text-balance text-center text-xs text-fg-muted">
            {/* In the line, so that it stays with the words when they wrap. */}
            <CalendarClock aria-hidden className="mr-1.5 inline-block h-3.5 w-3.5 align-[-2px] text-accent" />
            Sending saves an automation: a new thread starts <span className="text-fg">{automationScheduleInSentence(schedule)}</span>,
            first {automationTimeLabel(nextAutomationRun(schedule, now), now)}.
          </p>
        )}
        {scheduledNow && (
          <p role="status" data-testid="inbox-automation-saved" className="-mt-3 text-center text-xs text-fg-muted">
            Automation saved. It first runs {automationTimeLabel(scheduledNow.nextRunAt, now)}.{' '}
            <button type="button" data-testid="inbox-automation-saved-open" onClick={() => openAutomations(scheduledNow.id)} className="rounded text-accent underline-offset-2 hover:underline">
              Show it
            </button>
          </p>
        )}
        {saved && (
          <p role="status" data-testid="inbox-draft-saved" className="-mt-3 text-center text-xs text-fg-muted">
            Saved as a draft. It is under Drafts in the sidebar.
          </p>
        )}
      </div>
      <AddInboxFolderDialog open={adding} onOpenChange={setAdding} />
      <InboxProjectsDialog open={managing} onOpenChange={setManaging} />
    </div>
  )
}
