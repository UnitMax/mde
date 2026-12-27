import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as tls from 'node:tls'
import type { HostTarget, InboxFolder } from '@shared/types'
import {
  SANDBOX_LIMITS,
  isSandboxId,
  isSandboxStack,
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
import type { SandboxHost } from './host'
import {
  AGENT_OPENCODE_PORT,
  AGENT_UID,
  CONTROL_PORT,
  OPENCODE_FORWARD_PORT,
  PROXY_ALIAS,
  PROXY_DOCKERFILE,
  PROXY_PORT,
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
  proxyContainer?: string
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
  /** OpenCode's server password and the proxy's control token; both reach only the loopback-published ports. */
  password: string
  token: string
}

export interface SandboxEndpoint {
  url: string
  password: string
}

/** Whether a stored value is a sandbox's record. */
export function isSandboxRecord(value: unknown): value is SandboxRecord {
  const item = value as SandboxRecord | null
  return Boolean(item) && typeof item === 'object' && isSandboxId(item!.id) && isSandboxStack(item!.stack) &&
    Boolean(item!.host) && (item!.host.kind === 'native' || (item!.host.kind === 'wsl' && typeof item!.host.distro === 'string')) &&
    typeof item!.password === 'string' && typeof item!.token === 'string' && typeof item!.branch === 'string' &&
    Array.isArray(item!.allow) && (item!.docker === undefined || typeof item!.docker === 'string') &&
    (item!.exported === undefined || (typeof item!.exported?.branch === 'string' && typeof item!.exported?.commit === 'string'))
}

export interface SandboxManagerDependencies {
  db: Database
  host: SandboxHost
  settings: SandboxSettingsStore
  /** A Git runner in a host directory: hardened, may change the repository (bundle, unbundle, update-ref). */
  git(host: HostTarget, directory: string): GitCommandRunner
  /** The proxy binary for a Docker architecture (`amd64`, `arm64`), or null when MDE was built without it. */
  proxyBinary(arch: string): string | null
  /** The OpenCode binary to put into images: its path on the host, resolved from the configured executable. */
  opencodeBinary(host: HostTarget): Promise<string>
  /** Tells the renderer that a sandbox's state changed. */
  emit(state: SandboxState): void
  /** The sandbox was stopped: threads in it close their event streams and forget its address. */
  stopped?(id: string): void
  /** The sandbox's OpenCode answers again: threads open in it reconnect. */
  running?(id: string): void
  fetch?: typeof fetch
  now?: () => number
  /** The platform MDE runs on; `process.platform` unless a test says otherwise. */
  platform?: NodeJS.Platform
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
    proxy: `${prefix}-proxy`,
    seeder: `${prefix}-seed`,
    exporter: `${prefix}-export`,
    internal: `${prefix}-internal`,
    egress: `${prefix}-egress`,
    work: `${prefix}-work`,
    home: `${prefix}-home`,
    seed: `${prefix}-etc`,
  }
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
  const line = stderr.split('\n').map((item) => item.trim()).filter(Boolean).at(-1)
  return line ? `${fallback} ${line.replace(/^(?:Error(?: response from daemon)?:\s*)/i, '').slice(0, 400)}` : fallback
}

/** The certificates the proxy trusts: Node's own list, the system's when Node can read it, and the person's. */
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

/** The policy the proxy enforces, built from the settings and the sandbox's own rules. */
export function sandboxPolicy(record: Pick<SandboxRecord, 'allow' | 'directModel'>, settings: SandboxSettings, secrets: SandboxSecrets) {
  // Settings and secrets are read separately. Never pair credentials from one read with a different destination.
  const providers = settings.endpoints.map((endpoint) => {
    const key = endpoint.hasKey && secrets.endpoints.find((item) => item.id === endpoint.id && item.baseUrl === endpoint.baseUrl)?.key
    return { id: endpoint.id, baseURL: endpoint.baseUrl, ...(key ? { apiKey: key } : {}) }
  })
  const password = settings.upstream?.hasPassword && secrets.upstream?.url === settings.upstream.url &&
    secrets.upstream.username === settings.upstream.username ? secrets.upstream.password : ''
  return {
    allow: [...settings.allow, ...record.allow].map(({ host, port, private: privateAccess }) => ({ host, port, ...(privateAccess ? { private: true } : {}) })),
    deny: settings.deny.map(({ host, port }) => ({ host, port })),
    providers,
    ...(settings.upstream ? {
      upstream: {
        url: settings.upstream.url,
        ...(settings.upstream.username ? { username: settings.upstream.username, password } : {}),
        bypass: settings.upstream.bypass,
      },
    } : {}),
    ca: trustedCertificates(settings.ca),
    askSeconds: settings.askSeconds,
    ...(settings.uploadLimitMb > 0 ? { uploadLimit: settings.uploadLimitMb * 1024 * 1024 } : {}),
    ...(record.directModel === true ? { directModelAccess: true } : {}),
  }
}

