/**
 * Sandboxes: Inbox threads that run in their own Docker containers without a network. MDE's gate is their only way out.
 * These types and checks are shared by the main process (which enforces them) and the renderer (which shows
 * problems while the person types).
 */

/** The ready-made images a sandbox can start from. Each has a base image the person can replace. */
export const SANDBOX_STACKS = ['base', 'python', 'node', 'rust', 'java'] as const
export type SandboxBuiltinStack = (typeof SANDBOX_STACKS)[number]
/** What a sandbox's image is made from: a built-in stack, or `custom:<id>` for one of the person's recipes. */
export type SandboxStack = SandboxBuiltinStack | `custom:${string}`

export function isSandboxId(value: unknown): value is string {
  return typeof value === 'string' && /^sbx[0-9a-f]{12}$/.test(value)
}

export const SANDBOX_STACK_LABELS: Record<SandboxBuiltinStack, string> = {
  base: 'Base (Git and a shell)',
  python: 'Python',
  node: 'Node.js',
  rust: 'Rust',
  java: 'Java',
}

/** Debian-based official images, so the same install steps work for every stack. */
export const SANDBOX_DEFAULT_IMAGES: Record<SandboxBuiltinStack, string> = {
  base: 'debian:bookworm-slim',
  python: 'python:3.12-slim-bookworm',
  node: 'node:22-bookworm-slim',
  rust: 'rust:1-slim-bookworm',
  java: 'eclipse-temurin:21-jdk-noble',
}

/** The web helper as the agent reaches it: its name in every sandbox, for 127.0.0.1, and its port. */
export const SANDBOX_PROXY_HOST = 'mde-proxy'
export const SANDBOX_PROXY_PORT = 3128

const RECIPE_ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

export function isSandboxBuiltinStack(value: unknown): value is SandboxBuiltinStack {
  return typeof value === 'string' && (SANDBOX_STACKS as readonly string[]).includes(value)
}

export function isSandboxStack(value: unknown): value is SandboxStack {
  return isSandboxBuiltinStack(value) || (typeof value === 'string' && value.startsWith('custom:') && RECIPE_ID.test(value.slice(7)))
}

/** The recipe ID of a custom stack, or null for a built-in one. */
export function sandboxRecipeId(stack: SandboxStack): string | null {
  return stack.startsWith('custom:') ? stack.slice(7) : null
}

/** A stack as menus name it. A recipe shows its name when the recipes are known, its ID otherwise (or once deleted). */
export function sandboxStackLabel(stack: SandboxStack, recipes?: readonly Pick<SandboxRecipe, 'id' | 'name'>[]): string {
  const id = sandboxRecipeId(stack)
  if (id === null) return SANDBOX_STACK_LABELS[stack as SandboxBuiltinStack] ?? stack
  return recipes?.find((recipe) => recipe.id === id)?.name || id
}

/** The label without its explanation in brackets, for tight places. */
export function sandboxStackShortLabel(stack: SandboxStack, recipes?: readonly Pick<SandboxRecipe, 'id' | 'name'>[]): string {
  return sandboxStackLabel(stack, recipes).split(' (')[0] ?? stack
}

/** An environment variable a recipe sets in its image. */
export interface SandboxRecipeEnv {
  name: string
  value: string
}

/** A file a recipe writes into its image, such as a tool's configuration in the agent's home. */
export interface SandboxRecipeFile {
  path: string
  content: string
}

/**
 * A custom image, made from data rather than a Dockerfile: any Debian or Ubuntu base image, extra APT packages,
 * environment variables and files. MDE adds its own layer on top (OpenCode, Git, certificates, the agent user).
 */
export interface SandboxRecipe {
  id: string
  name: string
  image: string
  packages: string[]
  env: SandboxRecipeEnv[]
  files: SandboxRecipeFile[]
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

export type SandboxModelProvider = Pick<SandboxEndpoint, 'id' | 'name' | 'models'>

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
  base: Record<SandboxBuiltinStack, string>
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
  /** The person's own images, offered beside the built-in stacks. */
  recipes: SandboxRecipe[]
  /** How long a blocked connection waits for an answer; 0 refuses at once. */
  askSeconds: number
  /** The most a sandbox may send out in total, in MB; 0 means no limit. */
  uploadLimitMb: number
  memoryMb: number
  cpus: number
}

/** Delivery status is transient and never stored with the settings. */
export interface SandboxSettingsView extends SandboxSettings {
  policyWarnings?: Record<string, string>
}

export interface SandboxEndpointUpdate extends Omit<SandboxEndpoint, 'hasKey'> {
  /** A new key, `null` to remove it, or absent to keep it only for the same ID and base URL. */
  key?: string | null
}

