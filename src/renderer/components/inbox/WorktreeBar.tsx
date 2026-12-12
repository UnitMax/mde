import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Box, Check, ChevronDown, Folder, FolderGit2, GitBranch, Layers, LoaderCircle, Plus, RefreshCw, Search } from 'lucide-react'
import { SANDBOX_STACK_LABELS, SANDBOX_STACKS, sandboxStackLabel, sandboxStackShortLabel, type SandboxAvailability, type SandboxStack, type SandboxSummary } from '@shared/sandbox'
import type { InboxGitBranch, InboxGitInfo } from '@shared/types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { sandboxStatusLabel } from '@/components/inbox/SandboxOverview'
import { barTrigger as trigger, ComposerBar } from '@/components/inbox/ComposerBar'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useSandboxRecipeNames } from '@/store/sandbox-recipes'
import { useWorkspace } from '@/store/workspace'

export type WorktreeMode = 'current' | 'worktree' | 'sandbox'

/**
 * A fresh read per draft, folder or fetch. Until it finishes, a previous result cannot authorize a sandbox.
 */
export function useInboxGit(folderId: string | undefined, draftId: string): [InboxGitInfo | null, () => void, boolean] {
  const [round, setRound] = useState(0)
  const request = useMemo(() => ({ folderId, draftId, round }), [folderId, draftId, round])
  const [state, setState] = useState<{ request: typeof request; info: InboxGitInfo | null } | null>(null)
  useEffect(() => {
    if (!folderId) return
    let cancelled = false
    Promise.resolve()
      .then(() => window.api.inbox.gitInfo({ folderId }))
      .then(
        (info) => { if (!cancelled) setState({ request, info }) },
        () => { if (!cancelled) setState({ request, info: null }) },
      )
    return () => { cancelled = true }
  }, [folderId, request])
  const reload = useCallback(() => setRound((value) => value + 1), [])
  // Keep the open branch picker mounted during a fetch in this draft. The loading
  // flag still blocks sandbox dispatch until the refreshed branches arrive.
  if (!state || state.request.folderId !== folderId || state.request.draftId !== draftId) return [null, reload, Boolean(folderId)]
  return [state.info?.repository ? state.info : null, reload, state.request !== request]
}

const MODES: ReadonlyArray<{ id: WorktreeMode; label: string; description: string }> = [
  { id: 'current', label: 'Current directory', description: 'Work in the folder as it is, on its current branch.' },
  { id: 'worktree', label: 'New worktree', description: 'Work on a new branch in a separate checkout, and leave the folder alone.' },
  { id: 'sandbox', label: 'Sandbox', description: 'Work on a copy of a branch in a locked-down container that reaches only what you allow.' },
]

/** Whether the Sandbox mode can be chosen, and if not, why: shown in its place in the menu. */
function sandboxNote(availability: SandboxAvailability | null | undefined, canBranch: boolean): string | null {
  if (!canBranch) return 'This repository has no branches yet.'
  if (!availability) return 'Checking Docker…'
  if (!availability.available) return availability.reason ?? 'Sandboxes are not available here.'
  if (!availability.configured) return 'Set up an inference endpoint in Settings, Sandboxes first.'
  return null
}

