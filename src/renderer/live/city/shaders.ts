import { NOISE } from '../shader'

/** The most lights on the street, and in the clouds. */
export const MAX_STREET_LIGHTS = 20
export const MAX_SKY_LIGHTS = 8

const HEAD = `#version 300 es
precision highp float;precision highp int;
`
/** Works with the newer shader language too, where reading a picture has another name. */
const NOISE3 = NOISE.replaceAll('texture2D(', 'texture(')

/** What every shader of the city knows: the camera, the time, the air. */
const COMMON = `
// From 1 down to 0 between two places.
float fall(float from,float to,float x){return 1.-smoothstep(from,to,x);}
uniform vec3 eye;uniform vec2 stage;uniform float time,awake,rain,flip;
${NOISE3}
// The haze has other colors to the left and to the right, and glows where the city does.
vec3 haze(vec3 dir){
  float side=smoothstep(-.42,.42,dir.x);
  vec3 low=mix(vec3(.0032,.0175,.0300),vec3(.0340,.0085,.0240),side);
  vec3 c=mix(vec3(.0050,.0065,.0165),low,.30+.70*awake);
  return c*(1.+1.7*exp(-max(dir.y,0.)*10.));
}
vec3 inAir(vec3 c,vec3 at,float glow){
  vec3 way=at-eye;float far=length(way);
  float thick=1.-exp(-max(far-118.,0.)*.0046*exp(-max(at.y,0.)*.0075));
  return mix(c,haze(way/far),thick*(1.-glow*.45));
}
`

export const SKY_VERTEX = `${HEAD}in vec2 corner;out vec2 uv;void main(){uv=corner*.5+.5;gl_Position=vec4(corner,.99999,1.);}`

export const SKY_FRAGMENT = `${HEAD}${COMMON}
in vec2 uv;out vec4 paint;
uniform vec4 lamps[${MAX_SKY_LIGHTS}];uniform vec3 lampColors[${MAX_SKY_LIGHTS}];
void main(){
  vec3 at=vec3((uv.x-.5)*stage.x,uv.y*stage.y-20.,0.);
  vec3 dir=normalize(at-eye);dir.y*=flip;
  float up=max(dir.y,0.);
  vec3 c=mix(haze(dir),vec3(.0022,.0030,.0085),smoothstep(.0,.36,up));
  float open=1.-awake;
  // A big moon and the stars, for when the city sleeps.
  vec3 moon=normalize(vec3(.30,.235,-1.));float r=length(dir-moon*dot(dir,moon));
  vec2 face=(dir.xy-moon.xy)*30.;
  float disc=fall(.0355,.0365,r)*step(0.,dot(dir,moon));
  c+=vec3(.80,.78,.72)*disc*(.34+.62*smoothstep(.25,.75,cloudy(face*1.3+7.)))*open*open;
  c+=vec3(.10,.11,.17)*(exp(-r*26.)*.75+exp(-r*7.)*.20)*open;
  vec2 g=dir.xy/-dir.z*260.;vec2 cell=floor(g);float star=hash(cell);
  if(star>.965){vec2 q=fract(g)-.5-(vec2(hash(cell+3.),hash(cell+8.))-.5)*.6;c+=vec3(.8,.88,1.)*exp(-dot(q,q)*60.)*(star-.96)*22.*open*open*smoothstep(.03,.2,up)*(1.-disc);}
  // Low cloud over the roofs, lit from below by the streets and by whatever shines into it.
  vec2 p=dir.xz/(up+.16)*1.15;
  float w=cloudy(p*1.1+vec2(time*.010,0.));
  float cloud=smoothstep(.36,.86,cloudy(p*2.1+w*1.7-vec2(time*.016,time*.006)));
  cloud*=smoothstep(.02,.16,up)*mix(.35,1.,awake);
  vec3 body=mix(vec3(.010,.013,.026),haze(dir)*1.15,.25+.75*awake);
  c=mix(c,body*(.55+.75*w),cloud*.80);
  vec2 here=vec2(uv.x,flip>0.?uv.y:.4-uv.y);
  for(int i=0;i<${MAX_SKY_LIGHTS};i++){if(lamps[i].z<=.001)continue;
    vec2 q=(here-lamps[i].xy)*vec2(stage.x/stage.y,1.);c+=lampColors[i]*lamps[i].z*exp(-dot(q,q)*lamps[i].w)*(.05+cloud*.26);}
  paint=vec4(c,1.);
}`

