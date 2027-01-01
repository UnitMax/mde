import { CallRequestsContext, ReviewAnswersContext, type CallRequest } from '@/components/inbox/ChatReview'
import { ChatImagesProvider, useChatImages } from '@/components/inbox/ChatImages'
import { registerChatReveal, type ChatImageScope } from '@/lib/chat-images'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AlertTriangle, FoldVertical, LoaderCircle } from 'lucide-react'
import type { ChatMessage, ChatPermission, InboxThread, OpenCodeModelRef } from '@shared/types'
import { ChatFindBar } from '@/components/inbox/ChatFindBar'
import { ChatBackgroundTasks } from '@/components/inbox/ChatBackgroundTasks'
import { useBackgroundTasks } from '@/components/inbox/use-background-tasks'
import { ChatComposer, type ChatComposerHandle } from '@/components/inbox/ChatComposer'
import { ChatGoalCard, type GoalAction } from '@/components/inbox/ChatGoalCard'
import { McpChip } from '@/components/inbox/McpChip'
import { PermissionModePicker } from '@/components/inbox/PermissionModePicker'
import { useSandboxReviewerProblem } from '@/components/inbox/sandbox-reviewer'
import { ChatFileSourceContext, McpServerNamesContext, ReviewedCallsContext } from '@/components/inbox/mcp-context'
import { ChatMessageView, QuoteRevealContext } from '@/components/inbox/ChatMessageView'
import { ChatPendingView } from '@/components/inbox/ChatPendingView'
import { SlashCommandIcon } from '@/components/inbox/SlashCommandIcon'
import { ChatQuoteButton } from '@/components/inbox/ChatQuoteButton'
import { ChatQuoteMarks } from '@/components/inbox/ChatQuoteMarks'
import { ThreadBranchChip } from '@/components/inbox/ThreadBranchChip'
import { SideChatMarks } from '@/components/inbox/SideChatMarks'
import { useThreadFileSource } from '@/components/inbox/use-thread-file-source'
import type { DraftQuote, QuoteSource } from '@/components/inbox/ChatQuotePairs'
import { ChiefNotesChip } from '@/components/inbox/ChiefNotes'
import { ChiefWritesMenu } from '@/components/inbox/ChiefWritesMenu'
import { ChiefProposals } from '@/components/inbox/ChiefProposals'
import { PermissionCard } from '@/components/inbox/ChatRequestCards'
import { QuestionCard } from '@/components/inbox/ChatQuestionCard'
import { ChatRevertBanner } from '@/components/inbox/ChatRevertBanner'
import { ChatRevertDialog } from '@/components/inbox/ChatRevertDialog'
import { ChatScrollToBottom } from '@/components/inbox/ChatScrollToBottom'
import { ChatTimeline } from '@/components/inbox/ChatTimeline'
import { ChatTranscriptMenu } from '@/components/inbox/ChatTranscriptMenu'
import { FileChangesOpenContext } from '@/components/inbox/chat-ui'
import { ChatTurnChanges } from '@/components/inbox/ChatTurnChanges'
import { ReadOnlyThreadNotice } from '@/components/inbox/ReadOnlyThreadNotice'
import { RetryButton } from '@/components/inbox/RetryButton'
import { SandboxChip, SandboxQuestions } from '@/components/inbox/SandboxChip'
import { SandboxStoppedState, useSandboxGate } from '@/components/inbox/SandboxStopped'
import { TurnDuration, WorkingFor, useTurnFolding } from '@/components/inbox/ChatTurnTime'
import { registerThreadInput } from '@/lib/inbox-thread-input'
import { selectedTextIn } from '@/lib/chat-menu'
import { quoteBlock, tidySelection } from '@/lib/chat-quote'
import { revealFolded } from '@/lib/chat-find'
import { findQuoteRange, flashQuoteSource, quoteOccurrence, quoteSearchElements } from '@/lib/chat-quote-marks'
import { scrollBehavior, TIMELINE_MIN_PROMPTS, timelineEntries } from '@/lib/chat-timeline'
import { activityPlans, type RenderBlock } from '@/lib/chat-tools'
import { AT_END_PX, distanceFromEnd, FOLLOW_AGAIN_PX, followsAfterScroll } from '@/lib/chat-follow'
import { hoverScrollbar } from '@/lib/hover-scrollbar'
import { useGesturesPastWideBoxes } from '@/lib/sideways-scroll'
import { turnChanges } from '@/lib/turn-changes'
import { cn } from '@/lib/utils'
import { composerChoice } from '@shared/inbox-composer'
import { attachSubagentReports, compactionState, unreportedSubagents, waitingSubagents, contextUsage, drawnStart, findModel, goalPhase, hideRepeatedRunFailures, hideReverted, initialChoice, mergeLive, revertedMessageCount, turnStats } from '@/lib/chat'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { mcpKey } from '@/lib/mcp'
import { slashCommands } from '@/lib/slash-commands'
import { SUGGESTION_DELAY_MS, suggestionTurn } from '@/lib/next-suggestion'
import { useSideChats } from '@/store/side-chats'
import { optionsKey, useInboxChat, type ChatThreadState } from '@/store/inbox-chat'
import { useInboxFind } from '@/store/inbox-find'
import { useInboxMcp, type McpPlace } from '@/store/inbox-mcp'
import { shownSuggestion, useInboxSuggestion } from '@/store/inbox-suggestion'
import { useInboxView } from '@/store/inbox-view'
import { SubagentOpenContext, useSubagentNav, type SubagentCrumb } from '@/store/subagent-nav'
import { useSubagentUnreported } from '@/store/subagent-unreported'
import { useWorkspace } from '@/store/workspace'
import { codeViewerFontFamily, getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { isShortcut } from '@/store/shortcuts'

const NO_SERVERS: readonly string[] = []

/** Scrolled up this far from the newest message, the way back to it is offered. */
const AWAY_PX = 80
/** For this long after a click or a key in the conversation, a change of its height is taken to be the person's doing (a step opened), and the view is not moved for it. */
const OWN_CHANGE_MS = 1000

/**
 * How many of the newest messages are drawn when a thread opens, and how many more each step back adds.
 * Drawing a message costs a few milliseconds, so a long conversation drawn whole freezes the window.
 */
export const DRAWN_MESSAGES = 40

/** A prompt the timeline jumps to is left this far below the top edge, so that its bubble is not cut off. */
const JUMP_MARGIN_PX = 16

function lastAssistant(messages: ChatThreadState['messages'] | undefined): { agent: string; model: OpenCodeModelRef } | null {
  if (!messages) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'assistant') return { agent: message.agent, model: message.model }
  }
  return null
}

type UserMessage = Extract<ChatMessage, { kind: 'user' }>

