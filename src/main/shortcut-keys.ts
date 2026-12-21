import {
  chordOf, defaultKeys, parseShortcutOverrides, resolveShortcuts, SHORTCUT_COMMANDS,
  type KeyPress, type ShortcutId, type ShortcutKeys as Keys, type ShortcutOverrides,
} from '@shared/shortcuts'
import type { HostPlatform } from '@shared/types'

export interface ShortcutInput extends KeyPress {
  type: string
}

/**
 * The shortcuts in force, for the keys the main process catches before the page and the window menu. It starts with the
 * keys MDE comes with; the renderer, which keeps the person's changes, sends them when it is ready and at every change.
 */
export class ShortcutKeys {
  private keys: Keys
  /** Set while Settings waits for the keys of a new shortcut: every key then goes to the page, and none does anything. */
  private recording = false

  constructor(private readonly platform: HostPlatform = process.platform as HostPlatform) {
    this.keys = resolveShortcuts(platform, {})
  }

  setOverrides(overrides: ShortcutOverrides): void {
    this.keys = resolveShortcuts(this.platform, parseShortcutOverrides(overrides))
  }

  setRecording(recording: boolean): void {
    this.recording = recording
  }

  /** The first of these commands the key press stands for. */
  find<Id extends ShortcutId>(input: ShortcutInput, ids: readonly Id[]): Id | null {
    if (this.recording || input.type !== 'keyDown') return null
    const chord = chordOf(input)
    return chord === null ? null : ids.find((id) => this.keys[id].includes(chord)) ?? null
  }

  /** Whether the press is a key one of these commands came with and no longer has. */
  retired(input: ShortcutInput, ids: readonly ShortcutId[]): boolean {
    const chord = input.type === 'keyDown' ? chordOf(input) : null
    return chord !== null && ids.some((id) => defaultKeys(id, this.platform).includes(chord) && !this.keys[id].includes(chord))
  }

  /**
   * Whether the window menu (which closes, reloads or minimizes the window on keys of its own) must leave the press to
   * the page: a shortcut is being recorded, or the page has a command on that key. Commands caught here are not
   * counted: where they do not apply, F11 still puts the window in full screen and Ctrl+W still closes it.
   */
  overridesMenu(input: ShortcutInput): boolean {
    if (this.recording) return true
    const chord = chordOf(input)
    return chord !== null && SHORTCUT_COMMANDS.some((command) => !command.main && this.keys[command.id].includes(chord))
  }
}
