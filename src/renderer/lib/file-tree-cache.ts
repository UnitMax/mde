import type { FileRoot } from '@shared/ipc'
import type { Session } from '@shared/types'
import { fileRootKey } from './file-root'
import { ipcErrorMessage } from './ipc-error'
import type { FileTreeDirectoryState } from './file-tree'

const FRESH_MS = 5000
const MAX_ROOTS = 12

export class ExplorerCache {
  expanded = new Set<string>()
  scrollTop = 0
  focused: string | null = null
  lastFile?: string
  private directories = new Map<string, FileTreeDirectoryState>()
  private readonly updated = new Map<string, number>()
  private readonly pending = new Map<string, symbol>()
  private readonly listeners = new Set<() => void>()
  readonly failures = new Map<string, string>()

  constructor(private readonly root: FileRoot | null) {}

  snapshot = () => this.directories
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async load(path: string, force = false): Promise<void> {
    if (!this.root || this.pending.has(path)) return
    const timestamp = this.updated.get(path)
    if (!force && timestamp !== undefined && Date.now() - timestamp < FRESH_MS) return
    const request = Symbol()
    this.pending.set(path, request)
    try {
      const { entries, truncated } = await window.api.files.list({ ...this.root, path })
      if (this.pending.get(path) !== request) return
      this.updated.set(path, Date.now())
      const recovered = this.failures.delete(path)
      const old = this.directories.get(path)
      if (!recovered && old?.status === 'ready' && old.truncated === truncated &&
        old.entries.length === entries.length && old.entries.every((entry, index) =>
          entry.name === entries[index]?.name && entry.kind === entries[index]?.kind
        )) return
      const next = new Map(this.directories)
      next.set(path, { status: 'ready', entries, truncated })
      // A removed or replaced folder must not leave searchable descendants behind.
      const prefix = path ? path + '/' : ''
      const folders = new Set(entries.filter(entry => entry.kind === 'directory').map(entry => entry.name))
      for (const key of new Set([...next.keys(), ...this.pending.keys()])) {
        if (key === path || !key.startsWith(prefix) || folders.has(key.slice(prefix.length).split('/')[0]!)) continue
        this.pending.delete(key)
        next.delete(key)
        this.updated.delete(key)
        this.failures.delete(key)
      }
      this.directories = next
    } catch (reason) {
      if (this.pending.get(path) !== request) return
      const error = ipcErrorMessage(reason, 'Could not list folder.')
      this.directories = new Map(this.directories)
      if (this.directories.get(path)?.status === 'ready') this.failures.set(path, error)
      else this.directories.set(path, { status: 'error', error })
    } finally {
      if (this.pending.get(path) === request) this.pending.delete(path)
      this.listeners.forEach(listener => listener())
    }
  }
}

const roots = new Map<string, ExplorerCache>()
export function explorerCache(session: Session & { path?: string }, root: FileRoot | null): ExplorerCache {
  if (!root) return new ExplorerCache(null)
  const key = JSON.stringify([fileRootKey(root), session.kind, session.distro, root.directory ?? session.path])
  const cache = roots.get(key) ?? new ExplorerCache(root)
  roots.delete(key)
  roots.set(key, cache)
  if (roots.size > MAX_ROOTS) roots.delete(roots.keys().next().value!)
  return cache
}

export function clearExplorerCaches(): void {
  roots.clear()
}
