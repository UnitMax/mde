import { describe, expect, it } from 'vitest'
import type { LiveActor, LiveAgent, LiveCall } from '../src/renderer/live/scene'
import { shareStage } from '../src/renderer/live/layout'
import { makeBolt } from '../src/renderer/live/storm/bolt'
import { flash, FLASHES_PER_SECOND, HORIZON, MAX_HELPERS, RED, waterY, Weather } from '../src/renderer/live/storm/weather'

/** The same numbers every time. */
function dice(seed = 7): () => number {
  let state = seed
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}
const actor = (id: string, state: LiveActor['state'] = 'working', agents: LiveAgent[] = []): LiveActor => ({ id, title: id, state, calls: [], agents })
const agent = (id: string, by: string | null = null): LiveAgent => ({ id, name: `Ask ${id}`, by })
const call = (id: string, kind: LiveCall['kind'] = 'run'): LiveCall => ({ id, kind, label: `npm ${id}`, agentId: null })

function storm(actors: LiveActor[], calm = false) {
  const weather = new Weather(dice(), calm)
  weather.resize(1280, 800)
  weather.cast(actors)
  let time = 0
  const pass = (seconds: number): void => {
    for (const end = time + seconds; time < end - 1e-6;) { time += 0.02; weather.step(time, 0.02) }
  }
  pass(0.02)
  return { weather, pass, now: () => time }
}

describe('a bolt', () => {
  it('goes from the cloud to the water, the same way for the same numbers', () => {
    const [from, to] = [{ x: 10, y: 20 }, { x: 90, y: 400 }]
    const bolt = makeBolt(dice(), from, to, 5)
    expect([bolt.main[0], bolt.main.at(-1)]).toEqual([from, to])
    expect(bolt.forks).toHaveLength(5)
    expect(makeBolt(dice(), from, to, 5)).toEqual(bolt)
  })
})

