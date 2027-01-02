import { createContext, Fragment, memo, useContext, useMemo, useState, type ReactNode } from 'react'
import { BellRing, BookOpen, Check, ChevronRight, CornerDownRight, FoldVertical, GitFork, MessagesSquare, Target, Undo2, X } from 'lucide-react'
import type { ChatFileMention, ChatMessage, ChatModel } from '@shared/types'
import { ActivityGroup, NoteRow, ThoughtRow } from '@/components/inbox/ChatActivity'
import { ChatNotice } from '@/components/inbox/ChatNotice'
import { openThreadFromToast } from '@/lib/toasts'
import { ChatMarkdown } from '@/components/inbox/ChatMarkdown'
import { ChatQuoteCard } from '@/components/inbox/ChatQuoteCard'
import { SubagentGroup } from '@/components/inbox/ChatSubagents'
import { ToolCallView } from '@/components/inbox/ChatTools'
import { ActivityRow, CopyButton, flowAttrs, Surface, type FlowKind } from '@/components/inbox/chat-ui'
import { formatTokens, messageBlocks } from '@/lib/chat'
import type { RenderBlock } from '@/lib/chat-tools'
import { leadingPairs, splitQuotes } from '@/lib/chat-quote'
import { splitMentions, type MentionPart } from '@/lib/file-mentions'
import { PastedTextChip } from '@/components/inbox/PastedText'
import { pastedTexts, withoutPasteTags } from '@shared/pasted-text'
import { splitTerminalReferences, type TerminalReferenceToken } from '@shared/terminal-references'
import { TerminalReferenceChip } from '@/components/inbox/TerminalReferenceChip'
import { dayTimeLabel } from '@/lib/time-label'
import { cn } from '@/lib/utils'
import { ChatImagesContext, SentImages } from '@/components/inbox/ChatImages'
import { ChatFileSourceContext } from '@/components/inbox/mcp-context'
import { isImageAttachment } from '@/lib/chat-images'
import { formatFileSize } from '@/lib/file-viewer'

const NO_MENTIONS: readonly ChatFileMention[] = []

/** A file's extension for its chip, as "pdf"; a dot-file or one without has none. */
function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && name.length - dot <= 6 ? name.slice(dot + 1) : 'file'
}

/**
 * The text of a message with the files and folders it named marked, as they are in the box they were written in,
 * and the pastes in it and the terminals it points at shown as chips.
 */
export function MentionedText({ text, mentions = NO_MENTIONS }: { text: string; mentions?: readonly ChatFileMention[] }): JSX.Element {
  const pastes = useMemo(() => pastedTexts(text), [text])
  if (pastes.length === 0) return <WrittenText text={text} mentions={mentions} />
  return (
    <>
      {pastes.map((paste, index) => (
        <Fragment key={index}>
          <WrittenText text={text.slice(pastes[index - 1]?.end ?? 0, paste.start)} mentions={mentions} />
          <PastedTextChip content={paste.content} />
        </Fragment>
      ))}
      <WrittenText text={text.slice(pastes[pastes.length - 1]!.end)} mentions={mentions} />
    </>
  )
}

/** What the person wrote themselves, between the pastes. */
function WrittenText({ text, mentions }: { text: string; mentions: readonly ChatFileMention[] }): JSX.Element {
  const parts = useMemo(() => splitTerminalReferences(text).flatMap((piece): (MentionPart & { terminal?: TerminalReferenceToken })[] => piece.reference
    ? [{ text: piece.text, terminal: piece.reference }]
    : splitMentions(piece.text, mentions)), [text, mentions])
  return (
    <>
      {parts.map((part, index) => part.terminal
        ? <TerminalReferenceChip key={index} reference={part.terminal} text={part.text} />
        : part.mention
          ? <span key={index} data-testid="chat-file-mention" title={part.mention.path} className="rounded bg-accent/15 text-accent">{part.text}</span>
          : part.text)}
    </>
  )
}

/**
 * Scrolls the conversation to where a quote of a sent message was taken from: the last place before that message
 * where its text is drawn (`has` tells whether there is one). Given by the conversation; without it a quote offers no
 * way there.
 */
export const QuoteRevealContext = createContext<{ show: (text: string, before: string) => void; has: (text: string, before: string) => boolean } | null>(null)

/**
 * A quote of a sent message, with the answer to it (`children`). The message does not say where it was taken from, which can be a side chat or the
 * terminal, so it is looked for when the pointer reaches the card, and the arrow to it is left out when it is not there.
 */
