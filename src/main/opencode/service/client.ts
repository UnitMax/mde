import { MCP_SERVER_NAME } from '@shared/mcp'
import type { OpenCodeTarget } from '@shared/types'
import { serviceTargetKey, type OpenCodeServiceDiscover, type OpenCodeServiceEndpoint } from './discovery'

/** The only OpenCode service operations MDE calls, each with a fixed method and path. */
export const SERVICE_OPERATIONS = {
  'agent.list': { method: 'GET', path: '/api/agent' },
  'provider.list': { method: 'GET', path: '/api/provider' },
  'model.list': { method: 'GET', path: '/api/model' },
  'model.default': { method: 'GET', path: '/api/model/default' },
  'skill.list': { method: 'GET', path: '/api/skill' },
  // The files and folders of a directory ranked for a few typed letters; it leaves out what Git ignores.
  'fs.find': { method: 'GET', path: '/api/fs/find' },
  // What is directly in one folder of a directory, Git-ignored or not; the folder is checked by the caller.
  'fs.list': { method: 'GET', path: '/api/fs/list' },
  'session.create': { method: 'POST', path: '/api/session' },
  'session.active': { method: 'GET', path: '/api/session/active' },
  // Only ever asked for the children of a recorded thread (`parentID`), to find a running subagent's session.
  'session.children': { method: 'GET', path: '/api/session' },
  'job.cancel': { method: 'POST', path: '/api/experimental/job/{jobID}/cancel' },
  'job.list': { method: 'GET', path: '/api/experimental/job' },
  'session.get': { method: 'GET', path: '/api/session/{sessionID}' },
  // Deletes a conversation with those of its subagents, also while it runs; its forks are conversations of their own.
  'session.remove': { method: 'DELETE', path: '/api/session/{sessionID}' },
  'session.update': { method: 'PATCH', path: '/api/session/{sessionID}' },
  'session.message.list': { method: 'GET', path: '/api/session/{sessionID}/message' },
  'session.message.get': { method: 'GET', path: '/api/session/{sessionID}/message/{messageID}' },
  'session.prompt': { method: 'POST', path: '/api/session/{sessionID}/prompt' },
  // What the service holds for the agent while it is busy: listed, taken back, or changed between steering and queued.
  'session.inbox.list': { method: 'GET', path: '/api/session/{sessionID}/inbox' },
  'session.inbox.cancel': { method: 'DELETE', path: '/api/session/{sessionID}/inbox/{inboxID}' },
  'session.inbox.update': { method: 'PATCH', path: '/api/session/{sessionID}/inbox/{inboxID}' },
  'session.interrupt': { method: 'POST', path: '/api/session/{sessionID}/interrupt' },
  // One-off text from the session's context. It reads the conversation and writes nothing to it, so it is
  // the answer to a question of a side chat (`/btw`); it can run while the agent works.
  'session.generate': { method: 'POST', path: '/api/session/{sessionID}/generate' },
  // Summarizes the conversation to free up context. The service answers at once with the request it holds and
  // does the work in the background: a `compaction` message that is running, then completed or failed.
  /** Durable instructions of one session, part of its system prompt; changing one tells the model. */
  'session.instructions.put': { method: 'PUT', path: '/api/experimental/session/{sessionID}/instructions/entries/{key}' },
  'session.contextUsage': { method: 'GET', path: '/api/experimental/session/{sessionID}/context/usage' },
  'session.diff': { method: 'GET', path: '/api/session/{sessionID}/diff' },
  'session.compact': { method: 'POST', path: '/api/session/{sessionID}/compact' },
  // OpenCode's goal (`/goal`) is a plugin: its state is read from the plugin's RPC, which has this fixed path, and it is
  // changed by running the plugin's command. Neither route takes anything MDE has not checked.
  'goal.get': { method: 'POST', path: '/api/rpc/opencode.goal/get' },
  'session.command': { method: 'POST', path: '/api/session/{sessionID}/command' },
  'session.revert.stage': { method: 'POST', path: '/api/session/{sessionID}/revert/stage' },
  'session.revert.clear': { method: 'DELETE', path: '/api/session/{sessionID}/revert' },
  'session.fork': { method: 'POST', path: '/api/session/{sessionID}/fork' },
  // Text the model reads that the person did not type: what was said in the side chat a thread was continued from.
  'session.synthetic': { method: 'POST', path: '/api/session/{sessionID}/synthetic' },
  'session.switchAgent': { method: 'POST', path: '/api/session/{sessionID}/agent' },
  'session.switchModel': { method: 'POST', path: '/api/session/{sessionID}/model' },
  'session.permission.list': { method: 'GET', path: '/api/session/{sessionID}/permission' },
  'session.permission.reply': { method: 'POST', path: '/api/session/{sessionID}/permission/{requestID}/reply' },
  // The "Always allow" approvals OpenCode saved for the project of a directory (`location[directory]`), and
  // forgetting one of them. OpenCode saves no rejections.
  'permission.saved.list': { method: 'GET', path: '/api/permission/saved' },
  'permission.saved.remove': { method: 'DELETE', path: '/api/permission/saved/{savedID}' },
  // Every pending permission request and question of a directory (`location[directory]`), subagents' included:
  // OpenCode files a subagent's under its own session, which MDE only learns of here.
  'permission.request.list': { method: 'GET', path: '/api/permission/request' },
  'form.list': { method: 'GET', path: '/api/form' },
  'session.form.list': { method: 'GET', path: '/api/session/{sessionID}/form' },
  'session.form.reply': { method: 'POST', path: '/api/session/{sessionID}/form/{formID}/reply' },
  // MCP servers: the list, and turning one on or off for the running service (OpenCode keeps neither across a restart
  // and changes no configuration). The two toggles are OpenCode's experimental routes.
  'mcp.list': { method: 'GET', path: '/api/mcp' },
  'mcp.connect': { method: 'POST', path: '/api/experimental/mcp/{server}/connect' },
  'mcp.disconnect': { method: 'POST', path: '/api/experimental/mcp/{server}/disconnect' },
  // Usage over all sessions the service holds (`opencode stats`): tokens, cost, activity per day, models, tools.
  'session.stats': { method: 'GET', path: '/api/experimental/session/stats' },
} as const satisfies Record<string, { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string }>

