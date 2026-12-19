import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import {
  AlertCircle, ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  Cloud, CloudDownload, Copy, Crosshair, Filter, FolderGit2, GitBranch, GitCommitHorizontal, LoaderCircle, Search,
  SlidersHorizontal, Tag, X,
} from 'lucide-react'
import type {
  GitChangeStatus, GitGraphCommit, GitGraphRef, GitGraphScope, GitRootRequest, InboxChangeDiff, InboxChangesResponse,
  InboxGitCommitDetails, InboxGitGraph,
} from '@shared/types'
import { cn } from '@/lib/utils'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { authorInitials, compactCommitTime, layoutGitGraph, relativeCommitTime, type GraphRow } from '@/lib/git-graph'
import { useInboxChanges, inboxChangesKey } from '@/store/inbox-changes'
import { useWorkspace } from '@/store/workspace'
import { codeViewerFontFamily, getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { ChangeCounts, ChangeDiffBody, StatusMark } from './InboxChanges'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSwitchItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  contain, graphThreadMarkerWidth, markerKey,
  GraphThreadMarker, GraphThreadsMenu, placeGraphThreads, saveGraphThreadsShown, storedGraphThreadsShown, threadCheckouts,
  type PlacedThread,
} from './GitGraphThreads'

/** Commits read at first, and added each time the list nears its end. */
export const GRAPH_PAGE = 400
const GRAPH_MAX = 5000
const ROW_HEIGHT = 30
const LANE_WIDTH = 14
/** Lanes drawn before the graph column stops growing; wider history is cut at its edge. */
const MAX_DRAWN_LANES = 18
const OVERSCAN = 12
/** The floating header over the page, which the list scrolls under. */
const HEADER_SPACE = 52
/** The find bar under the header, which the list makes room for while it is open. */
const FIND_SPACE = 48
/** The pseudo-commit for uncommitted changes, which no real object name can equal. */
const WORKING = 'working-tree'
const SCOPE_KEY = 'mde.inbox.gitGraph.scope'
const COLUMNS_KEY = 'mde.gitGraph.columns'
const SCOPES: Array<{ value: GitGraphScope; label: string; menu: string; title: string }> = [
  { value: 'all', label: 'All', menu: 'All branches', title: 'Local and remote branches, and tags' },
  { value: 'local', label: 'Local', menu: 'Local branches', title: 'Without branches only on a remote' },
  { value: 'head', label: 'Current', menu: 'Current branch', title: 'Only the history of the checked-out commit' },
]

/** Theme colors the lanes take in turn, so a graph matches the chosen theme. */
const LANE_COLORS = [
  'var(--color-accent)',
  'var(--color-syntax-type)',
  'var(--color-syntax-keyword)',
  'var(--color-warn)',
  'var(--color-ok)',
  'var(--color-danger)',
  'var(--color-syntax-function)',
  'var(--color-syntax-string)',
]
export const laneColor = (index: number): string => LANE_COLORS[index % LANE_COLORS.length]!

function storedScope(): GitGraphScope {
  try {
    const value = localStorage.getItem(SCOPE_KEY)
    return value === 'local' || value === 'head' ? value : 'all'
  } catch {
    return 'all'
  }
}

function saveScope(scope: GitGraphScope): void {
  try { localStorage.setItem(SCOPE_KEY, scope) } catch { /* the choice is only a convenience */ }
}

function storedColumns(): boolean {
  try { return localStorage.getItem(COLUMNS_KEY) !== 'off' } catch { return true }
}

function saveColumns(shown: boolean): void {
  try { localStorage.setItem(COLUMNS_KEY, shown ? 'on' : 'off') } catch { /* the choice is only a convenience */ }
}

const short = (hash: string): string => hash.slice(0, 7)

/**
 * A commit body as paragraphs: Git messages are usually wrapped at 72 columns, which reads badly in
 * a narrower or wider pane, so the lines of a plain paragraph are joined. Lists, indented text
 * (code, quotes) and trailers keep their lines.
 */
export function commitBodyParagraphs(body: string): string[] {
  return body.split(/\n\s*\n/).map((paragraph) => {
    const lines = paragraph.split('\n')
    const structured = lines.some((line) => /^\s*(?:[-*+•]|\d+[.)])\s/.test(line) || /^\s{2,}|^\t|^>/.test(line) || /^[A-Z][\w-]+: /.test(line))
    return structured ? paragraph : lines.map((line) => line.trim()).join(' ')
  }).filter((paragraph) => paragraph.trim())
}

/** A local branch, with the remote branches of the same name that point at the same commit. */
export interface RefChip {
  key: string
  kind: 'head' | 'branch' | 'remote' | 'tag'
  name: string
  current: boolean
  remotes: string[]
}

/**
 * The chips a commit shows: the checked-out branch first, then other branches, remote branches and
 * tags. A remote branch that names the same branch at the same commit (`origin/main` beside `main`)
 * joins the local chip, which then shows a cloud for it.
 */
export function refChips(refs: readonly GitGraphRef[], branch: string | null, detachedHead: boolean): RefChip[] {
  const chips: RefChip[] = []
  if (detachedHead) chips.push({ key: 'HEAD', kind: 'head', name: 'HEAD', current: true, remotes: [] })
  const remotes = refs.filter((ref) => ref.kind === 'remote')
  const joined = new Set<string>()
  const locals = refs.filter((ref) => ref.kind === 'branch')
    .sort((a, b) => Number(b.name === branch) - Number(a.name === branch))
  for (const ref of locals) {
    const same = remotes.filter((remote) => remote.name.slice(remote.name.indexOf('/') + 1) === ref.name)
    for (const remote of same) joined.add(remote.name)
    chips.push({
      key: `b:${ref.name}`, kind: 'branch', name: ref.name, current: ref.name === branch,
      remotes: same.map((remote) => remote.name.slice(0, remote.name.indexOf('/'))),
    })
  }
  for (const ref of remotes) {
    if (!joined.has(ref.name)) chips.push({ key: `r:${ref.name}`, kind: 'remote', name: ref.name, current: false, remotes: [] })
  }
  for (const ref of refs) {
    if (ref.kind === 'tag') chips.push({ key: `t:${ref.name}`, kind: 'tag', name: ref.name, current: false, remotes: [] })
  }
  return chips
}

/**
 * A branch, remote branch or tag at a commit, quietly: a branch is its name on a faint wash of its lane's colour
 * (stronger, with a check, for the checked-out one), a tag or a branch only on a remote is plain text.
 */
function Chip({ chip, color }: { chip: RefChip; color: string }): JSX.Element {
  const label = chip.kind === 'tag' ? `Tag ${chip.name}`
    : chip.kind === 'remote' ? `Remote branch ${chip.name}`
      : chip.kind === 'head' ? 'Detached HEAD'
        : `${chip.current ? 'Current branch' : 'Branch'} ${chip.name}${chip.remotes.length ? `, same as ${chip.remotes.map((r) => `${r}/${chip.name}`).join(', ')}` : ''}`
  const common = { title: label, 'aria-label': label, 'data-testid': 'git-graph-ref', 'data-kind': chip.kind, 'data-current': chip.current || undefined }
  if (chip.kind === 'tag' || chip.kind === 'remote') {
    const Icon = chip.kind === 'tag' ? Tag : Cloud
    return (
      <span {...common} className={cn('inline-flex h-[19px] max-w-[220px] shrink-0 items-center gap-1 text-[11.5px] leading-none', chip.kind === 'tag' ? 'text-warn' : 'text-fg-subtle')}>
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">{chip.name}</span>
      </span>
    )
  }
  const Icon = chip.kind === 'head' ? GitCommitHorizontal : chip.current ? Check : GitBranch
  return (
    <span
      {...common}
      className={cn('inline-flex h-[19px] max-w-[220px] shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] leading-none', chip.current ? 'font-semibold' : 'font-medium')}
      style={{ color, background: `color-mix(in oklab, ${color} ${chip.current ? 20 : 11}%, transparent)` }}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{chip.name}</span>
      {chip.remotes.length > 0 && <Cloud className="h-3 w-3 shrink-0 opacity-60" aria-hidden />}
    </span>
  )
}

const CHIP_GAP = 6
/** The `+3` chip that stands for the chips a row has no room for. */
const MORE_CHIP_WIDTH = 40

/** How wide a chip is drawn, near enough to count how many fit: its icon and padding, and its name. */
export function refChipWidth(chip: RefChip): number {
  return Math.min(220, 30 + Math.ceil(chip.name.length * 6.4) + (chip.remotes.length ? 16 : 0))
}

/**
 * How many of a commit's chips are shown in its row, given the room there is for them; the rest go
 * behind a `+N` chip, which needs room of its own. The first (the checked-out branch, when it is
 * here) is always shown. `null` is a row not yet measured, which shows them all.
 */
export function fitRefChips(chips: readonly RefChip[], available: number | null): number {
  if (available === null || chips.length <= 1) return chips.length
  const widths = chips.map(refChipWidth)
  const all = widths.reduce((sum, width) => sum + width, 0) + CHIP_GAP * (chips.length - 1)
  if (all <= available) return chips.length
  let used = MORE_CHIP_WIDTH
  let count = 0
  for (const width of widths) {
    if (used + width + CHIP_GAP > available) break
    used += width + CHIP_GAP
    count++
  }
  return Math.max(1, Math.min(count, chips.length - 1))
}

