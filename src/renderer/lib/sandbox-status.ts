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
      ? { label: 'Running', tone: 'ok', detail: 'Running, and MDE watches its network.' }
      : { label: 'Broken', tone: 'danger', detail: 'MDE thinks it runs, but its containers stopped. Stop it, then start it again.' }
  }
  if (summary.containers === 'running') {
    return { label: 'Running, not watched', tone: 'warn', detail: 'Its containers kept running while MDE was closed. Connect watches it again; Stop stops it.' }
  }
  return { label: 'Stopped', tone: 'muted', detail: 'Stopped. Sending a message in one of its threads starts it.' }
}

export const TONE_CLASS: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-subtle' }
export const DOT_CLASS: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/60' }
