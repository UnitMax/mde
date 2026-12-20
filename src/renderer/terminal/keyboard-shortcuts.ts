import type { HostPlatform } from '@shared/types'

/**
 * Where a shortcut works. A group's id is its scope: the same chord may appear in two scopes (Ctrl+F finds in
 * the Inbox and in the file viewer), but never in `global` and another scope, and never twice in one scope.
 */
export type KeyboardShortcutScope = 'global' | 'inbox' | 'browser' | 'terminal' | 'files-todo'

export interface KeyboardShortcutEntry {
  id: string
  keys: string[]
  /** One line. Longer explanations belong in docs/architecture.md. */
  description: string
  /** Only when it changes what the person does, such as a setting the shortcut depends on. */
  note?: string
}

export interface KeyboardShortcutGroup {
  id: KeyboardShortcutScope
  label: string
  /** Where the group's shortcuts work. */
  where: string
  shortcuts: KeyboardShortcutEntry[]
}

/**
 * Keys that every list, menu and dialog answers to. They are not listed row by row: nobody needs to look them up.
 */
export const LIST_KEYS_NOTE = 'In every list, menu and dialog: ↑ ↓ move, Enter selects, Esc closes.'

const MAC_SYMBOLS: Record<string, string> = { Cmd: '⌘', Ctrl: '⌃', Shift: '⇧', Alt: '⌥' }

/** A chord as shown on this platform: ⌘⇧F on a Mac, Ctrl+Shift+F elsewhere. */
export function formatShortcutKey(key: string, platform: HostPlatform): string {
  if (platform !== 'darwin') return key
  const hold = key.startsWith('Hold ')
  const parts = (hold ? key.slice(5) : key).split('+')
  const modifiers = parts.filter((part) => part in MAC_SYMBOLS).map((part) => MAC_SYMBOLS[part]).join('')
  const named = parts.find((part) => !(part in MAC_SYMBOLS))
  const main = named === undefined ? '' : named.length === 1 ? named.toUpperCase() : named
  // A named key (Enter, Click, 1–9) stands apart from the symbols; a single letter runs on: ⌘⇧F.
  const text = modifiers + (modifiers && main.length > 1 ? ' ' : '') + main
  return hold ? `Hold ${text}` : text
}

