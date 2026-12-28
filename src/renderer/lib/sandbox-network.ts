import type { SandboxNetworkEvent } from '@shared/sandbox'

/** One connection of the log: its opening and its end as one row, or a refusal, or the upload limit cutting it. */
export interface SandboxConnection {
  id: string
  time: number
  kind: 'allowed' | 'refused' | 'limit'
  host?: string
  port?: number
  provider?: string
  /** A broker call that is not inference, as "POST /files". */
  call?: string
  /** Sent by MDE's tool reviewer from outside the sandbox, not by the sandbox itself. */
  reviewer?: true
  reason?: string
  /** Still open: allowed, not ended yet. */
  open: boolean
  sent?: number
  received?: number
}

/** The gate writes an "allow" when a connection opens and an "end" when it closes; they share an ID. */
export function sandboxConnections(events: readonly SandboxNetworkEvent[]): SandboxConnection[] {
  const rows: SandboxConnection[] = []
  const byId = new Map<string, SandboxConnection>()
  for (const event of events) {
    if (event.kind === 'ask') continue
    if (event.kind === 'end') {
      const row = byId.get(event.id)
      if (row) {
        row.open = false
        if (event.sent !== undefined) row.sent = event.sent
        if (event.received !== undefined) row.received = event.received
        // Allowed, but it could not be made or was cut.
        if (event.reason) row.reason = event.reason
        continue
      }
      // Its opening fell out of the gate's kept log: the end alone still says where it went and how much.
    }
    const row: SandboxConnection = {
      id: event.id,
      time: event.time,
      kind: event.kind === 'block' ? 'refused' : event.kind === 'limit' ? 'limit' : 'allowed',
      open: event.kind === 'allow',
      ...(event.host !== undefined ? { host: event.host } : {}),
      ...(event.port !== undefined ? { port: event.port } : {}),
      ...(event.provider ? { provider: event.provider } : {}),
      ...(event.method && event.path ? { call: `${event.method} ${event.path}` } : {}),
      ...(event.via === 'reviewer' ? { reviewer: true as const } : {}),
      ...(event.reason ? { reason: event.reason } : {}),
      ...(event.sent !== undefined ? { sent: event.sent } : {}),
      ...(event.received !== undefined ? { received: event.received } : {}),
    }
    rows.push(row)
    if (event.kind === 'allow') byId.set(event.id, row)
  }
  return rows
}

/**
 * Whether a rule of the person's would have let this connection through. Not for a host a rule denies, a model host
 * (only the broker or the sandbox's switch opens it), an API call, or a failed connection: the gate gives this
 * reason only for a destination nobody allowed (sandbox/proxy/policy.go).
 */
export function sandboxConnectionAllowable(row: SandboxConnection): boolean {
  return row.kind === 'refused' && row.reason === 'not allowed' && !!row.host && !row.provider && !row.call
}

/** Every host the sandbox reached or tried, once: how often, how much, and when last. */
export interface SandboxHostSummary {
  key: string
  host: string
  port: number
  provider?: string
  /** What MDE's tool reviewer sent to this host, kept apart from the sandbox's own connections. */
  reviewer?: true
  refused: boolean
  count: number
  open: number
  sent: number
  received: number
  last: number
}

/** Refused hosts first (what one might act on), then the hosts it talked to, most recently used first. */
export function sandboxHostSummaries(events: readonly SandboxNetworkEvent[]): SandboxHostSummary[] {
  const byKey = new Map<string, SandboxHostSummary>()
  for (const row of sandboxConnections(events)) {
    if (!row.host) continue
    const refused = row.kind !== 'allowed'
    const port = row.port ?? 0
    const key = `${refused ? 'refused' : 'allowed'}:${row.reviewer ? 'reviewer:' : ''}${row.host}:${port}`
    const summary = byKey.get(key) ?? {
      key, host: row.host, port, refused, count: 0, open: 0, sent: 0, received: 0, last: 0,
      ...(row.provider ? { provider: row.provider } : {}),
      ...(row.reviewer ? { reviewer: true as const } : {}),
    }
    summary.count += 1
    if (row.open) summary.open += 1
    summary.sent += row.sent ?? 0
    summary.received += row.received ?? 0
    summary.last = Math.max(summary.last, row.time)
    byKey.set(key, summary)
  }
  return [...byKey.values()].sort((a, b) => Number(b.refused) - Number(a.refused) || b.last - a.last)
}