function SentPair({ text, index, messageId, children }: { text: string; index: number; messageId?: string; children: ReactNode }): JSX.Element {
  const reveal = useContext(QuoteRevealContext)
  const [missing, setMissing] = useState(false)
  return (
    <div data-testid="chat-sent-pair" className="mb-2.5 last:mb-0" onPointerEnter={() => { if (reveal && messageId) setMissing(!reveal.has(text, messageId)) }}>
      <ChatQuoteCard text={text} index={index} onReveal={reveal && messageId && !missing ? () => reveal.show(text, messageId) : undefined} />
      {children}
    </div>
  )
}

/**
 * A message that starts with quotes, as the message box wrote it: each quote, numbered, with the answer written to
 * it under it, then what was written to the whole message, after a line.
 */
function QuotePairsText({ pairs, body, messageId, mentions }: {
  pairs: readonly { quote: string; note: string }[]
  body: string
  messageId?: string
  mentions: readonly ChatFileMention[]
}): JSX.Element {
  return (
    <div data-chat-searchable data-testid="chat-quote-pairs-sent">
      {pairs.map((pair, index) => (
        <SentPair key={index} text={pair.quote} index={index} messageId={messageId}>
          {pair.note && (
            <div className="flex gap-2 pl-2 pt-0.5" data-testid="chat-sent-note">
              <CornerDownRight aria-hidden className="mt-[6px] h-3.5 w-4 shrink-0 text-fg-subtle" />
              <span className="block min-w-0"><MentionedText text={pair.note} mentions={mentions} /></span>
            </div>
          )}
        </SentPair>
      ))}
      {body && (
        <div data-testid="chat-sent-body" className="mt-2.5 border-t border-[color-mix(in_oklab,var(--color-fg)_10%,transparent)] pt-2">
          <MentionedText text={body} mentions={mentions} />
        </div>
      )}
    </div>
  )
}

/** What the person wrote, with the quotes in it set apart from the rest of the text. */
function BubbleText({ text, mentions = NO_MENTIONS, messageId }: { text: string; mentions?: readonly ChatFileMention[]; messageId?: string }): JSX.Element {
  const paired = useMemo(() => leadingPairs(text), [text])
  const segments = useMemo(() => splitQuotes(text), [text])
  if (paired.pairs.length > 0) return <QuotePairsText pairs={paired.pairs} body={paired.body} messageId={messageId} mentions={mentions} />
  const [only] = segments
  // Without a quote, or with only an empty one, the text is shown as it is.
  // What the person wrote is what the search looks through; the files and skills around it are not text of theirs.
  if (segments.length === 0 || (segments.length === 1 && only?.kind === 'text')) return <div data-chat-searchable><MentionedText text={text} mentions={mentions} /></div>
  return (
    <div data-chat-searchable>
      {segments.map((segment, index) =>
        segment.kind === 'quote'
          ? <ChatQuoteCard key={index} text={segment.text} />
          : <span key={index} className="block"><MentionedText text={segment.text} mentions={mentions} /></span>,
      )}
    </div>
  )
}

/**
 * The bubble of one of the user's messages: its text, files and skills. `pending` draws it as a message
 * the agent has not taken up yet, with a dashed outline; the size is the same, so that it does not
 * move when the real message takes its place.
 */
