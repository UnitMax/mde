import { CLOUD_Y, HORIZON, MAX_HELPERS, type Light } from './weather'

export const MAX_CLOUDS = 8
export const MAX_LIGHTS = 12
export const MAX_RINGS = 8

export interface SkyFrame {
  time: number
  cover: number
  rain: number
  /** Each cloud's place across the sky and its mass. */
  clouds: ReadonlyArray<{ x: number; mass: number }>
  /** The small clouds of the subagents. */
  puffs: ReadonlyArray<{ x: number; y: number; mass: number }>
  lights: readonly Light[]
  /** Rings on the water where it was hit: place, depth, age in seconds and strength. */
  rings: ReadonlyArray<{ x: number; depth: number; age: number; strength: number }>
  /** What glows in front of the sky, and its reflection; both are drawn with a 2D canvas on black. */
  glow: HTMLCanvasElement
  mirror: HTMLCanvasElement
}

const VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'

const FRAGMENT = `precision highp float;
uniform vec2 size;uniform float time,cover,rain;
uniform sampler2D noise,glow,mirror;
uniform vec4 lights[${MAX_LIGHTS}];uniform vec3 colors[${MAX_LIGHTS}];
uniform vec2 clouds[${MAX_CLOUDS}];uniform vec4 rings[${MAX_RINGS}];uniform vec3 puffs[${MAX_HELPERS}];
const float H=${(1 - HORIZON).toFixed(3)};const float CY=${(1 - CLOUD_Y).toFixed(3)};

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
// Smooth noise from one read of a small picture of random dots.
float soft(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return texture2D(noise,(i+f+.5)/256.).r;}
float cloudy(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*soft(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return s;}

float density(vec2 u,float asp){
  if(u.y<.44)return 0.;
  vec2 p=vec2(u.x*asp,u.y);
  float w=cloudy(p*2.2+vec2(time*.02,time*.008));
  float f=cloudy(p*vec2(3.1,4.6)+w*1.6+vec2(-time*.032,time*.011));
  float m=0.;
  for(int i=0;i<${MAX_CLOUDS};i++){if(clouds[i].y<.01)continue;vec2 q=(u-vec2(clouds[i].x,CY))*vec2(asp*1.7,4.3);m+=min(clouds[i].y,1.)*exp(-dot(q,q)*.95/max(clouds[i].y,1.));}
  float top=smoothstep(.70,1.02,u.y)*.55*cover;
  float s=0.;
  for(int i=0;i<${MAX_HELPERS};i++){if(puffs[i].z<.01)continue;vec2 q=(u-puffs[i].xy)*vec2(asp*7.2,17.);q.y*=q.y<0.?1.45:1.;s+=puffs[i].z*exp(-dot(q,q));}
  float small=0.;
  // Fine billows, or so small a cloud would be a smooth disc.
  if(s>.04){float b=cloudy(p*vec2(11.,17.)+w*2.+vec2(-time*.05,time*.02));small=smoothstep(.30,.86,min(s,1.)*.78+(b-.48)*1.5)*smoothstep(.04,.30,s)*.9;}
  return max(small,smoothstep(.42,.98,f*.92*mix(.62,1.,max(cover,min(m,1.)))+min(m,1.)*.50+top*.55-.14)*smoothstep(.46,.66,u.y+f*.12));
}

// "seen" is 1 for the sky itself and 0 for what the water shows of it, where the moon is a path of glitter instead.
vec3 heavens(vec2 u,float asp,float seen){
  vec3 c=mix(mix(vec3(.040,.062,.115),vec3(.034,.05,.085),cover),vec3(.008,.012,.026),smoothstep(H,.95,u.y));
  c+=vec3(.05,.075,.13)*exp(-abs(u.y-H)*16.);
  float open=1.-cover*.86;float bare=(1.-cover)*(1.-cover);
  // Stars, each twinkling at its own pace.
  vec2 g=vec2(u.x*asp,u.y)*95.;vec2 cell=floor(g);float star=hash(cell);
  if(star>.90){vec2 at=fract(g)-.5-(vec2(hash(cell+7.),hash(cell+13.))-.5)*.7;
    float size=mix(26.,130.,hash(cell+3.));
    c+=mix(vec3(.72,.82,1.),vec3(1.,.9,.78),hash(cell+5.))*exp(-dot(at,at)*size)*(star-.88)*7.*(.72+.28*sin(time*(1.+3.*hash(cell+9.))+star*90.))*bare*smoothstep(H,H+.2,u.y);}
  // The moon, with its seas and its halo.
  vec2 m=(u-vec2(.79,.80))*vec2(asp,1.);float r=length(m);
  float disc=smoothstep(.036,.0345,r);
  c+=vec3(.90,.93,1.)*disc*(.62+.45*soft(m*62.+9.)*soft(m*110.+4.)*1.6)*bare*seen;
  c+=vec3(.42,.52,.78)*(exp(-r*16.)*.34+exp(-r*3.6)*.10)*bare;
  float d=density(u,asp),above=density(u+vec2(.012,.045),asp);
  float edge=clamp(d-above+.35,0.,1.);
  vec3 body=mix(vec3(.018,.024,.04),vec3(.105,.13,.185),edge*edge*1.5);
  body+=vec3(.10,.13,.20)*exp(-r*4.)*open*edge;
  vec3 lit=vec3(0.),air=vec3(0.);
  for(int i=0;i<${MAX_LIGHTS};i++){if(lights[i].z<=.001)continue;
    vec2 q=(u-lights[i].xy)*vec2(asp,1.);float D=dot(q,q);vec3 k=colors[i]*lights[i].z;
    lit+=k*(exp(-D*lights[i].w)*1.35*(.3+edge*1.3)*(1.45-d*.72)+exp(-D*lights[i].w*7.)*1.5*(.4+edge));
    air+=k*exp(-D*3.2)*.11;}
  lit/=1.+max(lit.r,max(lit.g,lit.b))*.55;
  return mix(c+air,body+lit*d,d*.96);
}

void main(){
  vec2 u=gl_FragCoord.xy/size;float asp=size.x/size.y;vec3 c;
  if(u.y>H){
    c=heavens(u,asp,1.);
    // Lightning comes out of the cloud, so the cloud hides where it starts.
    c+=texture2D(glow,u).rgb*(1.-smoothstep(.70,.80,u.y)*.75);
  }else{
    float z=(H-u.y)/H;float per=1./(z+.06);
    float w=(soft(vec2(u.x*asp*3.2*per,per*7.+time*.5))-.5)+(soft(vec2(u.x*asp*9.*per,per*19.-time*.8))-.5)*.5;
    vec2 here=vec2((u.x-.5)*asp,1.)*per;float ring=0.;
    for(int i=0;i<${MAX_RINGS};i++){if(rings[i].w<=.001)continue;
      float rp=1./(rings[i].y+.06);float reach=length((here-vec2((rings[i].x-.5)*asp,1.)*rp)*vec2(1.,.8))/rp*3.2;
      float front=rings[i].z*.62;
      ring+=sin((reach-front)*46.)*exp(-abs(reach-front)*7.)*exp(-rings[i].z*1.15)*rings[i].w*smoothstep(0.,.12,rings[i].z);}
    w+=ring*.9;
    vec2 q=vec2(u.x+w*.022*(.25+z),H+(H-u.y)*1.75+w*.055*z+abs(ring)*.05);
    c=heavens(q,asp,0.)*mix(.66,.22,z)*vec3(.8,.92,1.08);
    c+=vec3(.02,.03,.05)*smoothstep(.06,0.,z);
    c+=vec3(.16,.21,.32)*max(ring,0.)*.55;
    // The moon's path: broken by the waves, narrow far out and wide in front.
    float path=(u.x-.79)*asp/(.035+z*.13);
    float glint=smoothstep(.12,.62,w+.30*soft(vec2(u.x*asp*60.*per*.35,per*34.+time*1.3)));
    c+=vec3(.62,.72,.95)*exp(-path*path)*(glint*.85+.05)*mix(1.,.45,z)*(1.-cover)*(1.-cover);
    c+=texture2D(mirror,u+vec2(w*.030*(.2+z),w*.045*z)).rgb*mix(.75,.42,z);
    c+=texture2D(glow,u).rgb;
  }
  // Rain in two layers, seen best when lightning lights it.
  if(rain>.01){float shine=.045;for(int i=0;i<${MAX_LIGHTS};i++)shine+=lights[i].z*.05;
    for(int i=0;i<2;i++){float k=i==0?150.:85.;vec2 q=vec2(u.x*asp*k+u.y*k*.10,u.y*(i==0?5.:3.2)+time*(i==0?7.:9.));
      float column=hash(vec2(floor(q.x),float(i)));q.y+=column*17.;
      float drop=step(1.-rain*.30,hash(vec2(floor(q.x),floor(q.y))+column));
      c+=vec3(.62,.72,.95)*drop*smoothstep(.5,.0,abs(fract(q.x)-.5))*smoothstep(0.,.25,fract(q.y))*smoothstep(.75,.25,fract(q.y))*shine;}}
  vec2 v=u-.5;c*=1.-dot(v,v)*.42;
  c+=(hash(gl_FragCoord.xy+fract(time))-.5)*.013;
  c=c/(1.+c*.28);
  gl_FragColor=vec4(pow(max(c,0.),vec3(.86)),1.);
}`

