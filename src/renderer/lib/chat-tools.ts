import type { ChatMessage, ChatPart, ChatToolStatus } from '@shared/types'
import { displayPath, isSubagentCall, type MessageBlock } from '@/lib/chat'
import { countChanges, type DiffHunk, type DiffLine, type FileChange } from '@/lib/diff'
import { isShownView } from '@/lib/chat-views'

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

/** The kinds of tool call the chat knows how to draw; everything else is `other`. */
export type ToolKind =
  | 'read'
  | 'write'
  | 'edit'
  | 'patch'
  | 'shell'
  | 'grep'
  | 'glob'
  | 'list'
  | 'webfetch'
  | 'websearch'
  | 'todo'
  | 'question'
  | 'skill'
  | 'subagent'
  | 'execute'
  | 'lookup'
  | 'other'

// OpenCode renamed some tools (`bash` is now `shell`, `task` is `subagent`, `apply_patch` is `patch`), and
// conversations stored before keep the old names, so both are read as the same thing.
const KINDS: Record<string, ToolKind> = {
  read: 'read',
  write: 'write',
  edit: 'edit',
  multiedit: 'edit',
  patch: 'patch',
  apply_patch: 'patch',
  shell: 'shell',
  bash: 'shell',
  grep: 'grep',
  glob: 'glob',
  list: 'list',
  ls: 'list',
  webfetch: 'webfetch',
  fetch: 'webfetch',
  websearch: 'websearch',
  codesearch: 'websearch',
  todowrite: 'todo',
  todoread: 'todo',
  todo: 'todo',
  question: 'question',
  skill: 'skill',
  subagent: 'subagent',
  task: 'subagent',
  execute: 'execute',
  search: 'lookup',
}

export function toolKind(name: string): ToolKind {
  return KINDS[name.toLowerCase()] ?? 'other'
}

