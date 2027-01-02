import { ChatImagesProvider, useChatImages } from '@/components/inbox/ChatImages'
import type { ChatImageScope } from '@/lib/chat-images'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AlertTriangle, ChevronRight, LoaderCircle, Lock, Search, Split } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { PermissionCard } from '@/components/inbox/ChatRequestCards'
import { QuestionCard } from '@/components/inbox/ChatQuestionCard'
import { ChatMessageView } from '@/components/inbox/ChatMessageView'
import { TurnDuration, WorkingFor, useTurnFolding } from '@/components/inbox/ChatTurnTime'
import { FileChangesOpenContext } from '@/components/inbox/chat-ui'
import { ChatFileSourceContext } from '@/components/inbox/mcp-context'
import { RetryButton } from '@/components/inbox/RetryButton'
import { ThreadListToggle } from '@/components/inbox/ThreadListToggle'
import { ChatViewMenu } from '@/components/inbox/ChatViewMenu'
import { HistoryButtons, OpenButton, THREAD_HEADER_SPACE } from '@/components/inbox/ThreadHeader'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useSubagentConversation } from '@/components/inbox/use-subagent-conversation'
import { attachSubagentReports, turnStats } from '@/lib/chat'
import { useThreadFileSource } from '@/components/inbox/use-thread-file-source'
import { activityPlans, type RenderBlock } from '@/lib/chat-tools'
import { AT_END_PX, distanceFromEnd, followsAfterScroll } from '@/lib/chat-follow'
import { hoverScrollbar } from '@/lib/hover-scrollbar'
import { useGesturesPastWideBoxes } from '@/lib/sideways-scroll'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxView } from '@/store/inbox-view'
import { SubagentOpenContext, useSubagentNav, type SubagentCrumb } from '@/store/subagent-nav'
import { useWorkspace } from '@/store/workspace'
import { codeViewerFontFamily, getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'

/** Something on the page takes Escape for itself: a field being typed in, or a dialog or menu that is open. */
function escapeTakenElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true
  const target = event.target instanceof HTMLElement ? event.target : null
  if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return true
  return document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') !== null
}

/**
 * The subagent view's header, laid out as a thread's (see ThreadHeader) and floating over the conversation the same
 * way, at the same height: the thread list's button with Back and Forward on the left (Back goes up the trail), the
 * capsule in the middle with the way back up (the thread, then each subagent opened on the way here, every level
 * but the last a link back to it) and that it is read only, and on the right the same cluster of tools, with only
 * what applies to a subagent: Find (which searches the thread, so it is off here), the layout menu and Open.
 */
