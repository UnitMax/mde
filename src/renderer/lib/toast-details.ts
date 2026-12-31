import type { ToastAction, ToastDetails } from '@shared/desktop-toasts'
import { lastReplyPreview, plainPreview } from '@shared/reply-preview'
import type { ChatForm, ChatMessage, ChatPermission, InboxThread } from '@shared/types'
import { useInboxChat } from '@/store/inbox-chat'
import { useToasts, type Toast, type ToastInput } from '@/store/toasts'
import { getAlertSettings } from './alert-settings'
import { formAnswer, permissionTitle, turnStats } from './chat'
import { choicesOf, wording } from './chat-question'
import { formatDuration } from './duration'
import { ipcErrorMessage } from './ipc-error'
import { hasHiddenCharacters, visibleSegments } from './saved-permissions'
import { threadToastKey } from './toasts'
import { turnChanges } from './turn-changes'

/** How long a toast says what was answered before it goes. */
export const TOAST_ANSWERED_MS = 1100
/** What a card has room for. A request that does not fit is read in its thread, never approved half seen. */
const CODE_LIMIT = 200
const CODE_ENTRIES = 3
const CODE_LINES = 5
const QUESTION_LIMIT = 200
const CHOICES = 3
const CHOICE_LIMIT = 32
const TEXT_LIMIT = 400

/** Details with what their buttons do. */
export interface ToastRequest {
  details: ToastDetails
  onAnswer?: (action: string) => Promise<string>
}

/** Text a toast can show: hidden characters as their code, and cut to what is worth sending to a card. */
function shown(text: string, limit = TEXT_LIMIT): string {
  const visible = visibleSegments(text, true).map((segment) => (segment.hidden ? segment.code : segment.text)).join('')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')
  return visible.length > limit ? `${visible.slice(0, limit - 1).trimEnd()}…` : visible
}

function shownCode(resource: string): string {
  const lines = resource.split('\n')
  return shown(lines.length > CODE_LINES ? `${lines.slice(0, CODE_LINES).join('\n')}…` : resource, CODE_LIMIT)
}

/** The messages of the last turn, and whether its start is among them. */
function lastTurn(messages: readonly ChatMessage[]): { turn: ChatMessage[]; whole: boolean } {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'user' || (message.kind === 'note' && message.goal !== undefined)) return { turn: messages.slice(index), whole: true }
  }
  return { turn: [...messages], whole: false }
}

/** A finished turn: how its reply starts, what it did to the files and how long it took. */
export function replyDetails(messages: readonly ChatMessage[], directory: string): ToastDetails | null {
  const { turn, whole } = lastTurn(messages)
  const text = lastReplyPreview(turn)
  // With the start of a long turn not loaded, its counts would be too low.
  const changes = whole ? [...turnChanges(turn, directory).values()].at(-1) : undefined
  const stat = whole ? [...turnStats(turn).finished.values()].at(-1) : undefined
  if (!text && !changes) return null
  return {
    ...(text ? { text: shown(text) } : {}),
    ...(changes ? { changes: { files: changes.files.length, additions: changes.additions, deletions: changes.deletions } } : {}),
    ...(stat ? { duration: formatDuration(stat.ms) } : {}),
  }
}

/** Why the last turn failed, in the words the conversation shows. */
export function failureDetails(messages: readonly ChatMessage[], sendError?: string): ToastDetails | null {
  const { turn } = lastTurn(messages)
  for (let index = turn.length - 1; index >= 0; index -= 1) {
    const message = turn[index]!
    const error = message.kind === 'assistant' ? message.error : message.kind === 'note' && message.tone !== 'info' ? message.text : undefined
    if (error?.trim()) return { text: shown(error.trim()) }
  }
  return sendError ? { text: shown(sendError) } : null
}

function subagentAsks(request: Pick<ChatPermission, 'subagent'>): string | undefined {
  if (!request.subagent) return undefined
  return request.subagent.title ? `Subagent “${request.subagent.title}” asks.` : 'A subagent asks.'
}

/**
 * Whether a permission can be allowed from a toast: everything it asks for fits on the card, nothing in it is hidden,
 * and the reviewer did not find it risky. Anything else is looked at in the thread. It can always be rejected.
 */