function shader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const made = gl.createShader(type)
  if (!made) throw new Error('The graphics card gave no shader.')
  gl.shaderSource(made, source)
  gl.compileShader(made)
  if (!gl.getShaderParameter(made, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(made) ?? 'The storm could not be compiled.')
  return made
}

/** The sky and the sea, drawn by one shader: clouds lit from inside, the moon and stars, rain, and the water with all of it in it. */
export class Sky {
  private readonly gl: WebGLRenderingContext
  private readonly places: Record<string, WebGLUniformLocation | null> = {}

  constructor(readonly canvas: HTMLCanvasElement, random: () => number) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL is not available.')
    this.gl = gl
    const program = gl.createProgram()
    if (!program) throw new Error('The graphics card gave no program.')
    gl.attachShader(program, shader(gl, gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER, FRAGMENT))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'The storm could not be linked.')
    gl.useProgram(program)
    // One triangle that covers the stage.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const corner = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    for (const name of ['size', 'time', 'cover', 'rain', 'lights', 'colors', 'clouds', 'rings', 'puffs']) this.places[name] = gl.getUniformLocation(program, name)
    ;['noise', 'glow', 'mirror'].forEach((name, unit) => {
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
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

  draw(frame: SkyFrame): void {
    const { gl, places } = this
    if (gl.isContextLost()) return
    const { width, height } = this.canvas
    ;[frame.glow, frame.mirror].forEach((canvas, index) => {
      gl.activeTexture(gl.TEXTURE1 + index)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
    })
    const fill = (count: number, per: number, values: readonly number[][]): Float32Array => {
      const all = new Float32Array(count * per)
      values.slice(0, count).forEach((value, index) => all.set(value, index * per))
      return all
    }
    gl.viewport(0, 0, width, height)
    gl.uniform2f(places.size!, width, height)
    // Kept small, so that the drift of the clouds stays smooth after hours.
    gl.uniform1f(places.time!, frame.time % 3600)
    gl.uniform1f(places.cover!, frame.cover)
    gl.uniform1f(places.rain!, frame.rain)
    gl.uniform2fv(places.clouds!, fill(MAX_CLOUDS, 2, frame.clouds.map(({ x, mass }) => [x, mass])))
    gl.uniform3fv(places.puffs!, fill(MAX_HELPERS, 3, frame.puffs.map(({ x, y, mass }) => [x, 1 - y, mass])))
    gl.uniform4fv(places.lights!, fill(MAX_LIGHTS, 4, frame.lights.map(({ x, y, strength, falloff }) => [x, 1 - y, strength, falloff])))
    gl.uniform3fv(places.colors!, fill(MAX_LIGHTS, 3, frame.lights.map(({ color }) => color.map((channel) => channel / 255))))
    gl.uniform4fv(places.rings!, fill(MAX_RINGS, 4, frame.rings.map(({ x, depth, age, strength }) => [x, depth, age, strength])))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    // The terminals draw with WebGL too, and a page only has so many contexts: this one is given back at once.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
