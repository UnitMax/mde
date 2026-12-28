import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as tls from 'node:tls'
import type { HostTarget, InboxFolder } from '@shared/types'
import {
  SANDBOX_LIMITS,
  isSandboxId,
  isSandboxStack,
  normalizeSandboxHost,
  normalizeSandboxPattern,
  sandboxReviewerProblem,
  sandboxRuleProblem,
  type SandboxAvailability,
  type SandboxDecision,
  type SandboxDiskUsage,
  type SandboxExportResult,
  type SandboxExported,
  type SandboxModelProvider,
  type SandboxNetworkEvent,
  type SandboxQuestion,
  type SandboxRule,
  type SandboxSettings,
  type SandboxSettingsUpdate,
  type SandboxSettingsView,
  type SandboxStack,
  type SandboxState,
  type SandboxSummary,
} from '@shared/sandbox'
import { createExecGitRunner, readGitRefs, type GitCommandRunner } from '../git'
import type { SpawnPriority } from '../spawn-limiter'
import type { CommandFolder } from '../files/tree'
import { SandboxStoppedError } from './stopped'
import type { Database } from '../store/database'
import { StoredList } from '../store/stored-list'
import { ChatPipe, SANDBOX_ORIGIN, type ChatConnection } from './chat-pipe'
import { GateLink, dockerProblem, type GateConnection, type GateLinkHandlers, type GateQuestion } from './gate-link'
import type { GateRules } from './gate-wire'
import type { SandboxHost } from './host'
import {
  AGENT_UID,
  PROXY_ALIAS,
  GATE_PROGRAM,
  HELPER_PROGRAM,
  PROXY_DOCKERFILE,
  PROXY_PORT,
  SOCKET_FOLDERS,
  START_SCRIPT,
  agentDockerfile,
  agentImageTag,
  buildArguments,
  certificateFiles,
  proxyImageTag,
  sandboxImageSpec,
  sandboxModelProviders,
  sandboxOpenCodeConfig,
  shortHash,
} from './images'
import { ISOLATION_FORMAT, filtersSystemCalls, isolationProblem, parseInspected, type InspectedContainer } from './isolation'
import type { SandboxSecrets, SandboxSettingsStore } from './settings'

/** A sandbox as MDE keeps it: what it was made from and how to reach it. */
export interface SandboxRecord {
  id: string
  host: HostTarget
  stack: SandboxStack
  folderId: string
  /** The project's repository on the host, where its work comes back to. */
  repository: string
  /** The project folder inside the repository ('' for its top). */
  prefix: string
  /** The base branch as the picker showed it, and the commit the sandbox started from. */
  base: string
  seedCommit: string
  /** The sandbox's own branch, inside it and when its work comes back. */
  branch: string
  createdAt: number
  agentImage: string
  /** Full IDs from Docker build and create. Names and tags can be reassigned. */
  proxyImage: string
  /** Absent for a sandbox made before the agent lost its network. It can only be brought back and deleted. */
  parts?: { gate: string; web: string; model: string; link: string; agent: string }
  /** Allowed for this sandbox only. */
  allow: SandboxRule[]
  /** The local Docker daemon it was made on (`unix://…`, `npipe://…` or loopback `tcp://`); every command names it. */
  docker?: string
  /**
   * Whether model hosts may be reached directly, outside the broker (P1.29). Absent means off: a direct connection
   * could carry another API key and send the code to a different account.
   */
  directModel?: boolean
  /**
   * Where the last Bring back put the work: the next one moves this branch only while it is still at this commit
   * (P1.7). Absent until the first Bring back, which then goes to `branch`.
   */
  exported?: SandboxExported
  /** OpenCode's server password. */
  password: string
}

export interface SandboxEndpoint {
  url: string
  password: string
  /** The only way to the URL, which is no address: through a pipe into the sandbox. */
  fetch: typeof fetch
}

/** Whether a stored value is a sandbox's record. */
export function isSandboxRecord(value: unknown): value is SandboxRecord {
  const item = value as SandboxRecord | null
  return Boolean(item) && typeof item === 'object' && isSandboxId(item!.id) && isSandboxStack(item!.stack) &&
    Boolean(item!.host) && (item!.host.kind === 'native' || (item!.host.kind === 'wsl' && typeof item!.host.distro === 'string')) &&
    typeof item!.password === 'string' && typeof item!.branch === 'string' &&
    Array.isArray(item!.allow) && (item!.docker === undefined || typeof item!.docker === 'string') &&
    (item!.exported === undefined || (typeof item!.exported?.branch === 'string' && typeof item!.exported?.commit === 'string'))
}

export interface SandboxManagerDependencies {
  db: Database
  host: SandboxHost
  settings: SandboxSettingsStore
  /** A Git runner in a host directory: hardened, may change the repository (bundle, unbundle, update-ref). */
  git(host: HostTarget, directory: string): GitCommandRunner
  /** The gate and its helpers for a Docker architecture (`amd64`, `arm64`), or null when MDE was built without them. */
  programs(arch: string): { gate: string; helper: string } | null
  /** The OpenCode binary to put into images: its path on the host, resolved from the configured executable. */
  opencodeBinary(host: HostTarget): Promise<string>
  /** Tells the renderer that a sandbox's state changed. */
  emit(state: SandboxState): void
  /** The sandbox was stopped: threads in it close their event streams and forget its address. */
  stopped?(id: string): void
  /** The sandbox's OpenCode answers again: threads open in it reconnect. */
  running?(id: string): void
  links?: SandboxLinks
  now?: () => number
  /** The platform MDE runs on; `process.platform` unless a test says otherwise. */
  platform?: NodeJS.Platform
}

/** The pipes into a sandbox, each a Docker command that stays open; tests replace them. */
export interface SandboxLinks {
  gate(host: HostTarget, argv: string[], handlers: GateLinkHandlers): GateConnection
  chat(host: HostTarget, argv: string[]): ChatConnection
  /** Runs a command that reads `input` and ends. */
  send(host: HostTarget, argv: string[], input: string): Promise<void>
}

const SEND_TIMEOUT_MS = 15_000

function dockerLinks(on: SandboxHost): SandboxLinks {
  return {
    gate: (host, argv, handlers) => new GateLink(on.open(host, argv), handlers),
    chat: (host, argv) => new ChatPipe(on.open(host, argv)),
    async send(host, argv, input) {
      const pipe = on.open(host, argv)
      const timer = setTimeout(() => pipe.close(), SEND_TIMEOUT_MS)
      pipe.stream.resume()
      pipe.stream.end(input)
      const { code, stderr } = await pipe.exited
      clearTimeout(timer)
      if (code !== 0) throw new Error(dockerMessage(stderr, 'Could not hand the model settings to the sandbox.'))
    },
  }
}

/**
 * Why sandboxes cannot run on a host of this computer, or null when they can. Only WSL on Windows is supported for
 * now: on macOS the host's OpenCode is a Mac build that cannot run in the Linux container, and Docker Desktop's
 * network has not been checked against the sandbox's rules. Native Linux runs no Inbox at all.
 */
export function sandboxHostProblem(host: HostTarget, platform: NodeJS.Platform): string | null {
  if (host.kind === 'native' && platform === 'darwin') return 'Sandboxes run only in WSL on Windows for now.'
  return null
}

const DOCKER_TIMEOUT_MS = 120_000
const BUILD_TIMEOUT_MS = 30 * 60_000
const MAX_EVENTS = 500

/** The project's local branches with their commits, and the ones some worktree has checked out. */
async function readBranches(git: GitCommandRunner): Promise<{ tips: Map<string, string>; checkedOut: Set<string> }> {
  const refs = await git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/'])
  if (refs.code !== 0) throw new Error('Could not read the project’s branches.')
  const tips = new Map<string, string>()
  for (const line of refs.stdout.split('\n')) {
    const match = /^([0-9a-f]{40,64}) refs\/heads\/(.+)$/.exec(line.trim())
    if (match) tips.set(match[2]!, match[1]!)
  }
  const worktrees = await git(['worktree', 'list', '--porcelain'])
  if (worktrees.code !== 0) throw new Error('Could not read the project’s worktrees.')
  const checkedOut = new Set<string>()
  for (const line of worktrees.stdout.split('\n')) {
    const match = /^branch refs\/heads\/(.+)$/.exec(line.trim())
    if (match) checkedOut.add(match[1]!)
  }
  return { tips, checkedOut }
}

/** The first `<branch>-<n>` (n from 2) that is neither a branch nor checked out. */
export function freeBranch(branch: string, branches: { tips: Map<string, string>; checkedOut: Set<string> }): string {
  for (let n = 2; ; n += 1) {
    const candidate = `${branch}-${n}`
    if (!branches.tips.has(candidate) && !branches.checkedOut.has(candidate)) return candidate
  }
}

/** The project folder inside the sandbox: its checkout, or the folder of it the project is. */
function sandboxFolder(record: SandboxRecord): string {
  return record.prefix ? `/workspace/${record.prefix}` : '/workspace'
}

function hostKey(host: HostTarget): string {
  return host.kind === 'wsl' ? `wsl:${host.distro}` : 'native'
}

/** The names Docker knows a sandbox's pieces by. */
export function sandboxNames(id: string) {
  const prefix = `mde-${id}`
  return {
    agent: `${prefix}-agent`,
    gate: `${prefix}-gate`,
    web: `${prefix}-web`,
    model: `${prefix}-model`,
    link: `${prefix}-link`,
    seeder: `${prefix}-seed`,
    exporter: `${prefix}-export`,
    egress: `${prefix}-egress`,
    work: `${prefix}-work`,
    home: `${prefix}-home`,
    seed: `${prefix}-etc`,
    gateWeb: `${prefix}-gate-web`,
    gateModel: `${prefix}-gate-model`,
    gateControl: `${prefix}-gate-control`,
    // Only sandboxes without `parts` have these, and only deleting one needs them.
    proxy: `${prefix}-proxy`,
    internal: `${prefix}-internal`,
  }
}

/** The containers that run while a sandbox does. Its control link runs only while MDE is connected. */
function containerNames(record: SandboxRecord): string[] {
  const names = sandboxNames(record.id)
  return record.parts ? [names.agent, names.gate, names.web, names.model] : [names.agent, names.proxy]
}