export type ServiceOperation = keyof typeof SERVICE_OPERATIONS

export const JOB_ID = /^[a-zA-Z0-9_:-]{1,256}$/

const PATH_PARAMETERS: Record<string, RegExp> = {
  jobID: JOB_ID,
  sessionID: /^ses_[A-Za-z0-9_-]{1,200}$/,
  requestID: /^per_[A-Za-z0-9_-]{1,200}$/,
  inboxID: /^msg_[A-Za-z0-9_-]{1,200}$/,
  formID: /^frm_[A-Za-z0-9_-]{1,200}$/,
  savedID: /^psv_[A-Za-z0-9_-]{1,200}$/,
  // Whatever the user wrote in the OpenCode configuration; see MCP_SERVER_NAME.
  server: MCP_SERVER_NAME,
  key: /^[a-z0-9][a-z0-9._-]{0,63}$/,
}
const QUERY_PARAMETERS: Record<string, RegExp> = {
  sessionID: /^ses_[A-Za-z0-9_-]{1,200}$/,
  status: /^running$/,
  descendants: /^true$/,
  quiet: /^true$/,
  limit: /^\d{1,4}$/,
  // What was typed after an `@`: any text without control characters.
  query: /^[^\u0000-\u001f\u007f-\u009f]{0,300}$/,
  order: /^(asc|desc)$/,
  cursor: /^[A-Za-z0-9_=.-]{1,2048}$/,
  'location[directory]': /^[^\u0000-\u001f\u007f-\u009f]{1,4096}$/,
  // The usage statistics: epoch ms, an IANA time zone, and how much about tools.
  from: /^(?:\d{1,16}|msg_[A-Za-z0-9_-]{1,200})$/,
  to: /^(?:\d{1,16}|msg_[A-Za-z0-9_-]{1,200})$/,
  // The unchanged lines around each change of a diff.
  context: /^\d{1,3}$/,
  timezone: /^[A-Za-z][A-Za-z0-9_+\/-]{0,63}$/,
  tools: /^(none|summary|detail)$/,
  // A folder to list, relative to the directory; that it stays inside it is checked before the request.
  path: /^[^\u0000-\u001f\u007f-\u009f]{1,1000}$/,
}

export const SERVICE_REQUEST_TIMEOUT_MS = 30_000
export const SERVICE_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const SERVICE_MAX_BODY_BYTES = 1024 * 1024

