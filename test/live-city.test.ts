import { describe, expect, it } from 'vitest'
import { BOX_NUMBERS, buildFrame, buildScenery, MATERIAL, Numbers, STREAK_NUMBERS } from '../src/renderer/live/city/build'
import { cameraMatrix, eyeAt, GROUND_BELOW, project, VIEW_HEIGHT } from '../src/renderer/live/city/camera'
import { CROWN, floorsFor, MAX_SIDE_TOWERS, SIGN_PIXELS, Skyline, tiersOf } from '../src/renderer/live/city/skyline'
import type { LiveActor, LiveAgent, LiveCall } from '../src/renderer/live/scene'

/** The same numbers every time. */
function dice(seed = 7): () => number {
  let state = seed
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}
const actor = (id: string, state: LiveActor['state'] = 'working', agents: LiveAgent[] = []): LiveActor => ({ id, title: id, state, calls: [], agents })
const agent = (id: string, by: string | null = null): LiveAgent => ({ id, name: `Ask ${id}`, by })
const call = (id: string, agentId: string | null = null, kind: LiveCall['kind'] = 'run'): LiveCall => ({ id, kind, label: `npm ${id}`, agentId })

function town(actors: LiveActor[], { calm = false, width = 1280, height = 820, seed = 7 } = {}) {
  const city = new Skyline(dice(seed), calm)
  city.resize(width, height)
  city.cast(actors)
  let time = 0
  const pass = (seconds: number): void => {
    for (const end = time + seconds; time < end - 1e-6;) { time += 0.02; city.step(time, 0.02) }
  }
  const start = (actorId: string, item: LiveCall): void => city.event({ type: 'call', actorId, call: item })
  const run = (actorId: string, item: LiveCall, ok = true): void => {
    start(actorId, item)
    city.event({ type: 'call-ended', actorId, call: item, ok })
  }
  const tower = (id: string) => [...city.towers.values()].find((item) => (item.agent?.id ?? item.id) === id)!
  const frame = () => {
    const [boxes, streaks] = [new Numbers(BOX_NUMBERS), new Numbers(STREAK_NUMBERS)]
    buildFrame(city, { time, width: width / height * VIEW_HEIGHT, calm, boxes, streaks })
    return { boxes, streaks }
  }
  pass(8)
  return { city, pass, run, start, tower, frame }
}

describe('the camera of the city', () => {
  it('drifts without ever moving the fronts of the towers on the stage', () => {
    for (const time of [0, 13, 40, 200]) {
      const matrix = cameraMatrix(eyeAt(time), 156)
      const front = project(matrix, [30, 25, 0])
      expect(front.x).toBeCloseTo(30 / 78, 5)
      expect(front.y).toBeCloseTo((25 + GROUND_BELOW) / 50 - 1, 5)
    }
    // What is behind them does move.
    const [one, other] = [0, 26].map((time) => project(cameraMatrix(eyeAt(time), 156), [30, 25, -100]).x)
    expect(Math.abs(one! - other!)).toBeGreaterThan(0.02)
  })

  it('shows the city upside down in the street', () => {
    const [up, down] = [cameraMatrix({ x: 3, y: 24 }, 156), cameraMatrix({ x: 3, y: 24 }, 156, true)]
    const [real, mirrored] = [project(up, [10, -8, -20]), project(down, [10, 8, -20])]
    expect(mirrored.x).toBeCloseTo(real.x, 5)
    expect(mirrored.y).toBeCloseTo(real.y, 5)
  })
})

