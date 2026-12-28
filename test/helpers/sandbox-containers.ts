import type { InspectedContainer } from '../../src/main/sandbox/isolation'
import { sandboxNames } from '../../src/main/sandbox/manager'

const PARTS = ['gate', 'web', 'model', 'link', 'agent'] as const
type Part = typeof PARTS[number]

/** Made-up container IDs, different for each part and sandbox. */
export function sandboxParts(id: string): Record<Part, string> {
  const of = (digit: string) => digit.repeat(52) + id.slice(3).padStart(12, '0')
  return { gate: of('1'), web: of('2'), model: of('3'), link: of('5'), agent: of('4') }
}

/** What Docker answers when MDE inspects a sandbox's containers; `edit` makes one of them wrong. */
export function inspectedSandbox(id: string, proxyImage: string, running = true, edit?: (containers: Record<Part, InspectedContainer>) => void): string {
  const names = sandboxNames(id)
  const parts = sandboxParts(id)
  const container = (part: Part, NetworkMode: string, volumes: string[], RW: boolean): InspectedContainer => ({
    id: parts[part], image: part === 'agent' ? 'sha256:' + 'f'.repeat(64) : proxyImage, running,
    host: { NetworkMode, Privileged: false, CapAdd: null, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], Devices: null, PidMode: '', IpcMode: 'private', PortBindings: {} },
    mounts: volumes.map((Name) => ({ Type: 'volume', Name, Destination: `/${Name}`, RW })),
  })
  const containers = {
    gate: container('gate', names.egress, [names.gateWeb, names.gateModel, names.gateControl], true),
    web: container('web', 'none', [names.gateWeb], false),
    model: container('model', `container:${parts.web}`, [names.gateModel], false),
    link: container('link', 'none', [names.gateControl], false),
    agent: container('agent', `container:${parts.web}`, [names.work, names.home, names.seed], true),
  }
  edit?.(containers)
  return PARTS.map((part) => {
    const { id: containerId, image, running: up, host, mounts } = containers[part]
    return JSON.stringify([`/${names[part]}`, containerId, image, up, host, mounts])
  }).join('\n')
}
