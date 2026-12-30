import { sideChatTitle } from '@shared/side-chats'
import { withoutPasteTags } from '@shared/pasted-text'
import type { ChatMessage, ChatSideTurn } from '@shared/types'
import { leadingPairs, type QuotePair } from '@/lib/chat-quote'

/** A question waiting for its answer, or one that got none. */
export interface SideAsk {
  question: string
  messageId?: string
  sourceId?: string
  /** Why there is no answer; null while it is on its way. */
  error: string | null
}

/** A side chat as it is shown: its answered questions, and the one being asked. */
export interface SideChat {
  id: string
  title: string
  turns: ChatSideTurn[]
  ask: SideAsk | null
}

/** A thread's side chats, the one with the newest question last. One that has no question yet is not among them. */
export function sideChatList(turns: readonly ChatSideTurn[], asking: Readonly<Record<string, SideAsk>>): SideChat[] {
  const byId = new Map<string, ChatSideTurn[]>()
  for (const turn of turns) {
    const own = byId.get(turn.chatId) ?? []
    // Taken out and put back, so the order is that of the newest turns.
    byId.delete(turn.chatId)
    byId.set(turn.chatId, [...own, turn])
  }
  for (const id of Object.keys(asking)) {
    const own = byId.get(id) ?? []
    byId.delete(id)
    byId.set(id, own)
  }
  return [...byId].map(([id, own]) => {
    const ask = asking[id] ?? null
    return { id, title: sideChatTitle((own[0] ?? ask)!.question), turns: own, ask }
  })
}

/** A question as it is shown: the passages it is about, each with what was written to it, and the question itself. */
export function sideQuestion(question: string): { quotes: QuotePair[]; body: string } {
  const { pairs, body } = leadingPairs(question)
  // Text after the last passage with no rule to set it apart is the question.
  const last = pairs[pairs.length - 1]
  if (body || !last?.note) return { quotes: pairs, body }
  return { quotes: [...pairs.slice(0, -1), { ...last, note: '' }], body: last.note }
}

/**
 * What came into the thread between two questions of a side chat, given the thread's newest message at each: how many
 * steps the agent took, or null when that is not known (the messages are not loaded, or only the person wrote). False
 * when nothing did.
 */
export function movedOn(messages: readonly ChatMessage[], from: string | undefined, to: string | undefined): number | null | false {
  if (!from || !to || to <= from) return false
  if (!messages[0] || messages[0].id > from) return null
  return messages.filter((message) => message.kind === 'assistant' && message.id > from && message.id <= to).length || null
}

/** Where a side chat belongs in the conversation: the message its first question was about, or was asked at. */
export function sideChatAnchor(chat: SideChat): string | undefined {
  const first = chat.turns[0] ?? chat.ask
  return first?.sourceId ?? first?.messageId
}

/** The whole side chat as Markdown. */
export function sideChatMarkdown(chat: SideChat): string {
  return chat.turns.map((turn) => `**You:**\n\n${withoutPasteTags(turn.question)}\n\n**Answer:**\n\n${turn.answer}`).join('\n\n---\n\n')
}