// Docker reports rounded decimal sizes. Only the writable part precedes "(virtual …)".
function dockerBytes(size: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([kKMGTPE]?)B(?: \(virtual [^)]+\))?$/.exec(size)
  if (!match) return null
  const bytes = Math.round(Number(match[1]) * 1000 ** ' KMGTPE'.indexOf(match[2]!.toUpperCase()))
  return Number.isSafeInteger(bytes) ? bytes : null
}

/** Where a Docker command runs: a host (its checked endpoint is read), or a host bound to the daemon a sandbox uses. */
type DockerTarget = HostTarget | { host: HostTarget; docker?: string | undefined }

/** How long a host's checked Docker endpoint is reused before it is read again. */
const ENDPOINT_TTL_MS = 30_000

/**
 * Why MDE will not use this Docker endpoint, or null for one on this computer: a Unix socket, a Windows named pipe,
 * or TCP to a loopback address. SSH and TCP to other hosts would run the sandbox, and receive the project, elsewhere.
 */
export function dockerEndpointProblem(endpoint: string): string | null {
  const value = endpoint.trim()
  if (/^(unix|npipe):\/\/\S+$/i.test(value)) return null
  const tcp = /^tcp:\/\/(\[[^\]]+\]|[^/:]+)(?::\d{1,5})?\/?$/i.exec(value)
  const host = tcp?.[1]?.toLowerCase().replace(/^\[|\]$/g, '')
  if (host && (host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host))) return null
  const shown = value.replace(/^([a-z]+:\/\/)[^@/]*@/i, '$1').slice(0, 120)
  return `Docker points to another machine (${shown}). Sandboxes need Docker on this computer: switch the Docker context or unset DOCKER_HOST, then try again.`
}

function dockerMessage(stderr: string, fallback: string): string {
  const line = dockerProblem(stderr)
  return line ? `${fallback} ${line.replace(/^(?:Error(?: response from daemon)?:\s*)/i, '').slice(0, 400)}` : fallback
}

/** The host and port of a model endpoint's or the reviewer's URL, as the gate knows them. */
function sandboxEndpointOf(value: string): { host: string; port: number } {
  const url = new URL(value)
  return { host: normalizeSandboxHost(url.hostname) ?? '', port: Number(url.port) || (url.protocol === 'http:' ? 80 : 443) }
}

/** The certificates the model helper trusts: Node's own list, the system's when Node can read it, and the person's. */
function trustedCertificates(extra: string): string {
  const system = (() => {
    try {
      const read = (tls as unknown as { getCACertificates?: (kind: string) => string[] }).getCACertificates
      return read ? read('system') : []
    } catch {
      return []
    }
  })()
  return [...tls.rootCertificates, ...system, extra].join('\n')
}

/** The rules the gate enforces, from the settings and the sandbox's own. No model key is among them. */
export function sandboxGateRules(record: Pick<SandboxRecord, 'allow' | 'directModel'>, settings: SandboxSettings, secrets: SandboxSecrets): GateRules {
  const upstream = settings.upstream ? new URL(settings.upstream.url) : null
  // Settings and secrets are read separately. Never pair credentials from one read with a different destination.
  const password = settings.upstream?.hasPassword && secrets.upstream?.url === settings.upstream.url &&
    secrets.upstream.username === settings.upstream.username ? secrets.upstream.password : ''
  const models = settings.endpoints.map((endpoint) => sandboxEndpointOf(endpoint.baseUrl))
  return {
    allow: [...settings.allow, ...record.allow].map(({ host, port, private: privateAccess }) => ({ host, port, ...(privateAccess ? { private: true } : {}) })),
    deny: settings.deny.map(({ host, port }) => ({ host, port })),
    models: models.filter((item, index) => models.findIndex((other) => other.host === item.host && other.port === item.port) === index),
    ...(upstream ? {
      upstream: {
        host: normalizeSandboxHost(upstream.hostname) ?? '',
        port: Number(upstream.port) || 80,
        auth: settings.upstream!.username ? `Basic ${Buffer.from(`${settings.upstream!.username}:${password}`).toString('base64')}` : '',
      },
    } : {}),
    bypass: settings.upstream?.bypass ?? [],
    askSeconds: settings.askSeconds,
    uploadLimit: settings.uploadLimitMb * 1024 * 1024,
    direct: record.directModel === true,
  }
}

/** What the model helper needs: the endpoints with their keys, and the certificates it trusts. */
export function sandboxModelConfig(settings: SandboxSettings, secrets: SandboxSecrets) {
  return {
    providers: settings.endpoints.map((endpoint) => {
      const key = endpoint.hasKey && secrets.endpoints.find((item) => item.id === endpoint.id && item.baseUrl === endpoint.baseUrl)?.key
      return { id: endpoint.id, baseURL: endpoint.baseUrl, ...(key ? { apiKey: key } : {}) }
    }),
    ca: trustedCertificates(settings.ca),
  }
}

const IMAGE_ID = /^sha256:[a-f0-9]{64}$/
const CONTAINER_ID = /^[a-f0-9]{64}$/

class SandboxIdentityError extends Error {
  constructor() {
    super('The sandbox’s containers are not the ones MDE made, so it was not started. Bring back your changes and create a new sandbox if the problem persists.')
  }
}

interface Live {
  status: SandboxState['status']
  /** The rules in force, once the gate and the model helper have confirmed them. */
  revision?: bigint
  policyWarning?: string
  policyTimer?: NodeJS.Timeout
  error?: string
  gate?: GateConnection
  chat?: ChatConnection
  /** What the model helper was last given, as a hash; absent when it has to be given again. */
  configured?: string
  /** One run of the gate, which numbers its events from one. */
  run?: string
  seq: number
  events: SandboxNetworkEvent[]
  questions: Map<string, SandboxQuestion>
  uploaded: number
  attaching?: SandboxEndpoint
}

/**
 * Makes, starts, watches and removes sandboxes. A sandbox's agent shares an empty network with two helpers, one for web
 * requests and one for the model. They reach the outside only through socket files of the gate, a container of its own
 * that checks every connection; see docs/architecture.md, "Sandboxes".
 */
export class SandboxManager {
  private records?: SandboxRecord[]
  private readonly stored: StoredList<SandboxRecord>
  private policyQueue = Promise.resolve()
  private readonly operations = new Map<string, Promise<void>>()
  private disposed = false
  private stoppingForQuit = false
  private readonly live = new Map<string, Live>()
  private readonly endpoints = new Map<string, { at: number; endpoint: Promise<string> }>()
  private readonly links: SandboxLinks
  private readonly now: () => number
  private emitTimer: NodeJS.Timeout | null = null
  private readonly dirty = new Set<string>()

  constructor(private readonly dependencies: SandboxManagerDependencies) {
    this.stored = new StoredList(dependencies.db, 'sandbox')
    this.links = dependencies.links ?? dockerLinks(dependencies.host)
    this.now = dependencies.now ?? Date.now
  }