const IMAGE_ID = /^sha256:[a-f0-9]{64}$/
const CONTAINER_ID = /^[a-f0-9]{64}$/

class ProxyIdentityError extends Error {
  constructor() {
    super('Sandbox proxy identity could not be verified. Network access is unconfirmed. Bring back your changes and create a new sandbox if the problem persists.')
  }
}

interface Live {
  status: SandboxState['status']
  revision?: string
  legacyStopped?: boolean
  policyWarning?: string
  policyTimer?: NodeJS.Timeout
  error?: string
  control?: string
  opencode?: string
  events: SandboxNetworkEvent[]
  questions: Map<string, SandboxQuestion>
  uploaded: number
  loop?: AbortController
  attaching?: SandboxEndpoint
}

/**
 * Makes, starts, watches and removes sandboxes. Every sandbox is an agent container on an internal Docker network
 * (no route out, no address of the host's) and a proxy container that is the only way out; see
 * docs/architecture.md, "Sandboxes".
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
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private emitTimer: NodeJS.Timeout | null = null
  private readonly dirty = new Set<string>()

  constructor(private readonly dependencies: SandboxManagerDependencies) {
    this.stored = new StoredList(dependencies.db, 'sandbox')
    this.fetch = dependencies.fetch ?? globalThis.fetch.bind(globalThis)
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
    const endpoint = ('host' in on ? on.docker : undefined) ?? await this.endpointFor(host)
    const problem = dockerEndpointProblem(endpoint)
    if (problem) throw new Error(problem)
    return this.dependencies.host.run(host, ['docker', '--host', endpoint, ...args], { timeoutMs, maxBuffer: Math.max(maxBuffer ?? 0, 16 * 1024 * 1024) })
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
      if (!this.dependencies.proxyBinary(arch)) return { available: false, configured, reason: `This MDE build has no sandbox proxy for ${arch}.` }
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
    const binary = this.dependencies.proxyBinary(arch)
    if (!binary) throw new Error(`This MDE build has no sandbox proxy for ${arch}.`)
    const tag = proxyImageTag(shortHash(await fs.readFile(binary)))
    // A matching tag alone proves nothing. Build from the bundled binary even on
    // cache hits and use only the immutable ID returned by this build.
    const context = await this.dependencies.host.tempDir(host)
    try {
      await this.dependencies.host.copyIn(host, binary, `${context}/mde-sandbox-proxy`, 0o755)
      await this.dependencies.host.writeFile(host, `${context}/Dockerfile`, PROXY_DOCKERFILE)
      const image = (await this.dockerOk(on, ['build', '-q', '-t', tag, '--label', 'mde.sandbox.image=proxy', context], 'Could not build the sandbox proxy image.', BUILD_TIMEOUT_MS)).trim()
      if (!IMAGE_ID.test(image)) throw new ProxyIdentityError()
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
      token: randomBytes(32).toString('base64url'),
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

      await this.dockerOk(record, ['network', 'create', '--internal', '-o', 'com.docker.network.bridge.inhibit_ipv4=true', ...label, names.internal], 'Could not create the sandbox network.')
      await this.dockerOk(record, ['network', 'create', ...label, names.egress], 'Could not create the sandbox’s outside network.')
      const subnet = (await this.dockerOk(record, ['network', 'inspect', '--format', '{{(index .IPAM.Config 0).Subnet}}', names.internal], 'Could not read the sandbox network.')).trim()
      if (!/^[0-9.]+\/\d{1,2}$/.test(subnet)) throw new Error('Docker gave the sandbox network no IPv4 subnet.')
      for (const volume of [names.work, names.home, names.seed]) {
        await this.dockerOk(record, ['volume', 'create', ...label, volume], 'Could not create a sandbox volume.')
      }

      // Mount at the image's prepared path so Docker initializes config/ with the helper's UID.
      // Copy only files. Copying a host directory can replace its ownership on older Docker engines.
      await this.dockerOk(record, ['create', '--name', names.seeder, ...label, '--network', 'none', '--entrypoint', '/bin/true', '-v', `${names.seed}:/etc/mde`, record.agentImage], 'Could not prepare the sandbox.')
      await this.dockerOk(record, ['cp', `${context}/seed.bundle`, `${names.seeder}:/etc/mde/seed.bundle`], 'Could not copy the checkout into the sandbox.', 600_000)
      await this.dockerOk(record, ['cp', `${context}/opencode.json`, `${names.seeder}:/etc/mde/config/opencode.json`], 'Could not copy the sandbox models.')
      await this.docker(record, ['rm', '-f', names.seeder])

      const proxyContainer = (await this.dockerOk(record, [
        'create', '--pull', 'never', '--name', names.proxy, ...label, '--label', 'mde.sandbox.policy=lease-v1',
        '--network', names.egress,
        '-p', `127.0.0.1::${OPENCODE_FORWARD_PORT}`, '-p', `127.0.0.1::${CONTROL_PORT}`,
        '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', '256', '--memory', '256m', '--restart', 'no',
        // Only the proxy may reach a proxy running on the host itself, when the settings name one.
        '--add-host', 'host.docker.internal:host-gateway',
        '-e', `MDE_PROXY_TOKEN=${record.token}`,
        '-e', `MDE_INTERNAL_SUBNET=${subnet}`,
        '-e', `MDE_AGENT_ADDRESS=${names.agent}:${AGENT_OPENCODE_PORT}`,
        record.proxyImage,
      ], 'Could not create the sandbox proxy.')).trim()
      if (!CONTAINER_ID.test(proxyContainer)) throw new ProxyIdentityError()
      await this.queuePolicy(async () => {
        const records = await this.load()
        await this.persist(records, records.map((item) => item === record ? { ...record, proxyContainer } : item))
        record.proxyContainer = proxyContainer
      })
      await this.dockerOk(record, ['network', 'connect', '--alias', PROXY_ALIAS, names.internal, proxyContainer], 'Could not connect the sandbox proxy.')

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
      await this.dockerOk(record, [
        'create', '--name', names.agent, ...label,
        '--network', names.internal,
        '--hostname', 'sandbox',
        // Docker copies the host's search domains otherwise, which name the host's networks.
        '--dns-search', '.',
        // The image's own files stay writable where the image left them so (a toolchain's cache, such as Go's /go):
        // the agent is not root and has no capabilities, so the system's files stay out of its reach either way.
        // /tmp may run programs (Docker's default is noexec), as `go run` and `go test` build theirs there; the
        // checkout and the home folder could run them anyway.
        '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=2g',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', '4096', '--memory', `${settings.memoryMb}m`, '--cpus', String(settings.cpus),
        '--user', `${AGENT_UID}:${AGENT_UID}`,
        '--restart', 'no',
        '-v', `${names.work}:/workspace`, '-v', `${names.home}:/home/agent`, '-v', `${names.seed}:/etc/mde:ro`,
        ...env.flatMap((entry) => ['-e', entry]),
        record.agentImage,
      ], 'Could not create the sandbox container.')
    } finally {
      await this.dependencies.host.removeTempDir(host, context).catch(() => undefined)
    }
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
    const agent = sizes.get('container:' + names.agent)
    const proxy = sizes.get('container:' + names.proxy)
    return {
      workspace: sizes.get('volume:' + names.work) ?? null,
      home: sizes.get('volume:' + names.home) ?? null,
      settings: sizes.get('volume:' + names.seed) ?? null,
      containers: agent != null && proxy != null ? agent + proxy : null,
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

  /** Replace the config atomically through the seed volume. Never restart the proxy or reset its upload budget. */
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
          'create', '--name', names.seeder, '--network', 'none', '--user', `${AGENT_UID}:${AGENT_UID}`, '--read-only',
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
      live = { status: 'stopped', events: [], questions: new Map(), uploaded: 0 }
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
    if (live.legacyStopped) throw new Error(live.policyWarning)
    if (live.status === 'running' && live.revision && live.opencode) {
      const url = live.opencode
      await this.verifiedProxy(record, url, OPENCODE_FORWARD_PORT)
      if (!live.revision || live.opencode !== url) throw new ProxyIdentityError()
      return { url, password: record.password }
    }
    if (!start && !await this.containersRunning(record)) throw new SandboxStoppedError()
    return this.launch(record)
  }

  /** Whether Docker runs both of the sandbox's containers. Anything else, Docker not answering included, is no. */
  private async containersRunning(record: SandboxRecord): Promise<boolean> {
    const names = sandboxNames(record.id)
    const result = await this.docker(record, ['inspect', '--format', '{{.State.Running}}', names.proxy, names.agent], 10_000).catch(() => null)
    return result?.code === 0 && result.stdout.trim().split(/\s+/).join(' ') === 'true true'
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

  /** Verify both IDs by name. When sending a token, also bind the cached address
   * to the running container so a recycled loopback port cannot receive it. */
  private async verifiedProxy(record: SandboxRecord, address?: string, port = CONTROL_PORT): Promise<string> {
    const id = record.proxyContainer
    if (typeof id !== 'string' || !CONTAINER_ID.test(id) || typeof record.proxyImage !== 'string' || !IMAGE_ID.test(record.proxyImage)) throw new ProxyIdentityError()
    const binding = address ? ` {{.State.Running}} {{range index .NetworkSettings.Ports "${port}/tcp"}}{{.HostIp}}:{{.HostPort}}{{end}}` : ''
    const result = await this.docker(record, [
      'inspect', '--type', 'container', '--format', '{{.Id}} {{.Image}}' + binding, sandboxNames(record.id).proxy,
    ], 5000).catch(() => null)
    const expected = `${id} ${record.proxyImage}` + (address ? ` true ${new URL(address).host}` : '')
    if (result?.code !== 0 || result.stdout.trim() !== expected) throw new ProxyIdentityError()
    return id
  }

  private async port(on: DockerTarget, container: string, port: number): Promise<string> {
    const shown = (await this.dockerOk(on, ['port', container, `${port}/tcp`], 'The sandbox proxy has no published port.', 10_000)).split('\n').map((line) => line.trim())
    const local = shown.find((line) => /^127\.0\.0\.1:\d+$/.test(line))
    if (!local) throw new Error('The sandbox proxy is not published on this computer only.')
    return `http://${local}`
  }

  private async launch(record: SandboxRecord): Promise<SandboxEndpoint> {
    if (this.stoppingForQuit || this.disposed) throw new Error('MDE is quitting.')
    const { id } = record
    const live = this.liveOf(id)
    const names = sandboxNames(id)
    live.loop?.abort()
    live.status = 'starting'
    live.error = undefined
    this.changed(id)
    try {
      await this.dockerArch(record)
      const proxy = await this.verifiedProxy(record)
      await this.dockerOk(record, ['start', proxy], 'Could not start the sandbox proxy.')
      live.control = await this.port(record, proxy, CONTROL_PORT)
      await this.waitFor(() => this.control(record, live, 'GET', '/health').then(() => true), 'The sandbox proxy did not start.')
      await this.queuePolicy(() => this.applyPolicy(record))
      if (!live.revision) throw new Error(live.policyWarning ?? 'The sandbox proxy did not confirm the network rules.')
      this.watch(record)
      await this.dockerOk(record, ['start', names.agent], 'Could not start the sandbox.')
      const url = await this.port(record, proxy, OPENCODE_FORWARD_PORT)
      const authorization = `Basic ${Buffer.from(`opencode:${record.password}`).toString('base64')}`
      await this.waitFor(async () => {
        await this.verifiedProxy(record, url, OPENCODE_FORWARD_PORT)
        const response = await this.fetch(`${url}/api/session/active`, { redirect: 'error', headers: { authorization }, signal: AbortSignal.timeout(3000) })
        return response.ok
      }, 'OpenCode did not start in the sandbox.', 90_000)
      live.opencode = url
      live.status = 'running'
      this.changed(id)
      this.dependencies.running?.(id)
      return { url, password: record.password }
    } catch (error) {
      live.status = 'failed'
      live.error = error instanceof Error ? error.message : String(error)
      this.changed(id)
      throw error
    }
  }

  private async waitFor(check: () => Promise<boolean>, failure: string, timeoutMs = 30_000): Promise<void> {
    const until = this.now() + timeoutMs
    for (;;) {
      try {
        if (await check()) return
      } catch (error) {
        if (error instanceof ProxyIdentityError) throw error
      }
      if (this.now() > until) throw new Error(failure)
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  }

  private async control(record: SandboxRecord, live: Live, method: string, path: string, body?: unknown, timeoutMs = 10_000, signal?: AbortSignal): Promise<unknown> {
    if (!live.control) throw new Error('The sandbox proxy is not running.')
    const address = live.control
    await this.verifiedProxy(record, address)
    if (this.disposed || live.control !== address) throw new ProxyIdentityError()
    const response = await this.fetch(`${address}${path}`, {
      method,
      headers: { authorization: `Bearer ${record.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`The sandbox proxy refused: ${text.trim().slice(0, 300) || response.status}`)
    return text ? JSON.parse(text) as unknown : null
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

  private async renewPolicy(record: SandboxRecord, live: Live, revision: string): Promise<void> {
    try {
      const ack = await this.control(record, live, 'POST', '/renew', { revision }, 4_000) as { ok?: boolean; revision?: string }
      if (ack?.ok !== true || ack.revision !== revision) throw new Error('Unconfirmed revision')
    } catch (error) {
      await this.queuePolicy(async () => {
        if (live.revision !== revision) return
        this.cancelPolicy(live)
        if (error instanceof ProxyIdentityError) return this.rejectProxy(record, live, error)
        await this.blockPolicy(record, live)
        this.schedulePolicy(record, live)
      })
      return
    }
    if (live.revision === revision) this.schedulePolicy(record, live)
  }

  private async applyPolicies(records: SandboxRecord[]): Promise<void> {
    const discovery = new Map<string, Promise<Map<string, string> | null>>()
    await Promise.all(records.map(async (record) => {
      const live = this.liveOf(record.id)
      if (live.control && !live.policyWarning) return this.applyPolicy(record)
      this.cancelPolicy(live)
      const key = `${hostKey(record.host)}\n${record.docker ?? ''}`
      if (!discovery.has(key)) discovery.set(key, this.containerStates(record))
      const states = await discovery.get(key)!
      const name = sandboxNames(record.id).proxy
      const status = states?.get(name)
      if (states && (!status || ['exited', 'dead', 'created'].includes(status))) {
        live.control = undefined
        if (!live.legacyStopped) this.policyStatus(record, live)
        return
      }
      await this.applyPolicy(record, status === 'running')
    }))
  }

  private async applyPolicy(record: SandboxRecord, discover = false): Promise<void> {
    const live = this.liveOf(record.id)
    this.cancelPolicy(live)
    if (this.disposed) return
    const revision = randomBytes(16).toString('hex')
    let supportsLease: boolean | undefined
    try {
      if (discover) {
        live.control = undefined
        const proxy = await this.verifiedProxy(record)
        live.control = await this.port(record, proxy, CONTROL_PORT)
      }
      const health = await this.control(record, live, 'GET', '/health', undefined, 4_000) as { ok?: boolean; revision?: string }
      if (health?.ok !== true) throw new Error('Proxy health check failed')
      supportsLease = typeof health.revision === 'string' && health.revision.length > 0
      if (!supportsLease) throw new Error('No policy revision')
      const [settings, secrets] = await Promise.all([this.dependencies.settings.get(), this.dependencies.settings.secrets()])
      if (this.disposed || this.live.get(record.id) !== live) return
      const policy = sandboxPolicy(record, settings, secrets)
      const ack = await this.control(record, live, 'PUT', '/policy', { previous: health.revision, revision, policy }, 5_000) as { ok?: boolean; revision?: string }
      if (ack?.ok !== true || ack.revision !== revision) throw new Error('Unconfirmed revision')
      live.revision = revision
      live.legacyStopped = false
      this.policyStatus(record, live)
    } catch (error) {
      if (error instanceof ProxyIdentityError) return this.rejectProxy(record, live, error)
      // A lost response is ambiguous. Explicitly block first, then rely on the proxy's independent
      // lease if even the control port is unreachable. Pre-lease proxies have to be stopped.
      if (supportsLease === undefined && record.proxyContainer && CONTAINER_ID.test(record.proxyContainer)) {
        // The control port itself may be down. Only stop a running, positively identified
        // MDE proxy that predates leases. Never infer that from a Docker timeout.
        const format = '{{.State.Running}} {{index .Config.Labels "mde.sandbox"}} {{index .Config.Labels "mde.sandbox.policy"}}'
        const info = await this.docker(record, ['inspect', '--format', format, record.proxyContainer], 5000).catch(() => null)
        if (info?.code === 0 && info.stdout.trim() === `true ${record.id}`) supportsLease = false
      }
      if (supportsLease === false && record.proxyContainer) {
        const stopped = await this.docker(record, ['kill', record.proxyContainer], 10_000).catch(() => null)
        if (stopped?.code === 0) {
          live.legacyStopped = true
          live.loop?.abort()
          live.questions.clear()
          live.control = undefined
          live.opencode = undefined
          this.policyStatus(record, live, 'The old proxy was stopped because it cannot confirm network rules. Bring back your changes and create a new sandbox.')
          return
        }
      }
      await this.blockPolicy(record, live)
    }
    this.schedulePolicy(record, live)
  }

  private rejectProxy(record: SandboxRecord, live: Live, error: ProxyIdentityError): void {
    live.loop?.abort()
    live.questions.clear()
    live.control = undefined
    live.opencode = undefined
    if (live.status === 'running') live.status = 'failed'
    this.policyStatus(record, live, error.message)
    this.schedulePolicy(record, live)
  }

  private async blockPolicy(record: SandboxRecord, live: Live): Promise<void> {
    const result = await this.control(record, live, 'POST', '/block', undefined, 3_000).catch(() => null) as { blocked?: boolean } | null
    this.policyStatus(record, live, result?.blocked === true
      ? 'Network access paused. The proxy did not confirm the saved rules. Retrying.'
      : 'Network rules unconfirmed. The previous rules may still be active. Retrying.')
  }

  /** Reads the proxy's network log as it grows, until the sandbox stops or MDE quits. */
  private watch(record: SandboxRecord): void {
    const live = this.liveOf(record.id)
    // The log is replayable history. Only the separate pending list can create cards.
    let seq = 0
    let runId = ''
    const reset = () => {
      seq = 0
      live.events = []
      live.questions.clear()
      live.uploaded = 0
      this.changed(record.id)
    }
    reset()
    const loop = new AbortController()
    live.loop = loop
    let expiry: ReturnType<typeof setTimeout> | undefined
    loop.signal.addEventListener('abort', () => clearTimeout(expiry), { once: true })
    const expire = () => {
      clearTimeout(expiry)
      const now = this.now()
      let next = Infinity
      for (const [id, question] of live.questions) {
        if (question.expiresAt <= now) {
          live.questions.delete(id)
          this.changed(record.id)
        } else {
          next = Math.min(next, question.expiresAt)
        }
      }
      if (Number.isFinite(next)) expiry = setTimeout(expire, next - now)
    }
    void (async () => {
      let failures = 0
      while (!loop.signal.aborted) {
        try {
          const previous = new Set(live.questions.keys())
          const path = `/events?after=${seq}&wait=25&runId=${encodeURIComponent(runId)}`
          const answer = await this.control(record, live, 'GET', path, undefined, 35_000, loop.signal) as {
            runId?: string
            events?: SandboxNetworkEvent[]
            pending?: (SandboxNetworkEvent & { expiresAt: number })[]
            uploaded?: number
          }
          if (loop.signal.aborted) return
          failures = 0
          if (answer.runId && answer.runId !== runId) {
            if (runId) reset()
            runId = answer.runId
          }
          const events = Array.isArray(answer?.events) ? answer.events : []
          const previousUpload = live.uploaded
          if (typeof answer?.uploaded === 'number') live.uploaded = answer.uploaded
          for (const event of events) {
            if (!event || typeof event.seq !== 'number' || typeof event.kind !== 'string') continue
            seq = Math.max(seq, event.seq)
            live.events.push(event)
          }
          if (live.events.length > MAX_EVENTS) live.events.splice(0, live.events.length - MAX_EVENTS)
          const questions = new Map<string, SandboxQuestion>()
          for (const event of Array.isArray(answer.pending) ? answer.pending : []) {
            // A decision may have completed while this poll was in flight.
            if (!event || (previous.has(event.id) && !live.questions.has(event.id))) continue
            const question = this.pendingQuestion(record.id, event)
            if (question) questions.set(question.id, question)
          }
          const changed = questions.size !== live.questions.size || [...questions.keys()].some((id) => !live.questions.has(id))
          live.questions = questions
          expire()
          if (changed || events.length || live.uploaded !== previousUpload) this.changed(record.id)
        } catch {
          if (loop.signal.aborted) return
          failures += 1
          // A proxy that stopped answering has stopped. Requests attach again only if Docker says it runs.
          if (failures >= 5) {
            live.status = 'stopped'
            live.control = undefined
            live.opencode = undefined
            live.questions.clear()
            this.changed(record.id)
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 1000 * failures))
        }
      }
    })()
  }

  private pendingQuestion(id: string, event: SandboxNetworkEvent & { expiresAt: number }): SandboxQuestion | undefined {
    if (event.kind !== 'ask' || !event.host || !event.port || !Number.isSafeInteger(event.expiresAt) || event.expiresAt <= this.now()) return
    // The broker determines the kind of approval. Missing display details must never offer a host rule.
    const question: SandboxQuestion = {
      sandboxId: id, id: event.id, host: event.host, port: event.port,
      expiresAt: event.expiresAt,
    }
    if (event.via === 'broker') {
      const { provider, method, path } = event
      question.api = {}
      if (typeof provider === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider)) question.api.provider = provider
      if (typeof method === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(method)) question.api.method = method
      if (typeof path === 'string' && path.startsWith('/') && path.length <= 210 && !/[\u0000-\u001f\u007f]/.test(path)) question.api.path = path
    } else if (event.model === true) {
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
    if (!question || question.expiresAt <= this.now() || !live.revision) throw new Error('That connection is no longer waiting.')
    // A model host has its own answers: rules would not open it, so only the switch can.
    if (question.model ? decision !== 'model' && decision !== 'deny' : decision === 'model') {
      throw new Error('That answer does not fit this connection.')
    }
    // An API call is allowed once at a time: a rule names a host, not a call.
    if (question.api && decision !== 'once' && decision !== 'deny') throw new Error('That answer does not fit this connection.')
    const rule: SandboxRule = { host: question.host, port: question.port }
    const allow = decision === 'once' || decision === 'sandbox' || decision === 'always' || decision === 'model'
    // A card can still be visible after a policy change cancelled the question. Never persist that grant.
    const answer = await this.control(record, live, 'POST', '/decide', { id, allow }) as { pending?: boolean }
    live.questions.delete(id)
    this.changed(sandboxId)
    if (answer?.pending !== true) throw new Error('That connection is no longer waiting.')
    if (decision === 'model') await this.saveDirectModel(record, true)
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
   * Asks the sandbox's proxy before MDE sends a review request for one of its threads: the proxy allows it only to one
   * of its model endpoints and within the upload limit, counts it, and logs it. Throws with the reason otherwise.
   */
  async sendReviewer(sandboxId: string, url: string, bytes: number): Promise<void> {
    const record = await this.record(sandboxId)
    const live = this.liveOf(sandboxId)
    const target = new URL(url)
    const port = Number(target.port) || (target.protocol === 'http:' ? 80 : 443)
    const answer = await this.control(record, live, 'POST', '/external', { via: 'reviewer', host: target.hostname, port, sent: bytes }) as { ok?: boolean; reason?: string }
    if (answer?.ok !== true) throw new Error(answer?.reason ? `The sandbox refused it: ${answer.reason}.` : 'The sandbox refused it.')
  }

  /** Adds or removes a rule of this sandbox only, from its Network tab. */
  setRules(sandboxId: string, allow: SandboxRule[]): Promise<void> {
    return this.queuePolicy(async () => this.saveRules(await this.record(sandboxId), allow))
  }

  /**
   * Turns direct connections to model hosts on or off for this sandbox. On applies at once without cutting anything;
   * off is a restriction, so the proxy closes every open connection, the agent's model stream included.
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
      const names = sandboxNames(record.id)
      const found = states.get(daemonKey(record))
      return { record, known: !!found, agent: found?.get(names.agent), proxy: found?.get(names.proxy) }
    })
  }

  async quitCandidates() {
    const running: string[] = []
    const unknown: string[] = []
    for (const { record, known, agent, proxy } of await this.containerSnapshot()) {
      // Even if its partner is missing, a single live container needs to be stopped.
      if (this.live.get(record.id)?.status === 'starting' ||
          [agent, proxy].some((state) => state === 'running' || state === 'restarting' || state === 'paused')) {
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
    return (await this.containerSnapshot()).map(({ record, known, agent, proxy }) => {
      const live = this.liveOf(record.id)
      const containers: SandboxSummary['containers'] = !known ? 'unknown'
        : !agent || !proxy ? 'missing'
        : agent === 'running' && proxy === 'running' ? 'running'
        : agent === 'running' || proxy === 'running' ? 'partly'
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
      await this.queuePolicy(async () => {
        const records = await this.load()
        await this.persist(records, records.map((item) => item === record ? { ...record, exported: last } : item))
        record.exported = last
      })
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
    const names = sandboxNames(sandboxId)
    const result = await this.docker(record, ['stop', '-t', '5', names.agent, names.proxy])
    // A container that is already gone counts as stopped. Anything else leaves the sandbox as it was, and says so.
    const lines = result.stderr.split('\n').map((line) => line.trim()).filter(Boolean)
    const gone = lines.length > 0 && lines.every((line) => /no such container/i.test(line))
    if (result.code !== 0 && !gone) {
      live.error = dockerMessage(lines.filter((line) => !/no such container/i.test(line)).join('\n'), 'Could not stop the sandbox.')
      this.changed(sandboxId)
      throw new Error(live.error)
    }
    live.loop?.abort()
    live.error = undefined
    this.cancelPolicy(live)
    if (!live.legacyStopped) live.policyWarning = undefined
    live.status = 'stopped'
    live.control = undefined
    live.opencode = undefined
    live.questions.clear()
    this.changed(sandboxId)
    this.dependencies.stopped?.(sandboxId)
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
      live?.loop?.abort()
      if (live) this.cancelPolicy(live)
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
    // What is already gone counts as removed (a sandbox whose containers went missing can still be deleted).
    const removed = async (args: string[], what: string): Promise<void> => {
      const result = await this.docker(record, args)
      if (result.code === 0) return
      const lines = result.stderr.split('\n').map((line) => line.trim()).filter(Boolean)
      const problems = lines.filter((line) => !/no such (container|network|volume)|(?:network|volume) mde-[^ ]+ not found/i.test(line))
      if (!lines.length || problems.length) throw new Error(dockerMessage(problems.join('\n'), `The sandbox was not fully deleted: Docker did not remove its ${what}.`))
    }
    await removed(['rm', '-f', '-v', names.agent, names.proxy, names.seeder, names.exporter], 'containers')
    await removed(['network', 'rm', names.internal, names.egress], 'networks')
    await removed(['volume', 'rm', '-f', names.work, names.home, names.seed], 'volumes')
  }

  /** Stops watching every sandbox; the containers keep running for the next start of MDE. */
  dispose(): void {
    this.disposed = true
    for (const live of this.live.values()) {
      live.loop?.abort()
      this.cancelPolicy(live)
    }
    if (this.emitTimer) clearTimeout(this.emitTimer)
  }
}
