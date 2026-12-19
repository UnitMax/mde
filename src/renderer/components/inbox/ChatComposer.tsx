import { forwardRef, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ForwardedRef, type ReactNode } from 'react'
import { Mic, Paperclip, PenLine, X, File as FileIcon, Folder, Bot, ChevronDown, Hammer, ListChecks, LoaderCircle, Square } from 'lucide-react'
import { readFileTreeDrop, isFileDrop } from '@/terminal/drop'
import { TERMINAL_DROP_ATTRIBUTE, TERMINAL_DROP_EVENT, type TerminalDropDetail } from '@/terminal/reference-drag'
import { terminalReferenceTokens } from '@shared/terminal-references'
import { useInboxChat } from '@/store/inbox-chat'
import type { ChatDelivery, ChatDraft, ChatDraftChoice, ChatDraftKey, ChatDraftRequest, ChatAgent, ChatFileEntry, ChatSkill, OpenCodeModelRef } from '@shared/types'
import { fileMentionTokens, fileTriggerAt } from '@shared/file-mentions'
import { skillMentions, skillTriggerAt } from '@shared/skills'
import { joinPairs, leadingPairs, MESSAGE_TEXT_LIMIT, tidySelection, type QuotePair } from '@/lib/chat-quote'
import { applyFile, describeFile, enterFolder } from '@/lib/file-mentions'
import { applySkill, filterSkills } from '@/lib/skills'
import { applyCommand, filterCommands, parseInvocation, slashTriggerAt, type SlashCommand, type SlashInvocation } from '@/lib/slash-commands'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { CompletionPicker, type CompletionItem } from '@/components/inbox/CompletionPicker'
import { ContextMeter, type ContextCompact } from '@/components/inbox/ContextMeter'
import { ChatInput, type ChatInputHandle } from '@/components/inbox/ChatInput'
import { onInboxComposerFocusRequest } from '@/lib/inbox-composer-focus'
import { ChatQuotePairs, type DraftQuote, type QuoteSource } from '@/components/inbox/ChatQuotePairs'
import { ModelPicker } from '@/components/inbox/ModelPicker'
import { preferences, registerComposer, state as dictation, stop as stopDictation, toggle } from '@/voice/dictation'
import { VoiceCapsule, VoiceStopPill } from '@/voice/VoiceUi'
import { ChatSendButton } from '@/components/inbox/ChatSendButton'
import { ChipPlaceContext, ComposerSizeContext, toolbarChip, useComposerSize, useMeasuredComposerSize } from '@/components/inbox/composer-toolbar'
import { SlashCommandIcon } from '@/components/inbox/SlashCommandIcon'
import { orderAgents, type ContextUsage } from '@/lib/chat'
import { atLeast } from '@/lib/composer-size'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import type { OptionsState } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

function AgentIcon({ id, className }: { id: string; className?: string }): JSX.Element {
  if (id === 'build') return <Hammer className={className} />
  if (id === 'plan') return <ListChecks className={className} />
  return <Bot className={className} />
}

/**
 * Agent colors are hex values or theme names; only hex is used, everything else falls back. They are picked
 * for a dark terminal, so a light theme blends them with its text color (`--agent-color-strength` in index.css)
 * until the name reads on a light ground; on a dark theme the color is shown as it is.
 */
function agentColor(agent: ChatAgent | undefined): string | undefined {
  return agent?.color && /^#[0-9a-fA-F]{3,8}$/.test(agent.color)
    ? `color-mix(in srgb, ${agent.color} var(--agent-color-strength), var(--color-fg))`
    : undefined
}

/** The toolbar's icon-only buttons: square, so they line up with each other. */
const iconButton = cn(toolbarChip, 'w-7 shrink-0 justify-center px-0')

/**
 * The colour a box edge takes for an agent: the agent's own (OpenCode's), or the theme's amber for one that has
 * none, as OpenCode's Plan is drawn. Build, the agent that just does the work, takes none.
 */
export function agentTint(agent: ChatAgent | undefined, id: string | null): string | undefined {
  if (!id || id === 'build') return undefined
  return agent?.color && /^#[0-9a-fA-F]{3,8}$/.test(agent.color) ? agent.color : 'var(--color-warn)'
}

/** The text colour of the agent in use in the switch: the colour its box edge wears, or none for Build. */
function segmentColor(agent: ChatAgent): string | undefined {
  return agent.id === 'build' ? undefined : agentColor(agent) ?? 'var(--color-warn)'
}

/** How many agents the switch shows as segments; any more are in a menu at its end. */
const AGENT_SEGMENTS = 2

/**
 * The switch between agents in the message box: Build and Plan as two segments, any more agents in a menu at
 * the end that names the one in use. Shift+Tab steps through them all from the message box.
 */
