import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { File as FileIcon, GitBranch, Search, SlidersHorizontal, TextSearch } from 'lucide-react'
import type { ChatFileEntry, ChatSearchHit, InboxFolder, InboxThread } from '@shared/types'
import { searchTerms, type SearchTerms } from '@shared/text-search'
import { formatChord, type ShortcutId } from '@shared/shortcuts'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { InboxStatusBadge } from '@/components/InboxPanel'
import { useConversations } from '@/components/inbox/InboxSearchResults'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { SearchMarks } from '@/components/inbox/SearchMarks'
import { ThreadRenameDialog, useThreadRename } from '@/components/inbox/ThreadRename'
import { changeTheme } from '@/lib/apply-settings'
import { matchEntries, startingThreads, titleQuality } from '@/lib/go-anywhere'
import { appActions, threadActions, type GoAction } from '@/lib/go-anywhere-actions'
import { inboxFolderLabel, inboxThreadAsks, inboxThreadFolder, inboxThreadHome, inboxThreadListed, isInboxThreadSnoozed, isInboxThreadUnread, shortAge } from '@/lib/inbox'
import { filePickerRows } from '@/lib/inbox-file-picker'
import { goToThread } from '@/lib/inbox-navigation'
import { useInboxLock } from '@/lib/inbox-root'
import { conversationMatches, findQuery, rowPassage, titleMatches } from '@/lib/inbox-search'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { settingEntries } from '@/lib/settings-index'
import { notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxFind } from '@/store/inbox-find'
import { useInboxHistory } from '@/store/inbox-history'
import { useInboxSearch } from '@/store/inbox-search'
import { useInboxView } from '@/store/inbox-view'
import { isShortcut, useShortcutKeys } from '@/store/shortcuts'
import { useTerminalPlace } from '@/store/terminal-place'
import { useWorkspace } from '@/store/workspace'
import { getTerminalSettings } from '@/terminal/terminal-settings'
import { APPLICATION_THEMES, getApplicationTheme } from '@/theme/themes'

const RESULTS_ID = 'go-anywhere-results'
/** The longest query the main process takes. */
const QUERY_LIMIT = 200
/** As the file picker: typing waits this long for the next key before OpenCode is asked. */
const FILE_DELAY_MS = 80
/** How many of each kind are listed; the best come first, and one more letter does more than a longer list. */
const ROWS = { threads: 6, actions: 6, settings: 4, themes: 5, files: 5, conversations: 5 } as const

interface FilesOf {
  place: { threadId: string } | { folderId: string }
  rootId: string
}

interface Row {
  key: string
  icon: ReactNode
  content: ReactNode
  /** At the row's end: a state, a key, a page. */
  end?: ReactNode
  /** A second line under the first. */
  below?: ReactNode
  /** It answers an earlier query while its own is on its way, so Enter does not take it. */
  stale?: boolean
  current?: boolean
  run: () => void | Promise<unknown>
}

interface Group {
  id: string
  label: string
  rows: Row[]
}

/**
 * Go anywhere (Ctrl+O): one box for the threads, what can be done, the settings, the files and what was written in the
 * conversations. Before anything is typed it offers the threads that were open last, so Ctrl+O Enter goes back to the
 * one before, and lists every action with its key.
 */
export function GoAnywhere({ open, onOpenChange, files, onGoToFile }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Whose files are searched and where one opens; null when there are none. */
  files: FilesOf | null
  onGoToFile: () => void
}): JSX.Element {
  const [renaming, setRenaming] = useState<InboxThread | null>(null)
  // Where the keyboard was, and goes back to before anything is done: what is done may move it on from there.
  const from = useRef<HTMLElement | null>(null)
  const chosen = useRef(false)
  useLayoutEffect(() => { if (open) chosen.current = false }, [open])

  const choose = (run: Row['run']): void => {
    chosen.current = true
    flushSync(() => onOpenChange(false))
    if (from.current?.isConnected) from.current.focus({ preventScroll: true })
    const failed = (reason: unknown): void => notifyActionError({ label: 'Not done', title: ipcErrorMessage(reason, 'That did not work.') })
    try {
      void Promise.resolve(run()).catch(failed)
    } catch (reason) {
      failed(reason)
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="go-anywhere"
          showCloseButton={false}
          // Its top stays where it is while the list under it grows and shrinks.
          className="top-[12vh] w-[calc(100vw-2rem)] max-w-[37rem] translate-y-0 overflow-hidden rounded-2xl border-line p-0 [animation:mde-menu-in_110ms_ease-out] motion-reduce:animate-none"
          // The field takes the keyboard by itself, once it has noted where it was.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            // What was chosen decides who has the keyboard; closed without a choice, it goes back.
            event.preventDefault()
            if (!chosen.current && from.current?.isConnected) from.current.focus({ preventScroll: true })
          }}
        >
          <DialogTitle className="sr-only">Go anywhere</DialogTitle>
          <DialogDescription className="sr-only">Type to find a thread, an action, a setting, a file or a message, and press Enter.</DialogDescription>
          <Box files={files} from={from} onChoose={choose} onGoToFile={onGoToFile} onRename={setRenaming} />
        </DialogContent>
      </Dialog>
      {renaming && <RenameThread key={renaming.id} thread={renaming} onDone={() => setRenaming(null)} />}
    </>
  )
}

