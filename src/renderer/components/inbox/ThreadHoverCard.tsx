import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Bot,
  Box,
  Cable,
  CalendarClock,
  Car,
  Clock3,
  FolderGit2,
  FolderOpen,
  FolderX,
  GitFork,
  Layers,
  PenLine,
  Pin,
  Sparkles,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import type { InboxFolder, InboxThread, OpenCodeModelRef } from '@shared/types'
import { threadPermissionModeInfo } from '@shared/permission-modes'
import { ElapsedTime } from '@/components/ElapsedTime'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { PERMISSION_MODE_ICONS, permissionModeTone } from '@/components/inbox/PermissionModePicker'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { automationScheduleInSentence, automationTitle } from '@/lib/automations'
import {
  inboxFolderLabel,
  inboxSnoozeTime,
  inboxStatusChip,
  inboxThreadHome,
  isInboxThreadUnread,
  sessionAge,
} from '@/lib/inbox'
import { DOT_CLASS, sandboxStatusLabel, TONE_CLASS } from '@/lib/sandbox-status'
import { cn } from '@/lib/utils'
import { useInboxAutomations } from '@/store/inbox-automations'
import { inboxChangesKey, useInboxChanges } from '@/store/inbox-changes'
import { useSandboxStackLabel } from '@/store/sandbox-recipes'
import { useSandboxSummary } from '@/store/sandbox-status'
import { useWorkspace } from '@/store/workspace'

/** Long enough that running the pointer down the list opens nothing; the changes chip's own list opens sooner. */
const OPEN_DELAY_MS = 325
const CARD_WIDTH = 344
const GAP = 10
const MARGIN = 8

/** Only one card is up at a time: opening one closes any other. */
let closeOpenCard: (() => void) | null = null

/**
 * A card beside a row of the thread list, after the pointer rests on the row (or keyboard focus does): everything the
 * thread is, in words, including what the row only draws as an icon (its permissions, a fork, who started it, a draft).
 * It repeats what the row says on purpose, so it reads on its own. It is only a look: it takes no pointer and no
 * focus, says nothing to a screen reader (each icon in the row carries its own label), and goes as soon as the pointer
 * leaves the row, a key is pressed or the list scrolls. Resting on the changes chip opens that list instead.
 */
