import { BOX_NUMBERS, STREAK_NUMBERS, type Numbers } from './build'
import { cameraMatrix, VIEW_HEIGHT, type Eye } from './camera'
import {
  BOX_FRAGMENT, BOX_VERTEX, FILM_FRAGMENT, GROW_FRAGMENT, MAX_SKY_LIGHTS, MAX_STREET_LIGHTS, MIST_FRAGMENT, MIST_VERTEX, RAIN_FRAGMENT, RAIN_VERTEX,
  SCREEN_VERTEX, SHRINK_FRAGMENT, SKY_FRAGMENT, SKY_VERTEX, STREAK_FRAGMENT, STREAK_VERTEX, STREET_FRAGMENT, STREET_VERTEX,
} from './shaders'

type Gl = WebGL2RenderingContext

export interface Lights {
  places: number[][]
  colors: number[][]
}

export interface CityFrame {
  eye: Eye
  /** The width of the stage in the city's units. */
  width: number
  time: number
  awake: number
  rain: number
  floorHeight: number
  boxes: Numbers
  streaks: Numbers
  street: Lights
  sky: Lights
  /** Where names are: their middles and how far they reach to the sides and up, in the city's units from the stage's lower left. */
  names: number[][]
}

/** A shader program with the places of what it is told. */
class Program {
  readonly program: WebGLProgram
  private readonly places = new Map<string, WebGLUniformLocation | null>()

  constructor(private readonly gl: Gl, vertex: string, fragment: string, inputs: readonly string[]) {
    const program = gl.createProgram()
    if (!program) throw new Error('The graphics card gave no program.')
    this.program = program
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('The graphics card gave no shader.')
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? 'The city could not be compiled.')
      gl.attachShader(program, shader)
    }
    inputs.forEach((name, index) => gl.bindAttribLocation(program, index, name))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) || 'The city could not be linked.')
  }

  use(uniforms: Readonly<Record<string, number | number[] | Float32Array>>): void {
    const { gl } = this
    gl.useProgram(this.program)
    for (const [name, value] of Object.entries(uniforms)) {
      const place = this.place(name)
      if (typeof value === 'number') gl.uniform1f(place, value)
      else if (value instanceof Float32Array) gl.uniformMatrix4fv(place, false, value)
      else if (value.length === 2) gl.uniform2fv(place, value)
      else gl.uniform3fv(place, value)
    }
  }

  /** Tells which picture is on which unit. */
  picture(name: string, unit: number): void {
    this.gl.uniform1i(this.place(name), unit)
  }

  list(name: string, per: 3 | 4, count: number, entries: readonly number[][]): void {
    const values = new Float32Array(count * per)
    entries.slice(0, count).forEach((entry, index) => values.set(entry, index * per))
    this.gl[per === 3 ? 'uniform3fv' : 'uniform4fv'](this.place(name), values)
  }

  private place(name: string): WebGLUniformLocation | null {
    let place = this.places.get(name)
    if (place === undefined) this.places.set(name, place = this.gl.getUniformLocation(this.program, name))
    return place
  }
}

/** Things of one kind that are drawn all at once: a shape, and a buffer that says where and how for each. */
interface Crowd {
  array: WebGLVertexArrayObject
  buffer: WebGLBuffer
  size: number
}

interface Target {
  frame: WebGLFramebuffer
  picture: WebGLTexture
  width: number
  height: number
}

/** The banks of mist between the rows of houses: how far back, half their width, height, and how thick. */
const MIST = new Float32Array([-15, 300, 11, 0.34, -30, 320, 20, 0.4, -92, 420, 40, 0.42, -166, 560, 60, 0.42])
const BLOOMS = 6
const DROPS = 1500

const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]].flat()

function cube(): number[] {
  const numbers: number[] = []
  for (let axis = 0; axis < 3; axis += 1) {
    for (const side of [-1, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3]
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) {
        const corner = [0, 0, 0]
        corner[axis] = side / 2
        corner[u] = a / 2
        corner[v] = b / 2
        const normal = [0, 0, 0]
        normal[axis] = side
        numbers.push(...corner, ...normal)
      }
    }
  }
  return numbers
}

/**
 * Draws the city with the graphics card: first upside down and small, for the wet street to show, then as it is seen;
 * then the glow around bright things and the look of film. Light is reckoned in true amounts until the last step.
 */