function SubagentHeader({ thread, trail, running }: { thread: InboxThread; trail: readonly SubagentCrumb[]; running: boolean }): JSX.Element {
  const goTo = useSubagentNav((state) => state.goTo)
  const threadTitle = thread.customTitle ?? thread.title
  const parent = trail.length > 1 ? trail[trail.length - 2]!.label : threadTitle
  const removed = thread.worktreeRemovedAt !== undefined
  return (
    <header
      className="thread-header @container/thread pointer-events-none absolute inset-x-0 top-0 z-30 grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 pb-2 pl-[calc(0.75rem+var(--lights-inset))] pr-[calc(0.75rem+var(--controls-inset))]"
      style={{ height: THREAD_HEADER_SPACE }}
      data-testid="subagent-view-header"
    >
      <div className="pointer-events-auto flex min-w-0 items-center gap-0.5 justify-self-start">
        <ThreadListToggle className="-mr-0.5" />
        <HistoryButtons backTitle={`Back to ${parent}`} />
      </div>

      <nav
        aria-label="Subagent trail"
        className="thread-capsule soft-card pointer-events-auto flex h-9 min-w-0 max-w-[min(44rem,100%)] items-center gap-1 justify-self-center rounded-full border bg-elevated py-0 pl-1.5 pr-3 text-[13px]"
      >
        <span
          aria-hidden
          className={cn('mr-1 flex h-[1.625rem] w-[1.625rem] shrink-0 items-center justify-center rounded-full bg-hover', running ? 'text-accent' : 'text-fg-muted')}
        >
          <Split className="h-3.5 w-3.5" />
        </span>
        <button
          type="button"
          onClick={() => goTo(thread.id, 0)}
          title={`Back to ${threadTitle}`}
          className="min-w-0 max-w-[12rem] shrink truncate rounded px-0.5 text-fg-muted transition-colors hover:text-fg @max-[40rem]/thread:hidden"
          data-testid="subagent-trail-thread"
        >
          {threadTitle}
        </button>
        {trail.map((crumb, index) => {
          const last = index === trail.length - 1
          const text = crumb.title ? `${crumb.label}: ${crumb.title}` : crumb.label
          return (
            <Fragment key={crumb.sessionId}>
              <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 shrink-0 text-fg-subtle', index === 0 && '@max-[40rem]/thread:hidden')} />
              {last ? (
                <span aria-current="page" title={text} className="min-w-0 truncate px-0.5 font-semibold text-fg" data-testid="subagent-trail-current">
                  {text}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => goTo(thread.id, index + 1)}
                  title={text}
                  className="min-w-0 max-w-[10rem] shrink truncate rounded px-0.5 text-fg-muted transition-colors hover:text-fg"
                >
                  {crumb.label}
                </button>
              )}
            </Fragment>
          )
        })}
        {running && <span className="ml-1 shrink-0 text-[11.5px] text-fg-muted @max-[40rem]/thread:hidden">Working</span>}
        <span
          className="ml-1.5 flex shrink-0 items-center gap-1 text-[11.5px] text-fg-subtle"
          title="A subagent works for its thread’s agent; its conversation is shown as it is and cannot be written to."
          data-testid="subagent-read-only-badge"
        >
          <Lock aria-hidden className="h-3 w-3" />
          <span className="@max-[44rem]/thread:hidden">Read only</span>
        </span>
      </nav>

      <div className="pointer-events-auto relative flex min-w-0 items-center gap-1.5 justify-self-end">
        <div className="soft-card flex h-[2.125rem] shrink-0 items-center rounded-[10px] border bg-elevated px-[3px]" data-testid="subagent-view-tools">
          <Button variant="ghost" size="icon" disabled aria-label="Find in the thread" title="Find searches the thread’s own conversation" className="text-fg-muted disabled:opacity-35">
            <Search className="h-3.5 w-3.5" />
          </Button>
          <ChatViewMenu />
          {!removed && thread.target.kind !== 'sandbox' && <OpenButton thread={thread} />}
        </div>
      </div>
    </header>
  )
}

/**
 * What the thread's subagents ask, this one's first: the cards in the thread's own conversation are covered by this
 * view. They stand below the conversation rather than at its end, so that opening its steps does not push them away.
 */
export function SubagentRequests({ threadId, sessionId }: { threadId: string; sessionId: string }): JSX.Element | null {
  const requests = useInboxChat((state) => state.threads[threadId]?.requests)
  const replyPermission = useInboxChat((state) => state.replyPermission)
  const replyForm = useInboxChat((state) => state.replyForm)
  const asked = <T extends { subagent?: { sessionId: string } }>(items: readonly T[] = []): T[] => [
    ...items.filter((item) => item.subagent?.sessionId === sessionId),
    ...items.filter((item) => item.subagent && item.subagent.sessionId !== sessionId),
  ]
  const permissions = asked(requests?.permissions)
  const forms = asked(requests?.forms)
  if (permissions.length + forms.length === 0) return null
  return (
    <div {...hoverScrollbar} className="hover-scrollbar mx-auto flex max-h-[50%] w-full max-w-3xl shrink-0 flex-col gap-3 overflow-y-auto px-6 pb-1 pt-2" data-testid="subagent-requests">
      {permissions.map((permission) => (
        <div key={permission.id} className="shrink-0"><PermissionCard permission={permission} onReply={(decision, revision) => replyPermission(threadId, permission.id, decision, revision)} /></div>
      ))}
      {forms.map((form) => (
        <div key={form.id} className="shrink-0"><QuestionCard form={form} onReply={(answer) => replyForm(threadId, form.id, answer)} /></div>
      ))}
    </div>
  )
}

/**
 * A subagent's whole conversation, in place of its thread's: the task it was given, every step it took and its
 * answer, drawn as a thread is, but only to be read. Its own subagents open the same way, deeper down the trail.
 */