export function allowableFromToast(permission: ChatPermission): boolean {
  const { resources } = permission
  return !permission.incomplete &&
    !(permission.review?.state === 'asked' && permission.review.risk === 'high') &&
    resources.length > 0 && resources.length <= CODE_ENTRIES &&
    resources.reduce((sum, resource) => sum + resource.length, 0) <= CODE_LIMIT &&
    resources.reduce((sum, resource) => sum + resource.split('\n').length, 0) <= CODE_LINES &&
    !hasHiddenCharacters(resources, true)
}

export function permissionDetails(permission: ChatPermission): ToastDetails {
  const { review } = permission
  const why = review?.state === 'asked' ? review.reason
    : review?.state === 'unavailable' ? `Not reviewed: ${review.reason}`
      : permission.message ? plainPreview(permission.message) : null
  const text = [subagentAsks(permission), why].filter(Boolean).join(' ')
  const command = permission.action === 'shell' || permission.action === 'bash'
  const allow = allowableFromToast(permission)
  const code = permission.resources.slice(0, CODE_ENTRIES).map(shownCode)
  return {
    ...(command && code.length > 0 ? {} : { ask: shown(permissionTitle(permission.action)) }),
    ...(text ? { text: shown(text) } : {}),
    ...(code.length > 0 ? { code } : {}),
    actions: [...(allow ? [{ id: 'once', label: 'Allow once', primary: true }] : []), { id: 'reject', label: 'Reject' }],
    ...(allow ? {} : { openThread: true }),
  }
}

/** A question, with its options as buttons when it is a single one with a few short ones. */
export function questionDetails(form: ChatForm): { details: ToastDetails; values: Record<string, string | boolean> } {
  const field = form.fields[0]
  const ask = field && !form.unsupported ? wording(field, 0).question : form.title
  const from = subagentAsks(form)?.replace(/\.$/, ':')
  const choices = field && field.type !== 'multiselect' ? choicesOf(field) : []
  const fits = !form.unsupported && form.fields.length === 1 && ask.length <= QUESTION_LIMIT &&
    choices.length > 0 && choices.length <= CHOICES && choices.every((choice) => choice.label.length <= CHOICE_LIMIT)
  const actions: ToastAction[] = fits ? choices.map((choice, index) => ({ id: `choice-${index}`, label: shown(choice.label) })) : []
  return {
    details: {
      ...(ask.trim() ? { ask: shown([from, ask].filter(Boolean).join(' ')) } : {}),
      ...(actions.length > 0 ? { actions } : {}),
      openThread: true,
    },
    values: Object.fromEntries(actions.map((action, index) => [action.id, choices[index]!.value])),
  }
}

/** An answer that went past the open conversation: it reads again what is still asked. */
function refreshOpenThread(threadId: string): void {
  const chat = useInboxChat.getState()
  if (chat.threads[threadId]) void chat.refreshRequests(threadId)
}

function permissionRequest(threadId: string, permission: ChatPermission): ToastRequest {
  const session = permission.subagent ? { sessionId: permission.subagent.sessionId } : {}
  return {
    details: permissionDetails(permission),
    onAnswer: async (action) => {
      const decision = action === 'once' ? 'once' : 'reject'
      try {
        // Main allows only what this card showed: a request that changed or is gone is refused there.
        await window.api.chat.replyPermission({
          threadId, requestId: permission.id, decision, ...(decision === 'once' ? { revision: permission.revision } : {}), ...session,
        })
      } finally {
        refreshOpenThread(threadId)
      }
      offerNext(threadId, permission.id)
      return decision === 'once' ? 'Allowed once' : 'Rejected'
    },
  }
}

function questionRequest(threadId: string, form: ChatForm): ToastRequest {
  const { details, values } = questionDetails(form)
  if (!details.actions) return { details }
  return {
    details,
    onAnswer: async (action) => {
      const field = form.fields[0]!
      const result = formAnswer(form, { [field.key]: values[action]! })
      if ('error' in result) throw new Error(result.error)
      try {
        await window.api.chat.replyForm({ threadId, formId: form.id, answer: result.answer, ...(form.subagent ? { sessionId: form.subagent.sessionId } : {}) })
      } finally {
        refreshOpenThread(threadId)
      }
      offerNext(threadId, form.id)
      return `Answered “${details.actions!.find((item) => item.id === action)!.label}”`
    },
  }
}