export const BOX_VERTEX = `${HEAD}
in vec3 corner;in vec3 side;
in vec3 foot;in vec3 size;in vec4 make;in vec4 tint;in float turn;
uniform mat4 view;
out vec3 at;out vec3 local;out vec3 normal;
flat out vec3 whole;flat out vec4 stuff;flat out vec4 color;
void main(){
  local=vec3(corner.x*size.x,(corner.y+.5)*size.y,corner.z*size.z);
  float c=cos(turn),s=sin(turn);
  at=foot+vec3(local.x*c+local.z*s,local.y,-local.x*s+local.z*c);
  normal=vec3(side.x*c+side.z*s,side.y,-side.x*s+side.z*c);
  whole=size;stuff=make;color=tint;
  gl_Position=view*vec4(at,1.);
}`

export const BOX_FRAGMENT = `${HEAD}${COMMON}
in vec3 at;in vec3 local;in vec3 normal;
flat in vec3 whole;flat in vec4 stuff;flat in vec4 color;
uniform float floorHeight;
out vec4 paint;
float hit(float x,float a,float b,float w){w=max(w,.0001);return clamp((x-a)/w+.5,0.,1.)*clamp((b-x)/w+.5,0.,1.);}
// What a pane of glass shows of the city around it.
vec3 around(vec3 dir){
  float n=soft(vec2(dir.x*9.+dir.z*7.,dir.y*13.)+4.);
  return haze(dir)*(.55+1.3*exp(-abs(dir.y)*5.))*(.5+n)+vec3(.004,.006,.014)*max(dir.y,0.);
}
// A wall of windows. The names are those of one window: which one, where in it, and how large a pixel is there.
vec3 windows(vec2 across,vec2 cell,float seed,float share,vec3 frame,vec3 view3,vec3 n,float style){
  vec2 grid=across/cell;vec2 id=floor(grid);vec2 f=fract(grid);vec2 w=fwidth(grid);
  float blur=clamp(max(w.x,w.y)*1.5-.55,0.,1.);
  vec2 lo=style<.5?vec2(.14,.17):style<1.5?vec2(-.2,.26):style<2.5?vec2(.24,-.2):vec2(.09,.14);
  vec2 hi=style<.5?vec2(.87,.84):style<1.5?vec2(1.2,.80):style<2.5?vec2(.76,1.2):vec2(.91,.90);
  float pane=hit(f.x,lo.x,hi.x,w.x)*hit(f.y,lo.y,hi.y,w.y);
  float office=step(.72,hash(vec2(id.y,seed*1.7)));
  float turnOn=floor(time*.035+hash(id+seed*2.1)*1.);
  float who=hash(id+seed*3.3+turnOn*.37);
  float on=step(1.-share*(1.+office*.9),who);
  float r=hash(id*1.7+seed);
  vec3 warm=mix(vec3(1.,.52,.20),vec3(1.,.70,.40),r);vec3 cool=mix(vec3(.52,.74,1.),vec3(.80,.92,1.),r);
  vec3 lamp=mix(warm,cool,max(office,step(.86,r)));
  // Ceiling lamps, blinds, and things that stand in the room.
  float depth=.42+.75*smoothstep(lo.y,hi.y,f.y);
  float blind=step(.62,hash(id+seed+9.))*step(1.-.55*hash(id+seed+5.),f.y);
  float things=step(f.y,.30+.26*hash(vec2(floor(grid.x*3.),id.y)+seed))*step(.35,hash(vec2(floor(grid.x*3.)+3.,id.y)+seed));
  float room=depth*(1.-.62*blind)*(1.-.60*things)*(.35+.95*hash(id+seed+2.));
  float fres=.05+.95*pow(1.-abs(dot(view3,n)),4.);
  vec3 glass=around(reflect(view3,n))*(.22+1.9*fres);
  vec3 sharp=mix(frame,mix(glass,lamp*room*.80,on),pane);
  float sum=share*1.18;
  vec3 smooth3=mix(frame,mix(glass,mix(vec3(1.,.60,.30),vec3(.66,.82,1.),.30)*.36,sum),.58);
  return mix(sharp,smooth3,blur);
}
void main(){
  vec3 n=normalize(normal);vec3 look=normalize(at-eye);
  float kind=stuff.x,seed=stuff.y;
  bool top=abs(n.y)>.5;bool front=abs(normal.z)>abs(normal.x);
  vec2 wall=front?vec2(local.x+whole.x*.5,local.y):vec2(local.z+whole.z*.5,local.y);
  float broad=front?whole.x:whole.z;
  float shade=top?.75:front?1.:.62;
  // Light from the street climbs up the walls, and some comes down from the sky.
  float street=exp(-at.y*.085)*(.25+.75*awake);
  vec3 ambient=haze(vec3(n.x*.8,.1,-1.))*(.55+.7*street)+vec3(.0035,.0048,.0095)*(.5+.5*n.y);
  vec3 c=vec3(0.);float glow=0.;
  if(kind<.5){
    c=color.rgb*(ambient*13.+vec3(.05,.032,.026)*street*5.)*shade;
    float edge=pow(1.-abs(dot(look,n)),3.);c+=haze(reflect(look,n))*(.10+.9*edge)*mix(.35,1.4,stuff.z);
  }else if(kind<2.5){
    bool tower=kind>1.5;
    vec3 stone=(tower?vec3(.030,.036,.058):vec3(.034,.034,.046)*(.6+.8*hash(vec2(seed,1.))))*(ambient*15.+vec3(.05,.026,.022)*street*3.)*shade;
    if(top)c=stone*1.2+haze(reflect(look,n))*.35;
    else if(tower){
      float columns=max(4.,floor(broad/.86+.5));
      vec2 q=vec2(wall.x,at.y);
      float bay=abs(fract(wall.x/(broad/columns*4.))-.5);
      stone*=.75+.55*smoothstep(.44,.5,bay);
      vec3 usual=windows(q,vec2(broad/columns,floorHeight),seed,.05+.24*stuff.z,stone,look,n,hash(vec2(seed,4.))>.5?0.:3.);
      vec3 lit=windows(q,vec2(broad/columns,floorHeight),seed+31.,.90,stone*vec3(1.6,1.2,.8),look,n,0.);
      lit=dot(lit,vec3(.33))*vec3(1.55,.80,.24)*.62;
      c=mix(usual,lit,fall(-.8,.8,at.y-stuff.w));
      // Its neon shines down the wall from the roof edge.
      float under=whole.y-local.y;
      c+=color.rgb*color.a*(exp(-under*.42)*.10+exp(-under*2.2)*.24)*shade;
    }else{
      vec2 cell=stuff.w<.5?vec2(1.15,1.55):stuff.w<1.5?vec2(1.9,1.65):stuff.w<2.5?vec2(1.25,1.7):vec2(1.5,1.6);
      cell.x=broad/max(3.,floor(broad/cell.x+.5));
      c=windows(vec2(wall.x,at.y),cell,seed,stuff.z*(.30+.70*awake),stone,look,n,stuff.w)*(front?1.:.8);
    }
    c+=vec3(.07,.030,.026)*street*.12;
  }else if(kind<3.5){
    // A tube of light; with its first number set it gets weaker towards its foot.
    float fade=mix(1.,pow(clamp(local.y/whole.y,0.,1.),3.)*.9+.10,stuff.z);
    c=mix(color.rgb,vec3(dot(color.rgb,vec3(.4))),.10)*color.a*fade;glow=1.;
  }else if(kind<4.5){
    if(top){c=vec3(.01);}else{
      float columns=max(5.,floor(broad/1.18+.5));float u=wall.x/broad;float v=local.y/whole.y;
      float x=u*columns;float fx=fract(x);float wx=fwidth(x);
      float mullion=hit(fx,.05,.95,wx);float slab=hit(v,.10,.93,fwidth(v));
      float age=stuff.w;float power=1.;
      float shelves=.55+.45*step(.34,fract(v*2.6+hash(vec2(floor(x*2.),seed))));
      if(stuff.z<1.5){
        // Someone goes along the shelves with a lamp; a search is quicker and looks both ways.
        float walk=.5+.46*sin(age*(stuff.z<.5?.9:2.1)+seed);
        float lamp=exp(-pow((u-walk)*(stuff.z<.5?6.5:9.),2.));
        power=(.20+1.9*lamp)*shelves;
      }else if(stuff.z<2.5){float arc=.5+.43*sin(age*1.05+seed);power=(.62+1.5*exp(-pow((u-arc)*13.,2.)))*(.72+.28*shelves);}
      else if(stuff.z<3.5){
        // Rows of machines with their lamps, and light that runs through them.
        float rack=step(.22,fract(x*2.))*step(.16,fract(v*5.));
        float blink=step(.5,hash(vec2(floor(x*2.),floor(v*5.))+floor(age*5.+hash(vec2(floor(x*2.),floor(v*5.)))*9.)));
        power=1.05+.55*rack*blink+.95*fall(0.,.12,abs(fract(u*1.5-age*.55)-.5));
      }else if(stuff.z<4.5)power=.8+.75*fall(0.,.30,abs(fract(abs(u-.5)*3.-age*.8)-.5));
      else if(stuff.z>5.5)power=.9;
      // The people in there, dark against the light.
      float folk=0.;
      for(int i=0;i<4;i++){float k=float(i);float px=.10+.80*fract(hash(vec2(k,seed))+.035*sin(age*.45+k*2.1));
        vec2 q=vec2((u-px)*broad,v*whole.y);
        folk=max(folk,max(hit(q.x,-.13,.13,.05)*step(q.y,.66),fall(.13,.17,length(q-vec2(0.,.80)))));}
      if(stuff.z>5.5)folk=0.;
      vec3 lit=color.rgb*(.72+.55*v)*power*1.05;
      lit=mix(lit,color.rgb*.05,folk*.88);
      c=mix(vec3(.012,.013,.020),lit,mullion*slab)*color.a+vec3(.004,.004,.007)*(1.-color.a);
      glow=color.a;
    }
  }else if(kind<5.5){
    c=vec3(.0028,.0034,.0062);
    if(front&&!top){
      vec2 q=vec2(wall.x,local.y);vec2 e=min(q,vec2(broad,whole.y)-q);float px=fwidth(q.y);
      float line=fall(px*.4,px*1.6,abs(min(e.x,e.y)-px*1.1));
      c+=color.rgb*line*.62*color.a;
      c+=color.rgb*.012*step(.5,fract(q.y/px*.25))*color.a;
      // While the call runs, light goes along the foot of its sign.
      float run=fract(q.x/broad-time*.42);
      c+=color.rgb*fall(px*.8,px*2.6,q.y)*exp(-run*7.)*2.6*stuff.z*color.a;
    }else c+=color.rgb*.06*color.a;
    glow=.5;
  }else if(kind<6.5){
    if(top)c=vec3(.01);else{
      float columns=max(3.,floor(broad/2.1+.5));float x=wall.x/broad*columns;float v=local.y/whole.y;
      float pane=hit(fract(x),.06,.94,fwidth(x))*hit(v,.05,.86,fwidth(v));
      float door=front?exp(-pow((wall.x/broad-.5)*7.,2.)):0.;
      vec3 inside=vec3(1.,.62,.32)*(.17+.26*v+.34*door)*(.8+.2*step(.5,fract(x*.5)));
      inside+=color.rgb*.30*smoothstep(.5,1.,v);
      float folk=0.;
      for(int i=0;i<3;i++){float k=float(i);float px=broad*fract(hash(vec2(k,seed+4.))+.012*time*(k-1.));vec2 q=vec2(wall.x-px,local.y);folk=max(folk,hit(q.x,-.12,.12,.05)*step(q.y,.80));}
      inside*=1.-.8*folk;
      c=mix(vec3(.014,.015,.022),inside,pane)*(.10+.90*stuff.z);glow=.6*pane;
    }
  }else if(kind<7.5){
    // Signs over the shops, in no language at all.
    c=vec3(.004);
    if(!top){
      float rows=floor(whole.y/whole.x+.5);vec2 q=vec2(wall.x/broad,local.y/whole.y*rows);vec2 id=vec2(0.,floor(q.y));vec2 f=vec2(q.x,fract(q.y));
      vec2 g=(f-.16)/.68;vec2 s=floor(g*5.);
      float ink=0.;if(g.x>0.&&g.x<1.&&g.y>0.&&g.y<1.){float sx=min(s.x,4.-s.x);ink=step(.46,hash(vec2(s.x*step(hash(id+seed),.5)+sx*step(.5,hash(id+seed)),s.y)+id*7.+seed));}
      float dead=step(.93,hash(vec2(floor(time*1.6),seed)))*step(.8,hash(vec2(seed,2.)));
      vec2 e=min(q/vec2(1.,rows),1.-q/vec2(1.,rows))*whole.xy;float line=fall(.06,.16,min(e.x,e.y));
      c+=color.rgb*color.a*(ink*1.25+line*.9+.09)*(1.-.8*dead);glow=.9;
    }
  }else if(kind<8.5){
    c=vec3(.004);
    if(front&&!top){
      // A screen that shows one moving picture after the other.
      vec2 q=vec2(wall.x/broad,local.y/whole.y);float t=time*.5+seed;float scene=mod(floor(time*.07+hash(vec2(seed,3.))*4.),4.);
      vec3 other=color.brg;vec3 p;vec2 m=(q-.5)*vec2(broad/whole.y,1.);
      if(scene<1.)p=mix(color.rgb,other,.5+.5*sin(length(m)*13.-t*2.6));
      else if(scene<2.)p=mix(color.rgb*.25,other,fall(.0,.02,abs(q.y-.5-.26*sin(q.x*9.+t*2.)*sin(t*.7)))+.35*q.y);
      else if(scene<3.){float a=atan(m.y,m.x);p=mix(other*.30,color.rgb*1.3,fall(-.02,.02,length(m)-.30-.06*sin(a*5.+t*2.)));}
      else{vec2 k=floor(q*vec2(14.,7.));p=mix(color.rgb*.15,mix(color.rgb,other,hash(k)),step(.45,hash(k+floor(t*1.6))));}
      vec2 dots=fract(vec2(wall.x,local.y)*5.);float w=fwidth(local.y)*5.;float led=mix(.55+.75*hit(dots.x,.15,.85,w)*hit(dots.y,.15,.85,w),1.,clamp(w*1.4-.3,0.,1.));
      float rim=min(min(q.x,1.-q.x)*broad,min(q.y,1.-q.y)*whole.y);
      c=p*led*.85*smoothstep(.10,.22,rim)*(.25+.75*awake);glow=.9;
    }
  }else{
    // Trains, buses and bridges: a row of windows with people behind them.
    vec3 body=vec3(.030,.033,.045)*(ambient*13.);
    if(top)c=body;else{
      float columns=max(1.,floor(broad/1.05+.5));float x=wall.x/broad*columns;float v=local.y/whole.y;
      float pane=hit(fract(x),.09,.91,fwidth(x))*hit(v,.34,.82,fwidth(v));
      float folk=step(.52,hash(vec2(floor(x),seed)))*hit(fract(x),.32,.68,fwidth(x))*step(v,.34+.30*hash(vec2(floor(x),seed+2.)));
      c=mix(body,color.rgb*(.85+.5*v)*(1.-.75*folk)*color.a*1.25,pane*stuff.z)+color.rgb*.18*hit(v,.05,.10,fwidth(v))*stuff.z;glow=.7*pane;
    }
  }
  paint=vec4(inAir(c,at,glow),1.);
}`

