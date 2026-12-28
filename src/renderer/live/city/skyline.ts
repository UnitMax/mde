import type { LiveCallKind } from '@shared/live'
import { besideTheirParents, shareStage } from '../layout'
import type { LiveActor, LiveActorState, LiveAgent, LiveCaption, LiveEvent, LivePoint } from '../scene'
import { GROUND_BELOW, VIEW_HEIGHT } from './camera'

/*
 * The city without its drawing: which towers stand where, how high they are, and what is lit in them. Places are in the
 * city's own units, of which the stage is always 100 high: x from the middle, y up from the street. Towers have their
 * fronts in one plane, which the camera keeps still on the stage, so what is worked out here can never overlap there.
 */

/** The most subagents that get a tower; the calls of any more are made in their thread's. */
export const MAX_SIDE_TOWERS = 12
export const FLOOR = 1.6
const FIRST_FLOORS = 22
const FIRST_SIDE_FLOORS = 11
/** Up to this many calls a tower grows a floor with each one that is done; after it, ever more slowly. */
const FULL_CALLS = 26
/** The floors of the lobby, and the height of what stands on the roof. */
export const LOBBY_FLOORS = 2.2
export const CROWN = 3.6
/** Of the stage, in pixels: the window's own row, a thread's name with all its lines, a sign, and the least width of a subagent's tower. */
const TOP_PIXELS = 46
export const NAME_PIXELS = 80
export const SIGN_PIXELS = 20
const MIN_SIDE_PIXELS = 84
const READ_SECONDS = 2.6
const FAILED_SECONDS = 6
const FADE_SECONDS = 1.2
export const PULSE_SECONDS = 1.6
/** How long the fireworks for a finished thread go on. */
export const FIREWORK_SECONDS = 6

export interface Tower {
  id: string
  actorId: string
  /** The subagent it belongs to; null for a thread's own tower. */
  agent: LiveAgent | null
  x: number
  toX: number
  width: number
  toWidth: number
  /** The room for its name, in units. */
  room: number
  /** How many floors stand, and how many there will be. */
  floors: number
  toFloors: number
  state: LiveActorState
  /** When it came into this state. */
  since: number
  done: number
  failed: number
  leaving: boolean
  /** How much of its everyday light is on, and how much of the gold of a finished thread, from 0 to 1. */
  light: number
  gold: number
  seed: number
  /** Which of the neon colors is its. */
  color: number
}

/** A stretch of a tower that is equally wide all the way up, in floors. */
export interface Tier {
  width: number
  from: number
  to: number
}

/** A floor that is lit because a call is made there, with a sign under it that names the call. */
export interface Room {
  id: string
  towerId: string
  /** The height of its floor in units, and where that should be. */
  y: number
  toY: number
  width: number
  kind: LiveCallKind
  text: string
  start: number
  /** When its call ended; null while it runs. */
  ended: number | null
  ok: boolean
  until: number
  seed: number
}

/** Light that runs over the bridge to a subagent as it begins, and back as it is done. */
export interface Pulse {
  towerId: string
  start: number
  back: boolean
  ok: boolean
}

type Random = () => number

interface Place {
  x: number
  width: number
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))
const sideId = (actorId: string, agentId: string): string => `${actorId}\nagent:${agentId}`

/** How many floors a tower has after this many calls. */
export function floorsFor(first: number, calls: number): number {
  return first + (calls <= FULL_CALLS ? calls : FULL_CALLS + 9 * Math.log2(calls / FULL_CALLS))
}

/** Where a tower gets narrower: always at the same floors, so that nothing in it has to move when it grows. */
export function tiersOf({ seed, agent, width, floors }: Pick<Tower, 'seed' | 'agent' | 'width' | 'floors'>): Tier[] {
  const steps = agent ? [[1, Infinity]] : [[[1, Infinity]], [[1, 27], [0.82, Infinity]], [[1, 25], [0.87, 37], [0.72, Infinity]]][seed % 3]!
  const tiers: Tier[] = []
  let from = 0
  for (const [share, to] of steps as Array<[number, number]>) {
    if (floors <= from) break
    tiers.push({ width: width * share, from, to: Math.min(to, floors) })
    from = to
  }
  return tiers
}

/**
 * The places of a thread's towers in its part of the street: its own in the middle, those of its subagents to its right
 * and left, counted outwards.
 */
