import { INBOX_TERMINAL_SESSION_ID } from './inbox-terminal'

/**
 * A pane of the Inbox terminal whose shell runs inside a sandbox: its key names the sandbox, so the pane stays one
 * after MDE starts again, and main knows from the terminal ID alone to start `docker exec` there instead of a shell
 * on this computer. The random tail keeps every such pane's key new (see `randomPaneId`).
 */
const SANDBOX_PANE = /^sandbox-(sbx[0-9a-f]{12})-[0-9a-f]{12}$/

export function sandboxPaneId(sandboxId: string, random: string): string {
  const paneId = `sandbox-${sandboxId}-${random}`
  if (!SANDBOX_PANE.test(paneId)) throw new Error('Invalid sandbox pane.')
  return paneId
}

/** The sandbox a pane key names, or null for an ordinary pane. */
export function sandboxOfPane(paneId: string | undefined): string | null {
  return paneId ? SANDBOX_PANE.exec(paneId)?.[1] ?? null : null
}

/** The sandbox an Inbox terminal pane's shell runs in, or null: a Sessions pane never names one. */
export function sandboxOfTerminal(terminalId: string): string | null {
  if (!terminalId.startsWith(`${INBOX_TERMINAL_SESSION_ID}:tab:`)) return null
  const at = terminalId.lastIndexOf(':pane:')
  return at < 0 ? null : sandboxOfPane(terminalId.slice(at + ':pane:'.length))
}

/** The short name a sandbox goes by, which its branch mde/sandbox-<name> also carries. */
export function sandboxNameOf(sandboxId: string): string {
  return sandboxId.slice(3, 11)
}
