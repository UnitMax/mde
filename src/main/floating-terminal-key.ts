import { ShortcutKeys, type ShortcutInput } from './shortcut-keys'

export type FloatingTerminalAction = 'toggle' | 'ignore'

/**
 * What a key press means for the Inbox's terminal. Its key (F11 unless changed) shows and hides it, wherever it is,
 * while the renderer says there is one: elsewhere F11 keeps its usual job of putting the window in full screen. A held
 * key is swallowed ('ignore') so its repeats neither flicker the terminal nor reach the shell.
 */
export class FloatingTerminalKey {
  private active = false

  constructor(private readonly keys: ShortcutKeys = new ShortcutKeys()) {}

  setActive(active: boolean): void {
    this.active = active
  }

  action(input: ShortcutInput & { isAutoRepeat?: boolean }): FloatingTerminalAction | null {
    if (!this.active || !this.keys.find(input, ['toggle-terminal'])) return null
    return input.isAutoRepeat ? 'ignore' : 'toggle'
  }
}