function RenameThread({ thread, onDone }: { thread: InboxThread; onDone: () => void }): JSX.Element {
  const rename = useThreadRename(thread)
  const opened = useRef(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => rename.start(), [])
  useEffect(() => {
    if (rename.renaming) opened.current = true
    else if (opened.current) onDone()
    // Only its opening and closing count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rename.renaming])
  return <ThreadRenameDialog thread={thread} rename={rename} />
}

interface FileAnswer {
  query: string
  entries: ChatFileEntry[]
  error: string | null
}

/** The files OpenCode finds. The answer before stays until the next one is there, so the list does not blink. */
function useFiles(query: string, files: FilesOf | null): FileAnswer | null {
  const [answer, setAnswer] = useState<FileAnswer | null>(null)
  const placeRef = useRef(files?.place)
  placeRef.current = files?.place
  const rootId = files?.rootId
  useEffect(() => {
    if (!query || rootId === undefined) {
      setAnswer(null)
      return undefined
    }
    let current = true
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.chat.files({ ...placeRef.current!, query, search: true }))
        .then(
          (entries) => { if (current) setAnswer({ query, entries, error: null }) },
          (error: unknown) => { if (current) setAnswer({ query, entries: [], error: ipcErrorMessage(error, 'The files could not be searched.') }) },
        )
    }, FILE_DELAY_MS)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [query, rootId])
  return answer
}

function Key({ id }: { id: ShortcutId }): JSX.Element | null {
  const { keys, platform } = useShortcutKeys()
  const chord = keys[id][0]
  if (chord === undefined) return null
  return <kbd className="rounded-[5px] border border-line-strong px-1.5 font-sans text-[11px] leading-[17px] text-fg-subtle">{formatChord(chord, platform)}</kbd>
}

const ICON = 'h-[15px] w-[15px] shrink-0'

/** Shows what was typed in the thread list's own search, which has room for every result. */
function searchInList(query: string): void {
  useTerminalPlace.getState().uncover()
  useInboxView.getState().setThreadListHidden(false)
  useInboxSearch.getState().setQuery(query)
  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="inbox-search-field"]')?.focus())
}

