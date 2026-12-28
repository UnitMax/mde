import type { LiveCallKind } from '@shared/live'
import type { LiveActor, LiveActorState, LiveAgent, LiveCaption, LiveEvent, LivePoint } from '../scene'
import { jaggedPath, makeBolt, type Bolt, type Random } from './bolt'

/*
 * The storm without its drawing: which clouds there are, where lightning strikes and what glows on the water. Places
 * are shares of the stage, from its top left corner; only bolts and captions are in pixels. Times are seconds.
 */

/** Where the sea begins, and where the clouds hang and let go of their lightning. */
export const HORIZON = 0.69
export const CLOUD_Y = 0.2
const ORIGIN_Y = 0.27
export const NAME_Y = 0.115
/** A subagent's small cloud: the height of the upper row, how much lower the other row is, and from its middle to its edges. */
const HELPER_Y = 0.385
const HELPER_ROW = 0.085
const HELPER_HALF = 0.036
/** The room a small cloud needs for its name, in pixels. */
const HELPER_WIDTH = 140
/** The most small clouds there are; the calls of any more come from their thread's cloud. */
export const MAX_HELPERS = 12
/** How long an arc between two clouds lasts. */
export const ARC_SECONDS = 0.9
/** The nearest and farthest a bolt lands on the water, from the horizon (0) to the front (1). */
const NEAR = 0.62
const FAR = 0.1

export type Rgb = readonly [number, number, number]
export const ICE: Rgb = [138, 176, 255]
export const VIOLET: Rgb = [176, 150, 255]
export const RED: Rgb = [255, 92, 74]
export const AMBER: Rgb = [255, 176, 72]
export const DAWN: Rgb = [120, 214, 190]

/** How strong a bolt each kind of call makes: a glance at a file is a spark, a command is a crack. */
const POWER: Record<LiveCallKind, number> = { read: 0.42, search: 0.42, web: 0.7, other: 0.6, edit: 0.85, run: 1 }

/** The most full flashes in a second. More than three can harm people with photosensitive epilepsy. */
export const FLASHES_PER_SECOND = 2
/** The light of a bolt past that. */
const DIM_FLASH = 0.08
/** Bolts that come at once follow each other by this much. */
const STAGGER = 0.075
/** How long a caption can be read at least, and a failure. */
const READ_SECONDS = 2.4
const FAILED_SECONDS = 5
const FADE_SECONDS = 1
const MAX_LANDINGS = 28
const MAX_CAPTIONS = 14

export interface Cloud {
  id: string
  x: number
  toX: number
  /** How much of the cloud is there, 0 to about 1.4. */
  mass: number
  toMass: number
  state: LiveActorState
  /** When it came into this state. */
  since: number
  /** Where the bolt that waits to be answered reaches for. */
  reach: LivePoint
  leaving: boolean
}

/** The small cloud of a subagent, tied to the cloud of whoever started it. */
export interface Helper {
  id: string
  cloudId: string
  agent: LiveAgent
  x: number
  toX: number
  y: number
  toY: number
  mass: number
  toMass: number
  since: number
  leaving: boolean
  failed: boolean
}

/** Light that runs between a subagent's cloud and the one it hangs from: down as it begins, back up with its answer. */
export interface Arc {
  start: number
  helper: Helper
  up: boolean
  /** Its shape from (0, 0) to (1, 0), laid between the clouds wherever they have drifted to. */
  shape: LivePoint[]
  color: Rgb
}

export interface Strike {
  start: number
  bolt: Bolt
  color: Rgb
  power: number
  /** The height of the cloud it lights. */
  glowY: number
  /** How much it lights the clouds: less when too many come at once. */
  light: number
  origin: LivePoint
  /** Where it lands, in pixels. */
  foot: LivePoint
  sparks: Array<{ angle: number; speed: number }>
}

/** A place on the water a bolt hit: it glows as long as the call runs, with the call's name under it. */
export interface Landing {
  id: string
  cloudId: string
  x: number
  /** From the horizon (0) to the front (1). */
  depth: number
  text: string
  color: Rgb
  tone: LiveCaption['tone']
  power: number
  start: number
  /** When its call ended; null while it runs. */
  ended: number | null
  /** When it is gone. */
  until: number
}