export function UserBubble({ message, pending = false }: { message: Extract<ChatMessage, { kind: 'user' }>; pending?: boolean }): JSX.Element | null {
  // A sent picture is shown above the bubble (`SentImages`); one still held for the agent stays inside it, small.
  const files = (message.attachments ?? []).filter((file) => pending || !isImageAttachment(file) || !file.thumbnail)
  if (!pending && files.length === 0 && !message.skills?.length && !message.text.trim()) return null
  return (
    <div
      className={cn(
        'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border px-3.5 py-2 text-[14px] leading-[1.65]',
        pending ? 'border-dashed border-line-strong bg-active/40 text-fg-muted' : 'border-transparent bg-[var(--chat-bubble)] text-fg',
      )}
    >
      {files.length ? <div className="flex flex-wrap justify-end gap-1.5 pb-2" aria-label="Files">{files.map((file) => file.thumbnail
        ? <img key={file.id} src={file.thumbnail} alt={file.name} title={file.name} className="h-14 max-w-24 rounded-lg border border-line object-cover" />
        : <span key={file.id} data-testid="chat-sent-file" className="flex max-w-56 items-center gap-2 rounded-lg border border-line-strong bg-bg/40 py-1 pl-1.5 pr-2.5 text-xs" title={`${file.name} (${file.size.toLocaleString()} bytes)`}>
          <span className="grid h-7 w-6 shrink-0 place-items-center rounded bg-hover font-mono text-[8.5px] uppercase text-fg-muted">{fileExtension(file.name)}</span>
          <span className="min-w-0"><span className="block truncate">{file.name}</span><span className="text-[11px] text-fg-subtle">{formatFileSize(file.size)}</span></span>
        </span>)}</div> : null}
      {message.skills?.length ? <div className="flex flex-wrap gap-1.5 pb-2" aria-label="Skills used">
        {message.skills.map((skill) => <span key={skill.id} data-testid={`chat-skill-${skill.id}`} title={`$${skill.id}`} className="inline-flex max-w-full items-center gap-1 rounded-full border border-line-strong px-2 py-0.5 text-xs text-fg-muted">
          <BookOpen aria-hidden className="h-3 w-3 shrink-0 text-accent" />
          <span className="truncate">{skill.name}</span>
        </span>)}
      </div> : null}
      <BubbleText text={message.text} mentions={message.mentions} messageId={message.id} />
    </div>
  )
}

/**
 * When one of the user's messages was sent, and a button that copies it: a quiet line under the bubble that shows
 * while the message is hovered or has focus. It hangs in the room under the message, so showing it moves nothing.
 * `now` is when the line was last shown, so that "today" stays true on a thread left open overnight.
 */
function UserMessageFooter({ message, now }: { message: Extract<ChatMessage, { kind: 'user' }>; now: number }): JSX.Element {
  return (
    <div
      data-testid={`chat-sent-footer-${message.id}`}
      className="absolute right-0 top-full mt-1 flex items-center gap-1 text-[11px] text-fg-subtle opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
    >
      {message.time > 0 && (
        <time
          data-testid={`chat-sent-time-${message.id}`}
          dateTime={new Date(message.time).toISOString()}
          title={new Date(message.time).toLocaleString()}
          className="select-none tabular-nums"
        >
          {dayTimeLabel(message.time, now)}
        </time>
      )}
      <CopyButton text={withoutPasteTags(message.text)} label="Copy message" />
    </div>
  )
}

/** The small buttons beside one of the user's messages, which show while the message is hovered or has focus. */
const MESSAGE_ACTION =
  'mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle opacity-0 transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100'

