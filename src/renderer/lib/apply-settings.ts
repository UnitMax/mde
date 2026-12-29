import { syncWindowChrome } from '@/lib/window-chrome'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { applyTerminalSettings, fitSession, getSession } from '@/terminal/sessions'
import { getTerminalSettings, saveTerminalSettings, type TerminalSettings } from '@/terminal/terminal-settings'
import { applyApplicationTheme } from '@/theme/themes'
import type { ApplicationThemeId } from '@/theme/types'

/** Saves the settings and has the window and every terminal follow them at once. */
export function applySettings(next: TerminalSettings, themeChanged: boolean): void {
  saveTerminalSettings(next)
  applyApplicationTheme(next.theme)
  if (themeChanged) syncWindowChrome(next.theme)
  applyTerminalSettings(next)

  // Terminals that are not on screen are fitted when they are shown again.
  useInboxTerminal.getState().layout.panes.forEach(({ terminalId }) => {
    const terminal = getSession(terminalId)
    const size = terminal ? fitSession(terminal) : null
    if (size) void window.api.pty.resize({ terminalId, size })
  })
}

export function changeTheme(theme: ApplicationThemeId): void {
  applySettings({ ...getTerminalSettings(), theme }, true)
}
