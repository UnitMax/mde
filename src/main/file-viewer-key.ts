import { ShortcutKeys, type ShortcutInput } from './shortcut-keys'

/**
 * Whether a file viewer is open, as the renderer last said. While one is, the "Close file" key (Ctrl+W, or Cmd+W on a
 * Mac, unless changed) closes the file. The application menu closes the window on that key, before the page sees it, so
 * the main process has to take it; with no viewer open the key keeps closing the window.
 */
export class FileViewerKey {
  private open = false

  constructor(private readonly keys: ShortcutKeys = new ShortcutKeys()) {}

  setOpen(open: boolean): void {
    this.open = open
  }

  /** Whether the press closes the file viewer (and so must not close the window). */
  closes(input: ShortcutInput): boolean {
    return this.open && this.keys.find(input, ['close-file']) !== null
  }
}
