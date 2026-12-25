import type { ChatDraftKey, HostTarget } from './types'

/** What MDE keeps on this computer that says something about the person or their work, counted and in bytes. */
export interface StoredData {
  /** Unsent messages, a thread's own ones too, with the copies of their files. */
  drafts: { count: number; files: number; bytes: number }
  sideChats: { count: number; threads: number; bytes: number }
  /** Titles, previews and review decisions; the conversations are OpenCode's. */
  threads: { count: number; bytes: number }
  todo: { tasks: number; automations: number; bytes: number }
  /** The MDE browser's own storage, and how many opened pages its history has. */
  browser: { pages: number; bytes: number }
  /** How many API keys and passwords are saved, by where they are set. */
  keys: { reviewer: number; sandboxes: number }
  /** Whole copies of damaged data that MDE set aside and never reads again. */
  damaged: DamagedCopy[]
  sandboxes: number
}

export interface DamagedCopy {
  name: string
  bytes: number
}

/** One unsent message as the list of what is stored shows it. */
export interface StoredDraftSize {
  key: ChatDraftKey
  /** The start of the text. */
  preview: string
  files: number
  attachmentName?: string
  bytes: number
  /** The project of a new thread's draft. */
  folderId?: string
  /** Only known for a new thread's draft. */
  updatedAt?: number
}

/**
 * OpenCode's data folder in one place it runs. `stopped` is a WSL distribution that is not running, which is not started
 * only to measure it; `unknown` is a folder that is not there or could not be read.
 */
export interface OpenCodeData {
  target: HostTarget
  state: 'measured' | 'stopped' | 'unknown'
  bytes: number
}
