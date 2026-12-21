import { ShortcutKeys, type ShortcutInput } from './shortcut-keys'

export type ComposerKeyAction = 'focus' | 'sidebar' | 'ignore'

/**
 * What a key press means for the Inbox. One key (F9 unless changed) puts the keyboard in the message box and one (F10)
 * shows or hides the right-hand sidebar, from anywhere in the window, a terminal or a page of the MDE browser included,
 * but only while the Inbox is on screen, as the renderer last said: elsewhere the keys reach the page as usual (on
 * Windows, F10 would otherwise also reach the window menu). A held key is swallowed ('ignore') so its repeats never
 * reach a shell.
 */
export class ComposerKey {
  private active = false

  constructor(private readonly keys: ShortcutKeys = new ShortcutKeys()) {}

  setActive(active: boolean): void {
    this.active = active
  }

  action(input: ShortcutInput & { isAutoRepeat?: boolean }): ComposerKeyAction | null {
    const id = this.active ? this.keys.find(input, ['focus-message', 'toggle-sidebar']) : null
    if (!id) return null
    return input.isAutoRepeat ? 'ignore' : id === 'focus-message' ? 'focus' : 'sidebar'
  }
}