/** The chips a row had no room for, behind one chip that lists them. */
function MoreChips({ chips, color }: { chips: readonly RefChip[]; color: string }): JSX.Element {
  const names = chips.map((chip) => chip.name).join('\n')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="git-graph-more-refs"
          title={`${chips.length} more here:\n${names}`}
          aria-label={`${chips.length} more branches and tags at this commit`}
          onClick={contain}
          onKeyDown={markerKey}
          className={cn(
            'inline-flex h-[19px] shrink-0 items-center rounded-md bg-hover px-1.5 text-[11px] leading-none tabular-nums text-fg-muted outline-none',
            'transition-colors hover:bg-active hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 data-[state=open]:bg-active data-[state=open]:text-fg',
          )}
        >
          +{chips.length}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(22rem,60vh)] w-80 overflow-y-auto" onClick={contain} onKeyDown={contain}>
        <DropdownMenuLabel>{chips.length} more at this commit</DropdownMenuLabel>
        <div className="flex flex-wrap gap-1.5 px-2 pb-1.5 pt-0.5" data-testid="git-graph-more-refs-list">
          {chips.map((chip) => <Chip key={chip.key} chip={chip} color={color} />)}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const laneX = (lane: number): number => LANE_WIDTH / 2 + lane * LANE_WIDTH + 6