export interface ServiceRequest {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  /** How long to wait for the answer, for a request that makes the service call a model; the default is for quick reads. */
  timeoutMs?: number
  /** Ends the request before its answer; it then fails with an `AbortError`. */
  signal?: AbortSignal
  /** Called right before each attempt is sent, after the service was found; what it throws stops the request. */
  beforeSend?(): void
}

/** A non-2xx answer from the service; `message` is safe to show. */
export class OpenCodeServiceError extends Error {
  constructor(message: string, readonly status: number, readonly tag?: string) {
    super(message)
    this.name = 'OpenCodeServiceError'
  }
}

export const SERVICE_UNREACHABLE =
  'Could not reach the OpenCode background service. On Windows, WSL must forward localhost ' +
  '(the default; check `localhostForwarding` in .wslconfig).'

const SANDBOX_UNREACHABLE = 'Could not reach OpenCode in the sandbox.'

/** Builds the request URL from a fixed template; parameters never change the path's shape. */
export function serviceUrl(origin: string, operation: ServiceOperation, request: ServiceRequest = {}): string {
  const spec = SERVICE_OPERATIONS[operation]
  if (!spec) throw new Error('Unsupported OpenCode service operation.')
  const params = request.params ?? {}
  const path = spec.path.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name]
    const pattern = PATH_PARAMETERS[name]
    if (typeof value !== 'string' || !pattern?.test(value)) throw new Error(`Invalid OpenCode ${name}.`)
    // The IDs above never need it; a server name can hold `/`, `?`, `#`, `%` or a space.
    return encodeURIComponent(value)
  })
  for (const name of Object.keys(params)) {
    if (!spec.path.includes(`{${name}}`)) throw new Error('Unsupported OpenCode service parameter.')
  }
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(request.query ?? {})) {
    const pattern = QUERY_PARAMETERS[name]
    if (!pattern || typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid OpenCode query parameter.')
    search.append(name, value)
  }
  const query = search.toString()
  return `${origin}${path}${query ? `?${query}` : ''}`
}

export function basicAuthorization(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
}

/** Reads a response body up to `limit` bytes; larger bodies are rejected, not truncated. */
export async function readLimitedText(response: Response, limit: number): Promise<string> {
  const length = Number(response.headers.get('content-length'))
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel().catch(() => {})
    throw new Error('The OpenCode service sent more data than MDE accepts.')
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      throw new Error('The OpenCode service sent more data than MDE accepts.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function errorMessage(text: string, status: number): { message: string; tag?: string } {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const message = typeof parsed.message === 'string' ? parsed.message.slice(0, 500) : undefined
    const tag = typeof parsed._tag === 'string' ? parsed._tag.slice(0, 100) : undefined
    if (message) return { message, tag }
  } catch {
    // Not JSON; fall through to a generic message.
  }
  return { message: `OpenCode answered with status ${status}.` }
}

/** True for failures that a fresh discovery (restarting the service) can fix. */
function isConnectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return false
  const cause = (error as Error & { cause?: { code?: unknown } }).cause
  return error instanceof TypeError || typeof cause?.code === 'string'
}

export interface OpenCodeServiceClientOptions {
  discover: OpenCodeServiceDiscover
  /** The configured OpenCode executable, read on every discovery. */
  executable(): string
  /** Told of every directory a request names, which OpenCode loads to answer it. */
  onDirectory?(target: OpenCodeTarget, directory: string): void
  /** Says why a service that was found cannot be reached, when that can be told. */
  explainUnreachable?(target: OpenCodeTarget, url: string, executable: string): Promise<string | undefined>
  fetch?: typeof fetch
  timeoutMs?: number
  maxResponseBytes?: number
}

/**
 * Talks to the per-target OpenCode background service over loopback HTTP with
 * Basic auth. Endpoints are discovered lazily, cached, and rediscovered once
 * when the service refuses the connection or the password.
 */
export class OpenCodeServiceClient {
  private readonly endpoints = new Map<string, Promise<OpenCodeServiceEndpoint>>()
  private readonly fetch: typeof fetch

  constructor(private readonly options: OpenCodeServiceClientOptions) {
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
  }

  endpoint(target: OpenCodeTarget): Promise<OpenCodeServiceEndpoint> {
    const key = serviceTargetKey(target)
    let pending = this.endpoints.get(key)
    if (!pending) {
      pending = this.options.discover(target, this.options.executable())
      this.endpoints.set(key, pending)
      // A failed discovery is not cached, so the next request tries again.
      pending.catch(() => {
        if (this.endpoints.get(key) === pending) this.endpoints.delete(key)
      })
    }
    return pending
  }

