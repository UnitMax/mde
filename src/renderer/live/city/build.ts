import type { LiveCallKind } from '@shared/live'
import { CROWN, FIREWORK_SECONDS, LOBBY_FLOORS, PULSE_SECONDS, tiersOf, type Room, type Skyline, type Tower } from './skyline'

/*
 * What the city is built of, as lists for the graphics card: boxes, which are solid, and streaks, which are light. All
 * of it is worked out from the skyline and the time, so there is nothing to keep between two frames.
 */

/** What a box is made of; the numbers are those the shader knows. */
export const MATERIAL = { solid: 0, house: 1, tower: 2, tube: 3, room: 4, panel: 5, lobby: 6, sign: 7, screen: 8, carriage: 9 } as const
/** The numbers of a box: middle of its foot, size, material, seed, two of the material's own, color with strength, turn. */
export const BOX_NUMBERS = 15
/** The numbers of a streak: both ends, the width at each, color, strength at each, and how soft it is. */
export const STREAK_NUMBERS = 14

export type Rgb = readonly [number, number, number]
type Point = readonly [number, number, number]

/** A color as it is written for the screen, as the amounts of light the shaders reckon with. */
const light = (red: number, green: number, blue: number): Rgb => [(red / 255) ** 2.2, (green / 255) ** 2.2, (blue / 255) ** 2.2]

/** Each thread's neon, in the order they come. */
export const NEON: readonly Rgb[] = [light(30, 200, 255), light(255, 46, 150), light(255, 160, 40), light(110, 255, 110), light(150, 100, 255), light(255, 92, 64), light(40, 240, 190), light(240, 224, 80)]
const WHITE = light(235, 243, 255)
const WARM = light(255, 190, 110)
const GOLD = light(255, 190, 80)
const RED = light(255, 40, 34)
const AMBER = light(255, 170, 60)
const TEAL = light(60, 235, 215)
const DARK: Rgb = [0.012, 0.014, 0.022]
const STEEL: Rgb = [0.05, 0.055, 0.075]
/** What a floor is lit in for each kind of call, and the number the shader knows the kind by. */
const ROOMS: Record<LiveCallKind, { color: Rgb; kind: number }> = {
  read: { color: WARM, kind: 0 }, search: { color: WARM, kind: 1 }, edit: { color: light(130, 165, 255), kind: 2 },
  run: { color: WHITE, kind: 3 }, web: { color: TEAL, kind: 4 }, other: { color: light(200, 180, 255), kind: 5 },
}
/** How far back the towers reach from their fronts. */
export const DEPTH = 12
const SIDE_DEPTH = 9
/** Before the towers: the pavement ends, and the lanes with the way their cars go. */
const LANES = [[15.5, 1], [19.5, 1], [23.5, 1], [30, -1], [34, -1], [38, -1]] as const
const LAMP_STEP = 15
/** The viaduct behind the towers. */
const VIADUCT = { z: -20, y: 7.4 }

/** The same number from 0 to 1 for the same numbers. */
export function pick(a: number, b = 0, c = 0): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

/** A list of things of the same many numbers, kept from frame to frame so that nothing is thrown away. */
export class Numbers {
  data: Float32Array
  count = 0

  constructor(readonly per: number, room = 256) {
    this.data = new Float32Array(per * room)
  }

  clear(): this {
    this.count = 0
    return this
  }

  add(...numbers: number[]): void {
    if ((this.count + 1) * this.per > this.data.length) {
      const larger = new Float32Array(this.data.length * 2)
      larger.set(this.data)
      this.data = larger
    }
    this.data.set(numbers, this.count * this.per)
    this.count += 1
  }
}

interface Box {
  at: Point
  size: Point
  material: number
  seed?: number
  p?: number
  q?: number
  color?: Rgb
  strength?: number
  turn?: number
}

function box(boxes: Numbers, { at, size, material, seed = 0, p = 0, q = 0, color = DARK, strength = 1, turn = 0 }: Box): void {
  boxes.add(at[0], at[1], at[2], size[0], size[1], size[2], material, seed, p, q, color[0], color[1], color[2], strength, turn)
}

/** Light from one point to another; the same point twice is a glow. */
function streak(streaks: Numbers, from: Point, to: Point, width: number, color: Rgb, strength: number, more: { widthTo?: number; strengthTo?: number; soft?: number } = {}): void {
  if (strength < 0.002 && (more.strengthTo ?? 0) < 0.002) return
  streaks.add(...from, ...to, width, more.widthTo ?? width, ...color, strength, more.strengthTo ?? strength, more.soft ?? 0)
}