export interface Light {
  x: number
  y: number
  strength: number
  /** How quickly it fades with distance; a higher number is a smaller light. */
  falloff: number
  color: Rgb
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/** A bolt's light `age` seconds after it struck: at once, then dying away, without a second flash. */
export function flash(age: number): number {
  return age < 0 ? 0 : age < 0.04 ? age / 0.04 : Math.exp(-(age - 0.04) * 4.6)
}

/** How bright the bolt itself is, which flickers. */
export function boltGlow(age: number): number {
  if (age < 0) return 0
  if (age < 0.05) return 1
  if (age < 0.1) return 1 - ((age - 0.05) / 0.05) * 0.5
  if (age < 0.14) return 0.5 + ((age - 0.1) / 0.04) * 0.45
  return 0.95 * Math.exp(-(age - 0.14) * 6)
}

/**
 * Spreads clouds over the sky so that a few stay near the middle and many fill the width. A thread with subagents gets a
 * wider part of it. Gives the middle of each part and its width.
 */
export function shareSky(agents: readonly number[]): Array<{ x: number; width: number }> {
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

const helperId = (actorId: string, agentId: string): string => `${actorId}\nagent:${agentId}`

/** Each subagent followed by those it started, so that their clouds hang side by side. */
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

/** Where on the screen a depth on the water is. */
export const waterY = (depth: number): number => HORIZON + (1 - HORIZON) * depth

export class Weather {
  readonly clouds = new Map<string, Cloud>()
  readonly helpers = new Map<string, Helper>()
  arcs: Arc[] = []
  strikes: Strike[] = []
  landings: Landing[] = []
  /** How overcast it is: 0 is a clear night. */
  cover = 0
  /** How hard it rains, from how much the agents do. */
  rain = 0
  private width = 1
  private height = 1
  private now = 0
  private lastStart = -1
  private flashes: number[] = []
  private recent: number[] = []
  private cues = 0

  constructor(private readonly random: Random = Math.random, private readonly calm = false) {}

  resize(width: number, height: number): void {
    // What was struck keeps its shape; it is gone in a moment.
    this.width = width
    this.height = height
  }

  cast(actors: readonly LiveActor[]): void {
    const parts = shareSky(actors.map((actor) => actor.agents.length))
    actors.forEach((actor, index) => {
      const toX = parts[index]!.x
      const agents = actor.agents.length
      const toMass = actor.state === 'done' ? 0 : actor.state === 'failed' ? 0.6 : 1 + 0.18 * Math.min(2, agents)
      const cloud = this.clouds.get(actor.id)
      if (cloud) {
        Object.assign(cloud, { toX, toMass, leaving: false })
        if (cloud.state !== actor.state) Object.assign(cloud, { state: actor.state, since: this.now })
      } else {
        this.clouds.set(actor.id, {
          id: actor.id, x: toX, toX, mass: 0, toMass, state: actor.state, since: this.now,
          reach: { x: this.between(-0.012, 0.012), y: this.between(0.5, 0.56) }, leaving: false,
        })
      }
    })
    const present = new Set(actors.map((actor) => actor.id))
    for (const cloud of this.clouds.values()) if (!present.has(cloud.id)) Object.assign(cloud, { leaving: true, toMass: 0 })

    const shown = new Set<string>()
    actors.forEach((actor, index) => {
      const { x, width } = parts[index]!
      // Two rows, one between the other, so that names have twice the room.
      const room = 2 * Math.max(1, Math.floor(width * this.width / HELPER_WIDTH))
      const agents = besideTheirParents(actor.agents).slice(0, Math.min(room, MAX_HELPERS - shown.size))
      agents.forEach((agent, place) => {
        const id = helperId(actor.id, agent.id)
        shown.add(id)
        // One alone hangs aside, out of the way of its thread's own lightning.
        const toX = agents.length === 1 ? x + width * 0.27 : x + ((place + 0.5) / agents.length - 0.5) * width
        const toY = HELPER_Y + (place % 2) * HELPER_ROW
        const helper = this.helpers.get(id)
        if (helper) Object.assign(helper, { toX, toY, toMass: 1, leaving: false })
        else this.helpers.set(id, { id, cloudId: actor.id, agent, x: toX, toX, y: toY - 0.05, toY, mass: 0, toMass: 1, since: this.now, leaving: false, failed: false })
      })
    })
    for (const helper of this.helpers.values()) if (!shown.has(helper.id)) Object.assign(helper, { leaving: true, toMass: 0 })
  }

  event(event: LiveEvent): void {
    const cloud = this.clouds.get(event.actorId)
    if (!cloud) return
    if (event.type === 'call') {
      const { call } = event
      this.recent.push(this.now)
      const color = call.kind === 'edit' ? VIOLET : ICE
      const helper = call.agentId === null ? undefined : this.helpers.get(helperId(cloud.id, call.agentId))
      this.strike(helper ?? cloud, { id: `${cloud.id}\n${call.id}`, text: call.label, color, tone: 'plain', power: POWER[call.kind] * (helper ? 0.8 : 1) })
    } else if (event.type === 'call-ended') {
      const landing = this.landings.find((item) => item.id === `${cloud.id}\n${event.call.id}`)
      if (!landing || landing.ended !== null) return
      landing.ended = Math.max(this.now, landing.start)
      landing.until = Math.max(landing.start + READ_SECONDS, landing.ended + 0.7)
      if (event.ok) return
      Object.assign(landing, { color: RED, tone: 'failed', until: landing.ended + FAILED_SECONDS })
      // The same place is hit again, in red.
      this.bolt((event.call.agentId !== null && this.helpers.get(helperId(cloud.id, event.call.agentId))) || cloud, landing, 0.9)
    } else if (event.type === 'agent' || event.type === 'agent-ended') {
      const helper = this.helpers.get(helperId(cloud.id, event.agent.id))
      if (!helper) return
      const ends = event.type === 'agent-ended'
      helper.since = this.now
      helper.failed = ends && !event.ok
      if (this.calm) return
      const color = helper.failed ? RED : ends ? DAWN : VIOLET
      this.arcs.push({ start: this.now, helper, up: ends, shape: jaggedPath(this.random, { x: 0, y: 0 }, { x: 1, y: 0 }, 6, 0.2), color })
    } else {
      if (event.from === 'waiting' && event.to === 'working') this.cue(cloud, 'Answered', AMBER, 'waiting')
      if (event.to === 'failed') this.cue(cloud, 'Failed', RED, 'failed')
    }
  }

  step(time: number, dt: number): void {
    this.now = time
    // Without movement everything is at once where it would have gone.
    const ease = (rate: number): number => this.calm ? 1 : 1 - Math.exp(-dt * rate)
    for (const cloud of this.clouds.values()) {
      cloud.x += (cloud.toX - cloud.x) * ease(1.1)
      cloud.mass += (cloud.toMass - cloud.mass) * ease(cloud.toMass > cloud.mass ? 1.1 : 0.55)
      if (cloud.leaving && cloud.mass < 0.02) this.clouds.delete(cloud.id)
    }
    for (const helper of this.helpers.values()) {
      helper.x += (helper.toX - helper.x) * ease(1.3)
      helper.y += (helper.toY - helper.y) * ease(1.3)
      helper.mass += (helper.toMass - helper.mass) * ease(helper.leaving ? 0.9 : 2)
      if (helper.leaving && helper.mass < 0.03) this.helpers.delete(helper.id)
    }
    this.arcs = this.arcs.filter((arc) => time - arc.start < ARC_SECONDS)
    this.strikes = this.strikes.filter((strike) => time - strike.start < 1.6)
    this.landings = this.landings.filter((landing) => landing.ended === null || time < landing.until + FADE_SECONDS)
    this.recent = this.recent.filter((at) => time - at < 12)
    const busy = [...this.clouds.values()].some((cloud) => cloud.toMass > 0)
    this.cover += ((busy ? 1 : 0) - this.cover) * ease(0.45)
    this.rain += (Math.min(1, this.recent.length / 10) * this.cover - this.rain) * ease(0.35)
  }

  /** What lights the clouds and the sea, the strongest first. */
  lights(limit: number): Light[] {
    const lights: Light[] = []
    for (const strike of this.strikes) {
      const strength = flash(this.now - strike.start) * strike.light * strike.power * 1.3
      lights.push({ x: strike.origin.x, y: strike.glowY, strength, falloff: 13 - 5 * strike.power + (strike.glowY > CLOUD_Y ? 9 : 0), color: strike.color })
    }
    for (const cloud of this.clouds.values()) {
      const age = this.now - cloud.since
      const beat = this.calm ? 0 : Math.sin(this.now * 2.3 + cloud.toX * 20)
      if (cloud.state === 'waiting') lights.push({ x: cloud.x, y: CLOUD_Y, strength: (0.5 + 0.14 * beat) * cloud.mass, falloff: 13, color: AMBER })
      else if (cloud.state === 'failed') lights.push({ x: cloud.x, y: CLOUD_Y + 0.03, strength: 0.4 + 0.08 * beat, falloff: 22, color: RED })
      else if (cloud.state === 'done') lights.push({ x: cloud.x, y: CLOUD_Y, strength: this.calm ? 0 : 0.75 * Math.sin(Math.PI * Math.sqrt(clamp(age / 4, 0, 1))), falloff: 8, color: DAWN })
      else {
        // A working cloud murmurs, slowly and faintly.
        const murmur = this.calm ? 0.14 : 0.13 + 0.09 * Math.sin(this.now * 1.5 + cloud.toX * 31) * Math.sin(this.now * 0.63 + cloud.toX * 13)
        lights.push({ x: cloud.x + (this.calm ? 0 : 0.035 * Math.sin(this.now * 0.5 + cloud.toX * 40)), y: CLOUD_Y, strength: murmur * cloud.mass, falloff: 22, color: ICE })
      }
    }
    for (const helper of this.helpers.values()) {
      const beat = this.calm ? 0 : Math.sin(this.now * 1.9 + helper.toX * 50)
      const news = this.calm ? 0 : 0.6 * flash(this.now - helper.since)
      const color = helper.leaving ? helper.failed ? RED : DAWN : VIOLET
      lights.push({ x: helper.x, y: helper.y, strength: (0.15 + 0.04 * beat + news) * helper.mass, falloff: 70, color })
    }
    return lights.filter((light) => light.strength > 0.004).sort((a, b) => b.strength - a.strength).slice(0, limit)
  }

  /** How bright a landing glows. */
  glow(landing: Landing): number {
    const age = this.now - landing.start
    if (age < 0) return 0
    if (landing.ended === null) return 0.62 + (this.calm ? 0 : 0.14 * Math.sin(age * 3.2) + 0.5 * Math.exp(-age * 4))
    const left = clamp((landing.until + FADE_SECONDS - this.now) / (landing.until + FADE_SECONDS - landing.ended), 0, 1)
    return 0.62 * left ** 1.6
  }

  /** The names of the subagents and of the calls, the newest calls on top when there are many. */
  captions(): LiveCaption[] {
    const names = [...this.helpers.values()].map((helper): LiveCaption => ({
      id: helper.id,
      text: helper.agent.name,
      x: clamp(helper.x * this.width, 80, Math.max(80, this.width - 80)),
      // In the middle of its cloud.
      y: helper.y * this.height - 9,
      opacity: clamp(helper.mass * 1.6 - 0.2, 0, 1),
      tone: helper.failed ? 'failed' : 'plain',
      name: true,
    }))
    const calls = this.landings
      .filter((landing) => this.now >= landing.start)
      .slice(-MAX_CAPTIONS)
      .map((landing) => ({
        id: landing.id,
        text: landing.text,
        x: clamp(landing.x * this.width, 70, Math.max(70, this.width - 70)),
        y: waterY(landing.depth) * this.height + 9,
        opacity: clamp((this.now - landing.start) / 0.15 + (this.calm ? 1 : 0), 0, 1) * (landing.ended === null ? 1 : clamp((landing.until + FADE_SECONDS - this.now) / FADE_SECONDS, 0, 1)),
        tone: landing.tone,
      }))
    return [...names, ...calls]
  }

  /** The two ends of what ties a subagent's cloud to the one it came from, in pixels. */
  tie(helper: Helper): { from: LivePoint; to: LivePoint } {
    const parent = helper.agent.by === null ? undefined : this.helpers.get(helperId(helper.cloudId, helper.agent.by))
    const from = parent && parent !== helper ? { x: parent.x, y: parent.y + HELPER_HALF * 0.6 } : { x: this.clouds.get(helper.cloudId)?.x ?? helper.x, y: ORIGIN_Y - 0.01 }
    return {
      from: { x: from.x * this.width, y: from.y * this.height },
      to: { x: helper.x * this.width, y: (helper.y - HELPER_HALF * 0.6) * this.height },
    }
  }

  /** Where a cloud's lightning leaves it, in pixels. */
  origin(cloud: Cloud): LivePoint {
    return { x: cloud.x * this.width, y: ORIGIN_Y * this.height }
  }

  /** A bolt for a change of the cloud itself rather than for a call. */
  private cue(cloud: Cloud, text: string, color: Rgb, tone: LiveCaption['tone']): void {
    const landing = this.strike(cloud, { id: `${cloud.id}\ncue:${++this.cues}`, text, color, tone, power: 1 })
    landing.ended = landing.start
    landing.until = landing.start + (tone === 'failed' ? FAILED_SECONDS : READ_SECONDS)
  }

  private strike(cloud: Cloud | Helper, { id, text, color, tone, power }: Pick<Landing, 'id' | 'text' | 'color' | 'tone' | 'power'>): Landing {
    const start = this.calm ? this.now : Math.max(this.now, this.lastStart + STAGGER)
    this.lastStart = start
    const landing: Landing = { id, cloudId: cloud.id, ...this.freePlace(cloud), text, color, tone, power, start, ended: null, until: Infinity }
    this.landings.push(landing)
    // Beyond what the sea can hold, one that has ended goes first, and otherwise the oldest.
    if (this.landings.length > MAX_LANDINGS) this.landings.splice(Math.max(0, this.landings.findIndex((item) => item.ended !== null)), 1)
    this.bolt(cloud, landing, power, start)
    return landing
  }

  private bolt(cloud: Cloud | Helper, landing: Landing, power: number, start = this.now): void {
    if (this.calm) return
    const small = 'agent' in cloud
    const origin = { x: cloud.x + this.between(-0.02, 0.02), y: small ? cloud.y + HELPER_HALF : ORIGIN_Y }
    const from = { x: origin.x * this.width, y: origin.y * this.height }
    const foot = { x: landing.x * this.width, y: waterY(landing.depth) * this.height }
    this.flashes = this.flashes.filter((at) => start - at < 1)
    const full = this.flashes.length < FLASHES_PER_SECOND
    if (full) this.flashes.push(start)
    this.strikes.push({
      start, color: landing.color, power, light: full ? 1 : DIM_FLASH, origin, foot, glowY: small ? cloud.y : CLOUD_Y,
      bolt: makeBolt(this.random, from, foot, Math.round(2 + power * 6)),
      sparks: Array.from({ length: Math.round(8 + power * 12) }, () => ({ angle: -Math.PI * this.random(), speed: this.between(40, 210) })),
    })
  }

  /** A place under the cloud that is as far as can be from the captions already there. */
  private freePlace(cloud: Cloud | Helper): { x: number; depth: number } {
    const reach = Math.min('agent' in cloud ? 0.09 : 0.17, 0.5 / Math.max(1, this.clouds.size) + 0.03)
    // In a low window the front of the sea is where the window's own words are.
    const near = clamp((1 - 80 / this.height - HORIZON) / (1 - HORIZON), FAR, NEAR)
    let best = { x: cloud.x, depth: FAR }
    let bestRoom = -1
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const place = { x: clamp(cloud.x + this.between(-reach, reach), 0.04, 0.96), depth: this.between(FAR, near) }
      const room = Math.min(3, ...this.landings.map((other) =>
        Math.hypot((other.x - place.x) * this.width / 150, (other.depth - place.depth) * (1 - HORIZON) * this.height / 24)))
      if (room > bestRoom) [best, bestRoom] = [place, room]
    }
    return best
  }

  private between(low: number, high: number): number {
    return low + (high - low) * this.random()
  }
}