export function AgentPicker({
  agents,
  value,
  onChange,
  disabled,
}: {
  agents: ChatAgent[]
  value: string | null
  onChange: (agent: string) => void
  disabled?: boolean
}): JSX.Element {
  const size = useComposerSize()
  const ordered = useMemo(() => orderAgents(agents), [agents])
  const segments = ordered.slice(0, AGENT_SEGMENTS)
  const more = ordered.slice(AGENT_SEGMENTS)
  const moreCurrent = more.find((agent) => agent.id === value)
  const named = atLeast(size, 'narrow')
  const segment = (on: boolean): string => cn(
    'flex h-6 min-w-0 items-center gap-1.5 rounded-md text-[12.5px] transition-colors disabled:pointer-events-none disabled:opacity-50',
    named ? 'px-2' : 'w-7 justify-center px-0',
    on ? 'bg-elevated font-medium text-fg shadow-sm ring-1 ring-line' : 'text-fg-muted hover:text-fg',
  )
  return (
    <div
      role="radiogroup"
      aria-label="Agent"
      data-testid="chat-agent-picker"
      title="Agent (Shift+Tab to switch)"
      className="flex shrink-0 items-center gap-0.5 rounded-lg bg-hover p-0.5"
    >
      {segments.map((agent) => {
        const on = agent.id === value
        return (
          <button
            key={agent.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={agent.name}
            title={agent.description ? `${agent.name}: ${agent.description}` : agent.name}
            data-testid={`chat-agent-${agent.id}`}
            disabled={disabled}
            // A click must not take the caret out of the message box.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { if (!on) onChange(agent.id) }}
            className={segment(on)}
            style={on ? { color: segmentColor(agent) } : undefined}
          >
            <AgentIcon id={agent.id} className="h-3.5 w-3.5 shrink-0" />
            {named && <span className="truncate">{agent.name}</span>}
          </button>
        )
      })}
      {more.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <button
              type="button"
              role="radio"
              aria-checked={Boolean(moreCurrent)}
              aria-label={moreCurrent ? moreCurrent.name : 'More agents'}
              title={moreCurrent ? moreCurrent.name : 'More agents'}
              data-testid="chat-agent-more"
              className={cn(segment(Boolean(moreCurrent)), 'group/chip', !moreCurrent && named && 'px-1.5')}
              style={moreCurrent ? { color: segmentColor(moreCurrent) } : undefined}
            >
              {moreCurrent ? (
                <>
                  <AgentIcon id={moreCurrent.id} className="h-3.5 w-3.5 shrink-0" />
                  {named && <span className="truncate">{moreCurrent.name}</span>}
                </>
              ) : null}
              <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0 opacity-70" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" sideOffset={8} className="w-64">
            {ordered.map((agent) => (
              <DropdownMenuItem
                key={agent.id}
                onSelect={() => onChange(agent.id)}
                className={cn('items-start', agent.id === value && 'bg-active')}
              >
                <AgentIcon id={agent.id} className="mt-0.5 h-3.5 w-3.5" />
                <span className="min-w-0">
                  <span className="block" style={{ color: agentColor(agent) }}>{agent.name}</span>
                  {agent.description && (
                    <span className="line-clamp-2 block text-[11px] text-fg-muted">{agent.description}</span>
                  )}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

/** Names the word at the caret that a list would open for, as `dismissed` remembers a list that was closed. */
function completionKey(text: string, caret: number, hasCommands: boolean, hasFiles: boolean): string | null {
  if (hasCommands && slashTriggerAt(text, caret)) return 'command'
  const file = hasFiles ? fileTriggerAt(text, caret) : null
  if (file) return `file:${file.start}`
  const skill = skillTriggerAt(text, caret)
  return skill ? `skill:${skill.start}` : null
}

const NO_SKILLS: ChatSkill[] = []
const TOO_LONG = `A message can hold up to ${MESSAGE_TEXT_LIMIT.toLocaleString('en-US')} characters. Attach long logs as a file instead.`
const NO_COMMANDS: readonly SlashCommand[] = []
const NO_ITEMS: CompletionItem[] = []
const NO_FILES: ChatFileEntry[] = []

/** Typing in a name waits this long for a pause before the project is searched. */
const FILE_SEARCH_MS = 60
/** A path is checked against the project once typing has paused this long. */
const FILE_CHECK_MS = 300
/** A path that was not there when it was checked is looked for again after this long, since an agent may have made it since. */
const FILE_MISSING_RECHECK_MS = 5000
/** What was found about the paths a message writes after an `@`, by path. */
type CheckedFiles = ReadonlyMap<string, { exists: boolean; at: number }>
const NO_CHECKED: CheckedFiles = new Map()

export interface ChatComposerProps {
  draftKey?: ChatDraftKey
  /**
   * What a new thread's draft (`draft:` key) is written for: its folder, and how it would start (the
   * agent, the model, a worktree) once that is known. Every change to the draft carries it, and a change
   * to it is told to the draft, so the draft can be listed and reopened with the same choices.
   */
  draftMeta?: { folderId: string; choice?: ChatDraftChoice }
  /**
   * Offers Save as draft (a button, and Cmd/Ctrl+S) where what is typed is a new thread: the page then
   * sets it aside and starts blank. Only offered with something typed or attached.
   */
  onSaveDraft?: () => void
  /** The preceding nonempty user message in this thread; older pages are loaded as needed. */
  onPreviousMessage?: (beforeId?: string) => Promise<{ id: string; text: string } | null>
  /**
   * Set when text was added to the draft from outside: the box reads the draft again, takes focus and
   * puts the caret at `caret`. It is applied whenever it is seen, including when the box appears
   * after it was set, and `onDraftReloaded` then lets go of it.
   */
  draftReload?: { id: number; caret: number }
  onDraftReloaded?: (id: number) => void
  options: OptionsState | undefined
  agent: string | null
  model: OpenCodeModelRef | null
  onAgentChange: (agent: string) => void
  onModelChange: (model: OpenCodeModelRef) => void
  /**
   * Sends the text; a rejection keeps the text and shows the error. `delivery` is set while the agent is
   * working: how the message should reach it. `background` starts a new thread without opening it.
   */
  onSend: (text: string, options?: { attachmentIds?: string[]; draftRevision?: number; delivery?: ChatDelivery; background?: boolean }) => Promise<void>
  /** On the new-thread page, Ctrl+Enter (also Cmd+Enter on macOS) starts a thread and keeps the page open. */
  allowBackgroundSend?: boolean
  /** Shown as a Stop button while the agent is working and the box is empty; the send button then says how it will send. */
  running?: boolean
  onStop?: () => void
  onRetryOptions?: () => void
  /** How full the model's context window is; the meter is left out when there is nothing to show. */
  context?: ContextUsage | null
  /** Offers compacting in the context meter's menu; without it the menu only shows the breakdown. */
  compact?: ContextCompact
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  /** True while something outside the box makes sending impossible (the Git bar's branch name is invalid). */
  sendBlocked?: boolean
  /** Sending saves an automation rather than starting a thread; the send button then carries this word. */
  scheduled?: { label: string; title: string }
  /** Shown directly under the box, above any error; the new-thread page puts its Git bar here. */
  footer?: ReactNode
  /**
   * The quiet line under the box, for what is good to know about the thread but not touched while writing: the
   * permissions, the MCP servers, side questions, the sandbox. The context meter joins it on the right.
   */
  status?: ReactNode
  /**
   * Why the box cannot be used yet, said quietly in place of its controls (a sandbox that is stopped or starting).
   * The box is disabled meanwhile, and no error or Retry about the models is shown: they load once it is ready.
   */
  unavailable?: { text: string; busy?: boolean }
  /**
   * The slash commands the box offers: a message that starts with `/` and one of their names is that
   * command, not a message to send. The new-thread page has none, because a command acts on a thread.
   */
  commands?: readonly SlashCommand[]
  /** Escape was pressed in the box and nothing in the box used it; return true when the page did (it closed something). */
  onEscape?: () => boolean
  /**
   * The folder (new thread) or thread whose files an `@` offers, and whose files a message may name. Without
   * it the box has no file picker.
   */
  fileScope?: { folderId: string } | { threadId: string }
  /**
   * Whether an Inbox terminal pane can be dropped into the message. A sandbox thread has no MDE MCP to read it
   * through, so its box takes none: it does not light up, and a pane let go over it is not put in.
   */
  terminalDrops?: boolean
  /**
   * The message suggested next, shown as ghost text while the box is empty (nothing typed, quoted or attached).
   * Tab (or the right arrow) takes it into the box to send or change; Enter never sends it untaken.
   */
  suggestion?: string | null
  /** Escape in the empty box put the suggestion away. */
  onDismissSuggestion?: () => void
  /** The quotes attached to the message changed: the conversation marks where they came from. */
  onQuotesChange?: (quotes: readonly DraftQuote[]) => void
  /** A quote's card asked to be shown where it came from. */
  onRevealQuote?: (quote: DraftQuote) => void
}

/** What the page around the box can ask of it. */
export interface ChatComposerHandle {
  /**
   * Attaches text from the conversation to the message as a quote, and gives the box the focus. While the
   * draft is still loading or a send is under way, the quote waits for the box to be ready for it.
   */
  quote: (text: string, source?: QuoteSource) => void
  /** Whether nothing is typed, quoted or attached, as a suggestion needs before it is worth asking for. */
  isBlank: () => boolean
}

/** The prompt box with model and agent pickers and a round send (or stop) button. */
export const ChatComposer = forwardRef(function ChatComposer({
  draftKey,
  draftMeta,
  onSaveDraft,
  onPreviousMessage,
  draftReload,
  onDraftReloaded,
  options,
  agent,
  model,
  onAgentChange,
  onModelChange,
  onSend,
  allowBackgroundSend = false,
  running = false,
  onStop,
  onRetryOptions,
  context = null,
  compact,
  placeholder = 'Ask for changes or send follow-ups',
  autoFocus = false,
  disabled: disabledProp = false,
  sendBlocked = false,
  scheduled,
  footer,
  status,
  unavailable,
  commands = NO_COMMANDS,
  onEscape,
  fileScope,
  terminalDrops = true,
  suggestion = null,
  onDismissSuggestion,
  onQuotesChange,
  onRevealQuote,
}: ChatComposerProps, ref: ForwardedRef<ChatComposerHandle>): JSX.Element {
  // A box that cannot be used yet takes nothing, as a disabled one.
  const disabled = disabledProp || unavailable !== undefined
  // What is typed. The quotes attached to the message are kept apart from it, as cards above the box, each with
  // the answer written to it, and are joined to it as block quotes where the draft is kept and where the message
  // is sent (`joinPairs`).
  const [text, setText] = useState('')
  const [quotes, setQuotes] = useState<DraftQuote[]>([])
  const quoteIds = useRef(0)
  const quotesRegion = useRef<HTMLDivElement>(null)
  const asQuotes = (pairs: readonly QuotePair[]): DraftQuote[] => pairs.map((pair) => ({ id: (quoteIds.current += 1), text: pair.quote, note: pair.note }))
  const pairsOf = (attached: readonly DraftQuote[]): QuotePair[] => attached.map((quote) => ({ quote: quote.text, note: quote.note }))
  // The quote whose answer was written in last: it stays open when the rest fold.
  const [activeQuote, setActiveQuote] = useState<number | null>(null)
  // The answers' fields, and the one to give the focus to once it is drawn (a folded card opens first).
  const noteFields = useRef(new Map<number, HTMLTextAreaElement>())
  const registerNote = useCallback((id: number, element: HTMLTextAreaElement | null) => {
    if (element) noteFields.current.set(id, element)
    else noteFields.current.delete(id)
  }, [])
  const pendingNote = useRef<{ id: number; at: 'start' | 'end' } | null>(null)
  // Drawn again for each ask, so that the focus moves even when the answer asked for is the active one already.
  const [, setNoteAsk] = useState(0)
  const focusNote = (id: number, at: 'start' | 'end' = 'end'): void => {
    pendingNote.current = { id, at }
    setActiveQuote(id)
    setNoteAsk((count) => count + 1)
  }
  useLayoutEffect(() => {
    const wanted = pendingNote.current
    if (!wanted) return
    if (!quotes.some((quote) => quote.id === wanted.id)) {
      pendingNote.current = null
      return
    }
    const field = noteFields.current.get(wanted.id)
    if (!field || field.disabled) return
    pendingNote.current = null
    field.focus()
    const at = wanted.at === 'start' ? 0 : field.value.length
    field.setSelectionRange(at, at)
    field.closest('[data-testid="chat-quote-pair"]')?.scrollIntoView?.({ block: 'nearest' })
  })
  // The conversation marks where the quotes came from, which does not change as their answers are written: it is
  // told only when the quotes themselves change, not at every key typed in an answer.
  const quotesKey = quotes.map((quote) => `${quote.id}:${quote.source?.messageId ?? ''}:${quote.source?.occurrence ?? ''}`).join(',')
  const quotesNow = useRef(quotes)
  quotesNow.current = quotes
  useEffect(() => { onQuotesChange?.(quotesNow.current) }, [quotesKey, onQuotesChange])
  const [draft, setDraft] = useState<ChatDraft>({ text: '', revision: 0, attachments: [] })
  const [loaded, setLoaded] = useState(!draftKey)
  const [adding, setAdding] = useState(false)
  const [dragging, setDragging] = useState(false)
  // Newest to oldest, with an identity that lets an edit cancel a pending history read.
  const recalled = useRef<{ messages: { id: string; text: string }[]; loading: boolean }>({ messages: [], loading: false })
  const resetHistory = (): void => { recalled.current = { messages: [], loading: false } }
  const inputRef = useRef<HTMLInputElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const toolbarBox = useMeasuredComposerSize(toolbarRef)
  const currentKey = useRef(draftKey)
  currentKey.current = draftKey
  const mutate = (request: ChatDraftRequest): Promise<ChatDraft> => {
    if (!draftMeta || !request.key.startsWith('draft:')) return window.api.chat.draft(request)
    return window.api.chat.draft({ ...request, folderId: draftMeta.folderId, ...(draftMeta.choice ? { choice: draftMeta.choice } : {}) })
  }
  // The page was given another folder, or the choices were changed: the draft follows, with nothing else changed.
  const writtenFor = useRef(JSON.stringify(draftMeta))
  useEffect(() => {
    const now = JSON.stringify(draftMeta)
    if (writtenFor.current === now) return
    writtenFor.current = now
    if (draftKey && draftMeta) void mutate({ key: draftKey, action: 'flush' }).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftMeta])
  const mac = useWorkspace((state) => state.platform?.platform === 'darwin')
  useEffect(() => {
    resetHistory()
    return resetHistory
  }, [draftKey, disabled])
  // Takes the draft as it was kept: the quotes it starts with become cards and the rest is the text. Gives how
  // much of the start was taken, which moves a place in the draft to the same place in the text.
  const applyDraft = (value: ChatDraft): number => {
    const { pairs: found, body } = leadingPairs(value.text)
    setDraft(value)
    setQuotes(asQuotes(found))
    setText(body)
    return value.text.length - body.length
  }
  useEffect(() => {
    setLoaded(!draftKey)
    setText('')
    setQuotes([])
    setDraft({ text: '', revision: 0, attachments: [] })
    setError(null)
    if (!draftKey) return
    void mutate({ key: draftKey, action: 'load' }).then((value) => {
      if (currentKey.current !== draftKey) return
      applyDraft(value)
      setLoaded(true)
    }).catch((reason) => setError(ipcErrorMessage(reason, 'Could not restore the draft.')))
  }, [draftKey])
  const addFiles = async (files: File[], notice?: string): Promise<void> => {
    if (!draftKey || disabled || !loaded || sending || adding) return
    setAdding(true)
    setError(null)
    const errors: string[] = notice ? [notice] : []
    for (const file of files) {
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error('File exceeds 20 MiB.')
        const value = await mutate({ key: draftKey, action: 'add', name: file.name || 'Clipboard image.png', mime: file.type || 'application/octet-stream', data: new Uint8Array(await file.arrayBuffer()) })
        if (currentKey.current === draftKey) setDraft(value)
      } catch (reason) { errors.push(`${file.name}: ${ipcErrorMessage(reason, 'Could not add file.')}`) }
    }
    setAdding(false)
    if (errors.length) setError(errors.join(' '))
  }
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // How a message reaches an agent that is working. It holds for the rest of the run and starts as steering again with the next.
  const [delivery, setDelivery] = useState<ChatDelivery>('steer')
  useEffect(() => { if (!running) setDelivery('steer') }, [running])
  const messageRef = useRef<ChatInputHandle>(null)
  // F9, from anywhere in the Inbox: the caret comes back where it was left.
  useEffect(() => onInboxComposerFocusRequest(() => messageRef.current?.focus()), [])
  // An Inbox terminal pane dropped on the box (Ctrl+Shift+drag): it goes into the text as a terminal the agent can read.
  const composerRef = useRef<HTMLDivElement>(null)
  const voice = preferences()
  useEffect(() => {
    const element = composerRef.current
    if (!element || !voice.enabled || disabled || sending || !loaded) return
    return registerComposer({
      element,
      insert: (text) => currentKey.current === draftKey && !!messageRef.current?.insertWord(text),
    })
  }, [voice.enabled, disabled, sending, loaded, draftKey])
  // A dictation into this box: a model that shows words while recording puts them in the box as they come;
  // otherwise a waveform floats above it.
  const voiceTarget = dictation((s) => s.target)
  const voicePhase = dictation((s) => s.phase)
  const voiceStreams = dictation((s) => s.streams)
  const voicePreview = dictation((s) => s.preview)
  const voiceActive = !!voiceTarget && voiceTarget.element === composerRef.current &&
    (voicePhase === 'opening' || voicePhase === 'recording' || voicePhase === 'transcribing')
  const voiceInline = voiceActive && voiceStreams === true
  const voiceCapsule = voiceActive && voiceStreams === false && voicePhase !== 'opening'
  // Send while dictating: the recording stops, its words go in the box, and the message goes out with them.
  // 'stopping' while the words are worked out; then the next render, which has them in `text`, sends.
  const [voiceSend, setVoiceSend] = useState<{ step: 'stopping' | 'ready'; background: boolean } | null>(null)
  // The agent reads a terminal through the MDE MCP; without it the reference is only words. Asked on each drop,
  // since the person may install it in between, and shown until no terminal is left in the message.
  const [mcpNotice, setMcpNotice] = useState<'missing' | 'outdated' | null>(null)
  const checkMdeMcp = async (): Promise<void> => {
    const place = scope.current
    if (!place) return
    const target = 'threadId' in place
      ? useWorkspace.getState().inboxThreads.find((thread) => thread.id === place.threadId)?.target
      : useInboxChat.getState().folders.find((folder) => folder.id === place.folderId)?.target
    if (!target) return
    try {
      const { state } = await window.api.mdeMcp.status(target.kind === 'wsl' ? { kind: 'wsl', distro: target.distro } : { kind: 'native' })
      setMcpNotice(state === 'installed' ? null : state)
    } catch {
      // OpenCode's configuration could not be read: nothing to say for sure.
    }
  }
  const dropReady = terminalDrops && !disabled && !sending && loaded
  const dropReadyRef = useRef(dropReady)
  dropReadyRef.current = dropReady
  useEffect(() => {
    const element = composerRef.current
    if (!element) return undefined
    const onDrop = (event: Event): void => {
      const detail = (event as CustomEvent<TerminalDropDetail>).detail
      if (!dropReadyRef.current) return
      void window.api.terminalReferences.create({ terminalId: detail.terminalId, title: detail.title }).then(
        (created) => {
          if (!messageRef.current?.insertWord(created.text, { x: detail.clientX, y: detail.clientY })) return
          setError(null)
          void checkMdeMcp()
        },
        (reason: unknown) => setError(ipcErrorMessage(reason, 'Could not put the terminal into the message.')),
      )
    }
    element.addEventListener(TERMINAL_DROP_EVENT, onDrop)
    return () => element.removeEventListener(TERMINAL_DROP_EVENT, onDrop)
  }, [])
  const appliedReload = useRef(0)
  useEffect(() => {
    // Once it is let go of the next one may start counting again.
    if (!draftReload) appliedReload.current = 0
    if (!draftKey || !draftReload || draftReload.id === appliedReload.current) return
    resetHistory()
    appliedReload.current = draftReload.id
    onDraftReloaded?.(draftReload.id)
    void mutate({ key: draftKey, action: 'load' }).then((value) => {
      if (currentKey.current !== draftKey) return
      const taken = applyDraft(value)
      // The added text is at the top; the caret goes to its end, ready for changes.
      setFocusAt(Math.max(0, Math.min(draftReload.caret - taken, value.text.length - taken)))
    }).catch((reason) => setError(ipcErrorMessage(reason, 'Could not restore the draft.')))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftReload, draftKey])
  // Asked for focus and a caret position. The box is switched off until the draft has loaded, and a
  // box that is off cannot take focus, so this waits for the render that switches it on.
  const [focusAt, setFocusAt] = useState<number | null>(null)
  useEffect(() => {
    if (focusAt === null || !loaded) return
    if (disabled || sending) return
    messageRef.current?.focus(focusAt)
    setFocusAt(null)
  }, [focusAt, loaded, disabled, sending, text])
  const ready = options?.status === 'ready'
  const canSend = ready && !disabled && !sendBlocked && !sending && !adding && loaded && (text.trim().length > 0 || draft.attachments.length > 0 || quotes.length > 0) && Boolean(agent) && Boolean(model)
  // Saving as a draft needs no agent or model, since nothing is started: only something to keep.
  // While recording, the words still to come count as something to send.
  const canSendDictation = ready && !disabled && !sendBlocked && !sending && !adding && loaded && Boolean(agent) && Boolean(model) &&
    voiceActive && voicePhase === 'recording' && !voiceSend
  const canSave = Boolean(onSaveDraft) && !disabled && !sending && !adding && loaded && (text.trim().length > 0 || draft.attachments.length > 0 || quotes.length > 0)

  // Completion: a `/word` at the very start of the message offers the commands that fit it, and a `$word`
  // at the caret the skills that fit it. Where the caret is only counts for the text it was measured in,
  // so text put there from outside (a loaded draft) never opens a list.
  const listId = useId()
  const skills = options?.status === 'ready' ? options.value.skills : NO_SKILLS
  const [cursor, setCursor] = useState<{ text: string; at: number } | null>(null)
  const [activeItem, setActiveItem] = useState(0)
  // The word of a list the user closed with Escape; it stays closed until that word is gone.
  const [dismissed, setDismissed] = useState<string | null>(null)
  const slashTrigger = useMemo(
    () => (commands.length > 0 && cursor?.text === text ? slashTriggerAt(text, cursor.at) : null),
    [commands, cursor, text],
  )
  // An `@word` at the caret lists the files and folders of the project that fit it. Which place that is comes
  // from the page; the answer is only kept for the place and the word it was asked for.
  const scopeKey = fileScope ? ('folderId' in fileScope ? `folder:${fileScope.folderId}` : `thread:${fileScope.threadId}`) : null
  const scope = useRef(fileScope)
  scope.current = fileScope
  const fileTrigger = useMemo(
    () => (!slashTrigger && scopeKey && cursor?.text === text ? fileTriggerAt(text, cursor.at) : null),
    [slashTrigger, scopeKey, cursor, text],
  )
  const [fileResults, setFileResults] = useState<{ scope: string; query: string; entries: ChatFileEntry[] } | null>(null)
  // The folder Tab last stepped into: Tab again before its list has come finishes it, as the list would.
  const enteredFolder = useRef<string | null>(null)
  const fileQuery = fileTrigger?.query ?? null
  useEffect(() => {
    if (fileQuery === null || !scopeKey) {
      setFileResults(null)
      return undefined
    }
    let current = true
    // The list stays as it was until the answer for the longer word arrives, so it does not blink while typing.
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.chat.files({ ...scope.current!, query: fileQuery }))
        .catch((): ChatFileEntry[] => [])
        .then((entries) => { if (current) setFileResults({ scope: scopeKey, query: fileQuery, entries }) })
    }, FILE_SEARCH_MS)
    return () => { current = false; window.clearTimeout(timer) }
  }, [fileQuery, scopeKey])
  const fileEntries = fileTrigger && fileResults?.scope === scopeKey ? fileResults.entries : NO_FILES
  // What the project is known to have of the paths the message writes: they are marked as files in the text, and
  // the sender attaches them. A path that is still being typed is not asked about.
  const [checked, setChecked] = useState<{ scope: string; paths: CheckedFiles }>({ scope: '', paths: NO_CHECKED })
  const known = checked.scope === scopeKey ? checked.paths : NO_CHECKED
  const remember = (found: ReadonlyMap<string, boolean>): void => {
    const at = Date.now()
    // What was found belongs to the place it was asked of; another place starts over.
    setChecked((current) => {
      const paths = new Map(current.scope === scopeKey ? current.paths : NO_CHECKED)
      for (const [path, exists] of found) paths.set(path, { exists, at })
      return { scope: scopeKey ?? '', paths }
    })
  }
  useEffect(() => {
    if (!scopeKey || !text.includes('@')) return undefined
    const caret = cursor?.text === text ? cursor.at : -1
    const now = Date.now()
    const unknown = [...new Set(fileMentionTokens(text)
      .filter((token) => !(caret >= token.start && caret <= token.end))
      .map((token) => token.path))]
      .filter((path) => {
        const entry = known.get(path)
        return !entry || (!entry.exists && now - entry.at > FILE_MISSING_RECHECK_MS)
      })
      .slice(0, 20)
    if (unknown.length === 0) return undefined
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.chat.checkFiles({ ...scope.current!, paths: unknown }))
        .catch((): ChatFileEntry[] => [])
        .then((found) => {
          const existing = new Set(found.map((entry) => entry.path))
          remember(new Map(unknown.map((path) => [path, existing.has(path)])))
        })
    }, FILE_CHECK_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, cursor, scopeKey, known])
  const mentionRanges = useCallback(
    (value: string) => fileMentionTokens(value)
      .filter((token) => known.get(token.path)?.exists)
      .map((token) => ({ from: token.start, to: token.end })),
    [known],
  )
  const trigger = useMemo(
    () => (!slashTrigger && !fileTrigger && skills.length > 0 && cursor?.text === text ? skillTriggerAt(text, cursor.at) : null),
    [slashTrigger, fileTrigger, skills, cursor, text],
  )
  const completionWord = slashTrigger ? 'command' : fileTrigger ? `file:${fileTrigger.start}` : trigger ? `skill:${trigger.start}` : null
  useEffect(() => { if (!completionWord) setDismissed(null) }, [completionWord])
  const commandMatches = useMemo(() => (slashTrigger ? filterCommands(commands, slashTrigger.query) : NO_COMMANDS), [commands, slashTrigger])
  const matches = useMemo(() => (trigger ? filterSkills(skills, trigger.query) : NO_SKILLS), [skills, trigger])
  const listLength = slashTrigger ? commandMatches.length : fileTrigger ? fileEntries.length : matches.length
  const pickerOpen = completionWord !== null && listLength > 0 && completionWord !== dismissed && !disabled && !sending && loaded
  const activeIndex = Math.min(activeItem, Math.max(listLength - 1, 0))
  // The suggested next message shows only in a box with nothing in it, and goes as soon as anything is typed.
  useEffect(() => {
    if (mcpNotice && terminalReferenceTokens(text).length === 0) setMcpNotice(null)
  }, [mcpNotice, text])
  const blank = loaded && text === '' && quotes.length === 0 && draft.attachments.length === 0
  const ghost = suggestion && blank && !disabled && !sending && !voiceActive ? suggestion : null
  const tint = options?.status === 'ready' ? agentTint(options.value.agents.find((item) => item.id === agent), agent) : undefined
  const takeSuggestion = (value: string): void => {
    resetHistory()
    pendingCaret.current = value.length
    setText(value)
    setCursor({ text: value, at: value.length })
    // A suggestion that ends in a $word or is one slash word is ready to send, without opening a list.
    setDismissed(completionKey(value, value.length, commands.length > 0, scopeKey !== null))
    persist(value)
  }
  // The message as a command, when it starts with the name of one.
  const invocation = useMemo(() => parseInvocation(commands, text), [commands, text])
  const commandToken = useCallback((value: string) => {
    const found = parseInvocation(commands, value)
    return found ? { from: 0, to: found.nameEnd } : null
  }, [commands])
  // The `$skill` names that go to OpenCode as skills: the ones the sender finds, with its rules. A command is not
  // sent as a message, so what follows its name invokes nothing and stays plain.
  const skillRanges = useCallback(
    (value: string) => (skills.length === 0 || parseInvocation(commands, value)
      ? []
      : skillMentions(value, skills.map((skill) => skill.id)).map((mention) => ({ from: mention.start, to: mention.end }))),
    [skills, commands],
  )
  const canRun = !disabled && !sendBlocked && !sending && !adding && loaded
  const missingArgument = Boolean(invocation?.command.argument?.required && !invocation.args)
  // Text after a command that takes none: Enter says so instead of running it.
  const strayArgument = Boolean(invocation && !invocation.command.argument && invocation.args)

  // How much of the message the attached quotes and their answers take (with the rule after them); the box takes the rest.
  const quotesLength = quotes.length ? joinPairs(pairsOf(quotes), ' ').length - 1 : 0

  // Keeps the text with the quotes attached to it, as the draft.
  const persist = (next: string, attached: readonly DraftQuote[] = quotes): void => {
    if (draftKey) {
      const kept = joinPairs(pairsOf(attached), next)
      // The main process would refuse it; the box says so when it is sent.
      if (kept.length > MESSAGE_TEXT_LIMIT) return
      void mutate({ key: draftKey, action: 'text', text: kept }).catch((reason) => setError(ipcErrorMessage(reason, 'Could not save the draft.')))
    }
  }
  // A quote is attached once the draft is in the box and no send is under way: a send empties the box when it
  // ends, and a quote attached before then would go with it.
  const boxReady = loaded && !sending && !disabled
  const waitingQuotes = useRef<{ text: string; source?: QuoteSource }[]>([])
  // Each new quote goes at the end, and the caret goes to the line for its answer; a quote attached already is not
  // attached again, and the caret goes to its answer instead.
  const attachQuotes = (selections: readonly { text: string; source?: QuoteSource }[]): void => {
    const next = [...quotes]
    let answer: number | null = null
    for (const selection of selections) {
      const tidy = tidySelection(selection.text)
      if (!tidy.trim()) continue
      const existing = next.find((quote) => quote.text === tidy)
      if (existing) {
        answer = existing.id
        continue
      }
      const quote: DraftQuote = { id: (quoteIds.current += 1), text: tidy, note: '', ...(selection.source ? { source: selection.source } : {}) }
      next.push(quote)
      answer = quote.id
    }
    if (next.length > quotes.length) {
      if (joinPairs(pairsOf(next), text).length > MESSAGE_TEXT_LIMIT) {
        setError('That is too much text to attach as a quote.')
        messageRef.current?.focus()
        return
      }
      setQuotes(next)
      persist(text, next)
    }
    if (answer !== null) focusNote(answer)
    else messageRef.current?.focus()
  }
  const changeNote = (id: number, note: string): void => {
    const next = quotes.map((quote) => (quote.id === id ? { ...quote, note } : quote))
    if (joinPairs(pairsOf(next), text).length > MESSAGE_TEXT_LIMIT) {
      setError(TOO_LONG)
      return
    }
    resetHistory()
    setQuotes(next)
    persist(text, next)
  }
  const moveQuote = (id: number, to: number): void => {
    const from = quotes.findIndex((quote) => quote.id === id)
    const place = Math.max(0, Math.min(to, quotes.length - 1))
    if (from < 0 || place === from) return
    const next = [...quotes]
    const [moved] = next.splice(from, 1)
    next.splice(place, 0, moved!)
    setQuotes(next)
    persist(text, next)
  }
  useImperativeHandle(ref, () => ({
    quote: (selection, source) => {
      if (disabled) return
      const item = { text: selection, ...(source ? { source } : {}) }
      if (boxReady) attachQuotes([item])
      else waitingQuotes.current.push(item)
    },
    isBlank: () => blank,
  }))
  useEffect(() => {
    if (!boxReady || waitingQuotes.current.length === 0) return
    attachQuotes(waitingQuotes.current.splice(0))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxReady])
  // Ctrl+C with nothing selected empties the box: the text, the quote cards and the attached files.
  const clearMessage = (): void => {
    resetHistory()
    pendingCaret.current = 0
    setQuotes([])
    setText('')
    setCursor({ text: '', at: 0 })
    persist('', [])
    const files = draft.attachments
    if (!draftKey || files.length === 0) return
    setDraft((current) => ({ ...current, attachments: [] }))
    void (async () => {
      let value: ChatDraft | undefined
      for (const file of files) value = await mutate({ key: draftKey, action: 'remove', attachmentId: file.id })
      if (value) setDraft(value)
    })().catch((reason) => setError(ipcErrorMessage(reason, 'Could not remove the attached files.')))
  }
  const removeQuote = (id: number): void => {
    const index = quotes.findIndex((quote) => quote.id === id)
    const next = quotes.filter((quote) => quote.id !== id)
    setQuotes(next)
    persist(text, next)
    // The caret was in this quote's answer: it goes to the answer before, or to the box.
    const wasIn = document.activeElement === noteFields.current.get(id)
    const before = next[Math.min(Math.max(index - 1, 0), next.length - 1)]
    if (wasIn && before) focusNote(before.id)
    else messageRef.current?.focus()
  }
  const clearQuotes = (): void => {
    setQuotes([])
    persist(text, [])
    messageRef.current?.focus()
  }
  // Where the caret goes once the chosen skill is in the box. This is a ref applied right after the
  // text lands, not the `focusAt` state above: that is cleared by a later render, and a key pressed
  // before then is drawn with the old value still set, which put the caret back where it had been.
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    const at = pendingCaret.current
    if (at === null) return
    pendingCaret.current = null
    messageRef.current?.focus(at)
  })
  const pickSkill = (skill: ChatSkill): void => {
    if (!trigger) return
    resetHistory()
    const next = applySkill(text, trigger, skill)
    pendingCaret.current = next.caret
    setText(next.text)
    persist(next.text)
    // A new object each time, so the box renders and puts the caret in place even when the text is unchanged.
    setCursor({ text: next.text, at: next.caret })
  }
  // Tab on a folder: the word becomes the folder, still open, and the list shows what is in it.
  const stepIntoFolder = (entry: ChatFileEntry): void => {
    if (!fileTrigger) return
    resetHistory()
    const next = enterFolder(text, fileTrigger, entry.path)
    enteredFolder.current = entry.path
    pendingCaret.current = next.caret
    setText(next.text)
    persist(next.text)
    setCursor({ text: next.text, at: next.caret })
    setActiveItem(0)
  }
  const pickFile = (entry: ChatFileEntry): void => {
    if (!fileTrigger) return
    resetHistory()
    const next = applyFile(text, fileTrigger, entry)
    pendingCaret.current = next.caret
    setText(next.text)
    persist(next.text)
    setCursor({ text: next.text, at: next.caret })
    // The file is known to be there, so it is marked at once and not after the check.
    remember(new Map([[entry.path, true]]))
  }
  const completeCommand = (command: SlashCommand): void => {
    if (!slashTrigger) return
    resetHistory()
    const next = applyCommand(text, slashTrigger, command)
    pendingCaret.current = next.caret
    setText(next.text)
    persist(next.text)
    setCursor({ text: next.text, at: next.caret })
  }
  // The box empties at once and the command works on its own: the person can go on typing while it does.
  // A command that fails gives the text back, with the reason under it.
  const runCommand = async ({ command, args }: SlashInvocation): Promise<void> => {
    if (!canRun) return
    if (command.argument?.required && !args) {
      setError(`Add ${command.argument.hint} after /${command.name}.`)
      return
    }
    if (!command.argument && args) {
      setError(`/${command.name} takes nothing after it.`)
      return
    }
    const attached = command.takesQuotes && args ? quotes : []
    const argument = attached.length ? joinPairs(pairsOf(attached), args) : args
    if (argument.length > MESSAGE_TEXT_LIMIT) {
      setError(TOO_LONG)
      return
    }
    resetHistory()
    setError(null)
    const written = text
    const kept = attached.length ? [] : quotes
    setText('')
    setCursor({ text: '', at: 0 })
    if (attached.length) setQuotes(kept)
    persist('', kept)
    try {
      await command.run(argument)
    } catch (reason) {
      setText(written)
      setCursor({ text: written, at: written.length })
      if (attached.length) setQuotes(attached)
      persist(written, quotes)
      setError(ipcErrorMessage(reason, `Could not run /${command.name}.`))
    } finally {
      setFocusAt(0)
    }
  }
  // Enter, a click and Tab on a row of the open list. A command that takes an argument is written into the
  // box to be finished; one that takes nothing runs, unless it is only being completed (Tab).
  const choose = (index: number, completeOnly = false): void => {
    if (!slashTrigger) {
      if (fileTrigger) {
        // Tab steps into a folder, like a shell; Tab on the folder itself (the first row once in it) and Enter finish.
        // Before the list for a folder just stepped into has come, Tab finishes that folder and Enter waits.
        if (fileResults?.query !== fileTrigger.query) {
          if (completeOnly && enteredFolder.current === fileTrigger.query) pickFile({ path: fileTrigger.query, directory: true })
          return
        }
        const entry = fileEntries[index]
        if (!entry) return
        if (completeOnly && entry.directory && entry.path !== fileTrigger.query) stepIntoFolder(entry)
        else pickFile(entry)
        return
      }
      const skill = matches[index]
      if (skill) pickSkill(skill)
      return
    }
    const command = commandMatches[index]
    if (!command) return
    if (command.argument || completeOnly) completeCommand(command)
    else void runCommand({ command, args: '', nameEnd: slashTrigger.end })
  }

  // A recalled message comes back as it was: its quotes are cards again, and the rest is the text.
  const recallText = (full: string): void => {
    const { pairs: found, body } = leadingPairs(full)
    const attached = asQuotes(found)
    pendingCaret.current = body.length
    setQuotes(attached)
    setText(body)
    setCursor({ text: body, at: body.length })
    // A recalled message that ends in a $word, or is one slash word, is ready to edit or send, without opening a list.
    setDismissed(completionKey(body, body.length, commands.length > 0, scopeKey !== null))
    persist(body, attached)
  }
  const recallMessage = (event: KeyboardEvent): void => {
    const history = recalled.current
    if (event.key === 'ArrowDown') {
      if (history.messages.length === 0 && !history.loading) return
      event.preventDefault()
      const messages = history.messages.slice(0, -1)
      recalled.current = { messages, loading: false }
      recallText(messages[messages.length - 1]?.text ?? '')
      return
    }
    if (!onPreviousMessage || (history.messages.length === 0 && (text !== '' || quotes.length > 0))) return
    event.preventDefault()
    if (history.loading) return
    history.loading = true
    void onPreviousMessage(history.messages[history.messages.length - 1]?.id).then((message) => {
      if (recalled.current !== history) return
      history.loading = false
      if (!message) return
      history.messages.push(message)
      recallText(message.text)
    }).catch((reason) => {
      if (recalled.current !== history) return
      history.loading = false
      setError(ipcErrorMessage(reason, 'Could not recall the message.'))
    })
  }

  const send = async (background = false): Promise<void> => {
    if (!canSend) return
    resetHistory()
    setSending(true)
    setError(null)
    try {
      const message = joinPairs(pairsOf(quotes), text)
      if (message.length > MESSAGE_TEXT_LIMIT) throw new Error(TOO_LONG)
      let value: ChatDraft | undefined
      if (draftKey) {
        value = await mutate({ key: draftKey, action: 'text', text: message })
      }
      const options = {
        ...(value ? { attachmentIds: value.attachments.map((file) => file.id), draftRevision: value.revision } : {}),
        ...(running ? { delivery } : {}),
        ...(background ? { background: true } : {}),
      }
      await onSend(message, Object.keys(options).length > 0 ? options : undefined)
      setText('')
      setQuotes([])
      setDraft({ text: '', revision: 0, attachments: [] })
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not send the message.'))
    } finally {
      setSending(false)
      setFocusAt(text.length)
    }
  }

  const sendDictation = async (background = false): Promise<void> => {
    if (!canSendDictation) return
    setVoiceSend({ step: 'stopping', background })
    const inserted = await stopDictation()
    setVoiceSend(inserted ? { step: 'ready', background } : null)
  }
  useEffect(() => {
    if (voiceSend?.step !== 'ready') return
    setVoiceSend(null)
    if (invocation && !voiceSend.background) void runCommand(invocation)
    else void send(voiceSend.background)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceSend])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    if (event.key === 'Tab' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !disabled && options?.status === 'ready') {
      const agents = orderAgents(options.value.agents)
      if (agents.length > 1) {
        event.preventDefault()
        const current = agents.findIndex((item) => item.id === agent)
        onAgentChange(agents[(current + 1) % agents.length]!.id)
        return
      }
    }
    if (onSaveDraft && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canSave) onSaveDraft()
      return
    }
    if (allowBackgroundSend && event.key === 'Enter' && (event.ctrlKey || (mac && event.metaKey)) && !event.shiftKey && !event.altKey) {
      event.preventDefault()
      void (voiceActive ? sendDictation(true) : send(true))
      return
    }
    // Plain Enter chooses from the open list instead of sending half a message.
    if (pickerOpen && completionWord) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveItem((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + listLength) % listLength)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
        event.preventDefault()
        choose(activeIndex, event.key === 'Tab')
        return
      }
      if (event.key === 'Escape') {
        // Closing the list is all Escape does here; it must not also close whatever else Escape closes.
        event.preventDefault()
        event.stopPropagation()
        setDismissed(completionWord)
        return
      }
    }
    if (event.key.toLowerCase() === 'c' && event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey &&
      !blank && loaded && !sending && !adding && !messageRef.current?.hasSelection()) {
      event.preventDefault()
      clearMessage()
      return
    }
    // The suggestion in the empty box: Tab or the right arrow takes it, Escape puts it away.
    if (ghost && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === 'Tab' || event.key === 'ArrowRight') {
        event.preventDefault()
        takeSuggestion(ghost)
        return
      }
      if (event.key === 'Escape' && onDismissSuggestion) {
        event.preventDefault()
        event.stopPropagation()
        onDismissSuggestion()
        return
      }
    }
    // With no list to close, Escape belongs to the page: it closes the side question shown above the box.
    if (event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && onEscape?.()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // Up from the very start of the box goes to the answer to the last quote.
    if (event.key === 'ArrowUp' && quotes.length > 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
      messageRef.current?.caret() === 0 && !messageRef.current.hasSelection()) {
      event.preventDefault()
      focusNote(quotes[quotes.length - 1]!.id)
      return
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      recallMessage(event)
      if (event.defaultPrevented) return
    }
    if ((event.key === 'Enter' && event.shiftKey) || (event.key.toLowerCase() === 'j' && event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey)) {
      event.preventDefault()
      messageRef.current?.insertNewline()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (voiceActive) void sendDictation()
      else if (invocation) void runCommand(invocation)
      else void send()
    }
  }

  // The keys in a quote's answer: Tab, Shift+Tab and the arrows at its ends go from one answer to the next and on
  // to the box; Backspace in an empty answer goes back to the one before; Alt+Up and Alt+Down move the quote;
  // Enter sends the message as from the box.
  const onNoteKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>, quote: DraftQuote): void => {
    if (event.nativeEvent.isComposing) return
    const field = event.currentTarget
    const index = quotes.findIndex((item) => item.id === quote.id)
    const previous = quotes[index - 1]
    const next = quotes[index + 1]
    const bare = !event.ctrlKey && !event.metaKey && !event.altKey
    const collapsed = field.selectionStart === field.selectionEnd
    if (event.key === 'Tab' && bare) {
      event.preventDefault()
      if (event.shiftKey) {
        if (previous) focusNote(previous.id)
      } else if (next) focusNote(next.id)
      else messageRef.current?.focus()
      return
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      moveQuote(quote.id, index + (event.key === 'ArrowUp' ? -1 : 1))
      return
    }
    if (bare && !event.shiftKey && collapsed) {
      if (event.key === 'ArrowUp' && field.selectionStart === 0 && previous) {
        event.preventDefault()
        focusNote(previous.id)
        return
      }
      if (event.key === 'ArrowDown' && field.selectionEnd === field.value.length) {
        event.preventDefault()
        if (next) focusNote(next.id, 'start')
        else messageRef.current?.focus(0)
        return
      }
      if (event.key === 'Backspace' && field.value === '' && previous) {
        event.preventDefault()
        focusNote(previous.id)
        return
      }
    }
    if (event.key === 'Escape' && bare && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      messageRef.current?.focus()
      return
    }
    if (onSaveDraft && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canSave) onSaveDraft()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      if (event.ctrlKey || event.metaKey) {
        if (allowBackgroundSend && (event.ctrlKey || mac)) {
          event.preventDefault()
          void send(true)
        }
        return
      }
      event.preventDefault()
      if (invocation) void runCommand(invocation)
      else void send()
    }
  }

  const items: CompletionItem[] = !pickerOpen ? NO_ITEMS
    : slashTrigger
      ? commandMatches.map((command) => ({
        key: command.name,
        label: `/${command.name}`,
        hint: command.argument ? (command.argument.required ? command.argument.hint : `[${command.argument.hint}]`) : undefined,
        description: command.description,
        icon: <SlashCommandIcon name={command.name} className="h-3.5 w-3.5" />,
        testId: `slash-option-${command.name}`,
      }))
      : fileTrigger
        ? fileEntries.map((entry) => {
          const { name, folder } = describeFile(entry.path)
          const self = entry.directory && entry.path === fileTrigger.query
          return {
            key: entry.path,
            label: name,
            hint: self ? 'this folder' : undefined,
            description: folder || undefined,
            icon: entry.directory ? <Folder aria-hidden className="h-3.5 w-3.5" /> : <FileIcon aria-hidden className="h-3.5 w-3.5" />,
            testId: `file-option-${entry.path}`,
          }
        })
      : matches.map((skill) => ({
        key: skill.id,
        label: `$${skill.id}`,
        description: skill.description,
        testId: `skill-option-${skill.id}`,
      }))

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={composerRef}
        data-testid="chat-composer"
        // Writing in the box, not in a quote's answer: no answer is being written, so a folded list folds them all.
        onFocus={(event) => { if (event.target instanceof Element && event.target.closest('[data-testid="chat-input"]')) setActiveQuote(null) }}
        {...(terminalDrops ? { [TERMINAL_DROP_ATTRIBUTE]: '' } : {})}
        onDragOver={(event) => { if (isFileDrop(event.dataTransfer)) { event.preventDefault(); setDragging(true) } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDropCapture={(event) => {
          if (!isFileDrop(event.dataTransfer)) return
          event.preventDefault()
          setDragging(false)
          if (!draftKey || sending || adding || !loaded) return
          const entry = readFileTreeDrop(event.dataTransfer)
          if (entry) {
            setAdding(true)
            void mutate({ key: draftKey, action: 'tree', ...entry }).then(setDraft).catch((reason) => setError(ipcErrorMessage(reason, 'Could not add file.'))).finally(() => setAdding(false))
          } else {
            const items = Array.from(event.dataTransfer.items)
            const files = items.length ? items.filter((item) => !item.webkitGetAsEntry?.()?.isDirectory).flatMap((item) => { const file = item.getAsFile(); return file ? [file] : [] }) : Array.from(event.dataTransfer.files)
            const notice = items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)
              ? 'Folders cannot be attached. Choose individual files.' : undefined
            if (files.length) void addFiles(files, notice)
            else if (notice) setError(notice)
          }
        }}
        style={{ ...(dragging ? { outline: '2px solid var(--color-accent)' } : {}), ...(tint ? { '--agent-tint': tint } as CSSProperties : {}) }}
        // An agent other than Build (Plan, mostly) wears its colour on the box's edge, so its mode shows before a word is sent.
        data-agent-tint={tint ? '' : undefined}
        data-chat-composer=""
        data-dictating={voiceInline ? '' : undefined}
        className={cn(
          'soft-card relative rounded-2xl border bg-elevated data-[terminal-drop-over]:outline data-[terminal-drop-over]:outline-2 data-[terminal-drop-over]:outline-accent',
          tint
            ? 'border-[color-mix(in_oklab,var(--agent-tint)_55%,transparent)] focus-within:border-[color-mix(in_oklab,var(--agent-tint)_85%,transparent)]'
            : 'focus-within:border-accent/60',
        )}
      >
        {voiceCapsule && (
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-3 flex justify-center">
            <VoiceCapsule />
          </div>
        )}
        {pickerOpen && (
          <CompletionPicker
            id={listId}
            label={slashTrigger ? 'Commands' : fileTrigger ? 'Files' : 'Skills'}
            testId={slashTrigger ? 'slash-picker' : fileTrigger ? 'file-picker' : 'skill-picker'}
            heading={slashTrigger ? 'Commands' : undefined}
            items={items}
            active={activeIndex}
            onActive={setActiveItem}
            onPick={(index) => choose(index)}
          />
        )}
        <input ref={inputRef} type="file" multiple hidden aria-label="Choose attachments" onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
        {draft.attachments.length > 0 && <div className="flex flex-wrap gap-2 px-4 pt-3" aria-label="Attachments">
          {draft.attachments.map((file) => <div key={file.id} className="relative flex max-w-48 items-center gap-2 rounded-lg border border-line p-2 text-xs" title={`${file.name} (${file.size.toLocaleString()} bytes)`}>
            {file.thumbnail ? <img src={file.thumbnail} alt={file.name} className="h-16 w-20 rounded object-contain" /> : <FileIcon className="h-5 w-5 shrink-0" />}
            <span className="truncate">{file.name}<span className="block text-fg-subtle">{Math.ceil(file.size / 1024)} KB</span></span>
            <button type="button" disabled={sending || adding} aria-label={`Remove ${file.name}`} onClick={() => { if (draftKey) void mutate({ key: draftKey, action: 'remove', attachmentId: file.id }).then(setDraft).catch((reason) => setError(ipcErrorMessage(reason, 'Could not remove file.'))) }}><X className="h-3.5 w-3.5" /></button>
          </div>)}
        </div>}
        {adding && <p role="status" className="px-4 pt-2 text-xs text-fg-muted">Adding attachments…</p>}
        {quotes.length > 0 && (
          <ChatQuotePairs
            quotes={quotes}
            active={activeQuote}
            disabled={sending}
            regionRef={quotesRegion}
            registerNote={registerNote}
            onNoteChange={changeNote}
            onNoteKeyDown={onNoteKeyDown}
            onFocusNote={setActiveQuote}
            onOpen={(id) => focusNote(id)}
            onRemove={removeQuote}
            onReveal={onRevealQuote}
            onMove={moveQuote}
            onClear={clearQuotes}
          />
        )}
        <ChatInput
          key={draftKey}
          ref={messageRef}
          autoFocus={autoFocus}
          value={text}
          disabled={disabled || sending || !loaded}
          // With quotes attached, the box is for what goes to the whole message; each quote has its own answer.
          placeholder={quotes.length > 0 ? 'Anything else to add…' : placeholder}
          suggestion={ghost}
          dictation={voiceInline ? voicePreview : null}
          onTakeSuggestion={() => {
            if (!ghost) return
            takeSuggestion(ghost)
            messageRef.current?.focus()
          }}
          onChange={(next, caret) => {
            resetHistory()
            setText(next)
            setCursor({ text: next, at: caret })
            setActiveItem(0)
            persist(next)
          }}
          // Moving the caret with the keys or the mouse changes which word it is in.
          onSelect={(next, caret) => setCursor({ text: next, at: caret })}
          commandToken={commandToken}
          mentionRanges={mentionRanges}
          skillRanges={skillRanges}
          controls={pickerOpen ? listId : undefined}
          activeDescendant={pickerOpen ? `${listId}-${activeIndex}` : undefined}
          onPaste={(event) => {
            const images = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
            if (images.length) { event.preventDefault(); void addFiles(images) }
          }}
          onKeyDown={onKeyDown}
          maxLength={MESSAGE_TEXT_LIMIT - quotesLength}
          onTooLong={() => setError(TOO_LONG)}
        />
        {/*
          Only what is touched while writing: what to attach and which model on the left, the agent and the way out
          on the right. What is good to know but not touched (permissions, MCP, context) is in the status line under
          the box. Every control reads the same width-based size, so a narrow box takes labels away in one fixed
          order (see lib/composer-size.ts).
        */}
        <ComposerSizeContext.Provider value={toolbarBox}>
          <div ref={toolbarRef} className="flex min-w-0 items-center gap-2 px-2 pb-2">
            <div className="flex min-w-0 flex-1 items-center gap-0.5">
              {voiceActive ? <VoiceStopPill /> : voice.enabled && <button type="button" aria-label="Dictate" title={'Dictate (Ctrl+Shift+' + voice.shortcut + ')'} className={iconButton} disabled={disabled || sending || !loaded} onMouseDown={(event) => event.preventDefault()} onClick={() => void toggle(composerRef.current)}><Mic className="size-4" /></button>}
              {draftKey && <button type="button" aria-label="Attach files" title="Attach files" disabled={disabled || sending || adding || !loaded} className={iconButton} onClick={() => inputRef.current?.click()}><Paperclip className="h-4 w-4" /></button>}
              {unavailable ? (
                <span data-testid="chat-composer-unavailable" className="flex min-w-0 items-center gap-2 px-2 text-[12.5px] text-fg-muted">
                  {unavailable.busy
                    ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent motion-safe:animate-spin" />
                    : <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-fg-subtle" />}
                  <span className="truncate">{unavailable.text}</span>
                </span>
              ) : options?.status === 'ready' ? (
                <>
                  <ModelPicker models={options.value.models} value={model} onChange={onModelChange} onMenuClosed={() => messageRef.current?.focus()} disabled={disabled} />
                </>
              ) : options?.status === 'error' ? (
                <span className="flex min-w-0 items-center gap-2 px-2 text-[12px] text-danger">
                  <span className="min-w-0 truncate" title={options.error}>{options.error}</span>
                  {onRetryOptions && (
                    <button type="button" className="shrink-0 text-accent hover:underline" onClick={onRetryOptions}>
                      Retry
                    </button>
                  )}
                </span>
              ) : (
                <span className="flex items-center gap-1.5 px-2 text-[12px] text-fg-subtle">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  Connecting to OpenCode…
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {options?.status === 'ready' && options.value.agents.length > 1 && (
                <AgentPicker agents={options.value.agents} value={agent} onChange={onAgentChange} disabled={disabled} />
              )}
              {onSaveDraft && (
                <button
                  type="button"
                  data-testid="chat-save-draft"
                  aria-label="Save as draft"
                  title={`Save as draft (${mac ? 'Cmd' : 'Ctrl'}+S)`}
                  disabled={!canSave}
                  onClick={onSaveDraft}
                  className={iconButton}
                >
                  <PenLine aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
              <span className="w-1.5" aria-hidden="true" />
              {running && onStop && !voiceActive && !voiceSend && !text.trim() && draft.attachments.length === 0 && quotes.length === 0 ? (
                <button
                  type="button"
                  aria-label="Stop"
                  title="Stop"
                  onClick={onStop}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-fg text-bg transition-opacity hover:opacity-90"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <ChatSendButton
                  running={running}
                  delivery={delivery}
                  onDeliveryChange={setDelivery}
                  disabled={voiceActive ? !canSendDictation : invocation ? !canRun || missingArgument || strayArgument : !canSend}
                  sending={sending || !!voiceSend}
                  backgroundShortcut={allowBackgroundSend ? `${mac ? 'Cmd' : 'Ctrl'}+Enter` : undefined}
                  scheduled={invocation ? undefined : scheduled}
                  command={invocation ? { name: invocation.command.name, icon: <SlashCommandIcon name={invocation.command.name} className="h-4 w-4" /> } : undefined}
                  onSend={() => void (voiceActive ? sendDictation() : invocation ? runCommand(invocation) : send())}
                  onMenuClosed={() => messageRef.current?.focus()}
                />
              )}
            </div>
          </div>
        </ComposerSizeContext.Provider>
      </div>
      {(status || context) && options?.status === 'ready' && (
        <ComposerSizeContext.Provider value={toolbarBox}>
          <ChipPlaceContext.Provider value="status">
            <div data-testid="chat-status-line" className="-mt-0.5 flex min-w-0 items-center gap-0.5 px-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">{status}</div>
              {context && <ContextMeter usage={context} running={running} compact={compact} />}
            </div>
          </ChipPlaceContext.Provider>
        </ComposerSizeContext.Provider>
      )}
      {footer}
      {mcpNotice && (
        <p role="status" data-testid="chat-terminal-mcp-notice" className="px-2 text-xs text-warn">
          {mcpNotice === 'missing'
            ? 'The agent cannot read this terminal: the MDE MCP is not installed for this thread’s OpenCode.'
            : 'The agent may not read this terminal: OpenCode’s MDE MCP entry starts another copy of MDE.'}
          <button type="button" data-testid="chat-terminal-mcp-settings" className="ml-2 text-accent hover:underline" onClick={() => useWorkspace.getState().openSettings('mcp')}>
            {mcpNotice === 'missing' ? 'Install it in Settings' : 'Update it in Settings'}
          </button>
        </p>
      )}
      {error && <p role="alert" className="px-2 text-xs text-danger">
        {error}
        {!loaded && draftKey && <button type="button" className="ml-2 text-accent hover:underline" onClick={() => {
          void mutate({ key: draftKey, action: 'load' }).then((value) => {
            applyDraft(value)
            setLoaded(true)
            setError(null)
          }).catch((reason) => setError(ipcErrorMessage(reason, 'Could not restore the draft.')))
        }}>Retry</button>}
      </p>}
    </div>
  )
})
