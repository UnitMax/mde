import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { QuitSettingsStore } from './settings'

type Ask = (options: MessageBoxOptions) => Promise<Pick<MessageBoxReturnValue, 'response' | 'checkboxChecked'>>

export interface OpenCodeQuitDependencies {
  settings: Pick<QuitSettingsStore, 'get' | 'save'>
  /** Whether OpenCode's background service runs now. */
  running(): Promise<boolean>
  /** Whether the computer is logging out or shutting down, which a question must not hold up. */
  systemQuitting(): boolean
  ask: Ask
}

export interface OpenCodeQuitDecision {
  /** Whether OpenCode is stopped once MDE has finished with it. */
  stop: boolean
  /** Saves "Don't ask again"; called once nothing can cancel quitting any more. */
  remember(): Promise<void>
}

const decision = (stop: boolean, remember: () => Promise<void> = async () => undefined): OpenCodeQuitDecision => ({ stop, remember })

/** Asks what happens to OpenCode when MDE quits. Null when the person cancels quitting. */
export async function decideOpenCodeQuit({ settings, running, systemQuitting, ask }: OpenCodeQuitDependencies): Promise<OpenCodeQuitDecision | null> {
  const { openCode } = await settings.get()
  if (openCode !== 'ask') return decision(openCode === 'quit')
  if (systemQuitting() || !await running().catch(() => false)) return decision(false)

  const { response, checkboxChecked } = await ask({
    type: 'question',
    message: 'Quit OpenCode too?',
    detail: 'If it keeps running, agents can continue in the background. Quitting it stops all agents, including those in other terminals.',
    buttons: ['Keep OpenCode Running', 'Quit Both', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    checkboxLabel: 'Don’t ask again',
  })
  if (response !== 0 && response !== 1) return null
  const stop = response === 1
  return decision(stop, async () => {
    if (checkboxChecked) await settings.save({ openCode: stop ? 'quit' : 'keep' })
  })
}
