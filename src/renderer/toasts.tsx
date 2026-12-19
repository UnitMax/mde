import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import './index.css'
import { DesktopToaster } from './components/DesktopToaster'
import { getTerminalSettings, TERMINAL_SETTINGS_STORAGE_KEY } from './terminal/terminal-settings'
import { applyApplicationTheme } from './theme/themes'

// The desktop toasts' window: the same cards as in MDE, in the same theme. The theme lives in the storage this page
// shares with the main window, so a change there arrives here as a storage event.
const applyTheme = (): void => applyApplicationTheme(getTerminalSettings().theme)
applyTheme()
window.addEventListener('storage', (event) => {
  if (event.key === null || event.key === TERMINAL_SETTINGS_STORAGE_KEY) applyTheme()
})

const api = window.toastWindow
const container = document.getElementById('root')
if (!api || !container) throw new Error('The toast window has no API or no #root.')

createRoot(container).render(
  <StrictMode>
    <DesktopToaster api={api} />
  </StrictMode>
)
