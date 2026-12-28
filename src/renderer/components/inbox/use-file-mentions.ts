import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fileMentionTokens, fileTriggerAt, type FileTrigger } from '@shared/file-mentions'
import type { ChatFileEntry } from '@shared/types'

/** Typing in a name waits this long for a pause before the project is searched. */
const FILE_SEARCH_MS = 60
/** A path is checked against the project once typing has paused this long. */
const FILE_CHECK_MS = 300
/** A path that was not there when it was checked is looked for again after this long, since an agent may have made it since. */
const FILE_MISSING_RECHECK_MS = 5000
/** What was found about the paths a message writes after an `@`, by path. */
type CheckedFiles = ReadonlyMap<string, { exists: boolean; at: number }>
const NO_CHECKED: CheckedFiles = new Map()
const NO_FILES: readonly ChatFileEntry[] = []

/** The project whose files are offered: that of a folder a thread is to start in, or of a thread. */
export type FileScope = { folderId: string } | { threadId: string }

export interface FileMentions {
  /** The `@word` at the caret, or null. */
  trigger: FileTrigger | null
  /** The files and folders that fit it, best first. */
  entries: readonly ChatFileEntry[]
  /** What `entries` was asked for, which is behind the word while its own answer is on the way. */
  entriesFor: string | null
  /** The parts of a text that name a file or folder of the project. */
  ranges: (text: string) => { from: number; to: number }[]
  /** Notes that the project has this path, so that it is marked at once. */
  found: (path: string) => void
}

/**
 * The `@path` mentions of a message being written: the files that fit the word at the caret, and which of the paths
 * in the text the project has. `cursor` is where the caret is, with the text that was measured in.
 */
export function useFileMentions({ scope, text, cursor, enabled = true }: {
  scope?: FileScope
  text: string
  cursor: { text: string; at: number } | null
  /** False while the word at the caret is something else, such as a command. */
  enabled?: boolean
}): FileMentions {
  const scopeKey = scope ? ('folderId' in scope ? `folder:${scope.folderId}` : `thread:${scope.threadId}`) : null
  const place = useRef(scope)
  place.current = scope
  const trigger = useMemo(
    () => (enabled && scopeKey && cursor?.text === text ? fileTriggerAt(text, cursor.at) : null),
    [enabled, scopeKey, cursor, text],
  )
  const [results, setResults] = useState<{ scope: string; query: string; entries: ChatFileEntry[] } | null>(null)
  const query = trigger?.query ?? null
  useEffect(() => {
    if (query === null || !scopeKey) {
      setResults(null)
      return undefined
    }
    let current = true
    // The list stays as it was until the answer for the longer word arrives, so it does not blink while typing.
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.chat.files({ ...place.current!, query }))
        .catch((): ChatFileEntry[] => [])
        .then((entries) => { if (current) setResults({ scope: scopeKey, query, entries }) })
    }, FILE_SEARCH_MS)
    return () => { current = false; window.clearTimeout(timer) }
  }, [query, scopeKey])
  // What the project is known to have of the paths the message writes: they are marked as files in the text, and
  // the sender attaches them. A path that is still being typed is not asked about.
  const [checked, setChecked] = useState<{ scope: string; paths: CheckedFiles }>({ scope: '', paths: NO_CHECKED })
  const known = checked.scope === scopeKey ? checked.paths : NO_CHECKED
  const remember = (found: ReadonlyMap<string, boolean>): void => {
    const at = Date.now()
    // What was found belongs to the place it was asked of; another place starts over.
    setChecked((current) => {
      const paths = new Map(current.scope === scopeKey ? current.paths : NO_CHECKED)
      for (const [path, exists] of found) paths.set(path, { exists, at })
      return { scope: scopeKey ?? '', paths }
    })
  }
  useEffect(() => {
    if (!scopeKey || !text.includes('@')) return undefined
    const caret = cursor?.text === text ? cursor.at : -1
    const now = Date.now()
    const unknown = [...new Set(fileMentionTokens(text)
      .filter((token) => !(caret >= token.start && caret <= token.end))
      .map((token) => token.path))]
      .filter((path) => {
        const entry = known.get(path)
        return !entry || (!entry.exists && now - entry.at > FILE_MISSING_RECHECK_MS)
      })
      .slice(0, 20)
    if (unknown.length === 0) return undefined
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.chat.checkFiles({ ...place.current!, paths: unknown }))
        .catch((): ChatFileEntry[] => [])
        .then((found) => {
          const existing = new Set(found.map((entry) => entry.path))
          remember(new Map(unknown.map((path) => [path, existing.has(path)])))
        })
    }, FILE_CHECK_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, cursor, scopeKey, known])
  const ranges = useCallback(
    (value: string) => fileMentionTokens(value)
      .filter((token) => known.get(token.path)?.exists)
      .map((token) => ({ from: token.start, to: token.end })),
    [known],
  )
  const here = trigger && results?.scope === scopeKey ? results : null
  return {
    trigger,
    entries: here?.entries ?? NO_FILES,
    entriesFor: here?.query ?? null,
    ranges,
    found: (path) => remember(new Map([[path, true]])),
  }
}
