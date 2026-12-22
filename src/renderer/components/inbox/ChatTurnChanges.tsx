import { memo, useContext, useId, useRef, useState } from 'react'
import { ChevronRight, File, FileCode2, FileImage, FileJson, FileText, SquareArrowOutUpRight, type LucideIcon } from 'lucide-react'
import { DiffBody, FILE_CHANGE_VERBS } from '@/components/inbox/ChatFileChange'
import { TurnDivider } from '@/components/inbox/ChatTurnTime'
import { useFoldAnchor, useStuck } from '@/components/inbox/chat-ui'
import { ChatFileSourceContext } from '@/components/inbox/mcp-context'
import { fileKind } from '@/lib/chat-file-links'
import { plural, splitPath } from '@/lib/chat-tools'
import type { FileChange } from '@/lib/diff'
import { turnChangesSummary, type TurnChanges } from '@/lib/turn-changes'
import { cn } from '@/lib/utils'

/** A file's icon by its kind, tinted as the Files tree and the file names in a reply tint theirs. */
const FILE_ICONS: Record<ReturnType<typeof fileKind>, { icon: LucideIcon; tone: string }> = {
  code: { icon: FileCode2, tone: 'text-accent' },
  data: { icon: FileJson, tone: 'text-warn' },
  image: { icon: FileImage, tone: 'text-ok' },
  text: { icon: FileText, tone: 'text-fg-subtle' },
  other: { icon: File, tone: 'text-fg-subtle' },
}

/** What a row says of a file that was not just edited. */
const TAGS: Partial<Record<FileChange['action'], string>> = { create: 'New', delete: 'Deleted' }

const CHEVRON = 'h-3.5 w-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none'

/** Shows the file itself in the viewer, beside the conversation with a middle-click. Nothing for a file that is gone. */
function OpenFileButton({ change, className }: { change: FileChange; className?: string }): JSX.Element | null {
  const files = useContext(ChatFileSourceContext)
  // A path that is still absolute, or climbs, is outside the thread's folder, where the viewer cannot look.
  const outside = /^([\\/]|[a-z]:)/i.test(change.path) || /(^|[\\/])\.\.([\\/]|$)/.test(change.path)
  if (!files || outside || change.action === 'delete') return null
  return (
    <button
      type="button"
      title="Open file"
      aria-label={`Open ${change.path}`}
      data-testid="chat-turn-change-open"
      onClick={() => files.open({ path: change.path })}
      // Held down, the middle button would start scrolling instead.
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
      onAuxClick={(event) => { if (event.button === 1) files.open({ path: change.path }, true) }}
      className={cn(
        'pointer-events-auto flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-subtle transition-[color,background-color,opacity] hover:bg-active hover:text-fg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
        className,
      )}
    >
      <SquareArrowOutUpRight aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
    </button>
  )
}

function TurnFileDiff({ change }: { change: FileChange }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  return <DiffBody bare change={change} expanded={expanded} onExpand={() => setExpanded(true)} />
}

/** One file of the turn: its name, folder and counts, over its diff once opened, under which the row stays in reach. */
function TurnFileRow({ change }: { change: FileChange }): JSX.Element {
  const [open, setOpen] = useState(false)
  const { headerRef, keepPlace } = useFoldAnchor<HTMLButtonElement>(open)
  const { dir, base } = splitPath(change.path)
  const { icon: Icon, tone } = FILE_ICONS[fileKind(change.path)]
  const label = `${FILE_CHANGE_VERBS[change.action].done} ${change.path}`
  const deleted = change.action === 'delete'
  return (
    <div role="group" aria-label={label} data-testid="chat-turn-change" data-path={change.path} className="min-w-0">
      {/* Held under the line of the turn's changes, which is 2rem high, and the hairline that line has while it is held. */}
      <div className={cn('-mx-2 bg-bg pt-[3px]', open && 'sticky top-[33px] z-[9]')}>
        <div className={cn('group/file relative flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-[14px] leading-5 transition-colors hover:bg-hover', open && 'bg-hover')}>
          {/* The whole row, under its words, so that the button on it is not a button inside a button. */}
          <button
            ref={headerRef}
            type="button"
            aria-expanded={open}
            aria-label={label}
            title={change.path}
            onClick={() => {
              if (open) keepPlace()
              setOpen(!open)
            }}
            className="absolute inset-0 cursor-pointer rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          />
          <div className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-2">
            <Icon aria-hidden strokeWidth={1.75} className={cn('h-[15px] w-[15px] shrink-0', tone)} />
            <span className={cn('min-w-0 truncate', deleted ? 'text-fg-muted line-through decoration-fg-subtle' : 'font-medium text-fg')}>{base}</span>
            {/* The folder gives way before the name does, and is left out where only a letter of it would fit. */}
            <span className="min-w-0 flex-1 shrink-[100] truncate text-[12px] text-fg-subtle"><span className="hidden @md:inline">{dir.replace(/[\\/]$/, '')}</span></span>
            <OpenFileButton change={change} className={cn(!open && 'opacity-0 group-hover/file:opacity-100')} />
            {TAGS[change.action] && (
              <span className="shrink-0 text-[12px] text-fg-muted" data-testid="chat-turn-change-tag">{TAGS[change.action]}</span>
            )}
            <span className="inbox-code-font flex shrink-0 text-right text-[12px] tabular-nums" data-testid="chat-diff-stats">
              <span className="min-w-[2.6rem] text-ok">{change.additions > 0 && `+${change.additions}`}</span>
              <span className="min-w-[2.6rem] text-danger">{change.deletions > 0 && `−${change.deletions}`}</span>
            </span>
            <ChevronRight aria-hidden className={cn(CHEVRON, 'text-fg-subtle', open && 'rotate-90')} />
          </div>
        </div>
      </div>
      {open && <div className="pb-2.5 pt-1"><TurnFileDiff change={change} /></div>}
    </div>
  )
}

