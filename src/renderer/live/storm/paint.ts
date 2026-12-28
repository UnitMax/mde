import type { LivePoint } from '../scene'
import { jaggedPath, type Random } from './bolt'
import { AMBER, ARC_SECONDS, boltGlow, CLOUD_Y, DAWN, VIOLET, waterY, type Rgb, type Strike, type Weather } from './weather'

const rgba = ([red, green, blue]: Rgb, alpha: number): string => `rgba(${red},${green},${blue},${Math.min(1, Math.max(0, alpha)).toFixed(3)})`
const WHITE: Rgb = [242, 247, 255]
/** Seconds a bolt takes from its cloud to the water. */
const FALL_SECONDS = 0.06

function trace(context: CanvasRenderingContext2D, points: readonly LivePoint[], count = points.length): void {
  context.beginPath()
  for (let index = 0; index < count; index += 1) {
    if (index === 0) context.moveTo(points[0]!.x, points[0]!.y)
    else context.lineTo(points[index]!.x, points[index]!.y)
  }
  context.stroke()
}

/** Puts a shape made from (0, 0) to (1, 0) between two points, so that it follows them as they drift. */
function lay(shape: readonly LivePoint[], from: LivePoint, to: LivePoint): LivePoint[] {
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  return shape.map(({ x, y }) => ({ x: from.x + dx * x - dy * y, y: from.y + dy * x + dx * y }))
}

function halo(context: CanvasRenderingContext2D, at: LivePoint, radius: number, stops: ReadonlyArray<readonly [number, string]>): void {
  const light = context.createRadialGradient(at.x, at.y, 0, at.x, at.y, radius)
  for (const [place, color] of stops) light.addColorStop(place, color)
  context.fillStyle = light
  context.fillRect(at.x - radius, at.y - radius, radius * 2, radius * 2)
}

/** Everything of the storm that is drawn as lines and spots rather than by the shader. All sizes are CSS pixels. */
export class Painter {
  private leaders = new Map<string, { until: number; path: LivePoint[] }>()

  private ties = new Map<string, { until: number; path: LivePoint[] }>()

  constructor(private readonly weather: Weather, private readonly random: Random, private readonly calm: boolean) {}

  /** The soft light, which the shader puts into the air and behind the clouds. */
  glow(context: CanvasRenderingContext2D, width: number, height: number, now: number): void {
    const scale = height / 620
    this.begin(context, width, height, true)
    for (const strike of this.weather.strikes) {
      this.bolt(context, strike, now, scale, 'halo')
      const lit = boltGlow(now - strike.start - FALL_SECONDS) * strike.power
      if (lit > 0.01) halo(context, strike.foot, 74 * scale, [[0, rgba(WHITE, 0.7 * lit)], [0.2, rgba(strike.color, 0.34 * lit)], [0.55, rgba(strike.color, 0.07 * lit)], [1, rgba(strike.color, 0)]])
    }
    this.embers(context, width, height, scale, 1)
    this.tethers(context, now, scale, 'halo')
    this.waiting(context, width, height, now, scale, 'halo')
    this.stars(context, width, height, now, scale)
  }

  /** What the water shows of it: each bolt turned over at its foot, wide, as the waves will break it up. */
  mirror(context: CanvasRenderingContext2D, width: number, height: number, now: number): void {
    const scale = height / 620
    this.begin(context, width, height, true)
    for (const strike of this.weather.strikes) {
      context.save()
      context.translate(0, strike.foot.y)
      context.scale(1, -0.9)
      context.translate(0, -strike.foot.y)
      this.bolt(context, strike, now, scale, 'halo')
      this.bolt(context, strike, now, scale * 1.5, 'core')
      context.restore()
    }
    for (const cloud of this.weather.clouds.values()) {
      if (cloud.state !== 'waiting') continue
      // It hangs over the sea, so its reflection lies as far below the horizon as it does above.
      const at = { x: (cloud.x + cloud.reach.x) * width, y: (2 * waterY(0.12) - cloud.reach.y) * height }
      halo(context, at, 34 * scale, [[0, rgba(AMBER, 0.55)], [1, rgba(AMBER, 0)]])
    }
  }

  /** The bright lines, on a clear canvas over everything and as sharp as the screen. */
  front(context: CanvasRenderingContext2D, width: number, height: number, now: number): void {
    const scale = height / 620
    this.begin(context, width, height, false)
    for (const strike of this.weather.strikes) {
      this.bolt(context, strike, now, scale, 'core')
      const age = now - strike.start - FALL_SECONDS
      const life = 1 - age / 0.75
      if (age < 0 || life <= 0) continue
      context.lineWidth = 1.2 * scale
      context.strokeStyle = rgba(WHITE, life * 0.9)
      for (const { angle, speed } of strike.sparks) {
        const x = strike.foot.x + Math.cos(angle) * speed * age * scale
        const y = strike.foot.y + (Math.sin(angle) * speed * age + 250 * age * age) * scale
        if (y > strike.foot.y + 2) continue
        trace(context, [{ x, y }, { x: x - Math.cos(angle) * 5 * scale, y: y - (Math.sin(angle) * 5 + age * 6) * scale }])
      }
    }
    this.embers(context, width, height, scale, 0.55)
    this.tethers(context, now, scale, 'core')
    this.waiting(context, width, height, now, scale, 'core')
    this.stars(context, width, height, now, scale)
  }