/** The city around the towers: rows of houses to the horizon, with streets between them. It never changes. */
export function buildScenery(width: number): { boxes: Numbers; beacons: Point[] } {
  const boxes = new Numbers(BOX_NUMBERS, 1024)
  const beacons: Point[] = []
  const rows = [[-38, 9, 18], [-56, 13, 27], [-78, 18, 38], [-106, 24, 52], [-142, 32, 70], [-190, 42, 92], [-250, 52, 118], [-325, 60, 145], [-420, 70, 175]] as const
  rows.forEach(([z, low, high], row) => {
    const half = (width / 2 + 24) * (145 - z) / 145
    let x = -half
    for (let place = 0; x < half; place += 1) {
      const seed = row * 1000 + place
      const wide = (8 + 9 * pick(seed, 1)) * (1 + row * 0.13)
      const middle = x + wide / 2
      x += wide + (0.8 + 2.4 * pick(seed, 2)) * (1 + row * 0.1)
      // Two avenues run away from the one looking, all the way to the haze.
      if ([-37, 29].some((avenue) => Math.abs(middle - avenue) < wide / 2 + 5.5)) continue
      const tall = pick(seed, 3)
      const height = (low + (high - low) * tall ** 1.6) * (pick(seed, 4) > 0.93 ? 1.45 : 1)
      const deep = 9 + 5 * pick(seed, 5)
      const style = Math.floor(pick(seed, 6) * 4)
      const share = 0.12 + 0.34 * pick(seed, 7)
      const steps = tall > 0.45 && pick(seed, 8) > 0.4 ? [[1, 0.72], [0.74, 1]] : [[1, 1]]
      let foot = 0
      for (const [narrow, part] of steps as Array<[number, number]>) {
        box(boxes, { at: [middle, foot, z], size: [wide * narrow, height * part - foot, deep * narrow], material: MATERIAL.house, seed: seed + 0.5, p: share, q: style })
        foot = height * part
      }
      const top = steps[steps.length - 1]![0]!
      if (row < 6) {
        // Tanks, lifts and machines on the roofs.
        for (let thing = 0; thing < 2 + Math.floor(pick(seed, 9) * 2); thing += 1) {
          const size = 0.9 + 1.7 * pick(seed, 10, thing)
          box(boxes, {
            at: [middle + (pick(seed, 11, thing) - 0.5) * (wide * top - 3), height, z + (pick(seed, 12, thing) - 0.5) * (deep * top - 3)],
            size: [size, 0.7 + 1.5 * pick(seed, 13, thing), size * 0.8], material: MATERIAL.solid, color: STEEL,
          })
        }
      }
      if (tall > 0.7) {
        const mast = 3 + 6 * pick(seed, 14)
        box(boxes, { at: [middle, height, z], size: [0.22, mast, 0.22], material: MATERIAL.solid, color: STEEL })
        beacons.push([middle, height + mast, z])
      }
      const front = z + deep / 2
      const neon = NEON[Math.floor(pick(seed, 15) * NEON.length)]!
      const adverts = pick(seed, 16)
      if (row < 5 && adverts < 0.3 && height > 13) {
        // Tall signs that stand out from the corner of a house.
        const long = Math.min(height * 0.62, 7 + 9 * pick(seed, 17))
        const side = pick(seed, 18) > 0.5 ? 1 : -1
        box(boxes, { at: [middle + side * (wide / 2 - 1.1), height * 0.3, front + 0.45], size: [1.7, long, 0.5], material: MATERIAL.sign, seed, color: neon, strength: 1.5 })
      } else if (row > 0 && row < 6 && adverts > 0.84) {
        // Screens with moving pictures.
        const across = wide * top * 0.76
        box(boxes, { at: [middle, height * 0.6, front - (deep - deep * top) / 2 + 0.3], size: [across, across * 0.52, 0.5], material: MATERIAL.screen, seed, color: neon, strength: 1 })
      } else if (row < 4 && adverts > 0.55 && adverts < 0.7) {
        box(boxes, { at: [middle, height - 0.35, front + 0.08], size: [wide, 0.22, 0.2], material: MATERIAL.tube, color: neon, strength: 1.6 })
      }
    }
  })
  // The viaduct behind the towers, on its pillars.
  const long = width * 1.6
  box(boxes, { at: [0, VIADUCT.y - 1.1, VIADUCT.z], size: [long, 1.1, 4.4], material: MATERIAL.solid, color: STEEL })
  for (const edge of [-1, 1]) box(boxes, { at: [0, VIADUCT.y, VIADUCT.z + edge * 2.1], size: [long, 0.55, 0.16], material: MATERIAL.solid, color: STEEL })
  for (let x = -long / 2; x < long / 2; x += 19) box(boxes, { at: [x, 0, VIADUCT.z], size: [1.3, VIADUCT.y - 1.1, 2.4], material: MATERIAL.solid, color: STEEL })
  // Street lamps along the pavement, on both sides of the road.
  for (const [z, back] of [[11.5, 1], [42, -1]] as const) {
    for (let place = Math.floor(-width / 2 / LAMP_STEP); place <= width / 2 / LAMP_STEP; place += 1) {
      const x = place * LAMP_STEP + 6
      box(boxes, { at: [x, 0, z], size: [0.13, 4.3, 0.13], material: MATERIAL.solid, color: STEEL })
      box(boxes, { at: [x, 4.3, z + back * 0.65], size: [0.11, 0.1, 1.4], material: MATERIAL.solid, color: STEEL })
      box(boxes, { at: [x, 4.2, z + back * 1.2], size: [0.3, 0.1, 0.62], material: MATERIAL.tube, color: WARM, strength: 7 })
    }
  }
  return { boxes, beacons }
}

