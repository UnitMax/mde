import type { RefObject } from 'react'
import { Layers, ListFilter, PenSquare, Search, X } from 'lucide-react'
import type { InboxFolder } from '@shared/types'
import { InboxMoreMenu } from '@/components/inbox/InboxMoreMenu'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { INBOX_FILTERS, type InboxFilter, type InboxProjectSummary } from '@/lib/inbox'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'

/** One width for every project's icon, since a monogram is as wide as its letters: the names line up. */
const ICON_SLOT = 'flex w-[18px] shrink-0 items-center justify-center'

/** The value of the "All projects" row; a project's own value is its folder ID. */
const ALL = ''

const BUTTON =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg'

function Counts({ threads, unread }: { threads: number; unread: number }): JSX.Element {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      {unread > 0 && (
        <span
          data-testid="inbox-project-unread"
          title={unread === 1 ? '1 unread thread' : `${unread} unread threads`}
          className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-medium leading-none text-accent-fg"
        >
          {unread}
        </span>
      )}
      <span data-testid="inbox-project-count" className="min-w-3 text-right text-[11px] tabular-nums text-fg-subtle">
        {threads > 0 ? threads : ''}
      </span>
    </span>
  )
}

/** What a button that narrows the list shows when it does: a small chip with a way back. */
function ActiveFilter({
  testId,
  label,
  clearLabel,
  clearTestId,
  title,
  icon,
  onClear,
}: {
  testId: string
  label: string
  clearLabel: string
  clearTestId?: string
  title?: string
  icon?: JSX.Element
  onClear: () => void
}): JSX.Element {
  return (
    <span
      data-testid={testId}
      title={title}
      className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded border border-accent/50 bg-accent/10 pl-1.5 pr-0.5 text-[11px] text-fg"
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <button
        type="button"
        data-testid={clearTestId}
        aria-label={clearLabel}
        title={clearLabel}
        onClick={onClear}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
      >
        <X aria-hidden="true" className="h-3 w-3" />
      </button>
    </span>
  )
}

/**
 * The controls at the top of the Inbox tab: the search field, the filter, New thread, and one menu for the rest
 * (projects, sandboxes, automations, usage and the display settings). The filter button opens a menu of what to show
 * (all, unread, parked) and which project. A narrowed list is never left unexplained: while a filter is on, its chip
 * sits under the row with an X to take it off.
 */
export function InboxToolbar({
  newThreadActive,
  onNewThread,
  query,
  onQueryChange,
  searchRef,
  filter,
  onFilterChange,
  summaries,
  project,
  total,
  unread,
  onProjectChange,
}: {
  /** The new-thread page is the one showing. */
  newThreadActive: boolean
  onNewThread: () => void
  query: string
  onQueryChange: (query: string) => void
  searchRef: RefObject<HTMLInputElement>
  filter: InboxFilter
  onFilterChange: (filter: InboxFilter) => void
  summaries: readonly InboxProjectSummary[]
  /** The project the Inbox is narrowed to. */
  project: InboxFolder | null
  /** Threads in the Inbox across all projects, and the unread ones among them. */
  total: number
  unread: number
  onProjectChange: (projectId: string | null) => void
}): JSX.Element {
  const newThreadKey = useShortcutLabel('new-thread')
  const narrowed = filter !== 'all' || project !== null
  const filterLabel = INBOX_FILTERS.find((option) => option.id === filter)?.label ?? ''
  return (
    <>
      <div className="app-drag flex items-center gap-0.5 px-1 pt-0.5">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <input
            ref={searchRef}
            type="text"
            data-testid="inbox-search-field"
            aria-label="Search inbox"
            placeholder="Search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.stopPropagation()
              // The first Escape clears what was typed, the next leaves the field.
              if (query) onQueryChange('')
              else event.currentTarget.blur()
            }}
            className="h-7 w-full min-w-0 rounded-md border border-transparent bg-hover pl-8 pr-7 text-[13px] text-fg outline-none transition-colors placeholder:text-fg-subtle focus:border-line-strong focus:bg-elevated"
          />
          {query.length > 0 && (
            <button
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                onQueryChange('')
                searchRef.current?.focus()
              }}
              className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-active hover:text-fg"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="inbox-filter-button"
              data-active={narrowed || undefined}
              aria-label="Filter threads"
              title="Filter threads"
              className={cn(BUTTON, 'relative data-[state=open]:bg-active data-[state=open]:text-fg', narrowed && 'text-accent')}
            >
              <ListFilter className="h-4 w-4" aria-hidden="true" />
              {narrowed && <span aria-hidden="true" className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={6}
            // Never taller than the room below it; a long list of projects scrolls.
            className="max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
          >
            <DropdownMenuLabel>Show</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={filter} onValueChange={(value) => onFilterChange(value as InboxFilter)} aria-label="Inbox filter">
              {INBOX_FILTERS.map((option) => (
                <DropdownMenuRadioItem key={option.id} value={option.id} data-testid={`inbox-filter-option-${option.id}`}>
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {(summaries.length > 1 || project) && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Project</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={project?.id ?? ALL} onValueChange={(value) => onProjectChange(value === ALL ? null : value)}>
                  <DropdownMenuRadioItem value={ALL} data-testid="inbox-project-option-all">
                    <span className={ICON_SLOT}><Layers aria-hidden="true" className="h-[15px] w-[15px] stroke-[1.75] text-fg-subtle" /></span>
                    <span className="min-w-0 truncate">All projects</span>
                    <Counts threads={total} unread={unread} />
                  </DropdownMenuRadioItem>
                  {summaries.map(({ project: item, threads, unread: projectUnread }) => (
                    <DropdownMenuRadioItem
                      key={item.id}
                      value={item.id}
                      title={item.directory}
                      data-testid={`inbox-project-option-${item.id}`}
                    >
                      <span className={ICON_SLOT}><ProjectIcon icon={item.icon} name={item.name} size="md" testId={`inbox-project-option-icon-${item.id}`} className="text-fg-muted" /></span>
                      <span className="min-w-0 truncate">{item.name}</span>
                      <Counts threads={threads} unread={projectUnread} />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          data-testid="inbox-new-thread-button"
          aria-label="New thread"
          title={`New thread${newThreadKey.hint}`}
          aria-current={newThreadActive || undefined}
          onClick={onNewThread}
          className={cn(BUTTON, 'text-fg', newThreadActive && 'bg-active')}
        >
          <PenSquare className="h-4 w-4" aria-hidden="true" />
        </button>
        <InboxMoreMenu />
      </div>
      {narrowed && (
        <div data-testid="inbox-active-filters" className="flex min-w-0 flex-wrap items-center gap-1 px-1">
          {filter !== 'all' && (
            <ActiveFilter
              testId="inbox-status-filter"
              label={filterLabel}
              clearLabel="Show all threads"
              onClear={() => onFilterChange('all')}
            />
          )}
          {project && (
            <ActiveFilter
              testId="inbox-project-filter"
              label={project.name}
              title={project.directory}
              clearLabel="Show all projects"
              clearTestId="inbox-project-filter-clear"
              icon={<ProjectIcon icon={project.icon} name={project.name} size="md" testId="inbox-project-filter-icon" />}
              onClear={() => onProjectChange(null)}
            />
          )}
        </div>
      )}
    </>
  )
}