export const STREET_VERTEX = `${HEAD}in vec2 corner;uniform mat4 view;uniform float stageWide;out vec3 at;
void main(){at=vec3(corner.x*stageWide,0.,mix(-470.,84.,corner.y*.5+.5));gl_Position=view*vec4(at,1.);}`

export const STREET_FRAGMENT = `${HEAD}${COMMON}
in vec3 at;out vec4 paint;
uniform sampler2D mirror;uniform vec2 screen;
uniform vec4 pools[${MAX_STREET_LIGHTS}];uniform vec3 poolColors[${MAX_STREET_LIGHTS}];
float line(float x,float half2,float w){return clamp((half2-abs(x))/max(w,.0001)+.5,0.,1.);}
void main(){
  vec2 q=at.xz;float far=length(at-eye);vec2 px=fwidth(q);
  bool road=q.y>12.6&&q.y<41.;
  float worn=cloudy(q*.16+5.);
  float puddle=smoothstep(.46,.63,cloudy(q*vec2(.085,.15)+2.)+.05*(worn-.5))*(road?1.:.75);
  // Small waves from the wind and from every drop that falls.
  float calmFar=1./(1.+far*.006);
  vec2 bump=(vec2(soft(q*5.3+time*.5),soft(q*5.3+31.-time*.4))-.5)*.35*puddle+(vec2(soft(q*17.),soft(q*17.+9.))-.5)*1.1*(1.-puddle);
  float rings=0.;
  if(rain>.01&&q.y>-3.){for(int i=0;i<2;i++){vec2 g=q*(i==0?.95:1.6)+float(i)*4.7;vec2 id=floor(g);float beat=time*1.1+hash(id)*7.;float n=floor(beat);
    vec2 c=fract(g)-.5-(vec2(hash(id+n),hash(id+n+5.))-.5)*.5;float t=fract(beat);float d=length(c)-t*.38;
    float on=step(1.-rain*.75,hash(id+n*1.3));float wave=sin(d*70.)*exp(-abs(d)*24.)*(1.-t)*on;
    bump+=normalize(c+.0001)*wave*1.5*(.3+.7*puddle);rings+=max(wave,0.);}}
  vec2 uv=gl_FragCoord.xy/screen;
  float rough=mix(3.1,.4,puddle)+.6*worn*(1.-puddle);
  vec2 off=bump*vec2(.0052,.0085)*calmFar;
  // Wet stone draws every light out towards the one looking.
  vec3 seen=vec3(0.);float sum=0.;float reach=mix(.017,.0022,puddle);
  for(int i=0;i<7;i++){float k=float(i)-1.;float weight=exp(-abs(k)*.36);
    vec2 s=uv+off*(1.+k*.25)+vec2(0.,k*reach);
    seen+=min(textureLod(mirror,clamp(s,.002,.998),rough).rgb,vec3(6.))*weight;sum+=weight;}
  seen/=sum;
  vec3 look=(at-eye)/far;float graze=pow(1.-abs(look.y),4.);
  float shine=mix(.24,.62,puddle)+.42*graze;
  // The ground itself: slabs on the pavement, worn asphalt with its paint on the road.
  vec3 stone=road?vec3(.0125,.0130,.0165)*(.6+.8*worn):vec3(.022,.021,.026)*(.7+.5*worn);
  if(!road&&q.y>-3.&&q.y<60.){vec2 slab=q/vec2(2.4,1.7);vec2 f=abs(fract(slab)-.5);vec2 w=fwidth(slab);stone*=1.-.55*max(smoothstep(.5-w.x*1.5,.5,f.x),smoothstep(.5-w.y*1.5,.5,f.y))*clamp(1.5-w.y*3.,0.,1.);}
  vec3 lit=vec3(.16,.10,.10)*(.25+.75*awake)*.55;
  // Under the street lamps.
  for(int i=0;i<2;i++){float z=i==0?12.7:40.8;float x=(fract((q.x-6.)/15.+.5)-.5)*15.;float d=x*x*.055+(q.y-z)*(q.y-z)*.075;lit+=vec3(1.,.58,.26)*exp(-d)*1.5;}
  for(int i=0;i<${MAX_STREET_LIGHTS};i++){if(pools[i].w<=.001)continue;vec2 d=(q-pools[i].xy)/vec2(pools[i].z,9.);lit+=poolColors[i]*pools[i].w*exp(-dot(d,d))*1.7;}
  vec3 c=stone*lit*2.4*(1.-.55*puddle);
  if(road){
    float worn2=.25+.75*smoothstep(.35,.6,soft(q*2.3));
    float dash=step(.45,fract(q.x/6.));
    float paintOn=(line(q.y-17.5,.07,px.y)+line(q.y-21.5,.07,px.y)+line(q.y-32.,.07,px.y)+line(q.y-36.,.07,px.y))*dash+line(q.y-26.4,.08,px.y)+line(q.y-27.1,.08,px.y);
    vec3 yellow=abs(q.y-26.75)<.6?vec3(.9,.52,.12):vec3(.75);
    // Two crossings, where the avenues are.
    float cross=0.;for(int i=0;i<2;i++){float x=q.x-(i==0?-37.:29.);cross=max(cross,step(abs(x),3.6)*line(fract(x/1.5)-.5,.24,px.x/1.5));}
    c+=mix(yellow*paintOn,vec3(.7),cross)*worn2*(lit*.16+.004);
  }
  float kerb=line(q.y-12.45,.16,px.y)+line(q.y-41.15,.16,px.y);
  c+=vec3(.05,.045,.05)*kerb*(lit+.1);
  c=c+seen*shine*(1.-.5*clamp(kerb,0.,1.));
  c+=vec3(.05,.055,.075)*rings*rain*.22;
  paint=vec4(inAir(c,at,.3),1.);
}`

