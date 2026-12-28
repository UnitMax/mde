import type { LiveActivity } from '@shared/live'
import type { InboxThread } from '@shared/types'
import type { LiveActor, LiveActorState, LiveAgent, LiveCall, LiveEvent } from './scene'

const STATES: Record<InboxThread['status'], LiveActorState> = {
  working: 'working', attention: 'waiting', error: 'failed', completed: 'done', idle: 'done',
}
/** Who leaves first when there are more actors than room: the last of these. */
const RANK: Record<LiveActorState, number> = { waiting: 0, working: 1, failed: 2, done: 3 }

const threadTitle = (thread: InboxThread): string => thread.customTitle?.trim() || thread.title.trim() || 'Untitled thread'

interface Member extends LiveActor {
  calls: LiveCall[]
  agents: LiveAgent[]
  /** When it finished or failed, counted in changes, so the longest finished leaves first. */
  ended: number
}

/**
 * Who is in the live view: the threads that work or wait, and those that finished since it was opened. It turns the
 * Inbox's threads and the agents' activity into the actors and events a scene is told of.
 */
export class LiveCast {
  private readonly members = new Map<string, Member>()
  private changes = 0

  /** Brings the cast up to date with the threads and says what changed for those already in it. */
  threads(threads: readonly InboxThread[]): LiveEvent[] {
    const events: LiveEvent[] = []
    const present = new Set<string>()
    for (const thread of threads) {
      if (thread.archived) continue
      const state = STATES[thread.status]
      const member = this.members.get(thread.id)
      if (!member) {
        if (state !== 'working' && state !== 'waiting') continue
        this.members.set(thread.id, { id: thread.id, title: threadTitle(thread), state, calls: [], agents: [], ended: 0 })
      } else {
        member.title = threadTitle(thread)
        if (member.state !== state) {
          const from = member.state
          member.state = state
          if (state === 'done' || state === 'failed') {
            member.ended = ++this.changes
            for (const call of member.calls.splice(0)) events.push({ type: 'call-ended', actorId: member.id, call, ok: true })
            for (const agent of member.agents.splice(0)) events.push({ type: 'agent-ended', actorId: member.id, agent, ok: true })
          }
          events.push({ type: 'state', actorId: member.id, from, to: state })
        }
      }
      present.add(thread.id)
    }
    for (const id of this.members.keys()) if (!present.has(id)) this.members.delete(id)
    return events
  }

  activity(activity: LiveActivity): LiveEvent[] {
    const member = this.members.get(activity.threadId)
    if (!member) return []
    if (activity.type === 'agent-started') {
      if (RANK[member.state] > RANK.working || member.agents.some((agent) => agent.id === activity.agentId)) return []
      const agent: LiveAgent = { id: activity.agentId, name: activity.name, by: activity.by }
      member.agents.push(agent)
      return [{ type: 'agent', actorId: member.id, agent }]
    }
    if (activity.type === 'agent-ended') {
      const place = member.agents.findIndex((agent) => agent.id === activity.agentId)
      if (place < 0) return []
      const [agent] = member.agents.splice(place, 1)
      return [{ type: 'agent-ended', actorId: member.id, agent: agent!, ok: activity.ok }]
    }
    const index = member.calls.findIndex((call) => call.id === activity.callId)
    if (activity.type === 'started') {
      // A call told late, of a thread that has already stopped, would never end.
      if (index >= 0 || RANK[member.state] > RANK.working) return []
      const call: LiveCall = { id: activity.callId, kind: activity.kind, label: activity.label, agentId: activity.agentId }
      member.calls.push(call)
      return [{ type: 'call', actorId: member.id, call }]
    }
    if (index < 0) return []
    const [call] = member.calls.splice(index, 1)
    return [{ type: 'call-ended', actorId: member.id, call: call!, ok: activity.ok }]
  }

  /** The actors there is room for, in the order they joined, and how many busy ones there is none for. */
  onStage(capacity: number): { actors: LiveActor[]; unseen: number } {
    const all = [...this.members.values()]
    const chosen = new Set([...all].sort((a, b) => RANK[a.state] - RANK[b.state] || b.ended - a.ended).slice(0, capacity))
    return {
      actors: all.filter((member) => chosen.has(member)).map(({ id, title, state, calls, agents }) => ({ id, title, state, calls: [...calls], agents: [...agents] })),
      unseen: all.filter((member) => !chosen.has(member) && RANK[member.state] <= RANK.working).length,
    }
  }
}