function segmentPath(from: number, to: number, half: 'top' | 'bottom'): string {
  const middle = ROW_HEIGHT / 2
  const x1 = laneX(from)
  const x2 = laneX(to)
  const [y1, y2] = half === 'top' ? [0, middle] : [middle, ROW_HEIGHT]
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`
  // A line changing lanes bends within its half-row, leaving and arriving vertically.
  return `M ${x1} ${y1} C ${x1} ${y1 + middle * 0.9}, ${x2} ${y1 + middle * 0.1}, ${x2} ${y2}`
}

function GraphCell({ row, width, kind, lines = true }: { row: GraphRow; width: number; kind: 'commit' | 'merge' | 'head' | 'working'; lines?: boolean }): JSX.Element {
  const color = laneColor(row.color)
  const x = laneX(row.column)
  const y = ROW_HEIGHT / 2
  return (
    <svg width={width} height={ROW_HEIGHT} className="shrink-0 overflow-hidden" aria-hidden>
      {lines && row.segments.map((segment, index) => (
        <path
          key={index}
          d={segmentPath(segment.from, segment.to, segment.half)}
          fill="none"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeDasharray={segment.dashed ? '3 3' : undefined}
          style={{ stroke: laneColor(segment.color) }}
        />
      ))}
      {kind === 'working' ? (
        <circle cx={x} cy={y} r={4.5} strokeWidth={1.5} strokeDasharray="2.5 2" style={{ stroke: 'var(--color-fg-muted)', fill: 'var(--color-bg)' }} />
      ) : kind === 'head' ? (
        <>
          <circle cx={x} cy={y} r={6.5} strokeWidth={1.75} style={{ stroke: color, fill: 'var(--color-bg)' }} />
          <circle cx={x} cy={y} r={3} style={{ fill: color }} />
        </>
      ) : kind === 'merge' ? (
        <circle cx={x} cy={y} r={4} strokeWidth={1.75} style={{ stroke: color, fill: 'var(--color-bg)' }} />
      ) : (
        <circle cx={x} cy={y} r={4} style={{ fill: color }} />
      )}
    </svg>
  )
}

/** The author as a small round mark with their initials, in a colour that stays theirs. */
function AuthorMark({ author }: { author: string }): JSX.Element {
  let hash = 0
  for (const char of author) hash = (hash * 31 + char.charCodeAt(0)) | 0
  const tone = LANE_COLORS[Math.abs(hash) % LANE_COLORS.length]!
  return (
    <span
      title={author}
      aria-label={author}
      data-testid="git-graph-author"
      className="flex h-[18px] w-[18px] shrink-0 select-none items-center justify-center rounded-full text-[9px] font-semibold leading-none"
      style={{ color: `color-mix(in oklab, ${tone} 75%, var(--color-fg))`, background: `color-mix(in oklab, ${tone} 24%, var(--color-panel))` }}
    >
      {authorInitials(author)}
    </span>
  )
}

function matches(commit: GitGraphCommit, refs: readonly GitGraphRef[] | undefined, query: string): boolean {
  if (!query) return true
  return commit.subject.toLowerCase().includes(query)
    || commit.author.toLowerCase().includes(query)
    || commit.hash.startsWith(query)
    || Boolean(refs?.some((ref) => ref.name.toLowerCase().includes(query)))
}

interface GraphState {
  value?: InboxGitGraph
  loading: boolean
  error?: string
}

/** A file of a commit or of the uncommitted changes, as the panel lists it. */
interface PanelFile {
  path: string
  from?: string
  status: GitChangeStatus
  additions: number
  deletions: number
  binary?: boolean
}

function Kbd({ children }: { children: ReactNode }): JSX.Element {
  return <kbd className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded border border-line-strong px-1 font-sans text-[10.5px] leading-none text-fg-muted">{children}</kbd>
}

/** The small key hints at the foot of a panel. */
function Hints({ children }: { children: ReactNode }): JSX.Element {
  return <div className="flex h-9 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t border-line px-3 text-[11.5px] text-fg-subtle">{children}</div>
}

/** A tool in the header's cluster: an icon, and a label where one helps. */
const tool = cn(
  'flex h-7 shrink-0 items-center gap-1.5 rounded-md text-[12.5px] text-fg-muted outline-none transition-colors',
  'hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-45',
  'data-[state=open]:bg-hover data-[state=open]:text-fg aria-pressed:bg-active aria-pressed:text-fg',
)

/** How the checked-out branch stands against its upstream, in a few words. */
function syncState(value: InboxGitGraph): { text: string; tone: string; ahead: number; behind: number } {
  const upstream = value.upstream
  if (!value.branch) return { text: value.head ? `detached at ${short(value.head)}` : 'no commits yet', tone: 'text-fg-subtle', ahead: 0, behind: 0 }
  if (!upstream) return { text: 'no upstream', tone: 'text-fg-subtle', ahead: 0, behind: 0 }
  if (upstream.ahead === 0 && upstream.behind === 0) return { text: `in sync with ${upstream.name}`, tone: 'text-ok', ahead: 0, behind: 0 }
  return { text: upstream.name, tone: 'text-fg-muted', ahead: upstream.ahead, behind: upstream.behind }
}

/**
 * The capsule in the middle of the header: the checked-out branch, where it stands against its upstream, and when
 * the remotes were last fetched. It opens the repository's details: upstream, remotes, the checkout's folder, and
 * Fetch.
 */
function RepoCapsule({ value, fetching, onFetch }: {
  value: InboxGitGraph | undefined
  fetching: { busy: boolean; at?: number }
  onFetch: () => void
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const worktreeName = value?.worktree?.split(/[\\/]/).filter(Boolean).pop()
  const state = value?.available ? syncState(value) : null
  const name = value?.branch ?? (value?.head ? short(value.head) : 'Git')
  const copyFolder = (): void => {
    if (!value?.worktree) return
    void window.api.clipboard.writeText(value.worktree).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }, () => undefined)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="git-graph-head"
          title="Repository: upstream, remotes, folder and Fetch"
          className="soft-card flex h-9 min-w-0 max-w-full items-center gap-2.5 rounded-full border bg-elevated pl-3 pr-2.5 text-[13px] outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent/60 data-[state=open]:bg-hover"
        >
          {value?.branch ? <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden /> : <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />}
          <span className="min-w-0 truncate font-semibold text-fg">{name}</span>
          {worktreeName && <span className="hidden max-w-[10rem] truncate text-fg-subtle @[52rem]/gitpage:block">{worktreeName}</span>}
          {state && <span aria-hidden className="h-3.5 w-px shrink-0 bg-line-strong" />}
          {fetching.busy ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-fg-muted"><LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />Fetching…</span>
          ) : state && (
            <span className={cn('flex min-w-0 items-center gap-1 text-[12px]', state.tone)}>
              {state.text.startsWith('in sync') && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              {state.ahead > 0 && <span className="flex shrink-0 items-center tabular-nums text-ok" aria-label={`${state.ahead} ahead`}><ArrowUp className="h-3 w-3" aria-hidden />{state.ahead}</span>}
              {state.behind > 0 && <span className="flex shrink-0 items-center tabular-nums text-warn" aria-label={`${state.behind} behind`}><ArrowDown className="h-3 w-3" aria-hidden />{state.behind}</span>}
              <span className="hidden truncate @[40rem]/gitpage:inline">{state.text}</span>
            </span>
          )}
          {fetching.at && !fetching.busy && (
            <span className="hidden shrink-0 text-[12px] text-fg-subtle @[60rem]/gitpage:inline" data-testid="git-graph-fetched">· fetched {relativeCommitTime(fetching.at / 1000)}</span>
          )}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-[22rem] p-1.5" onClick={contain} onKeyDown={contain}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-2 py-1.5 text-[12.5px]" data-testid="git-graph-repo">
          <dt className="text-fg-subtle">Checked out</dt>
          <dd className="min-w-0 truncate font-medium text-fg">{value?.branch ?? (value?.head ? `Detached HEAD at ${short(value.head)}` : 'No commits yet')}</dd>
          <dt className="text-fg-subtle">Upstream</dt>
          <dd className="min-w-0 truncate text-fg-muted">
            {value?.upstream
              ? `${value.upstream.name}${value.upstream.ahead || value.upstream.behind ? ` · ${value.upstream.ahead} ahead, ${value.upstream.behind} behind` : ' · in sync'}`
              : 'None'}
          </dd>
          <dt className="text-fg-subtle">Remotes</dt>
          <dd className="min-w-0 truncate text-fg-muted">{value?.remotes.length ? value.remotes.join(', ') : 'None'}</dd>
          <dt className="text-fg-subtle">Fetched</dt>
          <dd className="text-fg-muted">{fetching.at ? relativeCommitTime(fetching.at / 1000) : 'Not in this view yet'}</dd>
        </dl>
        {value?.worktree && (
          <DropdownMenuItem onSelect={(event) => { event.preventDefault(); copyFolder() }} className="gap-2 text-[12.5px]" title={value.worktree}>
            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <span className="inbox-code-font min-w-0 flex-1 truncate text-[11.5px] text-fg-muted">{value.worktree}</span>
            <span className="shrink-0 text-[11.5px] text-fg-subtle">{copied ? 'Copied' : 'Copy'}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={fetching.busy || !value || value.remotes.length === 0}
          onSelect={onFetch}
          className="gap-2 text-[12.5px]"
          data-testid="git-graph-repo-fetch"
        >
          <CloudDownload className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="flex-1">{value && value.remotes.length === 0 ? 'No remotes to fetch' : 'Fetch all remotes'}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The header's Show menu: which branches the graph reads, and what each row carries. */
function ShowMenu({ scope, onScope, threads, onThreads, columns, onColumns }: {
  scope: GitGraphScope
  onScope: (scope: GitGraphScope) => void
  /** Whether threads are marked on their commits; left out where threads are not read. */
  threads?: boolean
  onThreads: (shown: boolean) => void
  columns: boolean
  onColumns: (shown: boolean) => void
}): JSX.Element {
  const current = SCOPES.find((item) => item.value === scope)!
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn(tool, 'px-2')} data-testid="git-graph-show" title={`Showing: ${current.menu}`} aria-label={`What the graph shows: ${current.menu}`}>
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
          <span className="hidden @[44rem]/gitpage:inline">{current.label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[17rem]" onClick={contain} onKeyDown={contain}>
        <DropdownMenuLabel>Show</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={scope} onValueChange={(next) => onScope(next as GitGraphScope)}>
          {SCOPES.map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value} data-testid={`git-graph-scope-${item.value}`} className="items-start">
              <span className="flex flex-col">
                <span className="text-[12.5px]">{item.menu}</span>
                <span className="text-[11.5px] text-fg-subtle">{item.title}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {threads !== undefined && (
          <DropdownMenuSwitchItem checked={threads} onCheckedChange={(next) => onThreads(next === true)} data-testid="git-graph-threads-shown" className="text-[12.5px]">
            <span className="flex-1">Threads on their commits</span>
          </DropdownMenuSwitchItem>
        )}
        <DropdownMenuSwitchItem checked={columns} onCheckedChange={(next) => onColumns(next === true)} data-testid="git-graph-columns" className="text-[12.5px]">
          <span className="flex-1">Author and hash columns</span>
        </DropdownMenuSwitchItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A panel beside the list: a card like the rest of the app's, with a header, a body and key hints. */
function PanelCard({ label, testId, children }: { label: string; testId: string; children: ReactNode }): JSX.Element {
  return (
    <aside
      aria-label={label}
      data-testid={testId}
      className="soft-card mb-2 mr-2 mt-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-elevated"
    >
      {children}
    </aside>
  )
}

const panelHeader = 'flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3 pr-1.5'
const panelButton = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40'

/** Five little blocks, green for the share of added lines and red for the removed. */
function ChangeBar({ additions, deletions }: { additions: number; deletions: number }): JSX.Element | null {
  const total = additions + deletions
  if (total === 0) return null
  const green = Math.round((additions / total) * 5)
  return (
    <span aria-hidden className="flex shrink-0 gap-[2px]">
      {Array.from({ length: 5 }, (_, index) => <span key={index} className={cn('h-2 w-[5px] rounded-[1px]', index < green ? 'bg-ok/80' : 'bg-danger/80')} />)}
    </span>
  )
}

/**
 * The files of a commit or of the uncommitted changes, as one list the keys walk: Up and Down choose a file, Enter
 * or Right opens its diff.
 */
function FileList({ files, active, testId, itemTestId, listRef, onActive, onOpen, onBack }: {
  files: readonly PanelFile[]
  active: string | null
  testId: string
  itemTestId: string
  listRef: RefObject<HTMLDivElement>
  onActive: (path: string) => void
  onOpen: (path: string) => void
  onBack: () => void
}): JSX.Element {
  const index = active === null ? -1 : files.findIndex((file) => file.path === active)
  useEffect(() => {
    if (index < 0) return
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [index, listRef])
  return (
    <div
      ref={listRef}
      tabIndex={0}
      role="listbox"
      aria-label="Files"
      aria-activedescendant={index >= 0 ? `git-graph-file-${index}` : undefined}
      data-testid={testId}
      className="-mx-1 flex flex-col rounded-lg outline-none"
      // Coming to the list with none chosen chooses the first, so the keys have something to act on.
      onFocus={(event) => { if (event.target === event.currentTarget && index < 0 && files[0]) onActive(files[0].path) }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          const next = Math.max(0, Math.min(files.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
          if (files[next]) onActive(files[next]!.path)
        } else if ((event.key === 'Enter' || event.key === 'ArrowRight') && files[index]) {
          event.preventDefault()
          event.stopPropagation()
          onOpen(files[index]!.path)
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault()
          event.stopPropagation()
          onBack()
        }
      }}
    >
      {files.map((file, at) => {
        const slash = file.path.lastIndexOf('/') + 1
        return (
          <div
            key={file.path}
            id={`git-graph-file-${at}`}
            role="option"
            aria-selected={at === index}
            data-index={at}
            data-testid={itemTestId}
            title={`${file.from ? `${file.from} → ${file.path}` : file.path}\nOpen the diff`}
            onClick={() => onOpen(file.path)}
            className={cn('flex h-7 min-w-0 cursor-default items-center gap-2.5 rounded-md px-2 text-[12.5px]', at === index ? 'bg-active' : 'hover:bg-hover')}
          >
            <StatusMark status={file.status} />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-fg">{file.path.slice(slash)}</span>
              {slash > 0 && <span className="ml-2 text-[11.5px] text-fg-subtle">{file.path.slice(0, slash)}</span>}
            </span>
            <span className="inbox-code-font shrink-0 text-[11px]"><ChangeCounts additions={file.additions} deletions={file.deletions} binary={file.binary} /></span>
            <ChangeBar additions={file.additions} deletions={file.deletions} />
          </div>
        )
      })}
    </div>
  )
}

/** A commit's details beside the list: its message, who and when, its branches and threads, parents and files. */
function CommitPanel({
  commit, details, chips, color, threads, currentThreadId, onOpenThread, parentSubject, canStep, activeFile, filesRef,
  onStep, onSelect, onActiveFile, onOpenFile, onBack, onClose,
}: {
  commit: GitGraphCommit
  details: { value?: InboxGitCommitDetails; error?: string } | undefined
  chips: RefChip[]
  color: string
  threads?: readonly PlacedThread[]
  currentThreadId?: string
  onOpenThread?: (threadId: string) => void
  /** The subject of a parent among the loaded commits; undefined for one further down. */
  parentSubject: (hash: string) => string | undefined
  canStep: { newer: boolean; older: boolean }
  activeFile: string | null
  filesRef: RefObject<HTMLDivElement>
  onStep: (by: -1 | 1) => void
  onSelect: (hash: string) => void
  onActiveFile: (path: string) => void
  onOpenFile: (path: string) => void
  onBack: () => void
  onClose: () => void
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const [full, setFull] = useState(false)
  useEffect(() => { setCopied(false); setFull(false) }, [commit.hash])
  const value = details?.value
  const message = value?.message ?? commit.subject
  const newline = message.indexOf('\n')
  const subject = newline >= 0 ? message.slice(0, newline) : message
  const body = newline >= 0 ? message.slice(newline + 1).replace(/^\s*\n/, '') : ''
  const paragraphs = commitBodyParagraphs(body)
  const long = paragraphs.length > 1 || body.length > 260
  const copy = (): void => {
    void window.api.clipboard.writeText(commit.hash).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }, () => undefined)
  }
  const totals = value?.files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 })
  const when = new Date((value?.authorTime ?? commit.time) * 1000)
  return (
    <PanelCard label={`Commit ${short(commit.hash)}`} testId="git-graph-details">
      <div className={panelHeader}>
        <GitCommitHorizontal className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
        <span className="text-[12.5px] text-fg-muted">Commit</span>
        <button
          type="button"
          onClick={copy}
          title={copied ? 'Copied' : 'Copy full commit hash'}
          aria-label="Copy full commit hash"
          className="inbox-code-font flex h-6 items-center gap-1.5 rounded-md bg-hover px-1.5 text-[12px] text-fg outline-none transition-colors hover:bg-active focus-visible:ring-1 focus-visible:ring-accent/60"
        >
          {short(commit.hash)}
          {copied ? <Check className="h-3 w-3 text-ok" aria-hidden /> : <Copy className="h-3 w-3 text-fg-subtle" aria-hidden />}
        </button>
        <span className="flex-1" />
        <button type="button" className={panelButton} disabled={!canStep.newer} title="Newer commit (Up in the list)" aria-label="Newer commit" onClick={() => onStep(-1)}>
          <ChevronUp className="h-4 w-4" />
        </button>
        <button type="button" className={panelButton} disabled={!canStep.older} title="Older commit (Down in the list)" aria-label="Older commit" onClick={() => onStep(1)}>
          <ChevronDown className="h-4 w-4" />
        </button>
        <button type="button" className={panelButton} title="Close (Esc)" aria-label="Close commit details" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-3.5">
        <h3 className="select-text break-words text-[15px] font-semibold leading-snug text-fg">{subject}</h3>
        <div className="mt-2 flex min-w-0 items-center gap-2 text-[12.5px] text-fg-muted">
          <AuthorMark author={value?.author ?? commit.author} />
          <span className="min-w-0 truncate text-fg">{value?.author ?? commit.author}</span>
          <span aria-hidden className="text-fg-subtle">·</span>
          <span className="shrink-0" title={when.toLocaleString()}>{relativeCommitTime(when.getTime() / 1000)}</span>
          <span className="hidden shrink-0 text-fg-subtle @[56rem]/gitpage:inline">{when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
        </div>
        {value && value.committer !== value.author && (
          <p className="mt-1 truncate text-[12px] text-fg-subtle">Committed by {value.committer}</p>
        )}
        {(chips.length > 0 || (threads?.length && onOpenThread)) && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => <Chip key={chip.key} chip={chip} color={color} />)}
            {threads && onOpenThread && <GraphThreadMarker threads={threads} currentId={currentThreadId} onOpen={onOpenThread} />}
          </div>
        )}
        {paragraphs.length > 0 && (
          <div className="mt-3">
            <div className={cn('space-y-2 text-[13px] leading-relaxed text-fg-muted', !full && long && 'line-clamp-4')} data-testid="git-graph-body">
              {(full ? paragraphs : paragraphs.slice(0, 2)).map((paragraph, index) => (
                <p key={index} className="select-text whitespace-pre-wrap break-words">{paragraph}</p>
              ))}
            </div>
            {long && (
              <button type="button" onClick={() => setFull((open) => !open)} className="mt-1 text-[12px] text-accent hover:underline">
                {full ? 'Show less' : 'Show full message'}
              </button>
            )}
          </div>
        )}
        {commit.parents.length > 0 && (
          <div className="mt-3 flex flex-col gap-1">
            {commit.parents.map((parent, index) => {
              const parentLine = parentSubject(parent)
              return (
                <button
                  key={parent}
                  type="button"
                  disabled={parentLine === undefined}
                  data-testid="git-graph-parent"
                  title={parentLine !== undefined ? `Go to ${parent}` : `${parent} (further down than the commits loaded)`}
                  onClick={() => onSelect(parent)}
                  className="flex min-w-0 items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent/60 disabled:hover:bg-transparent"
                >
                  <span className="shrink-0 text-fg-subtle">{index === 0 ? 'Parent' : 'Merged'}</span>
                  <span className="inbox-code-font shrink-0 text-[12px] text-accent">{short(parent)}</span>
                  <span className="min-w-0 flex-1 truncate text-fg-muted">{parentLine ?? ''}</span>
                  {parentLine !== undefined && <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                </button>
              )
            })}
          </div>
        )}
        <div className="mb-1.5 mt-4 flex items-center gap-2">
          <span className="text-[12.5px] font-medium text-fg">
            {value ? `${value.files.length}${value.truncated ? '+' : ''} ${value.files.length === 1 ? 'file' : 'files'}` : 'Files'}
          </span>
          {totals && <span className="inbox-code-font text-[11.5px]"><ChangeCounts additions={totals.additions} deletions={totals.deletions} /></span>}
          {commit.parents.length > 1 && <span className="text-[11.5px] text-fg-subtle">against the first parent</span>}
        </div>
        {details?.error ? (
          <p role="alert" className="flex items-center gap-2 py-2 text-[12px] text-danger">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />{details.error}
          </p>
        ) : !value ? (
          <p role="status" className="flex items-center gap-2 py-2 text-[12px] text-fg-muted">
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" aria-hidden />Loading commit…
          </p>
        ) : value.files.length === 0 ? (
          <p className="py-2 text-[12px] text-fg-muted">No file changes.</p>
        ) : (
          <FileList
            files={value.files}
            active={activeFile}
            testId="git-graph-files"
            itemTestId="git-graph-commit-file"
            listRef={filesRef}
            onActive={onActiveFile}
            onOpen={onOpenFile}
            onBack={onBack}
          />
        )}
        {value?.truncated && <p className="pt-1 text-[11px] text-fg-subtle">Only the first {value.files.length} files are listed.</p>}
      </div>
      <Hints>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> open diff</span>
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> files</span>
        <span className="flex items-center gap-1"><Kbd>Esc</Kbd> back to commits</span>
      </Hints>
    </PanelCard>
  )
}

/** The uncommitted changes beside the list, chosen from the dashed row above HEAD. */
function WorkingPanel({ value, activeFile, filesRef, onActiveFile, onOpenFile, onBack, onClose }: {
  value: InboxChangesResponse | undefined
  activeFile: string | null
  filesRef: RefObject<HTMLDivElement>
  onActiveFile: (path: string) => void
  onOpenFile: (path: string) => void
  onBack: () => void
  onClose: () => void
}): JSX.Element {
  const files = value?.available ? value.files : undefined
  return (
    <PanelCard label="Uncommitted changes" testId="git-graph-working">
      <div className={panelHeader}>
        <span className="h-3 w-3 shrink-0 rounded-full border-[1.5px] border-dashed border-fg-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg">Uncommitted changes</span>
        <button type="button" className={panelButton} title="Close (Esc)" aria-label="Close uncommitted changes" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-3">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="text-[12.5px] font-medium text-fg">{value?.available ? `${value.fileCount} ${value.fileCount === 1 ? 'file' : 'files'}` : 'Files'}</span>
          {value?.available && <span className="inbox-code-font text-[11.5px]"><ChangeCounts additions={value.additions} deletions={value.deletions} /></span>}
          <span className="text-[11.5px] text-fg-subtle">staged, unstaged and untracked, against HEAD</span>
        </div>
        {value && !value.available ? (
          <p className="py-2 text-[12px] text-fg-muted">{value.reason ?? 'Git changes are not available here.'}</p>
        ) : !files ? (
          <p role="status" className="flex items-center gap-2 py-2 text-[12px] text-fg-muted">
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" aria-hidden />Loading changes…
          </p>
        ) : files.length === 0 ? (
          <p className="py-2 text-[12px] text-fg-muted">No uncommitted changes.</p>
        ) : (
          <FileList
            files={files}
            active={activeFile}
            testId="git-graph-working-files"
            itemTestId="git-graph-working-file"
            listRef={filesRef}
            onActive={onActiveFile}
            onOpen={onOpenFile}
            onBack={onBack}
          />
        )}
      </div>
      <Hints>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> open diff</span>
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> files</span>
        <span className="flex items-center gap-1"><Kbd>Esc</Kbd> back to commits</span>
      </Hints>
    </PanelCard>
  )
}

/**
 * One file's diff in the place of the panel, wide, with the way back to the commit and the commit's other files
 * a step away (Ctrl+Up, Ctrl+Down).
 */
function DiffPanel({ identity, label, note, file, position, readDiff, reloadKey, diffRef, onStepFile, onBack, onClose }: {
  identity: string
  /** The commit's short hash, or "Uncommitted". */
  label: string
  note: string
  file: PanelFile
  position: { index: number; count: number }
  readDiff: (path: string) => Promise<InboxChangeDiff>
  reloadKey?: unknown
  diffRef: RefObject<HTMLDivElement>
  onStepFile: (by: -1 | 1) => void
  onBack: () => void
  onClose: () => void
}): JSX.Element {
  const slash = file.path.lastIndexOf('/') + 1
  return (
    <PanelCard label={`Diff of ${file.path}`} testId="git-graph-diff">
      <div className={panelHeader}>
        <button type="button" className={panelButton} title="Back to the commit (Esc)" aria-label="Back to the commit" onClick={onBack}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="inbox-code-font shrink-0 text-[12px] text-fg-muted">{label}</span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
        <span className="min-w-0 truncate text-[12.5px]" title={file.path}>
          {slash > 0 && <span className="text-fg-subtle">{file.path.slice(0, slash)}</span>}
          <span className="font-medium text-fg">{file.path.slice(slash)}</span>
        </span>
        <StatusMark status={file.status} />
        <span className="inbox-code-font shrink-0 text-[11.5px]"><ChangeCounts additions={file.additions} deletions={file.deletions} binary={file.binary} /></span>
        <span className="flex-1" />
        <span className="flex shrink-0 items-center text-[12px] tabular-nums text-fg-muted">
          <button type="button" className={panelButton} disabled={position.index <= 0} title="Previous file (Ctrl+Up)" aria-label="Previous file" onClick={() => onStepFile(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span data-testid="git-graph-diff-position">{position.index + 1} / {position.count}</span>
          <button type="button" className={panelButton} disabled={position.index >= position.count - 1} title="Next file (Ctrl+Down)" aria-label="Next file" onClick={() => onStepFile(1)}>
            <ChevronRight className="h-4 w-4" />
          </button>
        </span>
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line-strong" />
        <button type="button" className={panelButton} title="Close the panel" aria-label="Close the diff" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="shrink-0 border-b border-line px-4 py-1.5 text-[11.5px] text-fg-subtle">{note}</p>
      <div
        ref={diffRef}
        tabIndex={0}
        data-testid="git-graph-diff-body"
        data-path={file.path}
        className="min-h-0 flex-1 overflow-auto outline-none"
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            event.stopPropagation()
            onStepFile(event.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      >
        <ChangeDiffBody identity={identity} file={file} reloadKey={reloadKey} readDiff={readDiff} />
      </div>
      <Hints>
        <span className="flex items-center gap-1"><Kbd>Ctrl+↑</Kbd><Kbd>Ctrl+↓</Kbd> previous / next file</span>
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> in the list: other commit, same file</span>
        <span className="flex items-center gap-1"><Kbd>Esc</Kbd> back to the commit</span>
      </Hints>
    </PanelCard>
  )
}

/** The find bar under the header: like the conversation's, with a switch that hides the commits that do not match. */
function FindBar({ query, onQuery, position, count, only, onOnly, onStep, onClose, inputRef }: {
  query: string
  onQuery: (query: string) => void
  position: number
  count: number
  only: boolean
  onOnly: (only: boolean) => void
  onStep: (backwards: boolean) => void
  onClose: () => void
  inputRef: RefObject<HTMLInputElement>
}): JSX.Element {
  const needle = query.trim()
  return (
    <div className="absolute right-3 top-[56px] z-30 w-[min(28rem,calc(100%-1.5rem))]" data-testid="git-graph-find">
      <div className="soft-card flex h-10 items-center gap-1.5 rounded-xl border bg-elevated pl-3 pr-1.5 text-[13px]">
        <Search className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="Find by message, author, branch, tag or hash"
          aria-label="Find commits"
          data-testid="git-graph-search"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); onStep(event.shiftKey) }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:hidden"
        />
        {needle && (
          <span className="shrink-0 text-[12px] tabular-nums text-fg-muted" aria-live="polite" data-testid="git-graph-find-count">
            {count ? `${position >= 0 ? position + 1 : '–'} of ${count}` : 'None'}
          </span>
        )}
        <button type="button" className={panelButton} disabled={!count} title="Previous match (Shift+Enter)" aria-label="Previous match" onClick={() => onStep(true)}>
          <ChevronUp className="h-4 w-4" />
        </button>
        <button type="button" className={panelButton} disabled={!count} title="Next match (Enter)" aria-label="Next match" onClick={() => onStep(false)}>
          <ChevronDown className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-pressed={only}
          data-testid="git-graph-find-only"
          title={only ? 'Show every commit, the others dimmed' : 'Show only the matching commits'}
          aria-label="Only matching commits"
          onClick={() => onOnly(!only)}
          className={cn(panelButton, only && 'bg-active text-fg')}
        >
          <Filter className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={panelButton} title="Close (Esc)" aria-label="Close find" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

export interface GitGraphPanelProps {
  open: boolean
  /** What the graph shows (a thread or a terminal); a new identity starts afresh. */
  identity: string
  source: GitRootRequest
  onClose: () => void
  /** What closing goes back to, for the header's back button: "Conversation" or "Terminals". */
  backLabel?: string
  /** The checkout's uncommitted files, shown as a dashed row above HEAD when there are any. */
  workingCount: number
  /** Changes when the checkout may have changed (a commit, a checkout); the graph is read again. */
  refreshKey?: string
  /**
   * Opens an Inbox thread. With it, the graph also shows which threads run in the repository's
   * checkouts and at which commit; without it, threads are not read at all.
   */
  onOpenThread?: (threadId: string) => void
}

/** Whether a key is Ctrl+Shift+G (Cmd+Shift+G on a Mac), which shows and hides the graph. */
export function isGraphKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, mac: boolean): boolean {
  const primary = mac ? event.metaKey : event.ctrlKey
  return primary && event.shiftKey && !event.altKey && (event.key.toLowerCase() === 'g' || event.code === 'KeyG')
}

/**
 * The Git graph of an Inbox thread's checkout, laid over the conversation. It gives way to a file opened
 * from the tree, and closes when the thread is left. Ctrl+Shift+G shows and hides it.
 */
export function GitGraphView({ threadId }: { threadId: string }): JSX.Element | null {
  const open = useInboxChanges((s) => s.graphThreadId === threadId)
  const treeFile = useWorkspace((s) => s.openFiles[threadId])
  const changes = useInboxChanges((s) => s.entries[inboxChangesKey(threadId)]?.value)
  const mac = useWorkspace((s) => s.platform?.platform === 'darwin')
  const source = useMemo(() => ({ threadId }), [threadId])
  useEffect(() => {
    if (open && treeFile !== undefined) useInboxChanges.getState().closeGraph()
  }, [open, treeFile])
  // Leaving the thread, or the Inbox, closes the graph.
  useEffect(() => () => {
    if (useInboxChanges.getState().graphThreadId === threadId) useInboxChanges.getState().closeGraph()
  }, [threadId])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isGraphKey(event, mac) || event.defaultPrevented) return
      if (useWorkspace.getState().activeWorkspaceView !== 'inbox') return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.xterm, [role="dialog"], [role="menu"]')) return
      event.preventDefault()
      const store = useInboxChanges.getState()
      if (store.graphThreadId === threadId) store.closeGraph()
      else store.openGraph(threadId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [threadId, mac])
  return (
    <GitGraphPanel
      open={open}
      identity={threadId}
      source={source}
      backLabel="Conversation"
      onClose={() => useInboxChanges.getState().closeGraph()}
      // Another thread takes the graph's place; this one is beneath it already.
      onOpenThread={(id) => {
        useInboxChanges.getState().closeGraph()
        if (id !== threadId) useWorkspace.getState().selectInboxThread(id)
      }}
      workingCount={changes?.available ? changes.fileCount : 0}
      // A commit made in the thread changes the working tree, which the Changes watcher notices.
      refreshKey={changes ? JSON.stringify([changes.branch, changes.fileCount, changes.additions, changes.deletions]) : undefined}
    />
  )
}

/** What is open beside the list: the chosen commit's (or the uncommitted changes') details, or one file's diff. */
type Panel = { level: 'details' } | { level: 'diff'; path: string }

/**
 * The Git graph of a checkout: every commit up to the newest with the lanes that join them, the
 * branches, remote branches and tags that point at them, and where HEAD is. Laid over the conversation
 * (Inbox) or the terminals (Sessions), as a page with the app's floating header.
 *
 * It is one stack of levels, and Escape (or Left) always goes back exactly one: the diff to the commit, the
 * commit to the list, the list back to what the graph was opened from. Each level keeps its place.
 */
export function GitGraphPanel({ open, identity, source, onClose, backLabel = 'Back', workingCount, refreshKey, onOpenThread }: GitGraphPanelProps): JSX.Element | null {
  const [scope, setScope] = useState<GitGraphScope>(storedScope)
  const [columns, setColumns] = useState(storedColumns)
  const [limit, setLimit] = useState(GRAPH_PAGE)
  const [state, setState] = useState<GraphState>({ loading: true })
  const [fetching, setFetching] = useState<{ busy: boolean; error?: string; at?: number }>({ busy: false })
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [find, setFind] = useState<{ query: string; only: boolean } | null>(null)
  const [family, setFamily] = useState(() => getTerminalSettings().codeFamily)
  const [view, setView] = useState({ top: 0, height: 600 })
  /** The list's width once measured, for how many chips a row has room for. */
  const [listWidth, setListWidth] = useState(0)
  const [, setTick] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const filesRef = useRef<HTMLDivElement>(null)
  const diffRef = useRef<HTMLDivElement>(null)
  const findRef = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const withThreads = Boolean(onOpenThread)
  const [threadsShown, setThreadsShown] = useState(storedGraphThreadsShown)
  const inboxThreads = useWorkspace((s) => s.inboxThreads)
  const listTop = HEADER_SPACE + 4 + (find ? FIND_SPACE : 0)

  const load = useCallback((nextLimit = limit, nextScope = scope) => {
    const id = ++request.current
    setState((previous) => ({ ...previous, loading: true }))
    window.api.git.graph({ ...source, limit: nextLimit, scope: nextScope, ...(withThreads ? { threads: true } : {}) }).then(
      (value) => { if (id === request.current) setState({ value, loading: false }) },
      (error) => {
        if (id === request.current) setState((previous) => ({ value: previous.value, loading: false, error: ipcErrorMessage(error, 'Could not read the Git history.') }))
      },
    )
  }, [source, limit, scope, withThreads])

  // Another thread or terminal starts afresh. Coming back keeps the chosen commit, the panel and the search, and
  // reads the graph again.
  const shown = useRef(identity)
  useEffect(() => {
    if (!open) return
    if (shown.current !== identity) {
      shown.current = identity
      setSelected(null)
      setPanel(null)
      setActiveFile(null)
      setFind(null)
      setFetching({ busy: false })
      setState({ loading: true })
    }
    setLimit(GRAPH_PAGE)
    load(GRAPH_PAGE, scope)
  }, [open, identity])
  // The list is drawn anew on coming back, so bring the chosen row into view once there are rows.
  const revealed = useRef(false)
  useEffect(() => { if (!open) revealed.current = false }, [open])

  // Polls hand over a new object each time, so only a different summary reads the graph again.
  const refreshRef = useRef(refreshKey)
  useEffect(() => {
    const previous = refreshRef.current
    refreshRef.current = refreshKey
    if (!open || previous === undefined || previous === refreshKey) return
    load()
  }, [open, refreshKey, load])

  useEffect(() => subscribeTerminalSettings(() => setFamily(getTerminalSettings().codeFamily)), [])
  // "Fetched 2 min ago" keeps its age, and the times in the list theirs.
  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 30_000)
    return () => window.clearInterval(timer)
  }, [open])
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    list.current?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [open, identity])

  useLayoutEffect(() => {
    const element = list.current
    if (!element || !open) return
    const measure = (): void => {
      setView({ top: element.scrollTop, height: element.clientHeight })
      setListWidth(element.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open, state.value === undefined, panel?.level])

  const value = state.value?.available ? state.value : undefined
  const working = Boolean(value?.head && workingCount > 0)
  // The uncommitted files: their counts on the dashed row, and the panel's list.
  const [workingFiles, setWorkingFiles] = useState<InboxChangesResponse>()
  useEffect(() => {
    if (!open || !working) return
    let current = true
    window.api.git.changes(source).then(
      (next) => { if (current) setWorkingFiles(next) },
      (error) => {
        if (current) setWorkingFiles({
          available: false, reason: ipcErrorMessage(error, 'Could not read Git changes.'), branch: null, worktree: null,
          additions: 0, deletions: 0, fileCount: 0,
        })
      },
    )
    return () => { current = false }
  }, [open, working, source, refreshKey, workingCount])

  const rows = useMemo(() => {
    const commits = value?.commits ?? []
    const input = [
      ...(working && value?.head ? [{ hash: WORKING, parents: [value.head], dashed: true }] : []),
      ...commits,
    ]
    return { input, layout: layoutGitGraph(input) }
  }, [value?.commits, value?.head, working])
  const refsByCommit = useMemo(() => {
    const map = new Map<string, GitGraphRef[]>()
    for (const ref of value?.refs ?? []) map.set(ref.hash, [...(map.get(ref.hash) ?? []), ref])
    return map
  }, [value?.refs])
  const byHash = useMemo(() => new Map((value?.commits ?? []).map((commit, index) => [commit.hash, index + (working ? 1 : 0)])), [value?.commits, working])
  // A time or an author the row above has already is left out, so the columns show where they change.
  const now = Date.now()
  const meta = useMemo(() => {
    let lastTime = ''
    let lastAuthor = ''
    return rows.input.map((item) => {
      if (item.hash === WORKING) return { time: '', author: false }
      const commit = item as GitGraphCommit
      const time = compactCommitTime(commit.time, now)
      const result = { time: time === lastTime ? '' : time, author: commit.author !== lastAuthor }
      lastTime = time
      lastAuthor = commit.author
      return result
    })
    // The minute matters for the times, not each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.input, Math.floor(now / 60_000)])
  const placed = useMemo(() => placeGraphThreads(value?.threads, inboxThreads), [value?.threads, inboxThreads])
  const threadsByCommit = useMemo(() => {
    const map = new Map<string, PlacedThread[]>()
    for (const item of placed) if (item.head) map.set(item.head, [...(map.get(item.head) ?? []), item])
    return map
  }, [placed])
  const checkouts = useMemo(() => threadCheckouts(placed, value?.worktree ?? null), [placed, value?.worktree])
  // A thread that starts, stops or is added may have moved its checkout: the graph is read again.
  // What a new reading brings is not itself a change.
  const threadsKey = withThreads
    ? `${inboxThreads.filter((thread) => !thread.archived).length}|${placed.map((item) => `${item.thread.id}:${item.thread.status}`).sort().join(',')}`
    : ''
  const threadsSeen = useRef<{ value: InboxGitGraph | undefined; key: string }>()
  useEffect(() => {
    const previous = threadsSeen.current
    threadsSeen.current = { value: state.value, key: threadsKey }
    if (!open || !withThreads || !previous || previous.value !== state.value || previous.key === threadsKey) return
    load()
  }, [open, withThreads, state.value, threadsKey, load])
  const lanes = Math.min(MAX_DRAWN_LANES, rows.layout.reduce((max, row) => Math.max(max, row.width), 1))
  const graphWidth = lanes * LANE_WIDTH + 12
  const needle = find?.query.trim().toLowerCase() ?? ''
  const found = useMemo(() => {
    if (!needle) return []
    return rows.input.flatMap((commit, index) =>
      commit.hash !== WORKING && matches(commit as GitGraphCommit, refsByCommit.get(commit.hash), needle) ? [index] : [])
  }, [needle, rows.input, refsByCommit])
  const foundSet = useMemo(() => new Set(found), [found])
  // With "only matching", the list is the matches alone; otherwise every row, the others dimmed.
  const filtered = Boolean(find?.only && needle)
  const shownRows = useMemo(() => (filtered ? found : rows.input.map((_, index) => index)), [filtered, found, rows.input])
  const placeOf = useMemo(() => new Map(shownRows.map((index, at) => [index, at])), [shownRows])

  // The selected commit's details, read once for the panel and for a diff's file list.
  const [details, setDetails] = useState<{ hash: string; value?: InboxGitCommitDetails; error?: string } | null>(null)
  const detailsWanted = panel !== null && selected !== null && selected !== WORKING ? selected : null
  useEffect(() => {
    if (!detailsWanted) return
    let current = true
    setDetails((previous) => (previous?.hash === detailsWanted ? previous : { hash: detailsWanted }))
    window.api.git.commit({ ...source, hash: detailsWanted }).then(
      (next) => { if (current) setDetails({ hash: detailsWanted, value: next }) },
      (error) => { if (current) setDetails({ hash: detailsWanted, error: ipcErrorMessage(error, 'Could not read the commit.') }) },
    )
    return () => { current = false }
  }, [source, detailsWanted])
  const selectedDetails = details && details.hash === selected ? details : undefined
  const panelFiles: readonly PanelFile[] | undefined = selected === WORKING
    ? (workingFiles?.available ? workingFiles.files : undefined)
    : selectedDetails?.value?.files
  // A diff open on a commit that does not change its file goes back to that commit's details.
  useEffect(() => {
    if (panel?.level !== 'diff' || !panelFiles) return
    if (!panelFiles.some((file) => file.path === panel.path)) setPanel({ level: 'details' })
  }, [panel, panelFiles])

  const scrollToRow = useCallback((index: number) => {
    const element = list.current
    const at = placeOf.get(index)
    if (!element || at === undefined) return
    const top = listTop + at * ROW_HEIGHT
    if (top - listTop < element.scrollTop) element.scrollTop = top - listTop
    else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW_HEIGHT - element.clientHeight
  }, [placeOf, listTop])
  const centerRow = useCallback((index: number) => {
    const element = list.current
    const at = placeOf.get(index)
    if (element && at !== undefined) element.scrollTop = Math.max(0, listTop + at * ROW_HEIGHT - element.clientHeight / 2 + ROW_HEIGHT / 2)
  }, [placeOf, listTop])
  const indexOf = useCallback((hash: string | null): number => (hash === null ? -1 : hash === WORKING ? (working ? 0 : -1) : byHash.get(hash) ?? -1), [byHash, working])
  /** Chooses a commit; the panel, when open, follows it. */
  const select = useCallback((hash: string | null, reveal = true) => {
    setSelected(hash)
    if (hash === null) { setPanel(null); return }
    if (!reveal) return
    const index = indexOf(hash)
    if (index >= 0) scrollToRow(index)
  }, [indexOf, scrollToRow])

  const loadMore = useCallback(() => {
    if (!value?.more || state.loading || limit >= GRAPH_MAX) return
    const next = Math.min(GRAPH_MAX, limit + GRAPH_PAGE)
    setLimit(next)
    load(next)
  }, [value?.more, state.loading, limit, load])
  useEffect(() => {
    if (!open || !value?.more || filtered) return
    if (view.top + view.height > listTop + rows.input.length * ROW_HEIGHT - ROW_HEIGHT * 40) loadMore()
  }, [open, view, rows.input.length, value?.more, loadMore, filtered, listTop])

  useLayoutEffect(() => {
    if (!open || revealed.current || !rows.input.length) return
    revealed.current = true
    const index = indexOf(selected)
    if (index >= 0) centerRow(index)
  }, [open, rows.input, selected, centerRow, indexOf])

  // Focus follows the level: the list, the panel's files, or the diff. The files of a commit are drawn once it
  // has been read, so the focus waits for them (the list keeps it meanwhile).
  const pendingFocus = useRef<'list' | 'files' | 'diff' | null>(null)
  const [focusAsk, setFocusAsk] = useState(0)
  const focusLevel = useCallback((level: 'list' | 'files' | 'diff') => {
    pendingFocus.current = level
    setFocusAsk((count) => count + 1)
  }, [])
  useEffect(() => {
    const level = pendingFocus.current
    if (!level) return
    const target = level === 'list' ? list.current : level === 'files' ? filesRef.current : diffRef.current
    if (!target) {
      if (level === 'files' && document.activeElement !== list.current) list.current?.focus()
      return
    }
    pendingFocus.current = null
    target.focus()
  })
  void focusAsk

  if (!open) return null
  const close = onClose

  const fetch = (): void => {
    if (fetching.busy) return
    setFetching((previous) => ({ busy: true, at: previous.at }))
    window.api.git.fetch(source).then(
      () => {
        setFetching({ busy: false, at: Date.now() })
        load()
      },
      (error) => setFetching((previous) => ({ busy: false, at: previous.at, error: ipcErrorMessage(error, 'Could not fetch.') })),
    )
  }
  const changeScope = (next: GitGraphScope): void => {
    if (next === scope) return
    setScope(next)
    saveScope(next)
    setLimit(GRAPH_PAGE)
    load(GRAPH_PAGE, next)
  }
  const currentThreadId = 'threadId' in source ? source.threadId : undefined
  const locateCommit = (hash: string): void => {
    const index = byHash.get(hash)
    if (index === undefined) return
    setSelected(hash)
    centerRow(index)
  }
  const changeThreadsShown = (next: boolean): void => {
    setThreadsShown(next)
    saveGraphThreadsShown(next)
  }
  const changeColumns = (next: boolean): void => {
    setColumns(next)
    saveColumns(next)
  }
  const locateHead = (): void => {
    if (!value?.head) return
    locateCommit(value.head)
    list.current?.focus()
  }
  const selectedIndex = indexOf(selected)
  const jumpToMatch = (backwards: boolean): void => {
    if (!found.length) return
    const next = backwards
      ? [...found].reverse().find((index) => index < selectedIndex) ?? found[found.length - 1]!
      : found.find((index) => index > selectedIndex) ?? found[0]!
    setSelected(rows.input[next]!.hash)
    centerRow(next)
  }
  const matchPosition = selected ? found.findIndex((index) => rows.input[index]?.hash === selected) : -1

  /** Opens the details of the chosen commit (the first, when none is), with the focus on its files. */
  const openDetails = (hash = selected): void => {
    const target = hash ?? rows.input[shownRows[0] ?? -1]?.hash ?? null
    if (!target) return
    if (target !== selected) select(target)
    setPanel({ level: 'details' })
    focusLevel('files')
  }
  const openDiff = (path: string): void => {
    setActiveFile(path)
    setPanel({ level: 'diff', path })
    focusLevel('diff')
  }
  /** One level back: the diff to its commit, the commit to the list, the list closes the graph. */
  const back = (): void => {
    if (panel?.level === 'diff') {
      setActiveFile(panel.path)
      setPanel({ level: 'details' })
      focusLevel('files')
    } else if (panel) {
      setPanel(null)
      focusLevel('list')
    } else {
      close()
    }
  }
  const closePanel = (): void => {
    setPanel(null)
    focusLevel('list')
  }
  const stepCommit = (by: -1 | 1): void => {
    const at = placeOf.get(selectedIndex)
    const next = shownRows[(at ?? -1) + by]
    if (next === undefined) return
    select(rows.input[next]!.hash)
  }
  const stepFile = (by: -1 | 1): void => {
    if (panel?.level !== 'diff' || !panelFiles) return
    const at = panelFiles.findIndex((file) => file.path === panel.path)
    const next = panelFiles[at + by]
    if (!next) return
    setActiveFile(next.path)
    setPanel({ level: 'diff', path: next.path })
  }

  const onListKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const total = shownRows.length
    if (!total) return
    const at = placeOf.get(selectedIndex) ?? -1
    const page = Math.max(1, Math.floor((view.height - listTop) / ROW_HEIGHT) - 1)
    if (event.key === 'Enter' || event.key === 'ArrowRight') {
      event.preventDefault()
      openDetails()
      return
    }
    if (event.key === 'ArrowLeft') {
      if (!panel) return
      event.preventDefault()
      back()
      return
    }
    const target = event.key === 'ArrowDown' ? Math.min(total - 1, at + 1)
      : event.key === 'ArrowUp' ? Math.max(0, at - 1)
        : event.key === 'PageDown' ? Math.min(total - 1, at + page)
          : event.key === 'PageUp' ? Math.max(0, at - page)
            : event.key === 'Home' ? 0
              : event.key === 'End' ? total - 1
                : null
    if (target === null) return
    event.preventDefault()
    select(rows.input[shownRows[target]!]!.hash)
  }

  const compact = panel?.level === 'diff'
  const first = Math.max(0, Math.floor((view.top - listTop) / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(shownRows.length, Math.ceil((view.top + view.height - listTop) / ROW_HEIGHT) + OVERSCAN)
  const selectedCommit = selected && selected !== WORKING ? value?.commits.find((commit) => commit.hash === selected) : undefined
  const headIndex = value?.head ? byHash.get(value.head) : undefined
  const meta3 = columns && !compact
  // What a row has for its chips, thread marker and message: the list without the graph, the gaps and the columns
  // on the right (which come and go with the width, as the container queries below say).
  const rowRoom = listWidth > 0 && !compact
    ? listWidth - graphWidth - 24 - 72 - (meta3 && listWidth >= 460 ? 30 : 0) - (meta3 && listWidth >= 560 ? 68 : 0)
    : null

  let body: JSX.Element
  if (state.error && !state.value) {
    body = (
      <p role="alert" className="flex items-center justify-center gap-2 p-6 text-xs text-danger">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />{state.error}
      </p>
    )
  } else if (!state.value) {
    body = (
      <p role="status" className="flex items-center justify-center gap-2 p-6 text-xs text-fg-muted">
        <LoaderCircle className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden />Reading Git history…
      </p>
    )
  } else if (!state.value.available) {
    body = <p className="p-6 text-center text-xs text-fg-muted">{state.value.reason ?? 'Git history is not available here.'}</p>
  } else if (rows.input.length === 0) {
    body = <p className="p-6 text-center text-xs text-fg-muted">No commits yet.</p>
  } else {
    body = (
      <div className="relative" style={{ height: shownRows.length * ROW_HEIGHT + ROW_HEIGHT * 1.5 }}>
        {shownRows.slice(first, last).map((index, offset) => {
          const at = first + offset
          const item = rows.input[index]!
          const row = rows.layout[index]!
          const isWorking = item.hash === WORKING
          const commit = isWorking ? null : item as GitGraphCommit
          const isHead = item.hash === value?.head
          const refs = refsByCommit.get(item.hash) ?? []
          const chips = compact ? [] : refChips(refs, value?.branch ?? null, isHead && !value?.branch)
          const dim = Boolean(needle) && !filtered && (isWorking || !foundSet.has(index))
          const isSelected = selected === item.hash
          const here = !compact && threadsShown && onOpenThread ? threadsByCommit.get(item.hash) : undefined
          // The thread marker and a readable part of the message come before more chips: a commit many
          // worktree branches point at would otherwise push both out of the row.
          const marker = graphThreadMarkerWidth(here)
          const chipRoom = rowRoom === null ? null
            : rowRoom - (marker ? marker + CHIP_GAP : 0) - Math.min(240, Math.max(96, rowRoom * 0.35)) - CHIP_GAP
          const fitting = fitRefChips(chips, chipRoom)
          const color = laneColor(row.color)
          return (
            <div
              key={item.hash}
              role="option"
              id={`git-graph-row-${item.hash}`}
              aria-selected={isSelected}
              data-testid="git-graph-row"
              data-hash={item.hash}
              data-head={isHead || undefined}
              data-dim={dim || undefined}
              onClick={() => {
                select(item.hash, false)
                if (panel === null) setPanel({ level: 'details' })
              }}
              className={cn(
                'absolute inset-x-0 flex cursor-default items-center gap-2 pr-4 text-[13px]',
                isSelected ? 'bg-active' : 'hover:bg-hover',
              )}
              style={{ top: at * ROW_HEIGHT, height: ROW_HEIGHT }}
            >
              {isSelected && <span className="absolute inset-y-1 left-0 w-[3px] rounded-r bg-accent" aria-hidden />}
              <span className={cn('flex shrink-0', dim && 'opacity-40')}>
                <GraphCell
                  row={row}
                  width={graphWidth}
                  lines={!filtered}
                  kind={isWorking ? 'working' : isHead ? 'head' : commit!.parents.length > 1 ? 'merge' : 'commit'}
                />
              </span>
              <div className={cn('flex min-w-0 flex-1 items-center gap-2 overflow-hidden', dim && 'opacity-40')}>
                {chips.slice(0, fitting).map((chip) => <Chip key={chip.key} chip={chip} color={color} />)}
                {fitting < chips.length && <MoreChips chips={chips.slice(fitting)} color={color} />}
                {isWorking ? (
                  <span className="flex min-w-0 items-center gap-2 text-fg-muted">
                    <span className="truncate italic">Uncommitted changes</span>
                    <span className="shrink-0 text-[12px] text-fg-subtle">{workingCount} {workingCount === 1 ? 'file' : 'files'}</span>
                    {workingFiles?.available && !compact && (
                      <span className="inbox-code-font shrink-0 text-[11.5px]"><ChangeCounts additions={workingFiles.additions} deletions={workingFiles.deletions} /></span>
                    )}
                  </span>
                ) : (
                  <span className={cn('min-w-[7rem] truncate', isHead ? 'font-medium text-fg' : commit!.parents.length > 1 ? 'text-fg-subtle' : 'text-[var(--chat-text)]')}>
                    {commit!.subject}
                  </span>
                )}
                {here && onOpenThread && <GraphThreadMarker threads={here} currentId={currentThreadId} onOpen={onOpenThread} />}
              </div>
              {commit && !compact && (
                <div className={cn('flex shrink-0 items-center gap-3', dim && 'opacity-40')}>
                  {columns && (
                    <span className="hidden w-[18px] @[28rem]/graph:block">{meta[index]?.author && <AuthorMark author={commit.author} />}</span>
                  )}
                  <span className="w-[64px] truncate text-right text-[12px] tabular-nums text-fg-subtle" title={new Date(commit.time * 1000).toLocaleString()}>
                    {meta[index]?.time}
                  </span>
                  {columns && (
                    <span className="inbox-code-font hidden w-[56px] text-right text-[11.5px] text-fg-subtle @[35rem]/graph:block">{short(commit.hash)}</span>
                  )}
                </div>
              )}
            </div>
          )
        })}
        <div
          className="absolute inset-x-0 flex items-center justify-center text-[11.5px] text-fg-subtle"
          style={{ top: shownRows.length * ROW_HEIGHT, height: ROW_HEIGHT * 1.5 }}
        >
          {filtered ? (
            <span>{found.length} matching {found.length === 1 ? 'commit' : 'commits'}</span>
          ) : value?.more ? (
            limit >= GRAPH_MAX ? (
              <span>Showing the newest {GRAPH_MAX.toLocaleString()} commits.</span>
            ) : state.loading ? (
              <span className="flex items-center gap-2"><LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />Loading more commits…</span>
            ) : (
              <button type="button" className="rounded-md px-2 py-1 text-fg-muted hover:bg-hover hover:text-fg" onClick={loadMore}>Load more commits</button>
            )
          ) : (
            <span>Beginning of history · {(value?.commits.length ?? 0).toLocaleString()} {value?.commits.length === 1 ? 'commit' : 'commits'}</span>
          )}
        </div>
      </div>
    )
  }

  const diffFile = panel?.level === 'diff' ? panelFiles?.find((file) => file.path === panel.path) : undefined
  const reviewHash = selected === WORKING ? null : selected
  const level = panel?.level === 'diff' ? 'diff' : panel ? 'details' : 'list'

  return (
    <div
      className="@container/gitpage absolute inset-0 z-20 flex min-h-0 flex-col bg-bg outline-none"
      data-testid="git-graph-view"
      data-level={level}
      style={{ '--inbox-code-font': codeViewerFontFamily(family) } as CSSProperties}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          event.stopPropagation()
          setFind((current) => current ?? { query: '', only: false })
          requestAnimationFrame(() => { findRef.current?.focus(); findRef.current?.select() })
          return
        }
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (find && event.target === findRef.current) {
          if (find.query) setFind({ ...find, query: '' })
          else { setFind(null); focusLevel(level === 'diff' ? 'diff' : level === 'details' ? 'files' : 'list') }
          return
        }
        back()
      }}
    >
      <div className="thread-header absolute inset-x-0 top-0 z-20 grid h-[52px] grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-3 px-3">
        <div className="flex items-center">
          <button
            type="button"
            onClick={close}
            data-testid="git-graph-back"
            aria-label={`Close the Git graph, back to the ${backLabel.toLowerCase()}`}
            title={`Back to the ${backLabel.toLowerCase()}`}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-fg-muted outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span className="hidden @[36rem]/gitpage:inline">{backLabel}</span>
            {level === 'list' && !find && <span className="ml-1 hidden @[36rem]/gitpage:inline"><Kbd>Esc</Kbd></span>}
          </button>
        </div>
        <div className="flex min-w-0 justify-center">
          <RepoCapsule value={value} fetching={fetching} onFetch={fetch} />
        </div>
        <div className="flex justify-end">
          <div className="soft-card flex items-center gap-0.5 rounded-xl border bg-elevated p-1">
            <button
              type="button"
              className={cn(tool, 'w-7 justify-center')}
              aria-pressed={Boolean(find)}
              title="Find (Ctrl+F)"
              aria-label="Find commits"
              data-testid="git-graph-find-button"
              onClick={() => {
                if (find) { setFind(null); focusLevel('list'); return }
                setFind({ query: '', only: false })
                requestAnimationFrame(() => findRef.current?.focus())
              }}
            >
              <Search className="h-4 w-4" />
            </button>
            <ShowMenu
              scope={scope}
              onScope={changeScope}
              threads={withThreads ? threadsShown : undefined}
              onThreads={changeThreadsShown}
              columns={columns}
              onColumns={changeColumns}
            />
            {onOpenThread && placed.length > 0 && (
              <GraphThreadsMenu
                checkouts={checkouts}
                count={placed.length}
                shown={threadsShown}
                currentId={currentThreadId}
                inGraph={(hash) => byHash.has(hash)}
                onLocate={locateCommit}
                onOpen={onOpenThread}
                className={cn(tool, 'px-2')}
              />
            )}
            <button
              type="button"
              className={cn(tool, 'w-7 justify-center')}
              title="Go to HEAD, the checked-out commit"
              aria-label="Go to HEAD"
              disabled={headIndex === undefined}
              onClick={locateHead}
            >
              <Crosshair className="h-4 w-4" />
            </button>
            <span aria-hidden className="mx-0.5 h-4 w-px bg-line-strong" />
            <button
              type="button"
              className={cn(tool, 'px-2')}
              disabled={fetching.busy || !value || value.remotes.length === 0}
              title={value && value.remotes.length === 0 ? 'This repository has no remotes' : `Fetch ${value?.remotes.join(', ') ?? 'every remote'} (git fetch --all --prune)`}
              onClick={fetch}
              data-testid="git-graph-fetch"
            >
              {fetching.busy ? <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" /> : <CloudDownload className="h-4 w-4" />}
              <span className="hidden @[44rem]/gitpage:inline">{fetching.busy ? 'Fetching…' : 'Fetch'}</span>
            </button>
          </div>
        </div>
      </div>
      {find && (
        <FindBar
          query={find.query}
          onQuery={(query) => setFind({ ...find, query })}
          position={matchPosition}
          count={found.length}
          only={find.only}
          onOnly={(only) => setFind({ ...find, only })}
          onStep={jumpToMatch}
          onClose={() => { setFind(null); focusLevel('list') }}
          inputRef={findRef}
        />
      )}
      {(fetching.error || (state.error && state.value)) && (
        <div role="alert" className="absolute inset-x-3 top-[56px] z-30 mx-auto flex max-w-xl items-start gap-2 rounded-xl border border-danger/30 bg-elevated px-3 py-2 text-[12px] text-danger shadow-lg">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{fetching.error ?? state.error}</span>
          <button
            type="button"
            className="shrink-0 rounded p-0.5 hover:bg-danger/15"
            aria-label="Dismiss"
            onClick={() => {
              setFetching((previous) => ({ busy: previous.busy, at: previous.at }))
              setState((previous) => ({ value: previous.value, loading: previous.loading }))
            }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <div
          ref={list}
          tabIndex={0}
          role="listbox"
          aria-label="Commits"
          aria-activedescendant={selected ? `git-graph-row-${selected}` : undefined}
          data-testid="git-graph-list"
          className={cn(
            '@container/graph min-h-0 overflow-y-auto overflow-x-hidden outline-none',
            compact ? 'w-[min(360px,34%)] shrink-0' : 'min-w-0 flex-1',
          )}
          onScroll={(event) => setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}
          onKeyDown={onListKey}
        >
          <div aria-hidden style={{ height: listTop }} />
          {body}
        </div>
        {panel && (
          <div className={cn('flex min-h-0 pt-[52px]', compact ? 'min-w-0 flex-1' : 'shrink-0')} style={compact ? undefined : { width: 'min(448px, 46%)' }}>
            {panel.level === 'diff' && diffFile && panelFiles ? (
              <DiffPanel
                identity={`${identity}\n${selected}`}
                label={selected === WORKING ? 'Uncommitted' : short(selected ?? '')}
                note={selected === WORKING
                  ? 'Uncommitted, against HEAD.'
                  : `Commit ${short(selected ?? '')}, ${selectedCommit?.parents.length === 0 ? 'the first commit' : (selectedCommit?.parents.length ?? 0) > 1 ? 'against its first parent' : 'against its parent'}.`}
                file={diffFile}
                position={{ index: panelFiles.indexOf(diffFile), count: panelFiles.length }}
                readDiff={reviewHash
                  ? (path) => window.api.git.commitDiff({ ...source, hash: reviewHash, path })
                  : (path) => window.api.git.changeDiff({ ...source, path })}
                reloadKey={selected === WORKING ? refreshKey : undefined}
                diffRef={diffRef}
                onStepFile={stepFile}
                onBack={back}
                onClose={closePanel}
              />
            ) : selected === WORKING ? (
              <WorkingPanel
                value={workingFiles}
                activeFile={activeFile}
                filesRef={filesRef}
                onActiveFile={setActiveFile}
                onOpenFile={openDiff}
                onBack={back}
                onClose={closePanel}
              />
            ) : selectedCommit ? (
              <CommitPanel
                commit={selectedCommit}
                details={selectedDetails}
                color={laneColor(rows.layout[byHash.get(selectedCommit.hash) ?? 0]?.color ?? 0)}
                chips={refChips(refsByCommit.get(selectedCommit.hash) ?? [], value?.branch ?? null, selectedCommit.hash === value?.head && !value?.branch)}
                threads={onOpenThread ? threadsByCommit.get(selectedCommit.hash) : undefined}
                currentThreadId={currentThreadId}
                onOpenThread={onOpenThread}
                parentSubject={(hash) => {
                  const index = byHash.get(hash)
                  return index === undefined ? undefined : (rows.input[index] as GitGraphCommit).subject
                }}
                canStep={{ newer: (placeOf.get(selectedIndex) ?? 0) > 0, older: (placeOf.get(selectedIndex) ?? Infinity) < shownRows.length - 1 }}
                activeFile={activeFile}
                filesRef={filesRef}
                onStep={stepCommit}
                onSelect={(hash) => select(hash)}
                onActiveFile={setActiveFile}
                onOpenFile={openDiff}
                onBack={back}
                onClose={closePanel}
              />
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