  private begin(context: CanvasRenderingContext2D, width: number, height: number, black: boolean): void {
    context.globalCompositeOperation = 'source-over'
    if (black) {
      context.fillStyle = '#000'
      context.fillRect(0, 0, width, height)
    } else context.clearRect(0, 0, width, height)
    context.globalCompositeOperation = 'lighter'
    context.lineCap = context.lineJoin = 'round'
  }

  private bolt(context: CanvasRenderingContext2D, { bolt, start, power, color, foot }: Strike, now: number, scale: number, part: 'halo' | 'core'): void {
    const age = now - start
    if (age < 0) return
    const fallen = Math.min(1, age / FALL_SECONDS)
    const lit = fallen < 1 ? 0.6 : boltGlow(age - FALL_SECONDS)
    if (lit < 0.01) return
    const count = Math.max(2, Math.ceil(bolt.main.length * fallen))
    const wide = scale * (0.55 + 0.6 * power)
    const forks = bolt.forks.filter((fork) => fork.at <= fallen)
    if (part === 'halo') {
      for (const [width, alpha] of [[22, 0.05], [9, 0.16], [3.6, 0.42]] as const) {
        context.strokeStyle = rgba(color, alpha * lit)
        context.lineWidth = width * wide
        trace(context, bolt.main, count)
      }
      context.strokeStyle = rgba(color, 0.2 * lit)
      context.lineWidth = 3.4 * wide
      for (const fork of forks) trace(context, fork.points)
      return
    }
    // It fades in below the cloud it comes from.
    const top = bolt.main[0]!.y
    const line = (alpha: number): CanvasGradient => {
      const fade = context.createLinearGradient(0, top, 0, foot.y)
      fade.addColorStop(0, rgba(WHITE, 0))
      fade.addColorStop(0.16, rgba(WHITE, alpha))
      fade.addColorStop(1, rgba(WHITE, alpha))
      return fade
    }
    context.strokeStyle = line(lit)
    context.lineWidth = 1.9 * wide
    trace(context, bolt.main, count)
    context.strokeStyle = line(0.62 * lit)
    context.lineWidth = 0.9 * wide
    for (const fork of forks) trace(context, fork.points)
  }

  /** The glow on the water where a call runs, flat because the water is. */
  private embers(context: CanvasRenderingContext2D, width: number, height: number, scale: number, strength: number): void {
    for (const landing of this.weather.landings) {
      const lit = this.weather.glow(landing) * strength
      if (lit < 0.01) continue
      const near = 0.6 + landing.depth
      context.save()
      context.translate(landing.x * width, waterY(landing.depth) * height)
      context.scale(1, 0.2)
      halo(context, { x: 0, y: 0 }, 40 * scale * near, [[0, rgba(WHITE, 0.95 * lit)], [0.16, rgba(landing.color, 0.75 * lit)], [0.5, rgba(landing.color, 0.2 * lit)], [1, rgba(landing.color, 0)]])
      context.restore()
    }
  }

  /** What ties each subagent's cloud to the one it came from, with a spark on its way down, and the arcs between them. */
  private tethers(context: CanvasRenderingContext2D, now: number, scale: number, part: 'halo' | 'core'): void {
    const { helpers, arcs } = this.weather
    for (const id of this.ties.keys()) if (!helpers.has(id)) this.ties.delete(id)
    for (const helper of helpers.values()) {
      const { from, to } = this.weather.tie(helper)
      let tie = this.ties.get(helper.id)
      if (!tie || (!this.calm && now > tie.until)) {
        tie = { until: now + 0.22 + 0.2 * this.random(), path: jaggedPath(this.random, { x: 0, y: 0 }, { x: 1, y: 0 }, 5, 0.1) }
        this.ties.set(helper.id, tie)
      }
      const path = lay(tie.path, from, to)
      const lit = helper.mass * (helper.leaving ? 0.35 : 0.6)
      context.strokeStyle = rgba(part === 'halo' ? VIOLET : [226, 218, 255], (part === 'halo' ? 0.3 : 0.62) * lit)
      context.lineWidth = (part === 'halo' ? 5 : 0.9) * scale
      trace(context, path)
      if (this.calm || helper.leaving) continue
      const spark = path[Math.floor(((now * 0.7 + helper.toX * 7) % 1) * path.length)]!
      halo(context, spark, (part === 'halo' ? 16 : 5) * scale, [[0, rgba(WHITE, 0.8 * lit)], [0.35, rgba(VIOLET, 0.35 * lit)], [1, rgba(VIOLET, 0)]])
    }
    for (const arc of arcs) {
      const age = (now - arc.start) / ARC_SECONDS
      if (age < 0 || age >= 1) continue
      const { from, to } = this.weather.tie(arc.helper)
      const points = arc.up ? lay(arc.shape, to, from) : lay(arc.shape, from, to)
      const count = Math.max(2, Math.ceil(points.length * Math.min(1, age / 0.3)))
      const lit = age < 0.3 ? 1 : (1 - (age - 0.3) / 0.7) ** 2
      const head = points[count - 1]!
      if (part === 'halo') {
        for (const [wide, alpha] of [[16, 0.09], [6, 0.34]] as const) {
          context.strokeStyle = rgba(arc.color, alpha * lit)
          context.lineWidth = wide * scale
          trace(context, points, count)
        }
        halo(context, head, 44 * scale, [[0, rgba(WHITE, 0.6 * lit)], [0.25, rgba(arc.color, 0.35 * lit)], [1, rgba(arc.color, 0)]])
      } else {
        context.strokeStyle = rgba(WHITE, lit)
        context.lineWidth = 1.7 * scale
        trace(context, points, count)
      }
    }
  }