export function placeTowers(center: number, width: number, right: number, left: number, least = 0): { main: Place; right: Place[]; left: Place[]; gap: number } {
  // Both sides get the room of the fuller one, so that the thread's tower stays in the middle under its name.
  const sides = Math.max(right, left)
  const unit = Math.min(19, width * 0.88 / (1 + 2 * sides * 0.86))
  const gap = unit * 0.2
  const side = Math.max(least, unit * 0.66)
  const main = { x: center, width: unit }
  const row = (count: number, direction: number): Place[] => Array.from({ length: count }, (_, place) =>
    ({ x: center + direction * (unit / 2 + gap + side / 2 + place * (side + gap)), width: side }))
  return { main, right: row(right, 1), left: row(left, -1), gap }
}

export class Skyline {
  readonly towers = new Map<string, Tower>()
  rooms: Room[] = []
  pulses: Pulse[] = []
  /** The height of a floor: less once a tower would not fit any more. */
  unit = FLOOR
  /** 1 while anyone works, 0 in a sleeping city. */
  awake = 0
  /** How much is done, from 0 to 1; it fills the street. */
  bustle = 0
  now = 0
  /** Pixels of the stage for a unit. */
  scale = 8
  private width = 160
  private recent: number[] = []
  private notes = 0
  private made = 0
  private actors: readonly LiveActor[] = []
  /** Which side of its thread's tower a subagent and all it started are on: 1 is right. It never changes, so no tower crosses another. */
  private readonly sides = new Map<string, 1 | -1>()

  constructor(private readonly random: Random = Math.random, private readonly calm = false) {}

  resize(width: number, height: number): void {
    this.scale = height / VIEW_HEIGHT
    this.width = width / this.scale
    this.cast(this.actors)
    this.unit = this.unitFor()
    // The street is another one now, so nobody needs to see the towers walk to their places.
    for (const tower of this.towers.values()) Object.assign(tower, { x: tower.toX, width: tower.toWidth })
  }

  cast(actors: readonly LiveActor[]): void {
    this.actors = actors
    const parts = shareStage(actors.map((actor) => actor.agents.length))
    const present = new Set<string>()
    const least = MIN_SIDE_PIXELS / this.scale
    let count = 0
    actors.forEach((actor, index) => {
      const part = { x: (parts[index]!.x - 0.5) * this.width, width: parts[index]!.width * this.width }
      let agents = besideTheirParents(actor.agents).slice(0, MAX_SIDE_TOWERS - count)
      let rows = this.rows(actor, agents)
      let places = placeTowers(part.x, part.width, rows.right.length, rows.left.length, least)
      // Only as many as leave the towers wide enough and stay in their thread's part of the street.
      const fits = (): boolean => [...places.right, ...places.left].every((place) =>
        Math.abs(place.x - part.x) + place.width / 2 <= part.width / 2) && places.main.width * this.scale >= Math.min(84, part.width * 0.8 * this.scale)
      while (agents.length > 0 && !fits()) {
        agents = agents.slice(0, -1)
        rows = this.rows(actor, agents)
        places = placeTowers(part.x, part.width, rows.right.length, rows.left.length, least)
      }
      count += agents.length
      present.add(actor.id)
      this.stand(actor.id, actor, null, places.main, part.width)
      for (const side of ['right', 'left'] as const) {
        rows[side].forEach((agent, place) => {
          const id = sideId(actor.id, agent.id)
          present.add(id)
          this.stand(id, actor, agent, places[side][place]!, places[side][place]!.width + places.gap * 0.8)
        })
      }
    })
    for (const tower of this.towers.values()) if (!present.has(tower.id) && !tower.leaving) Object.assign(tower, { leaving: true, since: this.now })
    this.measure()
  }

  event(event: LiveEvent): void {
    const main = this.towers.get(event.actorId)
    if (!main) return
    const side = (agentId: string | null): Tower | undefined => agentId === null ? undefined : this.towers.get(sideId(main.id, agentId))
    if (event.type === 'call') {
      this.recent.push(this.now)
      this.light(side(event.call.agentId) ?? main, { id: `${main.id}\n${event.call.id}`, kind: event.call.kind, text: event.call.label })
    } else if (event.type === 'call-ended') {
      // What a subagent does is done for its thread, so both grow.
      for (const tower of [main, side(event.call.agentId)]) if (tower) tower[event.ok ? 'done' : 'failed'] += 1
      const room = this.rooms.find((item) => item.id === `${main.id}\n${event.call.id}`)
      if (room && room.ended === null) this.close(room, event.ok)
    } else if (event.type === 'agent' || event.type === 'agent-ended') {
      const tower = side(event.agent.id)
      if (!tower) return
      const back = event.type === 'agent-ended'
      const ok = event.type === 'agent' || event.ok
      this.pulses.push({ towerId: tower.id, start: this.now, back, ok })
      if (!ok) tower.state = 'failed'
    } else if (event.from === 'waiting' && event.to === 'working') {
      const room = this.light(main, { id: `${main.id}\nnote:${++this.notes}`, kind: 'other', text: 'Answered' })
      if (room) this.close(room, true)
    }
    this.measure()
  }

