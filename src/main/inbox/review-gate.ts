import type { ChatPermission } from '@shared/types'
import type { ChatPermissionReview } from '@shared/tool-reviewer'
import { reviewRequest, type ReviewEndpoint, type ReviewSendCheck, type ReviewVerdict } from './tool-reviewer'

/** A permission request as the gate reads it: what the card shows, OpenCode's details and the tool call it is for. */
export interface GateRequest {
  permission: ChatPermission
  metadata?: unknown
  callId?: string
}

/** One request the reviewer let through, for the conversation to mark its tool call by. */
export interface ReviewedCall {
  callId: string
  reason: string
  by: 'rules' | 'model'
  at: number
  /** The reviewer's model, when it was the model that decided. */
  model?: string
  /** How long the review took. */
  ms: number
}

export interface ReviewGateDependencies {
  /** The open request by its ID, or null when it is no longer open. Throws when it cannot be read. */
  readRequest(threadId: string, sessionId: string, requestId: string): Promise<GateRequest | null>
  /** The folder the thread works in and the person's latest messages in it. */
  context(threadId: string): Promise<{ directory: string; userMessages: string[] }>
  endpoint(): Promise<ReviewEndpoint | null>
  /** A check run before each request leaves for the reviewer; it throws when a thread's sandbox refuses it or the thread is gone. */
  sendCheck?(threadId: string): ReviewSendCheck
  /**
   * Answers the request "once", refused when it changed since it was read (its revision). `assertCurrent` throws once
   * the review no longer counts; it must be called right before the answer is sent, after everything waited for.
   */
  approve(threadId: string, sessionId: string, requestId: string, revision: string, assertCurrent: () => void): Promise<void>
  /** Lets the held `permission.asked` through, as if it had just come: the thread needs input. */
  release(threadId: string): void
  /** The thread's requests changed: an open conversation reads them again. */
  changed(threadId: string): void
  /** Keeps a call the reviewer let through, for its conversation to mark it by. */
  remember(threadId: string, call: ReviewedCall): Promise<void>
  now(): number
  fetch?: typeof fetch
}

interface Entry {
  threadId: string
  review: ChatPermissionReview
  /** Aborted once the review no longer counts (answered or gone, the thread deleted or out of the mode): it sends and approves nothing. */
  stop: AbortController
}

const MODE_CHANGED = 'The permission mode was changed during the review, so this one is yours to answer.'

/**
 * Holds back the permission requests of threads in the "Auto (reviewed)" mode until the tool reviewer has looked at
 * them. A request the reviewer finds safe is answered "once" and never shown; any other, and any whose review fails,
 * is let through as a normal request with the reviewer's reason on its card. While the review runs the card shows it
 * as being reviewed, and the person can answer it themselves; the review then gives way. When the thread leaves the
 * mode, its running reviews are dropped for good and their requests let through.
 */
