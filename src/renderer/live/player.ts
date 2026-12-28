import type { LiveActor, LiveEvent, LivePerformance, LiveScene, LiveStage, LiveWords } from './scene'

export interface LivePlayerOptions {
  scene: LiveScene
  /** The element the scene fills. */
  stage: HTMLElement
  /** The element the captions are put in, over the stage. */
  captions: HTMLElement
  /** The element with an actor's name, once there is one. */
  name: (actorId: string) => HTMLElement | null
  calm: boolean
  /** The scene could not be shown. */
  onFail: (error: Error) => void
}

/** How often a frame is drawn when the system asks for less motion. */
const CALM_FRAME_MS = 500
/** Frames slower than this on average make the scene draw less. */
const SLOW_FRAME_MS = 24
const SAMPLE_FRAMES = 45
const MIN_DETAIL = 0.4
/** A scene that lost its graphics is started again this often before the view gives up. */
const RESTARTS = 2

/**
 * Plays a scene: loads it, gives it its size, the cast and the events, asks it for frames while the window can be seen,
 * and puts the names and captions where it says. Everything a scene would otherwise have to do itself is here.
 */
export class LivePlayer {
  private performance: LivePerformance | null = null
  private actors: readonly LiveActor[] = []
  private size = { width: 0, height: 0 }
  private readonly captionElements = new Map<string, HTMLElement>()
  private readonly observer: ResizeObserver | null
  private host: HTMLElement | null = null
  private request = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private last: number | null = null
  private time = 0
  private detail = 1
  private sample = { frames: 0, ms: 0 }
  private restarts = 0
  private disposed = false

  constructor(private readonly options: LivePlayerOptions) {
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure())
    this.observer?.observe(options.stage)
    document.addEventListener('visibilitychange', this.onVisibility)
    void this.start()
  }

  cast(actors: readonly LiveActor[]): void {
    this.actors = actors
    this.guard((performance) => performance.cast(actors))
  }

  event(event: LiveEvent): void {
    this.guard((performance) => performance.event(event))
  }

  dispose(): void {
    this.disposed = true
    this.observer?.disconnect()
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.stop()
  }

  private async start(): Promise<void> {
    try {
      const create = await this.options.scene.load()
      if (this.disposed) return
      const host = document.createElement('div')
      host.style.cssText = 'position:absolute;inset:0;overflow:hidden'
      this.options.stage.append(host)
      this.host = host
      const stage: LiveStage = {
        host,
        calm: this.options.calm,
        // Only the scene that is playing can fail; one that was put away has nothing more to say.
        fail: (error) => { if (this.host === host) this.failed(error) },
      }
      this.performance = create(stage)
      this.size = { width: 0, height: 0 }
      this.measure()
      this.guard((performance) => {
        performance.setDetail?.(this.detail)
        performance.cast(this.actors)
      })
      this.schedule()
    } catch (error) {
      this.giveUp(error)
    }
  }

  private stop(): void {
    cancelAnimationFrame(this.request)
    clearTimeout(this.timer)
    this.last = null
    const { performance } = this
    this.performance = null
    try {
      performance?.dispose()
    } catch (error) {
      console.error('A live scene did not end cleanly:', error)
    }
    this.host?.remove()
    this.host = null
    for (const element of this.captionElements.values()) element.remove()
    this.captionElements.clear()
  }

  private failed(error: unknown): void {
    if (this.disposed) return
    if (this.restarts >= RESTARTS) return this.giveUp(error)
    this.restarts += 1
    this.stop()
    void this.start()
  }

  private giveUp(error: unknown): void {
    this.stop()
    if (!this.disposed) this.options.onFail(error instanceof Error ? error : new Error(String(error)))
  }

  private guard(work: (performance: LivePerformance) => void): void {
    if (!this.performance) return
    try {
      work(this.performance)
    } catch (error) {
      this.failed(error)
    }
  }

  private measure(): void {
    const { clientWidth: width, clientHeight: height } = this.options.stage
    if (width === 0 || height === 0 || (width === this.size.width && height === this.size.height)) return
    this.size = { width, height }
    this.guard((performance) => performance.resize(width, height, window.devicePixelRatio || 1))
  }

  private readonly onVisibility = (): void => {
    // The time away is no time for the scene.
    this.last = null
    if (!document.hidden) this.schedule()
  }

  private schedule(): void {
    cancelAnimationFrame(this.request)
    clearTimeout(this.timer)
    if (!this.performance || document.hidden) return
    if (this.options.calm) this.timer = setTimeout(() => this.tick(performance.now()), this.last === null ? 0 : CALM_FRAME_MS)
    else this.request = requestAnimationFrame(this.tick)
  }

  private readonly tick = (now: number): void => {
    const elapsed = this.last === null ? 0 : now - this.last
    this.last = now
    // After a stall the scene goes on from where it was instead of jumping ahead.
    const dt = Math.min(this.options.calm ? 1 : 0.1, elapsed / 1000)
    this.time += dt
    if (this.size.width > 0) this.guard((performance) => this.place(performance.frame(this.time, dt)))
    this.adapt(elapsed)
    this.schedule()
  }

  /** Less detail when frames take long, never more again, so it does not go back and forth. */
  private adapt(elapsed: number): void {
    if (this.options.calm || elapsed <= 0 || elapsed > 500) return
    this.sample.frames += 1
    this.sample.ms += elapsed
    if (this.sample.frames < SAMPLE_FRAMES) return
    const slow = this.sample.ms / this.sample.frames > SLOW_FRAME_MS
    this.sample = { frames: 0, ms: 0 }
    if (!slow || this.detail <= MIN_DETAIL) return
    this.detail = Math.max(MIN_DETAIL, this.detail - 0.2)
    this.guard((performance) => performance.setDetail?.(this.detail))
  }

  private place({ names, captions }: LiveWords): void {
    for (const actor of this.actors) {
      const element = this.options.name(actor.id)
      if (!element) continue
      const at = names.get(actor.id)
      element.style.visibility = at ? 'visible' : 'hidden'
      if (at) element.style.maxWidth = at.width === undefined ? '' : `${Math.round(at.width)}px`
      if (at) element.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, ${at.above ? '-100%' : '0'})`
    }
    const shown = new Set<string>()
    for (const caption of captions) {
      shown.add(caption.id)
      let element = this.captionElements.get(caption.id)
      if (!element) {
        element = document.createElement('span')
        element.className = 'live-caption'
        element.dataset.testid = 'live-caption'
        this.captionElements.set(caption.id, element)
        this.options.captions.append(element)
      }
      if (element.textContent !== caption.text) element.textContent = caption.text
      element.dataset.tone = caption.tone
      if (caption.name) element.dataset.name = ''
      element.style.maxWidth = caption.width === undefined ? '' : `${Math.round(caption.width)}px`
      element.style.opacity = caption.opacity.toFixed(2)
      element.style.transform = `translate(${caption.x.toFixed(1)}px, ${caption.y.toFixed(1)}px) translateX(-50%)`
    }
    for (const [id, element] of this.captionElements) {
      if (shown.has(id)) continue
      element.remove()
      this.captionElements.delete(id)
    }
  }
}
