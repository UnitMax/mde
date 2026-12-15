import { X509Certificate } from 'node:crypto'
import { readSandboxFile } from './storage'
import {
  SANDBOX_DEFAULT_SETTINGS,
  SANDBOX_LIMITS,
  SANDBOX_STACKS,
  normalizeSandboxBaseUrl,
  normalizeSandboxPattern,
  sandboxEndpointIdProblem,
  sandboxImageProblem,
  sandboxModelIdProblem,
  sandboxProxyUrlProblem,
  sandboxRecipeProblem,
  sandboxRuleProblem,
  sandboxUrlProblem,
  type SandboxEndpoint,
  type SandboxModel,
  type SandboxRecipe,
  type SandboxRule,
  type SandboxSettings,
  type SandboxSettingsUpdate,
} from '@shared/sandbox'
import type { KeyCipher } from '../inbox/tool-reviewer-settings'
import { writeTextAtomic } from '../store/atomic-json'

interface Stored extends Omit<SandboxSettings, 'endpoints' | 'upstream'> {
  endpoints: Array<Omit<SandboxEndpoint, 'hasKey'> & { key?: string }>
  upstream: (Omit<NonNullable<SandboxSettings['upstream']>, 'hasPassword'> & { password?: string }) | null
}

/** An endpoint with its key decrypted, for the proxy's policy only. */
export interface SandboxEndpointSecret {
  id: string
  baseUrl: string
  key?: string
}

export interface SandboxSecrets {
  endpoints: SandboxEndpointSecret[]
  upstream?: { url: string; username: string; password: string }
}

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/** The certificates in a PEM text, or a message when there is text but no certificate in it. */
export function parseCertificates(text: string): string[] {
  return text.match(PEM_BLOCK) ?? []
}

/**
 * The certificates text as it is saved: Unix line endings, every certificate readable. Damaged text is refused here,
 * with the certificate it is in, rather than failing later in an image build or being skipped by the proxy.
 */
