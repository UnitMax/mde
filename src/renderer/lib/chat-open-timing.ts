import type { ChatReadTiming } from '@shared/types'

/**
 * Where the time goes when a thread is opened: waiting for its messages or drawing them. Each opened thread writes one
 * line to the developer tools' console. The line holds times and counts only, never a title, ID or text, and is not kept.
 */
interface Opening {
  threadId: string
  clickedAt: number
  /** How many messages were still in memory, and so were drawn at once. */
  remembered: number
  /** When the first drawing (the remembered messages, or the empty pane) was done, in ms after the click. */
  firstDrawn: number | null
  answered: boolean
}

let opening: Opening | null = null

/** Resolves once the work React has queued for the change just made is done: it draws a store's change in a microtask. */
function afterRender(done: () => void): void {
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    channel.port1.close()
    done()
  }
  channel.port2.postMessage(null)
}

/** Resolves when the second frame from now is out, by when code blocks and pictures are in place too. */
function afterFrames(done: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(() => afterRender(done)))
}

const ms = (value: number): string => `${Math.round(value)} ms`

/** The person chose a thread. Call it in the same task, before React draws the change. */
export function chatOpenStarted(threadId: string | null, remembered: number): void {
  opening = null
  // No frames are drawn for a hidden window, so nothing could be measured.
  if (!threadId || document.hidden) return
  const current: Opening = { threadId, clickedAt: performance.now(), remembered, firstDrawn: null, answered: false }
  opening = current
  afterRender(() => { current.firstDrawn = performance.now() - current.clickedAt })
}

/** The thread's messages arrived. Call it right before they are put in the store. Only the first answer counts. */
export function chatOpenAnswered(threadId: string, messages: number, timing?: ChatReadTiming): void {
  const current = opening
  if (!current || current.threadId !== threadId || current.answered) return
  current.answered = true
  const answeredAt = performance.now()
  afterRender(() => {
    const renderedAt = performance.now()
    afterFrames(() => {
      // Another thread was opened meanwhile: its drawing would be counted in.
      if (opening !== current) return
      opening = null
      const endedAt = performance.now()
      const service = timing
        ? ` (held messages ${ms(timing.held)}, conversation ${ms(timing.conversation)}, subagents ${ms(timing.subagents)})`
        : ''
      console.info([
        `[chat open] total ${ms(endedAt - current.clickedAt)}`,
        `first drawing ${current.firstDrawn === null ? 'unknown' : ms(current.firstDrawn)} with ${current.remembered} messages from memory`,
        `messages arrived after ${ms(answeredAt - current.clickedAt)}${service}`,
        `drawing ${messages} messages ${ms(renderedAt - answeredAt)}, on screen after ${ms(endedAt - answeredAt)}`,
      ].join(' | '))
    })
  })
}

/** Opening the thread failed, so there is nothing to time. */
export function chatOpenFailed(threadId: string): void {
  if (opening?.threadId === threadId) opening = null
}
