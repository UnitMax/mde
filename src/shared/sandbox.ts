/**
 * Sandboxes: Inbox threads that run in their own Docker containers, whose only way out is MDE's egress proxy.
 * These types and checks are shared by the main process (which enforces them) and the renderer (which shows
 * problems while the person types).
 */

/** The ready-made images a sandbox can start from. Each has a base image the person can replace. */
export const SANDBOX_STACKS = ['base', 'python', 'node', 'rust', 'java'] as const
export type SandboxStack = (typeof SANDBOX_STACKS)[number]

export const SANDBOX_STACK_LABELS: Record<SandboxStack, string> = {
  base: 'Base (Git and a shell)',
  python: 'Python',
  node: 'Node.js',
  rust: 'Rust',
  java: 'Java',
}

/** Debian-based official images, so the same install steps work for every stack. */
export const SANDBOX_DEFAULT_IMAGES: Record<SandboxStack, string> = {
  base: 'debian:bookworm-slim',
  python: 'python:3.12-slim-bookworm',
  node: 'node:22-bookworm-slim',
  rust: 'rust:1-slim-bookworm',
  java: 'eclipse-temurin:21-jdk-noble',
}

export function isSandboxStack(value: unknown): value is SandboxStack {
  return typeof value === 'string' && (SANDBOX_STACKS as readonly string[]).includes(value)
}

/** A destination a sandbox may reach (or, in the deny list, is refused without asking). */
export interface SandboxRule {
  /** An exact host name, an IP address, or `*.example.org` for every name below example.org. */
  host: string
  /** 0 means any port. */
  port: number
  /** Let it reach local and private addresses (an internal server), which are otherwise refused. */
  private?: boolean
}

export interface SandboxModel {
  id: string
  name?: string
  contextLimit?: number
  outputLimit?: number
}

/** An OpenAI-compatible inference endpoint sandboxes may use, reached only through the proxy's broker. */
export interface SandboxEndpoint {
  /** Also the provider ID inside the sandbox's OpenCode. */
  id: string
  name: string
  baseUrl: string
  /** An API key is saved (encrypted); the renderer never sees it. */
  hasKey: boolean
  models: SandboxModel[]
}

export interface SandboxUpstream {
  /** `http://host:port`. */
  url: string
  username: string
  hasPassword: boolean
  /** Host patterns reached directly rather than through the upstream proxy. */
  bypass: string[]
}

/** How the images are built: base images and the package sources the build may use. */
export interface SandboxImageSettings {
  base: Record<SandboxStack, string>
  /** A proxy for the image build only (`http://host:port`), or empty. */
  buildProxy: string
  buildNoProxy: string
  aptMirror: string
  npmRegistry: string
  pipIndex: string
  mavenMirror: string
}

export interface SandboxSettings {
  endpoints: SandboxEndpoint[]
  /** Allowed for every sandbox, besides the endpoints. Empty by default. */
  allow: SandboxRule[]
  /** Refused for every sandbox without asking. */
  deny: SandboxRule[]
  upstream: SandboxUpstream | null
  /** Extra certificates (PEM) trusted by the proxy and installed into the images. */
  ca: string
  images: SandboxImageSettings
  /** How long a blocked connection waits for an answer; 0 refuses at once. */
  askSeconds: number
  /** The most a sandbox may send out in total, in MB; 0 means no limit. */
  uploadLimitMb: number
  memoryMb: number
  cpus: number
}

export interface SandboxEndpointUpdate extends Omit<SandboxEndpoint, 'hasKey'> {
  /** A new key, `null` to remove it, or absent to keep the saved one. */
  key?: string | null
}

export interface SandboxSettingsUpdate extends Omit<SandboxSettings, 'endpoints' | 'upstream'> {
  endpoints: SandboxEndpointUpdate[]
  upstream: (Omit<SandboxUpstream, 'hasPassword'> & { password?: string | null }) | null
}

export const SANDBOX_LIMITS = {
  endpoints: 20,
  models: 100,
  rules: 300,
  bypass: 100,
  url: 2048,
  name: 200,
  id: 64,
  key: 8192,
  ca: 256 * 1024,
  image: 256,
  host: 253,
} as const

export const SANDBOX_DEFAULT_SETTINGS: SandboxSettings = {
  endpoints: [],
  allow: [],
  deny: [],
  upstream: null,
  ca: '',
  images: { base: { ...SANDBOX_DEFAULT_IMAGES }, buildProxy: '', buildNoProxy: '', aptMirror: '', npmRegistry: '', pipIndex: '', mavenMirror: '' },
  askSeconds: 60,
  uploadLimitMb: 0,
  memoryMb: 4096,
  cpus: 2,
}

const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