export interface Frame {
  time: number
  width: number
  calm: boolean
  boxes: Numbers
  streaks: Numbers
}

/** Whether a tower's own light is red, gold or its neon, mixed as it changes. */
export function towerColor(tower: Tower): Rgb {
  const base = tower.state === 'failed' ? RED : NEON[tower.color % NEON.length]!
  return base.map((channel, index) => channel + (GOLD[index]! - channel) * tower.gold) as unknown as Rgb
}

/** Everything that moves or changes. */
export function buildFrame(city: Skyline, frame: Frame): void {
  frame.boxes.clear()
  frame.streaks.clear()
  for (const tower of city.towers.values()) if (tower.floors > 0.15) buildTower(city, tower, frame)
  for (const tower of city.towers.values()) if (tower.agent) buildBridge(city, tower, frame)
  for (const room of city.rooms) {
    const tower = city.towers.get(room.towerId)
    if (tower && city.built(tower, room)) buildRoom(city, tower, room, frame)
  }
  buildTraffic(city, frame)
  buildPeople(city, frame)
  buildTrain(city, frame)
  buildAir(city, frame)
}

function buildTower(city: Skyline, tower: Tower, { boxes, streaks, time, calm }: Frame): void {
  const { unit } = city
  const deep = tower.agent ? SIDE_DEPTH : DEPTH
  const height = city.height(tower)
  const color = towerColor(tower)
  const alive = 0.12 + 0.88 * Math.max(tower.light, tower.gold, tower.state === 'failed' && !tower.leaving ? 0.8 : 0)
  const lobby = Math.min(height, LOBBY_FLOORS * unit)
  // The gold goes up the tower floor by floor.
  const gilded = tower.gold > 0.002 ? tower.gold * 1.06 * height : -1
  const tiers = tiersOf(tower)
  tiers.forEach((tier, index) => {
    const from = Math.max(lobby, tier.from * unit)
    const top = tier.to * unit
    if (top <= from) return
    const back = deep * (0.6 + 0.4 * tier.width / tower.width)
    // Fronts stay in one plane: a tower gets narrower to the sides and at the back.
    box(boxes, { at: [tower.x, from, -back / 2], size: [tier.width, top - from, back], material: MATERIAL.tower, seed: tower.seed % 997 + 0.5, p: tower.light, q: gilded, color, strength: tower.agent ? 0.6 : 1 })
    // Neon along its upper edges and down its corners.
    const edge = 0.15
    const last = index === tiers.length - 1
    box(boxes, { at: [tower.x, top - 0.02, -back / 2], size: [tier.width + edge, edge, back + edge], material: MATERIAL.tube, color, strength: (last ? 2.6 : 1.5) * alive })
    for (const side of [-1, 1]) {
      box(boxes, { at: [tower.x + side * tier.width / 2, from, 0], size: [0.11, top - from, 0.11], material: MATERIAL.tube, p: 1, color, strength: 1.7 * alive })
    }
    // Ledges every few floors, which catch the light from below.
    for (let floor = Math.ceil(tier.from / 6) * 6; floor < tier.to - 1; floor += 6) {
      if (floor * unit > from) box(boxes, { at: [tower.x, floor * unit - 0.07, -back / 2], size: [tier.width + 0.22, 0.14, back + 0.22], material: MATERIAL.solid, color: STEEL })
    }
  })
  // A lit lobby with a canopy.
  box(boxes, { at: [tower.x, 0, -deep / 2 + 0.05], size: [tower.width, lobby, deep], material: MATERIAL.lobby, seed: tower.seed % 997, p: alive, color, strength: 1 })
  if (lobby >= LOBBY_FLOORS * unit * 0.99) {
    const canopy = Math.min(tower.width * 0.62, 9)
    box(boxes, { at: [tower.x, lobby * 0.62, 1], size: [canopy, 0.16, 2], material: MATERIAL.solid, color: STEEL })
    box(boxes, { at: [tower.x, lobby * 0.62 - 0.05, 2.02], size: [canopy, 0.14, 0.08], material: MATERIAL.tube, color, strength: 3 * alive })
    streak(streaks, [tower.x - canopy * 0.4, 0.4, 3], [tower.x + canopy * 0.4, 0.4, 3], 2.2, color, 0.09 * alive)
  }
  if (city.counted(tower) && !tower.leaving) {
    box(boxes, { at: [tower.x, lobby, 0.2], size: [tower.width + 0.2, city.sign, 0.5], material: MATERIAL.panel, color, strength: 0.7 * alive })
  }
  if (tower.floors < 3) return

  const top = tiers[tiers.length - 1]!
  const back = deep * (0.6 + 0.4 * top.width / tower.width)
  // Machines and masts stand at the back of the roof, lower than the name.
  box(boxes, { at: [tower.x + top.width * 0.12, height, -back * 0.62], size: [top.width * 0.5, 1.25, back * 0.4], material: MATERIAL.solid, color: STEEL })
  if (!tower.agent) {
    const mast = { x: tower.x - top.width * 0.36, z: -back * 0.72 }
    box(boxes, { at: [mast.x, height, mast.z], size: [0.16, CROWN - 0.7, 0.16], material: MATERIAL.solid, color: STEEL })
    box(boxes, { at: [mast.x, height + 1.5, mast.z], size: [1.1, 0.08, 0.08], material: MATERIAL.solid, color: STEEL })
    const blink = tower.leaving ? 0 : calm ? 0.7 : 0.35 + 0.65 * Math.max(0, Math.sin(time * 1.7 + tower.seed)) ** 3
    streak(streaks, [mast.x, height + CROWN - 0.7, mast.z + 0.4], [mast.x, height + CROWN - 0.7, mast.z + 0.4], 0.55, RED, 2.4 * blink)
  } else {
    // The subagent's name stands on the roof, and a crane works behind it.
    const sign = city.sign
    for (const side of [-0.3, 0.3]) box(boxes, { at: [tower.x + side * tower.width, height, -0.5], size: [0.14, 0.5, 0.14], material: MATERIAL.solid, color: STEEL })
    box(boxes, { at: [tower.x, height + 0.5, -0.2], size: [tower.room, sign, 0.4], material: MATERIAL.panel, color, strength: alive })
    if (!tower.leaving) {
      const x = tower.x + (tower.seed % 2 ? -1 : 1) * tower.width * 0.3
      const z = -deep * 0.6
      const mast = sign + 3.4
      const turn = calm ? 0.5 : 0.9 * Math.sin(time * 0.21 + tower.seed)
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
      const paint = light(214, 150, 40)
      box(boxes, { at: [x, height, z], size: [0.3, mast, 0.3], material: MATERIAL.solid, color: paint })
      box(boxes, { at: [x + cos * 2, height + mast - 0.4, z - sin * 2], size: [7.6, 0.2, 0.2], material: MATERIAL.solid, color: paint, turn })
      box(boxes, { at: [x - cos * 1.7, height + mast - 0.9, z + sin * 1.7], size: [0.8, 0.6, 0.6], material: MATERIAL.solid, color: STEEL, turn })
      const reach = 3.6 + (calm ? 0 : 1.3 * Math.sin(time * 0.33 + tower.seed))
      box(boxes, { at: [x + cos * reach, height + mast - 2, z - sin * reach], size: [0.05, 1.6, 0.05], material: MATERIAL.solid, color: STEEL })
      streak(streaks, [x, height + mast + 0.1, z + 0.4], [x, height + mast + 0.1, z + 0.4], 0.42, RED, calm ? 1.4 : 1 + Math.sin(time * 2.4 + tower.seed))
    }
  }

  const growing = tower.toFloors - tower.floors
  if (growing > 0.06 && !tower.leaving && !calm) {
    // The floor that is being built, in the light of the welders.
    const busy = Math.min(1, growing)
    box(boxes, { at: [tower.x, height - 0.5 * unit * busy, -back / 2], size: [top.width + 0.12, 0.5 * unit * busy, back + 0.12], material: MATERIAL.tube, color: WARM, strength: 2.2 * busy })
    const x = tower.x + top.width * 0.42 * Math.sin(time * 1.9 + tower.seed)
    sparks(streaks, [x, height, 0.35], tower.seed, time, busy)
  }
  if (tower.state === 'waiting' && !tower.leaving) {
    const on = calm ? 1 : Math.min(1, (city.now - tower.since) / 0.8)
    for (const side of [-1, 1]) {
      const angle = side * (calm ? 0.5 : 0.52 + 0.34 * Math.sin(time * 0.5 + (side + 1) * 0.8))
      const from: Point = [tower.x + side * top.width * 0.34, height + 0.6, -back * 0.55]
      box(boxes, { at: [from[0], height, from[2]], size: [1, 0.7, 1], material: MATERIAL.solid, color: STEEL })
      const to: Point = [from[0] + Math.sin(angle) * 105, from[1] + Math.cos(angle) * 105, from[2] - 34]
      streak(streaks, from, to, 0.9, AMBER, 0.2 * on, { widthTo: 10, strengthTo: 0, soft: 1 })
      streak(streaks, from, to, 0.35, light(255, 232, 190), 0.42 * on, { widthTo: 3.6, strengthTo: 0, soft: 1 })
      streak(streaks, from, from, 1.7, AMBER, 1.5 * on)
    }
  }
  if (tower.state === 'done' && !tower.leaving && !calm) fireworks(streaks, tower, height, top.width, city.now - tower.since)
}

