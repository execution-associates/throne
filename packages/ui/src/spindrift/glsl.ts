// From Spindrift (github.com/execution-associates/spindrift, src/spindrift/fx/glsl.ts at 8e430d7): the shaders throne draws with.
// The field's shader takes five colours (paper, core, cool, warm, glow), its dials
// (density, grain, cell, angle), a shape, an entrance and a pointer.

const head = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform float uT, uDpr, uEnter;
uniform vec3 uPaper, uCore, uCool, uWarm, uGlow;
uniform float uDensity, uGrain, uCell, uAngle, uDark;
uniform int uShape;
uniform vec3 uPtr; // xy in device px (y up), z strength
out vec4 o;
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i=0;i<4;i++){ s += a*vn(p); p = p*2.03 + 17.1; a *= .5; } return s; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c,-s,s,c); }
`

// Drift: a current seen through an ordered dither. The flow can slant, coil or
// roll, so the ground behind a chart moves the way the chart is built.
export const drift =
  head +
  `
float bayer(vec2 p){ ivec2 i = ivec2(mod(p, 4.)); int v = i.x + i.y*4;
  float b[16] = float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.); return (b[v]+.5)/16.; }
vec3 ramp(float v){
  v = clamp(v,0.,1.)*4.;
  if (v < 1.) return mix(uPaper, uCore, v); if (v < 2.) return mix(uCore, uCool, v-1.);
  if (v < 3.) return mix(uCool, uWarm, v-2.); return mix(uWarm, uGlow, v-3.);
}
void main(){
  float cell = max(1., uCell) * uDpr;
  vec2 id = floor(gl_FragCoord.xy / cell); vec2 px = (id+.5)*cell; vec2 f = fract(gl_FragCoord.xy / cell);
  float m = min(uRes.x, uRes.y); vec2 p = (px - .5*uRes)/m; vec2 uv = px/uRes; float t = uT*.13;
  vec2 dq = (px - uPtr.xy)/m; p += vec2(-dq.y, dq.x) * exp(-dot(dq,dq)*14.) * .5 * uPtr.z;
  vec2 s; float ex = 0.;
  if (uShape == 1) {                       // coil
    vec2 c = p - vec2(0., .34); float r = length(c), a = atan(c.y, c.x);
    s = vec2(a*1.55 + r*.8 - t*1.2, r*4.4); ex = .06;
  } else if (uShape == 2) {                // roll
    float w = .10*sin(p.x*3.1 + t*3.) + .055*sin(p.x*6.7 - t*2.1);
    s = vec2(p.x*.85 - t*1.1, (p.y - w)*4.2);
  } else {                                 // slant
    vec2 r = rot(-.88 - uAngle)*p; s = vec2(r.x*.75 - t*1.3, r.y*4.6);
  }
  float warp = fbm(s*vec2(.9,.55) + vec2(t,3.));
  float body = fbm(s*vec2(1.,1.) + warp*1.25);
  float fine = vn(s*vec2(1.6,5.2) + warp*2.);
  float rise = smoothstep(1.02, .0, uv.y + (warp-.5)*.36);
  float v = body*1.12 + fine*.24 - .42;
  v = v*(.35 + 1.05*rise) + rise*.52*uDensity - .17 + ex;
  v += .22*smoothstep(.42,.0,uv.y)*body;
  v *= smoothstep(0.,1., uEnter*1.8 - uv.y*.8 - .1*h21(id));
  float L = 11.;
  float dith = mix(bayer(id), h21(id), .22);
  v = mix(v, floor(v*L + dith)/L, clamp(uGrain*1.6,0.,1.));
  vec3 c = ramp(v);
  float line = max(step(f.x, 1./cell), step(f.y, 1./cell));
  c = mix(c, uPaper, line * mix(.18,.07,smoothstep(.5,.95,v)) * step(1.5*uDpr, cell) * smoothstep(.1,.4,v));
  c += (h21(gl_FragCoord.xy) - .5)*.035;
  o = vec4(c, 1.);
}`

// Tide: Spindrift's raster, its slow relief alone, for a bar a few glyphs tall. Each
// cell answers how high the water stands there with a glyph: a dot, a slash, a cross,
// a ring, a crate. It is read in the window's own pixels (uAt), so the header and the
// footer are two cuts of one sea, and drawn on nothing: the bar's own ground shows.
export const tide =
  head +
  `
