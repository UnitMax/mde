/**
 * The settings the window reads as it starts and changes by itself: how it looks, how it is laid out and what it shows.
 * Each is a text only the window understands. The main process keeps them and passes them on, and refuses other names.
 */
export const WINDOW_SETTINGS = [
  'mde.alert-settings', 'mde.background-tasks-hide-unavailable', 'mde.code-viewer-wrap',
  'mde.gitGraph.columns', 'mde.gitGraph.threads', 'mde.imageBackdrop', 'mde.inbox-beside-file-share',
  'mde.inbox-command-names', 'mde.inbox-delete-conversation', 'mde.inbox-drafts-collapsed', 'mde.inbox-expand-file-changes', 'mde.inbox-full-file-paths',
  'mde.inbox-group-steps', 'mde.inbox-next-suggestion', 'mde.inbox-older-open', 'mde.inbox-pinned-views', 'mde.inbox-previews',
  'mde.inbox-project-filter', 'mde.inbox-sidebar-changes', 'mde.inbox-sidebar-width', 'mde.inbox-snoozed-open',
  'mde.inbox-step-transition', 'mde.inbox-terminal-distro', 'mde.inbox-terminal-layout', 'mde.inbox-terminal-place',
  'mde.inbox-thread-list-hidden', 'mde.inbox-thread-list-width', 'mde.inbox-tool-turns', 'mde.inbox-turn-changes',
  'mde.inbox-work-style', 'mde.inbox-working-group', 'mde.inbox.gitGraph.scope', 'mde.live-view-scene', 'mde.markdown-preview-width', 'mde.model-favorites',
  'mde.shortcuts', 'mde.terminal-settings', 'mde.voice', 'mde.workspace-navigation',
] as const

export type WindowSetting = (typeof WINDOW_SETTINGS)[number]
export type WindowSettings = Partial<Record<WindowSetting, string>>

/** The longest value kept, in UTF-16 code units; the longest MDE makes, twenty tabs full of panes, is far shorter. */
export const WINDOW_SETTING_LIMIT = 1024 * 1024

export function isWindowSetting(value: unknown): value is WindowSetting {
  return WINDOW_SETTINGS.some((setting) => setting === value)
}

/** Asked by the window's preload, synchronously, before the page runs: its first drawing already needs the theme. */
export const WINDOW_SETTINGS_LOAD = 'window-settings:load'
/** The setting the theme is in. */
export const THEME_SETTING = 'mde.terminal-settings' satisfies WindowSetting