/** Sparks that spray from a point and fall, for as long as they are asked for. */
function sparks(streaks: Numbers, at: Point, seed: number, time: number, strength: number): void {
  const flicker = 0.7 + 0.3 * Math.sin(time * 31 + seed)
  streak(streaks, at, at, 0.85, light(160, 195, 255), 2.6 * strength * flicker)
  for (let index = 0; index < 16; index += 1) {
    const pace = 1.2 + 0.9 * pick(seed, index)
    const run = time * pace + pick(seed, index, 1)
    const turn = Math.floor(run)
    const age = (run - turn) / pace
    const angle = Math.PI * 2 * pick(seed + turn, index, 2)
    const speed = 2.5 + 7 * pick(seed + turn, index, 3)
    const up = 2 + 6 * pick(seed + turn, index, 4)
    const place = (when: number): Point => [at[0] + Math.cos(angle) * speed * when, at[1] + up * when - 17 * when * when, at[2] + 0.2 + Math.abs(Math.sin(angle)) * speed * 0.6 * when]
    const life = 1 - age * pace
    streak(streaks, place(age), place(Math.max(0, age - 0.045)), 0.075, index % 3 ? light(255, 190, 110) : WHITE, 3.4 * life * strength, { strengthTo: 0 })
  }
}

/** For a thread that is done: rockets one after the other, well apart so that nothing flickers, and beside its name. */
function fireworks(streaks: Numbers, tower: Tower, height: number, width: number, since: number): void {
  if (since > FIREWORK_SECONDS) return
  for (let shot = 0; shot < 5; shot += 1) {
    const age = since - 0.7 - shot * 0.8
    if (age < 0) continue
    const side = shot % 2 ? 1 : -1
    const burst: Point = [tower.x + side * (width * 0.5 + 9 + 9 * pick(tower.seed, shot)), Math.min(72, height + 7 + 12 * pick(tower.seed, shot, 1)), -9 - 10 * pick(tower.seed, shot, 2)]
    const from: Point = [tower.x + side * width * 0.3, height + 0.4, -6]
    const color = [GOLD, NEON[tower.color % NEON.length]!, light(255, 236, 200), NEON[(tower.color + 3) % NEON.length]!, GOLD][shot]!
    if (age < 0.5) {
      const rise = (when: number): Point => {
        const part = 1 - (1 - Math.max(0, when) / 0.5) ** 2
        return [from[0] + (burst[0] - from[0]) * part, from[1] + (burst[1] - from[1]) * part, from[2] + (burst[2] - from[2]) * part]
      }
      streak(streaks, rise(age), rise(age - 0.13), 0.16, GOLD, 4, { strengthTo: 0 })
      continue
    }
    const spread = age - 0.5
    const life = 1 - spread / 2.1
    if (life <= 0) continue
    streak(streaks, burst, burst, 13, color, 0.1 * life * life * Math.min(1, spread / 0.07))
    for (let index = 0; index < 84; index += 1) {
      // Evenly over a ball, so that it is round from every side.
      const up = 1 - 2 * (index + 0.5) / 84
      const around = index * 2.39996
      const flat = Math.sqrt(1 - up * up)
      const speed = 19 * (0.82 + 0.18 * pick(tower.seed + shot, index))
      const place = (when: number): Point => {
        const reach = (1 - Math.exp(-when * 2.4)) / 2.4 * speed
        return [burst[0] + Math.cos(around) * flat * reach, burst[1] + up * reach - 2.6 * when * when, burst[2] + Math.sin(around) * flat * reach]
      }
      streak(streaks, place(spread), place(Math.max(0, spread - 0.11 - 0.09 * life)), 0.12, index % 6 ? color : WHITE, 3.4 * life ** 1.5 * Math.min(1, 0.25 + spread * 3), { strengthTo: 0 })
    }
  }
}