uniform vec2 uAt;
float seg(vec2 p, vec2 a, vec2 b){ vec2 pa=p-a, ba=b-a; return length(pa - ba*clamp(dot(pa,ba)/dot(ba,ba),0.,1.)); }
float glyph(vec2 q, float lv, float w, float aa){
  float s = 9.;
  if (lv < .5) return 0.;
  if (lv < 1.5) s = length(q) - .07;
  else if (lv < 2.5) s = seg(q, vec2(-.3,-.3), vec2(.3,.3)) - w;
  else if (lv < 3.5) s = min(seg(q, vec2(-.3,-.3), vec2(.3,.3)), seg(q, vec2(-.3,.3), vec2(.3,-.3))) - w;
  else if (lv < 4.5) s = abs(length(q) - .3) - w;
  else { vec2 b = abs(q) - .37; s = abs(max(b.x,b.y)) - w; s = min(s, seg(q, vec2(-.36,-.36), vec2(.36,.36)) - w); s = min(s, seg(q, vec2(-.36,.36), vec2(.36,-.36)) - w); }
  return smoothstep(aa, -aa, s);
}
void main(){
  float cell = uCell * uDpr;
  vec2 at = gl_FragCoord.xy; vec2 id = floor(at / cell), q = fract(at / cell) - .5;
  vec2 p = ((id + .5)*uCell + uAt) / 300.;
  float t = uT;
  float f = fbm(p*vec2(1.5,2.2) + vec2(t*.05, -t*.03)); f = fbm(p*1.6 + f*1.5 + t*.04);
  float I = smoothstep(.34, .80, f) * uDensity, hue = smoothstep(.3, .7, fbm(p*1.1 + 5.));
  float wake = uEnter*1.5 - .5*h21(id*1.7);
  I *= smoothstep(0., .22, wake);
  float lv = clamp(floor(I*6.4 + (h21(id) - .5)*.9*uGrain), 0., 5.);
  if (lv < .5 && h21(id*3.1) < .18) lv = 1.;
  float a = glyph(q, lv, .045, 1.2/cell + .01) * (lv < 1.5 ? .5 : 1.);
  vec3 c = mix(uCool, uWarm, hue); c = mix(c, uGlow, smoothstep(.55, .95, clamp(I,0.,1.)));
  o = vec4(c*a, a);
}`

// The grains of a wait: matter that has not settled. Stateless, a position is
// a pure function of the grain's seed and the time (Spindrift's grain shader,
// its `adrift` mode alone).
export const adriftVertex = `#version 300 es
precision highp float;
in vec2 aSeed;
uniform vec2 uRes, uOff, uPlot; uniform float uP, uT, uDpr, uSize;
uniform vec3 uCool, uWarm, uGlow;
out vec4 vColor;
float h(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
vec2 curl(vec2 p){ float e=.12; return vec2(n(p+vec2(0,e))-n(p-vec2(0,e)), -(n(p+vec2(e,0))-n(p-vec2(e,0))))/(2.*e); }
vec2 gauss(vec2 s){ float r = sqrt(-2.*log(max(s.x,1e-3))); return r*vec2(cos(6.2831*s.y), sin(6.2831*s.y)); }
void main(){
  float k = h(aSeed*91.7); vec2 g = gauss(vec2(k, aSeed.x)); float size = uSize*(.75 + .7*aSeed.y);
  vec3 hot = mix(uWarm, uCool, smoothstep(.2,.9,aSeed.x + .3*(k-.5))); hot = mix(hot, uGlow, step(.86,k)*.8);
  float s = fract(uT*.055*(.7+.6*k) + aSeed.y);
  vec2 c = vec2(s*1.2-.1, .5 + .20*sin(s*6.2831 + uT*.5))*uPlot + g*uPlot.y*.12;
  vec2 pos = c + curl(c*.010 + uT*.22)*uPlot.y*.42;
  float alpha = .62*smoothstep(0.,.12,s)*smoothstep(1.,.86,s)*smoothstep(0.,1.,uP*2.-k);
  vec2 clip = (pos + uOff)/uRes*2.-1.; gl_Position = vec4(clip.x, -clip.y, 0., 1.);
  gl_PointSize = max(1., size*uDpr); vColor = vec4(hot, alpha);
}`

export const grainFragment = `#version 300 es
precision mediump float; in vec4 vColor; uniform float uRound; out vec4 o;
void main(){ float a = vColor.a; if (uRound > .5) { float r = length(gl_PointCoord-.5); a *= smoothstep(.5,.32,r); } o = vec4(vColor.rgb*a, a); }`