describe('the city', () => {
  it('builds a floor for every call that is done, and none for one that failed', () => {
    const { city, pass, run, tower } = town([actor('a'), actor('b')])
    const before = tower('a').floors
    for (let index = 0; index < 5; index += 1) run('a', call(`c${index}`))
    run('a', call('bad'), false)
    pass(8)
    expect(tower('a').floors - before).toBeCloseTo(5, 1)
    expect(tower('b').floors).toBeCloseTo(before, 1)
    expect(city.captions().find((caption) => caption.id === 'a\ncount')?.text).toBe('5 done, 1 failed')
  })

  it.each([[1280, 820], [720, 480], [2560, 1300]])('keeps the highest tower and its name in a window of %i × %i, however much is done', (width, height) => {
    const { city, pass, run, tower } = town([actor('a'), actor('b')], { width, height })
    for (let index = 0; index < 400; index += 1) run('a', call(`c${index}`))
    pass(15)
    expect(city.names().get('a')!.y).toBeGreaterThan(120)
    expect(city.height(tower('a'))).toBeGreaterThan(city.height(tower('b')) * 1.5)
    expect(floorsFor(10, 401)).toBeGreaterThan(floorsFor(10, 400))
  })

  it('shows a call as long as it runs, and one that failed long enough to be seen', () => {
    const { city, pass, start } = town([actor('a')])
    for (let index = 0; index < 5; index += 1) start('a', call(`c${index}`))
    pass(30)
    expect(city.rooms).toHaveLength(5)
    for (const room of city.rooms) expect(city.glow(room)).toBe(1)
    city.event({ type: 'call-ended', actorId: 'a', call: call('c0'), ok: true })
    city.event({ type: 'call-ended', actorId: 'a', call: call('c1'), ok: false })
    expect(city.captions().find((caption) => caption.text === 'npm c1')).toMatchObject({ tone: 'failed', opacity: 1 })
    pass(4)
    expect(city.captions().map((caption) => caption.text)).not.toContain('npm c0')
    pass(6)
    expect(city.rooms).toHaveLength(3)
  })

  it('never lets two signs overlap or stand out of their tower, also while it grows and shrinks', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { city, pass, run, start, tower } = town([actor('a', 'working', [agent('x')]), actor('b')], { seed })
      for (let round = 0; round < 45; round += 1) {
        start('a', call(`long${round}`, round % 3 ? null : 'x'))
        run('a', call(`c${round}`))
        run('b', call(`b${round}`))
        pass(0.4)
        for (const id of ['a', 'b', 'x']) {
          const home = tower(id)
          const rooms = city.rooms.filter((room) => room.towerId === home.id).sort((one, two) => one.toY - two.toY)
          rooms.forEach((room, index) => {
            if (index > 0) expect(room.toY - city.sign).toBeGreaterThanOrEqual(rooms[index - 1]!.toY + city.unit * 0.99 - 1e-6)
            if (!city.built(home, room)) return
            // It lies in one part of the tower, and is as wide as that.
            const tier = tiersOf({ ...home, floors: home.toFloors }).find((part) => room.toY < part.to * city.unit)!
            expect(room.width).toBeLessThanOrEqual(tier.width + 1e-6)
          })
        }
      }
    }
  })

  it('gives a subagent a lower tower beside its thread, where its calls are made and count for both', () => {
    const { city, pass, run, tower } = town([actor('a', 'working', [agent('x'), agent('y'), agent('z', 'x')])])
    expect(tower('x').x).toBeGreaterThan(tower('a').x)
    expect(tower('y').x).toBeLessThan(tower('a').x)
    // One that a subagent started is on its side, and its bridge leads there.
    expect(tower('z').x).toBeGreaterThan(tower('x').x)
    expect(city.parent(tower('z'))).toBe(tower('x'))
    expect(city.parent(tower('x'))).toBe(tower('a'))
    run('a', call('test', 'y'))
    expect(city.rooms[0]!.towerId).toBe(tower('y').id)
    expect([tower('a').done, tower('y').done, tower('x').done]).toEqual([1, 1, 0])
    for (let index = 0; index < 60; index += 1) run('a', call(`c${index}`, 'y'))
    pass(10)
    expect(city.height(tower('y'))).toBeLessThan(city.height(tower('a')) * 0.63)
  })

  it('never moves a subagent to the other side, and takes its tower away once the light is back', () => {
    const agents = [agent('x'), agent('y')]
    const { city, pass, tower } = town([actor('a', 'working', agents)])
    city.cast([actor('a', 'working', [agents[1]!])])
    city.event({ type: 'agent-ended', actorId: 'a', agent: agents[0]!, ok: true })
    expect(city.pulses).toMatchObject([{ back: true, ok: true }])
    const standing = tower('x').floors
    pass(0.5)
    expect(tower('x').floors).toBe(standing)
    pass(8)
    expect(tower('x')).toBeUndefined()
    expect(tower('y').toX).toBeLessThan(tower('a').x)
  })

  it.each([[1280, 820], [720, 480], [2560, 1300]])('never lets towers or their names overlap in a window of %i × %i', (width, height) => {
    const many = Array.from({ length: 20 }, (_, index) => agent(`s${index}`))
    for (const actors of [
      [actor('a', 'working', many)],
      [actor('a', 'working', many), actor('b', 'working', many)],
      Array.from({ length: 8 }, (_, index) => actor(`t${index}`, 'working', index % 3 ? [] : many.slice(0, 3))),
    ]) {
      const { city } = town(actors, { width, height })
      const all = [...city.towers.values()].sort((one, two) => one.toX - two.toX)
      expect(all.filter((item) => item.agent).length).toBeLessThanOrEqual(MAX_SIDE_TOWERS)
      all.slice(1).forEach((item, index) => expect(item.toX - item.toWidth / 2).toBeGreaterThan(all[index]!.toX + all[index]!.toWidth / 2))
      expect(Math.max(...all.map((item) => Math.abs(item.toX) + item.toWidth / 2))).toBeLessThan(width / height * VIEW_HEIGHT / 2)
      const names = [...city.names().values()].sort((one, two) => one.x - two.x)
      names.slice(1).forEach((name, index) => expect(name.x - name.width / 2).toBeGreaterThan(names[index]!.x + names[index]!.width / 2))
      const signs = all.filter((item) => item.agent)
      signs.slice(1).forEach((item, index) => expect(item.toX - item.room / 2).toBeGreaterThanOrEqual(signs[index]!.toX + signs[index]!.room / 2))
    }
  })

  it('has the calls of a subagent without a tower made in its thread\'s', () => {
    const { city, start } = town([actor('a', 'working', Array.from({ length: 30 }, (_, index) => agent(`s${index}`)))])
    start('a', call('test', 's29'))
    expect(city.rooms[0]!.towerId).toBe('a')
  })

  it('sleeps when nobody works, and stands still when less motion is asked for', () => {
    const { city, pass } = town([actor('a')])
    expect(city.awake).toBeGreaterThan(0.9)
    city.cast([actor('a', 'done')])
    pass(15)
    expect(city.awake).toBeLessThan(0.01)

    const still = town([actor('b', 'working', [agent('x')])], { calm: true })
    still.start('b', call('test'))
    still.pass(0.1)
    const [names, captions] = [still.city.names(), still.city.captions()]
    expect(captions.find((caption) => caption.text === 'npm test')?.opacity).toBe(1)
    still.pass(20)
    expect([still.city.names(), still.city.captions()]).toEqual([names, captions])
  })
})