/**
 * The files one turn changed, as the line that closes it (compact mode): the counterpart of the "Worked for" line that
 * opens it, under a hairline of its own. Shut, it names the first files and says how many lines came and went. Open, it
 * lists each file, and a file opens onto its diff, every change the turn made to it one after the other; the only file
 * of a turn opens onto its diff at once. Open, the line stays at the top of the conversation while the rest scrolls
 * under it, and shutting it keeps it where it was on screen.
 */
export const ChatTurnChanges = memo(function ChatTurnChanges({ changes }: { changes: TurnChanges }): JSX.Element {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const { headerRef, keepPlace } = useFoldAnchor<HTMLButtonElement>(open)
  const sentinel = useRef<HTMLDivElement>(null)
  const stuck = useStuck(sentinel, open)
  const { files, additions, deletions } = changes
  const only = files.length === 1 ? files[0] : undefined
  const { verb, names, more } = turnChangesSummary(files)
  const counted = open && !only
  return (
    // Not clipped (no overflow-hidden): that would keep the line from staying at the top.
    <section aria-label="Files changed in this turn" data-testid="chat-turn-changes" data-open={open ? '' : undefined} className="min-w-0">
      <TurnDivider className="mb-1" />
      <div ref={sentinel} aria-hidden className="h-0" />
      <div
        className={cn('flex h-8 min-w-0 items-center gap-1.5', open && 'sticky top-0 z-10 bg-bg', stuck && 'shadow-[0_1px_0_var(--color-line)]')}
        data-stuck={stuck ? '' : undefined}
      >
        <button
          ref={headerRef}
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          title={only?.path}
          onClick={() => {
            if (open) keepPlace()
            setOpen(!open)
          }}
          className="-mx-1 flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 text-left text-[14px] leading-6 text-fg-muted transition-colors hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          data-testid="chat-turn-changes-toggle"
        >
          <span className="flex min-w-0 whitespace-pre">
            <span className="shrink-0">{counted ? 'Changed ' : `${verb} `}</span>
            {counted ? (
              <span className="text-[var(--chat-text)]">{plural(files.length, 'file')}</span>
            ) : (
              <>
                <span className="min-w-0 truncate">
                  {names.map((name, index) => (
                    <span key={index}>
                      {index > 0 && (more > 0 ? ', ' : ' and ')}
                      <span className="text-[var(--chat-text)]">{name}</span>
                    </span>
                  ))}
                </span>
                {more > 0 && <span className="shrink-0"> and {more} more</span>}
              </>
            )}
          </span>
          {(additions > 0 || deletions > 0) && (
            <span className="inbox-code-font flex shrink-0 items-center gap-1.5 text-[12px] tabular-nums" data-testid="chat-turn-changes-stats">
              {additions > 0 && <span className="text-ok">+{additions}</span>}
              {deletions > 0 && <span className="text-danger">−{deletions}</span>}
            </span>
          )}
          <ChevronRight aria-hidden className={cn(CHEVRON, open && 'rotate-90')} />
        </button>
        {only && open && <OpenFileButton change={only} className="ml-auto" />}
      </div>
      {open && (
        <div id={listId} className="@container flex min-w-0 flex-col pt-0.5" data-testid="chat-turn-changes-list">
          {only ? <TurnFileDiff change={only} /> : files.map((change) => <TurnFileRow key={change.path} change={change} />)}
        </div>
      )}
    </section>
  )
})