export function cleanCertificates(text: string): string {
  const ca = text.replace(/\r\n?/g, '\n').trim()
  if (!ca) return ''
  if (ca.length > SANDBOX_LIMITS.ca) throw new Error('The certificates are too long.')
  const certificates = parseCertificates(ca)
  if (certificates.length === 0) throw new Error('No PEM certificate (-----BEGIN CERTIFICATE-----) was found.')
  if ((ca.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length !== certificates.length) {
    throw new Error(`Certificate ${certificates.length + 1} has no -----END CERTIFICATE----- line.`)
  }
  certificates.forEach((pem, index) => {
    try {
      new X509Certificate(pem)
    } catch {
      throw new Error(`Certificate ${index + 1} could not be read. Paste it again as PEM text.`)
    }
  })
  return ca
}

function cleanRules(rules: unknown, label: string): SandboxRule[] {
  if (!Array.isArray(rules) || rules.length > SANDBOX_LIMITS.rules) throw new Error(`Too many ${label} rules.`)
  const seen = new Set<string>()
  const out: SandboxRule[] = []
  for (const rule of rules as SandboxRule[]) {
    const problem = sandboxRuleProblem(rule)
    if (problem) throw new Error(`${rule.host || 'A rule'}: ${problem}`)
    const host = normalizeSandboxPattern(rule.host)
    const key = `${host}:${rule.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ host, port: rule.port, ...(rule.private ? { private: true } : {}) })
  }
  return out
}

function cleanModels(models: SandboxModel[]): SandboxModel[] {
  if (models.length === 0) throw new Error('Every inference endpoint needs at least one model.')
  if (models.length > SANDBOX_LIMITS.models) throw new Error('An endpoint can list at most 100 models.')
  const seen = new Set<string>()
  return models.map((model) => {
    const id = model.id.trim()
    const problem = sandboxModelIdProblem(id)
    if (problem) throw new Error(problem)
    if (seen.has(id)) throw new Error(`The model ${id} is listed twice.`)
    seen.add(id)
    const limit = (value: number | undefined) => value !== undefined && Number.isInteger(value) && value > 0 && value <= 100_000_000 ? value : undefined
    const contextLimit = limit(model.contextLimit)
    const outputLimit = limit(model.outputLimit)
    const name = model.name?.trim().slice(0, SANDBOX_LIMITS.name)
    return { id, ...(name ? { name } : {}), ...(contextLimit ? { contextLimit } : {}), ...(outputLimit ? { outputLimit } : {}) }
  })
}

/** The recipes to keep: checked, trimmed, IDs unique. Saving refuses a bad one; reading drops it. */
function cleanRecipes(recipes: unknown, strict: boolean): SandboxRecipe[] {
  if (!Array.isArray(recipes)) return []
  if (recipes.length > SANDBOX_LIMITS.recipes) {
    if (strict) throw new Error('At most 20 image recipes.')
    recipes = recipes.slice(0, SANDBOX_LIMITS.recipes)
  }
  const out: SandboxRecipe[] = []
  for (const value of recipes as unknown[]) {
    const item = value as Partial<SandboxRecipe> | null
    const shaped = item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.image === 'string' &&
      Array.isArray(item.packages) && item.packages.every((entry) => typeof entry === 'string') &&
      Array.isArray(item.env) && item.env.every((entry) => entry && typeof entry.name === 'string' && typeof entry.value === 'string') &&
      Array.isArray(item.files) && item.files.every((entry) => entry && typeof entry.path === 'string' && typeof entry.content === 'string')
    if (!shaped) {
      if (strict) throw new Error('A recipe is malformed.')
      continue
    }
    const recipe: SandboxRecipe = {
      id: item.id!.trim(),
      name: item.name!.trim().slice(0, SANDBOX_LIMITS.recipeName) || item.id!.trim(),
      image: item.image!.trim(),
      packages: item.packages!.map((entry) => entry.trim()).filter(Boolean),
      env: item.env!.map((entry) => ({ name: entry.name.trim(), value: entry.value })),
      files: item.files!.map((entry) => ({ path: entry.path.trim(), content: entry.content })),
    }
    const problem = sandboxRecipeProblem(recipe) ?? (out.some((other) => other.id === recipe.id) ? `${recipe.name}: another recipe has the ID ${recipe.id}.` : null)
    if (problem) {
      if (strict) throw new Error(problem)
      continue
    }
    out.push(recipe)
  }
  return out
}

function secretText(value: string, label: string): string {
  const text = value.trim()
  if (!text || text.length > SANDBOX_LIMITS.key || /[\s\u0000-\u001f\u007f]/.test(text)) throw new Error(`That does not look like a ${label}.`)
  return text
}

/**
 * The sandbox settings, in `sandbox.json` in MDE's data folder. Keys and the upstream proxy's password are stored
 * only encrypted (Electron's safeStorage) and only decrypted here, when a sandbox's proxy needs them; the renderer
 * learns whether one is saved, never what it is.
 */
export class SandboxSettingsStore {
  private cached?: Promise<Stored>
  private writes = Promise.resolve()

  constructor(private readonly file: string, private readonly cipher: KeyCipher) {}

  async get(): Promise<SandboxSettings> {
    const stored = await this.read()
    return {
      ...stored,
      endpoints: stored.endpoints.map(({ key, ...endpoint }) => ({ ...endpoint, hasKey: Boolean(key) })),
      upstream: stored.upstream ? (({ password, ...upstream }) => ({ ...upstream, hasPassword: Boolean(password) }))(stored.upstream) : null,
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work)
    this.writes = next.then(() => undefined, () => undefined)
    return next
  }

  save(update: SandboxSettingsUpdate, largestSandboxAllow = 0): Promise<SandboxSettings> {
    return this.enqueue(() => this.write(update, largestSandboxAllow))
  }

  private async write(update: SandboxSettingsUpdate, largestSandboxAllow: number): Promise<SandboxSettings> {
    const current = await this.read()
    if (update.endpoints.length > SANDBOX_LIMITS.endpoints) throw new Error('At most 20 inference endpoints.')
    const ids = new Set<string>()
    const endpoints: Stored['endpoints'] = update.endpoints.map((endpoint) => {
      const id = endpoint.id.trim()
      const idProblem = sandboxEndpointIdProblem(id)
      if (idProblem) throw new Error(idProblem)
      if (ids.has(id)) throw new Error(`Two endpoints use the ID ${id}.`)
      ids.add(id)
      const name = endpoint.name.trim().slice(0, SANDBOX_LIMITS.name) || id
      const urlProblem = sandboxUrlProblem(endpoint.baseUrl, `The URL of ${name}`)
      if (urlProblem) throw new Error(urlProblem)
      const baseUrl = normalizeSandboxBaseUrl(endpoint.baseUrl)
      let key = current.endpoints.find((item) => item.id === id && normalizeSandboxBaseUrl(item.baseUrl) === baseUrl)?.key
      if (endpoint.key === null) key = undefined
      else if (typeof endpoint.key === 'string' && endpoint.key.trim()) key = this.encrypt(secretText(endpoint.key, 'API key'))
      return { id, name, baseUrl, models: cleanModels(endpoint.models), ...(key ? { key } : {}) }
    })
    let upstream: Stored['upstream'] = null
    if (update.upstream) {
      const problem = sandboxProxyUrlProblem(update.upstream.url)
      if (problem) throw new Error(problem)
      if (update.upstream.bypass.length > SANDBOX_LIMITS.bypass) throw new Error('Too many hosts that bypass the upstream proxy.')
      const bypass = update.upstream.bypass.map((host) => {
        const rule = cleanRules([{ host, port: 0 }], 'bypass')[0]
        return rule!.host
      })
      const url = new URL(update.upstream.url.trim()).origin
      const username = update.upstream.username.trim()
      if (username.length > SANDBOX_LIMITS.name) throw new Error('The proxy user name is too long.')
      if (/[:\s\u0000-\u001f]/.test(username)) throw new Error('The user name may not contain a colon or spaces.')
      let password = current.upstream?.url === url && current.upstream.username === username ? current.upstream.password : undefined
      if (update.upstream.password === null || !username) password = undefined
      else if (typeof update.upstream.password === 'string' && update.upstream.password) password = this.encrypt(secretText(update.upstream.password, 'password'))
      upstream = { url, username, bypass, ...(password ? { password } : {}) }
    }
    const ca = cleanCertificates(update.ca)
    const base = { ...SANDBOX_DEFAULT_SETTINGS.images.base }
    for (const stack of SANDBOX_STACKS) {
      const image = (update.images.base[stack] ?? '').trim() || base[stack]
      const problem = sandboxImageProblem(image)
      if (problem) throw new Error(`${stack}: ${problem}`)
      base[stack] = image
    }
    const optionalUrl = (value: string, label: string, check: (value: string) => string | null): string => {
      const text = value.trim()
      if (!text) return ''
      const problem = check(text)
      if (problem) throw new Error(`${label}: ${problem}`)
      return text
    }
    const noProxy = update.images.buildNoProxy.trim()
    if (noProxy.length > 2048 || /[\s\u0000-\u001f]/.test(noProxy.replace(/,\s+/g, ','))) throw new Error('The build’s no-proxy list may only hold hosts separated by commas.')
    const integer = (value: number, min: number, max: number, label: string): number => {
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`)
      return value
    }
    const next: Stored = {
      endpoints,
      allow: cleanRules(update.allow, 'allow'),
      deny: cleanRules(update.deny, 'deny'),
      upstream,
      ca,
      images: {
        base,
        buildProxy: optionalUrl(update.images.buildProxy, 'Build proxy', sandboxProxyUrlProblem),
        buildNoProxy: noProxy.replace(/,\s+/g, ','),
        aptMirror: optionalUrl(update.images.aptMirror, 'APT mirror', (value) => sandboxUrlProblem(value)),
        npmRegistry: optionalUrl(update.images.npmRegistry, 'npm registry', (value) => sandboxUrlProblem(value)),
        pipIndex: optionalUrl(update.images.pipIndex, 'pip index', (value) => sandboxUrlProblem(value)),
        mavenMirror: optionalUrl(update.images.mavenMirror, 'Maven mirror', (value) => sandboxUrlProblem(value)),
      },
      recipes: cleanRecipes(update.recipes, true),
      askSeconds: integer(update.askSeconds, 0, 600, 'The waiting time'),
      uploadLimitMb: integer(update.uploadLimitMb, 0, 1_000_000, 'The upload limit'),
      memoryMb: integer(update.memoryMb, 512, 262_144, 'The memory'),
      cpus: integer(update.cpus, 1, 256, 'The CPUs'),
    }
    if (next.allow.length + largestSandboxAllow > SANDBOX_LIMITS.combinedAllow) {
      throw new Error('Global and sandbox-specific rules together may allow at most 500 hosts per sandbox.')
    }
    await writeTextAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`, 0o600)
    this.cached = Promise.resolve(next)
    return this.get()
  }

  /** Adds a rule to the allow or deny list, as an answer to a question ("Always allow"). */
  async addRule(list: 'allow' | 'deny', rule: SandboxRule, largestSandboxAllow = 0): Promise<void> {
    await this.enqueue(async () => {
      const current = await this.get()
      const rest = { ...current, endpoints: current.endpoints.map(({ hasKey: _hasKey, ...endpoint }) => endpoint) }
      const upstream = current.upstream ? (({ hasPassword: _hasPassword, ...value }) => value)(current.upstream) : null
      await this.write({ ...rest, upstream, [list]: [...current[list], rule] }, largestSandboxAllow)
    })
  }

  /** The keys and passwords, decrypted, for the proxy's policy. A key that cannot be decrypted is left out. */
  async secrets(): Promise<SandboxSecrets> {
    const stored = await this.read()
    const decrypt = (value: string | undefined): string | undefined => {
      if (!value) return undefined
      try {
        return this.cipher.decrypt(Buffer.from(value, 'base64'))
      } catch {
        return undefined
      }
    }
    const upstreamPassword = decrypt(stored.upstream?.password)
    return {
      endpoints: stored.endpoints.map((endpoint) => {
        const key = decrypt(endpoint.key)
        return { id: endpoint.id, baseUrl: endpoint.baseUrl, ...(key ? { key } : {}) }
      }),
      ...(stored.upstream && upstreamPassword ? {
        upstream: { url: stored.upstream.url, username: stored.upstream.username, password: upstreamPassword },
      } : {}),
    }
  }

  private encrypt(text: string): string {
    if (!this.cipher.available()) throw new Error('This system offers MDE no way to store secrets encrypted, so it is not saved.')
    return this.cipher.encrypt(text).toString('base64')
  }

  private read(): Promise<Stored> {
    return this.cached ??= readSandboxFile(this.file, 'settings', (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings')
      return parseStored(value)
    }, parseStored(null)).catch((error) => {
      this.cached = undefined
      throw error
    })
  }
}

/** Reads the file leniently: anything malformed falls back to the default, so a broken file never blocks the Inbox. */
function parseStored(value: unknown): Stored {
  const defaults: Stored = { ...SANDBOX_DEFAULT_SETTINGS, endpoints: [], upstream: null, recipes: [], images: { ...SANDBOX_DEFAULT_SETTINGS.images, base: { ...SANDBOX_DEFAULT_SETTINGS.images.base } } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults
  const record = value as Partial<Stored>
  try {
    const endpoints = Array.isArray(record.endpoints) ? record.endpoints.filter((endpoint) =>
      endpoint && typeof endpoint.id === 'string' && !sandboxEndpointIdProblem(endpoint.id) &&
      typeof endpoint.baseUrl === 'string' && !sandboxUrlProblem(endpoint.baseUrl) &&
      Array.isArray(endpoint.models) && endpoint.models.every((model) => model && typeof model.id === 'string' && !sandboxModelIdProblem(model.id)),
    ).map((endpoint) => ({
      id: endpoint.id,
      name: typeof endpoint.name === 'string' ? endpoint.name.slice(0, SANDBOX_LIMITS.name) : endpoint.id,
      baseUrl: endpoint.baseUrl,
      models: endpoint.models.slice(0, SANDBOX_LIMITS.models),
      ...(typeof endpoint.key === 'string' && endpoint.key.length <= 16_384 ? { key: endpoint.key } : {}),
    })) : []
    const rules = (list: unknown): SandboxRule[] => {
      try { return cleanRules(Array.isArray(list) ? list : [], 'stored') } catch { return [] }
    }
    const images = record.images && typeof record.images === 'object' ? record.images : defaults.images
    const base = { ...defaults.images.base }
    for (const stack of SANDBOX_STACKS) {
      const image = images.base?.[stack]
      if (typeof image === 'string' && !sandboxImageProblem(image)) base[stack] = image
    }
    const text = (entry: unknown, check?: (value: string) => string | null) => typeof entry === 'string' && entry.length <= 2048 && (!entry || !check?.(entry)) ? entry : ''
    const number = (entry: unknown, fallback: number, min: number, max: number) => typeof entry === 'number' && Number.isInteger(entry) && entry >= min && entry <= max ? entry : fallback
    const upstream = record.upstream && typeof record.upstream.url === 'string' && !sandboxProxyUrlProblem(record.upstream.url)
      ? {
          url: record.upstream.url,
          username: typeof record.upstream.username === 'string' ? record.upstream.username : '',
          bypass: rules((Array.isArray(record.upstream.bypass) ? record.upstream.bypass : []).map((host) => ({ host, port: 0 }))).map((rule) => rule.host),
          ...(typeof record.upstream.password === 'string' ? { password: record.upstream.password } : {}),
        }
      : null
    return {
      endpoints,
      allow: rules(record.allow),
      deny: rules(record.deny),
      upstream,
      ca: typeof record.ca === 'string' && record.ca.length <= SANDBOX_LIMITS.ca ? record.ca : '',
      images: {
        base,
        buildProxy: text(images.buildProxy, sandboxProxyUrlProblem),
        buildNoProxy: text(images.buildNoProxy),
        aptMirror: text(images.aptMirror, (entry) => sandboxUrlProblem(entry)),
        npmRegistry: text(images.npmRegistry, (entry) => sandboxUrlProblem(entry)),
        pipIndex: text(images.pipIndex, (entry) => sandboxUrlProblem(entry)),
        mavenMirror: text(images.mavenMirror, (entry) => sandboxUrlProblem(entry)),
      },
      recipes: cleanRecipes(record.recipes, false),
      askSeconds: number(record.askSeconds, defaults.askSeconds, 0, 600),
      uploadLimitMb: number(record.uploadLimitMb, 0, 0, 1_000_000),
      memoryMb: number(record.memoryMb, defaults.memoryMb, 512, 262_144),
      cpus: number(record.cpus, defaults.cpus, 1, 256),
    }
  } catch {
    return defaults
  }
}