/** Where each subagent view was left when a subagent was opened from it, by thread and session, while MDE runs. */
const SUBAGENT_PLACES = new Map<string, { top: number; stick: boolean }>()
const placeKey = (threadId: string, sessionId: string): string => `${threadId}\n${sessionId}`

export function SubagentView({ thread, trail }: { thread: InboxThread; trail: readonly SubagentCrumb[] }): JSX.Element {
  const crumb = trail[trail.length - 1]!
  const conversation = useSubagentConversation(thread.id, crumb.sessionId)
  const { running, loadOlder, refresh } = conversation
  const messages = useMemo(() => attachSubagentReports(conversation.messages), [conversation.messages])
  const options = useInboxChat((state) => state.options[optionsKey({ threadId: thread.id })])
  const models = options?.status === 'ready' ? options.value.models : undefined
  const open = useSubagentNav((state) => state.open)
  const back = useSubagentNav((state) => state.back)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Opening a subagent from this one keeps this one's place, so going back lands where the row was clicked.
  const openSubagent = useCallback((next: SubagentCrumb) => {
    const element = scrollRef.current
    if (element) SUBAGENT_PLACES.set(placeKey(thread.id, crumb.sessionId), { top: element.scrollTop, stick: stick.current })
    open(thread.id, next)
  }, [open, thread.id, crumb.sessionId])
  const parentName = trail.length > 1 ? trail[trail.length - 2]!.label : (thread.customTitle ?? thread.title)

  const removed = thread.worktreeRemovedAt !== undefined
  const fileSource = useThreadFileSource(thread)

  const imageScope = useMemo<ChatImageScope>(() => ({
    threadId: thread.id,
    sessionId: crumb.sessionId,
    directory: removed ? null : thread.directory,
    ...(removed ? {} : { openFile: (path: string) => useWorkspace.getState().openFile(thread.id, path) }),
  }), [removed, thread.directory, thread.id, crumb.sessionId])
  const chatImages = useChatImages(messages, imageScope)

  const [codeFamily, setCodeFamily] = useState(() => getTerminalSettings().codeFamily)
  useEffect(() => subscribeTerminalSettings(() => setCodeFamily(getTerminalSettings().codeFamily)), [])

  // Escape goes back up the trail, unless something on the page takes it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || escapeTakenElsewhere(event)) return
      event.preventDefault()
      back(thread.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [back, thread.id])

  const lastAssistantId = useMemo(() => [...messages].reverse().find((message) => message.kind === 'assistant')?.id, [messages])
  // Laid out as the conversation is (see ChatThreadView).
  const groupSteps = useInboxView((view) => view.groupSteps)
  const fileChangesOpen = useInboxView((view) => !view.groupSteps && view.expandFileChanges)
  const lastPlans = useRef<ReadonlyMap<string, RenderBlock[]>>()
  const plans = useMemo(() => {
    const next = activityPlans(messages, running ? lastAssistantId : undefined, lastPlans.current)
    lastPlans.current = next
    return next
  }, [messages, running, lastAssistantId])
  const turns = useMemo(() => turnStats(messages, running), [messages, running])
  const folding = useTurnFolding(messages, plans, turns, groupSteps, crumb.sessionId)

  // Opens at the end, where the answer is, and stays there while the subagent works, unless scrolled up. Gone back to
  // from a subagent opened in it, it opens where it was left instead, once its messages are drawn.
  const restore = useRef(SUBAGENT_PLACES.get(placeKey(thread.id, crumb.sessionId)) ?? null)
  const stick = useRef(restore.current?.stick ?? true)
  // Where the view was last scrolled to, and where the end was when it was last there (see ChatThreadView).
  const lastTop = useRef(0)
  const atEnd = useRef({ top: 0, height: 0 })
  useGesturesPastWideBoxes(scrollRef)
  useEffect(() => {
    SUBAGENT_PLACES.delete(placeKey(thread.id, crumb.sessionId))
  }, [thread.id, crumb.sessionId])
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const place = restore.current
    if (place && messages.length > 0) {
      restore.current = null
      if (!place.stick) {
        element.scrollTop = place.top
        return
      }
    }
    if (!stick.current) return
    element.scrollTop = element.scrollHeight
    atEnd.current = { top: element.scrollTop, height: element.scrollHeight }
  }, [messages, running])
  const onScroll = useCallback(() => {
    const element = scrollRef.current
    if (!element) return
    // Nothing here scrolls down by itself, so a move down is the person's also when a step they opened made it taller.
    const end = { top: atEnd.current.top, height: element.scrollHeight }
    stick.current = followsAfterScroll(element, { following: stick.current, top: lastTop.current, end })
    lastTop.current = element.scrollTop
    if (distanceFromEnd(element) <= AT_END_PX) atEnd.current = { top: element.scrollTop, height: element.scrollHeight }
  }, [])

  return (
    <ChatImagesProvider value={chatImages}>
    <ChatFileSourceContext.Provider value={fileSource}>
    <SubagentOpenContext.Provider value={openSubagent}>
    <div
      className="@container relative isolate flex min-h-0 flex-1 flex-col"
      data-testid="subagent-view"
      data-session={crumb.sessionId}
      style={{ '--inbox-code-font': codeViewerFontFamily(codeFamily), '--thread-header-space': THREAD_HEADER_SPACE } as CSSProperties}
    >
      <SubagentHeader thread={thread} trail={trail} running={running} />
      <div
        ref={scrollRef}
        onScroll={onScroll}
        {...hoverScrollbar}
        className="hover-scrollbar chat-selectable min-h-0 flex-1 overflow-y-auto"
        data-testid="subagent-transcript"
        data-chat-scroller=""
      >
        <div data-chat-loading={conversation.loading && messages.length === 0 ? '' : undefined} className="chat-flow chat-column px-6 pb-5 pt-[calc(var(--thread-header-space,0rem)+1.25rem)]">
          {conversation.older && (
            <button
              type="button"
              className="self-center text-xs text-accent hover:underline disabled:opacity-50"
              disabled={conversation.loadingOlder}
              onClick={() => { stick.current = false; void loadOlder() }}
              data-testid="subagent-show-earlier"
            >
              {conversation.loadingOlder ? 'Loading…' : 'Load earlier messages'}
            </button>
          )}
          {conversation.loading && messages.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-fg-subtle">
              <LoaderCircle className="h-4 w-4 animate-spin" />
              Loading the subagent’s conversation…
            </div>
          ) : messages.length === 0 && !conversation.error ? (
            <p className="py-10 text-center text-xs text-fg-subtle">No messages yet.</p>
          ) : null}
          <FileChangesOpenContext.Provider value={fileChangesOpen}>
            {messages.map((message) => {
              const took = turns.startedBy.get(message.id)
              return (
                <Fragment key={message.id}>
                  <ChatMessageView
                    message={message}
                    directory={thread.directory}
                    models={models}
                    working={running && message.id === lastAssistantId}
                    plan={folding.planFor(message.id)}
                  />
                  {took !== undefined && <TurnDuration ms={took.ms} tokensPerSecond={took.tokensPerSecond} {...folding.toggleFor(message.id)} />}
                  {running && message.id === turns.openStart && <WorkingFor since={turns.openSince} />}
                </Fragment>
              )
            })}
          </FileChangesOpenContext.Provider>
          {running && turns.openStart === null && <WorkingFor since={turns.openSince} />}
          {conversation.error && (
            <div role="alert" className="flex items-center select-text gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{conversation.error}</span>
              <RetryButton onRetry={refresh} />
            </div>
          )}
        </div>
      </div>
      <SubagentRequests threadId={thread.id} sessionId={crumb.sessionId} />
      {/* In the message box's place, the same card, saying why there is none. */}
      <div className="mx-auto w-full max-w-3xl shrink-0 px-6 pb-5 pt-2">
        <p className="soft-card flex items-center justify-center gap-2 rounded-2xl border bg-elevated px-4 py-3 text-[12.5px] text-fg-muted" data-testid="subagent-read-only">
          <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate">A subagent’s conversation can only be read.</span>
          <button type="button" onClick={() => back(thread.id)} className="min-w-0 truncate whitespace-nowrap text-accent hover:underline">
            Back to {parentName}
          </button>
        </p>
      </div>
    </div>
    </SubagentOpenContext.Provider>
    </ChatFileSourceContext.Provider>
    </ChatImagesProvider>
  )
}
