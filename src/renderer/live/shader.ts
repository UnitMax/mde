/** Random numbers and smooth noise for a scene's shader. */
export const NOISE = `uniform sampler2D noise;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
// Smooth noise from one read of a small picture of random dots.
float soft(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return texture2D(noise,(i+f+.5)/256.).r;}
float cloudy(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*soft(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return s;}`

export type UniformValue = number | { per: number; values: Float32Array }

/** The values of an array in a shader: at most `count` entries of `per` numbers, the rest of them 0. */
export function uniformList(count: number, per: number, entries: readonly (readonly number[])[]): UniformValue {
  const values = new Float32Array(count * per)
  entries.slice(0, count).forEach((entry, index) => values.set(entry, index * per))
  return { per, values }
}

const VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const made = gl.createShader(type)
  if (!made) throw new Error('The graphics card gave no shader.')
  gl.shaderSource(made, source)
  gl.compileShader(made)
  if (!gl.getShaderParameter(made, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(made) ?? 'The scene could not be compiled.')
  return made
}

/**
 * A canvas filled by one fragment shader. The shader is told its `size` in pixels, has a picture of random dots in
 * `noise` (see `NOISE`), and gets other canvases as pictures.
 */
export class ShaderCanvas {
  private readonly gl: WebGLRenderingContext
  private readonly program: WebGLProgram
  private readonly places = new Map<string, WebGLUniformLocation | null>()

  constructor(private readonly canvas: HTMLCanvasElement, fragment: string, private readonly pictures: readonly string[], random: () => number) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL is not available.')
    this.gl = gl
    const program = gl.createProgram()
    if (!program) throw new Error('The graphics card gave no program.')
    this.program = program
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'The scene could not be linked.')
    gl.useProgram(program)
    // One triangle that covers the stage.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const corner = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    ;['noise', ...pictures].forEach((name, unit) => {
      gl.uniform1i(this.place(name), unit)
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
      const wrap = name === 'noise' ? gl.REPEAT : gl.CLAMP_TO_EDGE
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    })
    gl.activeTexture(gl.TEXTURE0)
    const dots = Uint8Array.from({ length: 256 * 256 }, () => Math.floor(random() * 256))
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 256, 256, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, dots)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  }

  draw(pictures: Readonly<Record<string, HTMLCanvasElement>>, uniforms: Readonly<Record<string, UniformValue>>): void {
    const { gl } = this
    if (gl.isContextLost()) return
    this.pictures.forEach((name, index) => {
      gl.activeTexture(gl.TEXTURE1 + index)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pictures[name]!)
    })
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.uniform2f(this.place('size'), this.canvas.width, this.canvas.height)
    for (const [name, value] of Object.entries(uniforms)) {
      const place = this.place(name)
      if (typeof value === 'number') gl.uniform1f(place, value)
      else if (value.per === 2) gl.uniform2fv(place, value.values)
      else if (value.per === 3) gl.uniform3fv(place, value.values)
      else gl.uniform4fv(place, value.values)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    // The terminals draw with WebGL too, and a page only has so many contexts: this one is given back at once.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private place(name: string): WebGLUniformLocation | null {
    let place = this.places.get(name)
    if (place === undefined) this.places.set(name, place = this.gl.getUniformLocation(this.program, name))
    return place
  }
}