function Box({ files, from, onChoose, onGoToFile, onRename }: {
  files: FilesOf | null
  from: { current: HTMLElement | null }
  onChoose: (run: Row['run']) => void
  onGoToFile: () => void
  onRename: (thread: InboxThread) => void
}): JSX.Element {
  const locked = useInboxLock()
  const allThreads = useWorkspace((state) => state.inboxThreads)
  const selectedId = useWorkspace((state) => state.selectedInboxThreadId)
  const platform = useWorkspace((state) => state.platform?.platform)
  const folders = useInboxChat((state) => state.folders)
  const recent = useInboxHistory((state) => state.recent)
  const threads = locked ? [] : allThreads
  const [typed, setTyped] = useState('')
  const query = typed.trim()
  const terms = useMemo(() => searchTerms(query), [query])
  const [includeParked] = useState(() => getTerminalSettings().searchParkedThreads)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const before = document.activeElement
    if (before !== inputRef.current) from.current = before instanceof HTMLElement && before !== document.body ? before : null
    inputRef.current?.focus()
  }, [from])

  const thread = threads.find((item) => item.id === selectedId) ?? null
  const ofThread = thread ? threadActions(thread, () => onRename(thread)) : []
  const ofApp = appActions({ locked, thread, goToFile: files ? onGoToFile : null })
  const settings = useMemo(() => settingEntries(platform), [platform])
  const fileAnswer = useFiles(query, files)
  const conversations = useConversations(query, includeParked, null)

  const actionRow = (action: GoAction): Row => ({
    key: `action:${action.id}`,
    icon: action.project ? <ProjectIcon icon={action.project.icon} name={action.project.name} size="title" /> : <action.icon aria-hidden className={cn(ICON, 'text-fg-subtle')} strokeWidth={1.75} />,
    content: <SearchMarks text={action.title} terms={terms} />,
    end: action.shortcut && <Key id={action.shortcut} />,
    run: action.run,
  })

  const threadRow = (item: InboxThread, prefix: string, hint?: string): Row => ({
    key: `${prefix}:${item.id}`,
    icon: <ThreadIcon thread={item} folders={folders} />,
    content: <ThreadTitle thread={item} terms={terms} hint={hint} />,
    end: <ThreadEnd thread={item} open={item.id === selectedId} />,
    current: item.id === selectedId,
    run: () => goToThread(item.id),
  })

  const groups: Group[] = []
  const group = (id: string, label: string, rows: Row[]): void => { if (rows.length > 0) groups.push({ id, label, rows }) }
  let hidden = 0

  if (!terms) {
    const start = startingThreads(threads, recent, selectedId)
    group('recent', 'Recent threads', start.recent.map((item) => threadRow(item, 'thread')))
    group('needs', 'Needs you', start.needsYou.map((item) => threadRow(item, 'thread')))
    group('thread', 'This thread', ofThread.filter((action) => !action.typedOnly).map(actionRow))
    group('app', locked ? 'Actions' : 'Everywhere', ofApp.filter((action) => !action.typedOnly).map(actionRow))
  } else {
    // What is known at once, the kind with the best match first; what is asked for comes below and never moves it.
    const listed = threads.filter(inboxThreadListed)
    const found = [...titleMatches(listed, folders, terms), ...titleMatches(threads.filter((item) => !inboxThreadListed(item)), folders, terms)]
    const actions = matchEntries([...ofApp, ...ofThread], terms)
    const pages = matchEntries(settings, terms)
    const current = getTerminalSettings().theme
    const themes = matchEntries(APPLICATION_THEMES.map((theme) => ({ title: theme.label, keywords: `theme ${theme.mode}`, theme })), terms)
      // Of equals the one in use comes last: choosing it would do nothing.
      .sort((a, b) => b.quality - a.quality || Number(a.entry.theme.id === current) - Number(b.entry.theme.id === current))
    hidden = Math.max(0, found.length - ROWS.threads)
    const kinds = [
      {
        quality: found[0] ? titleQuality(found[0].thread.customTitle ?? found[0].thread.title, terms) ?? 1 : 0,
        id: 'threads', label: 'Threads', rows: found.slice(0, ROWS.threads).map((match) => threadRow(match.thread, 'thread', match.hint)),
      },
      { quality: actions[0]?.quality ?? 0, id: 'actions', label: 'Actions', rows: actions.slice(0, ROWS.actions).map(({ entry }) => actionRow(entry)) },
      {
        // Doing something is meant more often than setting it up: "terminal" shows the terminal first, then its settings.
        quality: (pages[0]?.quality ?? 0) - 1, id: 'settings', label: 'Settings', rows: pages.slice(0, ROWS.settings).map(({ entry }): Row => ({
          key: `setting:${entry.section}:${entry.setting ?? ''}`,
          icon: <SlidersHorizontal aria-hidden className={cn(ICON, 'text-fg-subtle')} strokeWidth={1.75} />,
          content: <SearchMarks text={entry.title} terms={terms} />,
          end: <span className="text-xs text-fg-subtle">{entry.page ?? 'Settings'}</span>,
          run: () => useWorkspace.getState().openSettings(entry.section, entry.setting),
        })),
      },
      {
        quality: themes[0]?.quality ?? 0, id: 'themes', label: 'Themes', rows: themes.slice(0, ROWS.themes).map(({ entry: { theme } }): Row => ({
          key: `theme:${theme.id}`,
          icon: <ThemeDot id={theme.id} />,
          content: <SearchMarks text={theme.label} terms={terms} />,
          end: <span className="text-xs text-fg-subtle">{theme.id === current ? 'In use' : theme.mode === 'dark' ? 'Dark' : 'Light'}</span>,
          current: theme.id === current,
          run: () => changeTheme(theme.id),
        })),
      },
    ]
    for (const kind of kinds.sort((a, b) => b.quality - a.quality)) group(kind.id, kind.label, kind.rows)

    group('files', 'Files', filePickerRows(fileAnswer?.entries ?? [], fileAnswer?.query ?? '').slice(0, ROWS.files).map((file) => ({
      key: `file:${file.path}`,
      icon: <FileIcon aria-hidden className={cn(ICON, 'text-fg-subtle')} strokeWidth={1.75} />,
      content: <SearchMarks text={file.name} terms={terms} />,
      end: file.folder && <span className="block max-w-56 truncate text-xs text-fg-subtle" title={file.path}>{file.folder.slice(0, -1)}</span>,
      stale: fileAnswer?.query !== query,
      run: () => {
        useTerminalPlace.getState().uncover()
        useWorkspace.getState().openFile(files!.rootId, file.path)
      },
    })))

    const written = conversations.query ? conversationMatches(conversations.answer, threads) : []
    hidden += Math.max(0, (conversations.answer?.matched ?? 0) - ROWS.conversations)
    group('conversations', 'In conversations', written.slice(0, ROWS.conversations).map(({ thread: item, hits }): Row => {
      const hit = hits[0]!
      return {
        ...threadRow(item, 'text'),
        content: <ThreadTitle thread={item} terms={terms} />,
        below: <Passage hit={hit} terms={terms} />,
        stale: conversations.query !== query,
        run: () => {
          useTerminalPlace.getState().uncover()
          useWorkspace.getState().selectInboxThread(item.id)
          useInboxFind.getState().ask({ threadId: item.id, query: findQuery(query, hit), messageId: hit.messageId })
        },
      }
    }))
    if (hidden > 0) {
      group('more', 'More', [{
        key: 'more',
        icon: <TextSearch aria-hidden className={cn(ICON, 'text-fg-subtle')} strokeWidth={1.75} />,
        content: 'Show every thread found in the thread list',
        run: () => searchInList(query),
      }])
    }
  }

  const rows = groups.flatMap((item) => item.rows)
  // The highlighted row is the one that was moved to while it is there, otherwise the first.
  const [moved, setMoved] = useState<{ query: string; key: string } | null>(null)
  const index = Math.max(0, moved?.query === query ? rows.findIndex((row) => row.key === moved.key) : 0)
  const active = rows[index]

  const follow = useRef(false)
  useLayoutEffect(() => {
    if (!follow.current) return
    follow.current = false
    // The first row brings its heading with it.
    if (index === 0) listRef.current?.scrollTo({ top: 0 })
    else document.getElementById(`go-anywhere-${index}`)?.scrollIntoView({ block: 'nearest' })
  }, [index])
  useEffect(() => { listRef.current?.scrollTo({ top: 0 }) }, [query])

  const move = useCallback((to: number): void => {
    const next = rows[(to + rows.length) % rows.length]
    if (!next) return
    follow.current = true
    setMoved({ query, key: next.key })
  }, [rows, query])

  const answer = conversations.answer
  const reading = !locked && terms !== null && answer !== null && answer.indexed < answer.total
  const settled = terms === null
    || ((locked || (conversations.query === query && !answer?.reading)) && (files === null || fileAnswer?.query === query))
  const problems = terms ? [conversations.error, fileAnswer?.error].filter(Boolean) as string[] : []
  let at = 0

  return (
    <>
      <div className="flex h-[50px] items-center gap-3 border-b border-line px-4">
        <Search aria-hidden className="h-[18px] w-[18px] shrink-0 text-fg-subtle" strokeWidth={1.75} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          data-testid="go-anywhere-field"
          aria-label="Go anywhere"
          aria-expanded="true"
          aria-controls={RESULTS_ID}
          aria-activedescendant={active ? `go-anywhere-${index}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={locked ? 'Find a setting or do something' : 'Go to a thread, file or setting, or do something'}
          value={typed}
          onChange={(event) => setTyped(event.target.value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, QUERY_LIMIT))}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            // Its own key again goes on down the list.
            if (event.key === 'ArrowDown' || isShortcut(event.nativeEvent, 'switcher')) {
              event.preventDefault()
              move(index + 1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              move(index - 1)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (active && !active.stale) onChoose(active.run)
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-subtle"
        />
      </div>
      <div
        ref={listRef}
        id={RESULTS_ID}
        role="listbox"
        aria-label="Results"
        className="max-h-[min(25rem,calc(80vh-6rem))] overflow-y-auto px-2 pb-2 pt-1"
        // The keyboard stays in the field.
        onMouseDown={(event) => event.preventDefault()}
      >
        {groups.map((item) => (
          <div key={item.id} role="group" aria-label={item.label} data-testid={`go-anywhere-${item.id}`}>
            <div aria-hidden className="px-[9px] pb-1 pt-2 text-[11.5px] font-medium leading-4 text-fg-subtle">{item.label}</div>
            {item.rows.map((row) => {
              const place = at++
              const on = place === index
              return (
                <button
                  key={row.key}
                  type="button"
                  tabIndex={-1}
                  id={`go-anywhere-${place}`}
                  role="option"
                  aria-selected={on}
                  aria-current={row.current || undefined}
                  data-testid="go-anywhere-row"
                  data-key={row.key}
                  onClick={() => onChoose(row.run)}
                  onPointerMove={(event) => {
                    // A row sliding under a pointer at rest is not pointed at.
                    if (!on && (event.movementX !== 0 || event.movementY !== 0)) setMoved({ query, key: row.key })
                  }}
                  className={cn('flex w-full cursor-default gap-2.5 rounded-[7px] px-[9px] text-left text-[13px] leading-5', row.below ? 'py-1.5' : 'h-8 items-center', on ? 'menu-highlight text-fg' : 'text-fg/85')}
                >
                  <span className={cn('flex w-4 shrink-0 items-center justify-center', row.below && 'h-5')}>{row.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="min-w-0 flex-1 truncate">{row.content}</span>
                      {row.end && <span className="shrink-0">{row.end}</span>}
                    </span>
                    {row.below && <span className="block truncate text-xs leading-[17px] text-fg-subtle">{row.below}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        ))}
        {problems.map((problem) => <p key={problem} role="alert" className="px-[9px] py-2 text-xs text-danger">{problem}</p>)}
        {rows.length === 0 && problems.length === 0 && (
          <p data-testid="go-anywhere-empty" className="px-6 py-12 text-center text-[13px] text-fg-muted [overflow-wrap:anywhere]">
            {settled ? <>Nothing found for “{query}”</> : 'Searching…'}
          </p>
        )}
        {reading && <p className="px-[9px] pt-2 text-xs tabular-nums text-fg-subtle">Reading conversations, {answer.indexed} of {answer.total}</p>}
      </div>
      <span aria-live="polite" className="sr-only">{terms && settled ? `${rows.length} ${rows.length === 1 ? 'result' : 'results'}` : ''}</span>
    </>
  )
}

function ThreadIcon({ thread, folders }: { thread: InboxThread; folders: readonly InboxFolder[] }): JSX.Element {
  const folder = inboxThreadFolder(thread, folders)
  return <ProjectIcon icon={folder?.icon} name={folder?.name ?? inboxFolderLabel(inboxThreadHome(thread))} size="title" />
}

/** The title and, faint after it, what it was found by when the title does not say. */
function ThreadTitle({ thread, terms, hint }: { thread: InboxThread; terms: SearchTerms | null; hint?: string | undefined }): JSX.Element {
  const title = thread.customTitle ?? thread.title
  const branch = hint !== undefined && thread.branch === hint
  return (
    <>
      <span className={cn(isInboxThreadUnread(thread) && 'font-semibold text-fg')}><SearchMarks text={title} terms={terms} /></span>
      {hint !== undefined && (
        <span className="ml-2 text-xs text-fg-subtle">
          {branch && <GitBranch aria-hidden className="mr-1 inline h-3 w-3 align-[-2px]" />}
          <SearchMarks text={hint} terms={terms} />
        </span>
      )}
    </>
  )
}

/** A state worth knowing, or else how long ago something happened. */
function ThreadEnd({ thread, open }: { thread: InboxThread; open: boolean }): JSX.Element {
  const place = open ? 'Open' : thread.archived ? 'Parked' : isInboxThreadSnoozed(thread) ? 'Snoozed' : null
  if (place) return <span className="text-xs text-fg-subtle">{place}</span>
  if (thread.woke || inboxThreadAsks(thread) || ['working', 'attention', 'error'].includes(thread.status)) return <InboxStatusBadge thread={thread} hideDone />
  return <span className="text-xs tabular-nums text-fg-subtle">{shortAge(thread.lastActivityAt)}</span>
}

function Passage({ hit, terms }: { hit: ChatSearchHit; terms: SearchTerms | null }): JSX.Element {
  return <>{hit.role === 'user' && 'You: '}<SearchMarks text={rowPassage(hit)} terms={terms} /></>
}

/** A theme as a dot: its ground with its accent in it. */
function ThemeDot({ id }: { id: (typeof APPLICATION_THEMES)[number]['id'] }): JSX.Element {
  const { bg, accent, lineStrong } = getApplicationTheme(id).application
  return (
    <span aria-hidden className="flex h-[15px] w-[15px] items-center justify-center rounded-full border" style={{ backgroundColor: bg, borderColor: lineStrong }}>
      <span className="h-[7px] w-[7px] rounded-full" style={{ backgroundColor: accent }} />
    </span>
  )
}
