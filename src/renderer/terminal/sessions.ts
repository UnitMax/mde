import { registerDestination } from '@/voice/dictation'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import type { PtySize } from '@shared/types'
import { sandboxOfTerminal } from '@shared/sandbox-terminal'
import {
  createTerminalPrimarySelectionStore,
  decodeOsc52Clipboard,
  terminalClipboardAction,
  terminalMiddleClickAction,
  type TerminalPrimarySelectionMode
} from './clipboard'
import {
  osc52ClipboardDecision,
  osc52Preview,
  OSC52_PROMPT_TIMEOUT_MS
} from './osc52'
import { noteTerminalInput } from './command-events'
import { emitOsc52, type Osc52GrantScope } from './osc52-notices'
import { pasteReview, type PasteHazard, type PasteReview } from './paste-review'
import { createRendererLease } from './renderer-lease'
import {
  getTerminalSettings,
  xtermFontFamily,
  type TerminalSettings
} from './terminal-settings'
import {
  getTerminalPalette,
  getTerminalMinimumContrastRatio,
  getTerminalTheme,
  type ApplicationThemeId
} from '@/theme/themes'
import { terminalKeyboardAction } from './keyboard'

export type RendererKind = 'webgl' | 'dom'

export interface TerminalSession {
  terminalId: string
  term: Terminal
  fit: FitAddon
  /**
   * The element xterm was opened into. It is moved between hosts and never
   * destroyed, which is what makes a session survive switching sessions.
   */
  container: HTMLDivElement
  /** The GPU renderer, held only while the terminal is on screen. */
  webgl?: WebglAddon
  renderer: RendererKind
  themeId: ApplicationThemeId
  disposeClipboardHandlers: () => void
}

/** One live xterm per runtime terminal id, independent of React rendering. */
const sessions = new Map<string, TerminalSession>()
const localPrimarySelection = createTerminalPrimarySelectionStore()

// Chromium force-loses the oldest WebGL context once a renderer process holds more
// than sixteen, and terminals outlive the panes that show them. Keeping the GPU
// renderer on visible panes only bounds the live count by the layout, not by how
// many sessions and tabs have been opened.
const rendererLease = createRendererLease(
  (terminalId) => {
    const session = sessions.get(terminalId)
    if (session) disableWebgl(session)
  },
  {
    schedule: (run, delayMs) => window.setTimeout(run, delayMs),
    cancel: (handle) => window.clearTimeout(handle)
  }
)

/**
 * WebglAddon.dispose() leaves the WebGL2 context alive until it is garbage collected,
 * so Chromium keeps counting it and force-loses somebody else's live context. Reach
 * for the context by hand until the addon releases it on its own.
 * https://github.com/xtermjs/xterm.js/issues/6068
 */
function webglContext(addon: WebglAddon): WebGL2RenderingContext | undefined {
  return (addon as unknown as { _renderer?: { _gl?: WebGL2RenderingContext } })._renderer?._gl
}

/** Gives a visible terminal the GPU renderer. */
function enableWebgl(session: TerminalSession): void {
  if (session.webgl) return

  try {
    const webgl = new WebglAddon()
    // Some Linux VM / software-GL setups lose the context after creation.
    webgl.onContextLoss(() => {
      console.warn('[terminal] WebGL context lost; falling back to the DOM renderer')
      disableWebgl(session)
    })
    session.term.loadAddon(webgl)
    session.webgl = webgl
    session.renderer = 'webgl'
  } catch (error) {
    console.warn('[terminal] WebGL renderer unavailable, using the DOM renderer:', error)
  }
}

/** Hands the GPU renderer back; xterm reinstates its DOM renderer on dispose. */
function disableWebgl(session: TerminalSession): void {
  const webgl = session.webgl
  if (!webgl) return

  session.webgl = undefined
  session.renderer = 'dom'
  const gl = webglContext(webgl)
  // Disposing first deregisters the context-loss listener, so losing the context
  // below cannot re-enter this function.
  webgl.dispose()
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
}

let bridgeReady = false

/** Wires the single main->renderer data stream. Safe to call more than once. */
export function initTerminalBridge(): void {
  if (bridgeReady) return
  bridgeReady = true
  window.api.pty.onData(({ terminalId, data }) => {
    sessions.get(terminalId)?.term.write(data)
  })
}

export function getSession(terminalId: string): TerminalSession | undefined {
  return sessions.get(terminalId)
}

