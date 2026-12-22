import { Fragment, useEffect, useRef, useState } from 'react'
import { ArrowRight, Bot, Check, LoaderCircle, MessageCircleQuestion, PencilLine } from 'lucide-react'
import type { ChatForm, ChatFormField, ChatFormValue } from '@shared/types'
import { Button } from '@/components/ui/button'
import {
  answerSummary,
  fieldAnswered,
  firstMissing,
  formAnswer,
  initialFormDraft,
  nextUnanswered,
  withOthers,
  type FormDraft,
  type FormOthers,
} from '@/lib/chat'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useWorkspace } from '@/store/workspace'
import { cn } from '@/lib/utils'
import { isShortcut, useShortcutKeys } from '@/store/shortcuts'
import { chordCaps } from '@shared/shortcuts'

/** Number keys pick the first nine options. */
const KEYED_OPTIONS = 9

/** A key the open question card answers from anywhere: an option's number, or on to the next question / send. */
export type QuestionShortcut = number | 'next'

/** Ctrl+1–9 (Cmd on a Mac) and the "Send in the background" key; null for any other key. */
export function questionShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, mac: boolean): QuestionShortcut | null {
  if (isShortcut(event, 'send-background')) return 'next'
  if (event.altKey || event.shiftKey) return null
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return null
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : undefined)
  return digit ? Number(digit) : null
}

/** A choice of the open question: an option, or Yes and No for a yes/no question. */
interface Choice {
  key: string
  label: string
  description?: string
  value: string | boolean
  /** The agent marked it "(Recommended)"; shown as a tag instead. */
  recommended?: boolean
}

const RECOMMENDED = /\s*\(recommended\)\s*$/i

function choicesOf(field: ChatFormField): Choice[] {
  if (field.type === 'boolean') return [{ key: 'yes', label: 'Yes', value: true }, { key: 'no', label: 'No', value: false }]
  if (field.type !== 'string' && field.type !== 'multiselect') return []
  return field.options.map((option) => {
    const recommended = RECOMMENDED.test(option.label) && option.label.replace(RECOMMENDED, '') !== ''
    return {
      key: option.value,
      label: recommended ? option.label.replace(RECOMMENDED, '') : option.label,
      value: option.value,
      ...(option.description ? { description: option.description } : {}),
      ...(recommended ? { recommended } : {}),
    }
  })
}

/** Whether the question is answered by typing alone: a number, or text with nothing to choose from. */
function typedOnly(field: ChatFormField): boolean {
  return field.type === 'number' || field.type === 'integer' || (field.type === 'string' && field.options.length === 0)
}

/** Whether the question offers a "Something else" line besides its options. */
function offersOther(field: ChatFormField): boolean {
  return field.custom && (field.type === 'string' || field.type === 'multiselect') && field.options.length > 0
}

/** The words a question is asked in, and the short name it goes by in its line. */
function wording(field: ChatFormField, index: number): { question: string; name: string | null } {
  if (field.description) return { question: field.description, name: field.title ?? null }
  return { question: field.title ?? `Question ${index + 1}`, name: null }
}

/**
 * Shows the questions an agent asked as a stack: each answered one folds to a line with its answer, the open one
 * shows its choices, and the ones after it wait below. Picking one choice moves on to the next question.
 */