  step(time: number, dt: number): void {
    this.now = time
    // Without movement everything is at once where it would have gone.
    const ease = (rate: number): number => this.calm ? 1 : 1 - Math.exp(-dt * rate)
    this.unit += (this.unitFor() - this.unit) * ease(1.2)
    for (const tower of this.towers.values()) {
      tower.x += (tower.toX - tower.x) * ease(1.4)
      tower.width += (tower.toWidth - tower.width) * ease(1.4)
      // The light first runs back to the thread; then the tower goes.
      const to = tower.leaving ? time - tower.since > (tower.agent && !this.calm ? 1 : 0) ? 0 : tower.floors : tower.toFloors
      tower.floors += (to - tower.floors) * ease(tower.leaving ? 1.6 : 1.3)
      const dark = tower.leaving || tower.state === 'failed'
      tower.light += ((dark ? 0 : 1) - tower.light) * ease(dark ? 3 : 1.2)
      tower.gold += ((tower.state === 'done' && !tower.leaving ? 1 : 0) - tower.gold) * ease(1.1)
      if (tower.leaving && tower.floors < 0.3) {
        this.towers.delete(tower.id)
        this.sides.delete(tower.id)
      }
    }
    this.rooms = this.rooms.filter((room) => this.towers.has(room.towerId) && (room.ended === null || time < room.until + FADE_SECONDS))
    for (const tower of this.towers.values()) this.settle(tower)
    for (const room of this.rooms) room.y += (room.toY - room.y) * ease(5)
    this.pulses = this.pulses.filter((pulse) => time - pulse.start < PULSE_SECONDS)
    this.recent = this.recent.filter((at) => time - at < 12)
    const busy = this.actors.some((actor) => actor.state === 'working' || actor.state === 'waiting')
    this.awake += ((busy ? 1 : 0) - this.awake) * ease(0.5)
    this.bustle += (Math.min(1, this.recent.length / 10) - this.bustle) * ease(0.4)
  }

  height(tower: Tower): number {
    return tower.floors * this.unit
  }

  /** The height of a sign in units. */
  get sign(): number {
    return SIGN_PIXELS / this.scale
  }

  /** The tower a subagent's bridge leads to: that of whoever started it. */
  parent(tower: Tower): Tower | undefined {
    if (!tower.agent) return undefined
    return (tower.agent.by === null ? undefined : this.towers.get(sideId(tower.actorId, tower.agent.by))) ?? this.towers.get(tower.actorId)
  }

  /** How strongly a room is lit, from 0 to 1. */
  glow(room: Room): number {
    const age = this.now - room.start
    const on = this.calm ? 1 : clamp(age / 0.22, 0, 1)
    if (room.ended === null) return on
    if (!room.ok) return Math.max(0, 1 - (this.now - room.ended) / 1.4)
    return on * clamp((room.until + FADE_SECONDS - this.now) / (room.until + FADE_SECONDS - room.ended), 0, 1)
  }

  /** How much of a room's sign can be seen, from 0 to 1. */
  shown(room: Room): number {
    const comes = this.calm ? 1 : clamp((this.now - room.start) / 0.2, 0, 1)
    return comes * (room.ended === null ? 1 : clamp((room.until + FADE_SECONDS - this.now) / FADE_SECONDS, 0, 1))
  }

  /** Whether a tower has a sign over its door that says what was done. */
  counted(tower: Tower): boolean {
    return !tower.agent && tower.done + tower.failed > 0 && tower.floors > LOBBY_FLOORS + 3
  }