  /** A thread that needs the person: a bolt that has come half the way and hangs there. */
  private waiting(context: CanvasRenderingContext2D, width: number, height: number, now: number, scale: number, part: 'halo' | 'core'): void {
    for (const cloud of this.weather.clouds.values()) {
      if (cloud.state !== 'waiting' || cloud.leaving) {
        this.leaders.delete(cloud.id)
        continue
      }
      const end = { x: (cloud.x + cloud.reach.x) * width, y: cloud.reach.y * height }
      let leader = this.leaders.get(cloud.id)
      if (!leader || (!this.calm && now > leader.until)) {
        const jitter = (): number => (this.random() - 0.5) * 12 * scale
        leader = { until: now + 0.16, path: jaggedPath(this.random, this.weather.origin(cloud), { x: end.x + jitter(), y: end.y + jitter() }, 6, 0.15) }
        this.leaders.set(cloud.id, leader)
      }
      const lit = (this.calm ? 0.8 : 0.72 + 0.16 * Math.sin(now * 2.3)) * Math.min(1, cloud.mass)
      const tip = leader.path[leader.path.length - 1]!
      if (part === 'halo') {
        for (const [wide, alpha] of [[11, 0.1], [4, 0.32]] as const) {
          context.strokeStyle = rgba(AMBER, alpha * lit)
          context.lineWidth = wide * scale
          trace(context, leader.path)
        }
        halo(context, tip, 46 * scale, [[0, rgba([255, 236, 205], 0.8 * lit)], [0.22, rgba(AMBER, 0.36 * lit)], [1, rgba(AMBER, 0)]])
      } else {
        const fade = context.createLinearGradient(0, leader.path[0]!.y, 0, tip.y)
        fade.addColorStop(0, 'rgba(255,240,215,0)')
        fade.addColorStop(0.3, rgba([255, 240, 215], 0.8 * lit))
        fade.addColorStop(1, rgba([255, 246, 230], lit))
        context.strokeStyle = fade
        context.lineWidth = 1.3 * scale
        trace(context, leader.path)
      }
    }
  }

  /** Where a cloud has cleared, its thread is a star. */
  private stars(context: CanvasRenderingContext2D, width: number, height: number, now: number, scale: number): void {
    for (const cloud of this.weather.clouds.values()) {
      if (cloud.state !== 'done' || cloud.leaving) continue
      const risen = this.calm ? 1 : Math.min(1, Math.max(0, (now - cloud.since - 0.8) / 2.2))
      if (risen === 0) continue
      const lit = risen * (this.calm ? 0.9 : 0.85 + 0.15 * Math.sin(now * 1.7 + cloud.toX * 30))
      const at = { x: cloud.x * width, y: (CLOUD_Y + 0.035) * height }
      halo(context, at, 26 * scale, [[0, rgba(WHITE, 0.9 * lit)], [0.12, rgba(DAWN, 0.5 * lit)], [0.4, rgba(DAWN, 0.12 * lit)], [1, rgba(DAWN, 0)]])
      context.lineWidth = 0.9 * scale
      for (const [dx, dy] of [[15, 0], [0, 19]] as const) {
        const ray = context.createLinearGradient(at.x - dx * scale, at.y - dy * scale, at.x + dx * scale, at.y + dy * scale)
        ray.addColorStop(0, rgba(WHITE, 0))
        ray.addColorStop(0.5, rgba(WHITE, 0.85 * lit))
        ray.addColorStop(1, rgba(WHITE, 0))
        context.strokeStyle = ray
        trace(context, [{ x: at.x - dx * scale, y: at.y - dy * scale }, { x: at.x + dx * scale, y: at.y + dy * scale }])
      }
    }
  }
}
