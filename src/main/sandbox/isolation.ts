import type { SandboxRecord } from './manager'

/** `docker inspect` on a sandbox's containers prints one such JSON list per container. No quotes: wsl.exe passes it on. */
export const ISOLATION_FORMAT = '[{{json .Name}},{{json .Id}},{{json .Image}},{{json .State.Running}},{{json .HostConfig}},{{json .Mounts}}]'

export interface InspectedContainer {
  id: string
  image: string
  running: boolean
  host: {
    NetworkMode?: string
    Privileged?: boolean
    CapAdd?: string[] | null
    CapDrop?: string[] | null
    SecurityOpt?: string[] | null
    Devices?: unknown[] | null
    DeviceRequests?: unknown[] | null
    PidMode?: string
    IpcMode?: string
    PortBindings?: Record<string, unknown> | null
  }
  mounts: Array<{ Type?: string; Name?: string; Destination?: string; RW?: boolean }>
}

/** The containers by name, or null when Docker's answer is not what was asked for. */
export function parseInspected(stdout: string): Map<string, InspectedContainer> | null {
  const found = new Map<string, InspectedContainer>()
  try {
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      const [name, id, image, running, host, mounts] = JSON.parse(line) as [string, string, string, boolean, InspectedContainer['host'], InspectedContainer['mounts'] | null]
      if (typeof name !== 'string' || typeof id !== 'string' || !host || typeof host !== 'object') return null
      found.set(name.replace(/^\//, ''), { id, image, running: running === true, host, mounts: mounts ?? [] })
    }
  } catch {
    return null
  }
  return found
}

export type IsolationProblem = { part: 'gate' | 'web' | 'model' | 'link' | 'agent'; kind: 'missing' | 'identity' | 'isolation' }

/**
 * Checks, before every start, that Docker still holds the containers MDE made and that only the gate has a network:
 * the web helper and the control link have none, the model helper and the agent share the web helper's, and each sees only its own socket
 * folder. Returns the first thing that is not so.
 */
export function isolationProblem(
  record: Pick<SandboxRecord, 'proxyImage' | 'parts'>,
  names: Record<'gate' | 'web' | 'model' | 'link' | 'agent' | 'egress' | 'gateWeb' | 'gateModel' | 'gateControl' | 'work' | 'home' | 'seed', string>,
  containers: Map<string, InspectedContainer>,
): IsolationProblem | null {
  const { parts } = record
  if (!parts) return { part: 'gate', kind: 'missing' }
  const shared = `container:${parts.web}`
  const expected = {
    gate: { network: names.egress, volumes: [names.gateWeb, names.gateModel, names.gateControl], writes: true },
    web: { network: 'none', volumes: [names.gateWeb], writes: false },
    model: { network: shared, volumes: [names.gateModel], writes: false },
    link: { network: 'none', volumes: [names.gateControl], writes: false },
    agent: { network: shared, volumes: [names.work, names.home, names.seed], writes: true },
  } as const
  for (const part of ['gate', 'web', 'model', 'link', 'agent'] as const) {
    const found = containers.get(names[part])
    if (!found) return { part, kind: 'missing' }
    if (found.id !== parts[part] || (part !== 'agent' && found.image !== record.proxyImage)) return { part, kind: 'identity' }
    const { host, mounts } = found
    const { network, volumes, writes } = expected[part]
    const safe = host.NetworkMode === network && !host.Privileged && !host.CapAdd?.length && !host.Devices?.length && !host.DeviceRequests?.length &&
      !Object.keys(host.PortBindings ?? {}).length &&
      (host.CapDrop ?? []).some((name) => name.toUpperCase() === 'ALL') &&
      (host.SecurityOpt ?? []).some((option) => /^no-new-privileges(?:[:=]true)?$/.test(option)) &&
      !(host.SecurityOpt ?? []).some((option) => /unconfined/.test(option)) &&
      !host.PidMode && !/^(?:host|container:|shareable)/.test(host.IpcMode ?? '') &&
      mounts.every((mount) => mount.Type === 'tmpfs' || (mount.Type === 'volume' && (writes || mount.RW === false) &&
        // A recipe's image can ask for volumes of its own, which Docker names by a number.
        ((volumes as readonly string[]).includes(mount.Name ?? '') || (part === 'agent' && /^[0-9a-f]{64}$/.test(mount.Name ?? '')))))
    if (!safe) return { part, kind: 'isolation' }
  }
  return null
}

/** Whether Docker filters system calls. Without its filter a container can open sockets that need no network of its own. */
export function filtersSystemCalls(securityOptions: string): boolean {
  try {
    const options = JSON.parse(securityOptions) as unknown
    return Array.isArray(options) && options.some((option) => {
      const fields = String(option).split(',')
      return fields.includes('name=seccomp') && !fields.includes('profile=unconfined')
    })
  } catch {
    return false
  }
}