describe('the storm', () => {
  it('strikes the water for a call, whose name stays as long as it runs', () => {
    const { weather, pass } = storm([actor('a')])
    weather.event({ type: 'call', actorId: 'a', call: call('test') })
    pass(30)
    expect(weather.captions()).toMatchObject([{ text: 'npm test', opacity: 1, tone: 'plain' }])
    expect(weather.captions()[0]!.y).toBeGreaterThan(HORIZON * 800)
    expect(weather.strikes).toHaveLength(0)
    weather.event({ type: 'call-ended', actorId: 'a', call: call('test'), ok: true })
    pass(3)
    expect(weather.captions()).toEqual([])
  })

  it('leaves even the shortest call up long enough to be read', () => {
    const { weather, pass } = storm([actor('a')])
    weather.event({ type: 'call', actorId: 'a', call: call('ls') })
    weather.event({ type: 'call-ended', actorId: 'a', call: call('ls'), ok: true })
    pass(2)
    expect(weather.captions()[0]?.opacity).toBe(1)
  })

  it('hits the same place again, in red, when a call failed', () => {
    const { weather, pass } = storm([actor('a')])
    weather.event({ type: 'call', actorId: 'a', call: call('test') })
    const { x } = weather.landings[0]!
    pass(3)
    weather.event({ type: 'call-ended', actorId: 'a', call: call('test'), ok: false })
    expect(weather.strikes.at(-1)).toMatchObject({ color: RED, foot: { x: x * 1280, y: waterY(weather.landings[0]!.depth) * 800 } })
    expect(weather.captions()).toMatchObject([{ text: 'npm test', tone: 'failed' }])
  })

  it('never flashes more often than is safe, however many calls there are', () => {
    const { weather, pass } = storm([actor('a'), actor('b')])
    for (let index = 0; index < 60; index += 1) {
      weather.event({ type: 'call', actorId: index % 2 ? 'a' : 'b', call: call(String(index), 'run') })
      pass(0.05)
      const full = weather.strikes.filter((strike) => strike.light === 1).map((strike) => strike.start)
      for (const at of full) expect(full.filter((other) => other >= at && other < at + 1).length).toBeLessThanOrEqual(FLASHES_PER_SECOND)
    }
    expect(weather.landings.length).toBeLessThanOrEqual(28)
    // One bolt is one flash: once it fades, it only fades.
    for (let age = 0.05; age < 1.5; age += 0.01) expect(flash(age + 0.01)).toBeLessThan(flash(age))
  })

  it('clears up as the threads finish, and answers a question with a bolt', () => {
    const { weather, pass } = storm([actor('a', 'waiting')])
    pass(12)
    expect(weather.cover).toBeGreaterThan(0.95)
    weather.cast([actor('a')])
    weather.event({ type: 'state', actorId: 'a', from: 'waiting', to: 'working' })
    pass(0.1)
    expect(weather.captions().map((caption) => caption.text)).toEqual(['Answered'])
    weather.cast([actor('a', 'done')])
    weather.event({ type: 'state', actorId: 'a', from: 'working', to: 'done' })
    pass(15)
    expect(weather.cover).toBeLessThan(0.01)
    expect(weather.clouds.get('a')).toMatchObject({ state: 'done' })
    expect(weather.clouds.get('a')!.mass).toBeLessThan(0.01)
    weather.cast([])
    pass(0.1)
    expect(weather.clouds.size).toBe(0)
  })

  it('has no bolts and no flashes when less motion is asked for, but says the same', () => {
    const { weather, pass } = storm([actor('a')], true)
    weather.event({ type: 'call', actorId: 'a', call: call('test') })
    weather.event({ type: 'call-ended', actorId: 'a', call: call('test'), ok: false })
    pass(0.5)
    expect(weather.strikes).toEqual([])
    expect(weather.captions()).toMatchObject([{ text: 'npm test', tone: 'failed', opacity: 1 }])
    const [light] = weather.lights(8)
    pass(1)
    expect(weather.lights(8)[0]).toEqual(light)
  })

  it('spreads any number of clouds over the sky', () => {
    for (let count = 1; count <= 8; count += 1) {
      const places = shareStage(Array.from({ length: count }, () => 0)).map(({ x }) => x)
      expect(places[0]! + places.at(-1)!).toBeCloseTo(1)
      expect(places[0]).toBeGreaterThan(0.05)
    }
    // One with subagents gets more of it.
    const [few, many] = shareStage([0, 3])
    expect(many!.width).toBeGreaterThan(few!.width * 2)
  })

  it('gives each subagent a small cloud, whose calls strike from it, until it is back with its answer', () => {
    const agents = [agent('x'), agent('y'), agent('z', 'x')]
    const { weather, pass } = storm([actor('a', 'working', agents), actor('b')])
    weather.event({ type: 'agent', actorId: 'a', agent: agents[0]! })
    expect(weather.arcs).toHaveLength(1)
    pass(6)
    expect(weather.captions().map(({ text, name }) => [text, name])).toEqual([['Ask x', true], ['Ask z', true], ['Ask y', true]])
    const [x, z, y] = [...weather.helpers.values()]
    // Each hangs from who started it, and beside it.
    expect([...weather.helpers.values()].sort((a, b) => a.x - b.x).map((helper) => helper.agent.id)).toEqual(['x', 'z', 'y'])
    expect(weather.tie(x!).from.x).toBeCloseTo(weather.clouds.get('a')!.x * 1280)
    expect(weather.tie(z!).from.x).toBeCloseTo(x!.x * 1280)
    weather.event({ type: 'call', actorId: 'a', call: { ...call('test'), agentId: 'y' } })
    expect(weather.strikes[0]!.origin.x).toBeGreaterThan(y!.x - 0.03)
    expect(weather.strikes[0]!.origin.x).toBeLessThan(y!.x + 0.03)
    expect(weather.strikes[0]!.origin.y).toBeGreaterThan(y!.y)

    weather.cast([actor('a', 'working', [agents[1]!, agents[2]!]), actor('b')])
    weather.event({ type: 'agent-ended', actorId: 'a', agent: agents[0]!, ok: false })
    expect(weather.arcs.at(-1)).toMatchObject({ color: RED })
    pass(8)
    expect([...weather.helpers.values()].map((helper) => helper.agent.id)).toEqual(['z', 'y'])
    // Who started it is gone, so it hangs from the thread.
    expect(weather.tie([...weather.helpers.values()][0]!).from.x).toBeCloseTo(weather.clouds.get('a')!.x * 1280)
  })

  it('has as many small clouds as fit, and lets the calls of the others come from the thread', () => {
    const agents = Array.from({ length: 30 }, (_, index) => agent(`s${index}`))
    const { weather } = storm([actor('a', 'working', agents), actor('b', 'working', agents)])
    expect(weather.helpers.size).toBeLessThanOrEqual(MAX_HELPERS)
    expect(weather.helpers.size).toBeGreaterThan(4)
    weather.event({ type: 'call', actorId: 'a', call: { ...call('test'), agentId: 's29' } })
    expect(weather.strikes[0]!.origin.x).toBeCloseTo(weather.clouds.get('a')!.x, 1)
  })
})
