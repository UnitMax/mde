import { useMemo } from 'react'
import { create } from 'zustand'
import {
  ariaChord, chordOf, formatChord, parseShortcutOverrides, resolveShortcuts, shortcutOverrides,
  type KeyPress, type ShortcutId, type ShortcutKeys, type ShortcutOverrides,
} from '@shared/shortcuts'
import type { HostPlatform } from '@shared/types'
import { useWorkspace } from '@/store/workspace'
import { windowSettings } from '@/lib/window-settings'

export const SHORTCUTS_STORAGE_KEY = 'mde.shortcuts'

function stored(): ShortcutOverrides {
  try {
    return parseShortcutOverrides(JSON.parse(windowSettings.getItem(SHORTCUTS_STORAGE_KEY) ?? '{}'))
  } catch {
    return {}
  }
}

interface ShortcutState {
  /** What the person changed; everything else keeps the keys it comes with. */
  overrides: ShortcutOverrides
  /** Settings waits for the keys of a new shortcut: no shortcut does anything until it has them. */
  recording: boolean
  setKeys: (keys: ShortcutKeys) => void
  setRecording: (recording: boolean) => void
}

export const useShortcuts = create<ShortcutState>((set, get) => ({
  overrides: stored(),
  recording: false,
  setKeys: (keys) => {
    const overrides = shortcutOverrides(shortcutPlatform(), keys)
    set({ overrides })
    try { windowSettings.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(overrides)) } catch { /* Kept until MDE closes. */ }
    sendShortcuts()
  },
  setRecording: (recording) => {
    if (get().recording === recording) return
    set({ recording })
    void window.api?.shortcuts?.setRecording(recording)
  },
}))

/** Hands the changes to the main process, which catches some of the keys itself. */
export function sendShortcuts(): void {
  void window.api?.shortcuts?.set(useShortcuts.getState().overrides)
}

export function shortcutPlatform(): HostPlatform {
  return useWorkspace.getState().platform?.platform ?? 'win32'
}

let resolved: { platform: HostPlatform; overrides: ShortcutOverrides; keys: ShortcutKeys } | null = null

function keysFor(platform: HostPlatform, overrides: ShortcutOverrides): ShortcutKeys {
  if (resolved?.platform !== platform || resolved.overrides !== overrides) {
    resolved = { platform, overrides, keys: resolveShortcuts(platform, overrides) }
  }
  return resolved.keys
}

export function shortcutKeys(): ShortcutKeys {
  return keysFor(shortcutPlatform(), useShortcuts.getState().overrides)
}

type PageKeyEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> &
  Partial<Pick<KeyboardEvent, 'type' | 'code' | 'isComposing'>>

export function pressOf(event: PageKeyEvent): KeyPress {
  return { key: event.key, code: event.code, control: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey }
}

/** Whether a key press in the page is one of the command's keys. */
export function isShortcut(event: PageKeyEvent, id: ShortcutId): boolean {
  if ((event.type !== undefined && event.type !== 'keydown') || event.isComposing || useShortcuts.getState().recording) return false
  const chord = chordOf(pressOf(event))
  return chord !== null && shortcutKeys()[id].includes(chord)
}

export interface ShortcutLabel {
  /** Its first key, as text: Ctrl+N, or ⌘N on a Mac. Empty while it has none. */
  text: string
  /** The same for the end of a tooltip: ` (Ctrl+N)`, or nothing. */
  hint: string
  /** For `aria-keyshortcuts`; undefined while it has none. */
  aria: string | undefined
}

function labelOf(id: ShortcutId, platform: HostPlatform, keys: ShortcutKeys): ShortcutLabel {
  const text = keys[id][0] === undefined ? '' : formatChord(keys[id][0], platform)
  return { text, hint: text && ` (${text})`, aria: keys[id].map(ariaChord).join(' ') || undefined }
}

/** The keys in force and the platform they are for; follows every change. */
export function useShortcutKeys(): { keys: ShortcutKeys; platform: HostPlatform } {
  const platform = useWorkspace((state) => state.platform?.platform ?? 'win32')
  const overrides = useShortcuts((state) => state.overrides)
  return { platform, keys: keysFor(platform, overrides) }
}

/** How a command's key is written wherever the app mentions it; follows every change. */
export function useShortcutLabel(id: ShortcutId): ShortcutLabel {
  const { keys, platform } = useShortcutKeys()
  return useMemo(() => labelOf(id, platform, keys), [id, platform, keys])
}