/**
 * How far a conversation may be drawn back and still be kept as it is once it is left (see `active`). One that was
 * scrolled up a long way, or gathered a long run, goes back to its end first, so a hidden chat never holds much.
 */
const KEPT_DRAWN_MESSAGES = DRAWN_MESSAGES * 2

/**
 * The conversation of one thread with its composer.
 *
 * `active` is false for a chat that was left a moment ago and is kept drawn, but hidden, so that going back to it is
 * instant (`KeptChats`). It is to be as good as gone: only its messages stay. Whatever listens to the window, the keyboard or
 * OpenCode, runs on a timer, or draws anything but the messages belongs to the active chat alone, so a new effect or
 * element here has to ask for `active` too; and what a chat forgets when it is left is put back in `leave` below.
 */
export const ChatThreadView = memo(function ChatThreadView({ thread, active = true }: { thread: InboxThread; active?: boolean }): JSX.Element {
  const openThread = useInboxChat((state) => state.openThread)
  const setPermissionMode = useInboxChat((state) => state.setPermissionMode)
  const sandboxReviewer = useSandboxReviewerProblem(thread.target.kind === 'sandbox')
  const state = useInboxChat((store) => store.threads[thread.id])
  const options = useInboxChat((store) => store.options[optionsKey({ threadId: thread.id })])
  const remembered = useInboxChat((store) => store.composer)
  const loadOptions = useInboxChat((store) => store.loadOptions)
  const loadOlder = useInboxChat((store) => store.loadOlder)
  const refresh = useInboxChat((store) => store.refresh)
  // A stopped sandbox loads neither the conversation nor the models; starting it from here reloads both.
  const gate = useSandboxGate(thread, () => {
    void refresh(thread.id)
    void loadOptions({ threadId: thread.id }, true)
  })
  // One Retry for all that failed: when OpenCode cannot be reached, the models failed with the conversation.
  const retry = useCallback(() => Promise.all([
    refresh(thread.id),
    ...(options?.status === 'error' ? [loadOptions({ threadId: thread.id }, true)] : []),
  ]), [loadOptions, options?.status, refresh, thread.id])
  const send = useInboxChat((store) => store.send)
  const interrupt = useInboxChat((store) => store.interrupt)
  const discardPending = useInboxChat((store) => store.discardPending)
  const setPendingDelivery = useInboxChat((store) => store.setPendingDelivery)
  const redo = useInboxChat((store) => store.redo)
  const revertTo = useInboxChat((store) => store.revert)
  const forkThread = useInboxChat((store) => store.forkThread)
  const compactThread = useInboxChat((store) => store.compactThread)
  const setGoal = useInboxChat((store) => store.setGoal)
  const draftReload = useInboxChat((store) => store.draftReloads[thread.id])
  const clearDraftReload = useInboxChat((store) => store.clearDraftReload)
  const replyPermission = useInboxChat((store) => store.replyPermission)
  const replyForm = useInboxChat((store) => store.replyForm)
  const loadSideChats = useSideChats((store) => store.load)
  const startSideChat = useSideChats((store) => store.start)
  const showSideChats = useSideChats((store) => store.show)
  useEffect(() => { if (active) void loadSideChats(thread.id) }, [active, loadSideChats, thread.id])
  // The files the replies name open in the viewer over the conversation. A deleted worktree has none to open.
  const removed = thread.worktreeRemovedAt !== undefined
  const fileSource = useThreadFileSource(thread)
  // A subagent row opens the subagent's own conversation in place of this one (`SubagentView`).
  const openSubagentIn = useSubagentNav((store) => store.open)
  const openSubagent = useCallback((crumb: SubagentCrumb) => openSubagentIn(thread.id, crumb), [openSubagentIn, thread.id])
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const composerSlot = useRef<HTMLDivElement>(null)
  const composer = useRef<ChatComposerHandle>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // The search bar (Ctrl+F). Asking again while it is open gives its field the focus; a selection in the conversation becomes the query.
  const [find, setFind] = useState<{ query: string; signal: number; target?: string } | null>(null)
  useEffect(() => setFind(null), [thread.id])
  // A message found by the thread list's search opens this thread with its search bar on the message that was found.
  const findRequest = useInboxFind((store) => store.request)
  const clearFindRequest = useInboxFind((store) => store.clear)
  useEffect(() => {
    if (!active || !findRequest || findRequest.threadId !== thread.id) return
    clearFindRequest()
    setFind((current) => ({ query: findRequest.query, signal: (current?.signal ?? 0) + 1, ...(findRequest.messageId ? { target: findRequest.messageId } : {}) }))
  }, [active, findRequest, clearFindRequest, thread.id])
  // Text selected in the conversation goes into the message box as a quote, from the button by the selection, the
  // right-click menu or the Q key. The message it was selected in is kept with it: the card says where it came
  // from, and the conversation marks the place.
  const messagesRef = useRef<readonly ChatMessage[]>([])
  const selectionSource = useCallback((text: string): QuoteSource | undefined => {
    const selection = window.getSelection()
    const transcript = scrollRef.current
    if (!selection || selection.isCollapsed || !transcript?.contains(selection.anchorNode)) return undefined
    if (tidySelection(selectedTextIn(selection, transcript)) !== tidySelection(text)) return undefined
    const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement
    const element = anchor?.closest<HTMLElement>('[data-chat-message]')
    const id = element?.dataset.chatMessage
    const message = id ? messagesRef.current.find((item) => item.id === id) : undefined
    if (!element || !id || !message) return undefined
    const occurrence = selection.rangeCount > 0 ? quoteOccurrence(element, selection.getRangeAt(0), text) : undefined
    const what = message.kind === 'user' ? 'Your message' : message.kind === 'assistant' ? 'Reply' : 'Note'
    const time = message.time > 0 ? new Date(message.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
    return { messageId: id, label: time ? `${what} · ${time}` : what, ...(occurrence !== undefined ? { occurrence } : {}) }
  }, [])
  const quote = useCallback((text: string) => composer.current?.quote(text, selectionSource(text)), [selectionSource])
  // A side chat about the selected text (the button by the selection, the right-click menu or the S key).
  const askSide = useMemo(() => removed ? undefined : (text: string): void => {
    const messageId = selectionSource(text)?.messageId
    startSideChat(thread.id, { quotes: [{ text, ...(messageId ? { messageId } : {}) }] })
  }, [removed, selectionSource, startSideChat, thread.id])
  // Text sent from the Inbox terminal's right-click menu, and an answer added from a side chat, arrive the same way.
  useEffect(() => (active ? registerThreadInput(thread.id, (text, from = 'Terminal') => composer.current?.quote(text, { label: from })) : undefined), [active, thread.id])
  // The quotes in the message box, whose places the conversation marks.
  const [draftQuotes, setDraftQuotes] = useState<readonly DraftQuote[]>([])
  // Q with text selected in the conversation quotes it and S asks about it on the side, as the buttons by the selection do.
  useEffect(() => {
    if (!active) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      const use = isShortcut(event, 'quote') ? quote : isShortcut(event, 'ask-side') ? askSide : undefined
      if (!use || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor, .xterm, [role="dialog"], [role="menu"]')) return
      const transcript = scrollRef.current
      const selection = window.getSelection()
      if (!transcript || !selection || selection.isCollapsed) return
      const text = selectedTextIn(selection, transcript)
      if (quoteBlock(text) === null) return
      event.preventDefault()
      use(text)
      selection.removeAllRanges()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, quote, askSide])
  useGesturesPastWideBoxes(scrollRef)
  const stickRef = useRef(true)
  // Where the end was when the view was last at it: how far down the view was, and how tall the conversation. A
  // conversation taller than that, with the view no higher, has grown since and was not scrolled away from.
  const atEnd = useRef({ top: 0, height: 0 })
  // When the person last clicked or pressed a key in the conversation.
  const pressedAt = useRef(Number.NEGATIVE_INFINITY)
  const notePress = useCallback(() => { pressedAt.current = performance.now() }, [])
  /** Puts the view at the end, when it is following it. */
  const follow = useCallback(() => {
    const element = scrollRef.current
    if (!element || !stickRef.current) return
    element.scrollTop = element.scrollHeight
    atEnd.current = { top: element.scrollTop, height: element.scrollHeight }
  }, [])
  // Where the view was last scrolled to, and where it was when it was hidden (a subagent opened from the thread shows in
  // its place, with the thread kept drawn underneath but hidden). A hidden view has no size, which the observers below
  // would take for being at the end; and the browser forgets a hidden view's scroll place. So the place is kept while
  // hidden and put back when the view shows again: going back from a subagent lands where it was opened from.
  const lastTop = useRef(0)
  const parked = useRef<{ top: number; stick: boolean } | null>(null)
  // Whether the view is scrolled up from the newest message, which is when the way back is offered.
  const [away, setAway] = useState(false)
  const wasActive = useRef(active)
  const [agent, setAgent] = useState<string | null>(null)
  const [model, setModel] = useState<OpenCodeModelRef | null>(null)
  const [codeFamily, setCodeFamily] = useState(() => getTerminalSettings().codeFamily)
  // The message the person asked to revert to, while the dialog about it is open.
  const [revertTarget, setRevertTarget] = useState<UserMessage | null>(null)
  const askRevert = useCallback((message: UserMessage) => setRevertTarget(message), [])
  useEffect(() => setRevertTarget(null), [thread.id])
  // Forking from a message makes a request that can fail; the failure is told here, in this thread.
  const [fork, setFork] = useState<{ pending: boolean; error: string | null }>({ pending: false, error: null })
  const forking = useRef(false)
  useEffect(() => {
    forking.current = false
    setFork({ pending: false, error: null })
  }, [thread.id])
  // Makes the fork and shows that it is being made; a failure goes back to whoever asked, to tell where it was asked.
  const runFork = useCallback(async (input?: { messageId: string; text: string }, options?: { focus?: boolean }): Promise<void> => {
    forking.current = true
    setFork({ pending: true, error: null })
    try {
      await forkThread(thread.id, input, options)
    } finally {
      forking.current = false
      setFork({ pending: false, error: null })
    }
  }, [forkThread, thread.id])
  const forkFrom = useCallback((message: UserMessage) => {
    if (forking.current) return
    runFork({ messageId: message.id, text: message.text }).catch((error: unknown) => {
      setFork({ pending: false, error: ipcErrorMessage(error, 'Could not fork the thread.') })
    })
  }, [runFork])
  // `/fork`: the whole conversation, and the caret goes on in the new thread's box. A failure is told under
  // the box, which gets the command back.
  const forkAll = useCallback(async (): Promise<void> => {
    if (forking.current) throw new Error('A fork is still being made.')
    await runFork(undefined, { focus: true })
  }, [runFork])

  // A copy from the right-click menu can fail (a conversation past the clipboard limit); the failure is told here.
  const [copyError, setCopyError] = useState<string | null>(null)
  useEffect(() => setCopyError(null), [thread.id])

  useEffect(() => subscribeTerminalSettings(() => setCodeFamily(getTerminalSettings().codeFamily)), [])

  useEffect(() => (active ? openThread(thread.id) : undefined), [active, openThread, thread.id])
  useEffect(() => {
    if (active) void loadOptions({ threadId: thread.id })
  }, [active, loadOptions, thread.id])

  // A staged revert hides the end of the conversation. The hidden messages stay loaded, so a redo shows them at once.
  const revert = state?.revert ?? null
  const shown = useMemo(() => hideReverted(state?.messages ?? [], revert), [state?.messages, revert])
  const revertedCount = useMemo(() => revertedMessageCount(state?.messages ?? [], revert), [state?.messages, revert])
  const revertHides = useMemo(
    () => (revertTarget ? shown.filter((message) => message.kind === 'user' && message.id >= revertTarget.id).length : 0),
    [shown, revertTarget],
  )
  const latest = useMemo(() => lastAssistant(shown), [shown])
  const reported = useMemo(
    () => (state ? attachSubagentReports(hideRepeatedRunFailures(mergeLive(shown, state.live, latest ?? (thread.model ? { agent: 'build', model: thread.model } : undefined)))) : []),
    [state, shown, latest, thread.model],
  )
  // OpenCode's running jobs, for the bar above the message box and to tell when a background subagent ended unheard.
  const background = useBackgroundTasks(active ? thread.id : null)
  const missingSince = useRef(new Map<string, number>())
  useEffect(() => missingSince.current.clear(), [thread.id])
  const waitingKey = useMemo(() => waitingSubagents(reported).join(' '), [reported])
  const unreported = useMemo(() => {
    const snapshot = background.snapshot
    const subagentJobs = snapshot?.tasks.filter((task) => task.kind === 'subagent') ?? []
    // Unknown unless the list was read, and says which subagent each job is (an OpenCode that does not, is not judged).
    const running = snapshot?.supported && !background.error && subagentJobs.every((task) => task.sessionId)
      ? new Set(subagentJobs.map((task) => task.sessionId!))
      : null
    return unreportedSubagents(waitingKey ? waitingKey.split(' ') : [], running, missingSince.current, Date.now())
  }, [waitingKey, background.snapshot, background.error])
  const messages = useMemo(
    () => (unreported.size > 0 ? attachSubagentReports(reported, unreported) : reported),
    [reported, unreported],
  )
  messagesRef.current = messages
  // The tool calls of the conversation, so a request for one of them is shown on its line.
  const callIds = useMemo(() => new Set(messages.flatMap((message) => message.kind === 'assistant'
    ? message.parts.flatMap((part) => (part.kind === 'tool' ? [part.id] : []))
    : [])), [messages])
  // The Subagents list and counts, outside the conversation, say "No answer" for the same subagents.
  useEffect(() => { if (active) useSubagentUnreported.getState().set(thread.id, unreported) }, [active, thread.id, unreported])

  // A revert can reach back past the newest pages. Load back to the first message it leaves in view,
  // which also makes the count of hidden messages complete. A failed page stops the loading.
  const olderToLoad = revert !== null && shown.length === 0 && Boolean(state?.older) && !state?.loadingOlder && !state?.error
  useEffect(() => {
    if (olderToLoad) void loadOlder(thread.id)
  }, [olderToLoad, loadOlder, thread.id])

  // The composer starts with what the thread last used, so a follow-up does not switch anything by accident.
  const ready = options?.status === 'ready' ? options.value : null
  useEffect(() => {
    if (!ready || !active) return
    const fallback = initialChoice(ready, composerChoice(remembered, thread.target.kind === 'sandbox'))
    setAgent((current) => current ?? latest?.agent ?? fallback.agent)
    setModel((current) => current ?? latest?.model ?? thread.model ?? fallback.model)
  }, [active, ready, latest, remembered, thread.model, thread.target.kind])

  // The window is the chosen model's, so picking another model shows right away whether the thread still fits.
  const context = useMemo(
    () => contextUsage({ messages: shown, usage: state?.usage ?? null, model: findModel(ready?.models ?? [], model) }),
    [shown, state?.usage, ready?.models, model],
  )

  // Only the end of the conversation is drawn, from the message `drawnFrom` names; earlier messages are added
  // above when they are asked for (scrolling to the top, the timeline, the search). The start is a message and
  // not a count, so that new messages at the end take nothing away at the top.
  const [drawnFrom, setDrawnFrom] = useState<string | null>(null)
  const first = useMemo(() => drawnStart(messages, drawnFrom, DRAWN_MESSAGES), [messages, drawnFrom])
  // Named as soon as there is a message, so that a short conversation growing past the count loses nothing at its top.
  if (drawnFrom === null && messages.length > 0) setDrawnFrom(messages[first]!.id)
  const drawn = useMemo(() => (first === 0 ? messages : messages.slice(first)), [messages, first])
  const drawnFirstId = drawn[0]?.id
  // Where the topmost drawn message was on screen before messages were added above it, to put it back there.
  const keepPlace = useRef<{ id: string; top: number } | null>(null)
  const notePlace = useCallback(() => {
    const top = scrollRef.current?.querySelector<HTMLElement>('[data-chat-message]')
    keepPlace.current = top ? { id: top.dataset.chatMessage!, top: top.getBoundingClientRect().top } : null
  }, [])
  const canLoadOlder = Boolean(state?.older) && !state?.loadingOlder
  /** Shows more of the conversation above: what is loaded and not drawn first, then an older page. */
  const showEarlier = useCallback(() => {
    if (first > 0) {
      notePlace()
      setDrawnFrom(messages[Math.max(0, first - DRAWN_MESSAGES)]!.id)
      return
    }
    if (!canLoadOlder) return
    void loadOlder(thread.id).then(() => {
      const loaded = useInboxChat.getState().threads[thread.id]?.messages[0]
      if (!loaded) return
      notePlace()
      setDrawnFrom(loaded.id)
    })
  }, [first, messages, canLoadOlder, loadOlder, notePlace, thread.id])

  const onScroll = useCallback(() => {
    const element = scrollRef.current
    if (!element || parked.current || element.clientHeight === 0) return
    const following = followsAfterScroll(element, { following: stickRef.current, top: lastTop.current, end: atEnd.current })
    lastTop.current = element.scrollTop
    const distance = distanceFromEnd(element)
    if (distance <= AT_END_PX) atEnd.current = { top: element.scrollTop, height: element.scrollHeight }
    stickRef.current = following
    setAway(!following && distance >= AWAY_PX)
    if (element.scrollTop < 40 && (first > 0 || canLoadOlder)) showEarlier()
  }, [first, canLoadOlder, showEarlier])

  // Ctrl+F (Cmd+F on a Mac) searches this conversation, from the message box or anywhere else in the thread's pane.
  useEffect(() => {
    if (!active) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isShortcut(event, 'find') || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[role="dialog"], [role="alertdialog"]')) return
      const root = rootRef.current
      const active = document.activeElement
      if (!root || (active && active !== document.body && !root.contains(active))) return
      event.preventDefault()
      event.stopPropagation()
      const selected = window.getSelection()
      const text = selected && !selected.isCollapsed && scrollRef.current?.contains(selected.anchorNode) ? selected.toString().trim() : ''
      setFind((current) => ({ query: text && !text.includes('\n') && text.length <= 200 ? text : '', signal: (current?.signal ?? 0) + 1 }))
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active])
  const closeFind = useCallback(() => {
    setFind(null)
    requestAnimationFrame(() => composerSlot.current?.querySelector<HTMLElement>('[data-testid="chat-input"] .cm-content')?.focus())
  }, [])
  const requests = state?.requests
  const pending = state?.pending
  useLayoutEffect(follow, [follow, messages, requests, pending])

  const prompts = useMemo(() => timelineEntries(messages), [messages])
  // The timeline's rail sits at the left edge (where the floating sidebar card never is) and is about 46 px wide.
  // The centred 768 px column only clears it, cards and all, from a 54 rem pane on; narrower, the conversation and
  // the composer both take a left margin wider than the rail.
  const railGutter = prompts.length >= TIMELINE_MIN_PROMPTS && '@max-[54rem]:pl-14'
  // A prompt the timeline names that is not drawn yet: it is drawn first, and jumped to once it is there.
  const jumpAfterDraw = useRef<string | null>(null)
  const jumpToPrompt = useCallback((id: string) => {
    const scroller = scrollRef.current
    const target = scroller && Array.from(scroller.querySelectorAll<HTMLElement>('[data-chat-message]')).find((element) => element.dataset.chatMessage === id)
    if (scroller && !target && first > 0 && messages.findIndex((message) => message.id === id) < first && jumpAfterDraw.current !== id) {
      jumpAfterDraw.current = id
      keepPlace.current = null
      setDrawnFrom(id)
      return
    }
    jumpAfterDraw.current = null
    if (!scroller || !target) return
    const wanted = scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - JUMP_MARGIN_PX
    const last = scroller.scrollHeight - scroller.clientHeight
    const top = Math.min(Math.max(wanted, 0), last)
    // Landing near the end follows new messages again; anywhere else leaves the view where it is put.
    if (Math.abs(top - scroller.scrollTop) < 1) return
    stickRef.current = last - top < FOLLOW_AGAIN_PX
    scroller.scrollTo({ top, behavior: scrollBehavior() })
  }, [first, messages])
  // The conversation's pictures, for the image viewer; "go to the message" scrolls to the one a picture is in.
  const jumpRef = useRef(jumpToPrompt)
  jumpRef.current = jumpToPrompt
  const imageScope = useMemo<ChatImageScope>(() => ({
    threadId: thread.id,
    directory: removed ? null : thread.directory,
    ...(removed ? {} : { openFile: (path: string) => useWorkspace.getState().openFile(thread.id, path) }),
    reveal: (messageId: string) => jumpRef.current(messageId),
  }), [removed, thread.directory, thread.id])
  const chatImages = useChatImages(messages, imageScope)
  useEffect(() => (active ? registerChatReveal(thread.id, (messageId) => jumpRef.current(messageId)) : undefined), [active, thread.id])
  // A quote's card asked for where it came from: the conversation scrolls to it, and it flashes. A quote of the
  // message box looks in the message it was taken from (drawn first when it is not), else the newest place it is
  // found; a quote of a sent message looks back from that message.
  const stopFlash = useRef<() => void>(() => undefined)
  useEffect(() => () => stopFlash.current(), [])
  const revealQuote = useCallback((text: string, where: { messageId?: string; occurrence?: number; before?: string }) => {
    const scroller = scrollRef.current
    if (!scroller) return
    const elements = quoteSearchElements(scroller, where)
    const drawnSource = where.messageId && elements.some((element) => element.dataset.chatMessage === where.messageId)
    if (where.messageId && !drawnSource && messages.some((message) => message.id === where.messageId)) {
      jumpToPrompt(where.messageId)
      return
    }
    const range = findQuoteRange(elements, text, !drawnSource, drawnSource ? where.occurrence : undefined)
    if (!range) return
    revealFolded(range)
    const box = range.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    const wanted = scroller.scrollTop + box.top - view.top - Math.max(JUMP_MARGIN_PX, (view.height - box.height) / 3)
    const top = Math.min(Math.max(wanted, 0), scroller.scrollHeight - scroller.clientHeight)
    if (Math.abs(top - scroller.scrollTop) >= 1) {
      stickRef.current = scroller.scrollHeight - scroller.clientHeight - top < FOLLOW_AGAIN_PX
      scroller.scrollTo({ top, behavior: scrollBehavior() })
    }
    stopFlash.current()
    stopFlash.current = flashQuoteSource(range)
  }, [jumpToPrompt, messages])
  const revealDraftQuote = useCallback((draft: DraftQuote) => revealQuote(draft.text, draft.source?.messageId ? { messageId: draft.source.messageId, occurrence: draft.source.occurrence } : {}), [revealQuote])
  const sentQuotes = useMemo(() => ({
    show: (text: string, before: string) => revealQuote(text, { before }),
    has: (text: string, before: string) => scrollRef.current !== null && findQuoteRange(quoteSearchElements(scrollRef.current, { before }), text, true) !== null,
  }), [revealQuote])
  // Messages were added above: the one that was topmost stays where it was, or the view stays at the end it was
  // following. Then, while what is drawn does not fill the pane twice over (a compact conversation folds many
  // messages into one line), more is drawn, so that there is always something above to scroll to.
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const kept = keepPlace.current
    keepPlace.current = null
    const anchor = kept && Array.from(element.querySelectorAll<HTMLElement>('[data-chat-message]')).find((item) => item.dataset.chatMessage === kept.id)
    if (kept && anchor) element.scrollTop += anchor.getBoundingClientRect().top - kept.top
    else follow()
    const jump = jumpAfterDraw.current
    if (jump) {
      jumpToPrompt(jump)
      jumpAfterDraw.current = null
      return
    }
    if (first > 0 && element.scrollHeight < element.clientHeight * 2) showEarlier()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawnFirstId, active])
  const scrollToBottom = useCallback(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    stickRef.current = true
    // Already at the end there is no scroll to report it, so the button is put away here as well.
    setAway(false)
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: scrollBehavior() })
  }, [])

  // The goal's card above the box takes room from the conversation, and it changes height as it
  // goes, so a conversation that is following its end keeps doing so when the room it has changes.
  useEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    // Only the room it has in height counts: opening a step can make the scrollbar appear, which narrows the conversation
    // and also resizes it, and following the end then would throw the view to the bottom.
    let height = element.clientHeight
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === height) return
      height = element.clientHeight
      if (height === 0) {
        parked.current ??= { top: lastTop.current, stick: stickRef.current }
        return
      }
      const place = parked.current
      if (place) {
        parked.current = null
        stickRef.current = place.stick
        if (!place.stick) {
          element.scrollTop = place.top
          lastTop.current = element.scrollTop
          return
        }
      }
      follow()
    })
    observer.observe(element)
    // The conversation itself changes height too. While the view follows the end it goes with it: a reply's text is drawn
    // a moment after it arrives, and file chips, math and the panel of changed files later still, none of which is a new
    // message. A step the person opened or closed is theirs to look at, so the view stays where it is for that. Closing
    // one while scrolled up can leave the view at the end without a scroll event, so the place is measured again, or the
    // button would be stuck on screen.
    const content = contentRef.current
    const contentObserver = content
      ? new ResizeObserver(() => {
          // Hidden, or just shown and not yet put back in its place: nothing here is the person's doing.
          if (parked.current || element.clientHeight === 0) return
          if (stickRef.current) {
            if (performance.now() - pressedAt.current < OWN_CHANGE_MS) atEnd.current = { ...atEnd.current, height: element.scrollHeight }
            else follow()
            return
          }
          // Only at the very end: a view scrolled up a little is being read, and is left where it is as more is written.
          const distance = distanceFromEnd(element)
          if (distance <= AT_END_PX) {
            stickRef.current = true
            atEnd.current = { top: element.scrollTop, height: element.scrollHeight }
          }
          setAway(distance >= AWAY_PX)
        })
      : null
    if (content) contentObserver?.observe(content)
    return () => {
      observer.disconnect()
      contentObserver?.disconnect()
    }
  }, [follow])
  const running = state?.running ?? thread.status === 'working'
  // Only the newest step of the agent can be live; one before it that never finished was cut short. It
  // stays live between the agent's steps, until the agent is done.
  const lastAssistantId = useMemo(() => [...messages].reverse().find((message) => message.kind === 'assistant')?.id, [messages])
  // The thoughts and tool calls between the agent's words are lines, together across its steps, unless the person turned
  // grouping off: then each is a row, and may show its diff at once. Finished turns are folded by the layout either way.
  const groupSteps = useInboxView((view) => view.groupSteps)
  const fileChangesOpen = useInboxView((view) => !view.groupSteps && view.expandFileChanges)
  // A step whose layout did not change keeps the one it had, so that streaming a new step does not draw all the earlier
  // ones again.
  const lastPlans = useRef<ReadonlyMap<string, RenderBlock[]>>()
  const plans = useMemo(() => {
    const next = activityPlans(messages, running ? lastAssistantId : undefined, lastPlans.current)
    lastPlans.current = next
    return next
  }, [messages, running, lastAssistantId])
  // Each finished turn ends with the files it changed, which its line folds away.
  const showTurnChanges = useInboxView((view) => view.turnChanges)
  const changesByTurn = useMemo(
    () => (showTurnChanges ? turnChanges(messages, thread.directory, running) : undefined),
    [showTurnChanges, messages, thread.directory, running],
  )

  // Compacting summarizes the conversation to free up context. OpenCode does it in the background and writes it
  // into the conversation as a note, so this only asks, and refuses what would make a second, failing note:
  // one already going or waiting for the agent, nothing finished to summarize, or nothing since the last one.
  const compaction = useMemo(() => compactionState(shown, { running, held: state?.compactionHeld ?? false }), [shown, running, state?.compactionHeld])
  const requestingCompaction = useRef(false)
  const compactAll = useCallback(async (): Promise<void> => {
    if (requestingCompaction.current) throw new Error('A compaction is already being asked for.')
    if (compaction === 'running') throw new Error('The conversation is already being compacted.')
    if (compaction === 'held') throw new Error('A compaction is already waiting for the agent to finish.')
    if (!context) throw new Error('There is nothing to compact yet.')
    if (context.compacted) throw new Error('The conversation was just compacted. It has nothing new to compact yet.')
    requestingCompaction.current = true
    try {
      await compactThread(thread.id)
    } finally {
      requestingCompaction.current = false
    }
  }, [compaction, compactThread, context, thread.id])
  // From the context menu there is no box to give the failure back to, so it is told here, in the thread.
  const [compactError, setCompactError] = useState<string | null>(null)
  useEffect(() => setCompactError(null), [thread.id])
  const compactFromMenu = useCallback(() => {
    setCompactError(null)
    compactAll().catch((error: unknown) => setCompactError(ipcErrorMessage(error, 'Could not compact the conversation.')))
  }, [compactAll])
  const compactMenu = useMemo(() => ({ state: compaction, onRun: compactFromMenu }), [compaction, compactFromMenu])
  // The goal (`/goal`) is OpenCode's; the card above the box shows it and offers pause, resume and clear. A goal set from
  // the box starts the agent with the agent and model the box shows, as a message would.
  const goal = state?.goal ?? null
  // While the reviewer looks at a call shown in the conversation, the call's own line says so and offers the answers;
  // the card comes once the person is needed. A request for a call not shown (a subagent's) keeps its card throughout.
  const callRequests = useMemo(() => {
    const byCall: Record<string, CallRequest> = {}
    for (const permission of requests?.permissions ?? []) {
      if (!permission.callId || permission.subagent || !callIds.has(permission.callId)) continue
      byCall[permission.callId] = {
        permission,
        reply: (decision, revision) => replyPermission(thread.id, permission.id, decision, revision),
      }
    }
    return byCall
  }, [requests?.permissions, callIds, replyPermission, thread.id])
  const onItsLine = (permission: ChatPermission): boolean =>
    permission.review?.state === 'reviewing' && permission.callId !== undefined && callRequests[permission.callId] !== undefined
  const asking = (requests?.permissions.length ?? 0) + (requests?.forms.length ?? 0) > 0
  const phase = goalPhase(messages, { running, asking })
  const changeGoal = useCallback((change: { action: 'set'; objective: string } | { action: GoalAction }): Promise<void> => {
    if (change.action !== 'set') return setGoal(thread.id, { action: change.action })
    return setGoal(thread.id, {
      action: 'set',
      objective: change.objective,
      ...(agent ? { agent } : {}),
      ...(model ? { model } : {}),
    })
  }, [agent, model, setGoal, thread.id])
  const commands = useMemo(
    () => slashCommands({
      ask: (question) => startSideChat(thread.id, { question }),
      sideChats: () => showSideChats(thread.id),
      ...(thread.chief ? {} : { fork: forkAll }),
      compact: compactAll,
      goal: changeGoal,
    }),
    [startSideChat, showSideChats, forkAll, compactAll, changeGoal, thread.id, thread.chief],
  )
  // The MCP servers of the folder the thread runs in; the chip in the composer keeps this list current.
  const mcpPlace = useMemo<McpPlace>(
    () => ({ request: { threadId: thread.id }, target: thread.target, directory: thread.directory }),
    [thread.id, thread.target, thread.directory],
  )
  const mcpNames = useInboxMcp((store) => store.entries[mcpKey(thread.target, thread.directory)]?.names) ?? NO_SERVERS
  // The time under each turn comes from the service's clock; the count for the turn in progress prefers
  // this computer's own, which the sidebar's pill also counts from, so a clock that is off cannot skew it.
  const turns = useMemo(() => turnStats(messages, running), [messages, running])
  // A finished turn is shut under its line, the answer alone showing, as Codex shows it.
  const folding = useTurnFolding(messages, plans, turns, groupSteps, thread.id)
  const busySince = thread.status === 'working' || thread.status === 'attention' ? thread.workingSince : undefined

  // The next message is guessed once per finished turn, after the turn has stood still for a while with the box
  // empty, so a quick follow-up costs nothing. The guess shows as ghost text in the box (see ChatComposer).
  const suggestionsOn = useInboxView((view) => view.nextSuggestion)
  const suggestionFor = useMemo(
    () => (active && suggestionsOn && !removed && !state?.loading && !state?.error
      ? suggestionTurn(shown, { running, asking, held: pending?.length ?? 0, reverting: revert !== null })
      : null),
    [active, suggestionsOn, removed, state?.loading, state?.error, shown, running, asking, pending?.length, revert],
  )
  const suggestionEntry = useInboxSuggestion((store) => store.threads[thread.id])
  const requestSuggestion = useInboxSuggestion((store) => store.request)
  const dismissSuggestion = useInboxSuggestion((store) => store.dismiss)
  useEffect(() => {
    if (!suggestionFor || useInboxSuggestion.getState().threads[thread.id]?.turn === suggestionFor) return undefined
    const timer = window.setTimeout(() => {
      // Something typed (or quoted, or attached) is the next message already; there is nothing to guess.
      if (composer.current && !composer.current.isBlank()) return
      void requestSuggestion(thread.id, suggestionFor)
    }, SUGGESTION_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [suggestionFor, requestSuggestion, thread.id])
  const suggestion = shownSuggestion(suggestionEntry, suggestionFor)

  // Going back to a kept chat opens it like any other: at its newest message, with nothing left open around it and the
  // agent and model it last used. Only what was opened inside its messages stays open.
  const leave = (): void => {
    setFind(null)
    setRevertTarget(null)
    setFork({ pending: false, error: null })
    setCopyError(null)
    setCompactError(null)
    setDraftQuotes([])
    setAgent(null)
    setModel(null)
    setAway(false)
    stopFlash.current()
    keepPlace.current = null
    jumpAfterDraw.current = null
    missingSince.current.clear()
    if (messages.length - first > KEPT_DRAWN_MESSAGES) setDrawnFrom(null)
  }
  useLayoutEffect(() => {
    if (wasActive.current === active) return
    wasActive.current = active
    // The observers above keep the place of a chat that is only covered (by a subagent); this one was left.
    parked.current = null
    stickRef.current = true
    if (active) follow()
    else leave()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const previousMessage = useCallback(async (beforeId?: string): Promise<{ id: string; text: string } | null> => {
    for (;;) {
      const current = useInboxChat.getState().threads[thread.id]
      if (!current) return null
      const history = [...hideReverted(current.messages, current.revert), ...current.pending.map((held) => held.message)]
      for (let index = history.length - 1; index >= 0; index -= 1) {
        const message = history[index]!
        if (message.kind === 'user' && message.text.trim() && (!beforeId || message.id < beforeId)) {
          return { id: message.id, text: message.text }
        }
      }
      if (!current.older || current.loadingOlder) return null
      const cursor = current.older
      await loadOlder(thread.id)
      // A failed read keeps its cursor; do not retry it in a loop.
      if (useInboxChat.getState().threads[thread.id]?.older === cursor) return null
    }
  }, [loadOlder, thread.id])

  return (
    <ChatImagesProvider value={chatImages}>
    <ChatFileSourceContext.Provider value={fileSource}>
    <McpServerNamesContext.Provider value={mcpNames}>
    <ReviewedCallsContext.Provider value={requests?.reviewedCalls}>
    <CallRequestsContext.Provider value={callRequests}>
    <ReviewAnswersContext.Provider value={requests?.answeredCalls}>
    <SubagentOpenContext.Provider value={openSubagent}>
    <QuoteRevealContext.Provider value={sentQuotes}>
    <div
      ref={rootRef}
      className="@container flex min-h-0 flex-1 flex-col"
      data-testid="chat-thread"
      style={{ '--inbox-code-font': codeViewerFontFamily(codeFamily) } as CSSProperties}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
      <ChatTranscriptMenu messages={messages} complete={!state?.older} transcriptRef={scrollRef} onCopyError={setCopyError} onQuote={quote} onAsk={askSide}>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onClickCapture={notePress}
        onKeyDownCapture={notePress}
        // Set on the element itself rather than through state: drawing the conversation again for it would cost.
        {...hoverScrollbar}
        className="hover-scrollbar chat-selectable min-h-0 flex-1 overflow-y-auto"
        data-testid="chat-transcript"
        data-chat-scroller=""
      >
        <div ref={contentRef} data-chat-loading={!state || (state.loading && state.messages.length === 0) ? '' : undefined} className={cn('chat-flow chat-column px-6 pb-5 pt-[calc(var(--thread-header-space,0rem)+1.25rem)]', railGutter)}>
          {(first > 0 || state?.older) && (
            <button
              type="button"
              className="self-center text-xs text-accent hover:underline disabled:opacity-50"
              disabled={first === 0 && state?.loadingOlder}
              onClick={showEarlier}
              data-testid="chat-show-earlier"
            >
              {first === 0 && state?.loadingOlder ? 'Loading…' : 'Load earlier messages'}
            </button>
          )}
          {!state || (state.loading && state.messages.length === 0) ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-fg-subtle">
              <LoaderCircle className="h-4 w-4 animate-spin" />
              Loading conversation…
            </div>
          ) : state.messages.length === 0 && messages.length === 0 && !state.error ? (
            <p className="py-10 text-center text-xs text-fg-subtle">No messages yet.</p>
          ) : null}
          <FileChangesOpenContext.Provider value={fileChangesOpen}>
            {drawn.map((message) => {
              const took = turns.startedBy.get(message.id)
              const changed = changesByTurn?.get(message.id)
              return (
                <Fragment key={message.id}>
                  <ChatMessageView
                    message={message}
                    directory={thread.directory}
                    models={ready?.models}
                    working={running && message.id === lastAssistantId}
                    plan={folding.planFor(message.id)}
                    onRevert={message.kind === 'user' ? askRevert : undefined}
                    onFork={message.kind === 'user' && !thread.chief ? forkFrom : undefined}
                  />
                  {took !== undefined && <TurnDuration ms={took.ms} tokensPerSecond={took.tokensPerSecond} {...folding.toggleFor(message.id)} />}
                  {running && message.id === turns.openStart && <WorkingFor since={busySince ?? turns.openSince} />}
                  {changed && <ChatTurnChanges changes={changed} />}
                </Fragment>
              )
            })}
          </FileChangesOpenContext.Provider>
          {/* Held for the agent: where the conversation will put them once it takes them up. */}
          {active && pending?.map((held) => (
            <ChatPendingView
              key={held.id}
              pending={held}
              running={running}
              onDiscard={(id) => void discardPending(thread.id, id)}
              onSetDelivery={(id, delivery) => void setPendingDelivery(thread.id, id, delivery)}
            />
          ))}
          {revert && <ChatRevertBanner revert={revert} messages={revertedCount} directory={thread.directory} onRedo={() => redo(thread.id)} />}
          {/* The turn in progress has its line at its top; one whose start is not loaded keeps it at the end. */}
          {running && (turns.openStart === null || !drawn.some((message) => message.id === turns.openStart)) && (
            <WorkingFor since={busySince ?? turns.openSince} />
          )}
          {active && requests?.permissions.filter((permission) => !onItsLine(permission)).map((permission) => (
            <PermissionCard
              key={permission.id}
              permission={permission}
              onReply={(decision, revision) => replyPermission(thread.id, permission.id, decision, revision)}
            />
          ))}
          {active && requests?.forms.map((form) => (
            <QuestionCard key={form.id} form={form} onReply={(answer) => replyForm(thread.id, form.id, answer)} />
          ))}
          {active && thread.chief && <ChiefProposals chief={thread} />}
          {active && thread.sandbox && <SandboxQuestions key={`sandbox:${thread.id}`} thread={thread} />}
          {thread.sendError && <p role="alert" className="text-xs text-danger">{thread.sendError}</p>}
          {state?.notice && <p role="alert" className="text-xs text-danger" data-testid="chat-notice">{state.notice}</p>}
          {fork.pending && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted" data-testid="chat-fork-status">
              <LoaderCircle aria-hidden className="h-3 w-3 animate-spin text-accent motion-reduce:animate-none" />
              Forking thread…
            </p>
          )}
          {fork.error && <p role="alert" className="text-xs text-danger" data-testid="chat-fork-error">{fork.error}</p>}
          {compaction === 'held' && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted" data-testid="chat-compaction-held">
              <FoldVertical aria-hidden className="h-3 w-3 text-accent" />
              Compaction is waiting for the agent. It starts when the agent finishes.
            </p>
          )}
          {state?.sideChatHeld && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted" data-testid="chat-side-chat-held">
              <SlashCommandIcon name="btw" className="h-3 w-3 text-accent" />
              The side chat came along. The agent reads it with your next message.
            </p>
          )}
          {compactError && <p role="alert" className="text-xs text-danger" data-testid="chat-compact-error">{compactError}</p>}
          {copyError && <p role="alert" className="text-xs text-danger" data-testid="chat-copy-error">{copyError}</p>}
          {gate.shut && (state?.error || shown.length === 0) ? <SandboxStoppedState thread={thread} gate={gate} /> : state?.error && (
            <div role="alert" className="flex items-center select-text gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{state.error}</span>
              <RetryButton onRetry={retry} />
            </div>
          )}
        </div>
      </div>
      </ChatTranscriptMenu>
      {active && <>
        <ChatTimeline entries={prompts} scrollRef={scrollRef} onJump={jumpToPrompt} />
        <ChatQuoteMarks transcriptRef={scrollRef} contentRef={contentRef} quotes={draftQuotes} redraw={messages} />
        <SideChatMarks threadId={thread.id} transcriptRef={scrollRef} contentRef={contentRef} redraw={messages} />
        <ChatQuoteButton transcriptRef={scrollRef} onQuote={quote} onAsk={askSide} />
      </>}
      {away && <ChatScrollToBottom onClick={scrollToBottom} />}
      {find && (
        <ChatFindBar
          scrollRef={scrollRef}
          seed={find.query}
          target={find.target}
          focusSignal={find.signal}
          moreToLoad={first > 0 || (Boolean(state?.older) && !state?.error)}
          loadingMore={first === 0 && Boolean(state?.loadingOlder)}
          onLoadMore={showEarlier}
          onClose={closeFind}
        />
      )}
      </div>
      {active && <>
      {/* The box is as wide as the transcript's column, so its edges line up with tables, code blocks and prompts. In a narrow pane it
          reaches 16px past the text on each side instead, as its controls need the room. It takes no gutter for the prompt timeline,
          which sits beside the conversation only: the box keeps one size whether a thread has the rail or not. */}
      <div ref={composerSlot} className="mx-auto w-full max-w-3xl shrink-0 px-2 pb-4 pt-2 @min-[48rem]:px-6">
        {goal && <ChatGoalCard key={goal.id} goal={goal} phase={phase} running={running} onAction={(action) => setGoal(thread.id, { action })} />}
        {thread.worktreeRemovedAt !== undefined ? <ReadOnlyThreadNotice thread={thread} /> : <>
        <ChatComposer
          ref={composer}
          key={thread.id}
          draftKey={`thread:${thread.id}`}
          fileScope={{ threadId: thread.id }}
          terminalDrops={!thread.sandbox}
          onPreviousMessage={previousMessage}
          draftReload={draftReload}
          onDraftReloaded={(id) => clearDraftReload(thread.id, id)}
          options={options}
          agent={agent}
          model={model}
          onAgentChange={setAgent}
          onModelChange={setModel}
          optionsErrorShown={!gate.shut && options?.status === 'error' && options.error === state?.error}
          onRetryOptions={() => void loadOptions({ threadId: thread.id }, true)}
          {...(thread.chief ? { placeholder: 'Ask about your threads' } : {})}
          {...(gate.shut && options?.status !== 'ready' ? {
            unavailable: gate.starting ? { text: 'Starting the sandbox…', busy: true } : { text: 'Sandbox stopped' },
            placeholder: 'Start the sandbox to continue this thread',
          } : {})}
          running={running}
          context={context}
          compact={compactMenu}
          commands={commands}
          suggestion={suggestion}
          onDismissSuggestion={() => dismissSuggestion(thread.id)}
          onQuotesChange={setDraftQuotes}
          onRevealQuote={revealDraftQuote}
          place={<>
            {thread.sandbox ? <SandboxChip key={`sandbox:${thread.id}`} thread={thread} />
              : thread.chief ? <><ChiefWritesMenu chief={thread} /><ChiefNotesChip /></>
                : <ThreadBranchChip thread={thread} />}
            {/* A stopped sandbox runs nothing, and its tasks cannot be read: the chip would only say "Tasks unknown". */}
            {!gate.shut && <ChatBackgroundTasks key={`background:${thread.id}`} threadId={thread.id} watched={background} />}
          </>}
          status={<>
            {!thread.chief && <PermissionModePicker
              value={thread.permissionMode ?? 'default'}
              {...(sandboxReviewer ? { unavailable: { reviewed: sandboxReviewer } } : {})}
              running={running}
              onChange={(mode) => setPermissionMode(thread.id, mode)}
            />}
            <McpChip place={mcpPlace} running={running} messages={shown} complete={!state?.older} />
          </>}
          onStop={() => void interrupt(thread.id)}
          onSend={async (text, attachments) => {
            stickRef.current = true
            await send(thread.id, text, {
              ...attachments,
              // Always what the box shows: the service switches only when the session differs. The last reply shown is no
              // guide, because a revert hides replies but does not undo a switch (a revert past a Plan message leaves
              // the session in Plan, while the reply before it was Build's).
              ...(agent ? { agent } : {}),
              ...(model ? { model } : {}),
            })
          }}
        />
        </>}
      </div>
      <ChatRevertDialog
        message={revertTarget}
        hidden={revertHides}
        running={running}
        onCancel={() => setRevertTarget(null)}
        onConfirm={async ({ files }) => {
          if (!revertTarget) return
          await revertTo(thread.id, { messageId: revertTarget.id, text: revertTarget.text, files })
          stickRef.current = true
          setRevertTarget(null)
        }}
      />
      </>}
    </div>
    </QuoteRevealContext.Provider>
    </SubagentOpenContext.Provider>
    </ReviewAnswersContext.Provider>
    </CallRequestsContext.Provider>
    </ReviewedCallsContext.Provider>
    </McpServerNamesContext.Provider>
    </ChatFileSourceContext.Provider>
    </ChatImagesProvider>
  )
})