export function getKeyboardShortcutGroups(
  platform: HostPlatform,
  escapeExitsFullscreen: boolean
): KeyboardShortcutGroup[] {
  const primaryModifier = platform === 'darwin' ? 'Cmd' : 'Ctrl'

  return [
    {
      id: 'global',
      label: 'Everywhere',
      where: 'Works in every view.',
      shortcuts: [
        {
          id: 'workspace-sections',
          keys: ['F6', 'F7', 'F8'],
          description: 'Open Sessions, To Do, the Inbox: the sections of the title bar. The keyboard goes to the session\'s terminal or the Inbox message box.',
          note: platform === 'darwin' ? 'On a Mac keyboard, hold Fn unless F-keys are set to work as standard function keys.' : undefined
        },
        { id: 'session-switcher-open', keys: [`${primaryModifier}+O`], description: 'Switch to another session; in the Inbox, to another thread (archived and snoozed ones too when you type).' },
        {
          id: 'inbox-floating-terminal',
          keys: ['F11'],
          description: 'Show or hide the Inbox terminal wherever it is: the sidebar, the bottom panel or the floating window.',
          note: 'Outside the Inbox, F11 puts the window in full screen.'
        },
        { id: 'zoom', keys: [`${primaryModifier}+Plus`, `${primaryModifier}+Minus`, `${primaryModifier}+0`], description: 'Zoom in, zoom out, reset zoom.' },
        { id: 'rename-session-or-tab', keys: ['F2'], description: 'Rename the focused session row or terminal tab.' }
      ]
    },
    {
      id: 'inbox',
      label: 'Inbox',
      where: 'Works in the Inbox view.',
      shortcuts: [
        { id: 'voice-dictation', keys: ['Ctrl+Shift+M', 'Ctrl+Shift+D'], description: 'Dictate in the Inbox message box. Enable Voice in Settings and choose one shortcut. Escape cancels; Enter (or the send button) stops and sends the message at once.' },
        { id: 'inbox-new-thread', keys: ['Ctrl+N'], description: 'Start a new thread, setting aside any current draft.' },
        { id: 'inbox-focus-message-box', keys: ['F9'], description: 'Put the keyboard in the message box from anywhere in the Inbox, a terminal or a browser page included, closing a file, diff or Git graph that covers the conversation. From the message box, go to the terminal while it is on screen.' },
        { id: 'inbox-sidebar', keys: ['F10'], description: 'Show or hide the right-hand sidebar (files, terminal, browser and what is pinned there).' },
        {
          id: 'inbox-history',
          keys: platform === 'darwin' ? ['Cmd+[', 'Cmd+]'] : ['Alt+Left', 'Alt+Right'],
          description: 'Go back to the thread opened before, and forward again, like a browser. The mouse\'s back and forward buttons do the same. Not in a terminal.'
        },
        { id: 'inbox-subagent-back', keys: ['Esc'], description: 'In a subagent\'s conversation, opened from its row, go back up to the subagent or thread it was opened from.' },
        { id: 'inbox-find', keys: [`${primaryModifier}+F`], description: 'Find in the open thread. Enter and Shift+Enter step through the matches.' },
        { id: 'inbox-search-all', keys: [`${primaryModifier}+Shift+F`], description: 'Search the text of every thread.' },
        { id: 'inbox-git-graph', keys: [`${primaryModifier}+Shift+G`], description: 'Show or hide the Git graph of the open thread. Not in a terminal.' },
        {
          id: 'git-graph-navigate',
          keys: ['Right', 'Left'],
          description: 'In the Git graph: Up and Down choose a commit (or a file), Enter or Right opens it, Esc or Left goes back one level: from the diff to the commit, from the commit to the list, from the list to the conversation. In a diff, Ctrl+Up and Ctrl+Down go to the previous and next file; Ctrl+F finds commits.'
        },
        { id: 'inbox-go-to-file', keys: [`${primaryModifier}+P`], description: 'Go to a file of the thread\'s project by typing part of its name, and open it in the file viewer. Not in a terminal, where Ctrl+P is the previous command.' },
        { id: 'inbox-save-draft', keys: [`${primaryModifier}+S`], description: 'On the new-thread page, save what you typed as a draft.' },
        {
          id: 'inbox-send-background',
          keys: platform === 'darwin' ? ['Cmd+Enter', 'Ctrl+Enter'] : ['Ctrl+Enter'],
          description: 'On the new-thread page, start the thread in the background and keep the page open. In a thread with an agent\'s question card, go on to the next question, or send the answers once all are answered.'
        },
        { id: 'inbox-cycle-agent', keys: ['Shift+Tab'], description: 'Cycle through the available agents in the message box. In the answer to a quote, go back to the answer before.' },
        { id: 'inbox-newline', keys: ['Shift+Enter', 'Ctrl+J'], description: 'Insert a newline in the message box.' },
        { id: 'inbox-message-history', keys: ['Up'], description: 'In an empty message box, recall earlier messages; Down moves forward.' },
        { id: 'inbox-clear-message', keys: ['Ctrl+C'], description: 'With nothing selected in the message box, clear it: the text, the quotes and the attached files.' },
        {
          id: 'image-viewer',
          keys: ['0', '1'],
          description: 'In the image viewer, opened from a picture in a thread: 0 fits the picture to the window and 1 shows it at its own size; + and − zoom (so does the wheel, around the pointer), and a drag pans. Left and Right go to the thread\'s previous and next picture, Home and End to the first and last, Ctrl+C copies the picture and Esc closes. On a picture in the message box, Space opens it and Delete removes it.'
        },
        { id: 'inbox-quote', keys: ['Q'], description: 'With text selected in the conversation, quote it in the message box; the caret goes to the line for your answer to it.' },
        { id: 'inbox-quote-move', keys: ['Alt+Up', 'Alt+Down'], description: 'In the answer to a quote, move the quote up or down in the message.' },
        { id: 'inbox-take-suggestion', keys: ['Tab'], description: 'Take the suggested next message shown in the empty message box; Esc puts it away. In the answer to a quote, go to the next answer, and from the last on to the message (Up at its start comes back).' },
        { id: 'inbox-skill-picker', keys: ['$'], description: 'Start a word with $ to pick a skill.' },
        { id: 'inbox-question-pick', keys: [`${primaryModifier}+1–9`], description: 'Pick an option of the open question in an agent\'s question card, wherever the keyboard is; the number after the options goes to the line for your own answer.' },
        { id: 'inbox-slash-picker', keys: ['/'], description: 'Start a message with / to pick a command: /btw, /fork, /compact, /goal.' },
        {
          id: 'inbox-multi-select',
          keys: platform === 'darwin' ? ['Ctrl+Click', 'Cmd+Click'] : ['Ctrl+Click'],
          description: 'Select several threads to pin, mark unread or park.'
        }
      ]
    },
    {
      id: 'browser',
      label: 'MDE browser',
      where: 'Works while a page in the Inbox Browser tab has the keyboard.',
      shortcuts: [
        { id: 'browser-reload', keys: ['F5', `${primaryModifier}+R`], description: 'Reload the page.' },
        { id: 'browser-history', keys: ['Alt+Left', 'Alt+Right'], description: 'Go back, go forward.' },
        { id: 'browser-devtools', keys: [`${primaryModifier}+Shift+I`], description: 'Open or close the page\'s developer tools, in a window of their own.' }
      ]
    },
    {
      id: 'terminal',
      label: 'Terminal',
      where: 'Works while a terminal has the keyboard (Sessions view, and the Inbox terminal).',
      shortcuts: [
        {
          id: 'terminal-fullscreen',
          keys: ['Ctrl+Shift+Enter'],
          description: 'Toggle fullscreen for the focused terminal.',
          note: escapeExitsFullscreen
            ? 'Esc also exits fullscreen (Terminal settings).'
            : 'To exit with Esc too, turn on “Exit fullscreen with Escape” in Terminal settings.'
        },
        {
          id: 'terminal-pane-switch',
          keys: ['Ctrl+Shift+1–9'],
          description: 'Focus a terminal by its number. Hold Ctrl+Shift to see the numbers.',
          note: 'Ignored while a terminal is fullscreen.'
        },
        {
          id: 'terminal-split',
          keys: ['Hold Ctrl'],
          description: 'Show + buttons on every edge of a pane; click one to split that way.'
        },
        {
          id: 'terminal-drag-pane',
          keys: ['Ctrl+Shift+Drag'],
          description: 'Drag a pane onto another to swap them, or out into the Inbox message box so the agent can read what it shows.',
          note: 'The agent reads the terminal through the MDE MCP (Settings → OpenCode).'
        },
        {
          id: 'terminal-copy-paste',
          keys: platform === 'darwin' ? ['Cmd+C', 'Cmd+V'] : ['Ctrl+C', 'Ctrl+V'],
          description: 'Copy the selected text; paste from the clipboard.',
          note: platform === 'darwin'
            ? undefined
            : 'Ctrl+C with nothing selected is still the interrupt. Ctrl+Shift+C and Ctrl+Shift+V always copy and paste.'
        },
        {
          id: 'terminal-enter-newline',
          keys: ['Ctrl+Enter'],
          description: 'Send a newline to a full-screen terminal program.'
        }
      ]
    },
    {
      id: 'files-todo',
      label: 'Files and To Do',
      where: 'Works in the Files tree, file viewer and To Do project.',
      shortcuts: [
        { id: 'file-tree-ends', keys: ['Home', 'End'], description: 'Move to the first or last visible entry in the Files tree.' },
        { id: 'find-in-view', keys: [`${primaryModifier}+F`], description: 'Search the open file, or the tasks of the open To Do project.' },
        { id: 'file-viewer-close', keys: ['Esc', `${primaryModifier}+W`], description: 'Close the active file tab, or the viewer on the last tab. Esc in a text field or a terminal stays theirs, and a file beside the Inbox chat closes on Esc only from inside it; with no file open, Ctrl+W closes the window.' },
        { id: 'file-viewer-images', keys: ['Space'], description: 'On a picture in the file viewer, show it full screen. Left and Right open the folder\'s other pictures.' },
        { id: 'todo-new-task', keys: [`${primaryModifier}+N`], description: 'Open the new-task dialog in a To Do project.' },
        { id: 'todo-save-task', keys: ['Enter', `${primaryModifier}+Enter`], description: 'Save the task: Enter in its title, Ctrl+Enter in its description.' }
      ]
    }
  ]
}