export function QuestionCard({
  form,
  onReply,
}: {
  form: ChatForm
  onReply: (answer: Record<string, ChatFormValue>) => Promise<void>
}): JSX.Element {
  const [draft, setDraft] = useState<FormDraft>(() => initialFormDraft(form))
  const [others, setOthers] = useState<FormOthers>({})
  const [open, setOpen] = useState<number | null>(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const card = useRef<HTMLElement>(null)
  // Set when the card itself moved to another question, so the keyboard follows; never taken from elsewhere.
  const follow = useRef(false)
  const mac = useWorkspace((state) => state.platform?.platform === 'darwin')
  const { keys, platform } = useShortcutKeys()
  const nextKey = keys['send-background'][0]
  const nextCaps = nextKey ? chordCaps(nextKey, platform) : null
  // The latest answer to Ctrl+1–9 and Ctrl+Enter, which work wherever the keyboard is (the message box above all).
  const shortcut = useRef<(key: QuestionShortcut, inside: boolean) => boolean>(() => false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const key = questionShortcut(event, mac)
      const element = card.current
      if (key === null || event.defaultPrevented || !element || element.closest('.hidden, [hidden]')) return
      // To Do over the conversation hides the card.
      if (useWorkspace.getState().todoPlace !== 'hidden') return
      // A terminal, dialog or menu keeps its keys (a terminal's Ctrl+Enter is a newline).
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.xterm, [role="dialog"], [role="menu"], [role="listbox"]')) return
      // With several cards open, the first one on screen answers.
      const first = Array.from(document.querySelectorAll<HTMLElement>('[data-question-card]')).find((item) => !item.closest('.hidden, [hidden]'))
      if (first !== element) return
      if (shortcut.current(key, element.contains(target))) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [mac])

  const fields = form.fields
  const single = fields.length === 1
  const answered = fields.map((field) => fieldAnswered(field, draft[field.key], others[field.key]))
  const done = answered.filter(Boolean).length
  // A lone question stays open: there is nothing to fold it away for.
  const shown = single ? 0 : open

  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    if (shown === null) {
      // Every question is answered: Enter on the focused Send button sends them.
      card.current?.querySelector<HTMLElement>('button[type="submit"]')?.focus({ preventScroll: true })
      return
    }
    const body = card.current?.querySelector<HTMLElement>(`[data-question-body="${shown}"]`)
    const target = body?.querySelector<HTMLElement>('[aria-checked="true"], [role="radio"], [role="checkbox"], input')
    target?.focus({ preventScroll: true })
    body?.closest('[data-question]')?.scrollIntoView({ block: 'nearest' })
  }, [shown])

  if (form.unsupported) {
    return (
      <QuestionFrame form={form} testId={`chat-question-${form.id}`} title={form.title}>
        <p className="px-4 py-3 text-[13px] text-fg-muted">
          This question uses fields MDE cannot show yet. Answer it in OpenCode in a terminal.
        </p>
      </QuestionFrame>
    )
  }

  const goTo = (index: number | null, keyboard = true): void => {
    follow.current = keyboard
    setOpen(index)
  }

  const submit = async (): Promise<void> => {
    const missing = firstMissing(form, draft, others)
    const result = formAnswer(form, withOthers(form, draft, others))
    if ('error' in result) {
      setError(result.error)
      if (missing !== null) goTo(missing)
      return
    }
    setSending(true)
    setError(null)
    try {
      await onReply(result.answer)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not send the answer.'))
      setSending(false)
    }
  }

  /** Enter: on to the next unanswered question, or send once none is left. */
  const advance = (from: number, keyboard = true): void => {
    const next = nextUnanswered(answered, from)
    if (next === null || single) void submit()
    else goTo(next, keyboard)
  }

  const setValue = (field: ChatFormField, value: FormDraft[string]): void => {
    setError(null)
    setDraft((current) => ({ ...current, [field.key]: value }))
  }

  const choose = (index: number, choice: Choice, keyboard = true): void => {
    const field = fields[index]!
    if (field.type === 'multiselect') {
      const chosen = Array.isArray(draft[field.key]) ? draft[field.key] as string[] : []
      const value = choice.value as string
      setValue(field, chosen.includes(value) ? chosen.filter((item) => item !== value) : [...chosen, value])
      return
    }
    setValue(field, choice.value)
    // Picking an option drops what was typed for the question.
    setOthers((current) => ({ ...current, [field.key]: '' }))
    if (single) return
    // One choice answers the question: fold it and open the next one still unanswered.
    const after = answered.map((value, position) => value || position === index)
    goTo(nextUnanswered(after, index), keyboard)
  }

  /** Picks option `number` of the open question; the number after the options goes to the typed line. */
  const pick = (number: number, inside: boolean): boolean => {
    if (shown === null || sending) return false
    const field = fields[shown]!
    const choices = choicesOf(field)
    if (number <= Math.min(choices.length, KEYED_OPTIONS)) {
      // From the message box the keyboard stays where it is; inside the card it follows the open question.
      choose(shown, choices[number - 1]!, inside)
      if (inside && (field.type === 'multiselect' || single)) {
        card.current?.querySelector<HTMLElement>(`[data-question-body="${shown}"] [data-choice="${number - 1}"]`)?.focus()
      }
      return true
    }
    if (number === choices.length + 1 && offersOther(field)) {
      card.current?.querySelector<HTMLInputElement>(`[data-question-body="${shown}"] input`)?.focus()
      return true
    }
    return false
  }
  shortcut.current = (key, inside) => {
    if (sending) return false
    if (key !== 'next') return pick(key, inside)
    // Ctrl+Enter: on to the next question; with every question folded, send.
    if (shown === null) void submit()
    else advance(shown, inside)
    return true
  }

  // The card has one set of keys, Ctrl+1–9 and Ctrl+Enter, wherever the keyboard is. Plain Enter in a typed answer
  // must not send the form as a browser form would.
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey) event.preventDefault()
  }

  const count = single ? 'Question' : `${fields.length} questions`
  const title = /^questions?$/i.test(form.title.trim()) ? count : single ? form.title : `${form.title} · ${count}`

  return (
    <QuestionFrame form={form} testId={`chat-question-${form.id}`} title={title} onKeyDown={onKeyDown} cardRef={card}
      progress={single ? null : (
        <span className="ml-auto flex shrink-0 items-center gap-2" data-testid="chat-question-progress">
          <span aria-hidden className="flex gap-[3px]">
            {fields.map((field, index) => (
              <span key={field.key} className={cn('h-[5px] w-5 rounded-full', answered[index] ? 'bg-ok' : index === shown ? 'bg-accent' : 'bg-active')} />
            ))}
          </span>
          <span className="text-[12px] text-fg-subtle">{done} of {fields.length} answered</span>
        </span>
      )}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <ol className="flex flex-col">
          {fields.map((field, index) => {
            const words = wording(field, index)
            if (index === shown) {
              return (
                <li key={field.key} data-question={index} data-state="open" className="relative border-t border-line bg-elevated px-4 pb-4 pt-3.5">
                  {!single && <span aria-hidden className="absolute bottom-3 left-0 top-3 w-[3px] rounded-r bg-accent" />}
                  <div className="flex items-start gap-2.5">
                    {!single && <Step state="open" number={index + 1} />}
                    <div className="min-w-0 flex-1">
                      {words.name && <p className="text-[12px] font-medium text-fg-subtle">{words.name}</p>}
                      <p className="text-[15px] font-semibold leading-snug tracking-[-0.01em] text-fg">{words.question}</p>
                      {field.type === 'multiselect' && <p className="mt-0.5 text-[12.5px] text-fg-subtle">Choose any number</p>}
                    </div>
                  </div>
                  <div data-question-body={index} className={cn('mt-3 flex flex-col gap-1.5', !single && 'pl-[30px]')}>
                    <OpenQuestion
                      field={field}
                      value={draft[field.key]}
                      other={others[field.key] ?? ''}
                      onChoose={(choice) => choose(index, choice)}
                      onType={(text) => {
                        setError(null)
                        setOthers((current) => ({ ...current, [field.key]: text }))
                        if (field.type !== 'multiselect') setValue(field, text)
                      }}
                    />
                    {!single && (field.type === 'multiselect' || typedOnly(field) || (others[field.key] ?? '').trim() !== '') && (
                      <div className="mt-1 flex justify-end">
                        <Button type="button" size="sm" variant="secondary" className="cursor-pointer" onClick={() => advance(index)} data-testid="chat-question-next">
                          {nextUnanswered(answered.map((value, position) => value || position === index), index) === null ? 'Done' : 'Next'}
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              )
            }
            const summary = answered[index] ? answerSummary(field, draft[field.key], others[field.key]) : ''
            return (
              <li key={field.key} data-question={index} data-state={answered[index] ? 'answered' : 'waiting'} className="border-t border-line">
                <button
                  type="button"
                  onClick={() => goTo(index)}
                  className="group flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-hover/60"
                  aria-label={answered[index] ? `${words.name ?? words.question}: ${summary}. Change` : `Question ${index + 1}: ${words.question}`}
                >
                  <Step state={answered[index] ? 'answered' : 'waiting'} number={index + 1} />
                  {words.name && <span className="w-20 shrink-0 truncate text-[12.5px] text-fg-subtle">{words.name}</span>}
                  {answered[index] ? (
                    <>
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-fg" title={summary}>{summary}</span>
                      <span className="shrink-0 text-[12px] text-accent opacity-70 group-hover:opacity-100">Change</span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg-muted" title={words.question}>{words.question}</span>
                      {choicesOf(field).length > 0 && <span className="shrink-0 text-[12px] text-fg-subtle">{choicesOf(field).length} options</span>}
                    </>
                  )}
                </button>
              </li>
            )
          })}
        </ol>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-panel px-4 py-2.5">
          {error ? (
            <p role="alert" className="text-[12.5px] text-danger">{error}</p>
          ) : (
            <p className="flex items-center gap-2.5 text-[11.5px] text-fg-subtle" data-testid="chat-question-keys">
              {shown !== null && choicesOf(fields[shown]!).length > 0 && (
                <span className="flex items-center gap-1">
                  <Key>{mac ? '⌘' : 'Ctrl'}</Key>+
                  <Key>1</Key>–<Key>{Math.min(choicesOf(fields[shown]!).length, KEYED_OPTIONS)}</Key> pick
                </span>
              )}
              {nextCaps && <span className="flex items-center gap-1">
                {nextCaps.map((cap, index) => <Fragment key={index}>{index > 0 && '+'}<Key>{cap === 'Enter' ? '↵' : cap}</Key></Fragment>)}{shown !== null && !single && done < fields.length ? 'next' : 'send'}
              </span>}
            </p>
          )}
          <Button type="submit" size="sm" className="ml-auto h-8 cursor-pointer px-3 text-[12.5px]" disabled={sending}>
            {sending ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : null}
            {single ? 'Send answer' : 'Send answers'}
            {!sending && (single || done === fields.length) && <ArrowRight className="h-3.5 w-3.5" />}
            {!single && done < fields.length && <span className="font-normal opacity-75">· {done} of {fields.length}</span>}
          </Button>
        </div>
      </form>
    </QuestionFrame>
  )
}

function QuestionFrame({
  form,
  testId,
  title,
  progress,
  onKeyDown,
  cardRef,
  children,
}: {
  form: ChatForm
  testId: string
  title: string
  progress?: React.ReactNode
  onKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void
  cardRef?: React.Ref<HTMLElement>
  children: React.ReactNode
}): JSX.Element {
  const from = form.subagent ? `Subagent${form.subagent.title ? ` “${form.subagent.title}”` : ''}` : null
  return (
    <section
      ref={cardRef}
      data-question-card
      data-testid={testId}
      data-subagent={form.subagent?.sessionId}
      aria-label={from ? `${from}: ${title}` : title}
      onKeyDown={onKeyDown}
      className="overflow-hidden rounded-[14px] border border-line-strong bg-panel shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_6%,transparent),0_4px_16px_rgb(0_0_0/0.03)]"
    >
      {from && (
        <p className="flex min-w-0 items-center gap-1.5 px-4 pt-2.5 text-[11.5px] text-fg-muted" data-testid="chat-request-subagent">
          <Bot aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate" title={from}>{from} asks</span>
        </p>
      )}
      <h3 className="flex min-w-0 items-center gap-2 px-4 py-2.5 text-[13px] font-semibold text-fg">
        <MessageCircleQuestion aria-hidden className="h-4 w-4 shrink-0 text-accent" />
        <span className="min-w-0 truncate">{title}</span>
        {progress}
      </h3>
      {children}
    </section>
  )
}

function Step({ state, number }: { state: 'open' | 'answered' | 'waiting'; number: number }): JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-bold',
        state === 'answered' && 'bg-ok text-white',
        state === 'open' && 'bg-accent text-accent-fg',
        state === 'waiting' && 'border-[1.5px] border-line-strong font-semibold text-fg-subtle',
      )}
    >
      {state === 'answered' ? <Check className="h-3 w-3" strokeWidth={3} /> : number}
    </span>
  )
}