export const STREAK_VERTEX = `${HEAD}
in vec2 corner;in vec3 from;in vec3 to;in vec2 width;in vec3 tint;in vec2 power;in float softer;
uniform mat4 view;uniform vec3 eye;uniform vec2 stage;
// Distances are handed on, not shares of the width: these stay right all over a streak that gets wider.
out vec3 q;out float along;flat out float whole;out vec3 light;flat out float beam;
void main(){
  vec4 a=view*vec4(from,1.),b=view*vec4(to,1.);
  // In units of the plane the towers stand in, so that a glow is as round as it should be.
  vec2 A=a.xy/a.w*stage*.5,B=b.xy/b.w*stage*.5;
  float wa=width.x*145./a.w,wb=width.y*145./b.w;
  vec2 way=B-A;float len=length(way);vec2 dir=len>.0001?way/len:vec2(1.,0.);vec2 across=vec2(-dir.y,dir.x);
  float end=corner.x*.5+.5;float w=mix(wa,wb,end);
  // At least a pixel or so wide, and then weaker instead.
  float least=.075;float real=w;w=max(w,least);
  vec2 P=mix(A,B,end)+dir*corner.x*w*(softer>.5?0.:1.)+across*corner.y*w;
  q=vec3(end*len+(softer>.5?0.:corner.x*w),corner.y*w,w);whole=len;
  along=end;beam=softer;
  vec4 at=mix(a,b,end);
  float far=distance(mix(from,to,end),eye);
  light=tint*mix(power.x,power.y,end)*exp(-max(far-118.,0.)*.0032)*min(1.,real/w);
  // A little nearer than it is, so that its glow is not cut off by the wall or the street it hangs over.
  float near=at.z/at.w-(softer>.5?0.:min(.02,w*.00055));
  gl_Position=vec4(P/(stage*.5),near,1.);
}`

