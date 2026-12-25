import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import './index.css'
import { DesktopToaster } from './components/DesktopToaster'
import { parseTerminalSettings } from './terminal/terminal-settings'
import { applyApplicationTheme } from './theme/themes'

// The desktop toasts' window: the same cards as in MDE, in the same theme, which main passes on as it is changed there.
const api = window.toastWindow
const container = document.getElementById('root')
if (!api || !container) throw new Error('The toast window has no API or no #root.')

const applyTheme = (settings: string | null): void => applyApplicationTheme(parseTerminalSettings(settings).theme)
applyTheme(api.settings)
api.onSettings(applyTheme)

createRoot(container).render(
  <StrictMode>
    <DesktopToaster api={api} />
  </StrictMode>
)