function Key({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] border border-b-2 border-line-strong bg-elevated px-1 font-mono text-[11px] font-semibold text-fg-muted">
      {children}
    </kbd>
  )
}

/** The open question's choices, each a row with its number key, and the line to type an answer of one's own. */
function OpenQuestion({
  field,
  value,
  other,
  onChoose,
  onType,
}: {
  field: ChatFormField
  value: FormDraft[string]
  other: string
  onChoose: (choice: Choice) => void
  onType: (text: string) => void
}): JSX.Element {
  const choices = choicesOf(field)
  const multiple = field.type === 'multiselect'
  // What was typed lives apart from the options, so typing an option's own words does not pick that option.
  const text = typedOnly(field) ? (typeof value === 'string' || typeof value === 'number' ? String(value) : '') : other
  const typed = text.trim() !== ''

  if (typedOnly(field)) {
    return (
      <input
        type="text"
        inputMode={field.type === 'integer' ? 'numeric' : field.type === 'number' ? 'decimal' : undefined}
        className="h-9 w-full rounded-[10px] border border-line-strong bg-elevated px-3 text-[13.5px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent/60"
        aria-label={field.title ?? field.description ?? field.key}
        placeholder={field.placeholder ?? 'Your answer'}
        value={text}
        onChange={(event) => onType(event.target.value)}
      />
    )
  }

  const selected = (choice: Choice): boolean => multiple
    ? Array.isArray(value) && value.includes(choice.value as string)
    : value === choice.value && !typed

  return (
    <div role={multiple ? 'group' : 'radiogroup'} aria-label={field.title ?? field.description ?? field.key} className="flex flex-col gap-1.5">
      {choices.map((choice, index) => {
        const on = selected(choice)
        return (
          <button
            key={choice.key}
            type="button"
            role={multiple ? 'checkbox' : 'radio'}
            aria-checked={on}
            data-choice={index}
            data-testid={`chat-option-${choice.key}`}
            onClick={() => onChoose(choice)}
            className={cn(
              'flex w-full cursor-pointer items-center gap-3 rounded-[10px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
              on ? 'border-accent bg-accent/[0.07]' : 'border-line bg-elevated hover:border-line-strong hover:bg-hover/50',
            )}
          >
            {index < KEYED_OPTIONS ? <Key>{index + 1}</Key> : <span className="w-5 shrink-0" />}
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 text-[13.5px] font-medium text-fg">
                {choice.label}
                {choice.recommended && <span className="rounded-full bg-ok/10 px-1.5 py-px text-[10.5px] font-semibold text-ok">Recommended</span>}
              </span>
              {choice.description && <span className="mt-px block text-[12.5px] leading-snug text-fg-muted">{choice.description}</span>}
            </span>
            {multiple ? (
              <span aria-hidden className={cn('grid h-4 w-4 shrink-0 place-items-center rounded border-[1.5px]', on ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong bg-elevated')}>
                {on && <Check className="h-[11px] w-[11px]" strokeWidth={3} />}
              </span>
            ) : (
              <span aria-hidden className={cn('h-4 w-4 shrink-0 rounded-full bg-elevated', on ? 'border-[5px] border-accent' : 'border-[1.5px] border-line-strong')} />
            )}
          </button>
        )
      })}
      {offersOther(field) && (
        <label
          className={cn(
            'flex cursor-text items-center gap-3 rounded-[10px] border px-3 py-1.5 transition-colors focus-within:border-accent/60',
            typed ? 'border-solid border-accent bg-accent/[0.07]' : 'border-dashed border-line-strong',
          )}
        >
          {choices.length < KEYED_OPTIONS ? <Key>{choices.length + 1}</Key> : <span className="w-5 shrink-0" />}
          <input
            type="text"
            className="h-7 min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-fg-subtle"
            aria-label="Other answer"
            placeholder={field.placeholder ?? 'Something else… type it here'}
            value={text}
            onChange={(event) => onType(event.target.value)}
          />
          <PencilLine aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
        </label>
      )}
    </div>
  )
}