/** The sky bridge from a subagent's tower to that of whoever started it. */
function buildBridge(city: Skyline, tower: Tower, { boxes, streaks, time, calm }: Frame): void {
  const parent = city.parent(tower)
  if (!parent || tower.floors < 3) return
  const right = tower.x > parent.x ? 1 : -1
  const from = parent.x + right * parent.width / 2
  const to = tower.x - right * tower.width / 2
  const y = Math.min(city.height(tower), city.height(parent)) * 0.7
  // With a tower in between it goes behind that, not through it.
  const between = [...city.towers.values()].some((other) => other !== tower && other !== parent && (other.x - from) * (other.x - to) < 0)
  const z = between ? -DEPTH - 1.6 : -4.5
  const [start, end] = between ? [parent.x, tower.x] : [from, to]
  const middle = (start + end) / 2
  const long = Math.abs(end - start)
  if (long < 0.4) return
  const color = towerColor(parent)
  const alive = 0.2 + 0.8 * tower.light
  box(boxes, { at: [middle, y, z], size: [long, 1.5, 2.2], material: MATERIAL.carriage, seed: tower.seed % 97, p: alive, color: WARM, strength: 1 })
  for (const edge of [-0.12, 1.5]) box(boxes, { at: [middle, y + edge, z], size: [long, 0.13, 2.45], material: MATERIAL.tube, color, strength: 2.6 * alive })
  if (between) for (const [x, deep] of [[parent.x, DEPTH], [tower.x, SIDE_DEPTH]] as const) box(boxes, { at: [x, y, (z - deep) / 2], size: [1.8, 1.5, -z - deep + 2.2], material: MATERIAL.solid, color: STEEL })
  if (calm) return
  if (!tower.leaving) {
    const walk = start + (end - start) * ((time * 0.45 + pick(tower.seed)) % 1)
    streak(streaks, [walk - 0.4, y + 0.75, z + 1.3], [walk + 0.4, y + 0.75, z + 1.3], 0.5, color, 1.7)
  }
  for (const pulse of city.pulses) {
    if (pulse.towerId !== tower.id) continue
    const age = (city.now - pulse.start) / PULSE_SECONDS
    const place = (pulse.back ? age : 1 - age) * 3
    const shine = pulse.ok ? pulse.back ? GOLD : WHITE : RED
    const strength = 4 * Math.sin(Math.PI * Math.min(1, Math.max(0, age))) ** 0.5
    if (place > 1 && place < 2) {
      const x = to + (from - to) * (place - 1)
      streak(streaks, [x - 1, y + 0.75, z + 1.4], [x + 1, y + 0.75, z + 1.4], 1.1, shine, strength * 0.6)
      continue
    }
    // Up or down a tower it is a ring of light around it.
    const down = place <= 1
    const ringed = down ? tower : parent
    const roof = city.height(ringed)
    const at = down ? roof + (y - roof) * place : y + (roof - y) * (place - 2)
    const wide = tiersOf(ringed).find((tier) => at <= tier.to * city.unit)?.width ?? ringed.width
    const deep = down ? SIDE_DEPTH : DEPTH
    box(boxes, { at: [ringed.x, at, -deep / 2], size: [wide + 0.5, 0.4, deep + 0.5], material: MATERIAL.tube, color: shine, strength: strength * 1.4 })
  }
}