  /** Order operations per checkout without blocking work on other sandboxes. */
  private serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (this.operations.get(id) ?? Promise.resolve()).then(work)
    const done = () => {
      if (this.operations.get(id) === tail) this.operations.delete(id)
    }
    const tail = result.then(done, done)
    this.operations.set(id, tail)
    return result
  }

  /**
   * The Docker daemon MDE talks to on a host, checked to be on this computer. The `docker` command follows
   * `DOCKER_HOST` and the current context, which can name another machine; builds and copies would then carry the
   * project there before anything failed. Kept for a short while, since reading it is a process (in WSL, wsl.exe).
   */
  private endpointFor(host: HostTarget, fresh = false): Promise<string> {
    const key = hostKey(host)
    const cached = this.endpoints.get(key)
    if (!fresh && cached && this.now() - cached.at < ENDPOINT_TTL_MS) return cached.endpoint
    const endpoint = (async () => {
      const result = await this.dependencies.host.run(host, ['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { timeoutMs: 20_000 })
      const value = result.stdout.trim()
      if (result.code !== 0 || !value) {
        const where = host.kind === 'wsl' ? ` in ${host.distro}` : ''
        throw new Error(`Docker is not installed${where}, or MDE cannot read which Docker it uses.`)
      }
      const problem = dockerEndpointProblem(value)
      if (problem) throw new Error(problem)
      return value
    })()
    this.endpoints.set(key, { at: this.now(), endpoint })
    endpoint.catch(() => {
      if (this.endpoints.get(key)?.endpoint === endpoint) this.endpoints.delete(key)
    })
    return endpoint
  }

  /**
   * Runs a Docker command against a checked local daemon, named outright with `--host`. A sandbox's commands use the
   * daemon it was made on, so a later context switch cannot send them elsewhere.
   */
  private async docker(on: DockerTarget, args: string[], timeoutMs = DOCKER_TIMEOUT_MS, maxBuffer?: number) {
    const host = 'host' in on ? on.host : on
    return this.dependencies.host.run(host, await this.dockerArgv(on, args), { timeoutMs, maxBuffer: Math.max(maxBuffer ?? 0, 16 * 1024 * 1024) })
  }

  private async dockerArgv(on: DockerTarget, args: string[]): Promise<string[]> {
    const endpoint = ('host' in on ? on.docker : undefined) ?? await this.endpointFor('host' in on ? on.host : on)
    const problem = dockerEndpointProblem(endpoint)
    if (problem) throw new Error(problem)
    return ['docker', '--host', endpoint, ...args]
  }

  private async dockerOk(on: DockerTarget, args: string[], failure: string, timeoutMs?: number): Promise<string> {
    const result = await this.docker(on, args, timeoutMs)
    if (result.code !== 0) throw new Error(dockerMessage(result.stderr, failure))
    return result.stdout
  }

  /** Whether Docker answers on the host, and which architecture its daemon runs. */
  private async dockerArch(on: DockerTarget): Promise<string> {
    const host = 'host' in on ? on.host : on
    const result = await this.docker(on, ['version', '--format', '{{.Server.Arch}}'], 20_000)
    const arch = result.stdout.trim()
    if (result.code !== 0 || !arch) {
      const where = host.kind === 'wsl' ? ` in ${host.distro}` : ''
      if (/permission denied/i.test(result.stderr)) throw new Error(`Docker${where} refused MDE: add your user to the docker group, then sign in again.`)
      throw new Error(`Docker is not running${where}, or is not installed. Sandboxes need Docker Engine.`)
    }
    return arch
  }

  async availability(host: HostTarget): Promise<SandboxAvailability> {
    const settings = await this.dependencies.settings.get()
    const configured = settings.endpoints.some((endpoint) => endpoint.models.length > 0)
    const problem = sandboxHostProblem(host, this.dependencies.platform ?? process.platform)
    if (problem) return { available: false, configured, reason: problem }
    try {
      const arch = await this.dockerArch(host)
      if (!this.dependencies.programs(arch)) return { available: false, configured, reason: `This MDE build has no sandbox proxy for ${arch}.` }
      return { available: true, configured }
    } catch (error) {
      return { available: false, configured, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  // ---------------------------------------------------------------- records

  private async load(): Promise<SandboxRecord[]> {
    if (this.records) return this.records
    return this.records = this.stored.load((stored) => {
      // Containers are found by these records, so one that cannot be understood is not passed over.
      if (!stored.every(isSandboxRecord)) throw new Error('Could not read the sandbox records.')
      return stored
    })
  }

  /** All record changes share the policy queue. Publish only after they were saved. */
  private persist(records: SandboxRecord[], snapshot = records): void {
    this.stored.save(snapshot)
    this.records = records
  }

  async exists(id: string): Promise<boolean> {
    return (await this.load()).some((item) => item.id === id)
  }

  async record(id: string): Promise<SandboxRecord> {
    const record = (await this.load()).find((item) => item.id === id)
    if (!record) throw new Error('This sandbox no longer exists.')
    return record
  }

  // ---------------------------------------------------------------- images

  private async ensureProxyImage(on: { host: HostTarget; docker?: string | undefined }, arch: string): Promise<string> {
    const { host } = on
    const programs = this.dependencies.programs(arch)
    if (!programs) throw new Error(`This MDE build has no sandbox proxy for ${arch}.`)
    const tag = proxyImageTag(shortHash(await fs.readFile(programs.gate)), shortHash(await fs.readFile(programs.helper)))
    // A matching tag alone proves nothing. Build from the bundled binary even on
    // cache hits and use only the immutable ID returned by this build.
    const context = await this.dependencies.host.tempDir(host)
    try {
      await this.dependencies.host.copyIn(host, programs.gate, `${context}${GATE_PROGRAM}`, 0o755)
      await this.dependencies.host.copyIn(host, programs.helper, `${context}${HELPER_PROGRAM}`, 0o755)
      const made = await this.dependencies.host.run(host, ['mkdir', '-p', '--', ...SOCKET_FOLDERS.map((name) => `${context}/run/${name}`)])
      if (made.code !== 0) throw new Error('Could not prepare the sandbox proxy image.')
      await this.dependencies.host.writeFile(host, `${context}/Dockerfile`, PROXY_DOCKERFILE)
      const image = (await this.dockerOk(on, [
        'build', '-q',
        // Docker's record of the build would give every build a new ID, and the ID before it would be gone.
        '--provenance=false',
        '-t', tag, '--label', 'mde.sandbox.image=proxy', context,
      ], 'Could not build the sandbox proxy image.', BUILD_TIMEOUT_MS)).trim()
      if (!IMAGE_ID.test(image)) throw new SandboxIdentityError()
      return image
    } finally {
      await this.dependencies.host.removeTempDir(host, context).catch(() => undefined)
    }
  }

  private async ensureAgentImage(on: { host: HostTarget; docker?: string | undefined }, stack: SandboxStack, settings: SandboxSettings): Promise<string> {
    const { host } = on
    const opencode = await this.dependencies.opencodeBinary(host)
    const hashed = await this.dependencies.host.run(host, ['sha256sum', '--', opencode], { timeoutMs: 60_000 })
    const opencodeHash = hashed.stdout.split(/\s/)[0] ?? ''
    if (hashed.code !== 0 || !/^[0-9a-f]{64}$/.test(opencodeHash)) throw new Error('Could not read the OpenCode executable to put into the sandbox image.')
    const spec = sandboxImageSpec(stack, settings)
    const certificates = certificateFiles(settings)
    const dockerfile = agentDockerfile(spec, settings.images, certificates.length)
    const tag = agentImageTag(spec.name, dockerfile, opencodeHash, certificates.map((item) => item.contents))
    if ((await this.docker(on, ['image', 'inspect', '--format', '{{.Id}}', tag])).code === 0) return tag
    const context = await this.dependencies.host.tempDir(host)
    try {
      const copied = await this.dependencies.host.run(host, ['cp', '-L', '--', opencode, `${context}/opencode`], { timeoutMs: 120_000 })
      if (copied.code !== 0) throw new Error('Could not copy the OpenCode executable for the sandbox image.')
      await this.dependencies.host.writeFile(host, `${context}/Dockerfile`, dockerfile)
      await this.dependencies.host.writeFile(host, `${context}/mde-sandbox-start`, START_SCRIPT, 0o755)
      if (certificates.length) {
        const made = await this.dependencies.host.run(host, ['mkdir', '--', `${context}/certificates`])
        if (made.code !== 0) throw new Error('Could not prepare the certificates for the sandbox image.')
        for (const certificate of certificates) await this.dependencies.host.writeFile(host, `${context}/certificates/${certificate.name}`, certificate.contents)
      }
      await this.dockerOk(on, ['build', '-q', '-t', tag, '--label', `mde.sandbox.image=${spec.name}`, ...buildArguments(settings.images), context], `Could not build the ${spec.name} sandbox image.`, BUILD_TIMEOUT_MS)
    } finally {
      await this.dependencies.host.removeTempDir(host, context).catch(() => undefined)
    }
    return tag
  }

  // ---------------------------------------------------------------- create

  /**
   * Makes a sandbox for a new thread: the images, a bundle of `base` as the checkout, its networks, volumes and
   * containers. It is started, and the directory a thread in it uses is returned.
   */
  async create(folder: InboxFolder, base: string, stack: SandboxStack): Promise<{ record: SandboxRecord; directory: string }> {
    if (folder.target.kind === 'sandbox') throw new Error('A sandbox cannot be made from inside another.')
    if (folder.worktree) throw new Error('Start the sandbox from the project itself, not from one of its worktrees.')
    const host: HostTarget = folder.target
    const problem = sandboxHostProblem(host, this.dependencies.platform ?? process.platform)
    if (problem) throw new Error(problem)
    const settings = await this.dependencies.settings.get()
    if (!settings.endpoints.length) throw new Error('Set up an inference endpoint for sandboxes first (Settings, Sandboxes).')
    sandboxImageSpec(stack, settings)
    // Read afresh: nothing of the project goes to Docker until it is known to run on this computer.
    const docker = await this.endpointFor(host, true)
    const pinned = { host, docker }
    const arch = await this.dockerArch(pinned)

    const git = this.dependencies.git(host, folder.directory)
    const refs = await readGitRefs(git)
    const ref = refs.find((item) => item.name === base)
    if (!ref) throw new Error('Choose a branch from the list.')
    const top = await git(['rev-parse', '--show-toplevel'])
    const repository = top.stdout.trim()
    if (top.code !== 0 || !repository.startsWith('/') || /[\u0000-\u001f]/.test(repository)) throw new Error('This folder is not in a Git repository.')
    const shownPrefix = await git(['rev-parse', '--show-prefix'])
    let prefix = shownPrefix.code === 0 ? shownPrefix.stdout.replace(/\n$/, '').replace(/\/$/, '') : ''
    if (/[\u0000-\u001f]/.test(prefix) || prefix.split('/').some((segment) => segment === '.' || segment === '..')) prefix = ''
    const commit = await git(['rev-parse', '--verify', '--quiet', `${ref.ref}^{commit}`])
    const seedCommit = commit.stdout.trim()
    if (commit.code !== 0 || !/^[0-9a-f]{40,64}$/.test(seedCommit)) throw new Error(`Could not read the branch ${base}.`)

    const id = `sbx${randomBytes(6).toString('hex')}`
    const branch = `mde/sandbox-${id.slice(3, 11)}`
    const taken = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    if (taken.code === 0) throw new Error('Please try again.')
    const [proxyImage, agentImage] = await Promise.all([this.ensureProxyImage(pinned, arch), this.ensureAgentImage(pinned, stack, settings)])
    const record: SandboxRecord = {
      id,
      host,
      stack,
      folderId: folder.id,
      repository,
      prefix,
      base,
      seedCommit,
      branch,
      createdAt: this.now(),
      agentImage,
      proxyImage,
      allow: [],
      docker,
      password: randomBytes(24).toString('base64url'),
    }
    const identity = await this.gitIdentity(git)
    return this.serialize(id, async () => {
      // Commit the recovery handle before allocating any resources named for this sandbox.
      await this.queuePolicy(async () => this.persist([...await this.load(), record]))
      try {
        await this.build(record, ref.ref, settings, identity)
      } catch (error) {
        try {
          await this.removeResources(id)
        } catch {
          this.changed(id)
          throw new Error('Sandbox setup and cleanup failed. Open the sandbox overview to retry deletion.', { cause: error })
        }
        throw error
      }
      // Once built, retain the checkout even when the first launch fails.
      await this.connect(record.id, true)
      return { record, directory: sandboxFolder(record) }
    })
  }

  private async gitIdentity(git: GitCommandRunner): Promise<{ name?: string; email?: string }> {
    const read = async (key: string) => {
      const result = await git(['config', '--get', key]).catch(() => null)
      const value = result?.code === 0 ? result.stdout.trim() : ''
      return value && value.length <= 200 && !/[\u0000-\u001f]/.test(value) ? value : undefined
    }
    const [name, email] = await Promise.all([read('user.name'), read('user.email')])
    return { ...(name ? { name } : {}), ...(email ? { email } : {}) }
  }

  private async build(record: SandboxRecord, seedRef: string, settings: SandboxSettings, identity: { name?: string; email?: string }): Promise<void> {
    const { host } = record
    const names = sandboxNames(record.id)
    const label = ['--label', `mde.sandbox=${record.id}`]

    // The checkout goes in as a bundle of the one branch: no working files, nothing untracked, no other refs.
    const context = await this.dependencies.host.tempDir(host)
    try {
      const bundled = await this.dependencies.git(host, record.repository)(['bundle', 'create', '-q', `${context}/seed.bundle`, seedRef])
      if (bundled.code !== 0) throw new Error('Could not pack the branch for the sandbox.')
      await this.dependencies.host.writeFile(host, `${context}/opencode.json`, sandboxOpenCodeConfig(settings.endpoints))

      for (const volume of [names.work, names.home, names.seed]) {
        await this.dockerOk(record, ['volume', 'create', ...label, volume], 'Could not create a sandbox volume.')
      }

      // Mount at the image's prepared path so Docker initializes config/ with the helper's UID.
      // Copy only files. Copying a host directory can replace its ownership on older Docker engines.
      await this.dockerOk(record, ['create', '--name', names.seeder, ...label, '--network', 'none', '--entrypoint', '/bin/true', '-v', `${names.seed}:/etc/mde`, record.agentImage], 'Could not prepare the sandbox.')
      await this.dockerOk(record, ['cp', `${context}/seed.bundle`, `${names.seeder}:/etc/mde/seed.bundle`], 'Could not copy the checkout into the sandbox.', 600_000)
      await this.dockerOk(record, ['cp', `${context}/opencode.json`, `${names.seeder}:/etc/mde/config/opencode.json`], 'Could not copy the sandbox models.')
      await this.docker(record, ['rm', '-f', names.seeder])

      await this.createContainers(record, seedRef, settings, identity)
    } finally {
      await this.dependencies.host.removeTempDir(host, context).catch(() => undefined)
    }
  }

  /** Makes the gate, its network and socket folders, the helpers and the agent, and records their IDs. */
  private async createContainers(record: SandboxRecord, seedRef: string, settings: SandboxSettings, identity: { name?: string; email?: string }): Promise<void> {
    const names = sandboxNames(record.id)
    const label = ['--label', `mde.sandbox=${record.id}`]
    const create = async (args: string[], failure: string): Promise<string> => {
      const id = (await this.dockerOk(record, ['create', '--pull', 'never', ...label, '--restart', 'no', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', ...args], failure)).trim()
      if (!CONTAINER_ID.test(id)) throw new SandboxIdentityError()
      return id
    }
    const small = ['--read-only', '--pids-limit', '256', '--memory', '256m']

    await this.dockerOk(record, ['network', 'create', ...label, names.egress], 'Could not create the network of the sandbox’s gate.')
    for (const volume of [names.gateWeb, names.gateModel, names.gateControl]) {
      await this.dockerOk(record, ['volume', 'create', ...label, volume], 'Could not create a sandbox volume.')
    }
    // The gate first: Docker takes the owner of the socket folders from its image. It is the only part with a network,
    // and only it may reach a proxy running on the host itself, when the settings name one.
    const gate = await create([
      '--name', names.gate, '--network', names.egress, '--add-host', 'host.docker.internal:host-gateway', ...small,
      '-v', `${names.gateWeb}:/run/mde/web`, '-v', `${names.gateModel}:/run/mde/model`, '-v', `${names.gateControl}:/run/mde/control`,
      '--entrypoint', GATE_PROGRAM, record.proxyImage,
    ], 'Could not create the sandbox’s gate.')
    // The web helper brings the network the agent and the model helper join: a loopback device and nothing else. Its
    // host and DNS files are theirs as well. Docker would copy the host's DNS settings, which name the host's networks.
    const web = await create([
      '--name', names.web, '--network', 'none', '--hostname', 'sandbox', '--dns', '127.0.0.1', '--dns-search', '.',
      '--add-host', `${PROXY_ALIAS}:127.0.0.1`, '--add-host', 'sandbox:127.0.0.1', ...small,
      '-v', `${names.gateWeb}:/run/mde/web:ro,nocopy`,
      record.proxyImage, 'web',
    ], 'Could not create the sandbox’s web helper.')
    const model = await create([
      '--name', names.model, '--network', `container:${web}`, ...small,
      '--tmpfs', '/private:rw,noexec,nosuid,nodev,size=1m,mode=0700,uid=65534,gid=65534',
      '-v', `${names.gateModel}:/run/mde/model:ro,nocopy`,
      record.proxyImage, 'model',
    ], 'Could not create the sandbox’s model helper.')

    // MDE's side of the gate, started for as long as MDE is connected. Made here and not when it is needed, since a
    // later build can take the image's ID away. Docker would log what passes, the names of the hosts included.
    const link = await create([
      '--name', names.link, '-i', '--network', 'none', '--log-driver', 'none', ...small,
      '-v', `${names.gateControl}:/run/mde/control:ro,nocopy`,
      record.proxyImage, 'link',
    ], 'Could not create the link to the sandbox’s gate.')

    const proxy = `http://${PROXY_ALIAS}:${PROXY_PORT}`
    const noProxy = `${PROXY_ALIAS},localhost,127.0.0.1`
    const env: string[] = [
      `HTTP_PROXY=${proxy}`, `HTTPS_PROXY=${proxy}`, `http_proxy=${proxy}`, `https_proxy=${proxy}`,
      `NO_PROXY=${noProxy}`, `no_proxy=${noProxy}`,
      `OPENCODE_SERVER_PASSWORD=${record.password}`,
      'OPENCODE_CONFIG_DIR=/etc/mde/config',
      'OPENCODE_DISABLE_MODELS_FETCH=1', 'OPENCODE_DISABLE_AUTOUPDATE=1', 'OPENCODE_DISABLE_FREE_MODELS=1',
      `MDE_SEED_REF=${seedRef}`, `MDE_SANDBOX_BRANCH=${record.branch}`,
      ...(identity.name ? [`GIT_AUTHOR_NAME=${identity.name}`, `GIT_COMMITTER_NAME=${identity.name}`] : []),
      ...(identity.email ? [`GIT_AUTHOR_EMAIL=${identity.email}`, `GIT_COMMITTER_EMAIL=${identity.email}`] : []),
      ...(record.stack === 'java' ? [`JAVA_TOOL_OPTIONS=-Dhttp.proxyHost=${PROXY_ALIAS} -Dhttp.proxyPort=${PROXY_PORT} -Dhttps.proxyHost=${PROXY_ALIAS} -Dhttps.proxyPort=${PROXY_PORT} -Dhttp.nonProxyHosts=localhost`] : []),
    ]
    const agent = await create([
      '--name', names.agent, '--network', `container:${web}`,
      // The image's own files stay writable where the image left them so (a toolchain's cache, such as Go's /go):
      // the agent is not root and has no capabilities, so the system's files stay out of its reach either way.
      // /tmp may run programs (Docker's default is noexec), as `go run` and `go test` build theirs there; the
      // checkout and the home folder could run them anyway.
      '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=2g',
      '--pids-limit', '4096', '--memory', `${settings.memoryMb}m`, '--cpus', String(settings.cpus),
      '--user', `${AGENT_UID}:${AGENT_UID}`,
      '-v', `${names.work}:/workspace`, '-v', `${names.home}:/home/agent`, '-v', `${names.seed}:/etc/mde:ro`,
      ...env.flatMap((entry) => ['-e', entry]),
      record.agentImage,
    ], 'Could not create the sandbox container.')
    await this.change(record, { parts: { gate, web, model, link, agent } })
  }

  /** Changes a record in place, once the change is saved. Whatever holds the record sees it. */
  private change(record: SandboxRecord, patch: Partial<SandboxRecord>): Promise<void> {
    return this.queuePolicy(async () => {
      const records = await this.load()
      this.persist(records, records.map((item) => item === record ? { ...record, ...patch } : item))
      Object.assign(record, patch)
    })
  }

  /** Read daemon metadata only. No helper container, agent start or file access is needed. */
  async diskUsage(id: string): Promise<SandboxDiskUsage> {
    const record = await this.record(id)
    const names = sandboxNames(id)
    const format = [
      '{{range .Volumes}}{{println "volume" .Name .Size}}{{end}}',
      '{{range .Containers}}{{println "container" .Names .Size}}{{end}}',
    ].join('')
    const result = await this.docker(record, ['system', 'df', '--verbose', '--format', format], 60_000)
    if (result.code !== 0) throw new Error('Docker could not measure disk usage.')
    const sizes = new Map<string, number | null>()
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^(volume|container) (\S+) (.+)$/.exec(line)
      if (match) sizes.set(match[1] + ':' + match[2], dockerBytes(match[3]!))
    }
    const containers = containerNames(record).map((name) => sizes.get('container:' + name))
    return {
      workspace: sizes.get('volume:' + names.work) ?? null,
      home: sizes.get('volume:' + names.home) ?? null,
      settings: sizes.get('volume:' + names.seed) ?? null,
      containers: containers.every((size) => size != null) ? containers.reduce<number>((sum, size) => sum + size!, 0) : null,
    }
  }

  /** Docker can copy the mounted configuration even when the agent is stopped. */
  models(id: string): Promise<SandboxModelProvider[]> {
    return this.serialize(id, async () => {
      const record = await this.record(id)
      const { host } = this.dependencies
      const dir = await host.tempDir(record.host)
      try {
        const path = `${dir}/opencode.json`
        await this.dockerOk(record, ['cp', `${sandboxNames(id).agent}:/etc/mde/config/opencode.json`, path], 'Could not read the sandbox models.')
        const result = await host.run(record.host, ['cat', '--', path], { maxBuffer: 16 * 1024 * 1024 })
        if (result.code !== 0) throw new Error('Could not read the sandbox models.')
        return sandboxModelProviders(result.stdout)
      } finally {
        await host.removeTempDir(record.host, dir).catch(() => undefined)
      }
    })
  }

  /**
   * Gives the sandbox the settings' current models by replacing OpenCode's configuration atomically through the seed
   * volume. The gate keeps running, so its upload budget is not reset.
   */
  updateModels(id: string, restart: boolean): Promise<void> {
    return this.serialize(id, async () => {
      const record = await this.record(id)
      const { host, settings } = this.dependencies
      const { endpoints } = await settings.get()
      if (!endpoints.length) throw new Error('Set up a sandbox model endpoint in Settings first.')
      const names = sandboxNames(id)
      const running = (await this.dockerOk(record, ['inspect', '--format', '{{.State.Running}}', names.agent], 'Could not check the sandbox.')).trim() === 'true'
      if (running && !restart) throw new Error('The sandbox is now running. Refresh and confirm the restart.')
      const dir = await host.tempDir(record.host)
      try {
        await host.writeFile(record.host, `${dir}/opencode.json`, sandboxOpenCodeConfig(endpoints))
        await this.dockerOk(record, [
          'create', '--name', names.seeder, '--label', `mde.sandbox=${id}`, '--network', 'none', '--user', `${AGENT_UID}:${AGENT_UID}`, '--read-only',
          '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pull', 'never',
          '--entrypoint', '/bin/mv', '-v', `${names.seed}:/seed`, record.agentImage,
          '/seed/config/models.tmp', '/seed/config/opencode.json',
        ], 'Could not prepare the model update.')
        try {
          await this.dockerOk(record, ['cp', `${dir}/opencode.json`, `${names.seeder}:/seed/config/models.tmp`], 'Could not copy the sandbox models.')
          await this.dockerOk(record, ['start', '-a', names.seeder], 'Could not replace the sandbox models.')
        } finally {
          await this.docker(record, ['rm', '-f', '-v', names.seeder]).catch(() => undefined)
        }
      } finally {
        await host.removeTempDir(record.host, dir).catch(() => undefined)
      }
      if (running) {
        await this.dockerOk(record, ['stop', '-t', '5', names.agent], 'Models saved. Stop and start the sandbox to apply them.')
        this.dependencies.stopped?.(id)
        await this.launch(record)
      }
    })
  }

  // ---------------------------------------------------------------- run

  private liveOf(id: string): Live {
    let live = this.live.get(id)
    if (!live) {
      live = { status: 'stopped', seq: 0, events: [], questions: new Map(), uploaded: 0 }
      this.live.set(id, live)
    }
    return live
  }

  /**
   * The sandbox's OpenCode server, for service discovery. It attaches to running containers (also ones that kept
   * running while MDE was closed) but never starts stopped ones: event streams and page loads ask here on their own,
   * and would otherwise undo Stop. `start` and `withThread` start it.
   */
  endpoint(id: string): Promise<SandboxEndpoint> {
    // Session creation itself calls service discovery. It already holds the operation queue.
    const live = this.live.get(id)
    if (live?.attaching) {
      if (!live.revision || live.status !== 'running') return Promise.reject(new Error('The sandbox disconnected.'))
      return Promise.resolve(live.attaching)
    }
    return this.serialize(id, () => this.connect(id, false))
  }

  private async connect(id: string, start: boolean): Promise<SandboxEndpoint> {
    const record = await this.record(id)
    const live = this.liveOf(id)
    if (live.status === 'running' && live.revision && live.chat?.open) return this.endpointOf(record, live.chat)
    if (!start && !await this.containersRunning(record)) throw new SandboxStoppedError()
    return this.launch(record)
  }

  private endpointOf(record: SandboxRecord, chat: ChatConnection): SandboxEndpoint {
    return { url: SANDBOX_ORIGIN, password: record.password, fetch: chat.fetch }
  }

  /** Whether Docker runs all of the sandbox's containers. Anything else, Docker not answering included, is no. */
  private async containersRunning(record: SandboxRecord): Promise<boolean> {
    if (!record.parts) return false
    const names = containerNames(record)
    const result = await this.docker(record, ['inspect', '--format', '{{.State.Running}}', ...names], 10_000).catch(() => null)
    return result?.code === 0 && result.stdout.trim().split(/\s+/).join(' ') === names.map(() => 'true').join(' ')
  }

  /** Keep the checkout alive from session creation through registration in the Inbox. */
  withThread<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.serialize(id, async () => {
      const endpoint = await this.connect(id, true)
      const live = this.liveOf(id)
      live.attaching = endpoint
      try {
        return await work()
      } finally {
        live.attaching = undefined
      }
    })
  }

  /** The sandbox's containers as Docker has them, checked to be the ones MDE made and to be cut off as they should. */
  private async inspected(record: SandboxRecord): Promise<Record<'gate' | 'web' | 'model' | 'agent', InspectedContainer>> {
    const names = sandboxNames(record.id)
    const result = await this.docker(record, ['inspect', '--type', 'container', '--format', ISOLATION_FORMAT, names.gate, names.web, names.model, names.link, names.agent], 10_000)
    const containers = parseInspected(result.stdout)
    if (!containers || (result.code !== 0 && !/no such container/i.test(result.stderr))) throw new Error(dockerMessage(result.stderr, 'Could not check the sandbox’s containers.'))
    const problem = isolationProblem(record, names, containers)
    if (problem?.kind === 'missing') throw new Error('A container of the sandbox is missing. Bring back your changes and create a new sandbox.')
    if (problem) throw new SandboxIdentityError()
    return { gate: containers.get(names.gate)!, web: containers.get(names.web)!, model: containers.get(names.model)!, agent: containers.get(names.agent)! }
  }

  /** Docker must filter system calls: without that a container can reach the computer's virtual machine host. */
  private async checkSystemCallFilter(record: SandboxRecord): Promise<void> {
    const result = await this.docker(record, ['info', '--format', '{{json .SecurityOptions}}'], 20_000)
    if (result.code !== 0) throw new Error(dockerMessage(result.stderr, 'Could not check Docker’s security settings.'))
    if (!filtersSystemCalls(result.stdout)) throw new Error('Docker runs without its system call filter (seccomp), which sandboxes need. Turn it on in Docker, then try again.')
  }

  private async launch(record: SandboxRecord): Promise<SandboxEndpoint> {
    if (this.stoppingForQuit || this.disposed) throw new Error('MDE is quitting.')
    const { id } = record
    const live = this.liveOf(id)
    live.status = 'starting'
    live.error = undefined
    this.changed(id)
    try {
      if (!record.parts) throw new Error('This sandbox was made by an earlier version of MDE and cannot be started. Bring back its changes, then delete it.')
      const names = sandboxNames(id)
      await this.dockerArch(record)
      const [found] = await Promise.all([this.inspected(record), this.checkSystemCallFilter(record)])
      const { gate, web, model, agent } = record.parts
      // A web helper that starts again brings a new network; whatever runs in the old one has to come along.
      if (!found.web.running && (found.agent.running || found.model.running)) {
        await this.dockerOk(record, ['stop', '-t', '5', names.agent, names.model], 'Could not restart the sandbox.')
        found.agent.running = false
      }
      live.configured = undefined
      // In this order: the helpers' network first, and both helpers before the agent, which could take their ports.
      await this.dockerOk(record, ['start', gate, web, model], 'Could not start the sandbox’s gate.')
      const chat = live.chat = live.chat?.open ? live.chat : this.links.chat(record.host, await this.dockerArgv(record, ['exec', '-i', web, HELPER_PROGRAM, 'chat']))
      await Promise.all([
        this.queuePolicy(() => this.applyPolicy(record)).then(() => {
          if (!live.revision) throw new Error(live.policyWarning ?? 'The sandbox’s gate did not confirm the network rules.')
        }),
        this.waitFor(() => chat.helpersReady(), 'The sandbox’s helpers did not start.', () => chat.open),
      ])
      await this.dockerOk(record, ['start', agent], 'Could not start the sandbox.')
      const authorization = `Basic ${Buffer.from(`opencode:${record.password}`).toString('base64')}`
      await this.waitFor(async () => {
        const response = await chat.fetch(`${SANDBOX_ORIGIN}/api/session/active`, { redirect: 'error', headers: { authorization }, signal: AbortSignal.timeout(3000) })
        await response.body?.cancel()
        return response.ok
      }, 'OpenCode did not start in the sandbox.', () => chat.open, 90_000)
      live.status = 'running'
      this.changed(id)
      this.dependencies.running?.(id)
      return this.endpointOf(record, chat)
    } catch (error) {
      live.chat?.close()
      live.chat = undefined
      live.status = 'failed'
      live.error = error instanceof Error ? error.message : String(error)
      this.changed(id)
      throw error
    }
  }

  private async waitFor(check: () => Promise<boolean>, failure: string, possible: () => boolean, timeoutMs = 30_000): Promise<void> {
    const until = this.now() + timeoutMs
    for (;;) {
      if (await check().catch(() => false)) return
      if (!possible() || this.now() > until) throw new Error(failure)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  // ---------------------------------------------------------------- gate

  /** Opens the link to a running gate: starts the control link's container, which joins a pipe to the gate's socket. */
  private async openGate(record: SandboxRecord, live: Live): Promise<GateConnection> {
    if (live.gate) return live.gate
    if (!record.parts) throw new SandboxIdentityError()
    await this.inspected(record)
    const { link } = record.parts
    // One that an MDE which is gone left running would be joined in the middle of its messages.
    await this.dockerOk(record, ['stop', '-t', '0', link], 'Could not reset the link to the sandbox’s gate.', 10_000)
    const argv = await this.dockerArgv(record, ['start', '-a', '-i', link])
    const mine = () => live.gate === gate
    const gate: GateConnection = this.links.gate(record.host, argv, {
      hello: (run) => {
        if (run === live.run) return
        live.run = run
        live.seq = 0
        live.events = []
        live.uploaded = 0
        this.changed(record.id)
      },
      event: (event, age, uploaded) => {
        live.uploaded = uploaded
        // A new link repeats the gate's whole log.
        if (event.seq <= live.seq) return
        live.seq = event.seq
        live.events.push({ ...event, time: this.now() - age })
        if (live.events.length > MAX_EVENTS) live.events.splice(0, live.events.length - MAX_EVENTS)
        this.changed(record.id)
      },
      question: (question) => {
        live.questions.set(question.id, this.question(record.id, question))
        this.changed(record.id)
      },
      questionGone: (id) => {
        if (live.questions.delete(id)) this.changed(record.id)
      },
      closed: () => {
        if (!mine()) return
        live.gate = undefined
        this.gateLost(record, live)
      },
    })
    live.gate = gate
    try {
      await gate.ready
    } catch (error) {
      if (mine()) live.gate = undefined
      gate.close()
      throw error
    }
    return gate
  }

  /** The link ended without MDE closing it: the gate stopped, or only the link did and is made again. */
  private gateLost(record: SandboxRecord, live: Live): void {
    live.questions.clear()
    this.cancelPolicy(live)
    this.changed(record.id)
    if (this.disposed) return
    void this.queuePolicy(async () => {
      if (this.disposed || live.gate || this.live.get(record.id) !== live) return
      const states = await this.containerStates(record)
      if (states && states.get(sandboxNames(record.id).gate) !== 'running') {
        if (live.status !== 'running') return
        live.status = 'stopped'
        live.chat?.close()
        live.chat = undefined
        this.policyStatus(record, live)
        this.changed(record.id)
        return
      }
      // The gate stops everything by itself once it has heard nothing for 30 seconds.
      this.policyStatus(record, live, 'The link to the sandbox’s gate was lost. Connecting again.')
      this.schedulePolicy(record, live)
    }).catch(() => undefined)
  }

  // Keep writes and their delivery ordered. Renewals run independently so a slow host cannot
  // expire unrelated sandboxes. A queued retry always reads the latest saved settings.
  private queuePolicy<T>(work: () => Promise<T>): Promise<T> {
    const next = this.policyQueue.then(work)
    this.policyQueue = next.then(() => undefined, () => undefined)
    return next
  }

  async settingsView(): Promise<SandboxSettingsView> {
    const settings = await this.dependencies.settings.get()
    const policyWarnings: Record<string, string> = {}
    for (const [id, live] of this.live) {
      if (live.policyWarning) policyWarnings[id] = live.policyWarning
    }
    return { ...settings, policyWarnings }
  }

  saveSettings(update: SandboxSettingsUpdate): Promise<SandboxSettingsView> {
    return this.queuePolicy(async () => {
      const records = await this.load()
      await this.dependencies.settings.save(update, Math.max(0, ...records.map((item) => item.allow.length)))
      await this.applyPolicies(records)
      return this.settingsView()
    })
  }

  refreshPolicies(): Promise<void> {
    return this.queuePolicy(async () => this.applyPolicies(await this.load()))
  }

  private cancelPolicy(live: Live): void {
    clearTimeout(live.policyTimer)
    live.policyTimer = undefined
    live.revision = undefined
  }

  private policyStatus(record: SandboxRecord, live: Live, warning?: string): void {
    if (live.policyWarning === warning) return
    live.policyWarning = warning
    this.changed(record.id)
  }

  private schedulePolicy(record: SandboxRecord, live: Live): void {
    if (this.disposed || this.live.get(record.id) !== live) return
    const revision = live.revision
    const timer = setTimeout(() => {
      if (revision) void this.renewPolicy(record, live, revision)
      else void this.queuePolicy(async () => {
        if (live.policyTimer === timer && !this.disposed) await this.applyPolicies([record])
      })
    }, revision ? 10_000 : 5_000)
    live.policyTimer = timer
    timer.unref()
  }

  private async renewPolicy(record: SandboxRecord, live: Live, revision: bigint): Promise<void> {
    const held = await live.gate?.alive(revision).catch(() => false)
    if (live.revision !== revision) return
    if (held) return this.schedulePolicy(record, live)
    await this.queuePolicy(async () => {
      if (live.revision !== revision) return
      this.cancelPolicy(live)
      await this.blockPolicy(record, live)
      this.schedulePolicy(record, live)
    })
  }

  private async applyPolicies(records: SandboxRecord[]): Promise<void> {
    const discovery = new Map<string, Promise<Map<string, string> | null>>()
    await Promise.all(records.map(async (record) => {
      if (!record.parts) return
      const live = this.liveOf(record.id)
      if (live.gate && !live.policyWarning) return this.applyPolicy(record)
      this.cancelPolicy(live)
      const key = `${hostKey(record.host)}\n${record.docker ?? ''}`
      if (!discovery.has(key)) discovery.set(key, this.containerStates(record))
      const states = await discovery.get(key)!
      const status = states?.get(sandboxNames(record.id).gate)
      if (states && status !== 'running') {
        this.policyStatus(record, live)
        return
      }
      await this.applyPolicy(record)
    }))
  }

  /** Puts the saved rules in force at the gate, then gives the model helper its endpoints and keys. */
  private async applyPolicy(record: SandboxRecord): Promise<void> {
    const live = this.liveOf(record.id)
    this.cancelPolicy(live)
    if (this.disposed) return
    try {
      const gate = await this.openGate(record, live)
      const [settings, secrets] = await Promise.all([this.dependencies.settings.get(), this.dependencies.settings.secrets()])
      if (this.disposed || this.live.get(record.id) !== live) return
      const revision = await gate.setRules(sandboxGateRules(record, settings, secrets))
      const config = JSON.stringify(sandboxModelConfig(settings, secrets))
      const hash = shortHash(config)
      if (live.configured !== hash) {
        live.configured = undefined
        // Through standard input: a key among a command's arguments could be read by other programs.
        await this.links.send(record.host, await this.dockerArgv(record, ['exec', '-i', record.parts!.model, HELPER_PROGRAM, 'configure']), config)
        live.configured = hash
      }
      if (live.gate !== gate) throw new Error('The link to the sandbox’s gate ended.')
      live.revision = revision
      this.policyStatus(record, live)
    } catch (error) {
      await this.blockPolicy(record, live, error instanceof Error ? error.message : '')
    }
    this.schedulePolicy(record, live)
  }

  private async blockPolicy(record: SandboxRecord, live: Live, reason = ''): Promise<void> {
    const blocked = await live.gate?.block().then(() => true, () => false) ?? false
    this.policyStatus(record, live, `${blocked
      ? 'Network access paused. The sandbox did not confirm the saved rules. Retrying.'
      : 'Network rules unconfirmed. The previous rules may still be active for up to 30 seconds. Retrying.'}${reason ? ` (${reason})` : ''}`)
  }

  private question(sandboxId: string, asked: GateQuestion): SandboxQuestion {
    // The gate determines the kind of approval. Missing display details must never offer a host rule.
    const question: SandboxQuestion = { sandboxId, id: asked.id, host: asked.host, port: asked.port, expiresAt: this.now() + asked.left }
    if (asked.via === 'broker') {
      const { provider, method, path } = asked
      question.api = {}
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider)) question.api.provider = provider
      if (/^[A-Za-z0-9_-]{1,64}$/.test(method)) question.api.method = method
      if (path.startsWith('/') && path.length <= 210 && !/[\u0000-\u001f\u007f]/.test(path)) question.api.path = path
    } else if (asked.model) {
      question.model = true
    }
    return question
  }

  /** The person's answer to a blocked connection. "In this sandbox" and "always" also add a rule for next time. */
  decide(sandboxId: string, id: string, decision: SandboxDecision): Promise<void> {
    return this.queuePolicy(() => this.answerQuestion(sandboxId, id, decision))
  }

  private async answerQuestion(sandboxId: string, id: string, decision: SandboxDecision): Promise<void> {
    const record = await this.record(sandboxId)
    const live = this.liveOf(sandboxId)
    const question = live.questions.get(id)
    if (!question || question.expiresAt <= this.now() || !live.revision || !live.gate) throw new Error('That connection is no longer waiting.')
    // A model host has its own answers: rules would not open it, so only the switch can.
    if (question.model ? decision !== 'model' && decision !== 'deny' : decision === 'model') {
      throw new Error('That answer does not fit this connection.')
    }
    // An API call is allowed once at a time: a rule names a host, not a call.
    if (question.api && decision !== 'once' && decision !== 'deny') throw new Error('That answer does not fit this connection.')
    const rule: SandboxRule = { host: question.host, port: question.port }
    const allow = decision === 'once' || decision === 'sandbox' || decision === 'always' || decision === 'model'
    // The gate opens a model host for a yes only once direct access is on, which leaves waiting questions alone.
    if (decision === 'model') await this.saveDirectModel(record, true)
    // A card can still be visible after a policy change cancelled the question. Never persist that grant.
    const waiting = await live.gate?.answer(id, allow)
    live.questions.delete(id)
    this.changed(sandboxId)
    if (!waiting) throw new Error('That connection is no longer waiting.')
    if (decision === 'sandbox' && !record.allow.some((item) => item.host === rule.host && item.port === rule.port)) {
      await this.saveRules(record, [...record.allow, rule])
    }
    if (decision === 'always' || decision === 'deny-always') {
      const records = await this.load()
      await this.dependencies.settings.addRule(allow ? 'allow' : 'deny', rule, Math.max(0, ...records.map((item) => item.allow.length)))
      await this.applyPolicies(records)
    }
  }

  /** Why the tool reviewer at this URL may not judge sandbox threads, or null; see sandboxReviewerProblem. */
  async reviewerProblem(reviewerUrl: string | null): Promise<string | null> {
    return sandboxReviewerProblem(reviewerUrl, (await this.dependencies.settings.get()).endpoints)
  }

  /**
   * Asks the sandbox's gate before MDE sends a review request for one of its threads: the gate allows it only to one
   * of the sandbox's model hosts and within the upload limit, counts it, and logs it. Throws with the reason otherwise.
   */
  async sendReviewer(sandboxId: string, url: string, bytes: number): Promise<void> {
    await this.record(sandboxId)
    const { gate } = this.liveOf(sandboxId)
    if (!gate) throw new Error('The sandbox is not running.')
    const { host, port } = sandboxEndpointOf(url)
    const reason = await gate.external(host, port, bytes)
    if (reason) throw new Error(`The sandbox refused it: ${reason}.`)
  }

  /** Adds or removes a rule of this sandbox only, from its Network tab. */
  setRules(sandboxId: string, allow: SandboxRule[]): Promise<void> {
    return this.queuePolicy(async () => this.saveRules(await this.record(sandboxId), allow))
  }

  /**
   * Turns direct connections to model hosts on or off for this sandbox. On applies at once without cutting anything;
   * off is a restriction, so the gate closes every open connection, the agent's model stream included.
   */
  setDirectModel(sandboxId: string, on: boolean): Promise<void> {
    return this.queuePolicy(async () => this.saveDirectModel(await this.record(sandboxId), on))
  }

  private async saveDirectModel(record: SandboxRecord, on: boolean): Promise<void> {
    if ((record.directModel === true) === on) return
    const records = await this.load()
    const next = { ...record }
    if (on) next.directModel = true
    else delete next.directModel
    await this.persist(records, records.map((item) => item === record ? next : item))
    if (on) record.directModel = true
    else delete record.directModel
    await this.applyPolicies([record])
    this.changed(record.id)
  }

  private async saveRules(record: SandboxRecord, allow: SandboxRule[]): Promise<void> {
    if (allow.length > SANDBOX_LIMITS.rules) throw new Error('Too many sandbox rules.')
    if (allow.length + (await this.dependencies.settings.get()).allow.length > SANDBOX_LIMITS.combinedAllow) {
      throw new Error('Global and sandbox-specific rules together may allow at most 500 hosts per sandbox.')
    }
    for (const rule of allow) {
      const problem = sandboxRuleProblem(rule)
      if (problem) throw new Error(`${rule.host}: ${problem}`)
    }
    const next = allow.map((rule) => ({ host: normalizeSandboxPattern(rule.host), port: rule.port, ...(rule.private ? { private: true } : {}) }))
    const records = await this.load()
    // Renewals retain the original record reference.
    await this.persist(records, records.map((item) => item === record ? { ...item, allow: next } : item))
    record.allow = next
    await this.applyPolicies([record])
    this.changed(record.id)
  }

  async state(sandboxId: string): Promise<SandboxState> {
    const record = await this.record(sandboxId)
    const live = this.liveOf(sandboxId)
    return {
      sandboxId,
      status: live.status,
      policyWarning: live.policyWarning,
      ...(live.error ? { error: live.error } : {}),
      stack: record.stack,
      branch: record.branch,
      base: record.base,
      events: live.events.slice(-200),
      questions: [...live.questions.values()],
      allow: record.allow,
      directModel: record.directModel === true,
      uploaded: live.uploaded,
    }
  }

  private async containerStates(on: DockerTarget): Promise<Map<string, string> | null> {
    const result = await this.docker(on, ['ps', '-a', '--filter', 'name=^mde-sbx', '--format', '{{.Names}}\t{{.State}}'], 20_000).catch(() => null)
    if (!result || result.code !== 0) return null
    const found = new Map<string, string>()
    for (const line of result.stdout.split('\n')) {
      const [name, state] = line.trim().split('\t')
      if (name && state) found.set(name, state)
    }
    return found
  }

  /** One Docker query per daemon, including sandboxes with no threads or live connection. */
  private async containerSnapshot() {
    const records = await this.load()
    const daemonKey = (record: SandboxRecord) => `${hostKey(record.host)}\n${record.docker ?? ''}`
    const daemons = new Map<string, DockerTarget>()
    for (const record of records) daemons.set(daemonKey(record), { host: record.host, docker: record.docker })
    const states = new Map<string, Map<string, string> | null>()
    await Promise.all([...daemons].map(async ([key, on]) => {
      states.set(key, await this.containerStates(on))
    }))
    return records.map((record) => {
      const found = states.get(daemonKey(record))
      return { record, known: !!found, states: containerNames(record).map((name) => found?.get(name)) }
    })
  }

  async quitCandidates() {
    const running: string[] = []
    const unknown: string[] = []
    for (const { record, known, states } of await this.containerSnapshot()) {
      // Even if the others are missing, a single live container needs to be stopped.
      if (this.live.get(record.id)?.status === 'starting' ||
          states.some((state) => state === 'running' || state === 'restarting' || state === 'paused')) {
        running.push(record.id)
      } else if (!known) {
        unknown.push(record.id)
      }
    }
    return { running, unknown }
  }

  async stopForQuit(): Promise<boolean> {
    this.stoppingForQuit = true
    // A sandbox may have started while the dialog was open. Block new launches before checking again.
    const candidates = await this.quitCandidates().catch(() => null)
    if (candidates) {
      const ids = [...candidates.running, ...candidates.unknown]
      const results = await Promise.allSettled(ids.map((id) => this.stop(id)))
      if (results.every((result) => result.status === 'fulfilled')) return true
    }
    this.stoppingForQuit = false
    return false
  }

  async list(): Promise<Omit<SandboxSummary, 'threadIds'>[]> {
    return (await this.containerSnapshot()).map(({ record, known, states }) => {
      const live = this.liveOf(record.id)
      const containers: SandboxSummary['containers'] = !known ? 'unknown'
        : states.some((state) => !state) ? 'missing'
        : states.every((state) => state === 'running') ? 'running'
        : states.some((state) => state === 'running') ? 'partly'
        : 'stopped'
      return {
        sandboxId: record.id,
        folderId: record.folderId,
        stack: record.stack,
        branch: record.branch,
        base: record.base,
        createdAt: record.createdAt,
        host: record.host.kind === 'wsl' ? `WSL: ${record.host.distro}` : 'This computer',
        status: live.status,
        policyWarning: live.policyWarning,
        ...(live.error ? { error: live.error } : {}),
        containers,
        questions: live.questions.size,
        uploaded: live.uploaded,
        allow: record.allow,
        directModel: record.directModel === true,
      }
    })
  }

  /**
   * Runs an argv in the sandbox's agent container, as the agent's user, in the thread's project folder there. For
   * looking only (Changes, Git graph, Files): it refuses when the sandbox is not running rather than starting it.
   */
  private async inside(sandboxId: string, argv: string[], maxBuffer?: number): Promise<{ stdout: string; stderr: string; code: number }> {
    const record = await this.record(sandboxId)
    const names = sandboxNames(sandboxId)
    const result = await this.docker(record, ['exec', '-u', String(AGENT_UID), '-w', sandboxFolder(record), names.agent, ...argv], 60_000, maxBuffer)
    if (result.code !== 0 && /is not running|No such container|Cannot connect to the Docker daemon/i.test(result.stderr)) {
      throw new Error('The sandbox is not running. Start it to see its files and changes.')
    }
    return result
  }

  /**
   * A login shell in the sandbox's agent container, for a terminal pane: as the agent's user, in the project folder
   * there, with a terminal. It runs under the sandbox's rules like the agent does (the container's own proxy
   * settings, no other network). The machine to run it on comes with it. Docker refuses it when the sandbox is not
   * running; the pane says so and its Restart tries again.
   */
  async terminal(sandboxId: string): Promise<{ host: HostTarget; argv: string[] }> {
    const record = await this.record(sandboxId)
    const endpoint = record.docker ?? await this.endpointFor(record.host)
    const problem = dockerEndpointProblem(endpoint)
    if (problem) throw new Error(problem)
    return {
      host: record.host,
      argv: [
        'docker', '--host', endpoint, 'exec', '-it', '-u', String(AGENT_UID), '-w', sandboxFolder(record),
        '-e', 'TERM=xterm-256color', '-e', 'COLORTERM=truecolor',
        sandboxNames(sandboxId).agent, 'bash', '-l',
      ],
    }
  }

  /** Git in the sandbox's checkout, with the same safety options as any checkout. */
  gitRunner(sandboxId: string, priority: SpawnPriority = 'interactive'): GitCommandRunner {
    return createExecGitRunner((argv) => this.inside(sandboxId, argv), priority)
  }

  /** The thread's project folder inside the sandbox, for the Files tree and viewer. */
  async files(sandboxId: string): Promise<CommandFolder> {
    return { root: sandboxFolder(await this.record(sandboxId)), run: (argv, options) => this.inside(sandboxId, argv, options?.maxBuffer) }
  }

  /**
   * An existing sandbox a new thread of the same project joins: its checkout's folder there. The thread's OpenCode
   * session starts it when it is stopped (`endpoint`).
   */
  async join(sandboxId: string, folderId: string): Promise<{ record: SandboxRecord; directory: string }> {
    return this.serialize(sandboxId, async () => {
      const record = await this.record(sandboxId)
      if (record.folderId !== folderId) throw new Error('This sandbox belongs to another project.')
      return { record, directory: sandboxFolder(record) }
    })
  }

  /** Starts the sandbox, or connects to it again when its containers kept running while MDE was closed. */
  async start(sandboxId: string): Promise<void> {
    await this.serialize(sandboxId, () => this.connect(sandboxId, true))
  }

  /** Batches state changes into one message to the renderer at most every 150 ms. */
  private changed(id: string): void {
    this.dirty.add(id)
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      const ids = [...this.dirty]
      this.dirty.clear()
      for (const sandboxId of ids) void this.state(sandboxId).then((state) => this.dependencies.emit(state), () => undefined)
    }, 150)
  }

  // ---------------------------------------------------------------- results

  /**
   * Brings the sandbox's work back to the project as its branch: the checkout's commits plus, as one more commit,
   * whatever is not committed yet. It comes as a bundle that Git only unpacks (no hooks, no checkout), and the
   * branch is then pointed at it. The project's working files are not touched.
   *
   * The branch is moved only while no worktree of the project has it checked out and it is still where the last
   * Bring back left it (or does not exist yet); otherwise the answer is a conflict and nothing changes in the
   * project. `newBranch` puts the work on the next free `<branch>-<n>` instead, and later Bring backs follow it.
   */
  exportChanges(sandboxId: string, newBranch = false): Promise<SandboxExportResult> {
    return this.serialize(sandboxId, () => this.exportCheckout(sandboxId, newBranch))
  }

  private async exportCheckout(sandboxId: string, newBranch: boolean): Promise<SandboxExportResult> {
    const record = await this.record(sandboxId)
    const names = sandboxNames(sandboxId)
    // Docker would silently create an empty volume on a missing mount. Never start the
    // agent or proxy for recovery, even when both containers are gone.
    const volumes = (await this.dockerOk(record, [
      'volume', 'ls', '--filter', `name=^mde-${record.id}-`, '--format', '{{.Name}}',
    ], 'Could not check the sandbox volumes.')).trim().split(/\s+/)
    if (!volumes.includes(names.work)) throw new Error('The sandbox workspace volume is missing. No changes were exported.')
    const git = this.dependencies.git(record.host, record.repository)
    const identity = await this.gitIdentity(git)
    const limits = await this.dependencies.settings.get()
    const nonce = randomBytes(12).toString('hex')
    const bundle = `/tmp/export-${nonce}.bundle`
    const ref = `refs/mde/export-${nonce}`
    const script = [
      'set -eu',
      'cd /workspace',
      ': "${GIT_AUTHOR_NAME:=MDE sandbox}" "${GIT_AUTHOR_EMAIL:=sandbox@mde.invalid}"',
      ': "${GIT_COMMITTER_NAME:=$GIT_AUTHOR_NAME}" "${GIT_COMMITTER_EMAIL:=$GIT_AUTHOR_EMAIL}"',
      'export GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL',
      `export GIT_INDEX_FILE=/tmp/mde-export-${nonce}`,
      `trap 'rm -f "$GIT_INDEX_FILE"; git update-ref -d "${ref}"' EXIT`,
      'git read-tree HEAD',
      'git add -A',
      'tree=$(git write-tree)',
      'if [ "$tree" = "$(git rev-parse "HEAD^{tree}")" ]; then commit=$(git rev-parse HEAD); else commit=$(git commit-tree "$tree" -p HEAD -m "Uncommitted changes from the MDE sandbox"); fi',
      'git update-ref "$3" "$commit"',
      'if [ "$commit" = "$1" ]; then git bundle create -q "$2" "$3"; else git bundle create -q "$2" "$3" "^$1"; fi',
      'printf "%s\\n" "$commit"',
    ].join('\n')
    const context = await this.dependencies.host.tempDir(record.host)
    let helper = ''
    try {
      // Keep user-level Git exclusions when the home volume is available. The
      // helper owns the bundle and has no access to the agent's network.
      helper = (await this.dockerOk(record, [
        'create', '--name', names.exporter, '--label', `mde.sandbox=${record.id}`, '--network', 'none',
        '--pull', 'never', '--user', `${AGENT_UID}:${AGENT_UID}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', '4096', '--memory', `${limits.memoryMb}m`, '--cpus', String(limits.cpus),
        '--mount', `type=volume,source=${names.work},target=/workspace,volume-nocopy`,
        ...(volumes.includes(names.home) ? ['--mount', `type=volume,source=${names.home},target=/home/agent,readonly,volume-nocopy`] : []),
        ...(identity.name ? ['-e', `GIT_AUTHOR_NAME=${identity.name}`] : []),
        ...(identity.email ? ['-e', `GIT_AUTHOR_EMAIL=${identity.email}`] : []),
        '--entrypoint', '/bin/sh', '--', record.agentImage, '-c', script, 'mde-export', record.seedCommit, bundle, ref,
      ], 'Could not prepare the offline export. Check that the sandbox image is still available.')).trim()
      const exported = await this.dockerOk(record, ['start', '-a', helper], 'Could not collect the sandbox’s changes.', 300_000)
      const commit = exported.trim().split('\n').at(-1) ?? ''
      if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('The sandbox reported no commit.')
      await this.dockerOk(record, ['cp', `${helper}:${bundle}`, `${context}/export.bundle`], 'Could not copy the changes out of the sandbox.', 600_000)
      const unpacked = await git(['bundle', 'unbundle', `${context}/export.bundle`])
      const line = unpacked.stdout.split('\n').find((entry) => entry.trim().endsWith(` ${ref}`))
      const sha = line?.trim().split(' ')[0]
      if (unpacked.code !== 0 || sha !== commit) throw new Error('Git could not unpack the sandbox’s changes.')
      const target = await this.exportTarget(record, git, newBranch)
      if ('conflict' in target) return target.conflict
      // The old value makes Git refuse the move if the branch changed since it was read. All zeros means it must not
      // exist yet (an empty argument might not survive wsl.exe).
      const expected = target.expected ?? '0'.repeat(commit.length)
      const updated = await git(['update-ref', '-m', 'MDE sandbox changes', `refs/heads/${target.branch}`, commit, expected])
      if (updated.code !== 0) {
        const branches = await readBranches(git)
        return { status: 'conflict', reason: 'changed', branch: target.branch, suggestion: freeBranch(record.branch, branches) }
      }
      const last = { branch: target.branch, commit }
      await this.change(record, { exported: last })
      return { status: 'done', branch: target.branch, commit }
    } finally {
      if (helper) await this.docker(record, ['rm', '-f', '-v', helper]).catch(() => undefined)
      await this.dependencies.host.removeTempDir(record.host, context).catch(() => undefined)
    }
  }

  /** The branch a Bring back may move and the value it must still have, or the conflict that leaves it alone. */
  private async exportTarget(record: SandboxRecord, git: GitCommandRunner, newBranch: boolean): Promise<{ branch: string; expected: string | null } | { conflict: SandboxExportResult }> {
    const branches = await readBranches(git)
    if (newBranch) return { branch: freeBranch(record.branch, branches), expected: null }
    const branch = record.exported?.branch ?? record.branch
    const suggestion = freeBranch(record.branch, branches)
    if (branches.checkedOut.has(branch)) return { conflict: { status: 'conflict', reason: 'checked-out', branch, suggestion } }
    const current = branches.tips.get(branch)
    if (current === undefined) return { branch, expected: null }
    if (record.exported?.branch === branch && record.exported.commit === current) return { branch, expected: current }
    return { conflict: { status: 'conflict', reason: 'changed', branch, suggestion } }
  }

  // ---------------------------------------------------------------- stop and remove

  stop(sandboxId: string): Promise<void> {
    return this.serialize(sandboxId, () => this.stopContainers(sandboxId))
  }

  private async stopContainers(sandboxId: string): Promise<void> {
    const record = await this.record(sandboxId)
    const live = this.liveOf(sandboxId)
    const result = await this.docker(record, ['stop', '-t', '5', ...containerNames(record)])
    // A container that is already gone counts as stopped. Anything else leaves the sandbox as it was, and says so.
    const lines = result.stderr.split('\n').map((line) => line.trim()).filter(Boolean)
    const gone = lines.length > 0 && lines.every((line) => /no such container/i.test(line))
    if (result.code !== 0 && !gone) {
      live.error = dockerMessage(lines.filter((line) => !/no such container/i.test(line)).join('\n'), 'Could not stop the sandbox.')
      this.changed(sandboxId)
      throw new Error(live.error)
    }
    live.error = undefined
    live.policyWarning = undefined
    live.status = 'stopped'
    this.disconnect(live)
    this.changed(sandboxId)
    this.dependencies.stopped?.(sandboxId)
  }

  /** Closes the pipes into a sandbox. Without a link its gate permits nothing after 30 seconds. */
  private disconnect(live: Live): void {
    const { gate, chat } = live
    // Forgotten first, so that closing does not look like losing them.
    live.gate = undefined
    live.chat = undefined
    live.configured = undefined
    gate?.close()
    chat?.close()
    this.cancelPolicy(live)
    live.questions.clear()
  }

  /**
   * Removes the containers, networks and volumes; the work that was not brought back is lost. Refuses, and keeps
   * the sandbox, when Docker cannot be reached or does not remove them: nothing is left behind unseen.
   */
  remove(sandboxId: string): Promise<void> {
    return this.serialize(sandboxId, () => this.removeResources(sandboxId))
  }

  private async removeResources(sandboxId: string): Promise<void> {
    const record = await this.record(sandboxId)
    await this.destroy(record)
    await this.queuePolicy(async () => {
      const live = this.live.get(sandboxId)
      if (live) this.disconnect(live)
      this.live.delete(sandboxId)
      await this.persist((await this.load()).filter((item) => item.id !== sandboxId))
    })
  }

  private async destroy(record: SandboxRecord): Promise<void> {
    const names = sandboxNames(record.id)
    try {
      await this.dockerArch(record)
    } catch (error) {
      throw new Error(`The sandbox was not deleted. ${error instanceof Error ? error.message : String(error)}`)
    }
    const live = this.live.get(record.id)
    if (live) this.disconnect(live)
    // By label first: it finds what a failed attempt left as well.
    const labelled = await this.docker(record, ['ps', '-aq', '--no-trunc', '--filter', `label=mde.sandbox=${record.id}`])
    const others = labelled.code === 0 ? labelled.stdout.split(/\s+/).filter((id) => CONTAINER_ID.test(id)) : []
    if (others.length) await this.dockerRemove(record, ['rm', '-f', '-v', ...others], 'containers')
    await this.dockerRemove(record, ['rm', '-f', '-v', names.agent, names.link, names.model, names.web, names.gate, names.proxy, names.seeder, names.exporter], 'containers')
    await this.dockerRemove(record, ['network', 'rm', names.internal, names.egress], 'networks')
    await this.dockerRemove(record, ['volume', 'rm', '-f', names.work, names.home, names.seed, names.gateWeb, names.gateModel, names.gateControl], 'volumes')
  }

  /** What is already gone counts as removed (a sandbox whose containers went missing can still be deleted). */
  private async dockerRemove(record: SandboxRecord, args: string[], what: string): Promise<void> {
    const result = await this.docker(record, args)
    if (result.code === 0) return
    const lines = result.stderr.split('\n').map((line) => line.trim()).filter(Boolean)
    const gone = /no such (container|network|volume)|(?:network|volume) mde-[^ ]+ not found|removal of container \S+ is already in progress/i
    // `docker network rm` adds its exit status as a line of its own.
    const problems = lines.filter((line) => !gone.test(line) && !/^exit status \d+$/.test(line))
    if (!lines.some((line) => gone.test(line)) || problems.length) throw new Error(dockerMessage(problems.join('\n'), `The sandbox was not fully deleted: Docker did not remove its ${what}.`))
  }

  /**
   * Stops watching every sandbox. The containers keep running for the next start of MDE, but their gates close the
   * network after 30 seconds without it.
   */
  dispose(): void {
    this.disposed = true
    for (const live of this.live.values()) this.disconnect(live)
    if (this.emitTimer) clearTimeout(this.emitTimer)
  }
}
