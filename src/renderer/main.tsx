import { installVoiceKeys, resetDictation } from './voice/dictation'
import { VoiceError } from './voice/VoiceUi'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import '@xterm/xterm/css/xterm.css'
import './index.css'
import './chat-find.css'
import { App } from './App'
import { initTerminalBridge } from './terminal/sessions'
import { getTerminalSettings } from './terminal/terminal-settings'
import { applyApplicationTheme } from './theme/themes'
import { syncWindowChrome } from './lib/window-chrome'
import { trackDevicePixel } from './lib/device-pixel'

// Registered before the first render so no PTY output can arrive unclaimed.
window.api.voice.onInterrupted(resetDictation)
installVoiceKeys()
initTerminalBridge()
const initialTheme = getTerminalSettings().theme
applyApplicationTheme(initialTheme)
syncWindowChrome(initialTheme)
trackDevicePixel()

const container = document.getElementById('root')
if (!container) throw new Error('#root is missing from index.html')

createRoot(container).render(
  <StrictMode>
    <App />
    <VoiceError />
  </StrictMode>
)