export class CityRenderer {
  private readonly gl: Gl
  private readonly programs: Record<'sky' | 'box' | 'street' | 'streak' | 'rain' | 'mist' | 'shrink' | 'grow' | 'film', Program>
  private readonly screen: WebGLVertexArrayObject
  private readonly scenery: Crowd
  private readonly boxes: Crowd
  private readonly streaks: Crowd
  private readonly mist: Crowd
  private readonly noise: WebGLTexture
  private readonly deep: boolean
  private sceneryCount = 0
  private main: Target | null = null
  private soft: { frame: WebGLFramebuffer; buffers: WebGLRenderbuffer[] } | null = null
  private mirror: (Target & { depth: WebGLRenderbuffer }) | null = null
  private blooms: Target[] = []

  constructor(private readonly canvas: HTMLCanvasElement, random: () => number) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL 2 is not available.')
    this.gl = gl
    // Light brighter than white needs a deeper picture; a card without it still shows everything, with less glow.
    this.deep = Boolean(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'))
    const corner = ['corner']
    this.programs = {
      sky: new Program(gl, SKY_VERTEX, SKY_FRAGMENT, corner),
      box: new Program(gl, BOX_VERTEX, BOX_FRAGMENT, ['corner', 'side', 'foot', 'size', 'make', 'tint', 'turn']),
      street: new Program(gl, STREET_VERTEX, STREET_FRAGMENT, corner),
      streak: new Program(gl, STREAK_VERTEX, STREAK_FRAGMENT, ['corner', 'from', 'to', 'width', 'tint', 'power', 'softer']),
      rain: new Program(gl, RAIN_VERTEX, RAIN_FRAGMENT, corner),
      mist: new Program(gl, MIST_VERTEX, MIST_FRAGMENT, ['corner', 'bank']),
      shrink: new Program(gl, SCREEN_VERTEX, SHRINK_FRAGMENT, corner),
      grow: new Program(gl, SCREEN_VERTEX, GROW_FRAGMENT, corner),
      film: new Program(gl, SCREEN_VERTEX, FILM_FRAGMENT, corner),
    }
    const flat = this.buffer(new Float32Array(CORNERS))
    const block = this.buffer(new Float32Array(cube()))
    this.screen = this.array(flat, [2])
    this.scenery = this.crowd(block, [3, 3], [3, 3, 4, 4, 1])
    this.boxes = this.crowd(block, [3, 3], [3, 3, 4, 4, 1])
    this.streaks = this.crowd(flat, [2], [3, 3, 2, 3, 2, 1])
    this.mist = this.crowd(flat, [2], [4])
    this.fill(this.mist, MIST, gl.STATIC_DRAW)
    this.noise = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.noise)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from({ length: 256 * 256 }, () => Math.floor(random() * 256)))
    this.filter(gl.LINEAR, gl.REPEAT)
  }

  setScenery(boxes: Numbers): void {
    this.fill(this.scenery, boxes.data.subarray(0, boxes.count * BOX_NUMBERS), this.gl.STATIC_DRAW)
    this.sceneryCount = boxes.count
  }

  /** The size of the picture in pixels, and how many points of each pixel are looked at to smooth the edges. */
  resize(width: number, height: number, samples: number): void {
    const { gl } = this
    this.free()
    this.canvas.width = width
    this.canvas.height = height
    this.main = this.target(width, height)
    const color = gl.createRenderbuffer()!
    const depth = gl.createRenderbuffer()!
    const frame = gl.createFramebuffer()!
    const most = Math.min(samples, gl.getParameter(gl.MAX_SAMPLES) as number, this.samplesOf())
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    gl.bindRenderbuffer(gl.RENDERBUFFER, color)
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, most, this.deep ? gl.RGBA16F : gl.RGBA8, width, height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color)
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth)
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, most, gl.DEPTH_COMPONENT24, width, height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth)
    this.soft = { frame, buffers: [color, depth] }
    this.checkFrame()

    const [small, low] = [Math.max(2, width >> 1), Math.max(2, height >> 1)]
    const target = this.target(small, low, true)
    const mirrorDepth = gl.createRenderbuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame)
    gl.bindRenderbuffer(gl.RENDERBUFFER, mirrorDepth)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, small, low)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, mirrorDepth)
    this.mirror = { ...target, depth: mirrorDepth }
    for (let level = 1; level <= BLOOMS && Math.min(width, height) >> level > 3; level += 1) this.blooms.push(this.target(width >> level, height >> level))
  }

  draw(frame: CityFrame): void {
    const { gl, main, soft, mirror } = this
    if (!main || !soft || !mirror || gl.isContextLost()) return
    this.fill(this.boxes, frame.boxes.data.subarray(0, frame.boxes.count * BOX_NUMBERS), gl.DYNAMIC_DRAW)
    this.fill(this.streaks, frame.streaks.data.subarray(0, frame.streaks.count * STREAK_NUMBERS), gl.DYNAMIC_DRAW)

    // What the wet street shows. Only its lower part is ever looked at.
    gl.bindFramebuffer(gl.FRAMEBUFFER, mirror.frame)
    gl.viewport(0, 0, mirror.width, mirror.height)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, mirror.width, Math.ceil(mirror.height * 0.5))
    this.world(frame, true, mirror)
    gl.disable(gl.SCISSOR_TEST)
    this.picture(1, mirror.picture)
    gl.generateMipmap(gl.TEXTURE_2D)

    gl.bindFramebuffer(gl.FRAMEBUFFER, soft.frame)
    gl.viewport(0, 0, main.width, main.height)
    this.world(frame, false, main)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, soft.frame)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, main.frame)
    gl.blitFramebuffer(0, 0, main.width, main.height, 0, 0, main.width, main.height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT])
    this.finish(main, frame)
  }

  dispose(): void {
    this.free()
    // The terminals draw with WebGL too, and a page only has so many contexts: this one is given back at once.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  /** Everything in the city, as it is or upside down. */
  private world(frame: CityFrame, mirrored: boolean, size: { width: number; height: number }): void {
    const { gl, programs } = this
    const view = cameraMatrix(frame.eye, frame.width, mirrored)
    const common = { eye: [frame.eye.x, frame.eye.y, 145], stage: [frame.width, VIEW_HEIGHT], time: frame.time % 3600, awake: frame.awake, rain: frame.rain, flip: mirrored ? -1 : 1 }
    this.picture(0, this.noise)
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    gl.clearDepth(1)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    // Nearest first, so that what is behind the towers is not worked out at all; the sky last, where nothing is.
    programs.box.use({ ...common, view, floorHeight: frame.floorHeight })
    programs.box.picture('noise', 0)
    this.many(this.boxes, gl.TRIANGLES, 36, frame.boxes.count)
    this.many(this.scenery, gl.TRIANGLES, 36, this.sceneryCount)
    if (!mirrored) {
      programs.street.use({ ...common, view, screen: [size.width, size.height], stageWide: frame.width * 2.6 })
      programs.street.picture('noise', 0)
      programs.street.picture('mirror', 1)
      programs.street.list('pools', 4, MAX_STREET_LIGHTS, frame.street.places)
      programs.street.list('poolColors', 3, MAX_STREET_LIGHTS, frame.street.colors)
      this.cover()
    }
    programs.sky.use(common)
    programs.sky.picture('noise', 0)
    programs.sky.list('lamps', 4, MAX_SKY_LIGHTS, frame.sky.places)
    programs.sky.list('lampColors', 3, MAX_SKY_LIGHTS, frame.sky.colors)
    this.cover()

    // Mist and light lie over what is solid and hide nothing.
    gl.depthMask(false)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    if (!mirrored) {
      programs.mist.use({ ...common, view })
      programs.mist.picture('noise', 0)
      this.many(this.mist, gl.TRIANGLE_STRIP, 4, MIST.length / 4)
    }
    programs.streak.use({ ...common, view })
    programs.streak.picture('noise', 0)
    this.many(this.streaks, gl.TRIANGLE_STRIP, 4, frame.streaks.count)
    if (!mirrored && frame.rain > 0.02) {
      programs.rain.use({ ...common, view })
      gl.bindVertexArray(this.screen)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.round(DROPS * frame.rain * Math.min(2, frame.width / 156)))
    }
    gl.depthMask(true)
  }

  /** The glow around bright things, from ever smaller pictures, and the last step to the screen. */
  private finish(main: Target, { time, width, names }: CityFrame): void {
    const { gl, programs, blooms } = this
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    let from = main
    for (const bloom of blooms) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloom.frame)
      gl.viewport(0, 0, bloom.width, bloom.height)
      this.picture(0, from.picture)
      programs.shrink.use({ texel: [1 / from.width, 1 / from.height], first: from === main ? 1 : 0 })
      programs.shrink.picture('from', 0)
      this.cover()
      from = bloom
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    for (let level = blooms.length - 1; level > 0; level -= 1) {
      const [small, large] = [blooms[level]!, blooms[level - 1]!]
      gl.bindFramebuffer(gl.FRAMEBUFFER, large.frame)
      gl.viewport(0, 0, large.width, large.height)
      this.picture(0, small.picture)
      programs.grow.use({ texel: [1 / small.width, 1 / small.height], share: 0.72 })
      programs.grow.picture('from', 0)
      this.cover()
    }
    gl.disable(gl.BLEND)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, main.width, main.height)
    this.picture(0, main.picture)
    this.picture(1, blooms[0]?.picture ?? main.picture)
    this.picture(2, this.noise)
    programs.film.use({ time: time % 3600, stage: [width, VIEW_HEIGHT] })
    programs.film.list('names', 4, MAX_SKY_LIGHTS, names)
    programs.film.picture('from', 0)
    programs.film.picture('bloom', 1)
    programs.film.picture('noise', 2)
    this.cover()
  }

  private cover(): void {
    this.gl.bindVertexArray(this.screen)
    this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4)
  }

  private many(crowd: Crowd, shape: number, corners: number, count: number): void {
    if (count === 0) return
    this.gl.bindVertexArray(crowd.array)
    this.gl.drawArraysInstanced(shape, 0, corners, count)
  }

  private picture(unit: number, picture: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit)
    this.gl.bindTexture(this.gl.TEXTURE_2D, picture)
  }

  private buffer(numbers: Float32Array): WebGLBuffer {
    const buffer = this.gl.createBuffer()
    if (!buffer) throw new Error('The graphics card gave no memory.')
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer)
    this.gl.bufferData(this.gl.ARRAY_BUFFER, numbers, this.gl.STATIC_DRAW)
    return buffer
  }

  private array(shape: WebGLBuffer, parts: readonly number[], each?: { buffer: WebGLBuffer; parts: readonly number[] }): WebGLVertexArrayObject {
    const { gl } = this
    const array = gl.createVertexArray()
    if (!array) throw new Error('The graphics card gave no memory.')
    gl.bindVertexArray(array)
    let index = 0
    for (const [buffer, sizes, every] of [[shape, parts, 0], ...(each ? [[each.buffer, each.parts, 1] as const] : [])] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      const stride = sizes.reduce((sum, size) => sum + size, 0) * 4
      let offset = 0
      for (const size of sizes) {
        gl.enableVertexAttribArray(index)
        gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride, offset)
        gl.vertexAttribDivisor(index, every)
        offset += size * 4
        index += 1
      }
    }
    gl.bindVertexArray(null)
    return array
  }

  private crowd(shape: WebGLBuffer, parts: readonly number[], each: readonly number[]): Crowd {
    const buffer = this.buffer(new Float32Array(each.reduce((sum, size) => sum + size, 0)))
    return { buffer, array: this.array(shape, parts, { buffer, parts: each }), size: 0 }
  }

  private fill(crowd: Crowd, numbers: Float32Array, use: number): void {
    const { gl } = this
    gl.bindBuffer(gl.ARRAY_BUFFER, crowd.buffer)
    if (numbers.length > crowd.size) {
      crowd.size = Math.ceil(numbers.length * 1.5)
      gl.bufferData(gl.ARRAY_BUFFER, crowd.size * 4, use)
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, numbers)
  }

  private target(width: number, height: number, levels = false): Target {
    const { gl } = this
    const picture = gl.createTexture()!
    this.picture(0, picture)
    const [inside, type] = this.deep ? [gl.RGBA16F, gl.HALF_FLOAT] : [gl.RGBA8, gl.UNSIGNED_BYTE]
    gl.texImage2D(gl.TEXTURE_2D, 0, inside, width, height, 0, gl.RGBA, type, null)
    if (levels) gl.generateMipmap(gl.TEXTURE_2D)
    this.filter(levels ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.CLAMP_TO_EDGE)
    const frame = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0)
    this.checkFrame()
    return { frame, picture, width, height }
  }

  private checkFrame(): void {
    const { gl } = this
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('The graphics card cannot draw the city.')
  }

  private samplesOf(): number {
    const { gl } = this
    const known = gl.getInternalformatParameter(gl.RENDERBUFFER, this.deep ? gl.RGBA16F : gl.RGBA8, gl.SAMPLES) as Int32Array | null
    return known?.[0] ?? 0
  }

  private filter(small: number, wrap: number): void {
    const { gl } = this
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, small)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
  }

  private free(): void {
    const { gl } = this
    for (const target of [this.main, this.mirror, ...this.blooms]) {
      if (!target) continue
      gl.deleteFramebuffer(target.frame)
      gl.deleteTexture(target.picture)
    }
    if (this.mirror) gl.deleteRenderbuffer(this.mirror.depth)
    if (this.soft) {
      gl.deleteFramebuffer(this.soft.frame)
      for (const buffer of this.soft.buffers) gl.deleteRenderbuffer(buffer)
    }
    this.main = this.soft = this.mirror = null
    this.blooms = []
  }
}