/** Lowercases a host name; returns null for something that is not one. IPv6 literals are not accepted. */
export function normalizeSandboxHost(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '')
  if (!host || host.length > SANDBOX_LIMITS.host) return null
  if (IPV4.test(host)) return host
  return host.split('.').every((label) => LABEL.test(label)) ? host : null
}

/** Why a host pattern cannot be used, or null. */
export function sandboxHostProblem(pattern: string): string | null {
  const value = pattern.trim().toLowerCase()
  if (!value) return 'Enter a host.'
  if (value.startsWith('*.')) {
    const rest = value.slice(2)
    if (IPV4.test(rest)) return 'A wildcard needs a domain, not an address.'
    if (!rest.includes('.')) return 'A wildcard needs a domain with a dot, such as *.example.org.'
    return normalizeSandboxHost(rest) ? null : 'That is not a valid domain.'
  }
  return normalizeSandboxHost(value) ? null : 'That is not a valid host name or IPv4 address.'
}

export function normalizeSandboxPattern(pattern: string): string {
  const value = pattern.trim().toLowerCase()
  return value.startsWith('*.') ? `*.${normalizeSandboxHost(value.slice(2)) ?? ''}` : normalizeSandboxHost(value) ?? ''
}

/** Why a rule cannot be used, or null. */
export function sandboxRuleProblem(rule: SandboxRule): string | null {
  if (!Number.isInteger(rule.port) || rule.port < 0 || rule.port > 65535) return 'The port must be between 0 (any) and 65535.'
  return sandboxHostProblem(rule.host)
}

/** Hosts whose purpose includes accepting uploads from anyone: allowing one opens a way for data to leave. */
const UPLOAD_HOSTS = [
  'github.com', '*.github.com', '*.githubusercontent.com', 'gitlab.com', '*.gitlab.com', 'bitbucket.org',
  'pastebin.com', '*.pastebin.com', 'gist.github.com', 'transfer.sh', 'file.io', '*.amazonaws.com',
  '*.blob.core.windows.net', 'storage.googleapis.com', '*.googleapis.com', '*.cloudfront.net', 'webhook.site',
  '*.ngrok.io', '*.ngrok-free.app', 'discord.com', '*.discord.com', 'hooks.slack.com', 'api.telegram.org',
]

/** Whether allowing this pattern gives the agent an easy place to send data to; the UI warns about it. */
export function sandboxRuleIsWide(host: string): boolean {
  const value = host.trim().toLowerCase()
  if (value.startsWith('*.') && value.split('.').length <= 3) return true
  return UPLOAD_HOSTS.some((pattern) => pattern.startsWith('*.')
    ? value === pattern || value.endsWith(pattern.slice(1))
    : value === pattern || value === `*.${pattern}`)
}

