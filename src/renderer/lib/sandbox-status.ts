import type { SandboxSummary } from '@shared/sandbox'

type Tone = 'ok' | 'warn' | 'danger' | 'muted'

/** One line for what MDE knows and what Docker says, which differ after MDE restarts with sandboxes still running. */
export function sandboxStatusLabel(summary: Pick<SandboxSummary, 'status' | 'containers'>): { label: string; tone: Tone; detail: string } {
  if (summary.status === 'starting') return { label: 'Starting', tone: 'warn', detail: 'MDE is starting the sandbox.' }
  if (summary.status === 'failed') return { label: 'Failed', tone: 'danger', detail: 'The last start failed.' }
  if (summary.containers === 'missing') return { label: 'Missing', tone: 'danger', detail: 'Its containers are gone. Try Bring back before deleting it if the workspace and image remain.' }
  if (summary.containers === 'unknown') return { label: 'Unknown', tone: 'muted', detail: 'Docker did not answer.' }
  if (summary.containers === 'partly') return { label: 'Partly running', tone: 'warn', detail: 'Only some containers are running. Stop the sandbox, then start it again.' }
  if (summary.status === 'running') {
    return summary.containers === 'running'
      ? { label: 'Running', tone: 'ok', detail: 'MDE watches its network.' }
      : { label: 'Broken', tone: 'danger', detail: 'MDE thinks it runs, but its containers stopped. Stop it, then start it again.' }
  }
  if (summary.containers === 'running') {
    return { label: 'Running, not watched', tone: 'warn', detail: 'Its containers kept running while MDE was closed. Connect watches it again; Stop stops it.' }
  }
  return { label: 'Stopped', tone: 'muted', detail: 'Sending a message in one of its threads starts it.' }
}

export const TONE_CLASS: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-subtle' }
export const DOT_CLASS: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/60' }

export type SandboxGroup = 'attention' | 'running' | 'unknown' | 'stopped'
export const SANDBOX_GROUPS: ReadonlyArray<{ id: SandboxGroup; label: string; tone: Tone }> = [
  { id: 'attention', label: 'Needs attention', tone: 'danger' },
  { id: 'running', label: 'Running', tone: 'ok' },
  { id: 'unknown', label: 'Unknown', tone: 'muted' },
  { id: 'stopped', label: 'Stopped', tone: 'muted' },
]

/** Which part of the overview's list a sandbox is in. A row says its own state only when the heading does not. */
export function sandboxGroup(summary: Pick<SandboxSummary, 'status' | 'containers'>): SandboxGroup {
  const { label, tone } = sandboxStatusLabel(summary)
  if (tone === 'danger') return 'attention'
  if (label === 'Unknown') return 'unknown'
  return label === 'Stopped' ? 'stopped' : 'running'
}

/**
 * Whether any of the sandbox's containers run, by what Docker says. One left running while MDE was closed counts,
 * though MDE does not watch it yet, and so does one of which only a part runs: both still use the computer.
 */
export function sandboxRunning(summary: Pick<SandboxSummary, 'containers'>): boolean {
  return summary.containers === 'running' || summary.containers === 'partly'
}