export function ThreadHoverCard({
  thread,
  anchor,
  project,
  branch,
  hasDraft,
}: {
  thread: InboxThread
  /** The row: what is hovered, and what the card sits beside. */
  anchor: HTMLElement | null
  project: InboxFolder | null | undefined
  branch: string | null
  hasDraft: boolean
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!anchor) return undefined
    const close = (): void => {
      window.clearTimeout(timer.current)
      timer.current = undefined
      setOpen(false)
    }
    const schedule = (): void => {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        closeOpenCard?.()
        closeOpenCard = close
        setOpen(true)
      }, OPEN_DELAY_MS)
    }
    const onChanges = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('[data-testid^="inbox-changes-"]') !== null
    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return
      // The changes chip has a list of its own; the card stays out of its way.
      if (onChanges(event.target)) close()
      else if (!open && timer.current === undefined) schedule()
    }
    const onEnter = (event: PointerEvent): void => {
      if (event.pointerType !== 'touch' && !onChanges(event.target)) schedule()
    }
    const onLeave = close
    const onFocus = (event: FocusEvent): void => {
      if (event.target instanceof Element && event.target.matches(':focus-visible') && !onChanges(event.target)) schedule()
    }
    const onBlur = (event: FocusEvent): void => {
      if (!(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) onLeave()
    }
    anchor.addEventListener('pointerenter', onEnter)
    anchor.addEventListener('pointermove', onMove)
    anchor.addEventListener('pointerleave', onLeave)
    anchor.addEventListener('focusin', onFocus)
    anchor.addEventListener('focusout', onBlur)
    return () => {
      anchor.removeEventListener('pointerenter', onEnter)
      anchor.removeEventListener('pointermove', onMove)
      anchor.removeEventListener('pointerleave', onLeave)
      anchor.removeEventListener('focusin', onFocus)
      anchor.removeEventListener('focusout', onBlur)
      window.clearTimeout(timer.current)
      if (closeOpenCard === close) closeOpenCard = null
    }
  }, [anchor, open])

  // Anything the person does goes ahead of a look: a press, a key, a scroll, a menu, leaving the window.
  useEffect(() => {
    if (!open) return undefined
    const close = (): void => {
      window.clearTimeout(timer.current)
      timer.current = undefined
      setOpen(false)
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'contextmenu'] as const
    for (const name of events) window.addEventListener(name, close, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('blur', close)
    return () => {
      for (const name of events) window.removeEventListener(name, close, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('blur', close)
    }
  }, [open])

  if (!open || !anchor) return null
  return createPortal(
    <Placed anchor={anchor}>
      <ThreadHoverCardBody thread={thread} project={project} branch={branch} hasDraft={hasDraft} />
    </Placed>,
    document.body,
  )
}

/** Beside the row, on whichever side has room, its top level with the row's and kept inside the window. */
function Placed({ anchor, children }: { anchor: HTMLElement; children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const box = anchor.getBoundingClientRect()
    const height = element.offsetHeight
    const right = box.right + GAP
    const left = right + CARD_WIDTH <= window.innerWidth - MARGIN ? right : Math.max(MARGIN, box.left - GAP - CARD_WIDTH)
    const top = Math.max(MARGIN, Math.min(box.top - 4, window.innerHeight - MARGIN - height))
    setPlace({ left, top })
  }, [anchor])
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="inbox-thread-hover-card"
      className="soft-card pointer-events-none fixed z-50 overflow-hidden rounded-xl border bg-elevated text-left [animation:mde-menu-in_120ms_ease-out]"
      style={{ width: CARD_WIDTH, left: place?.left ?? -9999, top: place?.top ?? -9999, visibility: place ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  )
}

/** What the card says; exported for tests and for drawing it on its own. */
export function ThreadHoverCardBody({
  thread,
  project,
  branch,
  hasDraft,
}: {
  thread: InboxThread
  project: InboxFolder | null | undefined
  branch: string | null
  hasDraft: boolean
}): JSX.Element {
  const now = Date.now()
  const chip = inboxStatusChip(thread)
  const unread = isInboxThreadUnread(thread)
  const parent = useWorkspace((state) => (thread.forkedFrom ? state.inboxThreads.find((item) => item.id === thread.forkedFrom) : undefined))
  const caller = useWorkspace((state) => (thread.spawnedBy?.threadId ? state.inboxThreads.find((item) => item.id === thread.spawnedBy?.threadId) : undefined))
  const automation = useInboxAutomations((state) => (thread.automationId ? state.automations.find((item) => item.id === thread.automationId) : undefined))
  const changes = useInboxChanges((state) => state.entries[inboxChangesKey(thread.id)]?.value)
  const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
  const sandbox = useSandboxSummary(sandboxId)
  const stack = useSandboxStackLabel(thread.sandbox?.stack)
  const title = thread.customTitle ?? thread.title
  const projectName = project?.name ?? inboxFolderLabel(inboxThreadHome(thread))
  const mode = thread.permissionMode ?? 'default'
  const modeInfo = threadPermissionModeInfo(mode)
  const ModeIcon = PERMISSION_MODE_ICONS[mode]
  const elapsed = thread.status === 'working' && thread.workingSince !== undefined
  const sandboxState = sandbox ? sandboxStatusLabel(sandbox) : null

  // The workspace the thread works in: a sandbox, a worktree, or the project's own folder.
  const PlaceIcon = thread.sandbox ? Box : thread.worktree ? FolderGit2 : FolderOpen
  const place = thread.sandbox
    ? `${stack.split(' (')[0]} sandbox`
    : thread.worktree ? `Worktree ${inboxFolderLabel(thread.worktree.root)}` : 'Project folder'
  const base = thread.sandbox?.base ?? thread.worktree?.base
  const workBranch = thread.sandbox?.branch ?? branch

  // What the row only draws as an icon, said in words.
  const notes: Array<{ icon: LucideIcon; text: ReactNode; tone?: string; testId: string }> = []
  if (thread.forkedFrom) {
    notes.push({
      icon: GitFork,
      testId: 'fork',
      text: parent ? <>Forked from <Quoted>{parent.customTitle ?? parent.title}</Quoted></> : 'Forked from a thread that has since been removed',
    })
  }
  if (thread.spawnedBy) {
    notes.push({
      icon: Bot,
      testId: 'agent',
      text: caller
        ? <>Started by the agent in <Quoted>{caller.customTitle ?? caller.title}</Quoted></>
        : 'Started by an agent through the MDE MCP',
    })
  }
  if (thread.automationId) {
    notes.push({
      icon: CalendarClock,
      testId: 'automation',
      text: automation
        ? <>Started by the automation <Quoted>{automationTitle(automation.text, 48)}</Quoted>, {automationScheduleInSentence(automation.schedule)}</>
        : 'Started by an automation that has since been deleted',
    })
  }
  if (thread.worktreeRemovedAt !== undefined) {
    notes.push({ icon: FolderX, testId: 'read-only', tone: 'text-warn', text: `Read only: its worktree was deleted ${sessionAge(thread.worktreeRemovedAt, now).toLowerCase()}` })
  }
  if (thread.pinned) notes.push({ icon: Pin, testId: 'pinned', text: 'Pinned to the top of the list' })
  if (hasDraft) notes.push({ icon: PenLine, testId: 'draft', text: 'An unsent message waits in its box' })
  if (thread.archived) notes.push({ icon: Car, testId: 'parked', text: 'Parked, out of the main list' })
  if (thread.snoozedUntil !== undefined) {
    notes.push({ icon: Clock3, testId: 'snoozed', text: `Snoozed, back ${inboxSnoozeTime(thread.snoozedUntil, now)}` })
  }
  if (thread.backgroundTasks !== undefined && thread.backgroundTasks > 0) {
    notes.push({ icon: Layers, testId: 'background', text: `${thread.backgroundTasks} ${thread.backgroundTasks === 1 ? 'task runs' : 'tasks run'} in the background` })
  }

  if (sandbox && sandbox.questions > 0) {
    notes.unshift({
      icon: Cable,
      testId: 'questions',
      tone: 'text-warn',
      text: `${sandbox.questions} ${sandbox.questions === 1 ? 'connection waits' : 'connections wait'} for your answer`,
    })
  }

  return (
    <div className="px-3.5 pb-3 pt-3.5 text-[12px] leading-[18px]">
      <div className="px-0.5">
        <div className="flex min-w-0 items-center gap-1.5 text-fg-muted">
          <ProjectIcon icon={project?.icon} name={project?.name} />
          <span className="min-w-0 truncate">{projectName}</span>
          {chip && (
            <StatusMark
              tone={chip.tone}
              glyph={thread.woke && chip.tone === 'accent' && thread.status !== 'attention' ? 'alarm' : statusGlyph(thread.status)}
              className="ml-auto shrink-0 pl-3"
              style={{ fontSize: 12 }}
            >
              {chip.label}
              {elapsed && <ElapsedTime since={thread.workingSince!} className="font-normal text-fg-subtle" />}
            </StatusMark>
          )}
        </div>
        <p className={cn('mt-2 line-clamp-3 break-words text-[15px] leading-5 text-fg [text-wrap:pretty]', unread ? 'font-bold' : 'font-semibold')}>
          {unread && <span aria-hidden="true" className="mb-0.5 mr-1.5 inline-block h-2 w-2 rounded-full bg-accent align-middle" />}
          {title}
        </p>
        {/* While it works, the time beside the status says how recent it is. */}
        {!elapsed && <p className="mt-0.5 text-fg-subtle" data-testid="inbox-thread-hover-active">Active {sessionAge(thread.lastActivityAt, now).toLowerCase()}</p>}
        {thread.sendError && (
          <p className="mt-2 flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1.5 text-[11.5px] leading-snug text-danger">
            <TriangleAlert aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{thread.sendError}</span>
          </p>
        )}
      </div>

      <div className="mt-3 rounded-[9px] bg-fg/4 px-3 py-2.5" data-testid="inbox-thread-hover-workspace">
        <div className="flex items-start gap-[9px]">
          <PlaceIcon aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1 text-[12.5px] font-medium text-fg [overflow-wrap:anywhere]" data-testid="inbox-thread-hover-place">{place}</span>
          {sandboxState && (
            <span className={cn('flex shrink-0 items-center gap-1.5', TONE_CLASS[sandboxState.tone])} data-testid="inbox-thread-hover-sandbox-state">
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', DOT_CLASS[sandboxState.tone])} />
              {sandboxState.label}
            </span>
          )}
          {thread.target.kind === 'wsl' && (
            <span className="max-w-[45%] shrink-0 truncate text-fg-subtle" data-testid="inbox-thread-hover-where">{thread.target.distro}</span>
          )}
        </div>
        {sandboxId && <p className="pl-[23px] text-fg-muted [overflow-wrap:anywhere]" data-testid="inbox-thread-hover-sandbox-id">{sandboxId}</p>}
        <div className="mt-1.5">
          {base && <BranchNode testId="base" from>{base}</BranchNode>}
          <BranchNode testId="branch" missing={!workBranch}>
            {workBranch ?? 'Not on a branch'}
            {changes?.available && changes.fileCount > 0 && (
              <span className="ml-auto shrink-0 pl-3 font-medium tabular-nums" data-testid="inbox-thread-hover-changes">
                <span className="text-ok">+{changes.additions.toLocaleString('en-US')}</span>
                <span className="ml-1.5 text-danger">−{changes.deletions.toLocaleString('en-US')}</span>
              </span>
            )}
          </BranchNode>
        </div>
      </div>

      <ul className="mt-2 px-3 text-fg-muted">
        <Line icon={Sparkles} testId="model">
          {thread.model ? <ModelId model={thread.model} /> : 'Model not known yet'}
        </Line>
        <Line icon={ModeIcon} tone={permissionModeTone(mode)} testId="permissions">{modeInfo.label}</Line>
        {notes.map((note) => <Line key={note.testId} icon={note.icon} tone={note.tone} testId={note.testId}>{note.text}</Line>)}
      </ul>
    </div>
  )
}

/**
 * A branch as a point on a line: the one the work started from hollow and faint, joined to the one worked on below it.
 */
function BranchNode({ from = false, missing = false, testId, children }: {
  from?: boolean
  missing?: boolean
  testId: string
  children: ReactNode
}): JSX.Element {
  return (
    <div
      className={cn('relative flex items-start py-0.5 pl-[23px] [overflow-wrap:anywhere]', from || missing ? 'text-fg-subtle' : 'text-fg')}
      data-testid={`inbox-thread-hover-${testId}`}
    >
      <span
        aria-hidden="true"
        className={cn('absolute left-[3.5px] top-[7.5px] h-[7px] w-[7px] rounded-full', from || missing ? 'border-[1.5px] border-fg-subtle' : 'bg-fg')}
      />
      {/* From just under this point to just above the next, however many lines the name takes. */}
      {from && <span aria-hidden="true" className="absolute -bottom-[6px] left-[6.25px] top-4 w-[1.5px] bg-fg/15" />}
      {children}
    </div>
  )
}

/** One more thing about the thread: an icon and a few words. */
function Line({ icon: Icon, tone, testId, children }: { icon: LucideIcon; tone?: string; testId: string; children: ReactNode }): JSX.Element {
  return (
    <li className="flex items-start gap-2.5 py-[2.5px]" data-testid={`inbox-thread-hover-${testId}`}>
      <Icon aria-hidden="true" className={cn('mt-[2.5px] h-[13px] w-[13px] shrink-0', tone ?? 'text-fg-subtle')} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  )
}

/** The model's full id, its provider faint so the name stands out. Too long for one line, it wraps before the name. */
function ModelId({ model }: { model: OpenCodeModelRef }): JSX.Element {
  const id = `${model.providerId}/${model.id}`
  const name = id.lastIndexOf('/') + 1
  return (
    <>
      <span className="text-fg-subtle">{id.slice(0, name)}</span>
      <wbr />
      <span className="inline-block max-w-full text-fg">{id.slice(name)}{model.variant && ` (${model.variant})`}</span>
    </>
  )
}

function Quoted({ children }: { children: ReactNode }): JSX.Element {
  return <span className="text-fg">“{children}”</span>
}