export interface SandboxSettingsUpdate extends Omit<SandboxSettings, 'endpoints' | 'upstream'> {
  endpoints: SandboxEndpointUpdate[]
  /** An omitted password is retained only for the same proxy origin and username. */
  upstream: (Omit<SandboxUpstream, 'hasPassword'> & { password?: string | null }) | null
}

/**
 * The numbers in Settings → Sandboxes. All are whole numbers. The form, the IPC check and the main process's save
 * and load all read these, so the form never accepts a value that saving would refuse.
 */
export const SANDBOX_NUMBERS = {
  askSeconds: { min: 0, max: 600, label: 'The answer time' },
  uploadLimitMb: { min: 0, max: 1_000_000, label: 'The upload limit' },
  memoryMb: { min: 512, max: 262_144, label: 'The memory' },
  cpus: { min: 1, max: 256, label: 'The CPUs' },
} as const

export type SandboxNumber = keyof typeof SANDBOX_NUMBERS

/** Whether a value fits a Settings number. */
export function sandboxNumberValid(key: SandboxNumber, value: unknown): value is number {
  const { min, max } = SANDBOX_NUMBERS[key]
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

/** What to say when a Settings number does not fit. */
export function sandboxNumberProblem(key: SandboxNumber): string {
  const { min, max, label } = SANDBOX_NUMBERS[key]
  return `${label} must be a whole number from ${min} to ${max}.`
}

export const SANDBOX_LIMITS = {
  endpoints: 20,
  models: 100,
  rules: 300,
  combinedAllow: 500,
  bypass: 100,
  url: 2048,
  name: 200,
  id: 64,
  key: 8192,
  ca: 256 * 1024,
  image: 256,
  host: 253,
  recipes: 20,
  recipeName: 80,
  packages: 100,
  package: 128,
  env: 50,
  envName: 128,
  envValue: 4096,
  files: 20,
  filePath: 256,
  fileContent: 64 * 1024,
} as const

export const SANDBOX_DEFAULT_SETTINGS: SandboxSettings = {
  endpoints: [],
  allow: [],
  deny: [],
  upstream: null,
  ca: '',
  images: { base: { ...SANDBOX_DEFAULT_IMAGES }, buildProxy: '', buildNoProxy: '', aptMirror: '', npmRegistry: '', pipIndex: '', mavenMirror: '' },
  recipes: [],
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

/** Examples of services where other users can receive data. This list cannot establish trust. */
const UPLOAD_HOSTS = [
  'github.com', '*.github.com', '*.githubusercontent.com', 'gitlab.com', '*.gitlab.com', 'bitbucket.org',
  'pastebin.com', '*.pastebin.com', 'gist.github.com', 'transfer.sh', 'file.io', '*.amazonaws.com',
  '*.blob.core.windows.net', 'storage.googleapis.com', '*.googleapis.com', '*.cloudfront.net', 'webhook.site',
  '*.ngrok.io', '*.ngrok-free.app', 'discord.com', '*.discord.com', 'hooks.slack.com', 'api.telegram.org',
]

/** Whether allowing this pattern gives the agent an easy place to send data to; the UI warns about it. */
export function sandboxRuleWarning(host: string): 'upload' | 'wildcard' | null {
  const value = host.trim().toLowerCase()
  const upload = UPLOAD_HOSTS.some((pattern) => pattern.startsWith('*.')
    ? value === pattern || value.endsWith(pattern.slice(1))
    : value === pattern || value === `*.${pattern}`)
  if (upload) return 'upload'
  return value.startsWith('*.') && value.split('.').length <= 3 ? 'wildcard' : null
}

/** The endpoints a list of refused hosts covers. A refusal wins over everything, so their models stop working. */
export function sandboxRefusedEndpoints<T extends { baseUrl: string }>(deny: readonly SandboxRule[], endpoints: readonly T[]): T[] {
  return endpoints.filter(({ baseUrl }) => {
    if (sandboxUrlProblem(baseUrl)) return false
    const url = new URL(baseUrl.trim())
    const host = normalizeSandboxHost(url.hostname)!
    const port = Number(url.port) || (url.protocol === 'http:' ? 80 : 443)
    return deny.some((rule) => (rule.port === 0 || rule.port === port) &&
      (rule.host.startsWith('*.') ? host.endsWith(rule.host.slice(1)) && host.length > rule.host.length - 1 : host === rule.host))
  })
}

/** Keep the broker's literal path, including any tenant prefix. Only fold scheme, host, default port and trailing slashes. */
export function normalizeSandboxBaseUrl(value: string): string {
  const text = value.trim().replace(/\/+$/, '')
  const origin = /^https?:\/\/[a-z0-9._-]+(?::\d+)?(?=\/|$)/i.exec(text)?.[0]
  if (!origin) return text
  const lower = origin.toLowerCase()
  return lower.replace(lower.startsWith('https:') ? /:443$/ : /:80$/, '') + text.slice(origin.length)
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

export function sandboxRecipeIdProblem(id: string): string | null {
  return RECIPE_ID.test(id) ? null : 'The ID may only use lowercase letters, digits and dashes (at most 32).'
}

/** Debian package names, with an optional `=version`. */
const APT_PACKAGE = /^[a-z0-9][a-z0-9+.-]+(?:=[A-Za-z0-9.+~:-]+)?$/

export function sandboxPackageProblem(name: string): string | null {
  return name.length <= SANDBOX_LIMITS.package && APT_PACKAGE.test(name) ? null : `“${name.slice(0, 40)}” is not an APT package name.`
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Variables MDE sets itself when the sandbox starts, which would override (or be overridden by) a recipe's. */
const RESERVED_ENV = /^(?:(?:http|https|no|all|ftp)_proxy|home|user|opencode_.*|mde_.*|git_(?:author|committer)_(?:name|email))$/i

export function sandboxEnvProblem(env: SandboxRecipeEnv): string | null {
  if (env.name.length > SANDBOX_LIMITS.envName || !ENV_NAME.test(env.name)) return `“${env.name.slice(0, 40)}” is not a variable name.`
  if (RESERVED_ENV.test(env.name)) return `MDE sets ${env.name} itself.`
  if (env.value.length > SANDBOX_LIMITS.envValue) return `The value of ${env.name} is too long.`
  if (/[\u0000-\u001f\u007f]/.test(env.value)) return `The value of ${env.name} may not contain line breaks or control characters.`
  return null
}

/** Places a recipe may not write: MDE's own files, the volumes mounted over the image, and the kernel's. */
const RESERVED_PATHS = ['/workspace', '/etc/mde', '/tmp', '/proc', '/sys', '/dev', '/usr/local/bin/opencode', '/usr/local/bin/mde-sandbox-start']

export function sandboxFilePathProblem(path: string): string | null {
  if (!path.startsWith('/') || path.length > SANDBOX_LIMITS.filePath) return 'A file path must start with /.'
  const segments = path.slice(1).split('/')
  if (segments.length > 16 || segments.some((segment) => !/^[A-Za-z0-9._@+-]+$/.test(segment) || segment === '.' || segment === '..')) {
    return `${path.slice(0, 60)} is not a plain file path (letters, digits and . _ @ + - only).`
  }
  if (RESERVED_PATHS.some((reserved) => path === reserved || path.startsWith(`${reserved}/`))) return `MDE owns ${path.slice(0, 60)}.`
  return null
}

/** Why a recipe cannot be used, or null. */
export function sandboxRecipeProblem(recipe: SandboxRecipe): string | null {
  const label = recipe.name.trim() || recipe.id || 'A recipe'
  const problem = sandboxRecipeIdProblem(recipe.id)
    ?? sandboxImageProblem(recipe.image)
    ?? (recipe.packages.length > SANDBOX_LIMITS.packages ? 'Too many packages.' : null)
    ?? recipe.packages.map(sandboxPackageProblem).find(Boolean)
    ?? (recipe.env.length > SANDBOX_LIMITS.env ? 'Too many variables.' : null)
    ?? recipe.env.map(sandboxEnvProblem).find(Boolean)
    ?? (new Set(recipe.env.map((env) => env.name)).size !== recipe.env.length ? 'A variable is set twice.' : null)
    ?? (recipe.files.length > SANDBOX_LIMITS.files ? 'Too many files.' : null)
    ?? recipe.files.map((file) => sandboxFilePathProblem(file.path) ?? (file.content.length > SANDBOX_LIMITS.fileContent ? `${file.path} is too long (64 KB at most).` : null)).find(Boolean)
    ?? (new Set(recipe.files.map((file) => file.path)).size !== recipe.files.length ? 'A file is written twice.' : null)
  return problem ? `${label}: ${problem}` : null
}

/** Variables as the settings write them, one `NAME=value` per line; blank lines and `#` comments are skipped. */
export function formatSandboxEnv(env: readonly SandboxRecipeEnv[]): string {
  return env.map((entry) => `${entry.name}=${entry.value}`).join('\n')
}

export function parseSandboxEnv(text: string): { env: SandboxRecipeEnv[]; problem: string | null } {
  const env: SandboxRecipeEnv[] = []
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const at = line.indexOf('=')
    if (at <= 0) return { env, problem: `Line ${index + 1}: write NAME=value.` }
    const entry = { name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }
    const problem = sandboxEnvProblem(entry)
    if (problem) return { env, problem: `Line ${index + 1}: ${problem}` }
    env.push(entry)
  }
  return { env, problem: null }
}

/** Packages as the settings write them: separated by spaces, commas or line breaks. */
export function parseSandboxPackages(text: string): { packages: string[]; problem: string | null } {
  const packages = [...new Set(text.split(/[\s,]+/).filter(Boolean))]
  return { packages, problem: packages.map(sandboxPackageProblem).find(Boolean) ?? null }
}

/** Approximate bytes reported by Docker. A missing measurement is different from zero. */
export interface SandboxDiskUsage {
  workspace: number | null
  home: number | null
  settings: number | null
  containers: number | null
}

/** One line of a sandbox's network log, as the gate reports it. */
export interface SandboxNetworkEvent {
  seq: number
  time: number
  kind: 'allow' | 'block' | 'ask' | 'end' | 'limit'
  id: string
  host?: string
  port?: number
  /** reviewer: MDE's tool reviewer, sent from outside the sandbox to one of its model endpoints and counted. */
  via?: 'connect' | 'http' | 'broker' | 'reviewer'
  provider?: string
  reason?: string
  /** A direct connection to a model host, which bypasses the broker and so could use another API key. */
  model?: boolean
  /** A broker request that is not inference: the API call the person's key would be used for. */
  method?: string
  path?: string
  sent?: number
  received?: number
}

/** A blocked connection waiting for the person's answer. */
export interface SandboxQuestion {
  sandboxId: string
  id: string
  host: string
  port: number
  /**
   * The host of a model endpoint, reached directly instead of through the broker. Only "model" (allow it and turn
   * direct model access on for this sandbox) or "deny" answers it.
   */
  model?: boolean
  /**
   * A call through the broker that is not inference (files, keys, admin routes and so on): it would use the
   * person's key for something other than a model request. Only "once" or "deny" answers it.
   * Present for every broker question, even when some details cannot be displayed.
   */
  api?: { provider?: string; method?: string; path?: string }
  /** When the proxy gives up and refuses it, on this computer's clock. */
  expiresAt: number
}

export type SandboxDecision = 'once' | 'sandbox' | 'always' | 'deny' | 'deny-always' | 'model'

export interface SandboxDecideRequest {
  sandboxId: string
  id: string
  decision: SandboxDecision
}

/** What the renderer shows for one sandbox: its log, its questions and how it is doing. */
export interface SandboxState {
  sandboxId: string
  policyWarning?: string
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
  /** Whether model hosts may be reached directly, not only through the broker. Off unless the person turns it on. */
  directModel: boolean
  uploaded: number
}

/** Names a sandbox: through a thread in it (the thread's own bar), or by its ID (the sandbox overview). */
export type SandboxRef = { threadId: string; sandboxId?: undefined } | { sandboxId: string; threadId?: undefined }

/** One sandbox in the overview: what it is, where it runs, and how it is doing. */
export interface SandboxSummary {
  sandboxId: string
  policyWarning?: string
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
  /** What Docker says about its containers, which keep running when MDE quits. */
  containers: 'running' | 'partly' | 'stopped' | 'missing' | 'unknown'
  questions: number
  uploaded: number
  allow: SandboxRule[]
  directModel: boolean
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

/**
 * The result of bringing a sandbox's work back into the project: the branch it now is on, or why the branch was
 * left alone. `checked-out` means a worktree of the project has the branch open, so moving it would leave that
 * folder's files behind; `changed` means the branch is no longer where the last Bring back put it (someone
 * committed on it, or it existed before), so moving it would drop those commits. Bringing back again with
 * `newBranch` puts the work on `suggestion`, the next free `<branch>-<n>`.
 */
export type SandboxExportResult =
  | { status: 'done'; branch: string; commit: string }
  | { status: 'conflict'; reason: 'checked-out' | 'changed'; branch: string; suggestion: string }

/** What a sandbox's work came back to last: the branch and the commit MDE put there. */
export interface SandboxExported {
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

/**
 * Why the tool reviewer may not judge a sandbox thread's requests, or null when it may. MDE sends them from outside
 * the sandbox, so only a reviewer on the host of one of the sandbox's model endpoints is allowed: it already sees
 * what the sandbox sends. Without a reviewer set up nothing is sent, so nothing is in the way.
 */
export function sandboxReviewerProblem(reviewerUrl: string | null | undefined, endpoints: ReadonlyArray<{ baseUrl: string }>): string | null {
  if (!reviewerUrl?.trim()) return null
  const host = (url: string): string | null => {
    try {
      return new URL(url.trim()).hostname.toLowerCase().replace(/\.$/, '')
    } catch {
      return null
    }
  }
  const reviewer = host(reviewerUrl)
  if (reviewer && endpoints.some((endpoint) => host(endpoint.baseUrl) === reviewer)) return null
  return 'In a sandbox, the tool reviewer must run on one of the sandbox\'s model endpoints (Settings → Sandboxes), because MDE sends it the requests from outside the sandbox.'
}