export class ReviewGate {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly dependencies: ReviewGateDependencies) {}

  /** Starts the review of a request just asked. The caller holds the request's event back until `release`. */
  begin(threadId: string, sessionId: string, requestId: string): void {
    if (this.entries.has(requestId)) return
    const entry: Entry = { threadId, review: { state: 'reviewing', since: this.dependencies.now() }, stop: new AbortController() }
    this.entries.set(requestId, entry)
    this.dependencies.changed(threadId)
    void this.run(entry, sessionId, requestId)
  }

  /** The request was answered, by the person or anyone else: a review still running gives way. */
  settle(requestId: string): void {
    const entry = this.entries.get(requestId)
    if (!entry) return
    entry.stop.abort()
    this.entries.delete(requestId)
  }

  /**
   * The thread leaves the mode: its running reviews stop counting and their requests are let through for the person to
   * answer. Their entries stay until the requests are answered, so returning to the mode does not review them again.
   */
  invalidate(threadId: string): void {
    let held = false
    for (const entry of this.entries.values()) {
      if (entry.threadId !== threadId || entry.review.state !== 'reviewing') continue
      entry.stop.abort()
      entry.review = { state: 'unavailable', reason: MODE_CHANGED }
      held = true
    }
    if (!held) return
    this.dependencies.release(threadId)
    this.dependencies.changed(threadId)
  }

  /** What the reviewer made of a request still open, for its card. */
  review(requestId: string): ChatPermissionReview | undefined {
    return this.entries.get(requestId)?.review
  }

  /** Whether a request is being held for its review, so its event is not passed on yet. */
  holding(requestId: string): boolean {
    return this.entries.get(requestId)?.review.state === 'reviewing'
  }

  /** The thread is deleted: its reviews stop and nothing is kept or told of them. */
  forget(threadId: string): void {
    for (const [id, entry] of this.entries) if (entry.threadId === threadId) this.settle(id)
  }

  private async run(entry: Entry, sessionId: string, requestId: string): Promise<void> {
    const { threadId } = entry
    const stop = entry.stop.signal
    const since = entry.review.state === 'reviewing' ? entry.review.since : undefined
    let model: string | undefined
    let verdict: ReviewVerdict | { verdict: 'unavailable'; reason: string }
    let request: GateRequest | null = null
    try {
      request = await this.dependencies.readRequest(threadId, sessionId, requestId)
      if (!request) {
        // Answered or withdrawn before it could be read: there is nothing to review or to show.
        this.settle(requestId)
        return
      }
      if (stop.aborted) return
      if (request.permission.incomplete || request.permission.saveIncomplete) {
        verdict = { verdict: 'unavailable', reason: 'MDE cannot read this request in full, so the reviewer did not judge it.' }
      } else {
        const [context, endpoint] = await Promise.all([this.dependencies.context(threadId), this.dependencies.endpoint()])
        if (stop.aborted) return
        // The row says which model is looking, once that is known.
        if (endpoint?.model && entry.review.state === 'reviewing') {
          model = endpoint.model
          entry.review = { ...entry.review, model: endpoint.model }
          this.dependencies.changed(threadId)
        }
        verdict = await reviewRequest(
          {
            action: request.permission.action,
            resources: request.permission.resources,
            ...(request.permission.save ? { save: request.permission.save } : {}),
            ...(request.metadata !== undefined ? { metadata: request.metadata } : {}),
          },
          context,
          endpoint,
          this.dependencies.fetch,
          this.dependencies.sendCheck?.(threadId),
          stop,
        )
      }
    } catch {
      verdict = { verdict: 'unavailable', reason: 'MDE could not read the request for the reviewer.' }
    }
    // Answered meanwhile, let through when the thread left the mode, or gone with the thread: the result no longer counts.
    if (stop.aborted) return
    if (verdict.verdict === 'allow' && request) {
      try {
        await this.dependencies.approve(threadId, sessionId, requestId, request.permission.revision, () => {
          if (stop.aborted) throw new Error('This review no longer counts.')
        })
        this.entries.delete(requestId)
        if (request.callId) {
          const now = this.dependencies.now()
          await this.dependencies.remember(threadId, { callId: request.callId, reason: verdict.reason, by: verdict.by, at: now, ms: Math.max(0, now - (since ?? now)), ...(verdict.by === 'model' && model ? { model } : {}) })
            // The call was answered: a mark that could not be kept is no reason to say otherwise.
            .catch(() => undefined)
        }
        this.dependencies.changed(threadId)
        return
      } catch {
        if (stop.aborted) return
        verdict = { verdict: 'unavailable', reason: 'The reviewer approved this, but MDE could not answer it. Check it yourself.' }
      }
    }
    entry.review = verdict.verdict === 'ask'
      ? { state: 'asked', risk: verdict.risk, reason: verdict.reason, by: verdict.by, ...(verdict.by === 'model' && model ? { model } : {}) }
      : { state: 'unavailable', reason: verdict.verdict === 'unavailable' ? verdict.reason : 'The reviewer could not decide.' }
    this.dependencies.release(threadId)
    this.dependencies.changed(threadId)
  }
}
