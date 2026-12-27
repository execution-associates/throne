// From Spindrift (github.com/execution-associates/spindrift, src/spindrift/fx/glsl.ts at 8e430d7): the shaders throne draws with.
// The field shaders. They share one contract: five colors (paper, core,
// cool, warm, glow), four dials (density, grain, cell, angle), a shape, an
// entrance and a pointer. That is why an atmosphere can swap one for another.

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

// Pigment: dye settling into paper. A cool pole and a warm pole meet over a
// dark core, and the edge is never a gradient: it is a threshold, so it breaks
// into grains (or a halftone screen) the way ink does.
export const pigment =
  head +
  `
void main(){
  vec2 px = gl_FragCoord.xy;
  float m = min(uRes.x, uRes.y);
  vec2 p = (px - .5*uRes) / m;
  vec2 q = (px - uPtr.xy) / m;
  p -= normalize(q + 1e-4) * exp(-dot(q,q)*22.) * .055 * uPtr.z;
  float ax = uRes.x / m;
  float t = uT * .22;
  float n = fbm(p*2.3 + vec2(t*.6, -t*.35)), n2 = fbm(p*4.1 - vec2(t*.4, t*.2) + 9.);
  float d = 0., hue = 0., core = 0., streak = 0.;

  if (uShape == 0) {                       // horizon: a tide line across the sheet
    float x = p.x / ax;
    float base = -.16 + .15*sin(p.x*2.2 + t*1.7) + .07*sin(p.x*5.1 - t*2.3) + .42*x*x*sign(x) + uAngle*.2*p.x;
    float s = p.y - base + (n - .5)*.20;
    float up = exp(-pow(max(s,0.)/(.20 + .20*n2), 1.5)), dn = exp(-pow(max(-s,0.)/(.17 + .12*n2), 1.35));
    float env = smoothstep(.62, .18, abs(x + .06*sin(t))) * (.55 + .75*fbm(vec2(p.x*1.7 - t*.5, t*.3)));
    d = (s > 0. ? up : dn) * env * 1.25;
    hue = smoothstep(.055, -.055, s + (n2-.5)*.07);
    float lump = smoothstep(.45, .8, fbm(vec2(p.x*2.4 + t*.3, 4.)));
    core = exp(-pow((s-.075)/.085, 2.)) * (.45 + lump);
  } else if (uShape == 1) {                // orb: a body lit from one side
    vec2 c = p - vec2(.05*sin(t), .03*cos(t*1.3));
    float r = length(c*vec2(1.,.92)) + (n-.5)*.16;
    d = smoothstep(.52, .16, r) * 1.2;
    hue = smoothstep(-.10, .22, c.x*.75 - c.y*.62 + (n2-.5)*.18);
    core = smoothstep(.36, .02, r + .1*(c.y+c.x*.4)) * 1.15;
  } else if (uShape == 2) {                // columns: standing matter evaporating upward
    float N = 46.*ax; float cid = floor(p.x*N/ax*1.6); float cx = fract(p.x*N/ax*1.6);
    float hgt = h21(vec2(cid, 3.));
    streak = smoothstep(.5,.12,abs(cx-.5));
    float body = smoothstep(ax*.40, ax*.34, abs(p.x));
    float top = p.y - (.02 + .05*sin(p.x*3.+t)), rise = exp(-max(top,0.)/(.09 + .24*hgt*hgt));
    float bottom = exp(-pow(max(-top,0.)/(.25 + .08*hgt), 2.4));
    d = body * (top > 0. ? rise*.95 : bottom) * mix(.55, 1.15, streak);
    float drift = fract(p.y*1.4 - t*(.35+.6*hgt) + hgt*7.);
    d *= top > 0. ? .55 + .7*smoothstep(.6,.0,abs(drift-.5)) : 1.;
    hue = smoothstep(.10, -.16, top + (hgt-.5)*.12);
    core = exp(-pow((top+.02)/.06, 2.)) * 1.1;
  } else {                                 // wash: a soft corner bleed, for panels
    vec2 c = p - vec2(ax*.32, -.34);
    float r = length(c*vec2(.62,1.)) + (n-.5)*.34;
    d = smoothstep(.78, .05, r);
    hue = smoothstep(.12, -.14, c.y + .25*c.x + (n2-.5)*.3);
    core = smoothstep(.3, .0, r)*.7;
  }

  d = clamp(d * uDensity, 0., 1.);
  d *= smoothstep(0., 1., uEnter*1.7 - (1.-d)*.7);
  float g = h21(floor(px / max(1., uDpr*.8)) + .5);
  float cell = max(2., uCell*uDpr);
  vec2 hp = rot(.62) * px / cell; vec2 hq = fract(hp) - .5;
  float dotR = .72*sqrt(clamp(d*1.05,0.,1.));
  float screen = smoothstep(.09, -.09, length(hq) - dotR);
  float ht = uCell > 2.5 ? smoothstep(.75, .35, d) : 0.;
  float stip = mix(step(g, d*1.02), screen, ht*.85);
  float a = mix(d*d*(3.-2.*d), stip, clamp(uGrain + .25*(1.-d), 0., 1.));

  vec3 c = mix(uCool, uWarm, hue);
  c = mix(c, uGlow, hue * smoothstep(.62, .12, d));
  c = mix(c, uCore, clamp(core,0.,1.) * smoothstep(.35, .95, d) * .92);
  c = mix(c, uPaper, .45 * step(.985, h21(floor(px/uDpr/1.5)+7.)) * step(.2,d));   // stray unpainted fibre
  c += (g - .5) * .10 * uGrain;
  o = vec4(mix(uPaper, c, a), 1.);
}`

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
