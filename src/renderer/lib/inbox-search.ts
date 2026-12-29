import type { ChatSearchHit, ChatSearchResponse, InboxFolder, InboxThread } from '@shared/types'
import { foldCase, matchTerms, type SearchTerms } from '@shared/text-search'
import { inboxFolderLabel, inboxThreadFolder, inboxThreadHome } from '@/lib/inbox'

/** A thread found by what is known about it in the window: its title first, then its project, branch and model. */
export interface TitleMatch {
  thread: InboxThread
  /** What matched when the title alone does not say why the thread is listed. */
  hint?: string
}

interface Field {
  text: string
  folded: string
}

const field = (text: string): Field => ({ text, folded: foldCase(text) })

/** A thread's own fields, folded once: a changed thread is a new object. The first is the title the list shows. */
const ownFields = new WeakMap<InboxThread, Field[]>()

function fieldsOf(thread: InboxThread): Field[] {
  let fields = ownFields.get(thread)
  if (!fields) {
    fields = [
      thread.customTitle ?? thread.title,
      ...(thread.customTitle ? [thread.title] : []),
      ...(thread.branch ? [thread.branch] : []),
      ...(thread.model ? [`${thread.model.providerId}/${thread.model.id}`] : []),
    ].map(field)
    ownFields.set(thread, fields)
  }
  return fields
}

/** Any match in the title counts more than the best one outside it. */
const TITLE = 10

/** The threads that have every word somewhere, those with all of them in the title first, then the best match, then the newest. */
export function titleMatches(threads: readonly InboxThread[], folders: readonly InboxFolder[], terms: SearchTerms): TitleMatch[] {
  const projects = new Map<string, Field>()
  const projectOf = (thread: InboxThread): Field => {
    const key = `${thread.folderId}\0${thread.worktree?.repository ?? ''}\0${thread.directory}`
    let project = projects.get(key)
    if (!project) {
      project = field(inboxThreadFolder(thread, folders)?.name ?? inboxFolderLabel(inboxThreadHome(thread)))
      projects.set(key, project)
    }
    return project
  }
  const found: Array<TitleMatch & { quality: number }> = []
  for (const thread of threads) {
    const [title, ...others] = fieldsOf(thread) as [Field, ...Field[]]
    const match = matchTerms(title.folded, terms)
    if (match) {
      found.push({ thread, quality: TITLE + match.quality })
      continue
    }
    const fields = [...others, projectOf(thread)]
    const missing = terms.words.filter((word) => !title.folded.includes(word))
    if (!missing.every((word) => fields.some((item) => item.folded.includes(word)))) continue
    const hint = fields.find((item) => missing.some((word) => item.folded.includes(word)))!
    found.push({ thread, hint: hint.text, quality: terms.words.length - missing.length })
  }
  return found
    .sort((a, b) => b.quality - a.quality || b.thread.lastActivityAt - a.thread.lastActivityAt || (a.thread.id < b.thread.id ? 1 : -1))
    .map(({ thread, hint }) => (hint === undefined ? { thread } : { thread, hint }))
}

/** A thread with messages that match. */
export interface ConversationMatch {
  thread: InboxThread
  hits: ChatSearchHit[]
  hitCount: number
}

/** The answer with its threads, in the order it is given; a thread that is no longer in the list is left out. */
export function conversationMatches(answer: ChatSearchResponse | null, threads: readonly InboxThread[]): ConversationMatch[] {
  if (!answer) return []
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  return answer.results.flatMap(({ threadId, hits, hitCount }) => {
    const thread = byId.get(threadId)
    return thread && hits.length > 0 ? [{ thread, hits, hitCount }] : []
  })
}

/** How much of what comes before the match a row shows, so that the match is in its first line. */
const ROW_BEFORE = 28

/** The passage as a row of the list shows it: from a few words before the match. */
export function rowPassage(hit: ChatSearchHit): string {
  const { before, match, after } = hit
  if (before.length <= ROW_BEFORE) return before + match + after
  const tail = before.slice(-ROW_BEFORE)
  const space = tail.indexOf(' ')
  return `…${space === -1 || space === tail.length - 1 ? tail : tail.slice(space + 1)}${match}${after}`
}

/** What the thread's own search bar looks for: the query as typed when the message has it, otherwise the word it was found by. */
export function findQuery(query: string, hit: ChatSearchHit): string {
  const typed = query.trim().replace(/\s+/g, ' ')
  return foldCase(typed) === foldCase(hit.match) ? typed : hit.match
}