/** Why an endpoint's base URL cannot be used, or null. */
export function sandboxUrlProblem(value: string, label = 'The URL'): string | null {
  // The URL parser drops tabs and line breaks; they must not slip into the files MDE writes from it.
  if (/[\s\u0000-\u001f\u007f'"\\`$]/.test(value.trim())) return `${label} contains characters a URL cannot have.`
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return `${label} is not a valid URL.`
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `${label} must start with http:// or https://.`
  if (url.username || url.password) return `${label} must not contain a user name or password.`
  if (url.search || url.hash) return `${label} must not have a query or fragment.`
  if (!normalizeSandboxHost(url.hostname)) return `${label} has an invalid host.`
  return null
}

/** Why an upstream or build proxy URL cannot be used, or null. */
export function sandboxProxyUrlProblem(value: string): string | null {
  if (/[\s\u0000-\u001f\u007f'"\\`$]/.test(value.trim())) return 'The proxy contains characters a URL cannot have.'
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return 'The proxy is not a valid URL.'
  }
  if (url.protocol !== 'http:') return 'The proxy must be an http:// address.'
  if (!url.port) return 'The proxy needs a port, such as http://proxy.example:3128.'
  if (url.username || url.password) return 'Enter the user name and password in their own fields.'
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return 'The proxy must be just http://host:port.'
  return null
}

const ENDPOINT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/

export function sandboxEndpointIdProblem(id: string): string | null {
  if (!ENDPOINT_ID.test(id)) return 'The ID may only use lowercase letters, digits, dot, dash and underscore.'
  if (id === 'opencode') return 'That ID is taken by OpenCode itself.'
  return null
}

export function sandboxModelIdProblem(id: string): string | null {
  return MODEL_ID.test(id) ? null : `“${id.slice(0, 40)}” is not a valid model ID.`
}

/** Image references as Docker writes them: `[registry[:port]/]path[:tag][@digest]`. */
const IMAGE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d{1,5})?(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/

export function sandboxImageProblem(value: string): string | null {
  return value.length <= SANDBOX_LIMITS.image && IMAGE.test(value) ? null : 'That is not a valid image reference.'
}

/** One line of a sandbox's network log, as the proxy reports it. */
export interface SandboxNetworkEvent {
  seq: number
  time: number
  kind: 'allow' | 'block' | 'ask' | 'end' | 'limit'
  id: string
  host?: string
  port?: number
  via?: 'connect' | 'http' | 'broker'
  provider?: string
  reason?: string
  sent?: number
  received?: number
}

/** A blocked connection waiting for the person's answer. */
export interface SandboxQuestion {
  sandboxId: string
  id: string
  host: string
  port: number
  /** When the proxy gives up and refuses it, on this computer's clock. */
  expiresAt: number
}

export type SandboxDecision = 'once' | 'sandbox' | 'always' | 'deny' | 'deny-always'

export interface SandboxDecideRequest {
  sandboxId: string
  id: string
  decision: SandboxDecision
}

/** What the renderer shows for one sandbox: its log, its questions and how it is doing. */
export interface SandboxState {
  sandboxId: string
  status: 'stopped' | 'starting' | 'running' | 'failed'
  error?: string
  stack: SandboxStack
  /** The branch the sandbox's checkout works on, and the one changes come back to. */
  branch: string
  base: string
  events: SandboxNetworkEvent[]
  questions: SandboxQuestion[]
  /** Allowed for this sandbox only, beyond the settings' rules. */
  allow: SandboxRule[]
  uploaded: number
}

/** Names a sandbox: through a thread in it (the thread's own bar), or by its ID (the sandbox overview). */
export type SandboxRef = { threadId: string; sandboxId?: undefined } | { sandboxId: string; threadId?: undefined }

/** One sandbox in the overview: what it is, where it runs, and how it is doing. */
export interface SandboxSummary {
  sandboxId: string
  folderId: string
  stack: SandboxStack
  branch: string
  base: string
  createdAt: number
  /** Where Docker runs it: "WSL: Ubuntu" or "This computer". */
  host: string
  /** What MDE knows: whether it started the sandbox and is watching its proxy. */
  status: SandboxState['status']
  error?: string
  /** What Docker says about the two containers, which keep running when MDE quits. */
  containers: 'running' | 'partly' | 'stopped' | 'missing' | 'unknown'
  questions: number
  uploaded: number
  allow: SandboxRule[]
  /** The Inbox threads that run in it (forks share their sandbox). */
  threadIds: string[]
}

/** What Docker on a host offers, for the new-thread page and the settings. */
export interface SandboxAvailability {
  available: boolean
  /** Why sandboxes cannot be used on this host. */
  reason?: string
  /** At least one inference endpoint with a model is set up. */
  configured: boolean
}

/** The result of bringing a sandbox's work back into the project. */
export interface SandboxExportResult {
  branch: string
  commit: string
}

/** Rules as the settings write them, one per line: `host`, `host:port`, and `private` after it for local addresses. */
export function formatSandboxRules(rules: readonly SandboxRule[]): string {
  return rules.map((rule) => `${rule.port ? `${rule.host}:${rule.port}` : rule.host}${rule.private ? ' private' : ''}`).join('\n')
}

/** Reads rule lines back; blank lines and `#` comments are skipped. The first bad line is the problem. */
export function parseSandboxRules(text: string): { rules: SandboxRule[]; problem: string | null } {
  const rules: SandboxRule[] = []
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const [target = '', flag, extra] = line.split(/\s+/)
    if (extra !== undefined || (flag !== undefined && flag !== 'private')) return { rules, problem: `Line ${index + 1}: write a host, an optional :port, and “private” at most.` }
    const match = /^(.*?)(?::(\d{1,5}))?$/.exec(target)
    const rule: SandboxRule = { host: normalizeSandboxPattern(match?.[1] ?? ''), port: match?.[2] ? Number(match[2]) : 0, ...(flag ? { private: true } : {}) }
    const problem = sandboxRuleProblem(rule)
    if (problem) return { rules, problem: `Line ${index + 1}: ${problem}` }
    rules.push(rule)
  }
  return { rules, problem: null }
}

/** Models as the settings write them, one per line: the ID, then optionally its context size in tokens. */
export function formatSandboxModels(models: readonly SandboxModel[]): string {
  return models.map((model) => (model.contextLimit ? `${model.id} ${model.contextLimit}` : model.id)).join('\n')
}

export function parseSandboxModels(text: string): { models: SandboxModel[]; problem: string | null } {
  const models: SandboxModel[] = []
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim()
    if (!line) continue
    const [id = '', context, extra] = line.split(/\s+/)
    const problem = sandboxModelIdProblem(id)
    if (problem) return { models, problem: `Line ${index + 1}: ${problem}` }
    if (extra !== undefined || (context !== undefined && !/^\d{3,9}$/.test(context))) return { models, problem: `Line ${index + 1}: write the model ID, then its context size in tokens if you know it.` }
    models.push({ id, ...(context ? { contextLimit: Number(context) } : {}) })
  }
  return { models, problem: null }
}