/** The floor a call is made on, all around the tower, and the sign with the call's name under it. */
function buildRoom(city: Skyline, tower: Tower, room: Room, { boxes, streaks, time, calm }: Frame): void {
  const { unit } = city
  const lit = city.glow(room)
  const shown = city.shown(room)
  const { color, kind } = ROOMS[room.kind]
  const deep = (tower.agent ? SIDE_DEPTH : DEPTH) * (0.6 + 0.4 * room.width / Math.max(1, tower.width))
  const { width, y } = room
  const age = calm ? 1.2 : city.now - room.start
  // A failed one trips twice and stays dark.
  const trip = room.ok ? lit : calm ? 0 : lit * (0.55 + 0.45 * Math.cos(Math.min(3, (city.now - (room.ended ?? 0)) * 2.2) * Math.PI))
  box(boxes, {
    at: [tower.x, y, -deep / 2], size: [width + 0.24, unit, deep + 0.24], material: MATERIAL.room, seed: room.seed % 997, p: room.ok ? kind : 6, q: age,
    color: room.ok ? color : RED, strength: trip,
  })
  if (shown > 0.02) {
    box(boxes, {
      at: [tower.x, y - city.sign, 0.12], size: [width + 0.3, city.sign, 0.5], material: MATERIAL.panel, seed: room.seed % 97,
      p: room.ended === null && !calm ? 1 : 0, color: room.ok ? color : RED, strength: shown,
    })
  }
  if (!room.ok) {
    streak(streaks, [tower.x - width * 0.35, y + unit / 2, 1], [tower.x + width * 0.35, y + unit / 2, 1], 2.4, RED, 0.16 * shown + 0.3 * trip)
    if (!calm && lit > 0.05) sparks(streaks, [tower.x + width * (pick(room.seed) - 0.5) * 0.8, y + unit * 0.4, 0.5], room.seed, time, lit)
    return
  }
  streak(streaks, [tower.x - width * 0.36, y + unit / 2, 1.2], [tower.x + width * 0.36, y + unit / 2, 1.2], room.kind === 'run' ? 3.6 : 2.4, color, (room.kind === 'run' ? 0.2 : 0.11) * lit)
  if (room.kind === 'edit' && !calm && lit > 0.1) {
    sparks(streaks, [tower.x + width * 0.43 * Math.sin(age * 1.05 + room.seed), y + 0.25, 0.45], room.seed, time, lit)
  }
  if (room.kind === 'web') {
    // From the back of the roof into the clouds, with what is sent and fetched running along it.
    const side = tower.seed % 2 ? 1 : -1
    const from: Point = [tower.x + side * tower.width * 0.34, city.height(tower) + 1.3, -deep * 0.7]
    const to: Point = [from[0] + side * 74, from[1] + 90, from[2] - 60]
    streak(streaks, from, to, 0.13, TEAL, 1.1 * lit, { strengthTo: 0.1 })
    streak(streaks, from, to, 0.9, TEAL, 0.16 * lit, { strengthTo: 0 })
    if (!calm) {
      for (let packet = 0; packet < 4; packet += 1) {
        const run = (age * 0.55 + packet / 4) % 1
        const at = (part: number): Point => [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part, from[2] + (to[2] - from[2]) * part]
        const part = packet % 2 ? run : 1 - run
        streak(streaks, at(part), at(Math.min(1, part + 0.025)), 0.24, WHITE, 2.6 * lit * (1 - part))
      }
    }
  }
}

