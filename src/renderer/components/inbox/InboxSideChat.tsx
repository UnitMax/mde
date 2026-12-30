import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowUp, Check, ChevronDown, Copy, CornerUpLeft, Ellipsis, FileText, GitFork, LoaderCircle, Mic, Plus, RefreshCw, Square, Trash2 } from 'lucide-react'
import type { ChatSideTurn, InboxThread } from '@shared/types'
import { ChatFileSourceContext } from '@/components/inbox/mcp-context'
import { ChatInput, type ChatInputHandle } from '@/components/inbox/ChatInput'
import { ChatMarkdown } from '@/components/inbox/ChatMarkdown'
import { MentionedText } from '@/components/inbox/ChatMessageView'
import { ChatQuoteCard } from '@/components/inbox/ChatQuoteCard'
import { CompletionPicker } from '@/components/inbox/CompletionPicker'
import { fileCompletion } from '@/components/inbox/file-completion'
import { SlashCommandIcon } from '@/components/inbox/SlashCommandIcon'
import { useFileMentions } from '@/components/inbox/use-file-mentions'
import { useThreadFileSource } from '@/components/inbox/use-thread-file-source'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SIDEBAR_TITLE_ROW, SIDEBAR_TITLE_TEXT } from '@/components/ui/sidebar-title'
import { applyFile, enterFolder } from '@/lib/file-mentions'
import { requestInboxComposerFocus } from '@/lib/inbox-composer-focus'
import { sendTextToThread } from '@/lib/inbox-thread-input'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { MESSAGE_TEXT_LIMIT } from '@/lib/chat-quote'
import { movedOn, sideChatList, sideChatMarkdown, sideQuestion, type SideChat } from '@/lib/side-chats'
import { dayTimeLabel } from '@/lib/time-label'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { isShortcut, useShortcutLabel } from '@/store/shortcuts'
import { hideSideChats, useSideChats, type SideQuote } from '@/store/side-chats'
import { useDictation } from '@/voice/use-dictation'
import { VoiceCapsule, VoiceStopPill } from '@/voice/VoiceUi'

/** How long a Copy button says it has copied. */
const COPIED_MS = 1500
/** Room kept in a question for the quotes that go with it. */
const QUESTION_LIMIT = MESSAGE_TEXT_LIMIT / 2
const NO_TURNS: ChatSideTurn[] = []
const NO_ASKING = {}
const NO_QUOTES: SideQuote[] = []
/** What a new side chat offers to ask. */
const STARTERS = ['What has changed so far?', 'What is still left to do?', 'Explain the last step simply.']

const ICON_BUTTON = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-hover data-[state=open]:text-fg'
const ACTION = 'flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-fg-subtle transition-colors hover:bg-hover hover:text-fg'

/** A click on a button must not take the caret out of the box. */
const keepFocus = (event: { preventDefault: () => void }): void => event.preventDefault()

/**
 * The side chats of a thread (`/btw`), beside its conversation: questions about it that are no part of it, each side
 * chat with a box of its own to go on in. The name at the top chooses among them. The answers come from the
 * conversation as it stands at each question, while the agent works on.
 */
