import type { LivePerformance, LivePoint, LiveStage } from '../scene'
import { Painter } from './paint'
import { MAX_CLOUDS, MAX_LIGHTS, MAX_RINGS, Sky } from './sky'
import { NAME_Y, Weather } from './weather'

/** The most pixels the shader draws; the clouds are soft, so a big screen gets them enlarged. */
const MAX_SKY_PIXELS = 1_300_000
/** The height of the pictures of soft light handed to the shader. */
const GLOW_HEIGHT = 420
/** The names stay under the window's own buttons. */
const NAME_TOP = 60

/**
 * The storm. Every thread is a cloud and every tool call a bolt from it, whose place on the water glows as long as the
 * call runs. A subagent is a small cloud of its own, tied to the one it came from. A thread that needs the person has a bolt that hangs unfinished; a finished one clears into a star.
 */
export function createStorm({ host, calm, fail }: LiveStage, random: () => number = Math.random): LivePerformance {
  const layer = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'
    return canvas
  }
  const plain = (canvas: HTMLCanvasElement, alpha: boolean): CanvasRenderingContext2D => {
    const context = canvas.getContext('2d', { alpha })
    if (!context) throw new Error('No canvas is available.')
    return context
  }
  const skyCanvas = layer()
  const frontCanvas = layer()
  const glow = plain(document.createElement('canvas'), false)
  const mirror = plain(document.createElement('canvas'), false)
  const front = plain(frontCanvas, true)
  const sky = new Sky(skyCanvas, random)
  const lost = (): void => fail(new Error('The graphics card stopped drawing the scene.'))
  skyCanvas.addEventListener('webglcontextlost', lost)
  host.append(skyCanvas, frontCanvas)

  const weather = new Weather(random, calm)
  const painter = new Painter(weather, random, calm)
  let size = { width: 1, height: 1, ratio: 1 }
  let detail = 1

  const fit = (): void => {
    const { width, height, ratio } = size
    const wanted = Math.min(ratio, 1.25) * detail
    const scale = Math.min(wanted, Math.sqrt(MAX_SKY_PIXELS * detail / (width * height)))
    const set = (canvas: HTMLCanvasElement, by: number): void => {
      canvas.width = Math.max(1, Math.round(width * by))
      canvas.height = Math.max(1, Math.round(height * by))
    }
    set(skyCanvas, scale)
    set(frontCanvas, Math.min(2, ratio))
    set(glow.canvas, GLOW_HEIGHT / height)
    set(mirror.canvas, GLOW_HEIGHT / height)
  }
  /** Lets a context draw in CSS pixels, whatever its canvas has. */
  const inPixels = (context: CanvasRenderingContext2D): CanvasRenderingContext2D => {
    context.setTransform(context.canvas.width / size.width, 0, 0, context.canvas.height / size.height, 0, 0)
    return context
  }

  return {
    resize: (width, height, ratio) => {
      size = { width, height, ratio }
      weather.resize(width, height)
      fit()
    },
    cast: (actors) => weather.cast(actors),
    event: (event) => weather.event(event),
    setDetail: (next) => {
      detail = next
      fit()
    },
    frame: (time, dt) => {
      const { width, height } = size
      weather.step(time, dt)
      painter.glow(inPixels(glow), width, height, time)
      painter.mirror(inPixels(mirror), width, height, time)
      painter.front(inPixels(front), width, height, time)
      const clouds = [...weather.clouds.values()]
      sky.draw({
        // Without movement the sky stands still too.
        time: calm ? 40 : time + 40,
        cover: weather.cover,
        rain: calm ? 0 : weather.rain,
        // Those that are on their way out make room first.
        clouds: clouds.sort((a, b) => b.mass - a.mass).slice(0, MAX_CLOUDS),
        puffs: [...weather.helpers.values()].sort((a, b) => b.mass - a.mass),
        lights: weather.lights(MAX_LIGHTS),
        rings: calm ? [] : weather.landings
          .map(({ x, depth, start, power }) => ({ x, depth, age: time - start, strength: power }))
          .filter(({ age }) => age > 0 && age < 4)
          .slice(-MAX_RINGS),
        glow: glow.canvas,
        mirror: mirror.canvas,
      })
      const names = new Map<string, LivePoint>()
      for (const cloud of clouds) if (!cloud.leaving) names.set(cloud.id, { x: cloud.x * width, y: Math.max(NAME_TOP, NAME_Y * height) })
      return { names, captions: weather.captions() }
    },
    dispose: () => {
      skyCanvas.removeEventListener('webglcontextlost', lost)
      sky.dispose()
      host.replaceChildren()
    },
  }
}