/** One message of the conversation. */
export const ChatMessageView = memo(function ChatMessageView({
  message,
  directory,
  models,
  onRevert,
  onFork,
  working = true,
  plan,
}: {
  message: ChatMessage
  directory: string
  models?: readonly ChatModel[]
  /** The agent is at work on this message; false for one the agent left unfinished. */
  working?: boolean
  /** What to draw of an agent's step instead of laying it out alone: the grouped layout, which reaches across steps, or what a shut turn keeps. */
  plan?: readonly RenderBlock[]
  /** Offered on the user's own messages: asks to revert the conversation to just before this one. */
  onRevert?: (message: Extract<ChatMessage, { kind: 'user' }>) => void
  /** Offered on the user's own messages: starts a new thread from just before this message. */
  onFork?: (message: Extract<ChatMessage, { kind: 'user' }>) => void
}): JSX.Element | null {
  const [now, setNow] = useState(Date.now)
  if (message.kind === 'user') {
    return (
      // The line under the bubble sits outside the message's own element, so that it is no part of what is
      // quoted, found or copied of the message.
      <div className="group relative" onPointerEnter={() => setNow(Date.now())} onFocus={() => setNow(Date.now())} {...flowAttrs('user')}>
        <div className="mb-1.5 flex justify-end empty:hidden"><SentImages message={message} /></div>
        <div className="flex items-start justify-end gap-1.5" data-testid={`chat-message-${message.id}`} data-chat-message={message.id}>
          {onFork && (
            <button
              type="button"
              aria-label="Fork from before this message"
              title="Fork from here"
              data-testid={`chat-fork-from-${message.id}`}
              onClick={() => onFork(message)}
              className={MESSAGE_ACTION}
            >
              <GitFork aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
          {onRevert && (
            <button
              type="button"
              aria-label="Revert to before this message"
              title="Revert to here"
              data-testid={`chat-revert-to-${message.id}`}
              onClick={() => onRevert(message)}
              className={MESSAGE_ACTION}
            >
              <Undo2 aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
          <UserBubble message={message} />
        </div>
        <UserMessageFooter message={message} now={now} />
      </div>
    )
  }
  if (message.kind === 'note' && message.compaction?.status === 'running') {
    return (
      <div role="status" data-testid={`chat-message-${message.id}`} data-chat-message={message.id} data-compaction="running" {...flowAttrs('step', 'step', true)}>
        <ActivityRow icon={FoldVertical} status="running" verb={message.text} shimmer />
      </div>
    )
  }
  if (message.kind === 'note' && message.compaction?.status === 'completed' && message.detail) {
    return <CompactionDivider message={message} detail={message.detail} />
  }
  if (message.kind === 'note' && message.thread) {
    const { kind, threadId, wakes } = message.thread
    // What starts a turn stands where the person's message would. A message is shown whole: another agent wrote it.
    return (
      <div data-testid={`chat-message-${message.id}`} data-chat-message={message.id} data-thread-note={kind} className={wakes ? 'pt-4' : undefined} {...flowAttrs('step', 'step', true)}>
        <ActivityRow
          icon={kind === 'message' ? MessagesSquare : kind === 'stop' ? BellRing : message.text.startsWith('You did not') ? X : Check}
          iconClassName={wakes ? 'text-accent' : undefined}
          verb={message.text}
          {...(message.detail ? {
            defaultOpen: true,
            detail: (
              <Surface>
                <div className="chat-selectable max-h-60 overflow-y-auto px-2.5 py-2" data-testid="chat-thread-message">
                  {/* Files and pictures it names are in the other thread's folder, so none is looked up in this one's. */}
                  <ChatFileSourceContext.Provider value={null}>
                    <ChatImagesContext.Provider value={null}>
                      <ChatMarkdown text={message.detail} variant="reasoning" label={message.text} />
                    </ChatImagesContext.Provider>
                  </ChatFileSourceContext.Provider>
                </div>
                <button type="button" className="px-2.5 pb-2 text-[12px] text-accent hover:underline" data-testid="chat-thread-open" onClick={() => openThreadFromToast(threadId)}>Open that thread</button>
              </Surface>
            ),
          } : { onActivate: () => openThreadFromToast(threadId) })}
        />
      </div>
    )
  }
  if (message.kind === 'note' && message.goal) {
    // What the goal wrote into the conversation: the objective when it was set or resumed, and what the reviewer found
    // missing each time it sent the agent back to work. Prose, not code.
    return (
      <div data-testid={`chat-message-${message.id}`} data-chat-message={message.id} data-goal-note={message.goal} {...flowAttrs('step', 'step', true)}>
        <ActivityRow
          icon={Target}
          iconClassName="text-accent"
          verb={message.text}
          detail={message.detail ? (
            <Surface>
              <p className="chat-selectable max-h-60 overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[12.5px] leading-5 text-fg-muted" data-testid="chat-goal-note-detail">
                {message.detail}
              </p>
            </Surface>
          ) : undefined}
        />
      </div>
    )
  }
  if (message.kind === 'note') {
    if (plan?.length === 0) return null
    return (
      <div data-testid={`chat-message-${message.id}`} data-chat-message={message.id} {...flowAttrs('step', 'step', true)}>
        {plan ? plan.map((block) => block.kind === 'activity'
          ? <ActivityGroup key={`activity-${block.index}`} items={block.items} directory={directory} live={block.live ?? false} />
          : null) : message.runFailure || message.runStopped ? (
          <ChatNotice
            testId={`chat-note-${message.id}`}
            tone={message.runStopped ? 'quiet' : message.tone === 'warn' ? 'warn' : 'error'}
            text={message.text}
            detail={message.detail}
            providerError={message.providerError}
            source={message.runStopped ? 'MDE' : 'OpenCode'}
            time={message.time}
          />
        ) : <NoteRow message={message} />}
      </div>
    )
  }

  return <AssistantMessage message={message} directory={directory} models={models} working={working} plan={plan} />
})

/** A finished compaction: a rule across the conversation where it happened, which opens onto the summary the agent now remembers. */
function CompactionDivider({ message, detail }: { message: Extract<ChatMessage, { kind: 'note' }>; detail: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const summaryTokens = message.compaction?.status === 'completed' ? message.compaction.summaryTokens : undefined
  return (
    <div data-testid={`chat-message-${message.id}`} data-chat-message={message.id} data-compaction="completed">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/row flex w-full min-w-0 items-center gap-3 rounded-md px-1.5 py-1 text-[11.5px] text-fg-subtle transition-colors hover:text-fg-muted focus-visible:text-fg-muted focus-visible:outline-none"
      >
        <span aria-hidden className="h-px min-w-4 flex-1 bg-gradient-to-r from-transparent to-line-strong" />
        <FoldVertical aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          {message.text}
          {summaryTokens ? <span> · summary of about {formatTokens(summaryTokens)} tokens</span> : null}
        </span>
        <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-150', open && 'rotate-90')} />
        <span aria-hidden className="h-px min-w-4 flex-1 bg-gradient-to-l from-transparent to-line-strong" />
      </button>
      {open && (
        <Surface className="mt-1.5">
          {/* The summary is what the agent now remembers of the conversation; it is Markdown, so it is shown as such. */}
          <div className="max-h-96 min-w-0 overflow-auto px-3 py-2 text-[13px]" data-testid="chat-compaction-summary">
            <ChatMarkdown text={detail} label="Summary of the conversation" />
          </div>
        </Surface>
      )}
    </div>
  )
}

/** What the agent did and said in one step: its text, thoughts and tool calls, in the order it did them. */
function AssistantMessage({
  message,
  directory,
  models,
  working,
  plan,
}: {
  message: Extract<ChatMessage, { kind: 'assistant' }>
  directory: string
  models?: readonly ChatModel[]
  working: boolean
  plan?: readonly RenderBlock[]
}): JSX.Element | null {
  // The step is live while it is being written and the agent is at work; one that was left unfinished is not.
  const live = !message.completed && working
  const lastIndex = message.parts.length - 1
  const blocks = useMemo(() => plan ?? messageBlocks(message.parts), [plan, message.parts])
  // Words or a thought with nothing in them draw nothing, and take no room in the flow either.
  const drawn = useMemo(
    () => blocks.filter((block) => block.kind !== 'part' || block.part.kind === 'tool' || block.part.text.trim()),
    [blocks],
  )
  // In the grouped layout the activity of a step may be drawn with an earlier one; a step left with nothing draws nothing.
  if (plan && drawn.length === 0 && !message.error) return null
  const kinds = drawn.map(blockFlow)
  return (
    <div
      className="chat-flow min-w-0"
      data-testid={`chat-message-${message.id}`}
      data-chat-message={message.id}
      {...flowAttrs(kinds[0] ?? 'step', message.error ? 'step' : kinds[kinds.length - 1] ?? 'text')}
    >
      {drawn.map((block, position) => {
        const tail = position === drawn.length - 1
        const kind = kinds[position]!
        const key = block.kind === 'part' && block.part.kind === 'tool' ? block.part.id : `${block.kind}-${block.index}`
        let body: JSX.Element
        if (block.kind === 'subagents') body = <SubagentGroup parts={block.parts} models={models} />
        else if (block.kind === 'activity') {
          body = <ActivityGroup items={block.items} directory={directory} live={block.live ?? (live && tail)} />
        } else {
          const { part, index } = block
          if (part.kind === 'text') body = <ChatMarkdown text={part.text} truncated={part.truncated} />
          else if (part.kind === 'reasoning') body = <ThoughtRow text={part.text} truncated={part.truncated} live={live && index === lastIndex} />
          else body = <ToolCallView part={part} directory={directory} />
        }
        return <div key={key} className="min-w-0" {...flowAttrs(kind, kind, kind === 'step')}>{body}</div>
      })}
      {message.error && (
        // A row like the others: its icon lines up with the words, as the turn's own notes do.
        <div className="min-w-0" {...flowAttrs('step', 'step', true)}>
          <ChatNotice
            testId={`chat-error-${message.id}`}
            tone={message.errorTone ?? 'error'}
            text={message.error}
            providerError={message.providerError}
            provider={models?.find((model) => model.providerId === message.model.providerId)?.providerName ?? message.model.providerId}
            model={message.model.id}
            source="OpenCode"
            time={message.completedAt ?? message.time}
          />
        </div>
      )}
    </div>
  )
}

/** Words are text in the flow of the conversation; everything else the agent did is a step. */
function blockFlow(block: RenderBlock): FlowKind {
  return block.kind === 'part' && block.part.kind === 'text' ? 'text' : 'step'
}