function StackPicker({ value, onChange, disabled }: { value: SandboxStack; onChange: (stack: SandboxStack) => void; disabled?: boolean }): JSX.Element {
  const recipes = useSandboxRecipeNames()
  const openSettings = useWorkspace((state) => state.openSettings)
  const item = (stack: SandboxStack, label: string): JSX.Element => (
    <DropdownMenuItem key={stack} onSelect={() => onChange(stack)} data-testid={`sandbox-stack-${stack.replace(':', '-')}`}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {stack === value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={trigger} aria-label="Sandbox stack" data-testid="sandbox-stack-picker" title="The tools the sandbox image has">
          <Layers className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{sandboxStackLabel(value, recipes)}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {SANDBOX_STACKS.map((stack) => item(stack, SANDBOX_STACK_LABELS[stack]))}
        {recipes.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Your recipes</DropdownMenuLabel>
            {recipes.map((recipe) => item(`custom:${recipe.id}`, recipe.name))}
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openSettings('sandboxes')} data-testid="sandbox-stack-recipes">
          <Plus className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">Image recipes…</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A sandbox as the picker names it: its stack and the short name its branch carries. */
function sandboxName(summary: SandboxSummary, recipes: ReturnType<typeof useSandboxRecipeNames>): string {
  return `${sandboxStackShortLabel(summary.stack, recipes)} · ${summary.branch.replace(/^mde\/sandbox-/, '')}`
}

const STATUS_DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/70' }

/** A new sandbox, or one of the project's sandboxes for the thread to join. */
function SandboxChoice({
  sandboxes,
  value,
  onChange,
  disabled,
}: {
  /** The project's sandboxes; null while they are read. */
  sandboxes: SandboxSummary[] | null
  /** The chosen sandbox's ID, or null for a new one. */
  value: string | null
  onChange: (sandboxId: string | null) => void
  disabled?: boolean
}): JSX.Element {
  const recipes = useSandboxRecipeNames()
  // A sandbox that went missing cannot start again; it is not offered.
  const offered = (sandboxes ?? []).filter((item) => item.containers !== 'missing')
  const chosen = value ? offered.find((item) => item.sandboxId === value) : undefined
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={trigger} aria-label="Which sandbox" data-testid="sandbox-choice" title={value ?? 'Make a new sandbox for the thread'}>
          {value ? <Box className="h-3.5 w-3.5 shrink-0" /> : <Plus className="h-3.5 w-3.5 shrink-0" />}
          <span className="truncate">{chosen ? sandboxName(chosen, recipes) : value ? 'Choose sandbox' : 'New sandbox'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuItem onSelect={() => onChange(null)} className="items-start" data-testid="sandbox-choice-new">
          <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block">New sandbox</span>
            <span className="block text-[11px] text-fg-subtle">A fresh copy of a branch, with files of its own.</span>
          </span>
          {value === null && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />}
        </DropdownMenuItem>
        {(sandboxes === null || offered.length > 0) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>This project’s sandboxes</DropdownMenuLabel>
          </>
        )}
        {sandboxes === null && <p className="px-2 py-1 text-[12px] text-fg-subtle">Reading…</p>}
        {offered.map((item) => {
          const status = sandboxStatusLabel(item)
          const threads = item.threadIds.length
          return (
            <DropdownMenuItem key={item.sandboxId} onSelect={() => onChange(item.sandboxId)} className="items-start" data-testid={`sandbox-choice-${item.sandboxId}`}>
              <span aria-hidden className={cn('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', STATUS_DOT[status.tone])} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{sandboxName(item, recipes)}</span>
                <span className="block truncate text-[11px] text-fg-subtle" title={item.branch}>
                  {status.label} · {threads === 1 ? '1 thread' : `${threads} threads`} · from {item.base}
                </span>
              </span>
              {item.sandboxId === value && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Where the picker's Fetch button is: running, or what went wrong last time. */
type FetchState = { busy: boolean; error?: string }

function BranchPicker({
  branches,
  current,
  value,
  onChange,
  folderId,
  onFetched,
  disabled,
}: {
  branches: InboxGitBranch[]
  current: string | null
  value: string | null
  onChange: (name: string) => void
  /** The project folder the Fetch button fetches for; without it there is no button. */
  folderId?: string
  /** A fetch finished: read the branches again. */
  onFetched?: () => void
  disabled?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [fetching, setFetching] = useState<FetchState>({ busy: false })
  // The only way this picker reaches the network: the person's click, as with the Git graph's Fetch button.
  const fetch = (): void => {
    if (!folderId || fetching.busy) return
    setFetching({ busy: true })
    window.api.git.fetch({ folderId }).then(
      () => {
        setFetching({ busy: false })
        onFetched?.()
      },
      (error) => setFetching({ busy: false, error: ipcErrorMessage(error, 'Could not fetch.') }),
    )
  }
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? branches.filter((branch) => branch.name.toLowerCase().includes(needle)) : branches
  }, [branches, query])
  const groups = [
    { label: 'Local', items: shown.filter((branch) => !branch.remote) },
    { label: 'Remote', items: shown.filter((branch) => branch.remote) },
  ].filter((group) => group.items.length > 0)

  return (
    <DropdownMenu open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery('') }}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={trigger} aria-label="Branch to start from" data-testid="worktree-branch-picker">
          <GitBranch className="h-3.5 w-3.5 shrink-0" />
          <span className="max-w-[14rem] truncate">From {value ?? 'a branch'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-0">
        <div className="flex items-center gap-1 border-b border-line p-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
            <input
              autoFocus
              aria-label="Search branches"
              placeholder="Search branches"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              // Typing must reach the field, not the menu's type-ahead.
              onKeyDown={(event) => {
                if (event.key !== 'Escape' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') event.stopPropagation()
              }}
              className="h-7 w-full rounded bg-panel pl-7 pr-2 text-xs text-fg outline-none placeholder:text-fg-subtle"
            />
          </div>
          {folderId && (
            <button
              type="button"
              onClick={fetch}
              disabled={fetching.busy}
              aria-label="Fetch remote branches"
              title="Fetch every remote, so new remote branches show (git fetch --all --prune)"
              data-testid="worktree-branch-fetch"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 disabled:opacity-60"
            >
              {fetching.busy
                ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" />
                : <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
        {fetching.error && (
          <p role="alert" data-testid="worktree-branch-fetch-error" className="border-b border-line px-2 py-1.5 text-[11px] leading-snug text-danger">
            {fetching.error}
          </p>
        )}
        <div className="max-h-72 overflow-y-auto p-1" data-testid="worktree-branch-list">
          {groups.length === 0 && <p className="px-2 py-1.5 text-xs text-fg-subtle">No branches match.</p>}
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p className="px-2 pb-0.5 pt-1.5 text-[10px] font-medium uppercase tracking-wide text-fg-subtle">{group.label}</p>
              {group.items.map((branch) => (
                <DropdownMenuItem
                  key={branch.name}
                  onSelect={() => onChange(branch.name)}
                  className={cn(branch.name === value && 'bg-active')}
                  title={branch.name}
                >
                  <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                  {branch.name === current && !branch.remote && <span className="shrink-0 text-[10px] text-fg-subtle">current</span>}
                  {branch.name === value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </DropdownMenuItem>
              ))}
            </div>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ModePicker({
  mode,
  canBranch,
  sandbox,
  onModeChange,
  disabled,
}: {
  mode: WorktreeMode
  canBranch: boolean
  /** Whether this project's host can run sandboxes; undefined leaves the mode out. */
  sandbox?: SandboxAvailability | null
  onModeChange: (mode: WorktreeMode) => void
  disabled?: boolean
}): JSX.Element {
  const active = MODES.find((item) => item.id === mode) ?? MODES[0]!
  const Icon = mode === 'worktree' ? FolderGit2 : mode === 'sandbox' ? Box : Folder
  const shown = sandbox === undefined ? MODES.filter((item) => item.id !== 'sandbox') : MODES
  const sandboxProblem = sandboxNote(sandbox, canBranch)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={trigger} aria-label="Where to run" data-testid="worktree-mode-picker">
          <Icon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{active.label}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {shown.map((item) => (
          <DropdownMenuItem
            key={item.id}
            disabled={(item.id === 'worktree' && !canBranch) || (item.id === 'sandbox' && sandboxProblem !== null)}
            onSelect={() => onModeChange(item.id)}
            className="items-start"
            data-testid={`worktree-mode-${item.id}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block">{item.label}</span>
              <span className="block text-[11px] text-fg-subtle">
                {item.id === 'worktree' && !canBranch
                  ? 'This repository has no branches yet.'
                  : item.id === 'sandbox' && sandboxProblem ? sandboxProblem : item.description}
              </span>
            </span>
            {item.id === mode && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The strip under the new-thread composer for a Git folder: run in the folder as it is, or in a new
 * worktree cut from a branch. In the folder the branch is only shown; MDE never switches it. `children`
 * are chips that go before the choice of where to run, set apart from it by a divider.
 */
export function WorktreeBar({
  children,
  info,
  mode,
  base,
  branchName,
  branchProblem,
  locked = false,
  onModeChange,
  onBaseChange,
  onBranchNameChange,
  folderId,
  onFetched,
  sandbox,
  stack = 'base',
  onStackChange,
  sandboxes = null,
  existing = null,
  onExistingChange,
  disabled,
}: {
  children?: ReactNode
  info: InboxGitInfo
  /** Whether the project's host can run sandboxes; undefined offers no Sandbox mode. */
  sandbox?: SandboxAvailability | null
  stack?: SandboxStack
  onStackChange?: (stack: SandboxStack) => void
  /** The project's sandboxes a thread can join; null while they are read. */
  sandboxes?: SandboxSummary[] | null
  /** The sandbox chosen to join, or null for a new one. */
  existing?: string | null
  onExistingChange?: (sandboxId: string | null) => void
  /** The project folder, for the branch picker's Fetch button. */
  folderId?: string
  /** A fetch finished; Git's answer should be read again. */
  onFetched?: () => void
  mode: WorktreeMode
  /** The branch a new worktree starts from; null when the repository has none yet. */
  base: string | null
  /** The name typed for the new branch; empty lets MDE pick `mde/<id>`. */
  branchName: string
  /** Why that name cannot be used, or null. */
  branchProblem: string | null
  /** The folder is itself a worktree: threads started in it run there, and the mode is not a choice. */
  locked?: boolean
  onModeChange: (mode: WorktreeMode) => void
  onBaseChange: (name: string) => void
  onBranchNameChange: (name: string) => void
  disabled?: boolean
}): JSX.Element {
  const [nameFocused, setNameFocused] = useState(false)
  const canBranch = info.branches.length > 0
  const joined = existing ? sandboxes?.find((item) => item.sandboxId === existing && item.containers !== 'missing') : undefined

  return (
    <ComposerBar testId="worktree-bar">
      <div className="flex min-w-0 items-center gap-1">
        {children && (
          <>
            {children}
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-line-strong" />
          </>
        )}
        {locked ? (
          <span
            className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-[12px] text-fg-muted"
            data-testid="worktree-fixed"
            title="This folder is a worktree. Threads started here run in it."
          >
            <FolderGit2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Worktree</span>
          </span>
        ) : (
          <ModePicker mode={mode} canBranch={canBranch} sandbox={sandbox} onModeChange={onModeChange} disabled={disabled} />
        )}
      </div>
      {mode === 'sandbox' ? (
        <div className="ml-auto flex min-w-0 items-center gap-1" data-testid="sandbox-options">
          <SandboxChoice sandboxes={sandboxes} value={existing} onChange={(next) => onExistingChange?.(next)} disabled={disabled} />
          {joined ? (
            <span className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-[12px] text-fg-subtle" data-testid="sandbox-joined-branch" title="The sandbox's branch; its threads share it">
              <GitBranch className="h-3.5 w-3.5 shrink-0" />
              <span className="max-w-[14rem] truncate">{joined.branch}</span>
            </span>
          ) : !existing && (
            <>
              <StackPicker value={stack} onChange={(next) => onStackChange?.(next)} disabled={disabled} />
              <BranchPicker branches={info.branches} current={info.branch} value={base} onChange={onBaseChange} folderId={folderId} onFetched={onFetched} disabled={disabled} />
            </>
          )}
        </div>
      ) : mode === 'worktree' ? (
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <input
            aria-label="New branch name"
            aria-invalid={branchProblem ? true : undefined}
            data-testid="worktree-branch-name"
            placeholder="New branch name (auto)"
            title="Name for the new branch. Leave it empty for an automatic name like mde/1a2b3c4d."
            value={branchName}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            onChange={(event) => onBranchNameChange(event.target.value)}
            onFocus={() => setNameFocused(true)}
            onBlur={() => setNameFocused(false)}
            className={cn(
              'h-6 w-44 min-w-0 rounded-md bg-transparent px-1.5 text-[12px] text-fg outline-none transition-colors placeholder:text-fg-subtle',
              'hover:bg-hover focus:bg-hover focus-visible:ring-1 focus-visible:ring-accent/60 disabled:opacity-50',
              branchProblem && !nameFocused && 'ring-1 ring-danger/70'
            )}
          />
          <BranchPicker branches={info.branches} current={info.branch} value={base} onChange={onBaseChange} folderId={folderId} onFetched={onFetched} disabled={disabled} />
        </div>
      ) : (
        <span className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-[12px] text-fg-subtle" data-testid="worktree-current-branch" title="The folder's current branch">
          <GitBranch className="h-3.5 w-3.5 shrink-0" />
          <span className="max-w-[14rem] truncate">{info.branch ?? 'Detached HEAD'}</span>
        </span>
      )}
      {mode === 'sandbox' && joined && joined.threadIds.length > 0 && (
        <p role="status" data-testid="sandbox-joined-note" className="basis-full px-1.5 pb-0.5 text-right text-[11px] text-fg-subtle">
          Shares its files and branch with {joined.threadIds.length === 1 ? 'one other thread' : `${joined.threadIds.length} other threads`}: changes one makes, the others see.
        </p>
      )}
      {mode === 'worktree' && branchProblem && (
        <p
          role="status"
          data-testid="worktree-branch-problem"
          className={cn('basis-full px-1.5 pb-0.5 text-right text-[11px]', nameFocused ? 'text-fg-subtle' : 'text-danger')}
        >
          {branchProblem}
        </p>
      )}
    </ComposerBar>
  )
}
