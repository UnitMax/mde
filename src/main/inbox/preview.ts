import { lastReplyPreview } from '@shared/reply-preview'
import type { InboxThread } from '@shared/types'
import type { OpenCodeServiceClient } from '../opencode/service/client'
import { parseMessagesPage } from '../opencode/service/parse'

/** The newest messages read to find the last reply; a turn of many tool calls still ends in one of them. */
const PAGE_SIZE = 20
/** A page too big for the client is asked again with this many. */
const SMALL_PAGE_SIZE = 3

/** Reads the thread's newest messages from its OpenCode service and returns the preview of its last reply. */
export async function readThreadPreview(client: Pick<OpenCodeServiceClient, 'request'>, thread: Pick<InboxThread, 'id' | 'target'>): Promise<string | null> {
  const read = async (limit: number): Promise<string | null> => {
    const answer = await client.request(thread.target, 'session.message.list', {
      params: { sessionID: thread.id },
      query: { limit: String(limit), order: 'desc' },
    })
    return lastReplyPreview(parseMessagesPage(answer, false, limit).messages)
  }
  try {
    return await read(PAGE_SIZE)
  } catch (error) {
    // Twenty messages with long tool output can be more than the client takes; the last few still have the reply.
    if (error instanceof Error && error.message === 'The OpenCode service sent more data than MDE accepts.') return read(SMALL_PAGE_SIZE)
    throw error
  }
}