function createSession(
  terminalId: string,
  host: HTMLElement,
  primarySelectionMode: TerminalPrimarySelectionMode
): TerminalSession {
  const container = document.createElement('div')
  container.className = 'h-full w-full'
  host.appendChild(container)

  const settings = getTerminalSettings()
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: xtermFontFamily(settings.family),
    fontSize: settings.size,
    lineHeight: settings.lineHeight,
    scrollback: 10_000,
    theme: getTerminalTheme(settings.theme),
    minimumContrastRatio: getTerminalMinimumContrastRatio(settings.theme),
    rightClickSelectsWord: false
  })

  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(container)
  const unregisterVoice = registerDestination({
    element: container, terminal: true,
    insert: (text) => {
      term.focus()
      term.paste(text)
      return true
    },
  })

  // --- OSC 52 clipboard gate ---------------------------------------------
  // Terminal output must never be able to reach the host clipboard on its own.
  // See `./osc52` for the policy these values feed.
  let osc52Granted = false
  // A sandbox pane asks about every write and keeps no grant (see `osc52ClipboardDecision`).
  const osc52Sandboxed = sandboxOfTerminal(terminalId) !== null
  let osc52LastUserInputAt = Number.NEGATIVE_INFINITY
  let osc52Pending: { text: string; token: number } | null = null
  let osc52PromptTimer: number | undefined
  let osc52Token = 0

  /**
   * Stamped from DOM events only. xterm answers device-status queries through
   * `term.onData`, so treating that stream as user input would let a program
   * forge the "the user just typed here" signal this gate depends on.
   */
  const noteUserInput = (): void => {
    osc52LastUserInputAt = Date.now()
  }
  // Both ends of a click: a TUI that copies a mouse selection emits OSC 52 after
  // the release, and a slow drag can leave the press further back than the
  // recency window allows.
  container.addEventListener('pointerdown', noteUserInput, true)
  container.addEventListener('pointerup', noteUserInput, true)

  const writeOsc52Clipboard = (text: string): void => {
    void window.api.clipboard.writeText(text).catch((error: unknown) => {
      console.warn('[terminal] OSC 52 clipboard write failed:', error)
    })
    emitOsc52(terminalId, {
      kind: 'notice',
      notice: { kind: 'written', preview: osc52Preview(text) }
    })
  }

  /**
   * Applies the answer to a pending prompt. The token makes a superseded or
   * expired prompt inert, so its buttons can never authorise a later payload.
   */
  const resolveOsc52Prompt = (token: number, scope: Osc52GrantScope | null): void => {
    const pending = osc52Pending
    if (!pending || pending.token !== token) return

    osc52Pending = null
    window.clearTimeout(osc52PromptTimer)
    osc52PromptTimer = undefined
    emitOsc52(terminalId, { kind: 'prompt-cleared' })
    if (scope === null) return

    // The click is itself the authorisation, so the focus and recency gates are
    // not re-applied here: answering the prompt necessarily takes time.
    if (scope === 'terminal' && !osc52Sandboxed) osc52Granted = true
    writeOsc52Clipboard(pending.text)
  }

  const handleOsc52 = (data: string): void => {
    const decoded = decodeOsc52Clipboard(data)
    if (decoded.kind === 'ignored') return
    if (decoded.kind === 'too-large') {
      if (container.isConnected) {
        emitOsc52(terminalId, { kind: 'notice', notice: { kind: 'too-large' } })
      }
      return
    }

    const active = document.activeElement
    const decision = osc52ClipboardDecision({
      policy: getTerminalSettings().osc52Policy,
      granted: osc52Granted,
      sandboxed: osc52Sandboxed,
      attached: container.isConnected,
      windowFocused: document.hasFocus(),
      terminalFocused: active !== null && container.contains(active),
      msSinceUserInput: Date.now() - osc52LastUserInputAt
    })

    if (decision === 'allow') {
      writeOsc52Clipboard(decoded.text)
      return
    }

    if (decision === 'ask') {
      // One slot per terminal: a flood of requests replaces the prompt instead
      // of queueing prompts the user would have to dismiss one by one.
      const token = ++osc52Token
      osc52Pending = { text: decoded.text, token }
      window.clearTimeout(osc52PromptTimer)
      osc52PromptTimer = window.setTimeout(
        () => resolveOsc52Prompt(token, null),
        OSC52_PROMPT_TIMEOUT_MS
      )
      emitOsc52(terminalId, {
        kind: 'prompt',
        prompt: {
          preview: osc52Preview(decoded.text),
          sandboxed: osc52Sandboxed,
          approve: (scope) => resolveOsc52Prompt(token, scope),
          deny: () => resolveOsc52Prompt(token, null)
        }
      })
      return
    }

    // Announcing a refusal on a pane the user cannot see is noise.
    if (container.isConnected) {
      emitOsc52(terminalId, {
        kind: 'notice',
        notice: { kind: 'blocked', reason: decision, preview: osc52Preview(decoded.text) }
      })
    } else {
      console.debug('[terminal] refused an OSC 52 clipboard write from a background terminal')
    }
  }

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  term.attachCustomKeyEventHandler((event) => {
    noteUserInput()
    const compatibilityInput = terminalKeyboardAction(
      {
        type: event.type,
        key: event.key,
        code: event.code,
        control: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey
      },
      term.buffer.active.type === 'alternate'
    )
    if (compatibilityInput) {
      event.preventDefault()
      event.stopPropagation()
      term.input(compatibilityInput)
      return false
    }

    const action = terminalClipboardAction(
      {
        key: event.key,
        code: event.code,
        control: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey
      },
      term.hasSelection(),
      isMac
    )
    if (!action) return true

    if (action === 'copy') {
      event.preventDefault()
      event.stopPropagation()
      void window.api.clipboard.writeText(term.getSelection()).catch((error: unknown) => {
        console.warn('[terminal] clipboard copy failed:', error)
      })
    }

    // Returning false prevents xterm from sending the shortcut bytes to the
    // PTY. Paste actions intentionally leave the browser default untouched so
    // xterm's native paste event inserts the clipboard exactly once.
    return false
  })

  // --- Paste review ------------------------------------------------------
  // Every paste that reaches the program from the user, by keyboard, the
  // right-click menu or middle-click, goes through `pasteText` or the native
  // paste event below. See `./paste-review` for what is held back.
  type PendingPaste = { text: string; token: number; hazards: readonly PasteHazard[] }
  let pastePending: PendingPaste | null = null
  let pasteToken = 0

  const clearPastePrompt = (): PendingPaste | null => {
    const pending = pastePending
    if (!pending) return null
    pastePending = null
    emitOsc52(terminalId, { kind: 'paste-prompt-cleared' })
    return pending
  }

  /** The user's answer. The token makes a replaced prompt's buttons inert. */
  const resolvePastePrompt = (token: number, paste: boolean): void => {
    if (pastePending?.token !== token) return
    const pending = clearPastePrompt()
    if (!pending || !container.isConnected) return
    // The answer was a click on the prompt, so the keyboard goes back to the terminal.
    term.focus()
    if (!paste) return
    // The program may have changed while the prompt stood (an editor quit back to a shell that does not mark pasted
    // text). A danger the prompt did not name asks again instead of pasting.
    const now = pasteReview(pending.text, term.modes.bracketedPasteMode)
    if (now && now.hazards.some((hazard) => !pending.hazards.includes(hazard))) {
      holdPaste(pending.text, now)
      return
    }
    term.paste(pending.text)
  }

  const holdPaste = (text: string, review: PasteReview): void => {
    // One slot per terminal: a new paste replaces the one still waiting.
    clearPastePrompt()
    const token = ++pasteToken
    pastePending = { text, token, hazards: review.hazards }
    emitOsc52(terminalId, {
      kind: 'paste-prompt',
      prompt: {
        review,
        paste: () => resolvePastePrompt(token, true),
        cancel: () => resolvePastePrompt(token, false)
      }
    })
  }

  /** Pastes at once, or holds the text and asks. Returns whether it was held. */
  const reviewPaste = (text: string): boolean => {
    const review = pasteReview(text, term.modes.bracketedPasteMode)
    if (!review) return false
    holdPaste(text, review)
    return true
  }

  const pasteText = (text: string): void => {
    if (!reviewPaste(text)) term.paste(text)
  }

  // Keyboard and menu paste arrive as the browser's paste event on xterm's
  // textarea. Captured on the way down, before xterm's own listener sends it.
  const onPaste = (event: ClipboardEvent): void => {
    noteUserInput()
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (!text || !reviewPaste(text)) return
    event.preventDefault()
    event.stopPropagation()
  }
  container.addEventListener('paste', onPaste, true)

  const onAuxClick = (event: MouseEvent): void => {
    noteUserInput()
    if (event.button !== 1) return

    const selection = localPrimarySelection.get()
    const action = terminalMiddleClickAction(
      primarySelectionMode,
      selection !== null,
      term.modes.mouseTrackingMode
    )
    if (action !== 'local-paste' || selection === null) return

    event.preventDefault()
    event.stopPropagation()
    term.focus()
    pasteText(selection)
  }
  container.addEventListener('auxclick', onAuxClick)

  const localSelectionDisposable = primarySelectionMode === 'local'
    ? term.onSelectionChange(() => {
      if (term.hasSelection()) localPrimarySelection.set(terminalId, term.getSelection())
    })
    : undefined

  const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
    handleOsc52(data)
    // Claim the sequence whatever the outcome, so a refused payload is
    // swallowed rather than printed to the screen as garbage.
    return true
  })

  const onCopy = (event: ClipboardEvent): void => {
    noteUserInput()
    if (!term.hasSelection()) return
    event.preventDefault()
    event.stopPropagation()
    void window.api.clipboard.writeText(term.getSelection()).catch((error: unknown) => {
      console.warn('[terminal] clipboard copy failed:', error)
    })
  }
  container.addEventListener('copy', onCopy, true)

  term.onData((data) => {
    void window.api.pty.write({ terminalId, data })
    noteTerminalInput(terminalId, data, term.buffer.active.type === 'alternate')
  })

  const session: TerminalSession = {
    terminalId,
    term,
    fit,
    container,
    renderer: 'dom',
    themeId: settings.theme,
    disposeClipboardHandlers: () => {
      unregisterVoice()
      container.removeEventListener('auxclick', onAuxClick)
      container.removeEventListener('pointerdown', noteUserInput, true)
      container.removeEventListener('pointerup', noteUserInput, true)
      container.removeEventListener('copy', onCopy, true)
      container.removeEventListener('paste', onPaste, true)
      resolveOsc52Prompt(osc52Token, null)
      clearPastePrompt()
      localSelectionDisposable?.dispose()
      localPrimarySelection.clear(terminalId)
      osc52Disposable.dispose()
    }
  }
  sessions.set(terminalId, session)
  enableWebgl(session)
  return session
}