describe('what the city is built of', () => {
  const rows = (list: Numbers): number[][] => Array.from({ length: list.count }, (_, index) => [...list.data.subarray(index * list.per, (index + 1) * list.per)])

  it('is made of true numbers in every state, and of few enough things', () => {
    const { city, pass, run, start, frame } = town(Array.from({ length: 8 }, (_, index) => actor(`t${index}`, 'working', index < 4 ? [agent(`s${index}`), agent(`r${index}`, `s${index}`)] : [])))
    ;(['read', 'search', 'edit', 'run', 'web', 'other'] as const).forEach((kind, index) => start(`t${index}`, call(kind, null, kind)))
    run('t0', call('bad'), false)
    city.cast([actor('t0', 'waiting', [agent('s0')]), actor('t1', 'done'), actor('t2', 'failed'), ...Array.from({ length: 5 }, (_, index) => actor(`t${index + 3}`))])
    city.event({ type: 'agent-ended', actorId: 't1', agent: agent('s1'), ok: false })
    for (let moment = 0; moment < 40; moment += 1) {
      pass(0.15)
      const { boxes, streaks } = frame()
      for (const list of [boxes, streaks]) expect(rows(list).flat().every(Number.isFinite)).toBe(true)
      expect(boxes.count).toBeLessThan(1500)
      expect(streaks.count).toBeLessThan(2500)
    }
    const scenery = buildScenery(156)
    expect(rows(scenery.boxes).flat().every(Number.isFinite)).toBe(true)
    expect(scenery.boxes.count).toBeLessThan(2000)
  })

  it('has every sign in front of its tower and as high as its words need', () => {
    const { city, pass, run, start, frame, tower } = town([actor('a')])
    run('a', call('one'))
    start('a', call('test'))
    pass(9)
    const signs = rows(frame().boxes).filter((row) => row[6] === MATERIAL.panel)
    expect(signs).toHaveLength(2)
    for (const [x, y, z, , high, deep] of signs) {
      expect(x).toBeCloseTo(tower('a').x, 3)
      expect(z! + deep! / 2).toBeGreaterThan(0.2)
      expect(high! * city.scale).toBeCloseTo(SIGN_PIXELS, 3)
      // The words are on it: they begin right under its upper edge.
      const top = (VIEW_HEIGHT - GROUND_BELOW - (y! + high!)) * city.scale
      expect(city.captions().some((caption) => Math.abs(caption.y - top - 1.5) < 0.1)).toBe(true)
    }
    expect(CROWN).toBeGreaterThan(3)
  })

  it('keeps the cars of a lane apart', () => {
    const { pass, frame } = town([actor('a')])
    for (let moment = 0; moment < 30; moment += 1) {
      pass(1.7)
      const lanes = new Map<number, Array<[number, number]>>()
      for (const [x, y, z, wide] of rows(frame().boxes)) {
        if (y !== undefined && y > 0.1 && y < 0.3 && z! > 14 && z! < 40) lanes.set(z!, [...lanes.get(z!) ?? [], [x!, wide!]])
      }
      for (const cars of lanes.values()) {
        cars.sort((one, two) => one[0] - two[0])
        cars.slice(1).forEach(([x, wide], index) => expect(x - wide / 2).toBeGreaterThan(cars[index]![0] + cars[index]![1] / 2))
      }
    }
  })
})
