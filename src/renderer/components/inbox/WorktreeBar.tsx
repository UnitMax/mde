import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Box, Check, ChevronDown, FolderGit2, GitBranch, LoaderCircle, Plus, RefreshCw, Search } from 'lucide-react'
import { SANDBOX_STACK_LABELS, SANDBOX_STACKS, sandboxStackLabel, sandboxStackShortLabel, type SandboxAvailability, type SandboxStack, type SandboxSummary } from '@shared/sandbox'
import type { InboxGitBranch, InboxGitInfo } from '@shared/types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MENU_LABEL_CLASS } from '@/components/ui/menu-style'
import { sandboxStatusLabel } from '@/lib/sandbox-status'
import { barTrigger as trigger, ComposerBar } from '@/components/inbox/ComposerBar'
import { HoverChevron, statusChip } from '@/components/inbox/composer-toolbar'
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
  { id: 'current', label: 'This folder', description: 'Work in the files as they are, on this branch.' },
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

/**
 * One setting of the chosen place, as a row of the menu: its name, its value, and the choices in a submenu. A choice
 * closes only the submenu, so the next setting is at hand.
 */
function Field({
  label,
  value,
  testId,
  title,
  className,
  children,
}: {
  label: string
  value: string
  testId: string
  title?: string
  className?: string
  children: (close: (event: Event) => void) => ReactNode
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const close = (event: Event): void => {
    event.preventDefault()
    setOpen(false)
    row.current?.focus()
  }
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger ref={row} aria-label={`${label}: ${value}`} title={title} data-testid={testId}>
        <span className={FIELD_LABEL}>{label}</span>
        <span className="min-w-0 truncate">{value}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={className}>{children(close)}</DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** The names of the settings stand in a column of their own, so that the values line up. */
const FIELD_LABEL = 'w-12 shrink-0 text-fg-muted'

function StackField({ value, onChange }: { value: SandboxStack; onChange: (stack: SandboxStack) => void }): JSX.Element {
  const recipes = useSandboxRecipeNames()
  const openSettings = useWorkspace((state) => state.openSettings)
  return (
    <Field label="Tools" value={sandboxStackLabel(value, recipes)} testId="sandbox-stack-picker" title="The tools the sandbox image has" className="w-56">
      {(close) => {
        const item = (stack: SandboxStack, label: string): JSX.Element => (
          <DropdownMenuItem key={stack} onSelect={(event) => { onChange(stack); close(event) }} data-testid={`sandbox-stack-${stack.replace(':', '-')}`}>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {stack === value && <Check className="text-accent" />}
          </DropdownMenuItem>
        )
        return (
          <>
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
              <Plus />
              <span className="min-w-0 flex-1">Image recipes…</span>
            </DropdownMenuItem>
          </>
        )
      }}
    </Field>
  )
}

/** A sandbox as the picker names it: its stack and the short name its branch carries. */
function sandboxName(summary: SandboxSummary, recipes: ReturnType<typeof useSandboxRecipeNames>): string {
  return `${sandboxStackShortLabel(summary.stack, recipes)} · ${summary.branch.replace(/^mde\/sandbox-/, '')}`
}

const STATUS_DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/70' }

/** The project's sandboxes that a thread can join. One that went missing cannot start again; it is not offered. */
const joinable = (sandboxes: SandboxSummary[] | null): SandboxSummary[] => (sandboxes ?? []).filter((item) => item.containers !== 'missing')

/** A new sandbox, or one of the project's sandboxes for the thread to join. */
function SandboxField({
  sandboxes,
  value,
  onChange,
}: {
  /** The project's sandboxes; null while they are read. */
  sandboxes: SandboxSummary[] | null
  /** The chosen sandbox's ID, or null for a new one. */
  value: string | null
  onChange: (sandboxId: string | null) => void
}): JSX.Element {
  const recipes = useSandboxRecipeNames()
  const offered = joinable(sandboxes)
  const chosen = value ? offered.find((item) => item.sandboxId === value) : undefined
  return (
    <Field label="Use" value={chosen ? sandboxName(chosen, recipes) : value ? 'Choose sandbox' : 'New sandbox'} testId="sandbox-choice" title={value ?? 'Make a new sandbox for the thread'} className="w-80">
      {(close) => (
        <>
          <DropdownMenuItem onSelect={(event) => { onChange(null); close(event) }} tall data-testid="sandbox-choice-new">
            <Plus className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block">New sandbox</span>
              <span className="block text-[11px] leading-snug text-fg-subtle">A fresh copy of a branch, with files of its own.</span>
            </span>
            {value === null && <Check className="mt-0.5 text-accent" />}
          </DropdownMenuItem>
          {(sandboxes === null || offered.length > 0) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>This project’s sandboxes</DropdownMenuLabel>
            </>
          )}
          {sandboxes === null && <p className="px-[9px] py-1 text-[12px] text-fg-subtle">Reading…</p>}
          {offered.map((item) => {
            const status = sandboxStatusLabel(item)
            const threads = item.threadIds.length
            return (
              <DropdownMenuItem key={item.sandboxId} onSelect={(event) => { onChange(item.sandboxId); close(event) }} tall data-testid={`sandbox-choice-${item.sandboxId}`}>
                <span aria-hidden className={cn('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', STATUS_DOT[status.tone])} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{sandboxName(item, recipes)}</span>
                  <span className="block truncate text-[11px] leading-snug text-fg-subtle" title={item.branch}>
                    {status.label} · {threads === 1 ? '1 thread' : `${threads} threads`} · from {item.base}
                  </span>
                </span>
                {item.sandboxId === value && <Check className="mt-0.5 text-accent" />}
              </DropdownMenuItem>
            )
          })}
        </>
      )}
    </Field>
  )
}

/** Where the picker's Fetch button is: running, or what went wrong last time. */
type FetchState = { busy: boolean; error?: string }

interface BranchChoice {
  branches: InboxGitBranch[]
  current: string | null
  value: string | null
  onChange: (name: string) => void
  /** The project folder the Fetch button fetches for; without it there is no button. */
  folderId?: string
  /** A fetch finished: read the branches again. */
  onFetched?: () => void
}

/** The branches to choose from, with a search field and a Fetch button: the content of a menu. */
function BranchList({ branches, current, value, onChange, folderId, onFetched, onChosen }: BranchChoice & { onChosen?: (event: Event) => void }): JSX.Element {
  const search = useRef<HTMLInputElement>(null)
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
    <div
      // Text belongs to the search field, also when the pointer or an arrow key has moved to a branch.
      onKeyDownCapture={(event) => {
        if (event.target === search.current || event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey || event.altKey) return
        event.stopPropagation()
        search.current?.focus()
      }}
      // On the way here from the row that opened it, the pointer may have given that row the keyboard back.
      onPointerEnter={(event) => { if (!event.currentTarget.contains(document.activeElement)) search.current?.focus() }}
    >
      <div className="flex items-center gap-1 border-b border-line p-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <input
            ref={search}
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
      <div className="max-h-72 overflow-y-auto p-[5px]" data-testid="worktree-branch-list">
        {groups.length === 0 && <p className="px-2 py-1.5 text-xs text-fg-subtle">No branches match.</p>}
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <p className={MENU_LABEL_CLASS}>{group.label}</p>
            {group.items.map((branch) => (
              <DropdownMenuItem
                key={branch.name}
                onSelect={(event) => { onChange(branch.name); onChosen?.(event) }}
                title={branch.name}
              >
                <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                {branch.name === current && !branch.remote && <span className="shrink-0 text-[10px] text-fg-subtle">current</span>}
                {branch.name === value && <Check className="text-accent" />}
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/** The branch to start from, as a chip that opens the list. */
export function BranchPicker({ disabled, className, ...choice }: BranchChoice & { disabled?: boolean; className?: string }): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={cn(trigger, className)} aria-label="Branch to start from" data-testid="worktree-branch-picker">
          <GitBranch className="h-3.5 w-3.5 shrink-0" />
          <span className="max-w-[14rem] truncate">From {choice.value ?? 'a branch'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-0">
        <BranchList {...choice} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The name of a new worktree's branch, typed in the menu. */
function BranchNameField({ value, problem, onChange, onDone }: { value: string; problem: string | null; onChange: (name: string) => void; onDone: () => void }): JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  return (
    <DropdownMenuItem
      className="py-0.5"
      onSelect={(event) => {
        event.preventDefault()
        input.current?.focus()
      }}
      // Leaving the row gives the focus to the menu, which would end the typing.
      onPointerLeave={(event) => {
        if (document.activeElement === input.current) event.preventDefault()
      }}
    >
      <span className={FIELD_LABEL}>Name</span>
      <input
        ref={input}
        aria-label="New branch name"
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? 'worktree-branch-problem' : undefined}
        data-testid="worktree-branch-name"
        placeholder="Automatic"
        title="Name for the new branch. Leave it empty for an automatic name like mde/1a2b3c4d."
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        // Typing must reach the field, not the menu: its type-ahead, or a space choosing the row. The arrow keys go on
        // to the menu's rows, and Enter is done with it.
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Tab') return
          event.stopPropagation()
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            if (!problem) onDone()
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            event.currentTarget.closest<HTMLElement>('[role="menuitem"]')?.focus()
          }
        }}
        className={cn(
          'h-6 min-w-0 flex-1 rounded-md bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle',
          problem && 'text-danger',
        )}
      />
    </DropdownMenuItem>
  )
}

/**
 * The row under the new-thread box for a Git folder. At the left is where the thread works, as one chip: the folder's
 * branch while it runs in the folder as it is (MDE never switches it), or the new worktree or sandbox and what it is
 * made from. Its menu holds everything about that choice. `children` are the chips at the right.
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
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const recipes = useSandboxRecipeNames()
  const canBranch = info.branches.length > 0
  const joined = existing ? joinable(sandboxes).find((item) => item.sandboxId === existing) : undefined
  const branch = info.branch ?? 'Detached HEAD'
  if (locked) {
    return (
      <ComposerBar testId="worktree-bar" end={children}>
        <span
          className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-[12px] text-fg-muted"
          data-testid="worktree-fixed"
          title="This folder is a worktree. Threads started here run in it, on this branch."
        >
          <FolderGit2 aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{branch}</span>
        </span>
      </ComposerBar>
    )
  }

  const problem = mode === 'worktree' ? branchProblem : null
  const from = base ? ` from ${base}` : ''
  const label = problem ? 'Check the branch name'
    : mode === 'worktree' ? `${branchName.trim() || 'New worktree'}${from}`
      : mode === 'sandbox' ? (joined ? `Sandbox ${sandboxName(joined, recipes)}` : existing ? (sandboxes ? 'Choose a sandbox' : 'Sandbox') : `New sandbox${from}`)
        : branch
  const description = mode === 'worktree' ? `Works in a new worktree${from}${branchName.trim() ? `, on ${branchName.trim()}` : ''}`
    : mode === 'sandbox' ? (joined ? `Works in the sandbox on ${joined.branch}` : `Works in a new sandbox${from}`)
      : `Works in this folder, on ${branch}`
  const Icon = mode === 'worktree' ? FolderGit2 : mode === 'sandbox' ? Box : GitBranch
  const shown = sandbox === undefined ? MODES.filter((item) => item.id !== 'sandbox') : MODES
  const sandboxProblem = sandboxNote(sandbox, canBranch)
  const branchField = (
    <Field label="From" value={base ?? 'Choose a branch'} testId="worktree-branch-picker" className="w-72 p-0">
      {(close) => <BranchList branches={info.branches} current={info.branch} value={base} onChange={onBaseChange} folderId={folderId} onFetched={onFetched} onChosen={close} />}
    </Field>
  )

  return (
    <ComposerBar testId="worktree-bar" end={children}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(statusChip, mode !== 'current' && 'text-fg', problem && 'text-danger hover:text-danger data-[state=open]:text-danger')}
            aria-label={`Where it works: ${problem ?? description}`}
            title={problem ?? description}
            data-testid="worktree-mode-picker"
            data-mode={mode}
          >
            <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
            <HoverChevron />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-80"
          data-testid="worktree-menu"
          // While a name is typed, a pointer that happens to move over a row must not take the keyboard from it.
          onPointerMoveCapture={(event) => {
            if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) event.preventDefault()
          }}
        >
          {shown.map((item) => (
            <div key={item.id}>
              <DropdownMenuItem
                disabled={(item.id === 'worktree' && !canBranch) || (item.id === 'sandbox' && sandboxProblem !== null)}
                // The folder has nothing more to set, so choosing it is done; the others show their settings below them.
                onSelect={(event) => {
                  if (item.id !== 'current') event.preventDefault()
                  onModeChange(item.id)
                }}
                tall
                data-testid={`worktree-mode-${item.id}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block">{item.label}</span>
                  <span className="block text-[11px] leading-snug text-fg-subtle">
                    {item.id === 'worktree' && !canBranch
                      ? 'This repository has no branches yet.'
                      : item.id === 'sandbox' && sandboxProblem ? sandboxProblem : item.description}
                  </span>
                </span>
                {item.id === mode && <Check className="mt-0.5 text-accent" />}
              </DropdownMenuItem>
              {item.id === mode && mode === 'worktree' && (
                <div role="group" aria-label="New worktree" className={FIELDS}>
                  {branchField}
                  <BranchNameField value={branchName} problem={problem} onChange={onBranchNameChange} onDone={() => setOpen(false)} />
                  {problem && (
                    <p id="worktree-branch-problem" role="status" data-testid="worktree-branch-problem" className="px-[9px] pb-1 text-[11px] leading-snug text-danger">
                      {problem}
                    </p>
                  )}
                </div>
              )}
              {item.id === mode && mode === 'sandbox' && (
                <div role="group" aria-label="Sandbox" className={FIELDS} data-testid="sandbox-options">
                  <SandboxField sandboxes={sandboxes} value={existing} onChange={(next) => onExistingChange?.(next)} />
                  {!existing && branchField}
                  {!existing && <StackField value={stack} onChange={(next) => onStackChange?.(next)} />}
                  {joined && (
                    <p className="px-[9px] pb-1 pt-0.5 text-[11px] leading-snug text-fg-muted">
                      <span data-testid="sandbox-joined-branch">Works on {joined.branch}.</span>
                      {joined.threadIds.length > 0 && (
                        <span data-testid="sandbox-joined-note">
                          {' '}Shares its files and branch with {joined.threadIds.length === 1 ? 'one other thread' : `${joined.threadIds.length} other threads`}: changes one makes, the others see.
                        </span>
                      )}
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </ComposerBar>
  )
}

/** The settings of the chosen place, set in under it. */
const FIELDS = 'mb-1 ml-[9px] border-l border-line pl-1'