/** What the thread waits for: of the kind its state names when there is one, never one the reviewer still looks at. */
async function readRequest(threadId: string, first: 'permission' | 'question', answered?: string): Promise<(ToastRequest & { kind: 'permission' | 'question' }) | null> {
  const requests = await window.api.chat.requests({ threadId })
  const permission = requests.permissions.find((item) => item.id !== answered && item.review?.state !== 'reviewing')
  const form = requests.forms.find((item) => item.id !== answered)
  if (permission && (first === 'permission' || !form)) return { kind: 'permission', ...permissionRequest(threadId, permission) }
  return form ? { kind: 'question', ...questionRequest(threadId, form) } : null
}

function shownToast(threadId: string): Toast | undefined {
  return useToasts.getState().toasts.find((toast) => toast.key === threadToastKey(threadId) && !toast.leaving)
}

/**
 * An agent can wait for several answers at once, and the thread's state then stays the same after the first. Once the
 * toast has said what was answered, the next request takes its place.
 */
function offerNext(threadId: string, answered: string): void {
  const toast = shownToast(threadId)
  if (!toast) return
  const next = readRequest(threadId, 'permission', answered).catch(() => null)
  window.setTimeout(() => {
    void next.then((request) => {
      const now = shownToast(threadId)
      if (now?.id !== toast.id) return
      if (!request || !getAlertSettings().toasts || !getAlertSettings().toastDetails) return useToasts.getState().dismiss(toast.id)
      const { id: _id, surface: _surface, leaving: _leaving, ...input } = now
      const permission = request.kind === 'permission'
      useToasts.getState().show({
        ...input,
        icon: permission ? 'permission' : 'input',
        label: permission ? 'Needs permission' : 'Needs input',
        details: request.details,
        onAnswer: request.onAnswer,
      } satisfies ToastInput)
    })
  }, TOAST_ANSWERED_MS)
}

/**
 * What a thread's last news is about: what it asks, with what answers it, why it failed, or how its reply starts. Null
 * when there is nothing to say. Used by the toasts and the Needs you view.
 */
export async function readThreadNews(thread: InboxThread): Promise<ToastRequest | null> {
  if (thread.status === 'attention') return readRequest(thread.id, thread.attentionReason === 'permission' ? 'permission' : 'question')
  if (thread.status !== 'completed' && thread.status !== 'error') return null
  const { messages } = await window.api.chat.messages({ threadId: thread.id })
  const details = thread.status === 'completed' ? replyDetails(messages, thread.directory) : failureDetails(messages, thread.sendError)
  return details ? { details } : null
}

/**
 * Reads what the toast just shown for a thread is about and puts it on the toast: the start of the reply, the error, or
 * what is asked with buttons to answer it. The toast does not wait for it, and stays as it is when it cannot be read.
 * Nothing of it is kept but on the toast.
 */
export function loadToastDetails(thread: InboxThread): void {
  const settings = getAlertSettings()
  const toast = shownToast(thread.id)
  if (!settings.toasts || !settings.toastDetails || !toast) return
  void Promise.resolve().then(() => readThreadNews(thread)).then((request) => {
    if (request && getAlertSettings().toastDetails) useToasts.getState().setDetails(toast.id, request.details, request.onAnswer)
  }).catch(() => {})
}

/**
 * Sends an answer and tells `show` how it goes: on its way, answered, or what went wrong. Resolves with whether it was
 * sent; an action that is not on offer, or a second one while the first is on its way, does nothing.
 */
export async function answerDetails({ details: shownDetails, onAnswer }: ToastRequest, action: string, show: (details: ToastDetails) => void): Promise<boolean> {
  if (!onAnswer || shownDetails.state || !shownDetails.actions?.some((item) => item.id === action)) return false
  const { problem: _problem, ...details } = shownDetails
  show({ ...details, state: 'sending' })
  try {
    const said = await onAnswer(action)
    show({ ...details, state: 'answered', said })
    return true
  } catch (error) {
    // An approval that was refused is for a request to look at again, in its thread.
    const actions = details.actions!.filter((item) => !item.primary)
    show({ ...details, actions, openThread: true, problem: shown(ipcErrorMessage(error, 'Could not send the answer.')) })
    return false
  }
}

/** Presses a button of a toast, in the window or on the desktop. */
export async function answerToast(id: string, action: string): Promise<void> {
  const { toasts, setDetails } = useToasts.getState()
  const toast = toasts.find((item) => item.id === id && !item.leaving)
  if (!toast?.details) return
  const { details, onAnswer } = toast
  await answerDetails({ details, onAnswer }, action, (next) => setDetails(id, next, next.state === 'answered' ? undefined : onAnswer))
}