  /** Drops a target's cached endpoint, or only `stale` when given: the one a failed request used. */
  forget(target: OpenCodeTarget, stale?: Promise<OpenCodeServiceEndpoint>): void {
    const key = serviceTargetKey(target)
    if (stale === undefined || this.endpoints.get(key) === stale) this.endpoints.delete(key)
  }

  /** Forgets every endpoint, e.g. after the executable setting changed. */
  reset(): void {
    this.endpoints.clear()
  }

  async request(target: OpenCodeTarget, operation: ServiceOperation, request: ServiceRequest = {}): Promise<unknown> {
    const directory = request.query?.['location[directory]']
    if (directory) this.options.onDirectory?.(target, directory)
    for (let attempt = 0; ; attempt += 1) {
      const pending = this.endpoint(target)
      const endpoint = await pending
      try {
        return await this.send(endpoint, operation, request)
      } catch (error) {
        const retry = attempt === 0 &&
          ((error instanceof OpenCodeServiceError && error.status === 401) || isConnectionFailure(error))
        if (retry) {
          this.forget(target, pending)
          continue
        }
        if (isConnectionFailure(error)) throw await this.unreachable(target, endpoint)
        if (error instanceof Error && error.name === 'TimeoutError') throw new Error('The OpenCode service did not answer in time.')
        throw error
      }
    }
  }

  private async unreachable(target: OpenCodeTarget, endpoint: OpenCodeServiceEndpoint): Promise<Error> {
    if (endpoint.fetch) return new Error(SANDBOX_UNREACHABLE)
    const reason = await this.options.explainUnreachable?.(target, endpoint.url, this.options.executable())
    return new Error(reason ?? SERVICE_UNREACHABLE)
  }

  private async send(endpoint: OpenCodeServiceEndpoint, operation: ServiceOperation, request: ServiceRequest): Promise<unknown> {
    const url = serviceUrl(endpoint.url, operation, request)
    const { method } = SERVICE_OPERATIONS[operation]
    const body = request.body === undefined ? undefined : JSON.stringify(request.body)
    if (body !== undefined && Buffer.byteLength(body) > (operation === 'session.prompt' ? 32 * 1024 * 1024 : SERVICE_MAX_BODY_BYTES)) throw new Error('The message is too large.')
    request.beforeSend?.()
    const response = await (endpoint.fetch ?? this.fetch)(url, {
      method,
      headers: {
        authorization: basicAuthorization(endpoint.password),
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(request.timeoutMs ?? this.options.timeoutMs ?? SERVICE_REQUEST_TIMEOUT_MS),
        ...(request.signal ? [request.signal] : []),
      ]),
    })
    const text = await readLimitedText(response, this.options.maxResponseBytes ?? ((operation === 'session.message.list' || operation === 'session.message.get' || operation === 'session.prompt' || operation === 'session.inbox.list') ? 32 * 1024 * 1024 : SERVICE_MAX_RESPONSE_BYTES))
    if (!response.ok) {
      const { message, tag } = errorMessage(text, response.status)
      throw new OpenCodeServiceError(message, response.status, tag)
    }
    if (!text.trim()) return null
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new Error('The OpenCode service sent an invalid answer.')
    }
  }

  /** Opens the service's event stream; the caller reads and cancels the body. */
  async openEvents(
    target: OpenCodeTarget,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    for (let attempt = 0; ; attempt += 1) {
      const pending = this.endpoint(target)
      const endpoint = await pending
      let response: Response
      try {
        response = await (endpoint.fetch ?? this.fetch)(`${endpoint.url}/api/event`, {
          headers: { authorization: basicAuthorization(endpoint.password), accept: 'text/event-stream' },
          redirect: 'error',
          signal,
        })
      } catch (error) {
        if (attempt === 0 && isConnectionFailure(error)) {
          this.forget(target, pending)
          continue
        }
        throw isConnectionFailure(error) ? await this.unreachable(target, endpoint) : error
      }
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel().catch(() => {})
        this.forget(target, pending)
        continue
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        throw new OpenCodeServiceError(`OpenCode answered with status ${response.status}.`, response.status)
      }
      return response.body
    }
  }
}
