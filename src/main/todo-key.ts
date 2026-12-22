import { ShortcutKeys, type ShortcutInput } from './shortcut-keys'

export type TodoKeyAction = 'toggle' | 'ignore'

/**
 * What a key press means for To Do. Its key (F7 unless changed) shows and hides it from anywhere in the window, a
 * terminal or a page of the MDE browser included, once the renderer says it is ready. A held key is swallowed
 * ('ignore') so its repeats never reach a shell.
 */
export class TodoKey {
  private active = false

  constructor(private readonly keys: ShortcutKeys = new ShortcutKeys()) {}

  setActive(active: boolean): void {
    this.active = active
  }

  action(input: ShortcutInput & { isAutoRepeat?: boolean }): TodoKeyAction | null {
    if (!this.active || !this.keys.find(input, ['view-todo'])) return null
    return input.isAutoRepeat ? 'ignore' : 'toggle'
  }
}