  names(): Map<string, LivePoint & { above: boolean; width: number }> {
    const names = new Map<string, LivePoint & { above: boolean; width: number }>()
    for (const tower of this.towers.values()) {
      if (!tower.agent && !tower.leaving) names.set(tower.id, { ...this.pixel(tower.x, this.height(tower) + CROWN), above: true, width: tower.room * this.scale - 6 })
    }
    return names
  }

  captions(): LiveCaption[] {
    const captions: LiveCaption[] = []
    // The words of a sign, whose upper edge is at this height.
    const sign = (caption: Omit<LiveCaption, 'x' | 'y' | 'width'>, x: number, top: number, width: number): void => {
      captions.push({ ...caption, ...this.pixel(x, top, 1.5), width: width * this.scale - 8 })
    }
    for (const tower of this.towers.values()) {
      if (tower.agent) {
        sign({ id: tower.id, text: tower.agent.name, name: true, opacity: clamp(tower.floors / 3 - 0.3, 0, 1), tone: tower.state === 'failed' ? 'failed' : 'plain' },
          tower.x, this.height(tower) + this.sign + 0.5, tower.room)
      } else if (this.counted(tower) && !tower.leaving) {
        sign({ id: `${tower.id}\ncount`, text: `${tower.done} done${tower.failed > 0 ? `, ${tower.failed} failed` : ''}`, name: true, opacity: 0.92, tone: 'plain' },
          tower.x, LOBBY_FLOORS * this.unit + this.sign, tower.width)
      }
    }
    for (const room of this.rooms) {
      const tower = this.towers.get(room.towerId)
      if (tower && this.built(tower, room)) sign({ id: room.id, text: room.text, opacity: this.shown(room), tone: room.ok ? 'plain' : 'failed' }, tower.x, room.y, room.width)
    }
    return captions
  }

  /** Whether the floor of a room stands yet. */
  built(tower: Tower, room: Room): boolean {
    return room.y + this.unit <= this.height(tower) + 0.01
  }

  /** Where a point of the towers' fronts is on the stage. */
  private pixel(x: number, y: number, down = 0): LivePoint {
    return { x: (x + this.width / 2) * this.scale, y: (VIEW_HEIGHT - GROUND_BELOW - y) * this.scale + down }
  }

  /** The subagents on either side of a thread's tower. Each new one goes where fewer are, unless it was started by one that is there. */
  private rows(actor: LiveActor, agents: readonly LiveAgent[]): { right: LiveAgent[]; left: LiveAgent[] } {
    const rows: { right: LiveAgent[]; left: LiveAgent[] } = { right: [], left: [] }
    const count = (side: 1 | -1): number => actor.agents.filter((agent) => this.sides.get(sideId(actor.id, agent.id)) === side).length
    for (const agent of agents) {
      const id = sideId(actor.id, agent.id)
      const side = this.sides.get(id) ?? (agent.by === null ? undefined : this.sides.get(sideId(actor.id, agent.by))) ?? (count(1) <= count(-1) ? 1 : -1)
      this.sides.set(id, side)
      rows[side === 1 ? 'right' : 'left'].push(agent)
    }
    return rows
  }

  private stand(id: string, actor: LiveActor, agent: LiveAgent | null, place: Place, room: number): void {
    const tower = this.towers.get(id)
    const state = agent ? 'working' : actor.state
    if (!tower) {
      this.towers.set(id, {
        id, actorId: actor.id, agent, x: place.x, toX: place.x, width: place.width, toWidth: place.width, room, floors: 0, toFloors: 0,
        state, since: this.now, done: 0, failed: 0, leaving: false, light: 0, gold: 0, seed: Math.floor(this.random() * 1e6),
        color: agent ? this.towers.get(actor.id)?.color ?? 0 : this.made++,
      })
      return
    }
    Object.assign(tower, { toX: place.x, toWidth: place.width, room })
    if (tower.state !== state || tower.leaving) Object.assign(tower, { state, leaving: false, since: this.now })
  }

  /** Works out how high each tower will be. A subagent's stays lower than its thread's, whose name is above. */
  private measure(): void {
    for (const tower of this.towers.values()) if (!tower.agent) tower.toFloors = floorsFor(FIRST_FLOORS, tower.done)
    for (const tower of this.towers.values()) {
      if (tower.agent) tower.toFloors = Math.min(floorsFor(FIRST_SIDE_FLOORS, tower.done), (this.towers.get(tower.actorId)?.toFloors ?? Infinity) * 0.62)
    }
  }

