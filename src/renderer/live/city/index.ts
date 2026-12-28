import { stageCanvas } from '../canvas'
import type { LivePerformance, LiveStage } from '../scene'
import { BOX_NUMBERS, buildFrame, buildScenery, Numbers, skyLights, STREAK_NUMBERS, streetLights } from './build'
import { eyeAt, VIEW_HEIGHT } from './camera'
import { CityRenderer } from './renderer'
import { MAX_SKY_LIGHTS, MAX_STREET_LIGHTS } from './shaders'
import { NAME_PIXELS, Skyline } from './skyline'

/** The most pixels that are drawn; a bigger screen gets them enlarged. */
const MAX_PIXELS = 2_400_000

/**
 * The city at night. Every thread is a tower that grows a floor with each call that is done, and a call lights a floor
 * for as long as it runs. A subagent has a tower of its own beside it, joined by a bridge.
 */
export function createCity({ host, calm, fail }: LiveStage, random: () => number = Math.random): LivePerformance {
  const canvas = stageCanvas()
  const renderer = new CityRenderer(canvas, random)
  const lost = (): void => fail(new Error('The graphics card stopped drawing the scene.'))
  canvas.addEventListener('webglcontextlost', lost)
  host.append(canvas)

  const city = new Skyline(random, calm)
  const boxes = new Numbers(BOX_NUMBERS, 1024)
  const streaks = new Numbers(STREAK_NUMBERS, 2048)
  let scenery = buildScenery(1)
  let size = { width: 1, height: 1, ratio: 1 }
  let detail = 1

  const fit = (): void => {
    const { width, height, ratio } = size
    const by = Math.min(Math.min(ratio, 2) * (0.35 + 0.65 * detail), Math.sqrt(MAX_PIXELS * detail / (width * height)))
    renderer.resize(Math.max(8, Math.round(width * by)), Math.max(8, Math.round(height * by)), detail > 0.7 ? 4 : detail > 0.5 ? 2 : 0)
  }

  return {
    resize: (width, height, ratio) => {
      size = { width, height, ratio }
      city.resize(width, height)
      scenery = buildScenery(width / height * VIEW_HEIGHT)
      renderer.setScenery(scenery.boxes)
      fit()
    },
    cast: (actors) => city.cast(actors),
    event: (event) => city.event(event),
    setDetail: (next) => {
      detail = next
      fit()
    },
    frame: (time, dt) => {
      city.step(time, dt)
      // Without movement the sky and the street stand still too.
      const now = calm ? 40 : time + 40
      const width = size.width / size.height * VIEW_HEIGHT
      buildFrame(city, { time: now, width, calm, boxes, streaks })
      for (const [x, y, z] of scenery.beacons) {
        const lit = calm ? 0.6 : Math.max(0, Math.sin(now * 1.5 + x * 3)) ** 4
        const wide = 0.42 * (145 - z) / 190
        if (lit > 0.01) streaks.add(x, y, z + 0.3, x, y, z + 0.3, wide, wide, 1, 0.02, 0.016, 2.6 * lit, 2.6 * lit, 0)
      }
      const names = city.names()
      const unit = size.height / VIEW_HEIGHT
      renderer.draw({
        eye: calm ? { x: 0, y: 24 } : eyeAt(time),
        width,
        time: now,
        awake: city.awake,
        rain: calm ? 0 : city.awake * (0.5 + 0.5 * city.bustle),
        floorHeight: city.unit,
        boxes,
        streaks,
        street: streetLights(city, MAX_STREET_LIGHTS),
        sky: skyLights(city, width, MAX_SKY_LIGHTS),
        names: [...names.values()].map((name) => [name.x / unit, (size.height - name.y + NAME_PIXELS * 0.42) / unit, Math.min(name.width, 190) * 0.62 / unit, NAME_PIXELS * 0.72 / unit]),
      })
      return { names, captions: city.captions() }
    },
    dispose: () => {
      canvas.removeEventListener('webglcontextlost', lost)
      renderer.dispose()
      host.replaceChildren()
    },
  }
}