/** The road before the towers. All cars of a lane go at one pace and keep their distance, so none drives through another. */
function buildTraffic(city: Skyline, { boxes, streaks, time, width, calm }: Frame): void {
  const long = width * 1.1 + 40
  const wanted = 2.5 + city.awake * 2.5 + city.bustle * 4
  const slots = Math.floor(long / 15)
  LANES.forEach(([z, way], lane) => {
    const pace = 9 + 4 * pick(lane, 7)
    for (let slot = 0; slot < slots; slot += 1) {
      // Cars come and go while they are out of sight at the end of their lane.
      const busy = Math.min(1, Math.max(0, wanted * slots / 11 - pick(lane, slot, 1) * slots))
      if (busy < 0.5) continue
      const run = (slot + 0.35 * pick(lane, slot, 2)) / slots * long + (calm ? 0 : time * pace)
      const x = way * ((run % long) - long / 2)
      const type = pick(lane, slot, 3)
      const [size, high] = type > 0.93 ? [6.4, 1.75] : type > 0.8 ? [2.9, 1.2] : [2.3, 0.62]
      const paint = [light(20, 24, 34), light(60, 64, 76), light(52, 12, 18), light(14, 30, 58), light(190, 130, 20)][Math.floor(pick(lane, slot, 4) * 5)]!
      if (type > 0.93) {
        box(boxes, { at: [x, 0.22, z], size: [size, high, 1.35], material: MATERIAL.carriage, seed: slot, p: 0.9, color: light(200, 226, 255), strength: 0.8 })
      } else {
        box(boxes, { at: [x, 0.16, z], size: [size, high * 0.62, 1.05], material: MATERIAL.solid, color: paint, p: 1 })
        box(boxes, { at: [x - way * size * 0.05, 0.16 + high * 0.6, z], size: [size * 0.52, high * 0.55, 0.92], material: MATERIAL.solid, color: DARK, p: 1 })
      }
      const [front, rear] = [x + way * size / 2, x - way * size / 2]
      for (const side of [-0.36, 0.36]) {
        const at: Point = [front + way * 0.05, 0.48, z + side]
        streak(streaks, at, at, 0.3, light(255, 240, 214), 3)
        const red: Point = [rear - way * 0.05, 0.52, z + side]
        streak(streaks, red, [red[0] - way * (calm ? 0 : 1.6), red[1], red[2]], 0.17, RED, 3, { strengthTo: 0 })
      }
      // Its light on the wet road.
      streak(streaks, [front + way * 0.6, 0.08, z], [front + way * 8.5, 0.08, z], 0.55, light(255, 236, 204), 0.12, { widthTo: 1.5, strengthTo: 0 })
    }
  })
}