  private unitFor(): number {
    const highest = Math.max(FIRST_FLOORS, ...[...this.towers.values()].filter((tower) => !tower.leaving).map((tower) => tower.toFloors))
    const free = VIEW_HEIGHT - GROUND_BELOW - CROWN - (TOP_PIXELS + NAME_PIXELS) / this.scale
    return Math.min(FLOOR, Math.max(12, free) / highest)
  }

  /** The lowest a room can be in a tower, and the height it takes with its sign. */
  private lowest(tower: Tower): number {
    return LOBBY_FLOORS * this.unitFor() + this.sign * (tower.agent ? 1.1 : 2.2)
  }

  private pitch(): number {
    return this.unitFor() + this.sign + 4 / this.scale
  }

  private light(tower: Tower, { id, kind, text }: Pick<Room, 'id' | 'kind' | 'text'>): Room | null {
    const place = this.freeFloor(tower)
    if (!place) return null
    if (place.instead) this.rooms = this.rooms.filter((other) => other !== place.instead)
    const room: Room = {
      id, kind, text, towerId: tower.id, y: place.y, toY: place.y, width: place.width,
      start: this.now, ended: null, ok: true, until: Infinity, seed: Math.floor(this.random() * 1e6),
    }
    this.rooms.push(room)
    return room
  }

  private close(room: Room, ok: boolean): void {
    Object.assign(room, { ok, ended: this.now, until: Math.max(room.start + READ_SECONDS, this.now + (ok ? 0.7 : FAILED_SECONDS)) })
  }

  /** Where a room of a tower may be: whole floors, with the sign under them, that lie in one tier. */
  private floors(tower: Tower): Array<{ y: number; width: number }> {
    const unit = this.unitFor()
    const places: Array<{ y: number; width: number }> = []
    const floors = tower.toFloors
    for (const tier of tiersOf({ ...tower, width: tower.toWidth, floors })) {
      for (let floor = Math.ceil(tier.from); floor + 1 <= tier.to - 0.3; floor += 1) {
        const y = floor * unit
        if (y - this.sign >= Math.max(tier.from * unit, this.lowest(tower) - this.sign)) places.push({ y, width: tier.width })
      }
    }
    return places
  }

  /** The free floor farthest from the lit ones; when none is left, that of the call that ended or else began first. */
  private freeFloor(tower: Tower): { y: number; width: number; instead?: Room } | null {
    const lit = this.rooms.filter((room) => room.towerId === tower.id)
    const pitch = this.pitch()
    const places = this.floors(tower)
    let best: { y: number; width: number } | null = null
    let farthest = 0
    for (const place of places) {
      const away = Math.min(30, ...lit.map((room) => Math.abs(room.toY - place.y)))
      const score = away + this.random() * 3
      if (away >= pitch && score > farthest) [best, farthest] = [place, score]
    }
    if (best) return best
    // The gaps are too small, but closer together there may be room for one more.
    const packed: typeof places = []
    for (const place of places) if (place.y >= (packed[packed.length - 1]?.y ?? -Infinity) + pitch - 1e-6) packed.push(place)
    if (packed.length > lit.length) {
      lit.sort((a, b) => a.toY - b.toY).forEach((room, index) => { room.toY = packed[index]!.y })
      return packed[lit.length]!
    }
    const instead = [...lit].sort((a, b) => (a.ended ?? Infinity) - (b.ended ?? Infinity) || a.start - b.start)[0]
    return instead ? { y: instead.toY, width: instead.width, instead } : places[0] ?? null
  }

  /**
   * Keeps the rooms of a tower on its floors and apart when these get lower: a sign keeps its height, so that it can be
   * read, and takes more of them then.
   */
  private settle(tower: Tower): void {
    const rooms = this.rooms.filter((room) => room.towerId === tower.id).sort((a, b) => a.toY - b.toY)
    if (rooms.length === 0) return
    const places = this.floors(tower)
    const pitch = this.pitch()
    let floor = -Infinity
    for (const room of rooms) {
      const place = places.filter((item) => item.y >= floor + pitch - 1e-6).sort((a, b) => Math.abs(a.y - room.toY) - Math.abs(b.y - room.toY))[0]
      if (!place) {
        // There is no room left for it; what runs goes on without a floor of its own.
        this.rooms = this.rooms.filter((other) => other !== room)
        continue
      }
      room.toY = floor = place.y
      room.width = place.width * tower.width / tower.toWidth
    }
  }
}