export const STREAK_FRAGMENT = `${HEAD}${COMMON}
in vec3 q;in float along;flat in float whole;in vec3 light;flat in float beam;out vec4 paint;
void main(){
  float strength;
  if(beam>.5){
    float d=q.y/q.z;float dust=.62+.75*cloudy(gl_FragCoord.xy*.0045+vec2(time*.05,-time*.03));
    strength=exp(-d*d*4.2)*(1.-smoothstep(.75,1.,abs(d)))*dust*(1.-along*.65);
  }else{
    vec2 p=vec2(max(max(-q.x,q.x-whole),0.),q.y)/q.z;float d=length(p);
    strength=(exp(-d*d*15.)*.8+exp(-d*4.2)*.32)*(1.-smoothstep(.6,1.,d));
  }
  paint=vec4(light*strength,0.);
}`

export const RAIN_VERTEX = `${HEAD}
in vec2 corner;uniform mat4 view;uniform vec2 stage;uniform float time,rain;
out float along;out float side;flat out vec3 light;
float h(float n){return fract(sin(n*12.9898)*43758.5453);}
void main(){
  float n=float(gl_InstanceID);
  float z=mix(62.,-46.,pow(h(n+.3),.8));float speed=52.+22.*h(n+.7);
  float run=time*speed/92.+h(n+.1)*9.;float turn=floor(run);
  float y=(1.-fract(run))*92.-2.;
  float x=(h(n+turn*7.31)-.5)*(stage.x*1.25);
  float len=1.5+1.5*h(n+.9);
  vec3 a=vec3(x,y,z),b=vec3(x+len*.09,y+len,z);
  vec4 A=view*vec4(a,1.),B=view*vec4(b,1.);
  vec2 way=normalize((B.xy/B.w-A.xy/A.w)*stage);
  float end=corner.x*.5+.5;vec4 P=mix(A,B,end);
  float w=max(.045*145./P.w,.055);
  P.xy+=vec2(-way.y,way.x)*corner.y*w/(stage*.5)*P.w;
  gl_Position=P;along=end;side=corner.y;
  // Near the street it catches the light of the lamps and the signs.
  light=vec3(.42,.52,.78)*(.075+.30*exp(-max(y,0.)*.055))*(.35+.65*rain)*(z>20.?.75:1.);
}`