/** People on the pavement; in the rain they have umbrellas. */
function buildPeople(city: Skyline, { boxes, time, width, calm }: Frame): void {
  const many = Math.round(width / 160 * (14 + 40 * city.awake))
  const long = width + 20
  for (let person = 0; person < many; person += 1) {
    const way = person % 2 ? 1 : -1
    const run = pick(person, 1) * long + (calm ? 0 : time * (0.9 + 0.7 * pick(person, 2)))
    const x = way * ((run % long) - long / 2)
    // Each keeps to a line of their own.
    const z = 4.4 + 5.4 * (person + 0.5) / many
    const high = 0.72 + 0.12 * pick(person, 3)
    const step = calm ? 0 : 0.03 * Math.abs(Math.sin(time * 5 + person))
    box(boxes, { at: [x, step, z], size: [0.21, high, 0.17], material: MATERIAL.solid, color: light(26 + 40 * pick(person, 4), 26, 38) })
    if (pick(person, 5) < 0.62 * city.awake) {
      const color = NEON[Math.floor(pick(person, 6) * NEON.length)]!
      box(boxes, { at: [x, high + step + 0.1, z], size: [0.74, 0.1, 0.62], material: MATERIAL.tube, color, strength: pick(person, 7) > 0.6 ? 0.55 : 0.1 })
    }
  }
}

/** A train on the viaduct behind the towers, every now and then from one side or the other. */
function buildTrain(city: Skyline, { boxes, streaks, time, width, calm }: Frame): void {
  const [every, pace, cars, long] = [31, 27, 8, 10.4]
  const turn = Math.floor(time / every)
  const way = turn % 2 ? 1 : -1
  const reach = width * 0.68 + 20
  const head = -reach + (calm ? reach * 1.1 : (time - turn * every) * pace)
  if (city.awake < 0.05 || head - cars * long > reach) return
  for (let car = 0; car < cars; car += 1) {
    const x = way * (head - (car + 0.5) * long)
    box(boxes, { at: [x, VIADUCT.y + 0.15, VIADUCT.z], size: [long - 0.35, 1.9, 1.9], material: MATERIAL.carriage, seed: 40 + car, p: 1, color: light(255, 226, 180), strength: 1.25 })
  }
  const nose: Point = [way * head, VIADUCT.y + 0.8, VIADUCT.z + 1]
  streak(streaks, nose, nose, 1.2, WHITE, 2.2)
  streak(streaks, nose, [nose[0] + way * 26, nose[1], nose[2]], 0.7, WHITE, 0.4, { widthTo: 4.5, strengthTo: 0, soft: 1 })
}

/** Traffic in the air between the far houses. */
function buildAir(city: Skyline, { streaks, time, width, calm }: Frame): void {
  const many = Math.round(5 + 13 * city.awake)
  for (let flyer = 0; flyer < many; flyer += 1) {
    const z = [-47, -92, -124, -166, -220][flyer % 5]!
    const long = (width + 60) * (145 - z) / 145
    const way = flyer % 2 ? 1 : -1
    const run = pick(flyer, 1) * long + (calm ? 0 : time * (7 + 9 * pick(flyer, 2)))
    const x = way * ((run % long) - long / 2)
    const y = 30 + (145 - z) * 0.11 + 16 * pick(flyer, 3) + (calm ? 0 : 0.8 * Math.sin(time * 0.6 + flyer))
    const size = 0.34 * (145 - z) / 190
    streak(streaks, [x, y, z], [x, y, z], size, light(210, 232, 255), 3)
    streak(streaks, [x - way * size * 5, y, z], [x - way * size * 12, y, z], size * 0.7, RED, 2.4, { strengthTo: 0 })
  }
}

/** The lights that lie on the wet street: x, z, reach and strength, with their colors. */
export function streetLights(city: Skyline, limit: number): { places: number[][]; colors: number[][] } {
  const towers = [...city.towers.values()].slice(0, limit)
  return {
    places: towers.map((tower) => [tower.x, 2, tower.width * 0.62 + 4, (tower.agent ? 0.5 : 0.85) * Math.min(1, tower.floors / 6) * Math.max(0.12, tower.light, tower.gold)]),
    colors: towers.map((tower) => [...towerColor(tower)]),
  }
}

/** The lights that shine into the clouds: place on the stage from 0 to 1, strength and how small they are, with their colors. */
export function skyLights(city: Skyline, width: number, limit: number): { places: number[][]; colors: number[][] } {
  const towers = [...city.towers.values()].filter((tower) => !tower.agent && !tower.leaving).slice(0, limit)
  return {
    places: towers.map((tower) => {
      const waiting = tower.state === 'waiting'
      return [tower.x / width + 0.5, Math.min(0.97, (city.height(tower) + 20) / 100 + (waiting ? 0.2 : 0.05)), waiting ? 0.5 : 0.24, waiting ? 9 : 14]
    }),
    colors: towers.map((tower) => [...(tower.state === 'waiting' ? AMBER : towerColor(tower))]),
  }
}