/** Applies terminal settings without recreating terminals or their PTY processes. */
export function applyTerminalSettings(settings: TerminalSettings): void {
  for (const session of sessions.values()) {
    session.term.options.fontFamily = xtermFontFamily(settings.family)
    session.term.options.fontSize = settings.size
    session.term.options.lineHeight = settings.lineHeight
    session.term.options.theme = getTerminalTheme(settings.theme)
    session.term.options.minimumContrastRatio = getTerminalMinimumContrastRatio(settings.theme)
    session.themeId = settings.theme
    void window.api.pty.setPalette({
      terminalId: session.terminalId,
      palette: getTerminalPalette(settings.theme)
    })
  }
}

export function applyTerminalTheme(themeId: ApplicationThemeId): void {
  const theme = getTerminalTheme(themeId)
  for (const session of sessions.values()) {
    session.term.options.theme = theme
    session.term.options.minimumContrastRatio = getTerminalMinimumContrastRatio(themeId)
    session.themeId = themeId
    void window.api.pty.setPalette({
      terminalId: session.terminalId,
      palette: getTerminalPalette(themeId)
    })
  }
}

/** Creates the session on first view, or re-parents the existing one. */
export function attachSession(
  terminalId: string,
  host: HTMLElement,
  options: { primarySelectionMode?: TerminalPrimarySelectionMode } = {}
): TerminalSession {
  const existing = sessions.get(terminalId)
  rendererLease.acquire(terminalId)
  if (!existing) return createSession(terminalId, host, options.primarySelectionMode ?? 'none')
  if (existing.container.parentElement !== host) host.appendChild(existing.container)
  // Re-parenting has to come first: the addon reads whether the screen element is
  // connected while it activates.
  enableWebgl(existing)
  return existing
}

/** Takes the terminal out of the DOM without destroying it. */
export function detachSession(terminalId: string): void {
  const session = sessions.get(terminalId)
  if (!session) return
  session.container.remove()
  rendererLease.scheduleRelease(terminalId)
}

export function disposeSession(terminalId: string): void {
  const session = sessions.get(terminalId)
  if (!session) return
  rendererLease.releaseNow(terminalId)
  sessions.delete(terminalId)
  session.container.remove()
  session.disposeClipboardHandlers()
  session.term.dispose()
}

/** Re-measures the terminal. Returns the new size, or null if it is unmeasurable. */
export function fitSession(session: TerminalSession): PtySize | null {
  const rect = session.container.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return null

  try {
    session.fit.fit()
  } catch (error) {
    console.warn('[terminal] fit failed:', error)
    return null
  }

  const { cols, rows } = session.term
  if (!cols || !rows) return null
  return { cols, rows }
}