/** A tool's own name as words: `apply_patch` and `apply-patch` are "Apply patch". */
export function humanizeTool(name: string): string {
  const words = name.replace(/[_\-.]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase()
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : 'Tool'
}

export function toolInputOf(part: ToolPart): Record<string, unknown> {
  try {
    const value = JSON.parse(part.input) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function inputText(input: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return null
}

/** The file or folder a tool call is about, as its input names it. */
export function toolPath(part: ToolPart): string | null {
  return inputText(toolInputOf(part), 'path', 'filePath', 'file_path')
}

export function inputNumber(input: Record<string, unknown>, key: string): number | null {
  const value = input[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A path split at its last slash, so that the folder can be drawn dim and the file bright. */
export function splitPath(path: string): { dir: string; base: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  return { dir: path.slice(0, cut), base: path.slice(cut) }
}

/** A web address as its host and the rest, for a row that has little room; the whole address when it is not one. */
export function urlParts(url: string): { host: string; rest: string } {
  try {
    const parsed = new URL(url)
    const rest = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`
    return { host: parsed.host.replace(/^www\./, ''), rest }
  } catch {
    return { host: url, rest: '' }
  }
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

// ---------------------------------------------------------------------------------------------------------------
// Shell

export interface ShellInfo {
  command: string
  description: string | null
  workdir: string | null
  exitCode: number | null
  /** The command exited with something other than 0, or the tool failed. */
  failed: boolean
}

export function shellInfo(part: ToolPart, directory = ''): ShellInfo {
  const input = toolInputOf(part)
  const asked = inputText(input, 'workdir', 'cwd')
  // Only a folder other than the thread's own is worth saying.
  const workdir = asked && asked.replace(/[\\/]+$/, '') !== directory.replace(/[\\/]+$/, '') ? displayPath(asked, directory) : null
  const exitCode = part.exitCode ?? null
  return {
    command: inputText(input, 'command') ?? '',
    description: inputText(input, 'description'),
    workdir,
    exitCode,
    failed: part.status === 'error' || (exitCode !== null && exitCode !== 0),
  }
}

/**
 * A command's output as text. The escape character of a color code is dropped on its way here and leaves the rest
 * of it behind (`[32m`), so those remnants go too; a lone carriage return would draw over the line in a terminal
 * but is a line break here.
 */
export function shellOutput(output: string): string {
  return output.replace(/\r\n?/g, '\n').replace(/\[(?:\d{1,3}(?:;\d{1,3}){0,4})?[mKGHJ]/g, '').replace(/\n+$/, '')
}

// ---------------------------------------------------------------------------------------------------------------
// Read

export interface ReadLine {
  no: number
  text: string
}

export interface ReadView {
  lines: ReadLine[]
  /** What OpenCode said after the lines, such as that the file goes on. */
  notes: string[]
}

const NUMBERED_LINE = /^\s*(\d+)(?::|\|) ?(.*)$/
const WRAPPER_TAG = /^\s*<\/?(?:file|path|type|content|entries|directory)\b[^>]*>(?:[^<]*<\/(?:path|type)>)?\s*$/

/**
 * The lines a `read` call returned. OpenCode answers with a line saying what was read, then one line per line
 * of the file, each led by its number (`12: text`; older versions wrote `00012| text`), then maybe a note. Output
 * in any other shape (a folder's listing, an image, an error) returns null and is shown as it came.
 */
export function parseReadOutput(output: string): ReadView | null {
  const lines: ReadLine[] = []
  const notes: string[] = []
  let started = false
  for (const raw of output.replace(/\r\n?/g, '\n').split('\n')) {
    const numbered = NUMBERED_LINE.exec(raw)
    const last = lines[lines.length - 1]
    // A number only continues the file when it follows the one before; a note that happens to start with a digit does not.
    if (numbered && (last === undefined || Number(numbered[1]) === last.no + 1)) {
      lines.push({ no: Number(numbered[1]), text: numbered[2] ?? '' })
      started = true
      continue
    }
    if (!started || WRAPPER_TAG.test(raw) || !raw.trim()) continue
    notes.push(raw.trim())
  }
  return lines.length > 0 ? { lines, notes } : null
}

// ---------------------------------------------------------------------------------------------------------------
// Search

export interface GrepFile {
  path: string
  lines: { no: number | null; text: string }[]
}

export interface GrepView {
  /** How many matches OpenCode counted; null when it did not say. */
  matches: number | null
  files: GrepFile[]
  notes: string[]
}

/** The matches a `grep` call found, by file. Output in any other shape returns null. */
export function parseGrepOutput(output: string): GrepView | null {
  const text = output.replace(/\r\n?/g, '\n').trim()
  if (/^no (?:matches|files)\b/i.test(text)) return { matches: 0, files: [], notes: [] }
  const files: GrepFile[] = []
  const notes: string[] = []
  const loose: string[] = []
  let matches: number | null = null
  let current: GrepFile | null = null
  for (const raw of text.split('\n')) {
    const found = /^Found (\d+) (?:matches|match|files?)\b/i.exec(raw)
    if (found) {
      matches = Number(found[1])
      continue
    }
    const line = /^\s+Line (\d+): ?(.*)$/.exec(raw)
    if (line && current) {
      current.lines.push({ no: Number(line[1]), text: line[2] ?? '' })
      continue
    }
    if (!raw.trim()) continue
    const header = /^(\S.*):$/.exec(raw)
    if (header) {
      current = { path: header[1]!, lines: [] }
      files.push(current)
      continue
    }
    if (/^\(.*\)$/.test(raw.trim())) notes.push(raw.trim())
    else loose.push(raw.trim())
  }
  // A search that only listed the files has no lines under them.
  if (files.length === 0 && loose.length > 0 && loose.every((entry) => /[\\/]/.test(entry) || /\.\w+$/.test(entry))) {
    return { matches, files: loose.map((path) => ({ path, lines: [] })), notes }
  }
  if (files.length === 0) return null
  return { matches: matches ?? files.reduce((sum, file) => sum + file.lines.length, 0), files, notes }
}

/** The paths a `glob` call matched, one per line; none for "No files found". */
export function parseGlobOutput(output: string): string[] | null {
  const text = output.replace(/\r\n?/g, '\n').trim()
  if (!text || /^no files?\b/i.test(text)) return []
  const rows = text.split('\n').map((row) => row.trim()).filter(Boolean)
  const paths = rows.filter((row) => !/^\(.*\)$/.test(row))
  return paths.length > 0 ? paths : null
}

/** A search pattern as a regular expression for marking the matches; null when it is not a valid one. */
export function searchRegExp(pattern: string): RegExp | null {
  if (!pattern || pattern.length > 500) return null
  try {
    const regexp = new RegExp(pattern, 'gi')
    // A pattern that matches nothing at all would mark nothing and could loop on an empty match.
    return regexp.test('') ? null : new RegExp(pattern, 'gi')
  } catch {
    return null
  }
}

/** A line cut into runs, with the parts that matched the pattern marked. */
export function markMatches(text: string, regexp: RegExp | null): { text: string; match: boolean }[] {
  if (!regexp) return [{ text, match: false }]
  const runs: { text: string; match: boolean }[] = []
  let at = 0
  regexp.lastIndex = 0
  for (let found = regexp.exec(text); found && runs.length < 200; found = regexp.exec(text)) {
    if (found[0] === '') {
      regexp.lastIndex += 1
      continue
    }
    if (found.index > at) runs.push({ text: text.slice(at, found.index), match: false })
    runs.push({ text: found[0], match: true })
    at = found.index + found[0].length
  }
  if (at < text.length) runs.push({ text: text.slice(at), match: false })
  return runs.length > 0 ? runs : [{ text, match: false }]
}

export interface WebResult {
  title: string
  url: string
  snippet: string | null
}

/** The results of a web search, from the JSON OpenCode's search tool answers with; null for any other answer. */
export function parseWebSearch(output: string): WebResult[] | null {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    return null
  }
  const results = value && typeof value === 'object' ? (value as { results?: unknown }).results : undefined
  if (!Array.isArray(results)) return null
  const found: WebResult[] = []
  for (const entry of results.slice(0, 50)) {
    if (!entry || typeof entry !== 'object') continue
    const { url, title, excerpts, snippet } = entry as { url?: unknown; title?: unknown; excerpts?: unknown; snippet?: unknown }
    if (typeof url !== 'string' || !url) continue
    const excerpt = Array.isArray(excerpts) ? excerpts.find((item): item is string => typeof item === 'string' && item.trim() !== '') : undefined
    const text = excerpt ?? (typeof snippet === 'string' ? snippet : '')
    found.push({
      title: typeof title === 'string' && title.trim() ? title.trim() : urlParts(url).host,
      url,
      snippet: text.trim() ? text.replace(/\s+/g, ' ').trim() : null,
    })
  }
  return found
}

// ---------------------------------------------------------------------------------------------------------------
// To-do list and questions

export type TodoState = 'pending' | 'active' | 'done' | 'cancelled'

export interface TodoItem {
  text: string
  state: TodoState
  priority: 'high' | 'medium' | 'low' | null
}

export interface TodoView {
  items: TodoItem[]
  done: number
  /** The item being worked on, or else the first one waiting. */
  current: TodoItem | null
}

const TODO_STATES: Record<string, TodoState> = {
  pending: 'pending',
  in_progress: 'active',
  active: 'active',
  completed: 'done',
  done: 'done',
  cancelled: 'cancelled',
  canceled: 'cancelled',
}

/** The to-do list the agent wrote: every call writes the whole list, so this is the list as of that call. */
export function todoView(part: ToolPart): TodoView {
  const todos = toolInputOf(part).todos
  const items: TodoItem[] = []
  for (const entry of Array.isArray(todos) ? todos.slice(0, 100) : []) {
    if (!entry || typeof entry !== 'object') continue
    const { content, status, priority } = entry as { content?: unknown; status?: unknown; priority?: unknown }
    if (typeof content !== 'string' || !content.trim()) continue
    items.push({
      text: content.trim(),
      state: (typeof status === 'string' && TODO_STATES[status]) || 'pending',
      priority: priority === 'high' || priority === 'medium' || priority === 'low' ? priority : null,
    })
  }
  return {
    items,
    done: items.filter((item) => item.state === 'done').length,
    current: items.find((item) => item.state === 'active') ?? items.find((item) => item.state === 'pending') ?? null,
  }
}

export interface AnsweredQuestion {
  header: string | null
  question: string
  answers: string[]
}

/** The questions the agent asked with what the person answered to each, once they have. */
export function answeredQuestions(part: ToolPart): AnsweredQuestion[] {
  const asked = toolInputOf(part).questions
  const questions = (Array.isArray(asked) ? asked : []).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const { question, header } = entry as { question?: unknown; header?: unknown }
    if (typeof question !== 'string' || !question.trim()) return []
    return [{ question: question.trim(), header: typeof header === 'string' && header.trim() ? header.trim() : null }]
  })
  // The answers come in the metadata, in the order of the questions; older text-only output says them as "question"="answer".
  const fromText = new Map<string, string>()
  for (const pair of (part.output ?? '').matchAll(/"([^"\n]+)"="([^"\n]*)"/g)) fromText.set(pair[1]!, pair[2]!)
  return questions.map((entry, index) => {
    const answers = part.answers?.[index] ?? (fromText.has(entry.question) ? [fromText.get(entry.question)!] : [])
    return { ...entry, answers: answers.filter((answer) => answer !== '') }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Patches

/**
 * The files an `apply_patch` call changes, read from its `patchText`:
 * `*** Begin Patch`, then for each file `*** Add File:`, `*** Update File:` (maybe with `*** Move to:`) or
 * `*** Delete File:`, and the lines of the change led by a space, `-` or `+`, with `@@` between the pieces.
 */
export function patchFileChanges(part: ToolPart): FileChange[] | null {
  const text = toolInputOf(part).patchText
  if (typeof text !== 'string' || !text.includes('*** ')) return null
  const changes: FileChange[] = []
  let current: { path: string; action: FileChange['action']; hunks: DiffHunk[] } | null = null
  const finish = (): void => {
    if (!current) return
    const hunks = current.hunks.filter((hunk) => hunk.lines.length > 0)
    const stats = countChanges(hunks)
    changes.push({ path: current.path, action: current.action, hunks, numbered: false, ...stats })
    current = null
  }
  const rows = text.replace(/\r\n?/g, '\n').split('\n')
  // The text's last newline ends its last line; it does not start another one.
  if (rows[rows.length - 1] === '') rows.pop()
  for (const row of rows) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(row)
    if (header) {
      finish()
      const action = header[1] === 'Add' ? 'create' : header[1] === 'Delete' ? 'delete' : 'edit'
      current = { path: header[2]!.trim(), action, hunks: [{ lines: [] }] }
      continue
    }
    if (!current) continue
    const move = /^\*\*\* Move to: (.+)$/.exec(row)
    if (move) {
      current.path = move[1]!.trim()
      continue
    }
    if (row.startsWith('*** End Patch') || row.startsWith('*** Begin Patch')) {
      finish()
      continue
    }
    if (row.startsWith('@@')) {
      if (current.hunks[current.hunks.length - 1]!.lines.length > 0) current.hunks.push({ lines: [] })
      continue
    }
    if (row.startsWith('***')) continue
    const hunk = current.hunks[current.hunks.length - 1]!
    const sign = row[0]
    const line: DiffLine = sign === '+'
      ? { kind: 'add', text: row.slice(1) }
      : sign === '-'
        ? { kind: 'del', text: row.slice(1) }
        : { kind: 'context', text: sign === ' ' ? row.slice(1) : row }
    hunk.lines.push(line)
  }
  finish()
  return changes.length > 0 ? changes : null
}

// ---------------------------------------------------------------------------------------------------------------
// Thinking

function plainMarkdown(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function headingOf(line: string): string | null {
  const bold = /^\*\*([^*]+)\*\*[:.]?$/.exec(line.trim())
  const heading = /^#{1,4}\s+(.+)$/.exec(line.trim())
  const title = plainMarkdown((bold?.[1] ?? heading?.[1] ?? '').trim())
  return title ? (title.length > 120 ? `${title.slice(0, 119)}…` : title) : null
}

/*
 * These run on every token of a streamed reply, and a model's reasoning can be hundreds of KB, so they read lines from
 * the end they need without splitting all of the text.
 */

/** The first line of `text` for which `take` gives something, and what it gave. */
function firstLineOf<T>(text: string, take: (line: string) => T | null | undefined | ''): T | undefined {
  for (let start = 0; start <= text.length;) {
    const newline = text.indexOf('\n', start)
    const end = newline < 0 ? text.length : newline
    const value = take(text.slice(start, end))
    if (value) return value
    start = end + 1
  }
  return undefined
}

/** The last line of `text` for which `take` gives something, and what it gave. */
function lastLineOf<T>(text: string, take: (line: string) => T | null | undefined | ''): T | undefined {
  for (let end = text.length; end >= 0;) {
    // At 0 there is nothing before the line (and lastIndexOf would still look at index 0).
    const start = end === 0 ? 0 : text.lastIndexOf('\n', end - 1) + 1
    const value = take(text.slice(start, end))
    if (value) return value
    if (start === 0) return undefined
    end = start - 1
  }
  return undefined
}

/**
 * What a finished thought began with, for its row when it has no heading: the first sentence of its first line, without
 * markup. Most models think in plain prose ("The user wants…", "Let me check…"), which still says more than "Thought".
 */
export function reasoningLead(text: string, max = 120): string | null {
  const line = firstLineOf(text, plainMarkdown)
  if (!line) return null
  const sentence = /^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence
}

/** The heading a thought opens with, as the models that title their thoughts write it (`**Planning the change**`). */
export function reasoningTitle(text: string): string | null {
  return headingOf(firstLineOf(text, (line) => line.trim() && line) ?? '')
}

/** The latest line of `text` that is a heading. Only lines starting with `*` or `#` can be, and a search finds those. */
function latestHeading(text: string): string | null {
  // Lines are split at "\n" alone; the `m` flag would also start one after "\r" or "\u2028".
  const starts = Array.from(text.matchAll(/(?:^|\n)[^\S\n]*[*#]/g), (match) => match.index + (match[0].startsWith('\n') ? 1 : 0))
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const end = text.indexOf('\n', starts[index]!)
    const title = headingOf(text.slice(starts[index]!, end < 0 ? text.length : end))
    if (title) return title
  }
  return null
}

/**
 * What the thought is on, as one calm line for while it is still streaming. Only what is finished counts: the latest
 * heading whose line has ended, else the latest sentence that has ended. A line that is half written is left out, so the
 * result changes once per thought rather than once per token (and never reads as if it were being typed over).
 * Null until there is something finished to show.
 */
export function reasoningPreview(text: string, max = 160): string | null {
  // The last line is open until a newline closes it; of it, only the sentences that have ended are taken.
  const closed = text.slice(0, text.lastIndexOf('\n') + 1)
  const ended = /^[\s\S]*[.!?:](?=\s)/.exec(text.slice(closed.length))?.[0] ?? ''
  const heading = latestHeading(closed)
  if (heading) return heading
  const last = plainMarkdown(ended) || lastLineOf(closed, plainMarkdown)
  if (!last) return null
  const sentence = last.split(/(?<=[.!?])\s+/).filter(Boolean).pop() ?? last
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence
}

/** The first line of the words the agent wrote, without its markup, for a row that opens onto all of them. */
export function textHeadline(text: string, max = 160): string {
  const line = firstLineOf(text, plainMarkdown) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// ---------------------------------------------------------------------------------------------------------------
// Grouping

/** What a stretch of activity is counted as in the line that sums it up. */
export type ActivityCategory = 'thinking' | 'update' | 'read' | 'search' | 'list' | 'web' | 'write' | 'edit' | 'patch' | 'shell' | 'subagent' | 'question' | 'skill' | 'todo' | 'tool' | 'notice'
type ActivityNote = Extract<ChatMessage, { kind: 'note' }>
type ActivityPart = ChatPart | ActivityNote

export function activityCategory(part: ActivityPart): ActivityCategory {
  if (part.kind === 'note') return part.activity ?? 'notice'
  // Words the agent wrote on its way through the work, which only the compact layout folds into a group.
  if (part.kind === 'text') return 'update'
  if (part.kind !== 'tool') return 'thinking'
  switch (toolKind(part.name)) {
    case 'read':
      return 'read'
    case 'write':
      return 'write'
    case 'edit':
      return 'edit'
    case 'patch':
      return 'patch'
    case 'subagent':
      return 'subagent'
    case 'question':
      return 'question'
    case 'grep':
    case 'glob':
    case 'websearch':
    case 'lookup':
      return 'search'
    case 'list':
      return 'list'
    case 'webfetch':
      return 'web'
    case 'shell':
      return 'shell'
    case 'skill':
      return 'skill'
    case 'todo':
      return 'todo'
    default:
      return 'tool'
  }
}

const PHRASES: Record<ActivityCategory, (count: number, active: boolean) => string> = {
  thinking: (count, active) => (active ? 'thinking' : count > 1 ? `thought ${count} times` : 'thought'),
  update: (count, active) => (active ? 'writing an update' : count === 1 ? 'wrote an update' : `wrote ${count} updates`),
  read: (count, active) => `${active ? 'reading' : 'read'} ${plural(count, 'file')}`,
  search: (count, active) => `${active ? 'searching' : 'searched'} ${count === 1 ? 'once' : `${count} times`}`,
  list: (count, active) => `${active ? 'listing' : 'listed'} ${plural(count, 'folder')}`,
  web: (count, active) => `${active ? 'fetching' : 'fetched'} ${plural(count, 'page')}`,
  write: (count, active) => `${active ? 'writing' : 'wrote'} ${plural(count, 'file')}`,
  edit: (count, active) => `${active ? 'editing' : 'edited'} ${plural(count, 'file')}`,
  patch: (count, active) => `${active ? 'applying' : 'applied'} ${plural(count, 'patch', 'patches')}`,
  shell: (count, active) => `${active ? 'running' : 'ran'} ${plural(count, 'command')}`,
  subagent: (count, active) => `${active ? 'delegating' : 'delegated'} ${plural(count, 'task')}`,
  question: (_count, active) => (active ? 'asking for input' : 'received answers'),
  skill: (count, active) => `${active ? 'loading' : 'loaded'} ${plural(count, 'skill')}`,
  todo: (_count, active) => (active ? 'updating the to-do list' : 'updated the to-do list'),
  tool: (count, active) => `${active ? 'calling' : 'called'} ${plural(count, 'tool')}`,
  notice: (count) => `received ${plural(count, 'update')}`,
}

const CATEGORY_ORDER: ActivityCategory[] = ['thinking', 'update', 'read', 'search', 'list', 'web', 'write', 'edit', 'patch', 'shell', 'subagent', 'question', 'skill', 'tool', 'todo', 'notice']

/** The order beside the names of commands: what was changed says more than what was looked at. */
const QUIET_ORDER: ActivityCategory[] = ['write', 'edit', 'patch', ...CATEGORY_ORDER.filter((category) => !['write', 'edit', 'patch'].includes(category))]

const ACTIVE: ReadonlySet<ChatToolStatus> = new Set(['pending', 'running'])

export function isActiveTool(part: ChatPart): boolean {
  return part.kind === 'tool' && ACTIVE.has(part.status)
}

/** Whether a tool call ended badly: it failed, or it was a command that exited with an error. */
export function toolFailed(part: ActivityPart): boolean {
  if (part.kind !== 'tool') return false
  if (part.status === 'error') return true
  return toolKind(part.name) === 'shell' && part.exitCode !== undefined && part.exitCode !== 0
}

/**
 * One line that sums up a stretch of activity: "Read 4 files, searched 2 times and ran 3 commands". A kind of
 * work that is still going on is in the present tense, so the line is right while the agent works too.
 */
export function activitySummary(parts: readonly ActivityPart[], live = false, order: readonly ActivityCategory[] = CATEGORY_ORDER): string {
  const counts = new Map<ActivityCategory, { count: number; active: boolean }>()
  parts.forEach((part, index) => {
    const category = activityCategory(part)
    const entry = counts.get(category) ?? { count: 0, active: false }
    entry.count += category === 'tool' ? toolCount(part) : 1
    // The thought being written is the last part of a message that is still streaming.
    entry.active ||= part.kind === 'tool' ? isActiveTool(part) : part.kind === 'reasoning' && live && index === parts.length - 1
    counts.set(category, entry)
  })
  const phrases = order.flatMap((category) => {
    const entry = counts.get(category)
    return entry ? [PHRASES[category](entry.count, entry.active)] : []
  })
  const text = joinPhrases(phrases)
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : 'Activity'
}

/**
 * The kind of work under way, which decides how the mark that stands for it moves (see `WorkMark`): the model thinks,
 * something runs, it reads or looks things up, or it writes.
 */
export type WorkPattern = 'think' | 'run' | 'read' | 'write'

export function categoryWork(category: ActivityCategory): WorkPattern {
  switch (category) {
    case 'thinking':
      return 'think'
    case 'read':
    case 'search':
    case 'list':
    case 'web':
      return 'read'
    case 'write':
    case 'edit':
    case 'patch':
    case 'update':
    case 'todo':
      return 'write'
    default:
      return 'run'
  }
}


/** What a stretch of activity is doing at this moment, for its shut line while the agent is at it. */
export interface ActivityNow {
  /** Changes when the line should move on to the next action. */
  key: string
  verb: string
  subject: string | null
  work: WorkPattern
}

const NOW_VERBS: Record<ActivityCategory, string> = {
  thinking: 'Thinking',
  update: 'Writing an update',
  read: 'Reading',
  search: 'Searching',
  list: 'Listing',
  web: 'Fetching',
  write: 'Writing',
  edit: 'Editing',
  patch: 'Applying a patch',
  shell: 'Running',
  subagent: 'Delegating',
  question: 'Asking for input',
  skill: 'Loading',
  todo: 'Updating the to-do list',
  tool: 'Calling',
  notice: 'Working',
}

/** What a running step is about, in a few words: the command's name, the file, the pattern, the host. */
function nowSubject(part: ToolPart, category: ActivityCategory): string | null {
  const input = toolInputOf(part)
  switch (category) {
    case 'shell':
      return commandName(shellInfo(part).command)
    case 'read':
    case 'write':
    case 'edit':
    case 'list': {
      const path = toolPath(part)
      return path ? splitPath(path.replace(/[\\/]+$/, '')).base || path : null
    }
    case 'search':
      return inputText(input, 'pattern', 'query')
    case 'web': {
      const url = inputText(input, 'url')
      return url ? urlParts(url).host : null
    }
    case 'subagent':
      return inputText(input, 'description')
    case 'skill':
      return inputText(input, 'name')
    case 'tool':
      return toolNames(part)[0] ?? humanizeTool(part.name)
    default:
      return null
  }
}

/**
 * The one thing these steps are doing now: the latest running step, the thought or update still being written at
 * their end, or thinking when nothing runs (the pause between two rounds of steps, while the model writes the next).
 */
export function activityNow(parts: readonly ActivityPart[]): ActivityNow {
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index]!
    if (part.kind !== 'tool' || !isActiveTool(part)) continue
    const category = activityCategory(part)
    return { key: part.id, verb: NOW_VERBS[category], subject: nowSubject(part, category), work: categoryWork(category) }
  }
  const last = parts[parts.length - 1]
  if (last?.kind === 'text') return { key: `update:${parts.length - 1}`, verb: NOW_VERBS.update, subject: null, work: 'write' }
  // One thought after another, or the pause after one, is still the same "Thinking": the line stays put.
  return { key: 'thinking', verb: NOW_VERBS.thinking, subject: null, work: 'think' }
}

/** Words in front of the command that only change how it runs. */
const COMMAND_WRAPPERS = new Set(['sudo', 'doas', 'env', 'time', 'nohup', 'exec', 'command', 'builtin', 'nice', 'ionice', 'timeout', 'stdbuf'])
/** Steps of a chain that only set up for the command that follows. */
const COMMAND_SETUP = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'unset', 'source', '.', 'true', ':'])
/** Programs whose first word after them says more than the program itself: `git status`, `npm test`. */
const COMMAND_SUBCOMMANDS = new Set([
  'apt', 'apt-get', 'brew', 'bun', 'bunx', 'cargo', 'composer', 'deno', 'docker', 'dotnet', 'gh', 'git', 'go', 'helm', 'kubectl',
  'npm', 'npx', 'pip', 'pip3', 'pnpm', 'poetry', 'podman', 'systemctl', 'terraform', 'uv', 'uvx', 'wsl', 'yarn',
])
/** Subcommands that are themselves followed by what is run: `npm run build`. */
const COMMAND_RUNNERS = new Set(['run', 'exec', 'x', 'dlx'])
/** How many commands a line shows before it says how many more there are. */
export const COMMANDS_SHOWN = 3

/** The first words of a piece of shell, with quotes taken off and a word that holds one cut short; enough for its name. */
function leadingWords(text: string, count: number): string[] {
  const words: string[] = []
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? '')
    if (words.length >= count) break
  }
  return words
}

/**
 * What a command runs, as a person would name it: the program, without its folder, the settings and wrappers in front of
 * it (`FOO=1 sudo /usr/bin/python3 x.py` is `python3`), and with the subcommand for programs that have them (`git
 * status`, `npm run build`). In a chain (`cd app && npm test`) the first step that does more than set up is named.
 * Null when there is nothing to name.
 */
export function commandName(command: string): string | null {
  const firstLine = command.split('\n').find((line) => line.trim() && !line.trim().startsWith('#')) ?? ''
  let fallback: string | null = null
  for (const segment of firstLine.split(/&&|\|\||;|\|/)) {
    const words = leadingWords(segment.trim().replace(/^[({\s]+/, ''), 12)
    while (words.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || COMMAND_WRAPPERS.has(words[0]!))) words.shift()
    // A wrapper's own options (`sudo -u me`, `timeout 30`) stand between it and the command.
    while (words.length > 1 && (words[0]!.startsWith('-') || /^\d+[smhd]?$/.test(words[0]!))) words.shift()
    const program = words[0]?.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')
    if (!program) continue
    if (COMMAND_SETUP.has(program)) {
      fallback ??= program
      continue
    }
    const plain = (word: string | undefined): word is string => word !== undefined && /^[a-z][\w:.-]*$/i.test(word)
    const name = [program]
    if (COMMAND_SUBCOMMANDS.has(program) && plain(words[1])) {
      name.push(words[1])
      if (COMMAND_RUNNERS.has(words[1]) && plain(words[2])) name.push(words[2])
    }
    return name.join(' ')
  }
  return fallback
}

/**
 * How many tools a step called: each call of a Code Mode script (`execute`), which runs several in one step, or else
 * the step itself.
 */
function toolCount(part: ActivityPart): number {
  return part.kind === 'tool' && part.calls && part.calls.length > 0 ? part.calls.length : 1
}

/**
 * The names of the tools a step called that is not one of the agent's own kinds of work: each call of a Code Mode
 * script (`mde.show_view`), or the tool's own name. A script that has not called anything yet names nothing.
 */
function toolNames(part: Extract<ActivityPart, { kind: 'tool' }>): string[] {
  if (part.calls && part.calls.length > 0) return part.calls.map((call) => call.tool)
  return toolKind(part.name) === 'execute' ? [] : [part.name]
}

/** A command or tool a stretch ran, as its line shows it: the name, and how it ended. */
export interface CommandResult {
  /** Stays the same while the result does. One that failed and then passed is another entry, so the line changes it over. */
  key: string
  name: string
  /** The icon it belongs to, which turns red with it. */
  icon: 'command' | 'tool'
  /** What went wrong ("exit 1", "failed"), or null when it went well. */
  problem: string | null
  /** How many different commands the entry stands for: `vitest` on two files is one entry of two. */
  count: number
  /** How long the longest of them took, in milliseconds. */
  durationMs: number
  /** The commands in full. */
  full: string[]
}

/** The commands and tools a finished step ran, in full and by name; none for a step that ran neither, or still runs. */
function ranBy(part: ActivityPart): { full: string; name: string }[] {
  if (part.kind !== 'tool' || isActiveTool(part)) return []
  const category = activityCategory(part)
  if (category === 'shell') {
    const command = shellInfo(part).command.trim()
    // What fetches and runs a program (`npx vitest`) says nothing about it.
    return [{ full: command, name: commandName(command)?.replace(/^(?:npx|bunx|uvx) /, '') ?? 'command' }]
  }
  return category === 'tool' ? toolNames(part).map((name) => ({ full: name, name })) : []
}

/** Whether the line of a stretch shows this step by its name and result rather than counting it. */
export function isCommandStep(part: ActivityPart): boolean {
  return ranBy(part).length > 0
}

/** The last file a command names, without its folder. */
function commandFile(command: string): string | null {
  return Array.from(command.matchAll(/(?:^|[\s/\\'"=])([\w.-]+\.[a-z]\w*)(?=$|[\s'":])/gi), (match) => match[1]!).pop() ?? null
}

/**
 * What the commands and tools among these steps came to. Only the latest run of a command counts, so one that failed
 * and passes now has passed. Failures come first, each on its own and with its file where the same program ran on
 * several; what went well is one entry a name. Otherwise they are in the order they were first run.
 */
export function commandResults(parts: readonly ActivityPart[]): CommandResult[] {
  const latest = new Map<string, { name: string; icon: CommandResult['icon']; problem: string | null; durationMs: number }>()
  for (const part of parts) {
    for (const { full, name } of ranBy(part)) {
      const tool = part as Extract<ActivityPart, { kind: 'tool' }>
      const problem = !toolFailed(tool) ? null : tool.exitCode ? `exit ${tool.exitCode}` : 'failed'
      latest.set(full, { name, icon: activityCategory(part) === 'shell' ? 'command' : 'tool', problem, durationMs: tool.durationMs ?? 0 })
    }
  }
  const runs = Array.from(latest, ([full, run]) => ({ full, ...run }))
  const entries = new Map<string, CommandResult>()
  for (const run of runs) {
    const shared = runs.some((other) => other !== run && other.name === run.name)
    const file = run.problem && shared ? commandFile(run.full) : null
    const name = file ? `${run.name} ${file}` : run.name
    const key = `${run.problem ?? 'ok'}:${name}`
    const entry = entries.get(key)
    if (entry) {
      entry.count += 1
      entry.durationMs = Math.max(entry.durationMs, run.durationMs)
      entry.full.push(run.full)
    } else entries.set(key, { key, name, icon: run.icon, problem: run.problem, count: 1, durationMs: run.durationMs, full: [run.full] })
  }
  const results = Array.from(entries.values())
  return [...results.filter((entry) => entry.problem), ...results.filter((entry) => !entry.problem)]
}

/**
 * The entries a line shows when there is room for `count`, in their order: failures before anything else, then what took
 * longest, which is what a person waits for (tests, builds).
 */
export function pickCommands(results: readonly CommandResult[], count: number): CommandResult[] {
  const ranked = [...results].sort((a, b) => Number(b.problem !== null) - Number(a.problem !== null) || b.durationMs - a.durationMs)
  const picked = new Set(ranked.slice(0, count))
  return results.filter((entry) => picked.has(entry))
}

/**
 * Everything a line does not name, as counts: "edited 2 files and read 9 files". Thoughts are left out unless there is
 * nothing else; null when the names say it all.
 */
export function quietSummary(parts: readonly ActivityPart[]): string | null {
  const rest = parts.filter((part) => !isCommandStep(part))
  const work = rest.filter((part) => activityCategory(part) !== 'thinking')
  if (work.length > 0) return activitySummary(work, false, QUIET_ORDER)
  return rest.length > 0 && rest.length === parts.length ? activitySummary(rest) : null
}

/** What an icon at the start of a line stands for. */
export type ActivityIcon = 'command' | 'tool' | 'edit' | 'subagent' | 'web' | 'search' | 'read' | 'skill' | 'todo' | 'question' | 'said' | 'notice' | 'thought'

/** The kinds in the order their icons stand, which is also which of them go first when there are too many. */
const ICON_ORDER: ActivityIcon[] = ['command', 'edit', 'subagent', 'tool', 'web', 'search', 'read', 'skill', 'todo', 'question', 'said', 'notice']
/** The most icons one line has. */
export const ACTIVITY_ICONS_SHOWN = 5

function activityIcon(category: ActivityCategory): ActivityIcon {
  switch (category) {
    case 'thinking':
      return 'thought'
    case 'update':
      return 'said'
    case 'list':
      return 'read'
    case 'write':
    case 'patch':
      return 'edit'
    case 'shell':
      return 'command'
    default:
      return category
  }
}

/** The icons of a stretch, one for each kind of work in it. A thought has one only where there is nothing else. */
export function activityIcons(parts: readonly ActivityPart[]): ActivityIcon[] {
  const kinds = new Set(parts.map((part) => activityIcon(activityCategory(part))))
  const icons = ICON_ORDER.filter((kind) => kinds.has(kind)).slice(0, ACTIVITY_ICONS_SHOWN)
  return icons.length > 0 ? icons : ['thought']
}

/** "a", "a and b", "a, b and c". */
function joinPhrases(phrases: readonly string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? ''
  return `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`
}

/** A tool call that is drawn as a card of its own rather than as one row among others: a file change or an answered question. */
export function isFeaturedTool(part: ChatPart): boolean {
  if (part.kind !== 'tool') return false
  if (isShownView(part)) return true
  const kind = toolKind(part.name)
  if (part.status === 'error') return false
  if (kind === 'edit' || kind === 'write') return true
  if (kind === 'patch') return part.status === 'completed' && patchFileChanges(part) !== null
  if (kind === 'question') return part.status === 'completed' && answeredQuestions(part).some((entry) => entry.answers.length > 0)
  return false
}

/** A step of a group: the part, its index in its message, and which message when a group reaches over several. */
export type ActivityItem = { part: ActivityPart; index: number; messageId?: string }

export type RenderBlock =
  | Exclude<MessageBlock, { kind: 'part' }>
  | { kind: 'part'; part: ChatPart; index: number }
  | { kind: 'activity'; items: ActivityItem[]; index: number; live?: boolean; flat?: boolean }

type ActivityBlock = Extract<RenderBlock, { kind: 'activity' }>

/** How the compact layout is set up. */
export interface CompactOptions {
  /** Draw the text the agent writes between its steps instead of folding it into the line (the Inbox setting "Text between steps"). */
  showText?: boolean
  /** Draw subagents as their cards, as Every step does, instead of folding them into the line (the "Subagents" switch). */
  showSubagents?: boolean
}

/** One step of the agent (an assistant message) as the compact layout sees it. */
export interface FlowStep {
  id: string
  parts: readonly ChatPart[]
  /** The agent is at this step now: it is writing it, or has written it and is at work on what comes next. */
  live: boolean
  /** A routine notification interleaved with the assistant's work. Its parts are empty. */
  note?: ActivityNote
}

/** Whether a part is work the agent did, as against words it wrote: a tool call, or a thought. */
function isWork(part: ChatPart): boolean {
  return part.kind === 'tool' || (part.kind === 'reasoning' && part.text.trim() !== '')
}

/**
 * Whether a part is a question the agent asked the person, or a view it showed them. Either is said to the person,
 * so the compact layout draws it, with the words that lead up to it, rather than folding it among the work.
 */
function isQuestion(part: ChatPart): boolean {
  return part.kind === 'tool' && (toolKind(part.name) === 'question' || isShownView(part))
}

/**
 * The texts of a stretch that are the agent talking its way through its work rather than saying something to the
 * person, as `step:part` keys: those with more work after them. Thoughts and further words do not count, but a text
 * with a thought after it and nothing more is talking too (it thought on after it). A question is not more work: the
 * words just before it are what it asks about.
 */
function talkingTexts(steps: readonly FlowStep[]): Set<string> {
  const talking = new Set<string>()
  // What comes next, looking back from the end: no tool call, a question, or other work; and whether a thought is first.
  let next: 'none' | 'question' | 'work' = 'none'
  let thought = false
  for (let stepIndex = steps.length - 1; stepIndex >= 0; stepIndex--) {
    const step = steps[stepIndex]!
    if (step.note) {
      if (step.note.activity === 'shell' || step.note.activity === 'skill') [next, thought] = ['work', false]
      continue
    }
    for (let index = step.parts.length - 1; index >= 0; index--) {
      const part = step.parts[index]!
      if (part.kind === 'tool') [next, thought] = [isQuestion(part) ? 'question' : 'work', false]
      else if (part.kind === 'reasoning') thought ||= part.text.trim() !== ''
      else if (part.kind === 'text' && part.text.trim() && (next === 'work' || (next === 'none' && thought))) talking.add(`${stepIndex}:${index}`)
    }
  }
  return talking
}

/**
 * The compact layout of consecutive steps of the agent, with nothing from the person between them. Everything that is
 * not said to the person is folded into one group per stretch, however short: thoughts and tool calls, and also the
 * words the agent wrote on its way, since models often think out loud in their text rather than in their thinking.
 * What is drawn as it is: the answer (the text after the last piece of work), and each question the agent asked with
 * the words that lead up to it (the text since the last tool call before it), which the question is usually about.
 * A question ends the stretch, so the work before it and the work after the answer are two lines. All other tools join
 * the group, including file changes and subagents; their full views remain inside it. A stretch runs on across the
 * steps: the agent starts a new step for every round of tool calls, so a turn is many steps, and its activity should
 * still read as one line. The group is drawn in the step where it starts, and the steps that contributed the rest draw
 * whatever else they hold (an empty one draws nothing). Returns the blocks to draw by step.
 *
 * With `showText`, no words are folded: every text the agent wrote is drawn as it is, and ends the stretch before it,
 * so only the thoughts and tool calls between the texts fold into their lines.
 *
 * With `showSubagents`, subagents are drawn as their cards (those started together as one group) and end the stretch
 * before them, as a text does; they still count as work, so plain compact folds the words before them.
 */
export function compactFlow(steps: readonly FlowStep[], options: CompactOptions = {}): Map<string, RenderBlock[]> {
  const talking = options.showText ? new Set<string>() : talkingTexts(steps)
  const plan = new Map<string, RenderBlock[]>()
  let open: ActivityBlock | null = null
  let last: RenderBlock | null = null
  let live = false
  for (const [stepIndex, step] of steps.entries()) {
    const blocks: RenderBlock[] = []
    plan.set(step.id, blocks)
    if (step.note) {
      if (!open) {
        open = { kind: 'activity', items: [], index: 0, live: false }
        blocks.push(open)
      }
      open.items.push({ part: step.note, index: 0, messageId: step.id })
      last = open
      continue
    }
    live = step.live
    for (const [index, part] of step.parts.entries()) {
      // Empty text or thinking has nothing to show yet, and does not end the stretch.
      if ((part.kind === 'text' || part.kind === 'reasoning') && !part.text.trim()) continue
      if (options.showSubagents && isSubagentCall(part)) {
        open = null
        const previous = blocks[blocks.length - 1]
        if (previous?.kind === 'subagents' && previous === last) previous.parts.push(part)
        else {
          const group: RenderBlock = { kind: 'subagents', parts: [part], index }
          blocks.push(group)
          last = group
        }
        continue
      }
      if (!isQuestion(part) && (isWork(part) || talking.has(`${stepIndex}:${index}`))) {
        if (!open) {
          open = { kind: 'activity', items: [], index, live: false }
          blocks.push(open)
        }
        open.items.push({ part, index, messageId: step.id })
        last = open
        continue
      }
      open = null
      const shown: RenderBlock = { kind: 'part', part, index }
      blocks.push(shown)
      last = shown
    }
  }
  // The group the agent is at the end of is live while the agent is at its last step.
  if (live && last?.kind === 'activity') last.live = true
  return plan
}

function sameBlock(a: RenderBlock, b: RenderBlock): boolean {
  if (a.kind === 'part' && b.kind === 'part') return a.part === b.part && a.index === b.index
  if (a.kind === 'subagents' && b.kind === 'subagents') {
    return a.index === b.index && a.parts.length === b.parts.length && a.parts.every((part, index) => part === b.parts[index])
  }
  if (a.kind === 'activity' && b.kind === 'activity') {
    return (
      a.index === b.index &&
      a.live === b.live &&
      a.items.length === b.items.length &&
      a.items.every((item, index) => item.part === b.items[index]!.part && item.index === b.items[index]!.index && item.messageId === b.items[index]!.messageId)
    )
  }
  return false
}

/** Whether two layouts of a message draw the same thing, so that the earlier one can stay and the message is not drawn again. */
export function samePlan(a: readonly RenderBlock[], b: readonly RenderBlock[]): boolean {
  return a.length === b.length && a.every((block, index) => sameBlock(block, b[index]!))
}

/**
 * The compact layout of a whole conversation, by the id of each assistant message: runs of consecutive steps are laid
 * out together (`compactFlow`), including routine notifications. Other notes and user messages end a run. A layout that is the same as the one
 * in `previous` is that one, so that a message whose layout did not change is not drawn again as the conversation streams.
 *
 * `liveId` is the agent's newest step while the agent is at work. Its activity is live whether or not the step is
 * finished: the agent finishes a step with every round of tool calls and takes a moment to start the next, and a line
 * that stopped for each of those moments would look done many times before it is. Only when it is in the last run,
 * though: with a message from the person or a note after it, the agent is no longer at that work.
 *
 * The run the agent is at work in keeps its words as they are (`showText`), whatever the options: a text it writes on
 * its way would otherwise show while it is the last thing written and fold away as soon as the next tool call starts,
 * a flash on every step. They fold with the rest once the turn is over.
 */
export function compactPlans(
  messages: readonly ChatMessage[],
  liveId: string | undefined,
  previous?: ReadonlyMap<string, RenderBlock[]>,
  options: CompactOptions = {},
): Map<string, RenderBlock[]> {
  const plans = new Map<string, RenderBlock[]>()
  let run: FlowStep[] = []
  const flush = (last = false): void => {
    const steps = last ? run : run.map((step) => (step.live ? { ...step, live: false } : step))
    const working = last && steps.some((step) => step.live)
    for (const [id, blocks] of compactFlow(steps, working ? { ...options, showText: true } : options)) {
      const before = previous?.get(id)
      plans.set(id, before && samePlan(before, blocks) ? before : blocks)
    }
    run = []
  }
  for (const message of messages) {
    if (message.kind === 'assistant') run.push({ id: message.id, parts: message.parts, live: message.id === liveId })
    else if (message.kind === 'note' && message.activity && message.tone === 'info' && !message.goal && !message.compaction) {
      run.push({ id: message.id, parts: [], live: false, note: message })
    }
    else flush()
  }
  flush(true)
  return plans
}

/** The tool calls a step made, each call of a Code Mode script counted on its own. */
export function stepToolCalls(parts: readonly ChatPart[]): number {
  return parts.reduce((sum, part) => sum + (part.kind === 'tool' ? toolCount(part) : 0), 0)
}

export interface TurnFolds {
  /** The turn each folded message belongs to, by message id: the id of the message that began the turn. */
  turnOf: Map<string, string>
  /** How many tool calls each turn made, by the id of the message that began it. */
  tools: Map<string, number>
  /** What a message of a shut turn still draws: the answer, if it holds some of it, and nothing else. */
  folded: Map<string, RenderBlock[]>
  /** The turns, by the id of the message that began them, that have anything to fold away; the others need no toggle. */
  foldable: Set<string>
}

/** A group of nothing but routine notifications (OpenCode updating its instructions, say). */
function onlyNotes(block: RenderBlock): boolean {
  return block.kind === 'activity' && block.items.length > 0 && block.items.every((item) => item.part.kind === 'note')
}

/**
 * The compact layout of finished turns that are shut under their "Worked for" line, as Codex shows them: only the
 * answer stays, the text after the last thing that is not text, and the rest of the turn (its compact lines, the
 * questions it asked on the way) waits behind the line. `starts` are the ids of the messages that began a finished
 * turn; a turn runs from there to the next message from the person or the next goal note, as `turnStats` counts it.
 * Only the messages `plans` lays out are folded, so a note about how a run ended stays. A folded layout that is the
 * same as the one in `previous` is that one, so a message that did not change is not drawn again as the
 * conversation streams.
 */
export function turnFolds(
  messages: readonly ChatMessage[],
  plans: ReadonlyMap<string, readonly RenderBlock[]>,
  starts: ReadonlySet<string>,
  previous?: TurnFolds,
): TurnFolds {
  const folds: TurnFolds = { turnOf: new Map(), tools: new Map(), folded: new Map(), foldable: new Set() }
  let start: string | null = null
  let members: string[] = []
  const close = (): void => {
    if (start === null) return
    const blocks = members.flatMap((id) => (plans.get(id) ?? []).map((block) => ({ id, block })))
    // Routine notifications written after the answer (OpenCode updating its instructions) fold away, but they are not
    // what the answer is measured from: the answer is the text before them, after the last other thing that is not text.
    let end = blocks.length
    while (end > 0 && onlyNotes(blocks[end - 1]!.block)) end -= 1
    let cut = end
    while (cut > 0) {
      const block = blocks[cut - 1]!.block
      if (block.kind !== 'part' || block.part.kind !== 'text') break
      cut -= 1
    }
    const answer = new Set(blocks.slice(cut, end).map((entry) => entry.block))
    // A view the agent drew (show_view) is something it shows the person, like its answer, so a shut turn keeps it too.
    for (const { block } of blocks) if (block.kind === 'part' && isShownView(block.part)) answer.add(block)
    // Only what came before the answer makes the turn worth opening: routine notes after it fold away all the same, but
    // a reply followed by one (OpenCode updating its instructions, even days later) has nothing to show when opened.
    if (blocks.slice(0, end).some((entry) => !answer.has(entry.block))) folds.foldable.add(start)
    for (const id of members) {
      const kept = blocks.filter((entry) => entry.id === id && answer.has(entry.block)).map((entry) => entry.block)
      const before = previous?.folded.get(id)
      folds.turnOf.set(id, start)
      folds.folded.set(id, before && samePlan(before, kept) ? before : kept)
    }
    start = null
    members = []
  }
  for (const message of messages) {
    if (message.kind === 'user' || (message.kind === 'note' && message.goal !== undefined)) {
      close()
      if (starts.has(message.id)) start = message.id
      continue
    }
    if (start === null || !plans.has(message.id)) continue
    members.push(message.id)
    if (message.kind === 'assistant') folds.tools.set(start, (folds.tools.get(start) ?? 0) + stepToolCalls(message.parts))
  }
  close()
  return folds
}
