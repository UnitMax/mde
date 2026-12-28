import { randomUUID } from 'node:crypto'
import type { ChatSideTurn } from '@shared/types'
import type { Database } from '../store/database'

/** How many side chats a thread keeps; the ones left alone the longest go first. */
export const SIDE_CHAT_LIMIT = 20
/** An answer longer than this is kept cut short, so one runaway answer cannot bloat the database. */
export const SIDE_ANSWER_LIMIT = 100_000
/** How much of a side chat goes along with its next question; of a longer one, the newest part. */
export const SIDE_CONTEXT_LIMIT = 60_000

interface Row {
  id: string
  chat_id: string
  question: string
  answer: string
  asked_at: number
  message_id: string | null
  source_id: string | null
}

/**
 * The side chats (`/btw`) of each thread: questions about its conversation with their answers, which are no part of it.
 * OpenCode knows nothing of them, so they are kept here, as one row for each answered question. A write that fails never
 * fails the question. They go with their thread.
 */
export class SideChats {
  /** Side chats deleted while MDE runs: an answer that was still on its way must not bring one back. */
  private readonly removed = new Set<string>()

  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  /** The answered questions of all of a thread's side chats, or of one of them, oldest first. */
  list(threadId: string, chatId?: string): ChatSideTurn[] {
    return this.db.all<Row>(
      'SELECT id, chat_id, question, answer, asked_at, message_id, source_id FROM side_turn WHERE thread_id = ? AND chat_id = coalesce(?, chat_id) ORDER BY number',
      threadId, chatId ?? null,
    ).map((row) => ({
      id: row.id,
      chatId: row.chat_id,
      question: row.question,
      answer: row.answer,
      askedAt: row.asked_at,
      ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(row.source_id ? { sourceId: row.source_id } : {}),
    }))
  }

  /** Deletes one side chat. */
  remove(threadId: string, chatId: string): void {
    this.db.run('DELETE FROM side_turn WHERE thread_id = ? AND chat_id = ?', threadId, chatId)
    this.removed.add(chatId)
  }

  /** Deletes the side chats of every thread. */
  clear(): void {
    this.db.run('DELETE FROM side_turn')
  }

  /** Keeps an answered question, and gives it back as it is kept. Nothing is kept for a thread or side chat that is gone. */
  add(threadId: string, turn: Omit<ChatSideTurn, 'id' | 'askedAt'>): ChatSideTurn {
    const added: ChatSideTurn = { ...turn, id: randomUUID(), answer: turn.answer.slice(0, SIDE_ANSWER_LIMIT), askedAt: this.now() }
    if (this.removed.has(turn.chatId)) return added
    this.db.attempt('side chats', () => {
      this.db.run(
        `INSERT INTO side_turn (id, chat_id, thread_id, question, answer, asked_at, message_id, source_id)
          SELECT ?, ?, id, ?, ?, ?, ?, ? FROM thread WHERE id = ?`,
        added.id, added.chatId, added.question, added.answer, added.askedAt, added.messageId ?? null, added.sourceId ?? null, threadId,
      )
      this.db.run(
        `DELETE FROM side_turn WHERE thread_id = ? AND chat_id NOT IN (
          SELECT chat_id FROM side_turn WHERE thread_id = ? GROUP BY chat_id ORDER BY max(number) DESC LIMIT ?)`,
        threadId, threadId, SIDE_CHAT_LIMIT,
      )
    })
    return added
  }
}

type Said = Pick<ChatSideTurn, 'question' | 'answer'>

/** The newest questions and answers that fit the limit, oldest first. */
export function recentTurns<Turn extends Said>(turns: readonly Turn[], limit = SIDE_CONTEXT_LIMIT): Turn[] {
  let length = 0
  const kept: Turn[] = []
  for (const turn of [...turns].reverse()) {
    length += turn.question.length + turn.answer.length
    if (length > limit) break
    kept.unshift(turn)
  }
  return kept
}

const transcript = (turns: readonly Said[]): string =>
  turns.map(({ question, answer }) => `<user>\n${question}\n</user>\n<you>\n${answer}\n</you>`).join('\n')

/**
 * What OpenCode's own `/btw` puts before the question: it keeps the answer short and keeps the model from
 * using tools, which a side question must never do while the agent is at work in the same folder.
 */
export const SIDE_PREAMBLE = [
  'The user is asking a quick side question about the conversation so far.',
  'Answer directly and concisely in markdown from what you already know.',
  'Do not call any tools and do not take any actions.',
].join(' ')

/** The prompt for a question of a side chat, with what was said in it before (`earlier`, as `recentTurns` gives it). */
export function sidePrompt(earlier: readonly Said[], question: string): string {
  if (earlier.length === 0) return `${SIDE_PREAMBLE}\n${question}`
  return [
    SIDE_PREAMBLE,
    'It continues a side chat that is not part of the conversation. This is what was said in it before; the conversation may have moved on since, so go by how it stands now.',
    `<side-chat>\n${transcript(earlier)}\n</side-chat>`,
    `The question to answer now:\n${question}`,
  ].join('\n\n')
}

/**
 * What a thread continued from a side chat is told of it. `unfinished` is the request the agent was still working on in
 * the original: that turn is not in the copy, and this thread must not take it up by itself.
 */
export function sideChatNote(turns: readonly Said[], unfinished?: string): string {
  return [
    'Before this thread was made, the user had this side chat with you about the conversation above. It is background, not a request: wait for what the user asks next.',
    `<side-chat>\n${transcript(recentTurns(turns))}\n</side-chat>`,
    ...(unfinished?.trim()
      ? [`During the side chat, you were working on the request below in the original thread. That work goes on there and is not in the conversation above. Do not do it here unless the user asks.\n<request-in-original-thread>\n${unfinished.trim()}\n</request-in-original-thread>`]
      : []),
  ].join('\n\n')
}
