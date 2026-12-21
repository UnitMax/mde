import type { WorkspaceViewName } from '@shared/ipc'
import { ShortcutKeys, type ShortcutInput } from './shortcut-keys'

export type WorkspaceViewKeyAction = WorkspaceViewName | 'ignore'

const VIEWS = { 'view-sessions': 'sessions', 'view-todo': 'todo', 'view-inbox': 'inbox' } as const

/**
 * What a key press means for the title bar's sections. Their keys (F6, F7 and F8 unless changed) open Sessions, To Do
 * and the Inbox from anywhere in the window, a terminal or a page of the MDE browser included, once the renderer says
 * it shows them. A held key is swallowed ('ignore') so its repeats never reach a shell.
 */
export class WorkspaceViewKey {
  private active = false

  constructor(private readonly keys: ShortcutKeys = new ShortcutKeys()) {}

  setActive(active: boolean): void {
    this.active = active
  }

  action(input: ShortcutInput & { isAutoRepeat?: boolean }): WorkspaceViewKeyAction | null {
    const id = this.active ? this.keys.find(input, ['view-sessions', 'view-todo', 'view-inbox']) : null
    if (!id) return null
    return input.isAutoRepeat ? 'ignore' : VIEWS[id]
  }
}