export const RAIN_FRAGMENT = `${HEAD}in float along;in float side;flat in vec3 light;out vec4 paint;
void main(){paint=vec4(light*max(1.-side*side,0.)*smoothstep(0.,.25,along)*(1.-smoothstep(.3,1.,along)),0.);}`

export const MIST_VERTEX = `${HEAD}in vec2 corner;in vec4 bank;uniform mat4 view;out vec3 at;flat out vec4 kind;
void main(){at=vec3(corner.x*bank.y,(corner.y*.5+.5)*bank.z,bank.x);kind=bank;gl_Position=view*vec4(at,1.);}`

export const MIST_FRAGMENT = `${HEAD}${COMMON}
in vec3 at;flat in vec4 kind;out vec4 paint;
void main(){
  float v=at.y/kind.z;float n=cloudy(vec2(at.x*.045+time*.045+kind.x,at.y*.11-time*.02));
  float a=smoothstep(.34,.86,n)*(1.-smoothstep(.15,1.,v))*smoothstep(0.,.05,v+.02)*kind.w*(.25+.75*awake);
  paint=vec4(haze(normalize(at-eye))*1.5*a,a*.5);
}`

export const SCREEN_VERTEX = `${HEAD}in vec2 corner;out vec2 uv;void main(){uv=corner*.5+.5;gl_Position=vec4(corner,0.,1.);}`

