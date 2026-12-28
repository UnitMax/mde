import type { LiveAgent } from './scene'

/**
 * Shares the width of the stage among the actors: a few stay near the middle and many fill it, and one with subagents gets
 * a wider part. Gives the middle of each part and its width.
 */
export function shareStage(agents: readonly number[]): Array<{ x: number; width: number }> {
  const weights = agents.map((count) => 1 + 0.45 * Math.min(4, count))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const width = Math.min(0.92, 0.36 + total * 0.12)
  let left = 0.5 - width / 2
  return weights.map((weight) => {
    const part = width * weight / total
    left += part
    return { x: left - part / 2, width: part }
  })
}

/** Each subagent followed by those it started, so that they are drawn side by side. */
export function besideTheirParents(agents: readonly LiveAgent[]): LiveAgent[] {
  const known = new Set(agents.map((agent) => agent.id))
  const ordered = new Set<LiveAgent>()
  const add = (agent: LiveAgent): void => {
    if (ordered.has(agent)) return
    ordered.add(agent)
    for (const other of agents) if (other.by === agent.id) add(other)
  }
  for (const agent of agents) if (agent.by === null || !known.has(agent.by)) add(agent)
  return [...ordered]
}