export function InboxSideChat({ thread }: { thread: InboxThread }): JSX.Element {
  const state = useSideChats((store) => store.threads[thread.id])
  const turns = state?.turns ?? NO_TURNS
  const asking = state?.asking ?? NO_ASKING
  const open = state?.open ?? null
  const chats = useMemo(() => sideChatList(turns, asking), [turns, asking])
  const chat = chats.find((item) => item.id === open) ?? null
  const unseen = state?.unseen
  const readOnly = thread.worktreeRemovedAt !== undefined
  const forkThread = useInboxChat((store) => store.forkThread)
  const files = useThreadFileSource(thread)
  const [forking, setForking] = useState(false)
  const [deleting, setDeleting] = useState<SideChat | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [open])

  useEffect(() => { void useSideChats.getState().load(thread.id) }, [thread.id])
  // Opened from the activity bar there is none chosen yet: the last one used, once they are read.
  useEffect(() => {
    if (open !== null) return undefined
    let current = true
    void useSideChats.getState().load(thread.id).then(() => { if (current) useSideChats.getState().show(thread.id, undefined, false) })
    return () => { current = false }
  }, [open, thread.id])
  useEffect(() => { if (open && unseen?.includes(open)) useSideChats.getState().seen(thread.id) }, [open, unseen, thread.id])

  const close = (): void => {
    hideSideChats()
    requestInboxComposerFocus()
  }
  const copy = (text: string): void => {
    window.api.clipboard.writeText(text).then(() => setError(null), (reason: unknown) => setError(ipcErrorMessage(reason, 'Could not copy.')))
  }
  const continueAsThread = async (id: string): Promise<void> => {
    setForking(true)
    setError(null)
    try {
      await forkThread(thread.id, undefined, { focus: true, sideChatId: id })
      hideSideChats()
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not continue the side chat as a thread.'))
    } finally {
      setForking(false)
    }
  }

  return (
    <aside
      data-testid="inbox-side-panel"
      aria-label="Side chats"
      className="flex h-full min-h-0 w-full min-w-0 flex-col border-l border-line bg-bg"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <div className={SIDEBAR_TITLE_ROW}>
        <h2 className={SIDEBAR_TITLE_TEXT}>Side chats</h2>
        {!readOnly && chat && (
          <button type="button" data-testid="side-chat-new" aria-label="New side chat" title="New side chat" onClick={() => useSideChats.getState().start(thread.id)} className={ICON_BUTTON}>
            <Plus aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>
      {/* Below the row above, which the window's own buttons leave little of: here the name has the whole width. */}
      {chats.length > 0 && (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line pl-2.5 pr-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" data-testid="side-chat-title" title="All side chats of this thread" className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] font-semibold text-fg transition-colors hover:bg-hover data-[state=open]:bg-hover">
                <span className="min-w-0 truncate">{chat?.title ?? 'New side chat'}</span>
                <ChevronDown aria-hidden className="h-3 w-3 shrink-0 text-fg-subtle" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
              {[...chats].reverse().map((item) => (
                <DropdownMenuItem key={item.id} data-testid="side-chat-option" onSelect={() => useSideChats.getState().show(thread.id, item.id)}>
                  <SlashCommandIcon name="btw" className={cn(unseen?.includes(item.id) && 'text-accent')} />
                  <span className={cn('min-w-0 flex-1 truncate', item.id === open && 'font-semibold')}>{item.title}</span>
                  {item.ask?.error === null
                    ? <LoaderCircle aria-label="Answering" className="animate-spin text-accent motion-reduce:animate-none" />
                    : <span className="shrink-0 text-[11.5px] tabular-nums text-fg-subtle">{item.turns.length === 1 ? '1 question' : `${item.turns.length} questions`}</span>}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={readOnly} onSelect={() => useSideChats.getState().start(thread.id)}>
                <Plus aria-hidden />
                New side chat
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="flex-1" />
          {chat && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" data-testid="side-chat-more" aria-label="More" title="More" className={ICON_BUTTON}>
                  <Ellipsis aria-hidden className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem tall data-testid="side-chat-fork" disabled={readOnly || forking || chat.turns.length === 0} onSelect={() => void continueAsThread(chat.id)}>
                  <GitFork aria-hidden className="mt-0.5" />
                  <span className="min-w-0 flex-1">
                    <span className="block">Continue as thread</span>
                    <span className="block text-[11px] leading-snug text-fg-muted">A fork that knows this side chat and can use tools</span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="side-chat-copy-all" disabled={chat.turns.length === 0} onSelect={() => copy(sideChatMarkdown(chat))}>
                  <FileText aria-hidden />
                  Copy side chat as Markdown
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem destructive data-testid="side-chat-delete" onSelect={() => setDeleting(chat)}>
                  <Trash2 aria-hidden />
                  Delete side chat…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}

      <div role="tabpanel" id="inbox-side-panel" aria-labelledby="inbox-side-tab" className="flex min-h-0 flex-1 flex-col">
        <ChatFileSourceContext.Provider value={files}>
          {chat
            ? <Turns key={chat.id} thread={thread} chat={chat} readOnly={readOnly} onCopy={copy} />
            : <Blank readOnly={readOnly} onAsk={(question) => { if (open) void useSideChats.getState().ask(thread.id, open, question) }} />}
        </ChatFileSourceContext.Provider>
        {forking && (
          <p role="status" className="flex items-center gap-1.5 px-4 pb-2 text-xs text-fg-muted">
            <LoaderCircle aria-hidden className="h-3 w-3 animate-spin text-accent motion-reduce:animate-none" />
            Making the thread…
          </p>
        )}
        {error && <p role="alert" data-testid="side-chat-error" className="px-4 pb-2 text-xs text-danger">{error}</p>}
        {open && !readOnly && <SideBox key={open} threadId={thread.id} chatId={open} chat={chat} />}
        <p className="shrink-0 px-4 pb-3 pt-1.5 text-[11.5px] leading-snug text-fg-subtle">
          {readOnly ? 'This thread’s worktree was deleted, so its side chats can only be read.' : 'Reads the thread as it is now. Can’t run tools or change files.'}
        </p>
      </div>

      <AlertDialog open={deleting !== null} onOpenChange={(next) => { if (!next) setDeleting(null) }}>
        <AlertDialogContent>
          <AlertDialogTitle>Delete this side chat?</AlertDialogTitle>
          <AlertDialogDescription>“{deleting?.title}” and its answers are deleted for good. The thread stays as it is.</AlertDialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="side-chat-delete-confirm"
              onClick={() => {
                if (deleting) useSideChats.getState().remove(thread.id, deleting.id).catch((reason: unknown) => setError(ipcErrorMessage(reason, 'Could not delete the side chat.')))
              }}
            >
              Delete
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}

/** A side chat with no question yet. */
function Blank({ readOnly, onAsk }: { readOnly: boolean; onAsk: (question: string) => void }): JSX.Element {
  return (
    <div data-testid="side-chat-blank" className="flex min-h-0 flex-1 flex-col justify-center gap-1.5 overflow-y-auto px-4 py-6">
      {readOnly ? <p className="text-center text-[13px] text-fg-muted">No side chats in this thread.</p> : <>
        <p className="pb-2 text-pretty text-[13px] leading-relaxed text-fg-muted">Ask anything about this thread. The agent keeps working and does not see it.</p>
        {STARTERS.map((question) => (
          <button key={question} type="button" onClick={() => onAsk(question)} className="rounded-lg border border-line px-3 py-2 text-left text-[13px] text-fg transition-colors hover:bg-hover">
            {question}
          </button>
        ))}
      </>}
    </div>
  )
}

/** The questions and answers of a side chat. A new one scrolls into view. */
function Turns({ thread, chat, readOnly, onCopy }: { thread: InboxThread; chat: SideChat; readOnly: boolean; onCopy: (text: string) => void }): JSX.Element {
  const messages = useInboxChat((store) => store.threads[thread.id]?.messages)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  // Whether the view is at the end, which it then stays at while an answer is drawn.
  const following = useRef(true)
  const { ask, turns } = chat
  useLayoutEffect(() => {
    following.current = true
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
  }, [ask])
  // An answer is drawn a moment after it arrives, code and math later still. A long one is read from its question on.
  useEffect(() => {
    const element = scroller.current
    if (!element || !content.current || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => {
      if (!following.current) return
      const last = Array.from(element.querySelectorAll<HTMLElement>('[data-side-question]')).at(-1)
      const end = element.scrollHeight - element.clientHeight
      const question = last ? element.scrollTop + last.getBoundingClientRect().top - element.getBoundingClientRect().top - 14 : end
      element.scrollTop = Math.min(end, question)
    })
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [])
  const stopFollowing = (): void => { following.current = false }
  const seam = (from: string | undefined, to: string | undefined): JSX.Element | null => {
    const steps = movedOn(messages ?? [], from, to)
    if (steps === false) return null
    return (
      <div data-testid="side-chat-seam" className="flex items-center gap-2.5 text-[11.5px] text-fg-subtle before:h-0 before:flex-1 before:border-t before:border-dashed before:border-line-strong before:content-[''] after:h-0 after:flex-1 after:border-t after:border-dashed after:border-line-strong after:content-['']">
        The thread moved on{steps !== null && `: ${steps} more ${steps === 1 ? 'step' : 'steps'}`}
      </div>
    )
  }
  return (
    <div
      ref={scroller}
      data-testid="side-chat-log"
      // Long answers scroll; the keys must be able to reach them.
      tabIndex={0}
      onWheel={stopFollowing}
      onPointerDown={stopFollowing}
      onKeyDown={stopFollowing}
      className="chat-selectable min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2"
    >
      <div ref={content} className="flex flex-col gap-3.5 px-4 pb-3 pt-3.5">
        {turns.map((turn, index) => (
          <div key={turn.id} data-testid="side-chat-turn" className="flex min-w-0 flex-col gap-3.5">
            {seam(turns[index - 1]?.messageId, turn.messageId)}
            <Question text={turn.question} />
            <Answer turn={turn} canAdd={!readOnly} onAdd={() => sendTextToThread(thread.id, turn.answer, 'Side chat')} onCopy={onCopy} />
          </div>
        ))}
        {ask && <>
          {seam(turns.at(-1)?.messageId, ask.messageId)}
          <Question text={ask.question} />
          {ask.error === null ? (
            <div role="status" data-testid="side-chat-waiting" className="flex items-center gap-2 text-[13px] text-fg-muted">
              <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin text-accent motion-reduce:animate-none" />
              Reading the thread…
            </div>
          ) : (
            <div role="alert" data-testid="side-chat-failed" className="flex items-start gap-2 text-[13px] text-danger">
              <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{ask.error}</span>
              <button type="button" data-testid="side-chat-retry" onClick={() => useSideChats.getState().retry(thread.id, chat.id)} className="flex shrink-0 cursor-pointer items-center gap-1 text-accent hover:underline">
                <RefreshCw aria-hidden className="h-3 w-3" />
                Retry
              </button>
            </div>
          )}
        </>}
      </div>
    </div>
  )
}

function Question({ text }: { text: string }): JSX.Element {
  const { quotes, body } = useMemo(() => sideQuestion(text), [text])
  return (
    <div data-side-question="" data-testid="side-chat-question" className="max-w-[88%] self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[color-mix(in_oklab,var(--color-accent)_14%,var(--color-elevated))] px-3 py-1.5 text-[13.5px] leading-[1.55] text-fg">
      {quotes.map((quote, index) => (
        <div key={index}>
          <ChatQuoteCard text={quote.quote} />
          {quote.note && <p><MentionedText text={quote.note} /></p>}
        </div>
      ))}
      <MentionedText text={body} />
    </div>
  )
}

function Answer({ turn, canAdd, onAdd, onCopy }: { turn: ChatSideTurn; canAdd: boolean; onAdd: () => void; onCopy: (text: string) => void }): JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="side-chat-answer group/answer min-w-0">
      <ChatMarkdown text={turn.answer} label="Answer" />
      <div className="-ml-1.5 mt-1 flex items-center gap-0.5">
        {canAdd && (
          <button type="button" data-testid="side-chat-add" title="Add to your message to the agent, as a quote" onMouseDown={keepFocus} onClick={onAdd} className={ACTION}>
            <CornerUpLeft aria-hidden className="h-3.5 w-3.5" />
            Add to message
          </button>
        )}
        <button type="button" data-testid="side-chat-copy" aria-label={copied ? 'Copied' : 'Copy answer'} title={copied ? 'Copied' : 'Copy answer'} onMouseDown={keepFocus} onClick={() => { onCopy(turn.answer); setCopied(true) }} className={ACTION}>
          {copied ? <Check aria-hidden className="h-3.5 w-3.5 text-ok" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
        </button>
        <time dateTime={new Date(turn.askedAt).toISOString()} title={new Date(turn.askedAt).toLocaleString()} className="ml-1 text-[11px] tabular-nums text-fg-subtle opacity-0 transition-opacity group-focus-within/answer:opacity-100 group-hover/answer:opacity-100">
          {dayTimeLabel(turn.askedAt, Date.now())}
        </time>
      </div>
    </div>
  )
}

/** Taken by the box that first shows after it, so that opening the panel for another reason does not take the keyboard. */
let focused = 0

/** The side chat's own message box: Enter asks, `@` names a file for it to read, and it is dictated into as the Inbox's is. */
function SideBox({ threadId, chatId, chat }: { threadId: string; chatId: string; chat: SideChat | null }): JSX.Element {
  const text = useSideChats((store) => store.threads[threadId]?.drafts[chatId] ?? '')
  const quotes = useSideChats((store) => store.threads[threadId]?.quotes[chatId] ?? NO_QUOTES)
  const focus = useSideChats((store) => store.focus)
  const input = useRef<ChatInputHandle>(null)
  const [cursor, setCursor] = useState<{ text: string; at: number } | null>(null)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  // Where the caret goes once the chosen file is in the text.
  const caret = useRef<number | null>(null)
  const listId = useId()
  const mentions = useFileMentions({ scope: { threadId }, text, cursor })
  const { trigger, entries } = mentions
  const word = trigger?.start ?? null
  useEffect(() => { if (word === null) setDismissed(null) }, [word])
  const picking = trigger !== null && entries.length > 0 && dismissed !== word
  const at = Math.min(active, Math.max(entries.length - 1, 0))
  const waiting = chat?.ask?.error === null
  const box = useRef<HTMLDivElement>(null)
  const dictateKey = useShortcutLabel('dictate')
  const voice = useDictation({
    box,
    id: chatId,
    ready: true,
    insert: (words) => !!input.current?.insertWord(words),
    onSend: () => void useSideChats.getState().ask(threadId, chatId, text),
  })
  // While recording, the words still to come are the question.
  const canAsk = !waiting && (voice.active ? voice.recording : text.trim().length > 0 && !voice.sending)

  useEffect(() => {
    if (focus === focused) return undefined
    // Once the box is there to stay: React's strict mode makes it twice.
    const frame = requestAnimationFrame(() => {
      focused = focus
      input.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [focus])
  useLayoutEffect(() => {
    if (caret.current === null) return
    input.current?.focus(caret.current)
    caret.current = null
  }, [text])

  const write = (next: { text: string; caret: number }): void => {
    caret.current = next.caret
    useSideChats.getState().setDraft(threadId, chatId, next.text)
    setCursor({ text: next.text, at: next.caret })
    setActive(0)
  }
  const pick = (index: number, step = false): void => {
    const entry = entries[index]
    // The list still answers an earlier word.
    if (!trigger || !entry || mentions.entriesFor !== trigger.query) return
    if (step && entry.directory && entry.path !== trigger.query) {
      write(enterFolder(text, trigger, entry.path))
      return
    }
    mentions.found(entry.path)
    write(applyFile(text, trigger, entry))
  }
  const ask = (): void => {
    if (!canAsk) return
    if (voice.active) void voice.send()
    else void useSideChats.getState().ask(threadId, chatId, text)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    if (picking) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((at + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        event.preventDefault()
        pick(at, event.key === 'Tab')
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(word)
        return
      }
    }
    if (isShortcut(event, 'newline') || (event.key === 'Enter' && event.shiftKey)) {
      event.preventDefault()
      input.current?.insertNewline()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      ask()
    }
  }

  return (
    <div ref={box} className="soft-card relative mx-2.5 shrink-0 rounded-2xl border bg-elevated focus-within:border-accent/60" data-testid="side-chat-box" data-dictating={voice.preview ? '' : undefined}>
      {voice.waveform && (
        <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-3 flex justify-center">
          <VoiceCapsule />
        </div>
      )}
      {picking && (
        <CompletionPicker id={listId} label="Files" testId="side-file-picker" items={entries.map((entry) => fileCompletion(entry, trigger.query))} active={at} onActive={setActive} onPick={(index) => pick(index)} />
      )}
      {quotes.length > 0 && (
        <div className="flex flex-col gap-1.5 px-2 pt-2">
          {quotes.map((quote, index) => (
            <ChatQuoteCard key={`${index}:${quote.text}`} text={quote.text} onRemove={() => useSideChats.getState().removeQuote(threadId, chatId, index)} />
          ))}
        </div>
      )}
      {/* One line is as tall as the button with the same room around it, so the two are centered; with more, it stays at the last line.
          While dictating, the buttons go below: the words then have the whole width of a narrow sidebar. */}
      <div className={cn('flex items-end gap-1 pr-[7px]', voice.active && 'flex-wrap justify-end')}>
        <div className={cn('min-w-0 flex-1 [&_.cm-content]:min-h-0! [&_.cm-content]:py-[9.5px]!', voice.active && 'basis-full')}>
          <ChatInput
            ref={input}
            label="Ask in the side chat"
            testId="side-chat-input"
            autoFocus={false}
            value={text}
            disabled={false}
            placeholder={quotes.length > 0 ? 'Ask about this…' : chat ? 'Ask a follow-up…' : 'Ask a question…'}
            maxLength={QUESTION_LIMIT}
            controls={picking ? listId : undefined}
            activeDescendant={picking ? `${listId}-${at}` : undefined}
            mentionRanges={mentions.ranges}
            dictation={voice.preview}
            onChange={(next, caretAt) => {
              useSideChats.getState().setDraft(threadId, chatId, next)
              setCursor({ text: next, at: caretAt })
              setActive(0)
            }}
            onSelect={(next, caretAt) => setCursor({ text: next, at: caretAt })}
            onKeyDown={onKeyDown}
            onPaste={() => undefined}
          />
        </div>
        {voice.active ? <span className="mb-[7px] mr-auto pl-[7px]"><VoiceStopPill /></span> : voice.enabled && (
          <button type="button" data-testid="side-chat-dictate" aria-label="Dictate" title={`Dictate${dictateKey.hint}`} onMouseDown={keepFocus} onClick={voice.toggle} className="mb-[7px] flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-hover hover:text-fg">
            <Mic aria-hidden className="h-4 w-4" />
          </button>
        )}
        {waiting ? (
          <button type="button" data-testid="side-chat-stop" aria-label="Stop" title="Stop, and put the question back" onMouseDown={keepFocus} onClick={() => useSideChats.getState().stop(threadId, chatId)} className="mb-[7px] flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-fg text-bg transition-opacity hover:opacity-90">
            <Square aria-hidden className="h-2.5 w-2.5 fill-current" />
          </button>
        ) : (
          <button type="button" data-testid="side-chat-send" aria-label="Ask" title="Ask (Enter)" disabled={!canAsk} onMouseDown={keepFocus} onClick={ask} className="mb-[7px] flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-35">
            <ArrowUp aria-hidden className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}