export const SHRINK_FRAGMENT = `${HEAD}in vec2 uv;out vec4 paint;uniform sampler2D from;uniform vec2 texel;uniform float first;
vec3 take(vec2 o){vec3 c=texture(from,uv+o*texel).rgb;return first>.5?min(c,vec3(14.)):c;}
void main(){
  vec3 c=take(vec2(0.))*.25+(take(vec2(-1.,-1.))+take(vec2(1.,-1.))+take(vec2(-1.,1.))+take(vec2(1.,1.)))*.1875;
  if(first>.5){float b=max(c.r,max(c.g,c.b));c*=smoothstep(.25,1.3,b);}
  paint=vec4(c,1.);
}`

export const GROW_FRAGMENT = `${HEAD}in vec2 uv;out vec4 paint;uniform sampler2D from;uniform vec2 texel;uniform float share;
void main(){
  vec3 c=vec3(0.);
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){float w=(x==0?2.:1.)*(y==0?2.:1.);c+=texture(from,uv+vec2(x,y)*texel*1.15).rgb*w;}
  paint=vec4(c/16.*share,1.);
}`

export const FILM_FRAGMENT = `${HEAD}${NOISE3}
in vec2 uv;out vec4 paint;uniform sampler2D from,bloom;uniform float time;uniform vec2 stage;uniform vec4 names[${MAX_SKY_LIGHTS}];
vec3 film(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
  vec3 c=texture(from,uv).rgb;c=min(c,vec3(14.))+texture(bloom,uv).rgb*.42;
  // Behind each name it is darker and calmer, so that the name can be read.
  for(int i=0;i<${MAX_SKY_LIGHTS};i++){if(names[i].z<=.001)continue;
    vec2 d=abs(uv*stage-names[i].xy)/names[i].zw;c*=1.-.80*exp(-pow(d.x,4.)-pow(d.y,4.));}
  vec2 v=uv-.5;c*=1.-dot(v,v)*.85;
  c=film(c*1.7);
  // A little teal in the shadows and warmth in the lights.
  float l=dot(c,vec3(.25,.6,.15));c=mix(c,c*mix(vec3(.90,1.02,1.12),vec3(1.05,1.,.95),smoothstep(0.,.55,l)),.8);
  c=mix(vec3(l),c,1.10);
  c=pow(max(c,0.),vec3(1./2.2));
  c+=(hash(gl_FragCoord.xy+fract(time)*61.)-.5)*.013;
  paint=vec4(c,1.);
}`
