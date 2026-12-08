import * as THREE from 'three';

// =====================================================================
// Michigan Simulator — a snowy, walkable Ann Arbor built from OSM data.
// =====================================================================
const $ = s => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const TOUCH = matchMedia('(pointer: coarse)').matches;
// analytics (PostHog, loaded in index.html; silently does nothing if blocked)
const track = (e, p) => { try { if (window.posthog && window.posthog.capture) window.posthog.capture(e, p || {}); } catch (_) {} };
const DID = new Set(store.get('mq.did', []));
const markDid = k => { if (!DID.has(k)) { DID.add(k); store.set('mq.did', [...DID]); } };
const act = name => { markDid(name); track('activity', { name }); };
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
let seed = 1337;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const hash = n => { n = (n ^ 61) ^ (n >>> 16); n = n + (n << 3); n = n ^ (n >>> 4); n = Math.imul(n, 0x27d4eb2d); n = n ^ (n >>> 15); return (n >>> 0) / 4294967295; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const C = h => new THREE.Color(h);

// World bounds (local metres, origin at the Diag, +x east, +z south)
const WB = { x0: -1550, x1: 3150, z0: -3206, z1: 2800 };
const MAIZE = 0xffcb05, NAVY = 0x00274c, SCARLET = 0xbb0000, OSU_GRAY = 0x9aa4aa;

// ---------------------------------------------------------------------
// Renderer & scene
// ---------------------------------------------------------------------
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
// Graphics tiers: low (older phones), medium (good phones/tablets), high (laptops), ultra (gaming GPUs / Apple Pro chips).
// 'auto' picks one from the GPU name, then a frame-time governor trims resolution and effects if the frame rate sags.
const GFX_TIERS = ['low', 'medium', 'high', 'ultra'];
const GPU_NAME = (() => { try { const gl = renderer.getContext(), e = gl.getExtension('WEBGL_debug_renderer_info'); return String((e && gl.getParameter(e.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || ''); } catch (_) { return ''; } })();
function detectTier() {
  const g = GPU_NAME.toLowerCase(), mem = navigator.deviceMemory || 8;
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(g)) return 'low';
  if (TOUCH) {
    if (/apple/.test(g) && Math.min(screen.width, screen.height) >= 375 && mem >= 4) return 'medium'; // A-series iPhone/iPad
    if (/adreno \(tm\) (7[3-9]\d|8\d\d)|adreno.*\b(7[3-9]\d|8\d\d)\b|immortalis|mali-g7[1-9]\d|mali-g(71|72|76|77|78)\b|xclipse/.test(g) && mem >= 6) return 'medium';
    return 'low';
  }
  if (/rtx|gtx 1[06-9]\d0|gtx 16|radeon rx|rx [5-9]\d{3}|radeon pro|apple m\d (pro|max|ultra)|arc\(tm\) a|arc a\d/.test(g)) return 'ultra';
  if (/mali|adreno|powervr|intel.*hd graphics [2-5]\d\d\b/.test(g) || mem <= 4) return 'medium';
  return 'high';
}
let gfxPref = store.get('mq.gfx', null);
if (!gfxPref) gfxPref = store.get('mq.quality', null) === 'low' ? 'low' : 'auto'; // honour the old High/Low toggle
if (gfxPref !== 'auto' && !GFX_TIERS.includes(gfxPref)) gfxPref = 'auto';
const TIER = gfxPref === 'auto' ? detectTier() : gfxPref;
const T = {
  low:    { prMax: 1.0,  prMin: 0.7,  shadow: 0,    span: 0,   post: false, clouds: 3 },
  medium: { prMax: 1.5,  prMin: 0.85, shadow: 1024, span: 60,  post: false, clouds: 4 },
  high:   { prMax: 2,    prMin: 0.9,  shadow: 2048, span: 115, post: true,  clouds: 5 },
  ultra:  { prMax: 2,    prMin: 1.0,  shadow: 4096, span: 170, post: true,   clouds: 5 },
}[TIER];
let quality = (TIER === 'high' || TIER === 'ultra') ? 'high' : 'low'; // content density (trees, crowds, snow)
const GFX = { pr: Math.min(devicePixelRatio || 1, T.prMax), composer: null, postOn: T.post, bloom: null, grade: null, auto: !/[?&]nogov/.test(location.search) };
function setRes() {
  renderer.setPixelRatio(GFX.pr); renderer.setSize(innerWidth, innerHeight);
  if (GFX.composer) { GFX.composer.setPixelRatio(GFX.pr); GFX.composer.setSize(innerWidth, innerHeight); }
}
setRes();
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.08;
const scene = new THREE.Scene();
const FOG = C(0xc9d2dd);
scene.background = FOG.clone();
scene.fog = new THREE.Fog(FOG, 90, { low: 620, medium: 800, high: 1100, ultra: 1400 }[TIER]);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.5, 2600);
addEventListener('resize', () => { setRes(); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

const SHADOWS = T.shadow > 0;
// low late-November afternoon sun from the south-west (about 22° up)
const SUN_DIR = new THREE.Vector3(-0.58, 0.41, 0.73).normalize();
const SUN_COL = C(0xffe0b8);
const hemi = new THREE.HemisphereLight(0xdfe8f5, 0xaab3bf, SHADOWS ? 1.45 : 2.2); scene.add(hemi);
const sun = new THREE.DirectionalLight(SUN_COL, SHADOWS ? 2.9 : 1.25);
sun.position.copy(SUN_DIR);
scene.add(sun); scene.add(sun.target);
if (SHADOWS) {
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = TIER === 'medium' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  sun.castShadow = true; sun.shadow.mapSize.set(T.shadow, T.shadow);
  const sc = sun.shadow.camera, s = T.span; sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s; sc.near = 1; sc.far = 900; sc.updateProjectionMatrix();
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.035 * s / 95;
}
// the shadow box sits ahead of the camera (where you're looking) and is snapped to whole shadow texels so edges don't crawl
const SUN_R = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize(), SUN_U = new THREE.Vector3().crossVectors(SUN_DIR, SUN_R).normalize();
const _sv = new THREE.Vector3(), _cf = new THREE.Vector3();
function updateSun() {
  if (!SHADOWS) return;
  camera.getWorldDirection(_cf); _cf.y = 0; if (_cf.lengthSq() > 1e-6) _cf.normalize();
  const ahead = T.span * 0.55;
  _sv.set(me.pos.x + _cf.x * ahead, me.pos.y, me.pos.z + _cf.z * ahead);
  const texel = 2 * T.span / T.shadow;
  const a = Math.round(_sv.dot(SUN_R) / texel) * texel, b = Math.round(_sv.dot(SUN_U) / texel) * texel, c = _sv.dot(SUN_DIR);
  _sv.copy(SUN_R).multiplyScalar(a).addScaledVector(SUN_U, b).addScaledVector(SUN_DIR, c);
  sun.target.position.copy(_sv); sun.position.copy(_sv).addScaledVector(SUN_DIR, 420);
}

// Atmosphere: one function shared by the sky and every material's fog, so distant buildings melt into the sky,
// the haze warms up toward the low sun and is thicker near the ground.
const v3 = v => `vec3(${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)})`, c3 = c => `vec3(${c.r.toFixed(4)},${c.g.toFixed(4)},${c.b.toFixed(4)})`;
const ATMO_GLSL = `
const vec3 ATMO_SUN = ${v3(SUN_DIR)};
const vec3 ATMO_GLOW = ${c3(C(0xffd6a8))};
const vec3 ATMO_ZEN = ${c3(C(0x7f9cc0))};
vec3 atmoSky(vec3 dir, vec3 hor) { return mix(hor, ATMO_ZEN, pow(clamp(dir.y, 0.0, 1.0), 0.5)); }
vec3 atmoTint(vec3 dir, vec3 base) {
  float s = max(dot(dir, ATMO_SUN), 0.0);
  return mix(base, ATMO_GLOW, pow(s, 5.0) * 0.55 + pow(s, 40.0) * 0.35);
}`;
THREE.ShaderChunk.fog_pars_vertex = `#ifdef USE_FOG
varying float vFogDepth; varying vec3 vFogView;
#endif`;
THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
vFogDepth = - mvPosition.z; vFogView = mvPosition.xyz;
#endif`;
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogView;
#ifdef FOG_EXP2
uniform float fogDensity;
#else
uniform float fogNear; uniform float fogFar;
#endif
${ATMO_GLSL}
#endif`;
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
vec3 fogW = (vec4(vFogView, 0.0) * viewMatrix).xyz; float fogL = max(length(fogW), 1e-4);
#ifdef FOG_EXP2
float fogF = 1.0 - exp(- fogDensity * fogDensity * vFogDepth * vFogDepth);
#else
float fogD0 = smoothstep(fogNear, fogFar, vFogDepth);
float fogHy = cameraPosition.y + fogW.y;
float fogF = max(fogD0 * mix(0.62, 1.0, exp(-max(fogHy, 0.0) * 0.02)), smoothstep(fogFar * 0.72, fogFar, vFogDepth));
#endif
vec3 fogDir = fogW / fogL; gl_FragColor.rgb = mix(gl_FragColor.rgb, atmoTint(fogDir, atmoSky(fogDir, fogColor)), fogF);
#endif`;

// sky: horizon haze matching the fog, blue-grey winter zenith, low sun glow and slow-moving broken cloud
const skyU = { uTime: { value: 0 }, uHor: { value: FOG.clone() } };
{
  const g = new THREE.SphereGeometry(2200, 32, 16);
  const m = new THREE.ShaderMaterial({
    uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uHor; varying vec3 vDir;
${ATMO_GLSL}
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < ${T.clouds}; i++) { s += a * vn(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
void main(){
  vec3 d = normalize(vDir); float h = d.y;
  vec3 col = atmoTint(d, atmoSky(d, uHor));
  float s = max(dot(d, ATMO_SUN), 0.0);
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 0.9 + vec2(uTime * 0.006, uTime * 0.0025);
    float c = fbm(uv * 1.3), cs = fbm(uv * 1.3 + ATMO_SUN.xz * 0.12);
    float cov = smoothstep(0.42, 0.78, c) * smoothstep(0.0, 0.1, h);
    vec3 lit = mix(vec3(0.80, 0.83, 0.88), vec3(1.05, 0.95, 0.85), pow(s, 3.0));
    vec3 cc = mix(lit, vec3(0.55, 0.60, 0.68), clamp((cs - c) * 4.0 + 0.35, 0.0, 1.0));
    col = mix(col, cc, cov * 0.88);
    col += ATMO_GLOW * smoothstep(0.9993, 0.9997, s) * (6.0 * (1.0 - cov));
  }
  col += ATMO_GLOW * pow(s, 220.0) * 1.2;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  var sky = new THREE.Mesh(g, m);
  sky.renderOrder = -1; sky.frustumCulled = false;
  scene.add(sky);
}

// Surface detail for flat ground: world-space grime and snow dust on paving, wind-drift relief and sun glints on snow,
// and darker wall bases where buildings meet the ground. Pure shader work, no extra textures to download.
const NOISE_GLSL = `
float h2g(vec2 p){ p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
float vng(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2g(i), h2g(i + vec2(1, 0)), f.x), mix(h2g(i + vec2(0, 1)), h2g(i + vec2(1, 1)), f.x), f.y); }
float fbmg(vec2 p){ return vng(p) * 0.5 + vng(p * 2.07 + 5.3) * 0.3 + vng(p * 4.13 + 1.7) * 0.2; }`;
function wpInject(sh) {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGWP;').replace('#include <project_vertex>', '#include <project_vertex>\nvGWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGWP;\n' + NOISE_GLSL + '\nconst vec3 GSUN = ' + v3(SUN_DIR) + ';');
}
function enhanceGround(mat, snow) {
  if (snow && TIER !== 'low') mat.defines = Object.assign(mat.defines || {}, { GROUND_DRIFT: 1, GROUND_GLINT: 1 });
  mat.onBeforeCompile = sh => {
    wpInject(sh);
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
float gL = dot(diffuseColor.rgb, vec3(0.3333));
float snowy = smoothstep(0.74, 0.9, gL);
float gN = fbmg(vGWP.xz * 0.31) * 0.6 + fbmg(vGWP.xz * 1.9) * 0.4;
diffuseColor.rgb *= mix(0.84 + 0.3 * gN, 0.965 + 0.06 * gN, snowy);
float dust = smoothstep(0.6, 0.82, fbmg(vGWP.xz * 0.75 + 7.3)) * (1.0 - snowy);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.9, 0.93), dust * 0.5);`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifdef GROUND_DRIFT
{ vec2 dp = vGWP.xz * 0.09; float d0 = fbmg(dp), dx = fbmg(dp + vec2(0.04, 0.0)), dz = fbmg(dp + vec2(0.0, 0.04));
  vec2 dp2 = vGWP.xz * 0.6; float e0 = vng(dp2), ex = vng(dp2 + vec2(0.05, 0.0)), ez = vng(dp2 + vec2(0.0, 0.05));
  vec3 dn = vec3(-(dx - d0) * 7.0 - (ex - e0) * 1.2, 0.0, -(dz - d0) * 7.0 - (ez - e0) * 1.2) * snowy;
  normal = normalize(normal + (viewMatrix * vec4(dn, 0.0)).xyz); }
#endif`)
    .replace('#include <aomap_fragment>', `#include <aomap_fragment>
#ifdef GROUND_GLINT
{ vec3 toC = cameraPosition - vGWP; float dist = length(toC); vec3 V = toC / dist;
  vec2 q = vGWP.xz * 14.0, cell = floor(q); float r = h2g(cell);
  if (r > 0.9 && dist < 34.0) {
    vec2 c = vec2(h2g(cell + 1.3), h2g(cell + 5.9)) * 0.6 + 0.2;
    float pt = smoothstep(0.2, 0.0, length(fract(q) - c));
    vec3 fn = normalize(vec3(h2g(cell + 3.1) - 0.5, 0.9, h2g(cell + 7.7) - 0.5));
    float g = pow(max(dot(fn, normalize(V + GSUN)), 0.0), 220.0) * pt * smoothstep(34.0, 10.0, dist) * smoothstep(1.0, 3.0, dist) * snowy;
    float lit = clamp(dot(reflectedLight.directDiffuse, vec3(0.3333)) * 3.0, 0.0, 1.0);
    reflectedLight.directDiffuse += vec3(1.0, 0.97, 0.92) * g * lit * 6.0; } }
#endif`);
  };
  return mat;
}
function enhanceWall(mat, mask) {
  const glass = mask && TIER !== 'low';
  mat.onBeforeCompile = sh => {
    wpInject(sh);
    if (glass) { sh.uniforms.uGlass = { value: mask }; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uGlass;\nconst vec3 WZEN = ' + c3(C(0x7f9cc0)) + ', WHOR = ' + c3(FOG) + ', WSUN = ' + c3(C(0xffd6a8)) + ';'); }
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(-0.1, 2.4, vGWP.y)) * (0.93 + 0.1 * fbmg(vec2(vGWP.x + vGWP.z, vGWP.y * 0.35) * 0.5));` + (glass ? `
float gm = texture2D(uGlass, vMapUv).r;
diffuseColor.rgb *= 1.0 - 0.3 * gm;` : ''));
    if (glass) sh.fragmentShader = sh.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
if (gm > 0.01) {
  vec3 Vv = normalize(vViewPosition); vec3 Rv = reflect(Vv, normal); vec3 Rw = normalize((vec4(Rv, 0.0) * viewMatrix).xyz);
  float fres = 0.06 + 0.94 * pow(1.0 - clamp(dot(-Vv, normal), 0.0, 1.0), 5.0);
  vec3 sky = mix(WHOR, WZEN, pow(clamp(Rw.y, 0.0, 1.0), 0.5));
  sky = mix(sky * vec3(0.28, 0.29, 0.32), sky, smoothstep(0.02, 0.4, Rw.y + (fbmg(vGWP.xz * 0.05 + Rw.xz * 3.0) - 0.5) * 0.2)); // street and buildings opposite
  float sunL = clamp(dot(reflectedLight.directDiffuse, vec3(0.3333)) * 4.0, 0.0, 1.0);
  vec3 refl = sky * (0.07 + 0.55 * fres) + WSUN * pow(max(dot(Rw, GSUN), 0.0), 900.0) * 14.0 * sunL;
  vec2 bay = floor(vMapUv * 2.0); float lit = step(0.8, h2g(bay + floor(vGWP.y / 40.0)));
  vec3 room = vec3(1.0, 0.72, 0.42) * lit * 0.22 * (0.6 + 0.4 * h2g(bay + 9.0));
  reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse, reflectedLight.directDiffuse * 0.75 + refl + room, gm);
}`);
  };
  return mat;
}

// Post-processing (high/ultra): MSAA HDR buffer, gentle bloom, ACES tone mapping, then a colour grade
async function initPost() {
  if (!T.post || !renderer.capabilities.isWebGL2) { GFX.postOn = false; return; }
  try {
    const base = 'three/addons/postprocessing/';
    const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }, { ShaderPass }] = await Promise.all([
      import(base + 'EffectComposer.js'), import(base + 'RenderPass.js'), import(base + 'UnrealBloomPass.js'), import(base + 'OutputPass.js'), import(base + 'ShaderPass.js')]);
    const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 });
    const comp = new EffectComposer(renderer, rt);
    comp.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.55, 0.92);
    comp.addPass(bloom); GFX.bloom = bloom;
    comp.addPass(new OutputPass());
    const grade = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uVig: { value: 0.22 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime, uVig; varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime) * 43758.5453); }
void main(){
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(c, c * vec3(0.96, 0.99, 1.05), 1.0 - smoothstep(0.15, 0.6, l)); // cool shadows
  c = mix(c, c * vec3(1.04, 1.01, 0.96), smoothstep(0.55, 1.0, l));     // warm highlights
  c = mix(vec3(l), c, 1.06);                                               // a touch more colour
  vec2 q = vUv - 0.5; c *= 1.0 - uVig * dot(q, q) * 2.2;                   // vignette
  c += (h(vUv * 1000.0) - 0.5) / 255.0;                                    // dither against banding
  gl_FragColor = vec4(c, 1.0);
}` });
    comp.addPass(grade); GFX.grade = grade;
    GFX.composer = comp; setRes();
  } catch (e) { console.warn('Post-processing unavailable, rendering directly', e); GFX.composer = null; GFX.postOn = false; }
}
function draw() {
  if (GFX.composer && GFX.postOn) { if (GFX.grade) GFX.grade.uniforms.uTime.value = (GFX.grade.uniforms.uTime.value + 0.618) % 100; GFX.composer.render(); }
  else renderer.render(scene, camera);
}
// Frame-time governor: drop resolution first, then bloom; creep resolution back up when there's headroom.
const GOV = { t: 0, n: 0, last: 0, good: 0, warm: 0 };
function governor(active) {
  const now = performance.now(); if (!GOV.last) { GOV.last = now; return; }
  const dt = now - GOV.last; GOV.last = now;
  if (!active || !GFX.auto || document.hidden || dt > 500) { GOV.t = GOV.n = 0; return; }
  if ((GOV.warm += dt) < 4000) return;
  GOV.t += dt; GOV.n++;
  if (GOV.t < 2000) return;
  const fps = GOV.n * 1000 / GOV.t; GOV.t = GOV.n = 0;
  if (fps < 45) {
    GOV.good = 0;
    if (GFX.pr > T.prMin + 0.01) { GFX.pr = Math.max(T.prMin, GFX.pr * 0.85); setRes(); }
    else if (GFX.postOn && fps < 32) GFX.postOn = false;
  } else if (fps > 56) {
    const cap = Math.min(devicePixelRatio || 1, T.prMax);
    if (++GOV.good >= 4 && GFX.pr < cap - 0.01) { GFX.pr = Math.min(cap, GFX.pr * 1.1); setRes(); GOV.good = 0; }
  }
}
const gfxLabel = () => 'Graphics: ' + (gfxPref === 'auto' ? 'Auto (' + TIER[0].toUpperCase() + TIER.slice(1) + ')' : gfxPref[0].toUpperCase() + gfxPref.slice(1));
// ---------------------------------------------------------------------
// Canvas textures
// ---------------------------------------------------------------------
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.userData.canvas = c; t.userData.g = g;
  return t;
}
// Block M outline, 10 wide x 7 tall, origin bottom-left
const MPTS = [[0,0],[3.6,0],[3.6,1.2],[2.8,1.2],[2.8,3.7],[5,0.9],[7.2,3.7],[7.2,1.2],[6.4,1.2],[6.4,0],[10,0],[10,1.2],[9.2,1.2],[9.2,5.8],[10,5.8],[10,7],[7.4,7],[5,3.7],[2.6,7],[0,7],[0,5.8],[0.8,5.8],[0.8,1.2],[0,1.2]];
function drawM(g, cx, cy, w, fill = '#ffcb05', stroke = '#00274c', lw = 0) {
  const s = w / 10;
  g.save(); g.translate(cx - 5 * s, cy + 3.5 * s); g.scale(s, -s);
  g.beginPath(); MPTS.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath();
  if (lw) { g.lineJoin = 'miter'; g.lineWidth = lw / s; g.strokeStyle = stroke; g.stroke(); }
  g.fillStyle = fill; g.fill(); g.restore();
}
function blockM(size = 1, depth = 0.3, face = MAIZE, edge = NAVY) {
  const sh = new THREE.Shape(MPTS.map(([x, y]) => new THREE.Vector2(x - 5, y - 3.5)));
  const grp = new THREE.Group();
  const geo = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false });
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: face }));
  grp.add(m);
  if (edge != null) {
    const back = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: edge }));
    back.scale.set(1.09, 1.11, 1); back.position.z = -depth * 0.6; grp.add(back);
  }
  grp.scale.setScalar(size / 10);
  return grp;
}
const winTex = canvasTex(64, 64, g => {
  g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#3c4a5e'; g.fillRect(17, 14, 30, 34);
  g.fillStyle = '#59708c'; g.fillRect(17, 14, 30, 9);
  g.fillStyle = '#d9dee5'; g.fillRect(31, 14, 2, 34);
  g.fillStyle = '#f7f9fc'; g.fillRect(15, 47, 34, 4);
}, true);
const snowTex = canvasTex(256, 256, g => {
  g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) { const v = 238 + Math.random() * 17 | 0; g.fillStyle = `rgb(${v},${v + 1},${Math.min(255, v + 4)})`; g.fillRect(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 5, 2 + Math.random() * 4); }
}, true);
snowTex.repeat.set(1, 1);
const bannerTex = canvasTex(64, 128, g => {
  g.fillStyle = '#00274c'; g.fillRect(0, 0, 64, 128);
  g.fillStyle = '#ffcb05'; g.fillRect(0, 118, 64, 10);
  drawM(g, 32, 56, 46);
});

// ---------------------------------------------------------------------
// Geometry helpers (accumulators)
// ---------------------------------------------------------------------
class Acc {
  constructor(uv) { this.p = []; this.n = []; this.c = []; this.uv = uv ? [] : null; }
  v(x, y, z, nx, ny, nz, c, u, w) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(c.r, c.g, c.b); if (this.uv) this.uv.push(u, w); }
  tri(a, b, c, col, up = true) { // a,b,c = [x,y,z]; normal from winding, forced upward if `up`
    let ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (up && ny < 0) { const t = b; b = c; c = t; nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const q of [a, b, c]) this.v(q[0], q[1], q[2], nx, ny, nz, col, 0.02, 0.02);
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
  get empty() { return this.p.length === 0; }
}
function triangulate(flat) {
  const v = []; for (let i = 0; i < flat.length; i += 2) v.push(new THREE.Vector2(flat[i], flat[i + 1]));
  try { return THREE.ShapeUtils.triangulateShape(v, []); } catch { return []; }
}
function flatPoly(acc, flat, y, col) {
  const tris = triangulate(flat);
  for (const [a, b, c] of tris) acc.tri([flat[2 * a], y, flat[2 * a + 1]], [flat[2 * b], y, flat[2 * b + 1]], [flat[2 * c], y, flat[2 * c + 1]], col);
}
function ribbon(acc, pts, w, y, col) {
  const n = pts.length / 2; if (n < 2) return;
  const hw = w / 2, L = [], R = [];
  for (let i = 0; i < n; i++) {
    const x = pts[2 * i], z = pts[2 * i + 1];
    let ax = 0, az = 0, bx = 0, bz = 0;
    if (i > 0) { ax = x - pts[2 * i - 2]; az = z - pts[2 * i - 1]; const l = Math.hypot(ax, az) || 1; ax /= l; az /= l; }
    if (i < n - 1) { bx = pts[2 * i + 2] - x; bz = pts[2 * i + 3] - z; const l = Math.hypot(bx, bz) || 1; bx /= l; bz /= l; }
    if (i === 0) { ax = bx; az = bz; } if (i === n - 1) { bx = ax; bz = az; }
    let tx = ax + bx, tz = az + bz; const tl = Math.hypot(tx, tz);
    if (tl < 1e-3) { tx = bx; tz = bz; } else { tx /= tl; tz /= tl; }
    const nx = -tz, nz = tx; const cs = Math.abs(nx * -bz + nz * bx) || 1;
    const m = hw / Math.max(0.4, cs);
    L.push([x + nx * m, y, z + nz * m]); R.push([x - nx * m, y, z - nz * m]);
  }
  for (let i = 0; i < n - 1; i++) { acc.tri(L[i], R[i], R[i + 1], col); acc.tri(L[i], R[i + 1], L[i + 1], col); }
}
function ringArea(f) { let a = 0; const n = f.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += f[2 * i] * f[2 * j + 1] - f[2 * j] * f[2 * i + 1]; } return a / 2; }
function centroid(f) { let x = 0, z = 0; const n = f.length / 2; for (let i = 0; i < n; i++) { x += f[2 * i]; z += f[2 * i + 1]; } return [x / n, z / n]; }
function pip(f, x, z) {
  let ins = false; const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = f[2 * i], zi = f[2 * i + 1], xj = f[2 * j], zj = f[2 * j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}

// ---------------------------------------------------------------------
// U-M Golf Course: the real 18-hole layout (OpenStreetMap hole lines, greens, tees, bunkers, water), snow-free,
// fully playable: cart or walking, a 14-club bag with yardages, aim + power swing, putting, scorecard
// ---------------------------------------------------------------------
let GD = null; // golf data (golf.json)
const GBB = { x0: -980, x1: -184, z0: 1452, z1: 2628 };
const YD = 1.0936;
const CLUBS = [
  ['Driver', 250, 0.12, 0.13, 3.2], ['3 Wood', 225, 0.14, 0.11, 2.8], ['5 Wood', 210, 0.16, 0.1, 2.6], ['4 Hybrid', 195, 0.18, 0.09, 2.4],
  ['5 Iron', 180, 0.2, 0.08, 2.3], ['6 Iron', 170, 0.21, 0.075, 2.1], ['7 Iron', 160, 0.23, 0.07, 2.0], ['8 Iron', 150, 0.25, 0.06, 1.9],
  ['9 Iron', 140, 0.27, 0.05, 1.8], ['Pitching Wedge', 125, 0.3, 0.04, 1.7], ['Gap Wedge', 105, 0.32, 0.035, 1.6], ['Sand Wedge', 85, 0.35, 0.03, 1.6],
  ['Lob Wedge', 65, 0.4, 0.02, 1.6], ['Putter', 0, 0, 0, 0.9],
]; // name, carry yards, apex/carry, roll/carry, spread degrees
const PUTTER = CLUBS.length - 1;
const GOLF = { on: false, mode: 'walk', hole: 0, s: 0, card: [], ball: new THREE.Vector3(), prev: new THREE.Vector3(), lie: 'tee', phase: 'off', aim: 0, club: 0, sw: null, fly: null, cam: null, lock: false, hideMe: false, drive: null, inter: null, meshes: null };
function inPoly(list, x, z) { if (!list) return false; for (const f of list) if (pip(f, x, z)) return true; return false; }
function onCourse(x, z) { return GD && x > GBB.x0 && x < GBB.x1 && z > GBB.z0 && z < GBB.z1 && pip(GD.courseF, x, z); }
function segDist(ax, az, bx, bz, px, pz) { const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)); return Math.hypot(ax + dx * t - px, az + dz * t - pz); }
function courseH(x, z) { // gentle rolling turf: flat at the course edge and around the clubhouse and sheds
  if (!onCourse(x, z)) return 0;
  const f = GD.courseF, n = f.length / 2; let e = 1e9;
  for (let i = 0, j = n - 1; i < n; j = i++) e = Math.min(e, segDist(f[2 * j], f[2 * j + 1], f[2 * i], f[2 * i + 1], x, z));
  for (const p of GD.flatP) e = Math.min(e, Math.hypot(x - p[0], z - p[1]) - p[2]);
  if (e <= 0) return 0; const k = Math.min(1, e / 10), fall = k * k * (3 - 2 * k);
  return fall * demH(x, z) + 0.02;
}
function demH(x, z) { // metres above the lowest point of the course, bilinear from the 4 m LiDAR grid
  const m = GD.dem; if (!m || !m.a) return 0; const o = m.r / 4;
  let gx = (x - m.x0 - o) / m.r, gz = (z - m.z0 - o) / m.r; gx = Math.max(0, Math.min(m.w - 1.001, gx)); gz = Math.max(0, Math.min(m.h - 1.001, gz));
  const i = gx | 0, j = gz | 0, fx = gx - i, fz = gz - j, A = m.a, w = m.w;
  return ((A[j * w + i] * (1 - fx) + A[j * w + i + 1] * fx) * (1 - fz) + (A[(j + 1) * w + i] * (1 - fx) + A[(j + 1) * w + i + 1] * fx) * fz) / 10;
}
function slopeAt(x, z) { const e = 1.6; // wide enough to smooth the 4 m LiDAR cells so the slope (and the arrows) don't jump at cell edges
  return [(courseH(x + e, z) - courseH(x - e, z)) / (2 * e), (courseH(x, z + e) - courseH(x, z - e)) / (2 * e)]; }
function playsLike(d, tx, tz) { return d + (courseH(tx, tz) - courseH(GOLF.ball.x, GOLF.ball.z)) * 0.9; }
function bounceIn(x, z) { const f = GD.courseF, n = f.length / 2; let best = null, bd = 1e9;
  for (let i = 0, j = n - 1; i < n; j = i++) { const ax = f[2 * j], az = f[2 * j + 1], bx = f[2 * i], bz = f[2 * i + 1], dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)), qx = ax + dx * t, qz = az + dz * t, d = Math.hypot(qx - x, qz - z); if (d < bd) { bd = d; best = [qx, qz]; } }
  let ux = best[0] - x, uz = best[1] - z; const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
  for (const k of [6, 10, 16, 24]) { const qx = best[0] + ux * k, qz = best[1] + uz * k; if (onCourse(qx, qz) && golfLie(qx, qz) !== 'water') return [qx, qz]; }
  return [GOLF.prev.x, GOLF.prev.z]; }
function golfLie(x, z) {
  if (!onCourse(x, z)) return 'ob';
  if (inPoly(GD.waterF, x, z)) return 'water';
  if (inPoly(GD.greenF, x, z)) return 'green';
  if (inPoly(GD.bunkerF, x, z)) return 'bunker';
  if (inPoly(GD.teeF, x, z)) return 'tee';
  if (inPoly(GD.fairwayF, x, z)) return 'fairway';
  return 'rough';
}
const flat = list => list.map(p => p.flat());
async function loadGolf() {
  try { const r = await fetch('golf.json'); if (!r.ok) return; GD = await r.json(); } catch (e) { return; }
  if (GD.dem) { const m = GD.dem, bin = atob(m.d), a = new Uint16Array(m.w * m.h); for (let i = 0; i < a.length; i++) a[i] = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); m.a = a; m.d = null; }
  GD.courseF = GD.course.flat(); GD.greenF = flat(GD.green); GD.teeF = flat(GD.tee); GD.fairwayF = flat(GD.fairway); GD.bunkerF = flat(GD.bunker); GD.waterF = flat(GD.water);
  GD.flatP = []; for (const b of D.B) { const f = b.slice(6), m = f.length / 2; let cx = 0, cz = 0, r = 0; for (let i = 0; i < m; i++) { cx += f[2 * i]; cz += f[2 * i + 1]; } cx /= m; cz /= m; if (cx < GBB.x0 || cx > GBB.x1 || cz < GBB.z0 || cz > GBB.z1 || !pip(GD.courseF, cx, cz)) continue; for (let i = 0; i < m; i++) r = Math.max(r, Math.hypot(f[2 * i] - cx, f[2 * i + 1] - cz)); GD.flatP.push([cx, cz, r + 6]); }
}
function golfSkipTree(x, z) { // keep trees off fairways, greens, tees and the line of play
  if (!GD || x < GBB.x0 || x > GBB.x1 || z < GBB.z0 || z > GBB.z1) return false;
  if (inPoly(GD.fairwayF, x, z) || inPoly(GD.greenF, x, z) || inPoly(GD.teeF, x, z) || inPoly(GD.bunkerF, x, z) || inPoly(GD.waterF, x, z)) return true;
  for (const h of GD.holes) { const p = h.path; for (let i = 0; i < p.length - 1; i++) { const ax = p[i][0], az = p[i][1], bx = p[i + 1][0], bz = p[i + 1][1], dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz; const t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1); if (Math.hypot(ax + dx * t - x, az + dz * t - z) < 17) return true; } }
  return false;
}
function buildGolf() {
  if (!GD) return;
  const W = GBB.x1 - GBB.x0, H = GBB.z1 - GBB.z0, PX = 1.7, cw = Math.round(W * PX), chh = Math.round(H * PX);
  const tex = canvasTex(cw, chh, (c) => {
    const X = x => (x - GBB.x0) * PX, Z = z => (z - GBB.z0) * PX;
    const poly = (f, fill) => { c.beginPath(); f.forEach((p, i) => i ? c.lineTo(X(p[0]), Z(p[1])) : c.moveTo(X(p[0]), Z(p[1]))); c.closePath(); c.fillStyle = fill; c.fill(); };
    c.clearRect(0, 0, cw, chh);
    c.save(); c.beginPath(); GD.course.forEach((p, i) => i ? c.lineTo(X(p[0]), Z(p[1])) : c.moveTo(X(p[0]), Z(p[1]))); c.closePath(); c.clip();
    c.fillStyle = '#4e7d36'; c.fillRect(0, 0, cw, chh);
    for (let i = 0; i < 9000; i++) { c.fillStyle = Math.random() < 0.5 ? 'rgba(30,60,20,.10)' : 'rgba(140,190,90,.08)'; c.fillRect(Math.random() * cw, Math.random() * chh, 3 + Math.random() * 5, 2 + Math.random() * 4); }
    c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#bdb8a8'; c.lineWidth = 2.6 * PX;
    for (const p of GD.cartpath) { c.beginPath(); p.forEach((q, i) => i ? c.lineTo(X(q[0]), Z(q[1])) : c.moveTo(X(q[0]), Z(q[1]))); c.stroke(); }
    for (const f of GD.fairway) { poly(f, '#6aa845'); c.save(); c.clip(); for (let k = -chh; k < cw + chh; k += 14 * PX) { c.fillStyle = 'rgba(255,255,255,.06)'; c.beginPath(); c.moveTo(k, 0); c.lineTo(k + 7 * PX, 0); c.lineTo(k + 7 * PX - chh * 0.6, chh); c.lineTo(k - chh * 0.6, chh); c.fill(); } c.restore(); }
    for (const f of GD.tee) poly(f, '#72b24c');
    for (const f of GD.green) { c.save(); c.shadowColor = 'rgba(0,0,0,0)'; poly(f, '#5f9c3d'); c.restore(); }
    for (const f of GD.green) { const cx = f.reduce((a, p) => a + p[0], 0) / f.length, cz = f.reduce((a, p) => a + p[1], 0) / f.length; c.save(); c.translate(X(cx), Z(cz)); c.scale(0.86, 0.86); c.translate(-X(cx), -Z(cz)); poly(f, '#7cc256'); c.restore(); }
    for (const f of GD.bunker) poly(f, '#e8d9ae');
    for (const f of GD.water) poly(f, '#3d74a3');
    c.restore();
  });
  tex.anisotropy = 8; tex.colorSpace = THREE.SRGBColorSpace;
  const geo = new THREE.PlaneGeometry(W, H, Math.round(W / 4), Math.round(H / 4)); geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position; for (let i = 0; i < pos.count; i++) { const x = pos.getX(i) + (GBB.x0 + GBB.x1) / 2, z = pos.getZ(i) + (GBB.z0 + GBB.z1) / 2; pos.setY(i, courseH(x, z) + 0.14); } geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, transparent: false, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  mesh.position.set((GBB.x0 + GBB.x1) / 2, 0, (GBB.z0 + GBB.z1) / 2); mesh.receiveShadow = true; scene.add(mesh);
  for (let i = 0; i < GD.holes.length; i++) { const g = holeGreen(i); if (!g) continue; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let k = 0; k < g.length; k += 2) { x0 = Math.min(x0, g[k]); x1 = Math.max(x1, g[k]); z0 = Math.min(z0, g[k + 1]); z1 = Math.max(z1, g[k + 1]); }
    x0 -= 3; x1 += 3; z0 -= 3; z1 += 3; const gw = x1 - x0, gh = z1 - z0, PXg = 10, hh2 = GD.holes[i], th = Math.atan2(hh2.pin[0] - hh2.tee[0], hh2.pin[1] - hh2.tee[1]);
    const gt = canvasTex(Math.ceil(gw * PXg), Math.ceil(gh * PXg), (c, w, hgt) => { const X = x => (x - x0) * PXg, Z = z => (z - z0) * PXg; const path = () => { c.beginPath(); for (let k = 0; k < g.length; k += 2) k ? c.lineTo(X(g[k]), Z(g[k + 1])) : c.moveTo(X(g[k]), Z(g[k + 1])); c.closePath(); };
      c.clearRect(0, 0, w, hgt); c.lineJoin = 'round'; path(); c.strokeStyle = '#4f8f34'; c.lineWidth = 3.2 * PXg; c.stroke(); c.fillStyle = '#6cb648'; c.fill();
      c.save(); path(); c.clip(); c.translate(w / 2, hgt / 2); c.rotate(-th); for (let k = -w * 2; k < w * 2; k += 3 * PXg) { c.fillStyle = (k / (3 * PXg)) % 2 ? 'rgba(255,255,255,.075)' : 'rgba(0,40,0,.06)'; c.fillRect(-w * 2, k, w * 4, 3 * PXg); } c.setTransform(1, 0, 0, 1, 0, 0);
      for (let k = 0; k < 2500; k++) { c.fillStyle = Math.random() < 0.5 ? 'rgba(20,60,10,.07)' : 'rgba(200,255,160,.06)'; c.fillRect(Math.random() * w, Math.random() * hgt, 2, 2); } c.restore();
      path(); c.strokeStyle = 'rgba(30,70,20,.5)'; c.lineWidth = 1.2; c.stroke(); });
    gt.colorSpace = THREE.SRGBColorSpace; gt.anisotropy = 8;
    const gg = new THREE.PlaneGeometry(gw, gh, Math.ceil(gw / 1.5), Math.ceil(gh / 1.5)); gg.rotateX(-Math.PI / 2); const gp = gg.attributes.position; for (let k = 0; k < gp.count; k++) { const x = gp.getX(k) + (x0 + x1) / 2, z = gp.getZ(k) + (z0 + z1) / 2; gp.setY(k, courseH(x, z) + 0.155); } gg.computeVertexNormals();
    const gm = new THREE.Mesh(gg, new THREE.MeshLambertMaterial({ map: gt, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })); gm.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2); gm.receiveShadow = true; scene.add(gm); }
  // flags, cups, tee markers and a sign on every tee
  const pole = new THREE.MeshLambertMaterial({ color: 0xf6f6f2 }), blue = new THREE.MeshLambertMaterial({ color: 0x1f4fbf }), cup = new THREE.MeshBasicMaterial({ color: 0x111111 });
  GOLF.flags = [];
  for (const h of GD.holes) {
    const [px, pz] = h.pin, py = courseH(px, pz) + 0.14;
    const fp = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.3, 6), pole); fp.position.set(px, py + 1.15, pz); scene.add(fp);
    const ft = canvasTex(64, 44, (c, w, hh) => { c.fillStyle = '#ffcb05'; c.fillRect(0, 0, w, hh); c.fillStyle = '#00274c'; c.font = '700 30px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(h.n), w / 2, hh / 2 + 2); });
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.42), new THREE.MeshLambertMaterial({ map: ft, side: THREE.DoubleSide })); fl.position.set(px + 0.3, py + 2.05, pz); scene.add(fl); GOLF.flags.push(fl);
    const cp = new THREE.Mesh(new THREE.CircleGeometry(0.085, 18), cup); cp.rotation.x = -Math.PI / 2; cp.position.set(px, py + 0.03, pz); scene.add(cp);
    const cr = new THREE.Mesh(new THREE.RingGeometry(0.085, 0.11, 18), new THREE.MeshBasicMaterial({ color: 0xf4f4f0 })); cr.rotation.x = -Math.PI / 2; cr.position.set(px, py + 0.032, pz); scene.add(cr);
    const [tx, tz] = h.tee, ty = courseH(tx, tz) + 0.14, a = Math.atan2(h.path[1][0] - tx, h.path[1][1] - tz), qx = Math.cos(a), qz = -Math.sin(a);
    for (const sd of [-1, 1]) { const tm = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), blue); tm.position.set(tx + qx * sd * 2.5, ty + 0.1, tz + qz * sd * 2.5); scene.add(tm); }
    const sg = textPanel(1.6, 0.8, `#${h.n} · PAR ${h.par} · ${h.yd}`, '#00274c', '#ffcb05', '700 34px Oswald, Impact, sans-serif'); sg.position.set(tx - qx * 4.5, ty + 1.1, tz - qz * 4.5); sg.rotation.y = a + Math.PI; scene.add(sg);
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.8, 0.08), new THREE.MeshLambertMaterial({ color: 0x3a2a1a })); sp.position.set(tx - qx * 4.5, ty + 0.4, tz - qz * 4.5); scene.add(sp);
  }
  // clubhouse sign + the ball, aim line, golf cart
  const h1 = GD.holes[0];
  { const [tx, tz] = h1.tee, a = Math.atan2(h1.path[1][0] - tx, h1.path[1][1] - tz); const s = textPanel(4.6, 1.3, 'U-M GOLF COURSE · 1ST TEE', '#00274c', '#ffcb05', '700 44px Oswald, Impact, sans-serif'); const sx = tx - Math.sin(a) * 3 + Math.cos(a) * 9, sz = tz - Math.cos(a) * 3 - Math.sin(a) * 9; s.position.set(sx, courseH(sx, sz) + 2.2, sz); s.rotation.y = a + Math.PI; scene.add(s); }
  GOLF.ballM = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x333333 })); GOLF.ballM.visible = false; scene.add(GOLF.ballM);
  GOLF.beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 30, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xffcb05, transparent: true, opacity: 0.35, depthWrite: false })); GOLF.beacon.visible = false; scene.add(GOLF.beacon);
  GOLF.aimLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 40 }, () => new THREE.Vector3())), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 1.2, gapSize: 0.8 })); GOLF.aimLine.visible = false; scene.add(GOLF.aimLine);
  GOLF.trail = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(600), 3)), new THREE.LineBasicMaterial({ color: 0xffcb05 })); GOLF.trail.frustumCulled = false; GOLF.trail.visible = false; scene.add(GOLF.trail);
  { const g = new THREE.Group(); const disc = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.95, 24), new THREE.MeshBasicMaterial({ color: 0xffcb05, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false })); disc.rotation.x = -Math.PI / 2; g.add(disc);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 3, 6), new THREE.MeshBasicMaterial({ color: 0xffcb05 })); post.position.y = 1.5; g.add(post); g.visible = false; scene.add(g); GOLF.landM = g; }
  GOLF.ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.1, 28), new THREE.MeshBasicMaterial({ color: 0xffcb05, side: THREE.DoubleSide, transparent: true, opacity: 0.8, depthWrite: false })); GOLF.ring.rotation.x = -Math.PI / 2; GOLF.ring.visible = false; scene.add(GOLF.ring);
  { const c = new THREE.Group(), L = c2 => new THREE.MeshLambertMaterial({ color: c2 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.55, 2.3), L(0xf2f2ee)); body.position.y = 0.6; c.add(body);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.5, 0.5), L(0x00274c)); seat.position.set(0, 0.98, -0.15); seat.scale.y = 0.5; c.add(seat);
    const sback = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.7, 0.12), L(0x00274c)); sback.position.set(0, 1.45, -0.42); c.add(sback);
    for (const sx of [-0.55, 0.55]) for (const sz of [-0.6, 0.75]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.2, 5), L(0x333333)); p.position.set(sx, 1.75, sz); p.scale.y = 1.4; c.add(p); }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.08, 1.7), L(0x00274c)); roof.position.set(0, 2.5, 0.1); c.add(roof);
    for (const sx of [-0.62, 0.62]) for (const sz of [-0.75, 0.75]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.16, 12), L(0x111111)); w.rotation.z = Math.PI / 2; w.position.set(sx, 0.22, sz); c.add(w); }
    const bag = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.9, 8), L(0xffcb05)); bag.position.set(0.3, 1.1, -0.85); bag.rotation.x = 0.3; c.add(bag);
    const drv = makePerson({ ...look, hat: look.hat }); drv.userData.noIK = true; drv.position.set(-0.28, 0.24, -0.15); c.add(drv); GOLF.cartDriver = drv; drv.userData.cur = false; animatePerson(drv, 0, 1, 'sit');
    c.visible = false; scene.add(c); GOLF.cart = c; }
  GOLF.inter = { x: 0, z: 0, r: 0, label: 'Address the ball', act: () => golfAddress() }; interactables.push(GOLF.inter);
  GOLF.play = { x: h1.tee[0] - Math.sin(Math.atan2(h1.path[1][0] - h1.tee[0], h1.path[1][1] - h1.tee[1])) * 4, z: h1.tee[1] - Math.cos(Math.atan2(h1.path[1][0] - h1.tee[0], h1.path[1][1] - h1.tee[1])) * 4, r: 4, label: 'Play the U-M Golf Course (18 holes)', act: () => golfChoice() }; interactables.push(GOLF.play);
  landmarks['U-M Golf Course'] = { x: h1.tee[0] - Math.sin(Math.atan2(h1.path[1][0] - h1.tee[0], h1.path[1][1] - h1.tee[1])) * 7, z: h1.tee[1] - Math.cos(Math.atan2(h1.path[1][0] - h1.tee[0], h1.path[1][1] - h1.tee[1])) * 7 };
}
function golfChoice(startHole) {
  if (!GD) return; state = 'golfpick'; keys.clear(); try { if (document.exitPointerLock && locked()) document.exitPointerLock(); } catch (e) {}
  const sel = $('#gStartHole'); if (!sel.options.length) GD.holes.forEach((h, i) => { const o = document.createElement('option'); o.value = i; o.textContent = `Hole ${h.n} · Par ${h.par} · ${h.yd} yds`; sel.appendChild(o); });
  sel.value = String(startHole || 0); $('#golfPick').classList.remove('hide');
}
function golfBegin(mode) {
  $('#golfPick').classList.add('hide'); state = 'play'; GOLF.on = true; GOLF.mode = mode; GOLF.card = GD.holes.map(() => null); act('golf_round'); act(mode === 'cart' ? 'golf_cart' : 'golf_walk');
  golfHole(+$('#gStartHole').value || 0, true); $('#golfUI').classList.remove('hide');
  toast(mode === 'cart' ? 'You grab a cart and a full bag. Fore!' : 'You throw the bag over your shoulder and walk. Old school. Fore!', 4);
}
function golfHole(i, first) {
  const h = GD.holes[i]; GOLF.drive = null; GOLF.walkTo = null; GOLF.hole = i; GOLF.s = 0; GOLF.lie = 'tee'; GOLF.shots = [{ x: h.tee[0], z: h.tee[1], yd: 0, lie: 'tee' }]; GOLF.last = ''; GOLF.measure = null; GOLF.restDone = false; [GOLF.trail, GOLF.landM].forEach(m => m && (m.visible = false));
  const [tx, tz] = h.tee; GOLF.ball.set(tx, courseH(tx, tz) + 0.25, tz); GOLF.prev.copy(GOLF.ball); GOLF.ballM.visible = true;
  const go = () => { leaveInsideNow(); golfAddress(true); cam.snap = true; if (!TOUCH || innerWidth > 700) holeMapOpen(true); };
  GOLF.phase = 'tee'; fade(go); if (!first) setTimeout(() => toast(`Hole ${h.n} · Par ${h.par} · ${h.yd} yds. You're on the tee.`, 3.5), 500);
}
function smartAim() {
  const b = GOLF.ball, h = GD.holes[GOLF.hole]; if (GOLF.club === PUTTER) return golfAim(); const c = CLUBS[GOLF.club], reach = c[1] / YD * (GOLF.lie === 'rough' ? 0.82 : 1) * (1 + c[3] * 0.6), pd = pinDist();
  if (pd <= reach * 1.05) return golfAim();
  const P = h.path; let si = 0, bd = 1e9; for (let i = 0; i < P.length - 1; i++) { const d = segDist(P[i][0], P[i][1], P[i + 1][0], P[i + 1][1], b.x, b.z); if (d < bd) { bd = d; si = i; } }
  for (let i = si; i < P.length - 1; i++) { const [ax, az] = P[i], [cx, cz] = P[i + 1], L = Math.hypot(cx - ax, cz - az) || 1; for (let t = 0; t <= L; t += 2) { const x = ax + (cx - ax) * t / L, z = az + (cz - az) * t / L; if (Math.hypot(x - h.pin[0], z - h.pin[1]) >= pd) continue; if (Math.hypot(x - b.x, z - b.z) >= reach) return Math.atan2(x - b.x, z - b.z); } }
  return golfAim();
}
function golfAim() { const [px, pz] = GD.holes[GOLF.hole].pin; return Math.atan2(px - GOLF.ball.x, pz - GOLF.ball.z); }
function pinDist() { const [px, pz] = GD.holes[GOLF.hole].pin; return Math.hypot(px - GOLF.ball.x, pz - GOLF.ball.z); }
function autoClub() { if (GOLF.lie === 'green') return PUTTER; const y = pinDist() * YD * (GOLF.lie === 'rough' ? 1.12 : GOLF.lie === 'bunker' ? 1.3 : 1); const top = GOLF.lie === 'tee' ? 0 : 1; for (let k = PUTTER - 1; k >= top; k--) if (CLUBS[k][1] >= y) return k; return top; }
function golfAddress(snap) {
  if (!GOLF.on) return; GOLF.away = false; GOLF.sw = null; SWP.ph = null; GOLF.phase = 'address'; GOLF.lock = true; GOLF.club = autoClub(); GOLF.aim = smartAim(); GOLF.manualAim = false; GOLF.sw = null; GOLF.cam = null; GOLF.hideMe = false; if (GOLF.cart) GOLF.cart.visible = GOLF.mode === 'cart';
  if (GOLF.mode === 'cart') { const a = GOLF.aim, b = GOLF.ball; GOLF.cart.position.set(b.x - Math.cos(a) * 3.2 - Math.sin(a) * 2, courseH(b.x, b.z), b.z + Math.sin(a) * 3.2 - Math.cos(a) * 2); GOLF.cart.rotation.y = a; GOLF.cartDriver.visible = false; }
  golfPlaceMe(); try { if (document.exitPointerLock && locked()) document.exitPointerLock(); } catch (e) {}
}
function golfPlaceMe() { const a = GOLF.aim, b = GOLF.ball, putt = GOLF.club === PUTTER, lx = Math.cos(a), lz = -Math.sin(a), st = putt ? 0.46 : GOLF.club <= 2 ? 0.95 : 0.85;
  me.pos.set(b.x + lx * st - Math.sin(a) * 0.08, courseH(b.x, b.z), b.z + lz * st - Math.cos(a) * 0.08); me.vy = 0; me.heading = Math.atan2(-lx, -lz); cam.yaw = a + Math.PI; GOLF.hideMe = false;
  if (putt) { GOLF.cam = new THREE.Vector3(b.x + lx * 0.25, b.y - 0.05, b.z + lz * 0.25); cam.pitch = 0.26; cam.dist = Math.min(6, 3.4 + pinDist() * 0.1); }
  else { GOLF.cam = new THREE.Vector3(b.x + lx * 0.4, b.y + 0.45, b.z + lz * 0.4); cam.pitch = 0.14; cam.dist = 6.5; } cam.snap = true; }
function golfQuit() { GOLF.drive = null; GOLF.walkTo = null; GOLF.on = false; GOLF.lock = false; GOLF.phase = 'off'; GOLF.cam = null; GOLF.hideMe = false; [GOLF.ballM, GOLF.aimLine, GOLF.ring, GOLF.beacon, GOLF.cart, GOLF.trail, GOLF.landM].forEach(m => m && (m.visible = false)); $('#golfUI').classList.add('hide'); $('#golfCard').classList.add('hide'); $('#swingPad').classList.add('hide'); holeMapOpen(false); SWP.show = false; SWP.ph = null; }
function golfStepAway() { if (GOLF.phase !== 'address' || SWP.ph) return; GOLF.phase = 'walk'; GOLF.lock = false; GOLF.away = true; GOLF.hideMe = false; GOLF.cam = null; toast('Stepped away. Walk back to your ball and you’ll be set up to hit.', 3); }
function golfSwing() {
  if (!GOLF.on || GOLF.phase !== 'address') return;
  if (!GOLF.sw) { GOLF.sw = { t: 0 }; me.emote = 'throw'; return; }
  const t = GOLF.sw.t, pw = t < 1 ? t : 2 - t; GOLF.sw = null; golfHit(clamp(pw, 0.02, 1));
}
function golfHit(pw, path) {
  const c = CLUBS[GOLF.club], putt = GOLF.club === PUTTER, lie = GOLF.lie, b = GOLF.ball;
  GOLF.s++; GOLF.prev.copy(b); GOLF.lastPutt = putt; GOLF.ftT = 0; act(putt ? 'golf_putt' : 'golf_shot'); if (GOLF.arrows) GOLF.arrows.visible = false;
  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
  let dist, apex, roll, err;
  const pR = (path || 0) * Math.PI / 180, mouse = path != null; let curve = 0;
  if (putt) { const D = Math.max(pinDist(), 1.5); dist = pw * 2 * D * (lie === 'green' ? 1 : 0.55); apex = 0; roll = 0; err = gauss() * (0.6 + D * 0.04) * (mouse ? 0.5 : 1) * Math.PI / 180 - 0.2 * pR; }
  else { const lf = { tee: 1, fairway: 1, green: 1, rough: 0.82, bunker: c[0] === 'Sand Wedge' || c[0] === 'Lob Wedge' ? 0.85 : 0.55 }[lie] || 1;
    dist = c[1] / YD * pw * lf; apex = dist * c[2]; roll = dist * c[3] * (lie === 'rough' ? 0.6 : 1);
    err = gauss() * c[4] * (mouse ? 0.35 : 1) * (lie === 'rough' ? 1.4 : lie === 'bunker' ? 1.8 : 1) * (pw > 0.97 ? 1.8 : 1) * Math.PI / 180 - 0.25 * pR;
    curve = -0.55 * pR * dist * (0.6 + 0.4 * c[4] / 3.2); }
  const a = GOLF.aim + err, Rx = -Math.cos(a), Rz = Math.sin(a);
  if (putt && lie === 'green' && pw > 0.2 && pw < 0.9) dist = puttPace(a) * (1 + gauss() * 0.025); // forgiving pace: any reasonable stroke is cleaned up to die just past the hole, so the read and the aim are the skill
  if (!putt) for (let k = 0; k < 2; k++) { const lx = b.x + Math.sin(a) * dist + Rx * curve, lz = b.z + Math.cos(a) * dist + Rz * curve; dist = Math.max(dist * 0.6, dist - (courseH(lx, lz) - courseH(b.x, b.z)) * 0.45); }
  const land = new THREE.Vector3(b.x + Math.sin(a) * dist + Rx * curve, 0, b.z + Math.cos(a) * dist + Rz * curve); land.y = courseH(land.x, land.z) + 0.25;
  GOLF.fly = { from: b.clone(), land, a: a - Math.atan2(2 * curve, Math.max(dist, 1)), a0: a, dist, curve, Rx, Rz, apex, roll, putt, pw, lf: c[2], fromLie: lie, t: 0, T: putt ? Math.max(0.6, dist / 3.2) : 0.9 + dist / 85, stage: putt ? 'roll' : 'air' };
  GOLF.trailN = 0; if (GOLF.trail) { GOLF.trail.visible = !putt; GOLF.trail.geometry.setDrawRange(0, 0); } if (GOLF.landM) GOLF.landM.visible = false;
  if (putt) { const fr = ROLLFR[lie] || 2, v0 = Math.sqrt(2 * fr * dist); Object.assign(GOLF.fly, { px: b.x, pz: b.z, vx: Math.sin(a) * v0, vz: Math.cos(a) * v0 }); }
  GOLF.hideMe = false;
  GOLF.phase = 'fly'; GOLF.lock = true; GOLF.aimLine.visible = false; GOLF.ring.visible = false;
}
function puttPace(a) { // bisect the start speed whose roll (real slope, same physics as the putt) finishes ~0.45 m past the hole, measured along the ball-to-pin line
  const b = GOLF.ball, [px, pz] = GD.holes[GOLF.hole].pin, D = Math.hypot(px - b.x, pz - b.z) || 1, ux = (px - b.x) / D, uz = (pz - b.z) / D, fr = ROLLFR.green, goal = D + 0.45;
  const run = v0 => { const F = { px: b.x, pz: b.z, vx: Math.sin(a) * v0, vz: Math.cos(a) * v0 }; for (let i = 0; i < 1500; i++) { const r = rollStep(F, 1 / 60); if (r) break; } return (F.px - b.x) * ux + (F.pz - b.z) * uz; };
  let lo = 0.2, hi = Math.sqrt(2 * fr * goal) * 2.2; for (let k = 0; k < 22; k++) { const m = (lo + hi) / 2; if (run(m) < goal) lo = m; else hi = m; }
  const v = (lo + hi) / 2; return v * v / (2 * fr); }
const ROLLFR = { green: 0.62, fairway: 1.7, tee: 1.7, rough: 4.5, bunker: 14 };
// Ball-turf impact, after the published golf-ball bounce models (Haake; Penner, "The run of a golf ball"): each impact keeps a fraction
// of the vertical speed (coefficient of restitution), friction takes some horizontal speed, and backspin bites in proportion to how hard
// the ball comes down, so steep, spinning approaches check on soft greens while low, spinless chips release. Firm fairways keep more bounce.
const TURF = { green: { e: 0.24, f: 0.42, g: 0.72 }, fairway: { e: 0.38, f: 0.33, g: 0.30 }, tee: { e: 0.38, f: 0.33, g: 0.30 }, rough: { e: 0.18, f: 0.6, g: 0.1 }, bunker: { e: 0.02, f: 0.95, g: 0 } };
function golfImpact(F) { const lie = golfLie(F.px, F.pz), T = TURF[lie] || TURF.rough;
  F.bvh = Math.max(-0.05 * F.V0, F.bvh * (1 - T.f) - F.sp * F.bvy * T.g); F.bvy *= T.e; F.sp *= 0.3; F.nb++;
  if (F.bvy > 1.0 && F.nb < 6 && lie !== 'bunker') { F.bx = F.px; F.bz = F.pz; F.t = 0; F.hopT = 2 * F.bvy / 9.8; return; }
  // done hopping: roll out with what's left (spin-back rolls toward the golfer)
  const v = F.bvh; F.stage = 'roll'; F.t = 0; F.vx = Math.sin(F.a) * v; F.vz = Math.cos(F.a) * v; if (lie === 'bunker') { F.vx = F.vz = 0; } }
function rollStep(F, h) { // one physics step of a rolling ball: friction for the lie plus gravity down the real slope
  const lie = golfLie(F.px, F.pz); if (lie === 'water' || lie === 'ob') return lie;
  const fr = ROLLFR[lie] || 2, [gx, gz] = slopeAt(F.px, F.pz); let sx = -6 * gx, sz = -6 * gz; const sm0 = Math.hypot(sx, sz), cap = 6 * (lie === 'green' ? 0.035 : 0.12); if (sm0 > cap) { sx *= cap / sm0; sz *= cap / sm0; } const sm = Math.min(sm0, cap);
  const s = Math.hypot(F.vx, F.vz); if (s < 0.05 && sm < fr * 0.9) { F.vx = F.vz = 0; return 'stop'; }
  if (s > 0) { const dv = Math.min(s, fr * h); F.vx -= F.vx / s * dv; F.vz -= F.vz / s * dv; }
  F.vx += sx * h; F.vz += sz * h; F.px += F.vx * h; F.pz += F.vz * h; return null; }
function closestOnSeg(ax, az, bx, bz, px, pz) { const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1); return { t, d: Math.hypot(ax + dx * t - px, az + dz * t - pz) }; }
function golfUpdate(dt) {
  if (!GD) return;
  // the course is snow-free
  if (snow) { const oc = !curRoom() && onCourse(camera.position.x, camera.position.z); snow.visible = !oc && !curRoom(); }
  slopeArrows(dt); golfPose(dt); if (GOLF.play) GOLF.play.r = GOLF.on ? 0 : 4; document.body.classList.toggle('golfing', GOLF.on);
  if (!GOLF.on) return;
  const h = GD.holes[GOLF.hole], b = GOLF.ball, [px, pz] = h.pin;
  { const small = GOLF.phase !== 'fly' || GOLF.lastPutt ? (GOLF.lie === 'green' || GOLF.club === PUTTER || GOLF.phase === 'holed') : false, tg = small ? 0.42 : 1, sc = GOLF.ballM.scale.x + (tg - GOLF.ballM.scale.x) * Math.min(1, dt * 8); GOLF.ballM.scale.setScalar(sc); GOLF.ballDrop = 0.11 * (1 - sc); }
  if (GOLF.phase !== 'holed') { GOLF.ballM.position.copy(b); GOLF.ballM.position.y = Math.max(b.y, courseH(b.x, b.z) + 0.25) - GOLF.ballDrop; }
  GOLF.beacon.visible = GOLF.phase === 'walk'; GOLF.beacon.position.set(b.x, b.y + 15, b.z);
  GOLF.inter.x = b.x; GOLF.inter.z = b.z; GOLF.inter.r = GOLF.phase === 'walk' ? 3 : 0;
  if (GOLF.phase === 'walk' && !GOLF.drive) { const dd = Math.hypot(me.pos.x - b.x, me.pos.z - b.z); if (GOLF.away && dd > 4.5) GOLF.away = false;
    if (!GOLF.away && dd < 2.6 && !me.onBike) { golfAddress(); toast('Ready to hit. Swing on the pad: press, pull down, push up through the ball.', 3); } }
  GOLF.flags.forEach((f, i) => { f.rotation.y = Math.sin(performance.now() / 600 + i) * 0.4; });
  if (GOLF.phase === 'walk' && GOLF.mode === 'cart' && !GOLF.drive && !GOLF.walkTo && !(GOLF.lastPutt && GOLF.lie === 'green')) { let tx, tz; const g = holeGreen(GOLF.hole);
    if (GOLF.lie === 'green' && g) { let ux = me.pos.x - b.x, uz = me.pos.z - b.z; const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L; tx = b.x; tz = b.z; for (let i = 0; i < 90 && (pip(g, tx, tz) || Math.hypot(tx - b.x, tz - b.z) < 3); i++) { tx += ux; tz += uz; } tx += ux * 5; tz += uz * 5; }
    else { const a0 = Math.atan2(b.x - me.pos.x, b.z - me.pos.z); tx = b.x - Math.sin(a0) * 4; tz = b.z - Math.cos(a0) * 4; }
    const a = Math.atan2(tx - me.pos.x, tz - me.pos.z), d = Math.hypot(tx - me.pos.x, tz - me.pos.z); GOLF.drive = { from: me.pos.clone(), a, d, tx, tz, t: 0, T: clamp(d / 11, 0.8, 6), green: GOLF.lie === 'green' }; GOLF.hideMe = true; GOLF.cart.visible = true; GOLF.cartDriver.visible = true; }
  if (GOLF.drive) { const D = GOLF.drive; D.t += dt; const f = Math.min(1, D.t / D.T), e = f * f * (3 - 2 * f);
    const x = D.from.x + (D.tx - D.from.x) * e, z = D.from.z + (D.tz - D.from.z) * e; GOLF.cart.position.set(x, courseH(x, z), z); if (D.d > 1) GOLF.cart.rotation.y = D.a; me.pos.set(x, courseH(x, z), z); cam.yaw = D.a + Math.PI; cam.dist = 8; cam.pitch = 0.2;
    if (f >= 1) { GOLF.drive = null; GOLF.hideMe = false; GOLF.cartDriver.visible = false;
      if (D.green) { const a2 = golfAim(), sx = b.x - Math.sin(a2) * 0.9, sz = b.z - Math.cos(a2) * 0.9; GOLF.walkTo = { fx: me.pos.x, fz: me.pos.z, tx: sx, tz: sz, t: 0, T: Math.max(0.6, Math.hypot(sx - me.pos.x, sz - me.pos.z) / 3.2) }; toast('You park the cart off the green and walk to your ball.', 2.4); }
      else golfAddress(); } }
  if (GOLF.walkTo) { const W2 = GOLF.walkTo; W2.t += dt; const f = Math.min(1, W2.t / W2.T), x = W2.fx + (W2.tx - W2.fx) * f, z = W2.fz + (W2.tz - W2.fz) * f; me.pos.set(x, courseH(x, z), z); me.heading = Math.atan2(W2.tx - W2.fx, W2.tz - W2.fz); me.walkAnim = true; cam.yaw = me.heading + Math.PI; cam.dist = 6; cam.pitch = 0.25;
    if (f >= 1) { GOLF.walkTo = null; me.walkAnim = false; golfAddress(); } }
  if (GOLF.phase === 'address') {
    const putt = GOLF.club === PUTTER; if (!SWP.ph) { if (keys.has('KeyA') || keys.has('ArrowLeft')) { GOLF.aim += dt * (putt ? 0.12 : 0.45); GOLF.manualAim = true; } if (keys.has('KeyD') || keys.has('ArrowRight')) { GOLF.aim -= dt * (putt ? 0.12 : 0.45); GOLF.manualAim = true; } }
    golfPlaceMe(); cam.snap = false;
    const c = CLUBS[GOLF.club], carry = putt ? Math.min(pinDist(), 30) : c[1] / YD * (GOLF.lie === 'rough' ? 0.82 : 1); const pts = GOLF.aimLine.geometry.attributes.position;
    for (let i = 0; i < 40; i++) { const f = i / 39, x = b.x + Math.sin(GOLF.aim) * carry * f, z = b.z + Math.cos(GOLF.aim) * carry * f; pts.setXYZ(i, x, courseH(x, z) + 0.2 + (putt ? 0 : Math.sin(f * Math.PI) * carry * c[2] * 0.4), z); }
    pts.needsUpdate = true; GOLF.aimLine.computeLineDistances(); GOLF.aimLine.visible = true;
    const lx = b.x + Math.sin(GOLF.aim) * carry, lz = b.z + Math.cos(GOLF.aim) * carry; GOLF.ring.position.set(lx, courseH(lx, lz) + 0.22, lz); GOLF.ring.visible = !putt; GOLF.ring.scale.setScalar(Math.max(1, carry / 90));
    if (GOLF.sw) { GOLF.sw.t += dt * (putt ? 0.75 : 1); if (GOLF.sw.t > 2) { GOLF.sw = null; toast('You backed off. Press Space to start your swing again.', 2.5); } }
  }
  if (GOLF.phase === 'holed' && GOLF.ballM.visible) { GOLF.sinkT += dt; const [qx, qz] = h.pin; GOLF.ballM.position.set(qx, courseH(qx, qz) + 0.25 - (GOLF.ballDrop || 0) - Math.min(0.35, GOLF.sinkT * 0.5), qz); if (GOLF.sinkT > 0.8) GOLF.ballM.visible = false; return; }
  if (GOLF.phase === 'holed' && GOLF.nextT > 0 && state === 'golfcard') { GOLF.nextT -= dt; const nx = GOLF.nextIdx; const t2 = nx == null ? 'Finish the round ⟶' : `Next: Hole ${GD.holes[nx].n} · Par ${GD.holes[nx].par} ⟶  (${Math.ceil(GOLF.nextT)})`; if ($('#gcNext').textContent !== t2) $('#gcNext').textContent = t2; if (GOLF.nextT <= 0) golfNext(); return; }
  if (GOLF.phase === 'rest') { GOLF.restT -= dt; GOLF.cam = b.clone(); if (GOLF.restT <= 0) { GOLF.restDone = true; golfLanded(GOLF.restLie); } }
  if (GOLF.phase === 'fly' && GOLF.fly) {
    const F = GOLF.fly; F.t += dt;
    if (F.stage === 'air') { const f = Math.min(1, F.t / F.T), cf = F.curve * f * f; b.set(F.from.x + Math.sin(F.a0) * F.dist * f + F.Rx * cf, F.from.y + (F.land.y - F.from.y) * f, F.from.z + Math.cos(F.a0) * F.dist * f + F.Rz * cf); b.y += Math.sin(f * Math.PI) * F.apex;
      if (GOLF.trail && GOLF.trailN < 200) { GOLF.trail.geometry.attributes.position.setXYZ(GOLF.trailN++, b.x, b.y, b.z); GOLF.trail.geometry.attributes.position.needsUpdate = true; GOLF.trail.geometry.setDrawRange(0, GOLF.trailN); } GOLF.cam = b.clone(); cam.dist = 9; cam.pitch = 0.12;
      if (f >= 1) { const lie = golfLie(F.land.x, F.land.z); if (lie === 'water' || lie === 'ob') return golfLanded(lie);
        // landing: speed and angle from the club and how full the swing was; backspin from loft, less on part swings and out of the rough
        const pwF = Math.min(1, F.pw || 1), th = (30 + 70 * F.lf) * (0.62 + 0.38 * Math.min(1, pwF / 0.7)) * Math.PI / 180, V = 7 + 0.09 * F.dist;
        F.bvh = V * Math.cos(th); F.bvy = V * Math.sin(th); F.V0 = V; F.sp = clamp((F.lf - 0.06) / 0.26, 0, 1) * Math.pow(pwF, 1.8) * (F.fromLie === 'rough' ? 0.45 : F.fromLie === 'bunker' ? 0.75 : 1);
        F.stage = 'bounce'; F.t = 0; F.px = F.land.x; F.pz = F.land.z; F.nb = 0; golfImpact(F); if (F.stage === 'done') return;
        const ci = closestOnSeg(F.from.x, F.from.z, F.land.x, F.land.z, px, pz); if (Math.hypot(F.land.x - px, F.land.z - pz) < 0.12) { b.set(px, courseH(px, pz), pz); return golfHoled(); } } }
    else if (F.stage === 'bounce') { // a hop: straight line along the shot plus gravity, then the next impact
      const x = F.bx + Math.sin(F.a) * F.bvh * F.t, z = F.bz + Math.cos(F.a) * F.bvh * F.t, h = F.bvy * F.t - 4.9 * F.t * F.t;
      b.set(x, courseH(x, z) + 0.25 + Math.max(0, h), z); GOLF.cam = b.clone();
      if (GOLF.trail && GOLF.trailN < 200) { GOLF.trail.geometry.attributes.position.setXYZ(GOLF.trailN++, b.x, b.y, b.z); GOLF.trail.geometry.attributes.position.needsUpdate = true; GOLF.trail.geometry.setDrawRange(0, GOLF.trailN); }
      if (F.t >= F.hopT) { F.px = x; F.pz = z; const lie = golfLie(x, z); if (lie === 'water' || lie === 'ob') return golfLanded(lie); if (Math.hypot(x - px, z - pz) < 0.1) { b.set(px, courseH(px, pz), pz); return golfHoled(); } golfImpact(F); } }
    else { let res = null; const n = 4, hh = dt / n;
      for (let k = 0; k < n && !res; k++) { const ox = F.px, oz = F.pz; res = rollStep(F, hh); const sp = Math.hypot(F.vx, F.vz), ci = closestOnSeg(ox, oz, F.px, F.pz, px, pz);
        if (ci.d < 0.085 && sp < 1.35) { b.set(px, courseH(px, pz), pz); return golfHoled(); }
        if (ci.d < 0.085 && !F.lipped) { F.lipped = true; const r2 = (Math.random() < 0.5 ? -1 : 1) * 0.45, c2 = Math.cos(r2), s2 = Math.sin(r2), vx = F.vx; F.vx = (vx * c2 - F.vz * s2) * 0.6; F.vz = (vx * s2 + F.vz * c2) * 0.6; toast('Lipped out!', 1.6); } }
      b.set(F.px, courseH(F.px, F.pz) + 0.25, F.pz);
      if (GOLF.trail && GOLF.trail.visible && GOLF.trailN < 200) { GOLF.trail.geometry.attributes.position.setXYZ(GOLF.trailN++, b.x, b.y + 0.05, b.z); GOLF.trail.geometry.attributes.position.needsUpdate = true; GOLF.trail.geometry.setDrawRange(0, GOLF.trailN); } GOLF.cam = b.clone(); if (F.putt) { cam.dist = 4.5; cam.pitch = 0.3; }
      if (res === 'water' || res === 'ob') return golfLanded(res);
      if (res === 'stop' || F.t > 25) golfLanded(golfLie(b.x, b.z)); }
  }
  golfUI();
}
function golfLanded(lie) {
  const b = GOLF.ball, h = GD.holes[GOLF.hole];
  if (lie === 'ob') { const q = bounceIn(b.x, b.z); b.set(q[0], courseH(q[0], q[1]) + 0.25, q[1]); lie = golfLie(b.x, b.z); if (lie === 'ob') lie = 'rough'; toast('Into the tree line! It kicks back in bounds. No penalty.', 3); }
  if (!GOLF.restDone) { GOLF.fly = null; GOLF.phase = 'rest'; GOLF.restT = 1.6; GOLF.restLie = lie; GOLF.cam = b.clone(); cam.dist = 13; cam.pitch = 0.42; return; }
  GOLF.restDone = false; GOLF.fly = null; GOLF.cam = null;
  const shotYd = Math.round(Math.hypot(b.x - GOLF.prev.x, b.z - GOLF.prev.z) * YD), landX = b.x, landZ = b.z;
  if (GOLF.landM) { GOLF.landM.position.set(b.x, courseH(b.x, b.z) + 0.16, b.z); GOLF.landM.visible = !GOLF.lastPutt && golfLie(b.x, b.z) !== 'green'; }
  if (lie === 'water' || lie === 'ob') { GOLF.s++; toast(lie === 'water' ? 'Splash! In the water. Penalty stroke, take a drop.' : 'Out of bounds! Stroke and distance.', 3.5);
    if (lie === 'water') { const d = new THREE.Vector3().subVectors(GOLF.prev, b); for (let k = 0; k < 60 && golfLie(b.x, b.z) === 'water'; k++) b.addScaledVector(d.normalize(), 3); } else b.copy(GOLF.prev);
    b.y = courseH(b.x, b.z) + 0.25; GOLF.lie = golfLie(b.x, b.z); GOLF.shots.push({ x: landX, z: landZ, pen: true, yd: shotYd, lie }); }
  else GOLF.lie = lie;
  GOLF.shots.push({ x: b.x, z: b.z, yd: shotYd, lie: GOLF.lie });
  { const LN = { green: 'Green', fairway: 'Fairway', rough: 'Rough', bunker: 'Bunker', tee: 'Tee box', water: 'Water', ob: 'Out of bounds' };
    GOLF.last = `Last shot: ${shotYd} yds · ${LN[lie] || lie}` + (lie === 'water' || lie === 'ob' ? ' (+1)' : '') + ` · ${GOLF.lie === 'green' ? Math.round(pinDist() * 3.28) + ' ft' : Math.round(pinDist() * YD) + ' yds'} to the pin`; }
  if (GOLF.lie === 'green' && pinDist() < 0.6) { GOLF.s++; toast('Tap-in.', 1.5); b.set(h.pin[0], courseH(h.pin[0], h.pin[1]), h.pin[1]); return golfHoled(); }
  if (GOLF.s >= 10) { toast('Pick it up: that one is a 10. Next hole.', 3); GOLF.card[GOLF.hole] = 10; return setTimeout(golfNext, 1800); }
  const yd = Math.round(pinDist() * YD); if (lie !== 'water' && lie !== 'ob') toast(`${shotYd} yd shot · ` + ({ green: `On the green, ${Math.round(pinDist() * 3.28)} ft from the hole.`, fairway: `Fairway, ${yd} yds to the pin.`, rough: `In the rough, ${yd} yds to the pin.`, bunker: `Bunker! ${yd} yds out. Wedges get out best.`, tee: `${yd} yds to the pin.` }[GOLF.lie] || ''), 3.2);
  if (GOLF.mode === 'cart' && GOLF.lastPutt && GOLF.lie === 'green') { const a2 = golfAim(), sx = b.x - Math.sin(a2) * 0.9, sz = b.z - Math.cos(a2) * 0.9; GOLF.phase = 'walk'; GOLF.lock = true; GOLF.walkTo = { fx: me.pos.x, fz: me.pos.z, tx: sx, tz: sz, t: 0, T: Math.max(0.5, Math.hypot(sx - me.pos.x, sz - me.pos.z) / 3.2) }; }
  else if (GOLF.mode === 'cart') { GOLF.phase = 'walk'; GOLF.lock = true; }
  else if (Math.hypot(me.pos.x - b.x, me.pos.z - b.z) < 4) golfAddress(); else { GOLF.phase = 'walk'; GOLF.lock = false; }
}
function golfHoled() {
  const h = GD.holes[GOLF.hole], d = GOLF.s - h.par; GOLF.fly = null; GOLF.cam = null; GOLF.card[GOLF.hole] = GOLF.s; crowdCheer = 1.5; GOLF.shots.push({ x: h.pin[0], z: h.pin[1], yd: Math.round(Math.hypot(h.pin[0] - GOLF.prev.x, h.pin[1] - GOLF.prev.z) * YD), lie: 'cup' }); $('#holeMap').classList.add('hide');
  const name = GOLF.s === 1 ? 'HOLE IN ONE!!!' : d <= -3 ? 'Albatross!' : d === -2 ? 'Eagle!' : d === -1 ? 'Birdie!' : d === 0 ? 'Par.' : d === 1 ? 'Bogey.' : d === 2 ? 'Double bogey.' : `+${d}.`;
  toast(`${name} ${GOLF.s} on the par ${h.par} #${h.n}.`, 4); if (d < 0) { achieved.add(GOLF.s === 1 ? 'Hole in one at U-M' : d <= -2 ? 'Eagle at U-M' : 'Birdie at U-M'); store.set('mq.ach', [...achieved]); act(GOLF.s === 1 ? 'golf_ace' : 'golf_birdie'); }
  GOLF.phase = 'holed'; GOLF.lock = false; GOLF.aimLine.visible = false; GOLF.ring.visible = false; GOLF.sinkT = 0; GOLF.cam = new THREE.Vector3(h.pin[0], courseH(h.pin[0], h.pin[1]), h.pin[1]); cam.dist = 4.2; cam.pitch = 0.55;
  { const f = GOLF.flags[GOLF.hole]; if (f) f.scale.setScalar(1.6); } setTimeout(() => { GOLF.cam = null; if (GOLF.flags[GOLF.hole]) GOLF.flags[GOLF.hole].scale.setScalar(1); if (GOLF.on) golfCard(true); }, 2600);
}
function golfNext() { $('#golfCard').classList.add('hide'); if (state === 'golfcard') state = 'play'; const n = GOLF.card.findIndex((v, i) => v == null && i > GOLF.hole); const nx = n >= 0 ? n : GOLF.card.findIndex(v => v == null);
  if (nx < 0) { const tot = GOLF.card.reduce((a, v) => a + v, 0), par = GD.holes.reduce((a, h) => a + h.par, 0), dd = tot - par; toast(`Round complete! You shot ${tot} (${dd === 0 ? 'even par' : dd > 0 ? '+' + dd : dd}) at the U-M Golf Course.`, 7); ricRound(tot); act('golf_18'); achieved.add('Played 18 at U-M'); store.set('mq.ach', [...achieved]); golfQuit(); return; }
  golfHole(nx); }
function golfCard(after) {
  const t = $('#gcTable'), H = GD.holes; let html = '';
  const row = (lab, f, cls) => `<tr class="${cls || ''}"><th>${lab}</th>${H.slice(0, 9).map(f).join('')}<td class="sum">${sum(0, 9, lab)}</td>${H.slice(9).map(f).join('')}<td class="sum">${sum(9, 18, lab)}</td><td class="sum">${sum(0, 18, lab)}</td></tr>`;
  const sum = (a, b2, lab) => { if (lab === 'Hole') return a === 0 && b2 === 9 ? 'OUT' : a === 9 ? 'IN' : 'TOT'; let s2 = 0; for (let i = a; i < b2; i++) s2 += lab === 'Par' ? H[i].par : lab === 'Yards' ? H[i].yd : (GOLF.card[i] || 0); return s2 || ''; };
  html += row('Hole', h2 => `<td>${h2.n}</td>`, 'hd') + row('Yards', h2 => `<td>${h2.yd}</td>`) + row('Par', h2 => `<td>${h2.par}</td>`);
  html += row('You', (h2, i) => { const v = GOLF.card[H.indexOf(h2)]; const d = v == null ? null : v - h2.par; return `<td class="${d == null ? '' : d < 0 ? 'u' : d > 0 ? 'o' : 'e'}">${v == null ? '' : v}</td>`; }, 'me');
  t.innerHTML = html; $('#gcNext').classList.toggle('hide', !after); $('#gcClose').classList.toggle('hide', !!after); $('#golfCard').classList.toggle('after', !!after);
  if (after) { const n = GOLF.card.findIndex((v, i) => v == null && i > GOLF.hole), nx = n >= 0 ? n : GOLF.card.findIndex(v => v == null); GOLF.nextIdx = nx < 0 ? null : nx; GOLF.nextT = 8; const hh = GD.holes[GOLF.hole], v = GOLF.card[GOLF.hole], d2 = v - hh.par;
    $('#gcHead').textContent = `Hole ${hh.n}: ${v} (${d2 === 0 ? 'par' : d2 > 0 ? '+' + d2 : d2})`; } else $('#gcHead').textContent = 'Scorecard · U-M Golf Course'; $('#golfCard').classList.remove('hide'); if (after) { state = 'golfcard'; try { if (document.exitPointerLock && locked()) document.exitPointerLock(); } catch (e) {} }
}
// Mouse swing: press on the pad, pull down for the backswing, push up through the ball.
// How far back sets power; the line of the downswing is the club path (in-to-out draws, out-to-in fades).
const SWP = { on: false, ph: null, pts: [], sx: 0, sy: 0, bx: 0, by: 0, bt: 0, path: null, last: null, show: false };
function swingShape(p) { const a = Math.abs(p); if (a < 1.5) return 'Straight'; const dr = p > 0; return a < 6 ? (dr ? 'Draw' : 'Fade') : a < 12 ? (dr ? 'Big draw' : 'Big fade') : (dr ? 'Hook!' : 'Slice!'); }
function padDraw() {
  const cv = $('#swingPad canvas'), r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); if (!r.width) return;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const g = cv.getContext('2d'), W = r.width, H = r.height; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,.25)'; g.setLineDash([5, 6]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(W / 2, 8); g.lineTo(W / 2, H - 8); g.stroke(); g.setLineDash([]);
  const top = H * 0.22, full = H * 0.72;
  if (GOLF.on && GOLF.club != null) { const c = CLUBS[GOLF.club], putt = GOLF.club === PUTTER, y0 = SWP.ph ? SWP.sy : top, unit = putt ? 'ft' : 'yds';
    const fullD = putt ? Math.max(pinDist(), 1.5) * 2 * 3.28 * (GOLF.lie === 'green' ? 1 : 0.55) : c[1] * (GOLF.lie === 'rough' ? 0.82 : 1);
    const tgt = putt ? pinDist() * 3.28 : Math.min(playsLike(pinDist(), GD.holes[GOLF.hole].pin[0], GD.holes[GOLF.hole].pin[1]) * YD, fullD), need = clamp(tgt / fullD, 0, 1);
    // yardage scale down the left edge: how far each length of backswing sends it
    g.strokeStyle = 'rgba(255,203,5,.55)'; g.lineWidth = 4; g.beginPath(); g.moveTo(16, y0); g.lineTo(16, y0 + full); g.stroke();
    g.font = '600 11px "Work Sans", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const f of [0.25, 0.5, 0.75, 1]) { const y = y0 + f * full; g.strokeStyle = 'rgba(255,203,5,.9)'; g.lineWidth = 2; g.beginPath(); g.moveTo(10, y); g.lineTo(24, y); g.stroke(); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillText(Math.round(fullD * f) + (f === 1 ? ' ' + unit + ' (full)' : ''), 28, y); }
    // the target: pull back to this line
    const y = y0 + need * full; g.strokeStyle = '#ffcb05'; g.lineWidth = 3; g.setLineDash([]); g.beginPath(); g.moveTo(10, y); g.lineTo(W - 10, y); g.stroke();
    g.fillStyle = '#ffcb05'; g.beginPath(); g.moveTo(W - 10, y); g.lineTo(W - 22, y - 7); g.lineTo(W - 22, y + 7); g.fill();
    g.font = '700 12px "Work Sans", sans-serif'; g.textAlign = 'right'; g.fillStyle = '#ffcb05'; g.fillText(`${Math.round(tgt)} ${unit}: pull to here`, W - 26, y - 11);
    if (SWP.ph) { const cur = clamp((SWP.by - SWP.sy) / full, 0, 1.05); g.textAlign = 'center'; g.font = '700 14px Oswald, Impact, sans-serif'; g.fillStyle = cur > 1.02 ? '#e0523a' : '#fff'; g.fillText(`Backswing: ${Math.round(Math.min(cur, 1) * fullD)} ${unit}` + (cur > 1.02 ? ' (overswing)' : ''), W / 2, H - 12); }
    g.textBaseline = 'alphabetic'; }
  if (!SWP.ph && !SWP.last) { g.fillStyle = '#fff'; g.beginPath(); g.arc(W / 2, top, 9, 0, 7); g.fill(); g.fillStyle = 'rgba(255,255,255,.75)'; g.font = '600 11px "Work Sans", sans-serif'; g.textAlign = 'center'; g.fillText('Press here, pull down,', W / 2, top - 30); g.fillText('then push up through', W / 2, top - 16); }
  const P = SWP.ph ? SWP.pts : (SWP.last || []); if (P.length > 1) {
    let k0 = P.findIndex(q => q[3]); if (k0 < 0) k0 = P.length;
    g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = 4; g.strokeStyle = 'rgba(255,255,255,.85)'; g.beginPath(); for (let i = 0; i < Math.min(P.length, k0 + 1); i++) i ? g.lineTo(P[i][0], P[i][1]) : g.moveTo(P[i][0], P[i][1]); g.stroke();
    if (k0 < P.length) { const pth = SWP.ph ? SWP.path : SWP.lastPath; const col = pth == null || Math.abs(pth) < 1.5 ? '#3fbf6a' : pth > 0 ? '#4aa8ff' : '#ff8a3d'; g.strokeStyle = col; g.lineWidth = 5; g.beginPath(); for (let i = Math.max(0, k0 - 1); i < P.length; i++) i > k0 - 1 ? g.lineTo(P[i][0], P[i][1]) : g.moveTo(P[i][0], P[i][1]); g.stroke(); }
    g.fillStyle = '#fff'; g.beginPath(); g.arc(P[0][0], P[0][1], 7, 0, 7); g.fill(); }
  if (!SWP.ph && SWP.lastTxt) { const parts = SWP.lastTxt.split(' · '); g.fillStyle = '#ffcb05'; g.font = '700 13px Oswald, Impact, sans-serif'; g.textAlign = 'center'; g.fillText(parts.slice(0, parts.length - 1).join(' · '), W / 2, 14); g.fillStyle = '#fff'; g.font = '600 12px "Work Sans", sans-serif'; g.fillText('Power ' + parts[parts.length - 1], W / 2, 30); }
}
function padPt(e) { const r = $('#swingPad canvas').getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, performance.now() / 1000]; }
function padStrike(q) {
  const H = $('#swingPad canvas').getBoundingClientRect().height, depth = (SWP.by - SWP.sy) / (H * 0.72);
  const dx = q[0] - SWP.bx, dy = Math.max(1, SWP.by - q[1]); let path = clamp(Math.atan2(dx, dy) * 180 / Math.PI * 0.7, -22, 22); if (Math.abs(path) < 1.2) path = 0;
  const tempo = q[2] - SWP.bt; let pw = clamp(depth, 0.03, 1.05); const notes = [];
  if (tempo > 0.6 && GOLF.club !== PUTTER) { pw *= 0.8; notes.push('decelerated'); } if (depth > 1.02 && GOLF.club !== PUTTER) notes.push('overswing');
  SWP.lastPath = path; SWP.last = SWP.pts.slice(); SWP.ph = null;
  const putt = GOLF.club === PUTTER, shape = putt ? (Math.abs(path) < 3 ? 'Pure roll' : path > 0 ? 'Pushed it' : 'Pulled it') : swingShape(path);
  SWP.lastTxt = `${putt ? '' : (path === 0 ? 'Square path · ' : (path > 0 ? 'In-to-out ' : 'Out-to-in ') + Math.abs(path).toFixed(0) + '° · ')}${shape} · ${Math.round(Math.min(pw, 1) * 100)}%`;
  toast(SWP.lastTxt + (notes.length ? ' (' + notes.join(', ') + ')' : ''), 2.6);
  GOLF.sw = null; golfHit(Math.min(pw, 1), path); act('golf_mouse_swing');
}
(() => {
  const pad = $('#swingPad'); if (!pad) return;
  pad.addEventListener('pointerdown', e => { if (!GOLF.on || GOLF.phase !== 'address' || GOLF.sw) return; e.preventDefault(); e.stopPropagation(); try { pad.setPointerCapture(e.pointerId); } catch (er) {}
    const q = padPt(e); SWP.ph = 'back'; SWP.pts = [[q[0], q[1], q[2], false]]; SWP.sx = q[0]; SWP.sy = q[1]; SWP.bx = q[0]; SWP.by = q[1]; SWP.bt = q[2]; SWP.path = null; SWP.last = null; SWP.lastTxt = ''; });
  pad.addEventListener('pointermove', e => { if (!SWP.ph) return; e.preventDefault(); const q = padPt(e);
    if (SWP.ph === 'back') { if (q[1] >= SWP.by) { SWP.by = q[1]; SWP.bx = q[0]; SWP.bt = q[2]; } if (SWP.by - SWP.sy > 14 && q[1] < SWP.by - 10) SWP.ph = 'down'; }
    SWP.pts.push([q[0], q[1], q[2], SWP.ph === 'down']); if (SWP.pts.length > 400) SWP.pts.shift();
    if (SWP.ph === 'down') { SWP.path = clamp(Math.atan2(q[0] - SWP.bx, Math.max(1, SWP.by - q[1])) * 180 / Math.PI * 0.7, -22, 22); if (q[1] <= SWP.sy) padStrike(q); } });
  const up = e => { if (!SWP.ph) return; const q = padPt(e);
    if (SWP.ph === 'down' && SWP.by - q[1] > 0.45 * (SWP.by - SWP.sy)) return padStrike(q);
    SWP.ph = null; SWP.pts = []; toast('Pull down for the backswing, then push up through the ball without letting go.', 3); };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', () => { SWP.ph = null; SWP.pts = []; });
})();
// green front/back along the line from the ball to the pin, and the hole map
function holeGreen(i) { const h = GD.holes[i]; GD.hg = GD.hg || []; if (GD.hg[i] !== undefined) return GD.hg[i]; let best = null, bd = 1e9; for (const f of GD.greenF) { if (pip(f, h.pin[0], h.pin[1])) { best = f; break; } let cx = 0, cz = 0; for (let k = 0; k < f.length; k += 2) { cx += f[k]; cz += f[k + 1]; } const d = Math.hypot(cx * 2 / f.length - h.pin[0], cz * 2 / f.length - h.pin[1]); if (d < bd) { bd = d; best = f; } } return (GD.hg[i] = best); }
function greenFB() { const h = GD.holes[GOLF.hole], g = holeGreen(GOLF.hole), b = GOLF.ball; if (!g) return null; const D = pinDist(), ux = (h.pin[0] - b.x) / (D || 1), uz = (h.pin[1] - b.z) / (D || 1); let f = null, bk = null;
  for (let t = 0; t <= D + 45; t += 0.5) { const x = b.x + ux * t, z = b.z + uz * t, inG = pip(g, x, z); if (inG && f == null) f = t; if (inG) bk = t; else if (f != null && t > D) break; } return f == null ? null : { f, b: bk }; }
function alongPath(path, fromEnd) { // point on the hole line, fromEnd metres back from the pin
  let left = fromEnd; for (let i = path.length - 1; i > 0; i--) { const [ax, az] = path[i], [bx, bz] = path[i - 1], L = Math.hypot(bx - ax, bz - az); if (left <= L) return [ax + (bx - ax) * left / L, az + (bz - az) * left / L]; left -= L; } return null; }
const HM = { open: false, T: null };
function holeMapOpen(on) { HM.open = on == null ? !HM.open : on; $('#holeMap').classList.toggle('hide', !HM.open); if (HM.open) { try { if (document.exitPointerLock && locked()) document.exitPointerLock(); } catch (e) {} drawHoleMap(); } }
function drawHoleMap() {
  if (!HM.open || !GOLF.on) return; const cv = $('#hmCanvas'), r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); if (!r.width) return;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const g = cv.getContext('2d'), W = r.width, H = r.height, h = GD.holes[GOLF.hole], b = GOLF.ball; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const th = Math.atan2(h.pin[0] - h.tee[0], h.pin[1] - h.tee[1]), dx = Math.sin(th), dz = Math.cos(th), rx = -Math.cos(th), rz = Math.sin(th);
  const pts = [...h.path, [b.x, b.z]]; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9; for (const [x, z] of pts) { const u = x * dx + z * dz, v = x * rx + z * rz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  u0 -= 30; u1 += 40; const vc = (v0 + v1) / 2, vr = Math.max(v1 - v0 + 90, 120); const sc = Math.min(W / vr, H / (u1 - u0)), uc = (u0 + u1) / 2;
  const X = (x, z) => W / 2 + ((x * rx + z * rz) - vc) * sc, Y = (x, z) => H / 2 - ((x * dx + z * dz) - uc) * sc;
  HM.T = { dx, dz, rx, rz, vc, uc, sc, W, H };
  const poly = (f, fill, stroke) => { g.beginPath(); for (let i = 0; i < f.length; i += 2) i ? g.lineTo(X(f[i], f[i + 1]), Y(f[i], f[i + 1])) : g.moveTo(X(f[i], f[i + 1]), Y(f[i], f[i + 1])); g.closePath(); g.fillStyle = fill; g.fill(); if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke(); } };
  g.fillStyle = '#e9eef2'; g.fillRect(0, 0, W, H); poly(GD.courseF, '#3f7030');
  for (const f of GD.fairwayF) poly(f, '#69a846'); for (const f of GD.teeF) poly(f, '#78b851'); for (const f of GD.greenF) poly(f, '#86c95e', '#5d9a3c'); for (const f of GD.bunkerF) poly(f, '#ecdcae'); for (const f of GD.waterF) poly(f, '#3d74a3');
  // hole line
  g.setLineDash([4, 5]); g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 1.5; g.beginPath(); h.path.forEach(([x, z], i) => i ? g.lineTo(X(x, z), Y(x, z)) : g.moveTo(X(x, z), Y(x, z))); g.stroke(); g.setLineDash([]);
  const label = (txt, x, y, col, bg) => { g.font = '700 11px "Work Sans", sans-serif'; const w = g.measureText(txt).width + 8; g.fillStyle = bg || 'rgba(0,39,76,.85)'; g.fillRect(x - w / 2, y - 8, w, 16); g.fillStyle = col || '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, x, y + 0.5); };
  // layup marks: yards to the pin along the hole
  for (const yd of [100, 150, 200, 250]) { const q = alongPath(h.path, yd / YD); if (!q || Math.hypot(q[0] - b.x, q[1] - b.z) < 12) continue; if (yd / YD > pinDist() + 5) continue; const x = X(q[0], q[1]), y = Y(q[0], q[1]); g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 2; g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.stroke(); label(yd + '', x + 22, y, '#00274c', 'rgba(255,255,255,.85)'); }
  // bunker and water carries from the ball (front edge / back edge)
  const ahead = (cx, cz) => Math.hypot(cx - h.pin[0], cz - h.pin[1]) < pinDist() + 5 && Math.hypot(cx - b.x, cz - b.z) < 300;
  const nearHole = (cx, cz) => { for (let i = 0; i < h.path.length - 1; i++) if (segDist(h.path[i][0], h.path[i][1], h.path[i + 1][0], h.path[i + 1][1], cx, cz) < 38) return true; return false; };
  for (const [list, col] of [[GD.bunkerF, '#7a5a1a'], [GD.waterF, '#0b3d6b']]) for (const f of list) { let cx = 0, cz = 0, n = f.length / 2, mn = 1e9, mx = 0; for (let k = 0; k < f.length; k += 2) { cx += f[k]; cz += f[k + 1]; const d = Math.hypot(f[k] - b.x, f[k + 1] - b.z); mn = Math.min(mn, d); mx = Math.max(mx, d); } cx /= n; cz /= n;
    if (!ahead(cx, cz) || !nearHole(cx, cz) || mn < 8) continue; label(`${Math.round(mn * YD)}–${Math.round(mx * YD)}`, X(cx, cz), Y(cx, cz) - 12, '#fff', col === '#0b3d6b' ? 'rgba(11,61,107,.9)' : 'rgba(122,90,26,.9)'); }
  // aim line and landing ring for the club in hand
  if (GOLF.phase === 'address' && GOLF.club !== PUTTER) { const c = CLUBS[GOLF.club], carry = c[1] / YD * (GOLF.lie === 'rough' ? 0.82 : 1), lx = b.x + Math.sin(GOLF.aim) * carry, lz = b.z + Math.cos(GOLF.aim) * carry;
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(b.x, b.z), Y(b.x, b.z)); g.lineTo(X(lx, lz), Y(lx, lz)); g.stroke(); g.strokeStyle = '#ffcb05'; g.lineWidth = 2; g.beginPath(); g.arc(X(lx, lz), Y(lx, lz), Math.max(5, 9 * sc), 0, 7); g.stroke(); }
  // shots so far this hole
  const S = GOLF.shots || []; g.lineWidth = 2.5; for (let i = 1; i < S.length; i++) { const a = S[i - 1], c2 = S[i]; g.strokeStyle = c2.pen ? '#e0523a' : '#ffcb05'; g.beginPath(); g.moveTo(X(a.x, a.z), Y(a.x, a.z)); g.lineTo(X(c2.x, c2.z), Y(c2.x, c2.z)); g.stroke(); }
  for (let i = 1; i < S.length; i++) { const c2 = S[i]; const x = X(c2.x, c2.z), y = Y(c2.x, c2.z); g.fillStyle = c2.pen ? '#e0523a' : '#ffcb05'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); if (!c2.pen && c2.yd) label(`${c2.yd}`, x - 20, y, '#00274c', 'rgba(255,203,5,.95)'); if (c2.pen) label('+1', x + 16, y, '#fff', '#e0523a'); }
  // pin and ball
  { const x = X(h.pin[0], h.pin[1]), y = Y(h.pin[0], h.pin[1]); g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 18); g.stroke(); g.fillStyle = '#ffcb05'; g.beginPath(); g.moveTo(x, y - 18); g.lineTo(x + 11, y - 14); g.lineTo(x, y - 10); g.fill(); g.fillStyle = '#111'; g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill(); }
  { const x = X(b.x, b.z), y = Y(b.x, b.z); g.fillStyle = '#fff'; g.strokeStyle = '#00274c'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.fill(); g.stroke(); }
  // measured point
  if (GOLF.measure) { const [mx, mz] = GOLF.measure, x = X(mx, mz), y = Y(mx, mz); g.setLineDash([3, 3]); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(b.x, b.z), Y(b.x, b.z)); g.lineTo(x, y); g.lineTo(X(h.pin[0], h.pin[1]), Y(h.pin[0], h.pin[1])); g.stroke(); g.setLineDash([]);
    g.strokeStyle = '#ff5ad1'; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 7, 0, 7); g.stroke(); label(`${Math.round(Math.hypot(mx - b.x, mz - b.z) * YD)} · ${Math.round(Math.hypot(mx - h.pin[0], mz - h.pin[1]) * YD)} to pin`, x, y + 18, '#fff', 'rgba(140,20,110,.92)'); }
  g.textBaseline = 'alphabetic';
  // info line
  const fb = greenFB(), pd = Math.round(pinDist() * YD); let info = fb ? `Front ${Math.round(fb.f * YD)} · Pin ${pd} · Back ${Math.round(fb.b * YD)} yds` : `Pin ${pd} yds`;
  if (GOLF.measure) { const [mx, mz] = GOLF.measure; info += ` · Marker: ${Math.round(Math.hypot(mx - b.x, mz - b.z) * YD)} from you, ${Math.round(Math.hypot(mx - h.pin[0], mz - h.pin[1]) * YD)} to pin`; }
  $('#hmInfo').textContent = info; $('#hmTitle').textContent = `Hole ${h.n} · Par ${h.par} · ${h.yd} yds`;
  $('#hmAim').disabled = !GOLF.measure || GOLF.phase !== 'address';
}
function clubFor(dm) { const y = dm * YD * (GOLF.lie === 'rough' ? 1.12 : GOLF.lie === 'bunker' ? 1.3 : 1), top = GOLF.lie === 'tee' ? 0 : 1; for (let k = PUTTER - 1; k >= top; k--) if (CLUBS[k][1] >= y) return k; return top; }
(() => {
  const cv = $('#hmCanvas'); if (!cv) return;
  cv.addEventListener('pointerdown', e => { e.stopPropagation(); if (!HM.T) return; const r = cv.getBoundingClientRect(), T = HM.T, px = e.clientX - r.left, py = e.clientY - r.top;
    const v = (px - T.W / 2) / T.sc + T.vc, u = -(py - T.H / 2) / T.sc + T.uc; GOLF.measure = [u * T.dx + v * T.rx, u * T.dz + v * T.rz]; if (GOLF.phase === 'address') { const b = GOLF.ball; GOLF.aim = Math.atan2(GOLF.measure[0] - b.x, GOLF.measure[1] - b.z); GOLF.manualAim = true; } drawHoleMap(); });
  $('#hmAim').onclick = e => { e.stopPropagation(); if (!GOLF.measure || GOLF.phase !== 'address') return; const [mx, mz] = GOLF.measure, b = GOLF.ball; GOLF.aim = Math.atan2(mx - b.x, mz - b.z); if (GOLF.lie !== 'green') GOLF.club = clubFor(Math.hypot(mx - b.x, mz - b.z)); toast(`Aiming at your marker, ${Math.round(Math.hypot(mx - b.x, mz - b.z) * YD)} yds. ${CLUBS[GOLF.club][0]} in hand.`, 3); holeMapOpen(false); };
  $('#hmClose').onclick = e => { e.stopPropagation(); holeMapOpen(false); };
  $('#gMapB').onclick = e => { e.stopPropagation(); holeMapOpen(); };
})();
function golfClub() {
  const show = GOLF.on && GOLF.pose != null && !GOLF.hideMe, el = me.mesh && me.mesh.userData.elbows && me.mesh.userData.elbows[0];
  if (!GOLF.clubM) { const g = new THREE.Group(), sh = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 1, 6), new THREE.MeshLambertMaterial({ color: 0xc9ccd1 })); sh.position.y = -0.5; g.add(sh);
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 6), new THREE.MeshLambertMaterial({ color: 0x111111 })); grip.position.y = -0.08; g.add(grip);
    const hd = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.13), new THREE.MeshLambertMaterial({ color: 0x2b2e33 })); hd.position.set(0, -1, 0.05); g.add(hd); GOLF.clubParts = { sh, hd }; GOLF.clubM = g; }
  if (!el) return; if (GOLF.clubM.parent !== el) { el.add(GOLF.clubM); GOLF.clubM.position.set(0, -0.3, 0.02); }
  GOLF.clubM.visible = show; if (!show) return;
  const L = GOLF.club === PUTTER ? 0.78 : GOLF.club === 0 ? 1.12 : GOLF.club <= 3 ? 1.04 : 0.95; GOLF.clubParts.sh.scale.y = L; GOLF.clubParts.sh.position.y = -L / 2; GOLF.clubParts.hd.position.y = -L;
  GOLF.clubParts.hd.scale.set(GOLF.club === 0 ? 1.8 : GOLF.club <= 3 ? 1.4 : 1, GOLF.club === 0 ? 1.4 : 1, GOLF.club === PUTTER ? 0.9 : 1);
  GOLF.clubM.rotation.x = GOLF.club === PUTTER ? 0.35 : 0.5; }
function golfPose(dt) {
  if (!GOLF.on) { GOLF.pose = null; return; }
  if (GOLF.phase === 'address') { const H2 = ($('#swingPad canvas').getBoundingClientRect().height || 300) * 0.72;
    if (SWP.ph === 'back') GOLF.pose = -clamp((SWP.by - SWP.sy) / H2, 0, 1.05);
    else if (SWP.ph === 'down') { const top = clamp((SWP.by - SWP.sy) / H2, 0, 1.05), cur = SWP.pts.length ? SWP.pts[SWP.pts.length - 1][1] : SWP.by, prog = clamp((SWP.by - cur) / Math.max(1, SWP.by - SWP.sy), 0, 1); GOLF.pose = -top * (1 - prog); }
    else GOLF.pose = 0; }
  else if (GOLF.phase === 'fly' || GOLF.phase === 'rest') { GOLF.ftT = (GOLF.ftT || 0) + dt; GOLF.pose = GOLF.lastPutt ? Math.min(0.6, GOLF.ftT / 0.25 * 0.6) : Math.min(1, GOLF.ftT / 0.3); }
  else GOLF.pose = null; }
function slopeArrows(dt) { // green-reading overlay: chevrons on a fixed 1.8 m grid pointing DOWNHILL (the way the ball will break), coloured and sized by how steep it is
  const show = GOLF.on && GOLF.phase === 'address' && GOLF.club === PUTTER && GOLF.lie === 'green';
  if (!show) { if (GOLF.arrows) GOLF.arrows.visible = false; return; }
  const b = GOLF.ball, h = GD.holes[GOLF.hole], key = GOLF.hole + ':' + Math.round(b.x) + ':' + Math.round(b.z);
  if (!GOLF.arrows) { const sh = new THREE.Shape(); sh.moveTo(0, 0.34); sh.lineTo(0.26, 0.02); sh.lineTo(0.15, 0.02); sh.lineTo(0, 0.2); sh.lineTo(-0.15, 0.02); sh.lineTo(-0.26, 0.02); sh.closePath();
    const g = new THREE.ShapeGeometry(sh); g.translate(0, -0.17, 0); g.rotateX(-Math.PI / 2); GOLF.arrowG = g; // tip ends up at -z; rotation.y = atan2(-dx, -dz) turns it to (dx, dz)
    GOLF.arrowMs = [0xf4f8ff, 0xffe14a, 0xff9a2e, 0xff4d3a].map(c => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
    GOLF.arrows = new THREE.Group(); scene.add(GOLF.arrows); }
  if (GOLF.arrowKey !== key) { GOLF.arrowKey = key; while (GOLF.arrows.children.length) GOLF.arrows.remove(GOLF.arrows.children[0]); GOLF.arrowList = [];
    const g = holeGreen(GOLF.hole), cx = (b.x + h.pin[0]) / 2, cz = (b.z + h.pin[1]) / 2, R = Math.max(7, pinDist() / 2 + 6), S = 1.8;
    for (let x = Math.floor((cx - R) / S) * S; x <= cx + R; x += S) for (let z = Math.floor((cz - R) / S) * S; z <= cz + R; z += S) { if (!g || !pip(g, x, z)) continue; if (Math.hypot(x - b.x, z - b.z) < 0.8 || Math.hypot(x - h.pin[0], z - h.pin[1]) < 0.7) continue;
      const [gx, gz] = slopeAt(x, z), m = Math.hypot(gx, gz); if (m < 0.004) continue; const dx = -gx / m, dz = -gz / m, lv = m < 0.01 ? 0 : m < 0.02 ? 1 : m < 0.03 ? 2 : 3;
      const a = new THREE.Mesh(GOLF.arrowG, GOLF.arrowMs[lv]); a.rotation.y = Math.atan2(-dx, -dz); a.scale.setScalar(0.75 + Math.min(1, m / 0.035) * 0.75); a.renderOrder = 3; GOLF.arrows.add(a);
      GOLF.arrowList.push({ a, x, z, dx, dz, sp: 0.35 + Math.min(1, m / 0.035) * 0.8 }); } }
  GOLF.arrows.visible = true; const t = performance.now() / 1000;
  for (const o of GOLF.arrowList) { const f = (t * o.sp) % 1, x = o.x + o.dx * (f - 0.5) * 0.9, z = o.z + o.dz * (f - 0.5) * 0.9; o.a.position.set(x, courseH(x, z) + 0.21, z); } // all chevrons march together downhill, like water running off the green
}
function golfUI() {
  const h = GD.holes[GOLF.hole], c = CLUBS[GOLF.club], putt = GOLF.club === PUTTER, d = pinDist();
  const top = `Hole ${h.n} · Par ${h.par} · ${h.yd} yds · Stroke ${GOLF.s + 1}`;
  const pl = playsLike(d, h.pin[0], h.pin[1]), plT = Math.abs(pl - d) * YD >= 2 ? ` (plays ${Math.round(pl * YD)} ${pl > d ? 'uphill' : 'downhill'})` : '';
  const mid = `${putt || GOLF.lie === 'green' ? Math.round(d * 3.28) + ' ft' : Math.round(d * YD) + ' yds' + plT} to the pin · ${GOLF.lie[0].toUpperCase() + GOLF.lie.slice(1)}` + (GOLF.phase === 'walk' ? (GOLF.mode === 'cart' ? ' · driving to your ball' : ` · walk to your ball, follow the yellow beam (${Math.round(Math.hypot(me.pos.x - GOLF.ball.x, me.pos.z - GOLF.ball.z))} m)`) : GOLF.phase === 'address' ? ' · ready, swing on the pad' : '');
  if ($('#gTop').textContent !== top) $('#gTop').textContent = top; if ($('#gMid').textContent !== mid) $('#gMid').textContent = mid;
  { const fb = GOLF.lie === 'green' ? null : greenFB(); let t = fb ? `Front ${Math.round(fb.f * YD)} · Pin ${Math.round(d * YD)} · Back ${Math.round(fb.b * YD)} yds` : '';
    if (GOLF.lie === 'green' && GOLF.club === PUTTER && GOLF.phase === 'address') { let gx = 0, gz = 0; for (const f of [0.25, 0.5, 0.75]) { const q = slopeAt(GOLF.ball.x + (h.pin[0] - GOLF.ball.x) * f, GOLF.ball.z + (h.pin[1] - GOLF.ball.z) * f); gx += q[0] / 3; gz += q[1] / 3; } const a = Math.atan2(h.pin[0] - GOLF.ball.x, h.pin[1] - GOLF.ball.z), along = gx * Math.sin(a) + gz * Math.cos(a), cross = -(gx * -Math.cos(a) + gz * Math.sin(a));
      t = `Arrows run downhill (white gentle → red steep) · Putt: ${Math.abs(along) < 0.003 ? 'flat' : along > 0 ? 'uphill ' + (along * 100).toFixed(1) + '%' : 'downhill ' + (-along * 100).toFixed(1) + '%'} · ${Math.abs(cross) < 0.003 ? 'straight' : 'breaks ' + (cross > 0 ? 'left to right' : 'right to left') + ' (' + (Math.abs(cross) * 100).toFixed(1) + '% side slope)'}`; } if ($('#gDist').textContent !== t) $('#gDist').textContent = t; if ($('#gLast').textContent !== (GOLF.last || '')) $('#gLast').textContent = GOLF.last || ''; }
  if (HM.open && (HM.tick = (HM.tick || 0) + 1) % 6 === 0) drawHoleMap();
  const cl = putt ? 'Putter' : `${c[0]} · ${c[1]} yds`; if ($('#gClub').textContent !== cl) $('#gClub').textContent = cl;


  { const show = GOLF.phase === 'address' || GOLF.phase === 'fly'; if (show !== SWP.show) { SWP.show = show; $('#swingPad').classList.toggle('hide', !show); } if (show) padDraw(); }
}

// ---------------------------------------------------------------------
// Spatial index for collision / queries
// ---------------------------------------------------------------------
const CELL = 40;
const solids = [];          // {f, top, mh, bb, name, kind}
const grid = new Map();
const gkey = (i, j) => i * 100003 + j;
function addSolid(s) {
  const f = s.f; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); z0 = Math.min(z0, f[i + 1]); z1 = Math.max(z1, f[i + 1]); }
  s.bb = [x0, z0, x1, z1]; const id = solids.push(s) - 1;
  for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
    for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
      const k = gkey(i, j); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(id);
    }
  return s;
}
function near(x, z, r = 0) {
  const out = new Set();
  for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++)
    for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) { const a = grid.get(gkey(i, j)); if (a) for (const id of a) out.add(id); }
  return out;
}
function insideSolid(x, z, y = 0) {
  for (const id of near(x, z)) { const s = solids[id]; const b = s.bb; if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue; if (y < s.top && y >= s.mh - 2 && pip(s.f, x, z)) return s; }
  return null;
}

// ---------------------------------------------------------------------
// The Big House: analytic bowl
// ---------------------------------------------------------------------
const ST = { x: -866, z: 1229.6 };
const BOWL = { in: [6, 38, 24], out: [8, 14, 92], rows: 62, rise: 0.3, front: 1.1 };
const RIM = BOWL.front + BOWL.rows * BOWL.rise; // ~19.7
function sdRR(px, pz, a, b, r) {
  const qx = Math.abs(px) - a, qz = Math.abs(pz) - b;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r;
}
const bowlAt = s => [lerp(BOWL.in[0], BOWL.out[0], s), lerp(BOWL.in[1], BOWL.out[1], s), lerp(BOWL.in[2], BOWL.out[2], s)];
const S_FIELD = 0.05, S_TOP = 0.93;
function bowlS(px, pz) {
  if (sdRR(px, pz, ...BOWL.in) <= 0) return -1;
  const dOut = sdRR(px, pz, ...BOWL.out); if (dOut > 0) return 1 + dOut / 1000;
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (sdRR(px, pz, ...bowlAt(m)) > 0) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
function rowOf(s) { return Math.floor((s - S_FIELD) / (S_TOP - S_FIELD) * BOWL.rows); }
const HILL = { x: 1262, z: -372, r: 72, h: 13 }; // the Arb's sledding hill: an open meadow slope where students ride cafeteria trays
function hillH(x, z) { const d = Math.hypot(x - HILL.x, z - HILL.z); return d >= HILL.r ? 0 : HILL.h * (1 + Math.cos(Math.PI * d / HILL.r)) / 2; }
function stadiumH(x, z) {
  const hh = hillH(x, z); if (hh > 0) return hh;
  const gh = courseH(x, z); if (gh > 0) return gh;
  return stadiumH0(x, z);
}
function stadiumH0(x, z) {
  const px = x - ST.x, pz = z - ST.z;
  if (Math.abs(px) > 140 || Math.abs(pz) > 145) return 0;
  const s = bowlS(px, pz);
  if (s < S_FIELD) return 0;
  if (s > 1) { const e = sdRR(px, pz, ...BOWL.out); return Math.max(0, RIM - e * 0.85); }
  if (s >= S_TOP) return RIM;
  const r = rowOf(s); return BOWL.front + r * BOWL.rise;
}
function ringPts(a, b, r) { // rounded rectangle perimeter with fixed sample counts
  const P = [], K1 = 26, K2 = 8, M = 9;
  for (let i = 0; i < K1; i++) P.push([a + r, lerp(-b, b, i / K1)]);
  for (let i = 0; i < M; i++) { const t = i / M * Math.PI / 2; P.push([a + r * Math.cos(t), b + r * Math.sin(t)]); }
  for (let i = 0; i < K2; i++) P.push([lerp(a, -a, i / K2), b + r]);
  for (let i = 0; i < M; i++) { const t = Math.PI / 2 + i / M * Math.PI / 2; P.push([-a + r * Math.cos(t), b + r * Math.sin(t)]); }
  for (let i = 0; i < K1; i++) P.push([-a - r, lerp(b, -b, i / K1)]);
  for (let i = 0; i < M; i++) { const t = Math.PI + i / M * Math.PI / 2; P.push([-a + r * Math.cos(t), -b + r * Math.sin(t)]); }
  for (let i = 0; i < K2; i++) P.push([lerp(-a, a, i / K2), -b - r]);
  for (let i = 0; i < M; i++) { const t = 1.5 * Math.PI + i / M * Math.PI / 2; P.push([a + r * Math.cos(t), -b + r * Math.sin(t)]); }
  return P;
}
const ringAtS = s => ringPts(...bowlAt(s));

// ---------------------------------------------------------------------
// World building
// ---------------------------------------------------------------------
let D, NAMES;
const CH = 250;
const chunks = new Map(); // key -> {grp, cx, cz}
function chunk(x, z) {
  const i = Math.floor(x / CH), j = Math.floor(z / CH), k = i + ',' + j;
  let c = chunks.get(k);
  if (!c) { c = { i, j, cx: (i + 0.5) * CH, cz: (j + 0.5) * CH, wall: {}, roof: new Acc(false), trees: [], grp: new THREE.Group() }; chunks.set(k, c); scene.add(c.grp); }
  return c;
}
// ---- Facade textures: each is a 64x64 tile, white where the wall colour shows through
// ---------------------------------------------------------------------
// Facade textures: 2x2 window bays per texture (each bay = 3.6 m x 3.5 m),
// drawn at 256 px per bay with a matching height field for a normal map.
// ---------------------------------------------------------------------
function facadeTex(kind) {
  const S = 512, B = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
  const hc = document.createElement('canvas'); hc.width = hc.height = S; const h = hc.getContext('2d');
  let sd = kind.length * 977 + 13; const R = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  const both = (fill, hv, x, y, w, hh) => { g.fillStyle = fill; g.fillRect(x, y, w, hh); if (hv != null) { h.fillStyle = `rgb(${hv},${hv},${hv})`; h.fillRect(x, y, w, hh); } };
  const shade = v => { const c = Math.max(0, Math.min(255, v | 0)); return `rgb(${c},${c},${c})`; };
  // wall material
  h.fillStyle = 'rgb(128,128,128)'; h.fillRect(0, 0, S, S);
  if (kind === 'classic' || kind === 'shop' || kind === 'brick') { // running-bond brick
    g.fillStyle = '#d9d6d2'; g.fillRect(0, 0, S, S);
    const ch = 5.4, bw = 16;
    for (let r = 0, y = 0; y < S; r++, y += ch) for (let x = -(r % 2) * bw / 2; x < S; x += bw) {
      const v = 228 + R() * 27 - (R() < 0.06 ? 30 : 0); g.fillStyle = shade(v); g.fillRect(x + 0.6, y + 0.6, bw - 1.2, ch - 1.2);
      h.fillStyle = 'rgb(150,150,150)'; h.fillRect(x + 0.6, y + 0.6, bw - 1.2, ch - 1.2);
    }
  } else if (kind === 'gothic' || kind === 'stone') { // coursed limestone / granite blocks
    g.fillStyle = '#cfccc6'; g.fillRect(0, 0, S, S);
    for (let y = 0, r = 0; y < S; r++) { const hh = r % 3 === 2 ? 14 : 24; let x = -R() * 30; while (x < S) { const w = 30 + R() * 36; const v = 230 + R() * 22; g.fillStyle = shade(v); g.fillRect(x + 1, y + 1, w - 2, hh - 2); h.fillStyle = 'rgb(146,146,146)'; h.fillRect(x + 1, y + 1, w - 2, hh - 2); x += w; } y += hh; }
  } else if (kind === 'house') { // clapboard siding
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y += 9) { const gr = g.createLinearGradient(0, y, 0, y + 9); gr.addColorStop(0, '#d8d8d8'); gr.addColorStop(0.25, '#ffffff'); gr.addColorStop(1, '#ececec'); g.fillStyle = gr; g.fillRect(0, y, S, 9); const hg = h.createLinearGradient(0, y, 0, y + 9); hg.addColorStop(0, 'rgb(110,110,110)'); hg.addColorStop(1, 'rgb(150,150,150)'); h.fillStyle = hg; h.fillRect(0, y, S, 9); }
  } else if (kind === 'modern') { // precast concrete panels
    g.fillStyle = '#f2f2f0'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(0,0,0,${R() * 0.05})`; g.fillRect(R() * S, R() * S, 2, 2); }
    g.fillStyle = '#c9c9c6'; for (let x = 0; x < S; x += 86) g.fillRect(x, 0, 2, S); for (let y = 0; y < S; y += 128) g.fillRect(0, y, S, 2);
  } else if (kind === 'glass') {
    g.fillStyle = '#eef0f2'; g.fillRect(0, 0, S, S);
  }
  // windows
  const glass = (x, y, w, hh, i) => {
    const gr = g.createLinearGradient(x, y, x + w * 0.3, y + hh);
    const lit = R(); gr.addColorStop(0, lit < 0.15 ? '#6c7f94' : '#7f94ab'); gr.addColorStop(0.45, '#3b4a5c'); gr.addColorStop(1, '#27313d');
    g.fillStyle = gr; g.fillRect(x, y, w, hh);
    if (R() < 0.5) { g.fillStyle = `rgba(${200 + R() * 50 | 0},${190 + R() * 40 | 0},${160 + R() * 40 | 0},${0.35 + R() * 0.3})`; const cw = w * (0.2 + R() * 0.25); g.fillRect(x, y, cw, hh); g.fillRect(x + w - cw * (R() < 0.5 ? 1 : 0.4), y, cw, hh); } // curtains
    if (R() < 0.22) { g.fillStyle = 'rgba(255,214,150,0.35)'; g.fillRect(x, y + hh * 0.3, w, hh * 0.7); } // a lamp on inside
    g.fillStyle = 'rgba(255,255,255,0.10)'; g.beginPath(); g.moveTo(x + w * 0.15, y); g.lineTo(x + w * 0.45, y); g.lineTo(x + w * 0.1, y + hh); g.lineTo(x, y + hh); g.lineTo(x, y + hh * 0.6); g.closePath(); g.fill();
    h.fillStyle = 'rgb(60,60,60)'; h.fillRect(x, y, w, hh);
  };
  for (let by = 0; by < 2; by++) for (let bx = 0; bx < 2; bx++) {
    const ox = bx * B, oy = by * B;
    if (kind === 'classic' || kind === 'brick' || kind === 'stone') {
      const w = 74, hh = 126, x = ox + (B - w) / 2, y = oy + 50;
      both('#d8d3c7', 200, x - 10, y - 16, w + 20, 14); // lintel
      if (kind !== 'brick') both('#d0cabd', 215, x + w / 2 - 7, y - 18, 14, 18); // keystone
      both('#e7e3da', 190, x - 6, y - 4, w + 12, hh + 8); // frame
      glass(x + 3, y + 2, w - 6, hh - 4);
      g.fillStyle = '#ebe7de'; h.fillStyle = 'rgb(180,180,180)';
      g.fillRect(x + 3, y + hh / 2 - 3, w - 6, 6); h.fillRect(x + 3, y + hh / 2 - 3, w - 6, 6); // meeting rail
      for (const k of [1, 2]) { g.fillRect(x + 3 + (w - 6) * k / 3 - 1.5, y + 2, 3, hh - 4); h.fillRect(x + 3 + (w - 6) * k / 3 - 1.5, y + 2, 3, hh - 4); }
      for (const k of [1, 3]) { g.fillRect(x + 3, y + 2 + (hh - 4) * k / 4 - 1.5, w - 6, 3); h.fillRect(x + 3, y + 2 + (hh - 4) * k / 4 - 1.5, w - 6, 3); }
      both('#ddd8cc', 230, x - 12, y + hh + 4, w + 24, 9); // sill
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x - 10, y + hh + 13, w + 20, 5);
    } else if (kind === 'gothic') {
      const w = 70, hh = 150, x = ox + (B - w) / 2, y = oy + 42;
      const arch = (c, inset) => { c.beginPath(); c.moveTo(x + inset, y + hh); c.lineTo(x + inset, y + 40); c.quadraticCurveTo(x + inset, y + inset - 4, x + w / 2, y + inset - 8); c.quadraticCurveTo(x + w - inset, y + inset - 4, x + w - inset, y + 40); c.lineTo(x + w - inset, y + hh); c.closePath(); };
      g.fillStyle = '#e2ddd2'; arch(g, -10); g.fill(); h.fillStyle = 'rgb(205,205,205)'; arch(h, -10); h.fill();
      g.save(); arch(g, 2); g.clip(); glass(x, y - 10, w, hh + 10); g.restore(); h.fillStyle = 'rgb(60,60,60)'; arch(h, 2); h.fill();
      g.fillStyle = '#d9d4c8'; h.fillStyle = 'rgb(170,170,170)';
      g.fillRect(x + w / 2 - 2, y + 4, 4, hh - 4); h.fillRect(x + w / 2 - 2, y + 4, 4, hh - 4);
      for (let k = 1; k < 5; k++) { g.fillRect(x + 2, y + 30 + k * 24, w - 4, 2.5); h.fillRect(x + 2, y + 30 + k * 24, w - 4, 2.5); }
      both('#d6d0c3', 230, x - 14, y + hh, w + 28, 10);
    } else if (kind === 'house') {
      const w = 64, hh = 108, x = ox + (B - w) / 2, y = oy + 66;
      both('#2d3a33', 175, x - 26, y, 20, hh); both('#2d3a33', 175, x + w + 6, y, 20, hh); // shutters
      g.fillStyle = 'rgba(255,255,255,0.12)'; for (let k = 0; k < hh; k += 6) { g.fillRect(x - 26, y + k, 20, 2); g.fillRect(x + w + 6, y + k, 20, 2); }
      both('#f6f6f2', 200, x - 6, y - 8, w + 12, hh + 14);
      glass(x + 3, y + 2, w - 6, hh - 4);
      g.fillStyle = '#f6f6f2'; h.fillStyle = 'rgb(190,190,190)'; g.fillRect(x + 3, y + hh / 2 - 2, w - 6, 5); h.fillRect(x + 3, y + hh / 2 - 2, w - 6, 5); g.fillRect(x + w / 2 - 2, y + 2, 4, hh - 4); h.fillRect(x + w / 2 - 2, y + 2, 4, hh - 4);
    } else if (kind === 'modern') {
      const y = oy + 70, hh = 112;
      both('#cdd2d6', 175, ox, y - 6, B, hh + 12);
      glass(ox + 4, y, B - 8, hh);
      g.fillStyle = '#aab3bb'; h.fillStyle = 'rgb(160,160,160)'; for (let k = 0; k <= 4; k++) { g.fillRect(ox + 4 + k * (B - 12) / 4, y, 4, hh); h.fillRect(ox + 4 + k * (B - 12) / 4, y, 4, hh); }
    } else if (kind === 'glass') {
      glass(ox, oy, B, B - 46);
      both('#a7b6c4', 150, ox, oy + B - 46, B, 46); // spandrel
      g.fillStyle = '#dfe6ec'; h.fillStyle = 'rgb(175,175,175)'; g.fillRect(ox, oy, 5, B); h.fillRect(ox, oy, 5, B); g.fillRect(ox + B / 2, oy, 3, B - 46); h.fillRect(ox + B / 2, oy, 3, B - 46); g.fillRect(ox, oy + B - 48, B, 3); h.fillRect(ox, oy + B - 48, B, 3);
    } else if (kind === 'shop') {
      const w = 92, hh = 120, x = ox + (B - w) / 2, y = oy + 56;
      both('#e3dfd6', 195, x - 8, y - 8, w + 16, hh + 14);
      glass(x, y, w, hh);
      g.fillStyle = '#e3dfd6'; h.fillStyle = 'rgb(190,190,190)'; g.fillRect(x + w / 2 - 2, y, 4, hh); h.fillRect(x + w / 2 - 2, y, 4, hh);
      both('#d9d4ca', 230, x - 12, y + hh + 4, w + 24, 8);
    }
  }
  // grime/weathering streaks
  for (let i = 0; i < 40; i++) { const x = R() * S, y = R() * S; const gr = g.createLinearGradient(0, y, 0, y + 60); gr.addColorStop(0, 'rgba(60,50,40,0.06)'); gr.addColorStop(1, 'rgba(60,50,40,0)'); g.fillStyle = gr; g.fillRect(x, y, 3 + R() * 8, 60); }
  const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = MAX_ANISO;
  // normal map from the height field (Sobel)
  const hd = h.getImageData(0, 0, S, S).data, nc = document.createElement('canvas'); nc.width = nc.height = S; const ng = nc.getContext('2d'); const nd = ng.createImageData(S, S);
  const H = (x, y) => hd[(((y + S) % S) * S + ((x + S) % S)) * 4] / 255;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * 3.2, dy = (H(x, y + 1) - H(x, y - 1)) * 3.2; const l = Math.hypot(dx, dy, 1);
    const i = (y * S + x) * 4; nd.data[i] = (-dx / l * 0.5 + 0.5) * 255; nd.data[i + 1] = (dy / l * 0.5 + 0.5) * 255; nd.data[i + 2] = (1 / l * 0.5 + 0.5) * 255; nd.data[i + 3] = 255;
  }
  ng.putImageData(nd, 0, 0);
  const normal = new THREE.CanvasTexture(nc); normal.wrapS = normal.wrapT = THREE.RepeatWrapping; normal.anisotropy = MAX_ANISO;
  // glass mask (panes are painted at height 60): drives sky reflections, sun glints and lit rooms in the wall shader
  const mc = document.createElement('canvas'); mc.width = mc.height = S / 2; const mg = mc.getContext('2d'); const md = mg.createImageData(S / 2, S / 2);
  for (let y = 0; y < S / 2; y++) for (let x = 0; x < S / 2; x++) { let n = 0; for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) if (Math.abs(hd[((y * 2 + a) * S + x * 2 + b) * 4] - 60) < 3) n++; const i = (y * S / 2 + x) * 4; md.data[i] = md.data[i + 1] = md.data[i + 2] = n * 63.75; md.data[i + 3] = 255; }
  mg.putImageData(md, 0, 0);
  const mask = new THREE.CanvasTexture(mc); mask.wrapS = mask.wrapT = THREE.RepeatWrapping;
  return { map, normal, mask };
}

const MAX_ANISO = Math.min(16, renderer.capabilities.getMaxAnisotropy());
const FAC = {}; for (const k of ['classic', 'stone', 'gothic', 'glass', 'house', 'modern', 'shop']) FAC[k] = facadeTex(k);
const TEX = Object.fromEntries(Object.entries(FAC).map(([k, v]) => [k, v.map]));
// Real-world looks for named campus buildings: wall colour, trim, roof shape/colour, window style
const STYLES = [
  [/^(Hutchins Hall|William W\. Cook Legal Research Library|Lawyer'?s Club|John P\. Cook Building|Cook Legal Research.*|Law Quad|.*Lawyer'?s Club.*)$/, { wall: '#aaa292', trim: '#cbc4b2', roof: 1, roofCol: '#4b5457', win: 'gothic', steep: 1.2 }],
  [/^Martha Cook Building$|^Betsy Barbour|^Helen Newberry/, { wall: '#9f9686', trim: '#cbc3b0', roof: 1, roofCol: '#4b5457', win: 'gothic', steep: 1.1 }],
  [/^Angell Hall$/, { wall: '#d9cfba', trim: '#ece5d4', win: 'classic' }],
  [/^(Alumni Memorial Hall|University of Michigan Museum of Art)$/, { wall: '#d6cdb8', trim: '#ebe4d3', win: 'classic' }],
  [/Clements Library/, { wall: '#ddd3be', trim: '#eee7d6', roof: 2, roofCol: '#a05c3d', win: 'classic' }],
  [/^Rackham/, { wall: '#d3cab5', trim: '#e6dfcd', roof: 2, roofCol: '#5f9585', win: 'classic' }],
  [/^Michigan Union$/, { wall: '#9a4d39', trim: '#d9cfba', win: 'gothic' }],
  [/^Michigan League$/, { wall: '#9c5a45', trim: '#d9cfba', roof: 1, roofCol: '#4f5559', win: 'gothic' }],
  [/^Hill Auditorium$/, { wall: '#8a4630', trim: '#e0d5c0', win: 'classic' }],
  [/^Hatcher Graduate Library$/, { wall: '#8c4a32', trim: '#5e8f7e', win: 'classic' }],
  [/^Department of Chemistry Building$/, { wall: '#b9895e', trim: '#d8cbb6', win: 'classic' }],
  [/^Kraus|Natural Science/, { wall: '#6e2e2a', trim: '#c9bfae', win: 'classic' }],
  [/^Samuel Trask Dana/, { wall: '#8e4a36', trim: '#d6ccb6', win: 'classic' }],
  [/^(Mason Hall|Haven Hall)$/, { wall: '#8a4a3a', trim: '#ecebe6', win: 'modern' }],
  [/^Shapiro/, { wall: '#b58d6c', trim: '#d8cbb6', win: 'modern' }],
  [/^Ruthven/, { wall: '#a25a43', trim: '#d8cdb8', win: 'classic' }],
  [/^Kelsey Museum|^Newberry Hall/, { wall: '#8a6c58', trim: '#c9bfae', roof: 1, roofCol: '#4f5559', win: 'gothic' }],
  [/^Tappan Hall$/, { wall: '#a14f3a', trim: '#d9cfba', roof: 2, roofCol: '#4a4f55', win: 'classic' }],
  [/^State Theatre$/, { wall: '#d6b673', trim: '#7b4b2e', win: 'classic' }],
  [/^Michigan Theater$/, { wall: '#8f6e52', trim: '#e6dcc6', win: 'classic' }],
  [/^President's House$/, { wall: '#d8cda9', trim: '#f2efe6', roof: 2, roofCol: '#4f5458', win: 'house' }],
  [/^(Mason Hall|Haven Hall|Tisch Hall|Angell Hall Auditoria|College of Literature, Science, and the Arts)$/, { wall: '#bda385', trim: '#d9ccb7', win: 'classic' }],
  [/^West Hall$|^East Hall$|^Randall Laboratory$|^Chemistry|^Willard H\. Dow|^Dow Laboratory/, { wall: '#934d39', trim: '#d6ccb6', win: 'classic' }],
  [/^Ross School of Business|^Wyly Hall$|^Kresge Business/, { wall: '#c9ae84', trim: '#e3dccb', win: 'glass' }],
  [/^Blau Hall$/, { wall: '#ddd5c4', trim: '#eef0f2', win: 'glass' }],
  [/^Weiser Hall$|^Dennison|^Biological Science|^Ross School of Business|^Stephen M\. Ross|^Jeffries|^Blau Hall/, { wall: '#c2b7a4', trim: '#dfe3e6', win: 'glass' }],
  [/^(Stockwell Hall|Mosher-Jordan|Alice Lloyd|Couzens|East Quadrangle|West Quadrangle|Fletcher Hall|Oxford|Lloyd Hall)/, { wall: '#9b5340', trim: '#d9cfba', roof: 1, roofCol: '#4b5156', win: 'classic' }],
  [/^(South Quadrangle|Markley Hall|Bursley|Baits|Vera Baits|North Quadrangle)/, { wall: '#98503c', trim: '#cfc6b6', win: 'modern' }],
  [/^Phi Delta Theta/, { wall: '#9a4636', trim: '#f4f1ea', roof: 2, roofCol: '#3e4348', win: 'house', greek: true }], // photo: red-brick Georgian, black shutters, white porch
  [/^Pi Kappa Alpha$/, { wall: '#9a4a36', trim: '#f2efe8', roof: 2, roofCol: '#4f5358', win: 'house', greek: true }], // Pike, 1004 Olivia Ave: big red-brick house, white trim, columned porch
  [/^Chi Omega$/, { wall: '#94503c', trim: '#f4f1ea', roof: 2, roofCol: '#55595e', win: 'house', greek: true }], // photo: red brick, grey roof with dormers, white columned portico
  [/^Kappa Alpha Theta$/, { wall: '#eeebe3', trim: '#ffffff', roof: 2, roofCol: '#4a4f58', win: 'house', greek: true }], // photo: white house, grey mansard roof with dormers, two-storey columned porch
  [/^Zeta Tau Alpha$/, { wall: '#8f5a42', trim: '#e8dcc4', roof: 1, roofCol: '#b0603a', win: 'gothic', steep: 1.2, greek: true }], // photo: Tudor brick and half-timber, orange tile roof
  [/^Phi Delta Phi$/, { wall: '#8a4634', trim: '#f4f1ea', roof: 2, roofCol: '#3e4348', win: 'house', greek: true }], // photo: red brick, tall white portico
  [/^Yost Ice Arena$/, { wall: '#9a5640', trim: '#d6ccb6', roof: 1, roofCol: '#5b6066', win: 'classic' }],
  [/^Crisler/, { wall: '#bba78e', trim: '#00274c', win: 'classic' }],
  [/^Schembechler Hall$|^Al Glick|^Oosterbaan/, { wall: '#9c5641', trim: '#00274c', win: 'classic' }],
  [/^Duderstadt|^Chrysler Center|^Bob and Betty Beyster|^Ford Motor Company Robotics|^Ford Robotics|^Lurie Biomedical|^Ann and Robert H\. Lurie Biomedical/, { wall: '#9aa6b2', trim: '#dfe5ea', win: 'glass' }],
  [/^Pierpont|^Robert H\. Lurie Engineering Center|^EECS|^Electrical Engineering|^Gerald R\. Ford|^Walgreen/, { wall: '#a8604a', trim: '#d8d0c2', win: 'modern' }],
  [/^G\. ?G\. Brown|^Earl V\. Moore|^Art and Architecture|^Stamps/, { wall: '#b49a7c', trim: '#ddd5c6', win: 'modern' }],
  [/Hospital|Health Care|Cancer Center|Kahn|Mott|Taubman|Medical Science|Biomedical/, { wall: '#c3c6c8', trim: '#e7eaec', win: 'glass' }],
  [/^Tower Plaza$/, { wall: '#d8d8d2', trim: '#efefea', win: 'modern' }],
  [/^University Towers|^Maynard House|^Huron Towers/, { wall: '#8f6c57', trim: '#c8bdae', win: 'modern' }],
  [/^(Landmark|Six11|The Yard|Vic Village|Zaragon|Hub |The Hub|Foundry Lofts|Sterling|Arbor Blu|Varsity|Verve|The Standard|Collegiate|Corner House|Legacy|ArborBLU|Courtyards|Ann Arbor City Club)/, { wall: '#7b848e', trim: '#ffcb05', win: 'modern', accent: true }],
  [/^Palmer Commons|^Institute for Social Research|^Power Center/, { wall: '#b9b2a6', trim: '#e2ddd3', win: 'glass' }],
];
function styleFor(name, kind, h, area, yr, roofTag, bi) {
  if (name) for (const [re, st] of STYLES) if (re.test(name)) return st;
  const r = hash(bi * 3 + 1);
  if (kind === 4) return { wall: ['#9b4a3a', '#b25a42', '#8a3f33', '#a65b49', '#94503c', '#ab5640', '#e8e2d6', '#c8b89a'][Math.floor(r * 8)], trim: '#f4f1ea', roof: r < 0.6 ? 1 : 2, roofCol: ['#4a5156', '#3e4348', '#5a5f63'][Math.floor(hash(bi + 9) * 3)], win: r < 0.35 ? 'gothic' : 'house', steep: 1.15, greek: true }; // photos of Greek Row: mostly red-brick Georgian and Tudor houses with slate roofs and white porticos, a few cream-painted
  if (kind === 1) return { wall: ['#d8cfbf', '#a9b4a3', '#8f9fae', '#b5654f', '#ece6d8', '#d9c38f', '#9a8273', '#c7c9cc', '#7f8f86', '#6f7f99', '#efe9dc', '#b88a6a'][Math.floor(r * 12)], trim: '#f4f2ec', roof: roofTag > 0 ? roofTag : (r < 0.6 ? 1 : 2), roofCol: ['#4a4f55', '#5a4a42', '#3f454c', '#6b5f55'][Math.floor(hash(bi + 5) * 4)], win: 'house' };
  if (kind === 5) return h > 20 ? { wall: ['#7b848e', '#8d7c6e', '#a6a29a', '#6d7682'][Math.floor(r * 4)], trim: '#d9dde2', win: 'modern' } : { wall: ['#9c6a52', '#a7a199', '#8c7b6e', '#b8aa97', '#c2b5a3'][Math.floor(r * 5)], trim: '#e2ddd3', win: 'classic', roof: roofTag > 0 ? roofTag : (h < 12 && r < 0.4 ? 1 : 0), roofCol: '#4a4f55' };
  if (kind === 2) {
    if (h > 26 || yr >= 1985) return { wall: ['#9aa6b2', '#b9b2a6', '#a8604a', '#c2b7a4'][Math.floor(r * 4)], trim: '#e1e5e8', win: r < 0.5 ? 'glass' : 'modern' };
    return { wall: ['#a85d45', '#9c5a46', '#b9694d', '#c2a27e', '#a8674f', '#d6c9b0'][Math.floor(r * 6)], trim: '#d9cfba', win: 'classic', roof: roofTag > 0 ? roofTag : 0, roofCol: '#4b5156' };
  }
  if (kind === 6) return { wall: ['#8f5a45', '#a87a5a', '#7c6a5a', '#b7a28b', '#9f8a7a', '#6f6a66'][Math.floor(r * 6)], trim: '#e0d8c8', win: 'shop' };
  if (kind === 3) return { wall: ['#9a958c', '#a8a092', '#86817a', '#9b5a46'][Math.floor(r * 4)], trim: '#d6cfbf', roof: 1, roofCol: '#3f454b', win: 'gothic', steep: 1.4 };
  if (kind === 7) return { wall: '#a3a4a5', win: 'plain' };
  return { wall: ['#b9a58f', '#a48c78', '#c4b8a6', '#9c8b7f', '#b7aea3', '#a77b62'][Math.floor(r * 6)], trim: '#ddd6c8', win: h < 4 ? 'plain' : 'classic', roof: roofTag > 0 ? roofTag : 0, roofCol: '#4b5156' };
}
const SNOW = C(0xf4f7fb), SNOW2 = C(0xe3e9f0);
const named = []; // {name, x, z, kind, f}
const greek = [];
const CUSTOM_SKIP = new Set(['Burton Memorial Tower', 'Ann and Robert H. Lurie Tower']);
const _cc = {}; const col = h => _cc[h] || (_cc[h] = C(h));
function wallAcc(ch, style) { return ch.wall[style] || (ch.wall[style] = new Acc(true)); }
function addWalls(acc, f, y0, y1, c, style, out = 0) {
  const n = f.length / 2; let u = 0;
  const su = (style === 'house' ? 1 / 3.2 : style === 'gothic' ? 1 / 3.0 : style === 'glass' ? 1 / 3 : 1 / 3.6) * 0.5, sv = (style === 'house' ? 1 / 2.9 : style === 'glass' ? 1 / 3.6 : 1 / 3.5) * 0.5;
  const plain = style === 'plain' || style === 'trim';
  const dark = c.clone().multiplyScalar(0.74);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n; let ax = f[2 * i], az = f[2 * i + 1], bx = f[2 * j], bz = f[2 * j + 1];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.05) continue;
    const nx = dz / L, nz = -dx / L;
    if (out) { ax += nx * out; az += nz * out; bx += nx * out; bz += nz * out; }
    const u0 = plain ? 0.02 : u * su, u1 = plain ? 0.02 : (u + L) * su, v0 = plain ? 0.02 : (y0 - 0.6) * sv, v1 = plain ? 0.02 : (y1 - 0.6) * sv;
    const cb = y0 < 0.5 ? dark : c;
    acc.v(ax, y0, az, nx, 0, nz, cb, u0, v0); acc.v(bx, y1, bz, nx, 0, nz, c, u1, v1); acc.v(bx, y0, bz, nx, 0, nz, cb, u1, v0);
    acc.v(ax, y0, az, nx, 0, nz, cb, u0, v0); acc.v(ax, y1, az, nx, 0, nz, c, u0, v1); acc.v(bx, y1, bz, nx, 0, nz, c, u1, v1);
    u += L;
  }
}
function obb(f) { // minimum-area oriented box from edge directions
  const n = f.length / 2; let best = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = f[2 * j] - f[2 * i], dz = f[2 * j + 1] - f[2 * i + 1], L = Math.hypot(dx, dz); if (L < 1) continue;
    const ux = dx / L, uz = dz / L; let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (let k = 0; k < n; k++) { const a = f[2 * k] * ux + f[2 * k + 1] * uz, b = -f[2 * k] * uz + f[2 * k + 1] * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    const area = (a1 - a0) * (b1 - b0); if (!best || area < best.area) best = { area, ux, uz, a0, a1, b0, b1 };
  }
  if (!best) return null;
  let { ux, uz, a0, a1, b0, b1 } = best; let hl = (a1 - a0) / 2, hw = (b1 - b0) / 2; const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
  const cx = ca * ux - cb * uz, cz = ca * uz + cb * ux;
  if (hw > hl) { const t = hl; hl = hw; hw = t; const ox = ux; ux = -uz; uz = ox; }
  return { cx, cz, ux, uz, hl, hw, area: best.area };
}
function pitchedRoof(acc, accEnd, o, y0, rh, type, roofC, wallC) {
  const { cx, cz, ux, uz } = o, vx = -uz, vz = ux, ov = 0.3, hl = o.hl + ov, hw = o.hw + ov;
  const P = (a, b, y) => [cx + ux * a + vx * b, y, cz + uz * a + vz * b];
  const eave = roofC.clone().lerp(SNOW, 0.35);
  const A = P(-hl, -hw, y0), B = P(hl, -hw, y0), Cc = P(hl, hw, y0), Dd = P(-hl, hw, y0), y1 = y0 + rh;
  { const sc = roofC.clone().multiplyScalar(0.55); acc.tri(A, Cc, B, sc); acc.tri(A, Dd, Cc, sc); } // soffit: closes the underside so you can't see through the roof
  const quad = (p, q, r, s, c1, c2) => { // p,q at eave, r,s at ridge
    const tri = (a, b, c, ca, cb, cc) => { const n = new THREE.Vector3().subVectors(new THREE.Vector3(...b), new THREE.Vector3(...a)).cross(new THREE.Vector3().subVectors(new THREE.Vector3(...c), new THREE.Vector3(...a))); if (n.y < 0) { const t = b; b = c; c = t; const tc = cb; cb = cc; cc = tc; n.negate(); } n.normalize(); acc.v(...a, n.x, n.y, n.z, ca); acc.v(...b, n.x, n.y, n.z, cb); acc.v(...c, n.x, n.y, n.z, cc); };
    tri(p, q, r, c1, c1, c2); if (s) tri(p, r, s, c1, c2, c2);
  };
  if (type === 1) {
    const R1 = P(-hl, 0, y1), R2 = P(hl, 0, y1);
    quad(A, B, R2, R1, eave, SNOW); quad(Cc, Dd, R1, R2, eave, SNOW);
    // gable ends (wall coloured, vertical)
    const g1 = [P(-o.hl, -o.hw, y0), P(-o.hl, o.hw, y0), P(-o.hl, 0, y1 - rh * ov / hw)], g2 = [P(o.hl, -o.hw, y0), P(o.hl, o.hw, y0), P(o.hl, 0, y1 - rh * ov / hw)];
    for (const g of [g1, g2]) { const n = new THREE.Vector3().subVectors(new THREE.Vector3(...g[1]), new THREE.Vector3(...g[0])).cross(new THREE.Vector3().subVectors(new THREE.Vector3(...g[2]), new THREE.Vector3(...g[0]))).normalize(); for (const p of g) accEnd.v(...p, n.x, n.y, n.z, wallC, 0.02, 0.02); }
  } else {
    const r = type === 3 ? 0 : Math.max(0, hl - hw);
    const R1 = P(-r, 0, y1), R2 = P(r, 0, y1);
    quad(A, B, R2, R1, eave, SNOW); quad(Cc, Dd, R1, R2, eave, SNOW); quad(B, Cc, R2, null, eave, SNOW); quad(Dd, A, R1, null, eave, SNOW);
  }
}
function clipHalf(f, nx, nz, d) { // keep points with nx*x+nz*z >= d
  const out = [], n = f.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = f[2 * i], az = f[2 * i + 1], bx = f[2 * j], bz = f[2 * j + 1];
    const da = nx * ax + nz * az - d, db = nx * bx + nz * bz - d;
    if (da >= 0) out.push(ax, az);
    if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); out.push(ax + (bx - ax) * t, az + (bz - az) * t); }
  }
  return out;
}
function segHitsPoly(f, x1, z1, x2, z2) {
  if (pip(f, x1, z1) || pip(f, x2, z2) || pip(f, (x1 + x2) / 2, (z1 + z2) / 2)) return true;
  const n = f.length / 2;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; const ax = f[2 * i], az = f[2 * i + 1], bx = f[2 * j], bz = f[2 * j + 1];
    const d = (x2 - x1) * (bz - az) - (z2 - z1) * (bx - ax); if (Math.abs(d) < 1e-9) continue;
    const t = ((ax - x1) * (bz - az) - (az - z1) * (bx - ax)) / d, u = ((ax - x1) * (z2 - z1) - (az - z1) * (x2 - x1)) / d;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; }
  return false;
}
let roadSegGrid = null;
function buildRoadGrid() {
  roadSegGrid = new Map();
  for (const r of D.R) { if (r[0] < 2 || r[0] > 5) continue; for (let i = 1; i < r.length - 2; i += 2) { const x = (r[i] + r[i + 2]) / 2, z = (r[i + 1] + r[i + 3]) / 2; const k = gkey(Math.floor(x / 60), Math.floor(z / 60)); let a = roadSegGrid.get(k); if (!a) roadSegGrid.set(k, a = []); a.push([r[i], r[i + 1], r[i + 2], r[i + 3]]); } }
}
function nearestRoad(x, z) {
  let best = null, bd = 1e9; const ci = Math.floor(x / 60), cj = Math.floor(z / 60);
  for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (const s of roadSegGrid.get(gkey(i, j)) || []) {
    const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, t = clamp(((x - s[0]) * ex + (z - s[1]) * ez) / L2, 0, 1), px = s[0] + ex * t, pz = s[1] + ez * t, d = Math.hypot(px - x, pz - z);
    if (d < bd) { bd = d; best = [px, pz]; } }
  return best;
}
const GREEK_L = { Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Epsilon: 'Ε', Zeta: 'Ζ', Eta: 'Η', Theta: 'Θ', Iota: 'Ι', Kappa: 'Κ', Lambda: 'Λ', Mu: 'Μ', Nu: 'Ν', Xi: 'Ξ', Omicron: 'Ο', Pi: 'Π', Rho: 'Ρ', Sigma: 'Σ', Tau: 'Τ', Upsilon: 'Υ', Phi: 'Φ', Chi: 'Χ', Psi: 'Ψ', Omega: 'Ω' };
const greekLetters = name => name.split(/[\s,]+/).map(w => GREEK_L[w] || '').join('');
function pushGeo(acc, geo, c, m4) {
  const g = geo.index ? geo.toNonIndexed() : geo; g.applyMatrix4(m4); const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) acc.v(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), c, 0.02, 0.02);
}
const plaques = [];
function addPortico(ch, f, wh, gk) {
  // front = the wall that faces the nearest street
  const [cx, cz] = centroid(f); const rp = nearestRoad(cx, cz); if (!rp) return;
  const tx = rp[0] - cx, tz = rp[1] - cz, tl = Math.hypot(tx, tz) || 1; let best = null, bs = -1;
  const n = f.length / 2;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n, ax = f[2 * i], az = f[2 * i + 1], bx = f[2 * j], bz = f[2 * j + 1], L = Math.hypot(bx - ax, bz - az); if (L < 4) continue; const nx = (bz - az) / L, nz = -(bx - ax) / L; const sc = (nx * tx + nz * tz) / tl * Math.min(1, L / 8); if (sc > bs) { bs = sc; best = { ax, az, bx, bz, L, nx, nz }; } }
  if (!best) return;
  const mx = (best.ax + best.bx) / 2, mz = (best.az + best.bz) / 2, ex = (best.bx - best.ax) / best.L, ez = (best.bz - best.az) / best.L;
  const ph = Math.min(wh - 0.3, 6.5), span = Math.min(best.L * 0.6, 9), white = col('#f6f4ee');
  const acc = wallAcc(ch, 'plain'); const m4 = new THREE.Matrix4();
  const colG = new THREE.CylinderGeometry(0.22, 0.26, ph, 8, 1, true);
  for (let k = 0; k < 4; k++) { const s = (k / 3 - 0.5) * span; m4.makeTranslation(mx + ex * s + best.nx * 2.2, ph / 2, mz + ez * s + best.nz * 2.2); pushGeo(acc, colG, white, m4); }
  const slab = new THREE.BoxGeometry(span + 1.2, 0.5, 2.8); m4.makeRotationY(Math.atan2(ex, ez) + Math.PI / 2); m4.setPosition(mx + best.nx * 1.4, ph + 0.25, mz + best.nz * 1.4); pushGeo(acc, slab, white, m4);
  const snowSlab = new THREE.BoxGeometry(span + 1.25, 0.12, 2.85); m4.setPosition(mx + best.nx * 1.4, ph + 0.56, mz + best.nz * 1.4); pushGeo(ch.roof, snowSlab, SNOW, m4);
  { const sh = new THREE.Shape(); sh.moveTo(-span / 2 - 0.6, 0); sh.lineTo(span / 2 + 0.6, 0); sh.lineTo(0, Math.min(2.2, span * 0.2)); sh.lineTo(-span / 2 - 0.6, 0); const pg = new THREE.ExtrudeGeometry(sh, { depth: 2.6, bevelEnabled: false }); m4.makeRotationY(Math.atan2(best.nx, best.nz)); m4.setPosition(mx + best.nx * 0.1, ph + 0.5, mz + best.nz * 0.1); pushGeo(acc, pg, white, m4); }
  { const dg = new THREE.BoxGeometry(1.5, 2.6, 0.12); m4.makeRotationY(Math.atan2(best.nx, best.nz)); m4.setPosition(mx + best.nx * 0.06, 1.3, mz + best.nz * 0.06); pushGeo(acc, dg, col('#f4f1ea'), m4); const dd = new THREE.BoxGeometry(1.1, 2.3, 0.12); m4.setPosition(mx + best.nx * 0.1, 1.15, mz + best.nz * 0.1); pushGeo(acc, dd, col('#1f2a36'), m4); }
  const letters = greekLetters(gk.name);
  if (letters) plaques.push({ x: mx + best.nx * 2.85, y: ph + 0.25, z: mz + best.nz * 2.85, rot: Math.atan2(best.nx, best.nz), letters, w: Math.min(span, letters.length * 1.6 + 0.6) });
}
function buildPlaques() {
  for (const p of plaques) {
    const t = canvasTex(256, 96, g => { g.font = '700 80px "Times New Roman", serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 8; g.strokeStyle = '#1d2733'; g.strokeText(p.letters, 128, 52); g.fillStyle = '#ffd34d'; g.fillText(p.letters, 128, 52); });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(p.w, p.w * 0.375), new THREE.MeshLambertMaterial({ map: t, transparent: true }));
    m.position.set(p.x, p.y, p.z); m.rotation.y = p.rot; scene.add(m);
  }
}
function buildBuildings() {
  buildRoadGrid();
  const passages = (D.U || []).map(u => { const p = u.slice(1); return { w: u[0], x1: p[0], z1: p[1], x2: p[p.length - 2], z2: p[p.length - 1] }; });
  for (let bi = 0; bi < D.B.length; bi++) {
    const b = D.B[bi]; let h = b[0]; const mh = b[1], kind = b[2], name = b[3] >= 0 ? NAMES[b[3]] : null, roofTag = b[4], yr = b[5];
    if (name && CUSTOM_SKIP.has(name)) continue;
    const f = b.slice(6); const [cx, cz] = centroid(f);
    if (Math.abs(cx - ST.x) < 125 && Math.abs(cz - ST.z) < 132 && bowlS(cx - ST.x, cz - ST.z) < 1.02) continue;
    const ch = chunk(cx, cz);
    const area = Math.abs(ringArea(f));
    const inLawQuad = cx > -195 && cx < -15 && cz > 235 && cz < 400 && (kind === 2 || kind === 0);
    const ricksBldg = Math.abs(cx - 322) < 5 && Math.abs(cz - 275) < 5; // 611 Church St (Amer's upstairs, Rick's below): grey concrete + dark glass
    const st = ricksBldg ? { wall: '#6b6e70', trim: '#8d9092', win: 'glass' } : gwStyle(cx, cz, area, bi) || styleFor(inLawQuad && !name ? 'Law Quad' : name, kind, h, area, yr, roofTag, bi);
    const wallC = col(st.wall);
    // pitched roof?
    let roofType = st.roof || 0; if (roofType === 4) roofType = 2;
    let o = null, rh = 0, wh = h;
    const Lr = D.L && D.L[bi];
    if (Lr && Lr[0] === 1) {
      // measured by LiDAR (USGS 3DEP): real height and roof shape
      if (Lr[1] > 0) {
        o = obb(f);
        if (o && area / o.area >= 0.82) { roofType = Lr[1]; if (Lr[4] === 1) o = { cx: o.cx, cz: o.cz, ux: -o.uz, uz: o.ux, hl: o.hw, hw: o.hl, area: o.area }; wh = Lr[2]; h = Lr[3]; rh = h - wh; if (roofType === 2 && o.hl < o.hw) roofType = 3; }
        else { o = null; roofType = 0; h = (Lr[2] + Lr[3]) / 2; wh = h; }
      } else { roofType = 0; h = Math.max(2.5, Lr[3]); wh = h; }
    } else {
      if (roofType && h > 4) { o = obb(f); if (!o || area / o.area < 0.84 || o.hw > 22) { o = null; } }
      if (o) { rh = Math.min(o.hw * 0.85 * (st.steep || 1), h * 0.45, 9); wh = h - rh; } else roofType = 0;
    }
    // houses and Greek houses read as "no roof" with a flat top: give small residential buildings a pitched roof
    if (!o && !(roofType && rh) && (st.win === 'house' || st.greek || kind === 1 || kind === 4) && area < (st.greek || kind === 4 ? 3200 : 900) && h < 20) {
      const ob = obb(f);
      if (ob && area / ob.area >= 0.85 && ob.hw < 16) { o = ob; roofType = st.roof === 2 || hash(bi * 3) < 0.4 ? 2 : 1; if (roofType === 2 && o.hl < o.hw) roofType = 3; rh = Math.min(o.hw * 0.75, 4.2); }
      else { roofType = 1; rh = Math.min(3.6, Math.sqrt(area) * 0.17); }
      wh = Math.max(3, h - rh * 0.35); h = wh + rh;
    }
    if (gwHouse(cx, cz, area) && area >= 40) { const ob = obb(f); if (ob && ob.hw < 10) {
      if (!(o && roofType && rh > 1.5)) { o = ob; const rd = gwDist(cx, cz), tx = rd.x - cx, tz = rd.z - cz, along = Math.abs(o.ux * tx + o.uz * tz) / (Math.hypot(tx, tz) || 1); if (along < 0.5) o = { cx: o.cx, cz: o.cz, ux: -o.uz, uz: o.ux, hl: o.hw, hw: o.hl, area: o.area }; roofType = 1; }
      if (area < 60) { wh = 2.9; rh = 1.6; } else { wh = clamp(wh, 5.4, 7.0); rh = clamp(rh || 3.4, 2.8, Math.min(4.4, o.hw * 0.95)); } h = wh + rh; } }
    let imgC = null;
    if (Lr && Lr[5]) { const r = Lr[5] >> 16 & 255, g = Lr[5] >> 8 & 255, bb = Lr[5] & 255; if (!(g > r + 12 && g > bb + 8)) imgC = new THREE.Color(Lr[5]); }
    bStyle[bi] = { st, wallC, ch, name, kind, wh };
    // building passages (e.g. the Engineering Arch): open the ground floor along the passage
    let pass = null;
    if (mh < 0.5) for (const p of passages) { const bb = [Math.min(p.x1, p.x2) - 2, Math.min(p.z1, p.z2) - 2, Math.max(p.x1, p.x2) + 2, Math.max(p.z1, p.z2) + 2]; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); z0 = Math.min(z0, f[i + 1]); z1 = Math.max(z1, f[i + 1]); } if (bb[2] < x0 || bb[0] > x1 || bb[3] < z0 || bb[1] > z1) continue; if (segHitsPoly(f, p.x1, p.z1, p.x2, p.z2)) { pass = p; break; } }
    const ph = pass ? Math.min(wh - 1.5, pass.w > 5 ? 5 : 4.4) : 0;
    if (st.win === 'classic' && wallC.r + wallC.g + wallC.b > 1.25) st.win = 'stone';
    const wacc = wallAcc(ch, st.win);
    if (pass && ph > 2.5) {
      const L = Math.hypot(pass.x2 - pass.x1, pass.z2 - pass.z1) || 1, ux = (pass.x2 - pass.x1) / L, uz = (pass.z2 - pass.z1) / L, nx = -uz, nz = ux;
      const s0 = nx * pass.x1 + nz * pass.z1, a0 = ux * pass.x1 + uz * pass.z1 - 1, a1 = ux * pass.x2 + uz * pass.z2 + 1, hw = pass.w / 2;
      const pieces = [clipHalf(f, nx, nz, s0 + hw), clipHalf(f, -nx, -nz, -(s0 - hw)), clipHalf(clipHalf(clipHalf(f, nx, nz, s0 - hw), -nx, -nz, -(s0 + hw)), -ux, -uz, -a0), clipHalf(clipHalf(clipHalf(f, nx, nz, s0 - hw), -nx, -nz, -(s0 + hw)), ux, uz, a1)];
      for (const pc of pieces) if (pc.length >= 6 && Math.abs(ringArea(pc)) > 1) { const q = ringArea(pc) < 0 ? reverseRing(pc) : pc; addWalls(wacc, q, 0, ph, wallC, st.win); addSolid({ f: q, top: ph, mh: 0, name, kind }); }
      addWalls(wacc, f, ph, wh, wallC, st.win);
      flatPoly(ch.roof, f, ph, col('#6b6f75'));
      addSolid({ f, top: o || roofType ? wh + rh * 0.55 : h, mh: ph, name, kind });
    } else {
      addWalls(wacc, f, mh, wh, wallC, st.win);
      addSolid({ f, top: o || (roofType && rh) ? wh + rh * 0.55 : h, mh, name, kind });
      if (mh > 0.5) flatPoly(ch.roof, f, mh, wallC);
    }
    // cornice / trim band
    if (st.trim && wh > 6 && kind !== 1) addWalls(wallAcc(ch, 'plain'), f, wh - 0.55, wh, col(st.trim), 'trim', 0.12);
    if (st.accent && wh > 12) addWalls(wallAcc(ch, 'plain'), f, wh * 0.35, wh * 0.35 + 0.5, col('#c9a227'), 'trim', 0.08);
    // roof
    const roofC = imgC && !st.roofCol ? imgC.clone().multiplyScalar(0.85) : col(st.roofCol || '#4b5156');
    if (o) pitchedRoof(ch.roof, wacc, o, wh, rh, roofType === 3 ? 3 : roofType === 2 ? 2 : 1, roofC, wallC);
    else if (roofType && rh) {
      const n = f.length / 2, E = [], T = [];
      for (let i = 0; i < n; i++) { const x = f[2 * i], z = f[2 * i + 1]; E.push([cx + (x - cx) * 1.06, wh - 0.15, cz + (z - cz) * 1.06]); T.push([cx + (x - cx) * 0.3, h, cz + (z - cz) * 0.3]); }
      const eave = roofC.clone().lerp(SNOW, 0.35);
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; ch.roof.tri(E[i], E[j], T[j], eave); ch.roof.tri(E[i], T[j], T[i], SNOW); }
      const tf = []; T.forEach(p => tf.push(p[0], p[2])); flatPoly(ch.roof, tf, h, SNOW);
      const ef = []; E.forEach(p => ef.push(p[0], p[2])); flatPoly(ch.roof, ef, wh - 0.15, roofC.clone().multiplyScalar(0.55));
    } else {
      flatPoly(ch.roof, f, h, imgC ? SNOW.clone().lerp(imgC, 0.28) : hash(bi) < 0.5 ? SNOW : SNOW2);
      if (kind === 2 || kind === 5 || kind === 6) addWalls(wallAcc(ch, 'plain'), f, h, h + 0.7, col(st.trim || st.wall).clone().lerp(wallC, 0.5), 'trim');
    }
    if (name) {
      named.push({ name, x: cx, z: cz, kind, f });
      if (kind === 4 || st.greek) { greek.push({ name, x: cx, z: cz, top: h, f }); if (h < 16 && area < 1500) addPortico(ch, f, wh, { name }); }
    }
  }
  // taller parts of large buildings measured by LiDAR (towers, wings, penthouses)
  for (const x of D.X || []) {
    const bs = bStyle[x[0]]; if (!bs) continue;
    let q = x.slice(3); if (q.length < 6) continue; if (ringArea(q) < 0) q = reverseRing(q);
    const base = x[1], top = x[2];
    addWalls(wallAcc(bs.ch, bs.st.win), q, base, top, bs.wallC, bs.st.win);
    if (bs.st.trim && top - base > 3) addWalls(wallAcc(bs.ch, 'plain'), q, top - 0.5, top, col(bs.st.trim), 'trim', 0.12);
    flatPoly(bs.ch.roof, q, top, SNOW2);
    addSolid({ f: q, top, mh: base, name: bs.name, kind: bs.kind });
  }
  buildPlaques();
}
const bStyle = [];
function reverseRing(f) { const o = []; for (let i = f.length - 2; i >= 0; i -= 2) o.push(f[i], f[i + 1]); return o; }


// ---------------------------------------------------------------------
// Ground: snow, areas, roads, rivers
// ---------------------------------------------------------------------
const AREA_STYLE = { 1: [0x9fb5c7, 0.07], 2: [0x8d9298, 0.06], 3: [0xe9eef3, 0.05], 4: [0xe2e7e4, 0.04], 5: [0xf6f8fb, 0.03], 6: [0xc6cacf, 0.08], 7: [0xeef1f4, 0.03] };
const ROAD_STYLE = { 1: [15, 0x6b7178, .14], 2: [12.5, 0x6e747b, .14], 3: [10, 0x737980, .14], 4: [8, 0x7e848b, .13], 5: [4.5, 0x8c9198, .12], 6: [2.4, 0xb6bbc2, .17], 7: [6, 0xbfc3c8, .16], 8: [1.9, 0xb9bec4, .165], 9: [34, 0x8ea8bd, .09], 10: [4, 0x8ea8bd, .09] };
const parks = [], woods = [];
function buildGround() {
  const W = WB.x1 - WB.x0 + 3000, H = WB.z1 - WB.z0 + 3000;
  const g = new THREE.PlaneGeometry(W, H, 96, 96); g.rotateX(-Math.PI / 2); // subdivided: one huge quad has imprecise depth and flickers through the roads
  snowTex.repeat.set(W / 14, H / 14);
  const ground = new THREE.Mesh(g, enhanceGround(new THREE.MeshLambertMaterial({ color: 0xf1f4f8, map: snowTex, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 8 }), true));
  ground.position.set((WB.x0 + WB.x1) / 2, 0, (WB.z0 + WB.z1) / 2);
  ground.receiveShadow = true; scene.add(ground);

  const acc = new Acc(false), accA = new Acc(false);
  for (const a of D.A) {
    const k = a[0], st = AREA_STYLE[k]; if (!st) continue;
    const f = a.slice(2);
    { const [ax, az] = centroid(f); if (Math.abs(ax - ST.x) < 130 && Math.abs(az - ST.z) < 140 && bowlS(ax - ST.x, az - ST.z) < 1.05) continue; }
    flatPoly(accA, f, st[1], C(st[0]));
    if (k === 5 && Math.abs(ringArea(f)) > 300) parks.push(f);
    if (k === 4) woods.push(f);
    if (a[1] >= 0 && (k === 5 || k === 4 || k === 1 || k === 3)) { const [x, z] = centroid(f); namedAreas.push({ name: NAMES[a[1]], f, x, z, area: Math.abs(ringArea(f)) }); }
  }
  const yellow = C(0xd9b648);
  for (const r of D.R) {
    const st = ROAD_STYLE[r[0]]; if (!st) continue;
    const pts = r.slice(1);
    { let inB = false; for (let i = 0; i < pts.length; i += 2) if (Math.abs(pts[i] - ST.x) < 105 && Math.abs(pts[i + 1] - ST.z) < 112 && bowlS(pts[i] - ST.x, pts[i + 1] - ST.z) < 0.95) { inB = true; break; } if (inB) continue; }
    let diagWalk = false; if (r[0] === 6 || r[0] === 7 || r[0] === 8) { let nin = 0; for (let i = 0; i < pts.length; i += 2) if (inDiag(pts[i], pts[i + 1])) nin++; diagWalk = nin * 2 >= pts.length / 2; }
    ribbon(acc, pts, diagWalk ? 4.2 : st[0], diagWalk ? 0.2 : st[2], diagWalk ? C(0x9c6a5c) : C(st[1]));
    if (r[0] <= 3) ribbon(acc, pts, 0.25, st[2] + 0.02, yellow);
    if (r[0] <= 4) roadsForTrees.push(r);
    if (r[0] === 6 || r[0] === 7) paths.push(pts);
  }
  const m = new THREE.Mesh(acc.geo(), enhanceGround(new THREE.MeshLambertMaterial({ vertexColors: true }), false));
  m.receiveShadow = true; scene.add(m);
  const mA = new THREE.Mesh(accA.geo(), enhanceGround(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 }), true)); // areas under the roads
  mA.receiveShadow = true; scene.add(mA);
}
const namedAreas = [], roadsForTrees = [], paths = [];

// ---------------------------------------------------------------------
// Trees (instanced per chunk), lamp posts and banners
// ---------------------------------------------------------------------
// Winter trees: branching deciduous trees (limbs + alpha-tested twig crowns) and layered snowy conifers.
// Base models are 10 m tall and get scaled to each LiDAR-measured tree height.
function branch(parts, x0, y0, z0, dx, dy, dz, len, r0, r1, sides) {
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true); g.translate(0, len / 2, 0);
  const dir = new THREE.Vector3(dx, dy, dz).normalize(); const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyQuaternion(q); g.translate(x0, y0, z0); parts.push(g);
  return [x0 + dir.x * len, y0 + dir.y * len, z0 + dir.z * len, dir];
}
function snowTint(g, bark, snow, minY) {
  const col = [], n = g.attributes.normal, p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const up = n.getY(i); const c = (up > 0.35 && p.getY(i) > minY) ? bark.clone().lerp(snow, Math.min(1, (up - 0.35) * 2.2)) : bark; col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
}
function makeBareTreeGeo(variant) {
  const parts = []; let s = 1234 + variant * 77; const R = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const lean = (R() - 0.5) * 0.08;
  const [tx, ty, tz] = branch(parts, 0, 0, 0, lean, 1, lean, 4.2, 0.3, 0.2, 7);
  const n1 = 5 + (variant % 2);
  for (let i = 0; i < n1; i++) {
    const a = i / n1 * Math.PI * 2 + R() * 0.6, el = 0.5 + R() * 0.45, y = 3.0 + R() * 1.4;
    const [bx, by, bz, d] = branch(parts, tx * y / 4.2, y, tz * y / 4.2, Math.cos(a) * Math.sin(el), Math.cos(el), Math.sin(a) * Math.sin(el), 3.2 + R() * 1.4, 0.16, 0.07, 5);
    for (let k = 0; k < 3; k++) {
      const t = 0.45 + k * 0.25, a2 = a + (R() - 0.5) * 1.6, el2 = 0.35 + R() * 0.6;
      const sx = tx * y / 4.2 + (bx - tx * y / 4.2) * t, sy = y + (by - y) * t, sz = tz * y / 4.2 + (bz - tz * y / 4.2) * t;
      branch(parts, sx, sy, sz, Math.cos(a2) * Math.sin(el2), Math.cos(el2), Math.sin(a2) * Math.sin(el2), 1.6 + R() * 1.2, 0.065, 0.02, 4);
    }
  }
  branch(parts, tx, ty, tz, (R() - 0.5) * 0.2, 1, (R() - 0.5) * 0.2, 2.6, 0.18, 0.05, 5);
  const g = mergeGeos(parts); snowTint(g, C(0x4f4842), C(0xe6eaef), 2.5);
  return g;
}
const twigTex = (() => {
  const S = 256; const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  let s = 7; const R = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const twig = (x, y, a, len, w, d) => {
    if (d > 6 || len < 3) return;
    const x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len;
    g.strokeStyle = d < 2 ? '#3f3934' : '#4d4640'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
    if (d > 2 && R() < 0.5) { g.strokeStyle = 'rgba(245,248,252,0.95)'; g.lineWidth = Math.max(0.8, w * 0.7); g.beginPath(); g.moveTo(x, y - w * 0.6); g.lineTo(x2, y2 - w * 0.6); g.stroke(); }
    const n = 2 + (R() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) twig(x2, y2, a + (R() - 0.5) * 1.3, len * (0.62 + R() * 0.2), Math.max(0.6, w * 0.65), d + 1);
  };
  for (let i = 0; i < 9; i++) twig(S / 2 + (R() - 0.5) * 40, S - 4, -Math.PI / 2 + (R() - 0.5) * 1.6, 46 + R() * 20, 3.2, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
})();
function makeTwigGeo() {
  const parts = [];
  for (let i = 0; i < 4; i++) { const p = new THREE.PlaneGeometry(8.5, 6.5); p.translate(0, 7.0, 0); p.rotateY(i * Math.PI / 4); parts.push(p); }
  const top = new THREE.PlaneGeometry(7, 7); top.rotateX(-Math.PI / 2); top.translate(0, 8.6, 0); parts.push(top);
  const pos = [], nor = [], uv = [];
  for (let g of parts) { g = g.toNonIndexed(); pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); uv.push(...g.attributes.uv.array); }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // point normals up/out so the twig cloud is lit like a soft volume
  const n = out.attributes.normal, p = out.attributes.position; for (let i = 0; i < n.count; i++) { const v = new THREE.Vector3(p.getX(i), p.getY(i) - 5, p.getZ(i)).normalize(); n.setXYZ(i, v.x, v.y, v.z); }
  return out;
}
function makePineGeo() {
  // layered boughs with jagged, drooping tips and uneven snow loads on the upper surfaces
  const parts = [], cols = [];
  const green = C(0x23402f), dark = C(0x13251b), tip = C(0x2d5038), snow = C(0xf2f5f9), bark = C(0x4c3c31);
  const trunk = new THREE.CylinderGeometry(0.1, 0.24, 2.4, 7, 1, true); trunk.translate(0, 1.2, 0);
  parts.push(trunk); cols.push(() => bark);
  const tiers = quality === 'high' ? 9 : 7, RS = quality === 'high' ? 16 : 10;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1), r = 2.8 * Math.pow(1 - t, 1.1) + 0.3, h = 1.9 - t * 0.75, y = 1.5 + t * 7.4, ph = i * 1.7;
    const c = new THREE.ConeGeometry(r, h, RS, 2, true), p = c.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), z = p.getZ(k), yy = p.getY(k), a = Math.atan2(z, x), row = yy < -h / 2 + 1e-3 ? 2 : yy < h / 2 - 1e-3 ? 1 : 0;
      if (row === 0) continue;
      const j = Math.round((a + Math.PI) / (Math.PI * 2) * RS), out = row === 2 ? (j % 2 ? 1.16 : 0.84) * (1 + 0.08 * Math.sin(a * 3 + ph)) : 1 + 0.05 * Math.sin(a * 5 + ph);
      p.setXYZ(k, x * out, yy - (row === 2 ? (j % 2 ? 0.32 : 0.08) : 0.04), z * out);
    }
    c.computeVertexNormals(); c.translate(0, y + h / 2, 0); parts.push(c);
    cols.push((ny, yy, xx, zz) => { const a = Math.atan2(zz, xx), n = 0.5 + 0.5 * Math.sin(a * 4.0 + ph * 2.3) * Math.cos(a * 2.0 - ph); const top = yy > y + h * 0.35; return ny > 0.45 ? green.clone().lerp(snow, clamp((top ? 0.7 : 0.3) * (0.3 + n * 0.9), 0, 0.85)) : (yy < y + 0.05 ? tip : green); });
    const u = new THREE.ConeGeometry(r * 0.96, 0.35, RS, 1, true); u.rotateX(Math.PI); u.translate(0, y + 0.1, 0); parts.push(u); cols.push(() => dark);
  }
  const pos = [], nor = [], col = [];
  parts.forEach((g, gi) => { g = g.index ? g.toNonIndexed() : g; const p = g.attributes.position, n = g.attributes.normal, f = cols[gi];
    for (let k = 0; k < p.count; k++) { pos.push(p.getX(k), p.getY(k), p.getZ(k)); nor.push(n.getX(k), n.getY(k), n.getZ(k)); const c = f(n.getY(k), p.getY(k), p.getX(k), p.getZ(k)); col.push(c.r, c.g, c.b); } });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
function mergeGeos(list) {
  const pos = [], nor = [];
  for (let g of list) { g = g.index ? g.toNonIndexed() : g; pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
function onRoad(x, z) { return false; }
function plantTrees() {
  const pts = [];
  const add = (x, z, pine, h) => { if (x < WB.x0 || x > WB.x1 || z < WB.z0 || z > WB.z1) return; if (Math.hypot(x - HILL.x, z - HILL.z) < HILL.r + 3) return; if (golfSkipTree(x, z)) return; if (insideSolid(x, z, 0.5)) return; const ch = chunk(x, z); ch.trees.push([x, z, pine, h || 0]); };
  const dens = quality === 'high' ? 1 : 0.55;
  const realTrees = D.TT && D.TT.length > 0;
  if (realTrees) { // individual trees measured by LiDAR: position and height
    const stride = quality === 'high' ? 1 : 2;
    for (let i = 0; i < D.TT.length; i += 4 * stride) { const x = D.TT[i], z = D.TT[i + 1]; if (Math.abs(x - ST.x) < 130 && Math.abs(z - ST.z) < 140 && bowlS(x - ST.x, z - ST.z) < 1.05) continue; add(x, z, D.TT[i + 3] === 1 || hash(i * 3 + 1) < 0.16, D.TT[i + 2]); }
  } else for (let i = 0; i < D.T.length; i += 2) add(D.T[i], D.T[i + 1], hash(i) < 0.28);
  if (GD) { // golf course surroundings
    const RG = new Set(), key = (x, z) => Math.floor(x / 6) + ',' + Math.floor(z / 6);
    for (const r of D.R) { if (r[0] > 5 && r[0] !== 9) continue; for (let i = 1; i < r.length - 2; i += 2) { const ax = r[i], az = r[i + 1], bx = r[i + 2], bz = r[i + 3], L = Math.hypot(bx - ax, bz - az); if (Math.max(ax, bx) < GBB.x0 - 60 || Math.min(ax, bx) > GBB.x1 + 60 || Math.max(az, bz) < GBB.z0 - 60 || Math.min(az, bz) > GBB.z1 + 60) continue; for (let t = 0; t <= L; t += 3) RG.add(key(ax + (bx - ax) * t / L, az + (bz - az) * t / L)); } }
    const roadNear = (x, z) => { const i = Math.floor(x / 6), j = Math.floor(z / 6); for (let a = -1; a <= 1; a++) for (let b2 = -1; b2 <= 1; b2++) if (RG.has((i + a) + ',' + (j + b2))) return true; return false; };
    for (const t of GD.trees || []) if (t[1] > 2321 && !roadNear(t[0], t[1])) add(t[0], t[1], hash(t[0] * 7 + t[1]) < 0.3, t[2]);
    const f = GD.course, n = f.length - 1;
    for (let i = 0; i < n; i++) { const [ax, az] = f[i], [bx, bz] = f[i + 1], L = Math.hypot(bx - ax, bz - az); if (L < 1) continue; let nx = (bz - az) / L, nz = -(bx - ax) / L; const mx = (ax + bx) / 2, mz = (az + bz) / 2; if (pip(GD.courseF, mx + nx * 3, mz + nz * 3)) { nx = -nx; nz = -nz; }
      for (let d = 0; d < L; d += 6.5) for (const off of [3, 9, 16]) { const hj = hash(i * 977 + d * 13 + off), x = ax + (bx - ax) * d / L + nx * (off + hj * 3), z = az + (bz - az) * d / L + nz * (off + hj * 3); if (roadNear(x, z) || pip(GD.courseF, x, z)) continue; add(x, z, hj < 0.45, 12 + hj * 8); } } }
  if (!realTrees) {
  seed = 99;
  for (const f of parks) {
    const a = Math.abs(ringArea(f)); const n = Math.min(400, Math.floor(a / 650 * dens));
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); z0 = Math.min(z0, f[i + 1]); z1 = Math.max(z1, f[i + 1]); }
    for (let k = 0, tries = 0; k < n && tries < n * 4; tries++) { const x = lerp(x0, x1, rnd()), z = lerp(z0, z1, rnd()); if (pip(f, x, z)) { add(x, z, rnd() < 0.25); k++; } }
  }
  for (const f of woods) {
    const a = Math.abs(ringArea(f)); const n = Math.min(1500, Math.floor(a / 190 * dens));
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); z0 = Math.min(z0, f[i + 1]); z1 = Math.max(z1, f[i + 1]); }
    for (let k = 0, tries = 0; k < n && tries < n * 4; tries++) { const x = lerp(x0, x1, rnd()), z = lerp(z0, z1, rnd()); if (pip(f, x, z)) { add(x, z, rnd() < 0.45); k++; } }
  }
  // street trees along residential streets
  for (const r of roadsForTrees) {
    if (r[0] !== 4 && r[0] !== 3) continue;
    const p = r.slice(1); let acc = rnd() * 14;
    for (let i = 0; i < p.length / 2 - 1; i++) {
      const ax = p[2 * i], az = p[2 * i + 1], bx = p[2 * i + 2], bz = p[2 * i + 3]; const L = Math.hypot(bx - ax, bz - az); if (L < 0.1) continue;
      const nx = -(bz - az) / L, nz = (bx - ax) / L;
      for (; acc < L; acc += 16 / dens) { const t = acc / L, x = lerp(ax, bx, t), z = lerp(az, bz, t); const side = rnd() < 0.5 ? 1 : -1; add(x + nx * 7.5 * side, z + nz * 7.5 * side, rnd() < 0.15); }
      acc -= L;
    }
  }
  }
  const bareA = makeBareTreeGeo(0), bareB = makeBareTreeGeo(1), twigG = makeTwigGeo(), pineG = makePineGeo();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const twigMat = new THREE.MeshLambertMaterial({ map: twigTex, alphaTest: 0.4, side: THREE.DoubleSide, color: 0xd9d4cf });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), v = new THREE.Vector3();
  let total = 0;
  for (const ch of chunks.values()) {
    const bare = ch.trees.filter(t => !t[2]), pine = ch.trees.filter(t => t[2]);
    const bA = bare.filter((t, i) => hash(Math.floor(t[0] * 3 + t[1] * 5)) < 0.5), bB = bare.filter((t, i) => hash(Math.floor(t[0] * 3 + t[1] * 5)) >= 0.5);
    for (const [list, geo, m] of [[bA, bareA, mat], [bB, bareB, mat], [bare, twigG, twigMat], [pine, pineG, mat]]) {
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(geo, m, list.length);
      list.forEach((t, i) => { const h = hash(Math.floor(t[0] * 13 + t[1] * 7)); e.set(0, h * 6.28, 0); q.setFromEuler(e); let sc = t[3] ? clamp(t[3] / 10, 0.45, 3) : 0.85 + h * 0.8; if (t[2] && t[3]) sc *= 0.95; s.set(sc * (0.92 + hash(i + 5) * 0.16), sc, sc * (0.92 + hash(i + 9) * 0.16)); v.set(t[0], courseH(t[0], t[1]) - 0.2, t[1]); m4.compose(v, q, s); im.setMatrixAt(i, m4); });
      im.castShadow = true; im.computeBoundingSphere(); if (!ch.tgrp) { ch.tgrp = new THREE.Group(); scene.add(ch.tgrp); } ch.tgrp.add(im); total += list.length;
    }
  }
  return total;
}
function placeLampsAndBanners() {
  const lamps = [], bans = [];
  const centers = [[0, -60, 820], [1850, -1700, 650], [-700, 1150, 450]];
  const inZone = (x, z) => centers.some(([cx, cz, r]) => (x - cx) ** 2 + (z - cz) ** 2 < r * r);
  for (const p of paths) {
    let acc = 6;
    for (let i = 0; i < p.length / 2 - 1; i++) {
      const ax = p[2 * i], az = p[2 * i + 1], bx = p[2 * i + 2], bz = p[2 * i + 3]; const L = Math.hypot(bx - ax, bz - az); if (L < 0.1) continue;
      const nx = -(bz - az) / L, nz = (bx - ax) / L;
      for (; acc < L; acc += 26) {
        const t = acc / L, x = lerp(ax, bx, t) + nx * 2, z = lerp(az, bz, t) + nz * 2;
        if (!inZone(x, z) || insideSolid(x, z, 1)) continue;
        lamps.push([x, z, Math.atan2(bx - ax, bz - az)]);
        if (lamps.length % 2 === 0) bans.push([x, z, Math.atan2(bx - ax, bz - az)]);
      }
      acc -= L;
    }
  }
  const pole = mergeGeos([(() => { const g = new THREE.CylinderGeometry(0.06, 0.09, 4.4, 6); g.translate(0, 2.2, 0); return g; })(), (() => { const g = new THREE.CylinderGeometry(0.22, 0.12, 0.45, 6); g.translate(0, 4.55, 0); return g; })(), (() => { const g = new THREE.CylinderGeometry(0.26, 0.26, 0.05, 6); g.translate(0, 4.8, 0); return g; })()]);
  const pm = new THREE.InstancedMesh(pole, new THREE.MeshLambertMaterial({ color: 0x1c2630 }), lamps.length);
  const glowG = new THREE.SphereGeometry(0.16, 8, 6); glowG.translate(0, 4.32, 0);
  const gm = new THREE.InstancedMesh(glowG, new THREE.MeshBasicMaterial({ color: C(0xfff0c8).multiplyScalar(3) }), lamps.length);
  const m4 = new THREE.Matrix4();
  lamps.forEach((l, i) => { m4.makeRotationY(l[2]); m4.setPosition(l[0], 0, l[1]); pm.setMatrixAt(i, m4); gm.setMatrixAt(i, m4); });
  pm.computeBoundingSphere(); gm.computeBoundingSphere(); scene.add(pm, gm);
  const bg = new THREE.PlaneGeometry(0.75, 1.5); bg.translate(0.46, 3.1, 0);
  const bm = new THREE.InstancedMesh(bg, new THREE.MeshLambertMaterial({ map: bannerTex, side: THREE.DoubleSide }), bans.length);
  bans.forEach((l, i) => { m4.makeRotationY(l[2] + Math.PI / 2); m4.setPosition(l[0], 0, l[1]); bm.setMatrixAt(i, m4); });
  bm.computeBoundingSphere(); scene.add(bm);
  return lamps.length;
}

// ---------------------------------------------------------------------
// Landmarks
// ---------------------------------------------------------------------
const interactables = []; // {x,z,r,label,act}
const landmarks = {};     // name -> {x,z,y}
function stackTower(cx, cz, tiers, color, name, achievement) {
  // tiers: [halfWidth, y0, y1]
  const grp = new THREE.Group(); const mat = new THREE.MeshLambertMaterial({ color });
  for (const [hw, y0, y1] of tiers) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, y1 - y0, hw * 2), mat); m.position.set(cx, (y0 + y1) / 2, cz); grp.add(m);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.05, 0.25, hw * 2 + 0.05), new THREE.MeshLambertMaterial({ color: 0xf4f7fb })); cap.position.set(cx, y1 + 0.1, cz); grp.add(cap);
    addSolid({ f: [cx - hw, cz - hw, cx + hw, cz - hw, cx + hw, cz + hw, cx - hw, cz + hw], top: y1, mh: y0 === 0 ? 0 : y0, name, kind: 2, ach: achievement });
  }
  scene.add(grp); return grp;
}
function clockTex() {
  return canvasTex(128, 128, () => {});
}
const clocks = [];
function drawClock(t) {
  const g = t.userData.g; const d = new Date(); const hr = (d.getHours() % 12) + d.getMinutes() / 60, mn = d.getMinutes();
  g.clearRect(0, 0, 128, 128); g.fillStyle = '#efe6cf'; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill();
  g.strokeStyle = '#2c2a26'; g.lineWidth = 5; g.stroke();
  for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; g.fillStyle = '#2c2a26'; g.fillRect(64 + Math.sin(a) * 48 - 3, 64 - Math.cos(a) * 48 - 3, 6, 6); }
  const hand = (a, l, w) => { g.lineWidth = w; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.sin(a) * l, 64 - Math.cos(a) * l); g.stroke(); };
  hand(hr / 12 * Math.PI * 2, 30, 6); hand(mn / 60 * Math.PI * 2, 46, 4);
  t.needsUpdate = true;
}
function buildBurton() {
  // footprint centre from OSM: (-42.6, -270.6), ~13 m square
  const cx = -42.6, cz = -270.6;
  stackTower(cx, cz, [[6.6, 0, 46], [5.6, 46, 55], [4.4, 55, 61], [3.1, 61, 64.5]], 0xd6ccb6, 'Burton Memorial Tower', 'You climbed Burton Memorial Tower (212 ft). Home of the Charles Baird Carillon.');
  // vertical piers + clock faces + belfry openings
  const pier = new THREE.MeshLambertMaterial({ color: 0xc2b79f }), dark = new THREE.MeshLambertMaterial({ color: 0x3a3f48 });
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, sx = Math.sin(a), sz = Math.cos(a);
    for (const off of [-4.2, -1.4, 1.4, 4.2]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.7, 40, 0.5), pier); p.position.set(cx + sx * 6.7 + sz * off, 22, cz + sz * 6.7 - sx * off); p.rotation.y = a; scene.add(p); }
    const t = clockTex(); clocks.push(t); drawClock(t);
    const face = new THREE.Mesh(new THREE.CircleGeometry(2.4, 32), new THREE.MeshBasicMaterial({ map: t })); face.position.set(cx + sx * 6.65, 41.5, cz + sz * 6.65); face.rotation.y = a; scene.add(face);
    for (const off of [-2.6, 0, 2.6]) { const o = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 6.5), dark); o.position.set(cx + sx * 5.62 + sz * off, 50.5, cz + sz * 5.62 - sx * off); o.rotation.y = a; scene.add(o); }
  }
  landmarks['Burton Memorial Tower'] = { x: cx + 9, z: cz + 4 };
  interactables.push({ x: cx + 9, z: cz + 4, r: 3, label: 'Listen to the Burton Tower carillon', act: () => { audio.start(); audio.carillon(1); act('carillon'); missionEvent('carillon'); toast(audio.soundOn ? 'The Charles Baird Carillon rings out over campus.' : 'The carillon is ringing! Turn Sound on in the menu to hear it.', 4); } });
}
let bellT = 75;
function updateBells(dt) { // the carillon chimes every couple of minutes; louder the closer you are to Burton
  if ((bellT -= dt) > 0) return; bellT = 150; const d = Math.hypot(me.pos.x + 42.6, me.pos.z + 270.6); if (d < 600 && !curRoom()) audio.carillon(clamp(1 - d / 600, 0.08, 1)); if (d < 250) { missionEvent('carillon'); toast('The Burton Tower carillon is ringing.', 3); }
}
// ---- Snowballs: T throws one where you're looking; students hit by one react, and some throw back
const SNOW_B = []; let snowGeo = null, snowMat = null, snowHits = 0;
function throwSnowball(from, dir, byMe) {
  if (!snowGeo) { snowGeo = new THREE.SphereGeometry(0.11, 8, 6); snowMat = new THREE.MeshLambertMaterial({ color: 0xffffff }); }
  const m = new THREE.Mesh(snowGeo, snowMat); m.position.copy(from); scene.add(m);
  SNOW_B.push({ m, v: dir.clone(), t: 0, me: byMe }); if (SNOW_B.length > 30) { const o = SNOW_B.shift(); scene.remove(o.m); }
}
function playerThrow() {
  if (me.onBike || state !== 'play') return; const p = new THREE.Vector3(me.pos.x, me.pos.y + 1.6, me.pos.z);
  const d = new THREE.Vector3(-Math.sin(cam.yaw) * Math.cos(cam.pitch * 0.6), 0.28 - cam.pitch * 0.5, -Math.cos(cam.yaw) * Math.cos(cam.pitch * 0.6)).normalize().multiplyScalar(19);
  me.heading = Math.atan2(d.x, d.z); me.emote = 'celebrate'; me.emoteT = 0.35; throwSnowball(p, d, true);
  if (!achieved.has('First snowball')) { achieved.add('First snowball'); store.set('mq.ach', [...achieved]); act('snowball'); toast('Snowball! Press T to throw. Hit students on the Diag to start a snowball fight.', 4.5); }
}
const HIT_LINES = ['Hey! Oh it is ON.', 'Snowball fight!!', 'Not the face!', 'You missed! ...wait, no you didn’t.', 'GO BLUE! *throws one back*', 'I have a midterm in 10 minutes!'];
function updateSnowballs(dt) {
  for (let i = SNOW_B.length - 1; i >= 0; i--) {
    const b = SNOW_B[i]; b.t += dt; b.v.y -= 12 * dt; b.m.position.addScaledVector(b.v, dt); const p = b.m.position;
    let done = b.t > 4 || p.y < groundAt(p.x, p.z, p.y + 0.3) || insideSolid(p.x, p.z, p.y);
    if (!done && b.me) for (const n of npcs) { if (n.off) continue; const q = n.mesh.position; if (Math.abs(p.x - q.x) < 0.45 && Math.abs(p.z - q.z) < 0.45 && p.y - q.y > 0.3 && p.y - q.y < 1.9) {
      done = true; snowHits++; missionEvent('snowhit'); n.pause = 2.5; n.hitT = 1.2; toast(n.name + ': “' + HIT_LINES[Math.floor(Math.random() * HIT_LINES.length)] + '”  (' + snowHits + ' hit' + (snowHits > 1 ? 's' : '') + ')', 2.5);
      if (snowHits === 10 && !achieved.has('Snowball champion')) { achieved.add('Snowball champion'); store.set('mq.ach', [...achieved]); toast('★ Snowball champion of the Diag! 10 hits.', 5); act('snowball_10'); }
      if (Math.random() < 0.6) setTimeout(() => { const f = new THREE.Vector3(q.x, q.y + 1.6, q.z), dx = me.pos.x - q.x, dz = me.pos.z - q.z, L = Math.hypot(dx, dz) || 1, tt = L / 15; throwSnowball(f, new THREE.Vector3(dx / tt, (me.pos.y + 1.2 - f.y) / tt + 6 * tt, dz / tt), false); }, 700);
      break; } }
    if (!done && !b.me && Math.abs(p.x - me.pos.x) < 0.5 && Math.abs(p.z - me.pos.z) < 0.5 && p.y - me.pos.y > 0.2 && p.y - me.pos.y < 1.9) { done = true; toast('Got you! Snow down your collar.', 2); }
    if (done) { scene.remove(b.m); SNOW_B.splice(i, 1); }
  }
}
function buildLurie() {
  const cx = 1814.6, cz = -1657.8;
  stackTower(cx, cz, [[5.5, 0, 34], [4.2, 34, 44], [3.2, 44, 48.5], [1.6, 48.5, 50.5]], 0xe2d9c6, 'Lurie Tower', 'You climbed Lurie Tower on North Campus (165 ft).');
  const dark = new THREE.MeshLambertMaterial({ color: 0x2e3540 });
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2, sx = Math.sin(a), sz = Math.cos(a); const o = new THREE.Mesh(new THREE.PlaneGeometry(4, 6), dark); o.position.set(cx + sx * 4.22, 39, cz + sz * 4.22); o.rotation.y = a; scene.add(o);
    // from photos: buff stone shaft with tall slit windows between vertical ribs, louvred belfry, a metal pyramid cap
    const fr = new THREE.Group(); fr.position.set(cx + sx * 5.5, 0, cz + sz * 5.5); fr.rotation.y = a; scene.add(fr);
    const rib = new THREE.MeshLambertMaterial({ color: 0xd8cfbd }), slit = new THREE.MeshLambertMaterial({ color: 0x3a3f48 });
    for (const x of [-4.4, -1.5, 1.5, 4.4]) { const r = new THREE.Mesh(new THREE.BoxGeometry(0.7, 33.5, 0.5), rib); r.position.set(x, 16.75, 0.25); fr.add(r); }
    for (const x of [-2.95, 0, 2.95]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 14), slit); w.position.set(x, 21, 0.02); fr.add(w); }
    for (let y = 2; y < 33; y += 3.4) { const j = new THREE.Mesh(new THREE.PlaneGeometry(11, 0.06), new THREE.MeshLambertMaterial({ color: 0xbab09c })); j.position.set(0, y, 0.015); fr.add(j); }
    const door = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 3.4), new THREE.MeshLambertMaterial({ color: 0x4a3a2a })); door.position.set(0, 1.7, 0.03); if (k === 0) fr.add(door);
    for (let i = 0; i < 6; i++) { const lv = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.12, 0.4), rib); lv.position.set(0, 36.3 + i * 0.95, -1.15); lv.rotation.x = 0.5; fr.add(lv); } }
  const capM = new THREE.Mesh(new THREE.ConeGeometry(2.4, 6, 4), new THREE.MeshLambertMaterial({ color: 0x6f7a80 })); capM.rotation.y = Math.PI / 4; capM.position.set(cx, 50.5 + 3, cz); scene.add(capM);
  const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6), new THREE.MeshLambertMaterial({ color: 0xc9a227 })); fin.position.set(cx, 57.6, cz); scene.add(fin);
  landmarks['Lurie Tower'] = { x: cx + 8, z: cz + 6 };
}
let cube, cubeSpin = 0, rock, rockMat;
const brickPaveTex = canvasTex(256, 256, g => {
  g.fillStyle = '#b9aaa0'; g.fillRect(0, 0, 256, 256);
  for (let y = 0, r = 0; y < 256; y += 16, r++) for (let x = (r % 2) * 16; x < 288; x += 32) { const v = 0.85 + Math.random() * 0.2; g.fillStyle = `rgb(${154 * v | 0},${78 * v | 0},${58 * v | 0})`; g.fillRect(x - 16 + 1, y + 1, 30, 14); }
  g.fillStyle = 'rgba(245,248,252,0.45)'; for (let i = 0; i < 260; i++) g.fillRect(Math.random() * 256, Math.random() * 256, 3 + Math.random() * 14, 2 + Math.random() * 6); // snow dust
}, true);
brickPaveTex.repeat.set(4, 4);
// benches, bins, Diag boards and squirrels along the Diag's walks
const DIAG = { x0: -78, x1: 118, z0: -75, z1: 48 };
const inDiag = (x, z) => x > DIAG.x0 && x < DIAG.x1 && z > DIAG.z0 && z < DIAG.z1;
const squirrels = [];
function buildDiagLife() {
  const black = new THREE.MeshLambertMaterial({ color: 0x1a1c1f });
  const benchG = (() => { const parts = []; const seat = new THREE.BoxGeometry(1.8, 0.06, 0.45); seat.translate(0, 0.45, 0); parts.push(seat); const back = new THREE.BoxGeometry(1.8, 0.42, 0.05); back.translate(0, 0.72, -0.22); parts.push(back); for (const sx of [-0.8, 0.8]) { const l = new THREE.BoxGeometry(0.06, 0.45, 0.45); l.translate(sx, 0.225, 0); parts.push(l); } const snow = new THREE.BoxGeometry(1.75, 0.04, 0.4); snow.translate(0, 0.5, 0); parts.push(snow); return parts; })();
  const binG = new THREE.CylinderGeometry(0.33, 0.3, 0.95, 12); binG.translate(0, 0.475, 0);
  const lidG = new THREE.SphereGeometry(0.34, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2); lidG.translate(0, 0.95, 0);
  const boardCols = ['#c2185b', '#1f4e9a', '#2e7d32', '#ef6c00', '#6a1b9a', '#00838f', '#f9a825', '#d84315'];
  const boardTexs = boardCols.map((c, i) => canvasTex(128, 256, g => { g.fillStyle = c; g.fillRect(0, 0, 128, 256); g.fillStyle = '#fff'; g.font = '700 22px Oswald, Impact, sans-serif'; g.textAlign = 'center'; const t = [['MASS', 'MEETING', 'TONIGHT'], ['DANCE', 'MARATHON'], ['GO', 'BLUE'], ['FREE', 'PIZZA', 'FRI 7PM'], ['A CAPPELLA', 'AUDITIONS'], ['SKI', 'CLUB'], ['HACK', 'NIGHT'], ['THRIFT', 'SALE']][i]; t.forEach((w, k) => g.fillText(w, 64, 70 + k * 34)); g.fillStyle = 'rgba(255,255,255,.8)'; for (let k = 0; k < 5; k++) g.fillRect(14, 170 + k * 12, 100 - k * 9, 4); }));
  const mats = { bench: black, wood: new THREE.MeshLambertMaterial({ color: 0x2a2c30 }), snow: new THREE.MeshLambertMaterial({ color: 0xf2f5f9 }), trash: black, recycle: new THREE.MeshLambertMaterial({ color: 0x1f4e9a }) };
  let n = 0, k = 0;
  for (const pth of paths) {
    let acc = 8;
    for (let i = 0; i < pth.length / 2 - 1; i++) {
      const ax = pth[2 * i], az = pth[2 * i + 1], bx = pth[2 * i + 2], bz = pth[2 * i + 3]; const L = Math.hypot(bx - ax, bz - az); if (L < 0.5) { continue; }
      const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux;
      for (; acc < L; acc += 19) {
        const x = ax + ux * acc, z = az + uz * acc; if (!inDiag(x, z) || Math.hypot(x + 1, z - 6.2) < 11) continue;
        const side = (k++ % 2) ? 1 : -1, ox = x + nx * side * 2.4, oz = z + nz * side * 2.4; if (insideSolid(ox, oz, 1)) continue;
        const face = Math.atan2(-nx * side, -nz * side);
        const kind = k % 5;
        if (kind === 0 || kind === 2 || kind === 3) { // bench facing the walk
          const grp = new THREE.Group(); benchG.forEach((g, gi) => { const mm = new THREE.Mesh(g, gi === 4 ? mats.snow : gi < 2 ? mats.wood : mats.bench); mm.castShadow = true; grp.add(mm); });
          grp.position.set(ox, 0.1, oz); grp.rotation.y = face; scene.add(grp);
        } else if (kind === 1) { // trash + recycling pair
          for (const [dx, lid] of [[-0.45, mats.trash], [0.45, mats.recycle]]) { const b = new THREE.Mesh(binG, mats.trash), l = new THREE.Mesh(lidG, lid); const g = new THREE.Group(); g.add(b, l); g.position.set(ox + Math.cos(face) * dx, 0.1, oz - Math.sin(face) * dx); scene.add(g); }
        } else if (n < 14) { // a painted Diag board on posts
          const g = new THREE.Group(); const board = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.2, 0.06), [mats.wood, mats.wood, mats.snow, mats.wood, new THREE.MeshLambertMaterial({ map: boardTexs[n % 8] }), new THREE.MeshLambertMaterial({ map: boardTexs[(n + 3) % 8] })]); board.position.y = 1.6; g.add(board);
          for (const px of [-0.5, 0.5]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.6, 0.08), mats.wood); post.position.set(px, 0.3, 0); g.add(post); }
          g.position.set(ox, 0.1, oz); g.rotation.y = face; g.traverse(o => { if (o.isMesh) o.castShadow = true; }); scene.add(g); n++;
        }
      }
      acc -= L;
    }
  }
  // fox squirrels on the lawns
  const fur = new THREE.MeshLambertMaterial({ color: 0x9c6b45 }), belly = new THREE.MeshLambertMaterial({ color: 0xd9b48a });
  for (let i = 0; i < 22; i++) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), fur); body.scale.set(0.8, 0.8, 1.4); body.position.y = 0.11; g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), fur); head.position.set(0, 0.17, 0.13); g.add(head);
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.2, 3, 8), fur); tail.position.set(0, 0.24, -0.15); tail.rotation.x = -0.4; g.add(tail);
    const bel = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), belly); bel.position.set(0, 0.09, 0.05); g.add(bel);
    let x, z, t = 0; do { x = lerp(DIAG.x0 + 10, DIAG.x1 - 10, Math.random()); z = lerp(DIAG.z0 + 10, DIAG.z1 - 6, Math.random()); } while (insideSolid(x, z, 1) && ++t < 30);
    g.position.set(x, 0.1, z); scene.add(g);
    g.rotation.order = 'YXZ';
    squirrels.push({ g, x, z, tx: x, tz: z, wait: Math.random() * 3, ph: Math.random() * 6 });
  }
}
const FEED = { t: 0, fed: 0 };
function feedSquirrels() { FEED.t = 9; FEED.fed = 0; toast('You open a bag of peanuts. The Diag squirrels have no fear…'); act('squirrels'); }
// a campus tour walking backwards across the Diag, with prospective students and parents in tow
const TOUR = { on: false, guide: null, group: [], path: [], s: 0, dir: 1, wait: 0, act: null, line: 0 };
const TOUR_LINES = [
  'Guide: "Welcome to the Diag! Whatever you do, don\u2019t step on the M. Legend says you\u2019ll fail your first blue book exam."',
  'Guide: "Michigan was founded in Detroit in 1817 and moved here to Ann Arbor in 1837."',
  'Guide: "JFK first proposed the Peace Corps on the steps of the Michigan Union, at two in the morning, in 1960."',
  'Guide: "Burton Tower\u2019s carillon has 55 bells. You\u2019ll hear it every afternoon."',
  'Guide: "The Big House is the largest stadium in the United States. Over 100,000 fans every home game."',
  'Guide: "Push the Cube in Regents Plaza and it spins. Every student does it at least once."',
  'Guide: "Students paint the Rock at Hill and Washtenaw almost every night. Feel free to add a coat."',
  'Guide: "And yes, I really can walk backwards the whole tour. It\u2019s in the job description."',
];
function buildTour() {
  const pts = [[-58, -56], [-1, 2], [95, 36]]; for (const [x, z] of pts) if (insideSolid(x, z, 1)) return;
  for (let i = 0; i < pts.length - 1; i++) { const [ax, az] = pts[i], [bx, bz] = pts[i + 1]; for (let k = 1; k < 20; k++) if (insideSolid(ax + (bx - ax) * k / 20, az + (bz - az) * k / 20, 1)) return; }
  TOUR.path = pts; let L = 0; TOUR.cum = [0]; for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); TOUR.cum.push(L); } TOUR.len = L;
  TOUR.guide = makePerson({ ...randomLook(4242), coat: 0x00274c, hat: 'maize', scarf: true }); scene.add(TOUR.guide);
  const sign = textPanel(1.4, 0.45, 'CAMPUS TOUR', '#ffcb05', '#00274c', '700 40px Oswald, Impact, sans-serif'); sign.material.side = THREE.DoubleSide; sign.position.set(0.35, 2.5, 0); TOUR.guide.add(sign);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.1, 5), new THREE.MeshLambertMaterial({ color: 0x333333 })); stick.position.set(0.35, 1.85, 0); TOUR.guide.add(stick);
  for (let i = 0; i < 9; i++) { const p = makePerson(randomLook(5100 + i * 7)); p.userData.off = [(i % 3 - 1) * 1.1 + (Math.random() - 0.5) * 0.3, 2.6 + Math.floor(i / 3) * 1.05 + Math.random() * 0.3]; scene.add(p); TOUR.group.push(p); }
  TOUR.act = { x: 0, z: 0, r: 4, label: 'Listen to the tour guide', act: () => { toast(TOUR_LINES[TOUR.line++ % TOUR_LINES.length], 6); act('tour'); missionEvent('tour'); } };
  interactables.push(TOUR.act); TOUR.on = true;
}
function tourAt(s) { s = clamp(s, 0, TOUR.len); let i = 1; while (i < TOUR.cum.length - 1 && TOUR.cum[i] < s) i++; const a = TOUR.path[i - 1], b = TOUR.path[i], t = (s - TOUR.cum[i - 1]) / (TOUR.cum[i] - TOUR.cum[i - 1]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Math.atan2(b[0] - a[0], b[1] - a[1])]; }
function updateTour(dt) {
  if (!TOUR.on) return; const far = Math.hypot(me.pos.x - 20, me.pos.z + 10) > 260; TOUR.guide.visible = !far; TOUR.group.forEach(p => p.visible = !far); if (far) return;
  let moving = false;
  if (TOUR.wait > 0) TOUR.wait -= dt;
  else { const prev = TOUR.s; TOUR.s += TOUR.dir * 1.0 * dt; moving = true;
    for (const c of TOUR.cum) if ((prev - c) * (TOUR.s - c) < 0 && c > 0 && c < TOUR.len) { TOUR.wait = 14; TOUR.s = c; }
    if (TOUR.s >= TOUR.len || TOUR.s <= 0) { TOUR.s = clamp(TOUR.s, 0, TOUR.len); TOUR.dir *= -1; TOUR.wait = 10; } }
  const [gx, gz, h] = tourAt(TOUR.s), fwd = TOUR.dir > 0 ? h : h + Math.PI; // the guide faces the group, walking backwards
  TOUR.guide.position.set(gx, 0, gz); TOUR.guide.rotation.y = fwd + Math.PI; animatePerson(TOUR.guide, moving ? 1.0 : 0, dt, moving ? 'walk' : (Math.sin(performance.now() / 900) > 0.6 ? 'highfive' : 'walk'));
  TOUR.act.x = gx; TOUR.act.z = gz;
  const fx = Math.sin(fwd), fz = Math.cos(fwd), rx = fz, rz = -fx;
  for (const p of TOUR.group) { const [ox, oz] = p.userData.off, tx = gx - fx * oz + rx * ox, tz = gz - fz * oz + rz * ox; if (!p.userData.placed || Math.hypot(tx - p.position.x, tz - p.position.z) > 12) { p.position.set(tx, 0, tz); p.userData.placed = true; }
    const dx = tx - p.position.x, dz = tz - p.position.z, d = Math.hypot(dx, dz);
    if (d > 0.08) { const st = Math.min(d, (d > 3 ? 2.2 : 1.15) * dt); p.position.x += dx / d * st; p.position.z += dz / d * st; }
    if (d > 0.3) p.rotation.y = Math.atan2(dx, dz); else { let want = Math.atan2(gx - p.position.x, gz - p.position.z), dd = want - p.rotation.y; dd = Math.atan2(Math.sin(dd), Math.cos(dd)); p.rotation.y += dd * Math.min(1, dt * 3); }
    animatePerson(p, d > 0.3 ? Math.min(2.2, d) : 0, dt, 'walk'); }
}
function updateSquirrels(dt) {
  if (Math.hypot(me.pos.x - 20, me.pos.z + 10) > 220) return;
  if (FEED.t > 0) { FEED.t -= dt; let k = 0;
    for (const s of squirrels) { if (Math.hypot(me.pos.x - s.x, me.pos.z - s.z) > 60) continue; const a = k++ * 2.4; s.tx = me.pos.x + Math.sin(a) * (0.9 + (k % 3) * 0.35); s.tz = me.pos.z + Math.cos(a) * (0.9 + (k % 3) * 0.35); s.wait = -3; }
    if (FEED.t <= 0) { const n = squirrels.filter(s => Math.hypot(me.pos.x - s.x, me.pos.z - s.z) < 2.5).length; toast(n ? n + ' squirrels fed. They will remember you.' : 'The squirrels were busy. Try again closer to the lawns.'); if (n) missionEvent('squirrel'); for (const s of squirrels) { s.wait = 0; s.g.rotation.x = 0; } } }
  for (const s of squirrels) {
    if (FEED.t > 0 && s.wait === -3) { const dx = s.tx - s.x, dz = s.tz - s.z, L = Math.hypot(dx, dz); if (L > 0.15) { const st = Math.min(L, 5 * dt); s.x += dx / L * st; s.z += dz / L * st; s.g.rotation.y = Math.atan2(dx, dz); s.ph += dt * 14; s.g.position.y = 0.1 + Math.abs(Math.sin(s.ph)) * 0.12; s.g.rotation.x = 0; } else { s.g.rotation.y = Math.atan2(me.pos.x - s.x, me.pos.z - s.z); s.g.rotation.x = -0.6; s.g.position.y = 0.12 + Math.abs(Math.sin(performance.now() / 120 + s.ph)) * 0.02; } s.g.position.x = s.x; s.g.position.z = s.z; continue; }
    const dm = Math.hypot(me.pos.x - s.x, me.pos.z - s.z);
    if (dm < 3.5 && s.wait > -1) { const a = Math.atan2(s.x - me.pos.x, s.z - me.pos.z) + (Math.random() - 0.5); s.tx = s.x + Math.sin(a) * 8; s.tz = s.z + Math.cos(a) * 8; s.wait = -2; }
    const dx = s.tx - s.x, dz = s.tz - s.z, L = Math.hypot(dx, dz);
    if (L > 0.1) { const sp = s.wait < -1 ? 6 : 2.2, st = Math.min(L, sp * dt); s.x += dx / L * st; s.z += dz / L * st; s.g.rotation.y = Math.atan2(dx, dz); s.ph += dt * 14; s.g.position.y = 0.1 + Math.abs(Math.sin(s.ph)) * 0.12; }
    else { s.g.position.y = 0.1; s.wait = Math.max(0, s.wait) + dt; if (s.wait > 2 + Math.random() * 3) { s.wait = 0; const nx = clamp(s.x + (Math.random() - 0.5) * 10, DIAG.x0 + 5, DIAG.x1 - 5), nz = clamp(s.z + (Math.random() - 0.5) * 10, DIAG.z0 + 5, DIAG.z1 - 5); if (!insideSolid(nx, nz, 0.5)) { s.tx = nx; s.tz = nz; } } }
    s.g.position.x = s.x; s.g.position.z = s.z;
  }
}
function buildDiag() {
  // granite plaza + bronze block M, flat in the ground, reading from the south
  // the Diag's centre: a widened brick-paved area with the Class of 1953 bronze M set flush in a granite square
  const brickMat = new THREE.MeshLambertMaterial({ map: brickPaveTex, color: 0xffffff });
  const plaza = new THREE.Mesh(new THREE.CircleGeometry(9, 48), brickMat); plaza.rotation.x = -Math.PI / 2; plaza.position.set(-1, 0.19, 6.2); plaza.receiveShadow = true; scene.add(plaza);
  const granite = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 2.0), new THREE.MeshLambertMaterial({ color: 0x8a8580 })); granite.rotation.x = -Math.PI / 2; granite.position.set(-1, 0.205, 6.2); scene.add(granite);
  const m = blockM(1.3, 0.02, 0xb08d57, null); m.rotation.x = -Math.PI / 2; m.position.set(-1, 0.215, 6.2); scene.add(m);
  buildDiagLife();
  landmarks['The Diag'] = { x: -1, z: 16 };
  interactables.push({ x: 14, z: 22, r: 4, label: 'Feed the Diag squirrels', act: () => feedSquirrels() });
  interactables.push({ x: -1, z: 6.2, r: 3.3, label: 'Start the Campus Dash', act: () => startDash(), onEnter: () => toast('You stepped on the M. Legend says you will fail your first blue book exam.') });
  // The Cube (Endover) balanced on a corner
  const cx = -304.3, cz = 121.6;
  cube = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 2.4), new THREE.MeshLambertMaterial({ color: 0x24272b }));
  cube.position.set(cx, 2.08 + 0.4, cz);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, 0.6, 8), new THREE.MeshLambertMaterial({ color: 0x24272b })); base.position.set(cx, 0.3, cz);
  scene.add(cube, base);
  addSolid({ f: [cx - 1.3, cz - 1.3, cx + 1.3, cz - 1.3, cx + 1.3, cz + 1.3, cx - 1.3, cz + 1.3], top: 4.6, mh: 0, name: 'The Cube', kind: 9 });
  interactables.push({ x: cx, z: cz, r: 3.2, label: 'Spin the Cube', act: () => { cubeSpin += 4; missionEvent('cube'); toast('The Cube spins. Tradition says you should spin it on your way to class.'); } });
  landmarks['The Cube'] = { x: cx, z: cz + 5 };
  // The Rock at Washtenaw & Hill
  const rx = 800.4, rz = 490.6;
  buildRock(rx, rz);
  interactables.push({ x: rx, z: rz, r: 4.8, label: 'Paint the Rock', act: () => openRockPaint() });
  landmarks['The Rock'] = { x: rx, z: rz + 7 };
}

// ---------------------------------------------------------------------
// The Rock: smooth boulder with decades of paint, and a painting activity
// Texture layout: left half = street side (+z), right half = back side
// ---------------------------------------------------------------------
const ROCK = { cv: null, g: null, tex: null, R: [2.35, 2.2, 1.85], undo: [], side: 0, tool: 'brush', color: '#ffcb05', size: 18, x: 0, z: 0 };
function rockNoise(x, y, z) { return Math.sin(x * 1.7 + 1.3) * Math.cos(z * 1.4 + 0.4) * 0.07 + Math.sin(y * 2.3 + x * 0.9) * 0.05 + Math.sin(z * 3.1 - y * 1.2) * 0.025; }
function buildRock(rx, rz) {
  ROCK.x = rx; ROCK.z = rz;
  const cv = ROCK.cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512; ROCK.g = cv.getContext('2d');
  const saved = store.get('mq.rockPaint', null);
  if (saved) { const im = new Image(); im.onload = () => { ROCK.g.drawImage(im, 0, 0); ROCK.tex.needsUpdate = true; }; im.src = saved; }
  defaultRockPaint();
  const tex = ROCK.tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  // smooth, lumpy boulder: a deformed sphere sunk into the ground
  const sg = new THREE.SphereGeometry(1, 72, 40).toNonIndexed(); const P = sg.attributes.position, n = P.count;
  const [ax, ay, az] = ROCK.R;
  for (let i = 0; i < n; i++) { let x = P.getX(i), y = P.getY(i), z = P.getZ(i); const k = 1 + rockNoise(x, y, z); x *= ax * k; z *= az * k; y = (y < -0.25 ? -0.25 - (y + 0.25) * 0.15 : y) * ay * k + 0.3; P.setXYZ(i, x, y, z); }
  // planar UVs from the front / back, chosen per triangle so nothing smears across the seam
  const uv = new Float32Array(n * 2), W = ax * 1.15, H = ay * 1.3;
  for (let t = 0; t < n; t += 3) {
    const front = (P.getZ(t) + P.getZ(t + 1) + P.getZ(t + 2)) >= 0;
    for (let j = 0; j < 3; j++) { const i = t + j, x = P.getX(i), y = P.getY(i); let u = clamp(0.5 + x / (2 * W), 0, 1); if (!front) u = 1 - u; uv[i * 2] = (front ? 0 : 0.5) + u * 0.5; uv[i * 2 + 1] = clamp((y + 0.2) / H, 0, 1); }
  }
  sg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); sg.computeVertexNormals();
  rockMat = new THREE.MeshLambertMaterial({ map: tex }); rock = new THREE.Mesh(sg, rockMat); rock.position.set(rx, 0, rz); rock.castShadow = true; rock.receiveShadow = true; scene.add(rock);
  // snow cap on top
  const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 12, 0, Math.PI * 2, 0, 0.55), new THREE.MeshLambertMaterial({ color: 0xf4f6f8 })); cap.scale.set(ax * 0.72, ay * 0.35, az * 0.7); cap.position.set(rx, ay * 0.65 + 0.36, rz); scene.add(cap); ROCK.cap = cap;
  addSolid({ f: [rx - ax, rz - az, rx + ax, rz - az, rx + ax, rz + az, rx - ax, rz + az], top: ay * 1.2 + 0.3, mh: 0, name: 'The Rock', kind: 9 });
}
function paintLayers(g, x0, w, h) { // years of old paint peeking through
  for (let k = 0; k < 40; k++) { g.fillStyle = ['#1f4e9a', '#ffcb05', '#c2185b', '#2e7d32', '#6a1b9a', '#ef6c00', '#00274c', '#ffffff', '#b71c1c'][Math.floor(Math.random() * 9)]; g.beginPath(); g.ellipse(x0 + Math.random() * w, Math.random() * h, 20 + Math.random() * 60, 12 + Math.random() * 40, Math.random() * 3, 0, 7); g.fill(); }
}
function defaultRockPaint() {
  const g = ROCK.g; paintLayers(g, 0, 1024, 512);
  for (const x0 of [0, 512]) { g.fillStyle = '#00274c'; g.globalAlpha = 0.94; g.fillRect(x0, 0, 512, 512); g.globalAlpha = 1; }
  stampM(g, 256, 250, 150, '#ffcb05'); g.font = '700 64px Oswald, Impact, sans-serif'; g.fillStyle = '#ffcb05'; g.textAlign = 'center'; g.fillText('GO BLUE', 256, 420);
  g.fillStyle = '#ffcb05'; g.font = '700 70px Oswald, Impact, sans-serif'; g.fillText('BEAT OSU', 768, 300);
}
function stampM(g, x, y, w, color) { const s = w / 10; g.fillStyle = color; g.beginPath(); MPTS.forEach(([px, py], i) => { const X = x + (px - 5) * s, Y = y - (py - 3.5) * s; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.closePath(); g.fill(); }
function stampHeart(g, x, y, w, c) { g.fillStyle = c; g.beginPath(); g.moveTo(x, y + w * 0.35); g.bezierCurveTo(x - w * 0.6, y - w * 0.1, x - w * 0.3, y - w * 0.55, x, y - w * 0.22); g.bezierCurveTo(x + w * 0.3, y - w * 0.55, x + w * 0.6, y - w * 0.1, x, y + w * 0.35); g.fill(); }
function stampStar(g, x, y, w, c) { g.fillStyle = c; g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, r = k % 2 ? w * 0.22 : w * 0.5; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.closePath(); g.fill(); }
const BAD_WORDS = ['fuck', 'shit', 'bitch', 'cunt', 'dick', 'cock', 'pussy', 'asshole', 'bastard', 'slut', 'whore', 'fag', 'nigg', 'nigga', 'retard', 'kike', 'spic', 'chink', 'tranny', 'rape', 'nazi', 'hitler', 'kys', 'penis', 'vagina', 'porn', 'sex', 'cum', 'tits', 'boob', 'damn', 'piss', 'wank', 'twat', 'dyke', 'coon'];
function cleanText(t) {
  const norm = t.toLowerCase().replace(/[0@]/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/[4]/g, 'a').replace(/[5$]/g, 's').replace(/7/g, 't').replace(/[^a-z]/g, '');
  return !BAD_WORDS.some(w => norm.includes(w));
}
function rockSave() { try { store.set('mq.rockPaint', ROCK.cv.toDataURL('image/jpeg', 0.85)); } catch {} ROCK.tex.needsUpdate = true; }
function rockPush() { ROCK.undo.push(ROCK.g.getImageData(0, 0, 1024, 512)); if (ROCK.undo.length > 15) ROCK.undo.shift(); }
function openRockPaint() { act('rock_paint');
  state = 'rock'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  $('#rockPanel').classList.remove('hide'); $('#touch').classList.add('hide'); $('#lookHint').classList.add('hide');
  // stand in front of the rock and look at it
  me.pos.set(ROCK.x + 2.2, 0, ROCK.z + 6.2); me.heading = Math.PI; cam.yaw = 0.3; cam.pitch = 0.1; cam.dist = 6; cam.snap = true;
  drawRockPreview(); missionEvent('rock');
}
function closeRockPaint() { $('#rockPanel').classList.add('hide'); rockSave(); state = 'play'; if (TOUCH) $('#touch').classList.remove('hide'); toast('Nice work. Your paint job is on the Rock until someone paints over it.', 4.5); }
function drawRockPreview() { const pc = $('#rockCv'), g = pc.getContext('2d'); g.clearRect(0, 0, pc.width, pc.height); g.drawImage(ROCK.cv, ROCK.side * 512, 0, 512, 512, 0, 0, pc.width, pc.height);
  // rock outline guide
  g.save(); g.strokeStyle = 'rgba(255,255,255,.35)'; g.setLineDash([6, 6]); g.lineWidth = 2; g.beginPath(); g.ellipse(pc.width / 2, pc.height * 0.62, pc.width * 0.44, pc.height * 0.56, 0, Math.PI, 0); g.stroke(); g.restore(); }
function rockPt(e) { const pc = $('#rockCv'), r = pc.getBoundingClientRect(); return [ROCK.side * 512 + (e.clientX - r.left) / r.width * 512, (e.clientY - r.top) / r.height * 512]; }
function rockDab(x, y, x0, y0) {
  const g = ROCK.g, c = ROCK.color, s = ROCK.size, lo = ROCK.side * 512, hi = lo + 512;
  g.save(); g.beginPath(); g.rect(lo, 0, 512, 512); g.clip();
  if (ROCK.tool === 'brush') { g.strokeStyle = c; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = s; g.beginPath(); g.moveTo(x0 ?? x, y0 ?? y); g.lineTo(x, y); g.stroke(); g.globalAlpha = 0.25; g.lineWidth = s * 0.5; g.strokeStyle = '#000'; g.globalCompositeOperation = 'overlay'; g.beginPath(); g.moveTo((x0 ?? x) + 2, (y0 ?? y) + 2); g.lineTo(x + 2, y + 2); g.stroke(); }
  else if (ROCK.tool === 'spray') { g.fillStyle = c; for (let k = 0; k < s * 2; k++) { const a = Math.random() * 7, r = Math.random() * s * 1.3; g.globalAlpha = 0.5; g.fillRect(x + Math.cos(a) * r, y + Math.sin(a) * r, 2, 2); } }
  g.restore();
}
function setupRockPaint() {
  const pal = ['#ffcb05', '#00274c', '#ffffff', '#111111', '#c2185b', '#d32f2f', '#ef6c00', '#2e7d32', '#1f4e9a', '#6a1b9a', '#4fc3f7', '#f8bbd0'];
  const pe = $('#rpColors'); pal.forEach(c => { const b = document.createElement('button'); b.style.background = c; b.onclick = () => { ROCK.color = c; pe.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); }; if (c === ROCK.color) b.classList.add('on'); pe.appendChild(b); });
  const seg = (sel, opts, set) => { const el = $(sel); opts.forEach(([v, l], i) => { const b = document.createElement('button'); b.className = i === 0 ? 'on' : ''; b.textContent = l; b.onclick = () => { set(v); el.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); }; el.appendChild(b); }); };
  seg('#rpTools', [['brush', 'Brush'], ['spray', 'Spray'], ['M', 'Block M'], ['heart', 'Heart'], ['star', 'Star'], ['text', 'Text']], v => { ROCK.tool = v; $('#rpTextRow').classList.toggle('hide', v !== 'text'); });
  seg('#rpSize', [[18, 'Medium'], [8, 'Thin'], [36, 'Thick']], v => ROCK.size = v);
  seg('#rpSide', [[0, 'Street side'], [1, 'Back side']], v => { ROCK.side = v; drawRockPreview(); });
  const pc = $('#rockCv'); let last = null;
  pc.addEventListener('pointerdown', e => {
    e.preventDefault(); pc.setPointerCapture(e.pointerId); rockPush(); const [x, y] = rockPt(e); const t = ROCK.tool, w = ROCK.size * 5;
    if (t === 'M') stampM(ROCK.g, x, y, w * 1.4, ROCK.color);
    else if (t === 'heart') stampHeart(ROCK.g, x, y, w, ROCK.color);
    else if (t === 'star') stampStar(ROCK.g, x, y, w, ROCK.color);
    else if (t === 'text') {
      const txt = $('#rpText').value.trim().slice(0, 24); if (!txt) { toast('Type your message first.'); return; }
      if (!cleanText(txt)) { toast('Keep it friendly. Try a different message.'); ROCK.undo.pop(); return; }
      const g = ROCK.g; g.save(); g.beginPath(); g.rect(ROCK.side * 512, 0, 512, 512); g.clip(); let fs = ROCK.size * 3.2; g.font = `700 ${fs}px Oswald, Impact, sans-serif`; while (g.measureText(txt).width > 470 && fs > 20) { fs -= 4; g.font = `700 ${fs}px Oswald, Impact, sans-serif`; }
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = ROCK.color; g.fillText(txt.toUpperCase(), x, y); g.restore();
    } else { last = [x, y]; rockDab(x, y); }
    ROCK.tex.needsUpdate = true; drawRockPreview();
  });
  pc.addEventListener('pointermove', e => { if (!last) return; const [x, y] = rockPt(e); rockDab(x, y, last[0], last[1]); last = [x, y]; ROCK.tex.needsUpdate = true; drawRockPreview(); });
  const up = () => { last = null; }; pc.addEventListener('pointerup', up); pc.addEventListener('pointercancel', up);
  $('#rpUndo').onclick = () => { const im = ROCK.undo.pop(); if (im) { ROCK.g.putImageData(im, 0, 0); ROCK.tex.needsUpdate = true; drawRockPreview(); } };
  $('#rpCoat').onclick = () => { rockPush(); const g = ROCK.g; g.fillStyle = ROCK.color; g.fillRect(ROCK.side * 512, 0, 512, 512); g.globalAlpha = 0.12; paintLayers(g, ROCK.side * 512, 512, 512); g.globalAlpha = 1; g.fillStyle = ROCK.color; g.globalAlpha = 0.85; g.fillRect(ROCK.side * 512, 0, 512, 512); g.globalAlpha = 1; ROCK.tex.needsUpdate = true; drawRockPreview(); };
  $('#rpDone').onclick = closeRockPaint;
  $('#chLine').onclick = joinLine; $('#chSkip').onclick = skipLine; $('#chNo').onclick = closeChoice;
  $('#rpText').addEventListener('keydown', e => e.stopPropagation());
}
// signs of Greek houses + named landmarks found in data
function nameSprite(text, sub) {
  const t = canvasTex(512, 128, g => {
    g.fillStyle = 'rgba(0,39,76,.88)'; g.fillRect(0, 18, 512, 92); g.fillStyle = '#ffcb05'; g.fillRect(0, 18, 10, 92);
    g.font = '600 46px Oswald, Impact, sans-serif'; g.fillStyle = '#fff'; g.textBaseline = 'middle';
    let s = text; while (g.measureText(s).width > 470 && s.length > 4) s = s.slice(0, -2); if (s !== text) s += '…';
    g.fillText(s, 26, sub ? 54 : 64); if (sub) { g.font = '400 24px "Work Sans", sans-serif'; g.fillStyle = '#ffcb05'; g.fillText(sub, 26, 92); }
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, fog: true }));
  sp.scale.set(8, 2, 1); return sp;
}
const greekSigns = [];
let wallMats;
function buildGreekSigns() {
  for (const gk of greek) {
    const sp = nameSprite(gk.name, /Sorority|Chi Omega|Alpha Chi Omega|Delta Delta Delta|Kappa Alpha Theta|Alpha Delta Pi|Zeta Tau Alpha|Alpha Gamma Delta|Sigma Delta Tau|Kappa Delta|Alpha Epsilon Phi|Delta Phi Epsilon|Alpha Phi|Gamma Phi|Pi Beta Phi|Kappa Kappa Gamma|Delta Gamma/.test(gk.name) ? 'Sorority' : 'Fraternity');
    sp.position.set(gk.x, gk.top + 3, gk.z); sp.visible = false; scene.add(sp); greekSigns.push(sp);
  }
}
function lookupNamed(re) { return named.find(n => re.test(n.name)); }
function edgePoint(n, tx = 0, tz = 0) { // a point just outside building n, toward (tx,tz)
  let dx = tx - n.x, dz = tz - n.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
  for (let d = 0; d < 200; d += 1) { const x = n.x + dx * d, z = n.z + dz * d; if (!pip(n.f, x, z)) return { x: x + dx * 6, z: z + dz * 6 }; }
  return { x: n.x, z: n.z };
}

// ---------------------------------------------------------------------
// The Big House + The Game (Michigan vs Ohio State)
// ---------------------------------------------------------------------

let crowdMats = [], crowdCheer = 0, boardTex, players = [], ball, fieldGrp;
function buildStadium() {
  const g = new THREE.Group(); g.position.set(ST.x, 0, ST.z); scene.add(g);
  const acc = new Acc(false);
  const tread = [C(0xc5ccd4), C(0xb5bcc5)], riser = C(0x7a828c), snowy = C(0xeff3f7), concrete = C(0xa8adb3), brick = C(0x8a5a48);
  const P = (pt, y) => [pt[0], y, pt[1]];
  const quadUp = (a, b, c, d, col) => { acc.tri(a, b, c, col); acc.tri(a, c, d, col); };
  const quadSide = (a, b, c, d, col) => { acc.tri(a, b, c, col, false); acc.tri(a, c, d, col, false); };
  // field-level apron (turf) to the front wall
  const ring0 = ringAtS(S_FIELD);
  { const f = []; ring0.forEach(p => f.push(p[0], p[1])); flatPoly(acc, f, 0.1, C(0x3f6e3c)); }
  let prevRing = ring0, prevH = 0;
  for (let r = 0; r <= BOWL.rows; r++) {
    const s0 = S_FIELD + (S_TOP - S_FIELD) * r / BOWL.rows, s1 = r === BOWL.rows ? 1 : S_FIELD + (S_TOP - S_FIELD) * (r + 1) / BOWL.rows;
    const h = r === BOWL.rows ? RIM : BOWL.front + r * BOWL.rise;
    const R0 = ringAtS(s0), R1 = ringAtS(s1), n = R0.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      quadSide(P(R0[i], prevH), P(R0[i], h), P(R0[j], h), P(R0[j], prevH), riser); // riser (double sided material)
      const col = r === BOWL.rows ? snowy : tread[r % 2];
      quadUp(P(R0[i], h), P(R1[i], h), P(R1[j], h), P(R0[j], h), col);
    }
    prevH = h; prevRing = R1;
  }
  // outer berm down to street level
  const Rout = ringAtS(1), Rb = ringPts(BOWL.out[0], BOWL.out[1], BOWL.out[2] + RIM / 0.85);
  { const NB = 10, bricks = [C(0x8f5d48), C(0x7d4f3d)];
    for (let k = 0; k < NB; k++) {
      const e0 = k / NB * RIM / 0.85, e1 = (k + 1) / NB * RIM / 0.85;
      const A = ringPts(BOWL.out[0], BOWL.out[1], BOWL.out[2] + e0), Bq = ringPts(BOWL.out[0], BOWL.out[1], BOWL.out[2] + e1);
      const h0 = RIM - e0 * 0.85, h1 = Math.max(0.02, RIM - e1 * 0.85);
      for (let i = 0; i < A.length; i++) { const j = (i + 1) % A.length; quadUp(P(A[i], h0), P(Bq[i], h1), P(Bq[j], h1), P(A[j], h0), k === 0 ? snowy : bricks[(k + (i % 6 < 1 ? 1 : 0)) % 2]); }
    } }
  const mesh = new THREE.Mesh(acc.geo(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.receiveShadow = true; mesh.castShadow = true; g.add(mesh);
  // halo: blue band with MICHIGAN lettering around the rim
  const haloTex = canvasTex(1024, 64, (c, w, h) => { c.fillStyle = '#00274c'; c.fillRect(0, 0, w, h); c.fillStyle = '#ffcb05'; c.fillRect(0, 0, w, 5); c.fillRect(0, h - 5, w, 5); c.font = '700 40px Oswald, Impact, sans-serif'; c.textBaseline = 'middle'; for (let i = 0; i < 4; i++) { c.fillText('MICHIGAN', 40 + i * 256, h / 2 + 2); drawM(c, 210 + i * 256, h / 2, 40); } }, true);
  {
    const R = ringPts(BOWL.out[0] - 0.5, BOWL.out[1] - 0.5, BOWL.out[2] - 0.5); const pos = [], uv = []; let u = 0;
    for (let i = 0; i <= R.length; i++) { const p = R[i % R.length], q = R[(i + R.length - 1) % R.length]; if (i) u += Math.hypot(p[0] - q[0], p[1] - q[1]); pos.push(p[0], RIM, p[1], p[0], RIM + 2.6, p[1]); uv.push(u / 40, 0, u / 40, 1); }
    const idx = []; for (let i = 0; i < R.length; i++) { const a = 2 * i; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); hg.setIndex(idx); hg.computeVertexNormals();
    g.add(new THREE.Mesh(hg, new THREE.MeshLambertMaterial({ map: haloTex, side: THREE.FrontSide })));
    const hg2 = hg.clone(); const uv2 = hg2.attributes.uv; for (let i = 0; i < uv2.count; i++) uv2.setX(i, -uv2.getX(i));
    g.add(new THREE.Mesh(hg2, new THREE.MeshLambertMaterial({ map: haloTex, side: THREE.BackSide })));
  }
  // press box (west) and suites (east)
  const pbMat = [new THREE.MeshLambertMaterial({ color: 0x5f6b78 }), new THREE.MeshLambertMaterial({ color: 0x2d3a4a })];
  const pbTex = canvasTex(1024, 128, (c, w, h) => { c.fillStyle = '#25384d'; c.fillRect(0, 0, w, h); c.fillStyle = '#5d7690'; for (let x = 8; x < w; x += 22) c.fillRect(x, 20, 16, 40); c.fillStyle = '#00274c'; c.fillRect(0, 70, w, 58); c.fillStyle = '#ffcb05'; c.font = '700 46px Oswald, Impact, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillText('MICHIGAN', w / 2, 100); drawM(c, w / 2 - 170, 100, 50); drawM(c, w / 2 + 170, 100, 50); });
  for (const side of [-1, 1]) {
    const x = side * (BOWL.out[0] + BOWL.out[2] - 6);
    const box = new THREE.Mesh(new THREE.BoxGeometry(10, 16, 150), [pbMat[0], pbMat[0], new THREE.MeshLambertMaterial({ color: 0xeef2f6 }), pbMat[0], pbMat[0], pbMat[0]]);
    box.position.set(x, RIM + 8.5, 0); g.add(box);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(150, 14), new THREE.MeshLambertMaterial({ map: pbTex }));
    face.position.set(x - side * 5.05, RIM + 8.5, 0); face.rotation.y = -side * Math.PI / 2; g.add(face);
    const back = face.clone(); back.position.x = x + side * 5.05; back.rotation.y = side * Math.PI / 2; g.add(back);
    addSolid({ f: [ST.x + x - 5, ST.z - 75, ST.x + x + 5, ST.z - 75, ST.x + x + 5, ST.z + 75, ST.x + x - 5, ST.z + 75], top: RIM + 16.6, mh: RIM + 0.5, name: side < 0 ? 'Big House press box' : 'Big House suites', kind: 2 });
  }
  // field
  const fieldTex = canvasTex(512, 1152, drawField);
  fieldGrp = new THREE.Group(); g.add(fieldGrp);
  const field = new THREE.Mesh(new THREE.PlaneGeometry(48.8, 109.7), new THREE.MeshLambertMaterial({ map: fieldTex })); field.receiveShadow = true;
  field.rotation.x = -Math.PI / 2; field.position.y = 0.12; fieldGrp.add(field);
  // goal posts
  const gpMat = new THREE.MeshLambertMaterial({ color: MAIZE });
  for (const s of [-1, 1]) {
    const z = s * 55.2; const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 3.05), gpMat); post.position.set(0, 1.5, z); fieldGrp.add(post);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.18, 0.18), gpMat); bar.position.set(0, 3.05, z); fieldGrp.add(bar);
    for (const x of [-2.8, 2.8]) { const up = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 9), gpMat); up.position.set(x, 7.5, z); fieldGrp.add(up); }
  }
  // scoreboards at both ends
  boardTex = canvasTex(1024, 400, () => {});
  for (const s of [-1, 1]) {
    const z = s * (BOWL.out[1] + BOWL.out[2] - 4);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(42, 16.4), new THREE.MeshBasicMaterial({ map: boardTex, fog: true }));
    board.position.set(0, RIM + 15, z); board.rotation.y = s > 0 ? Math.PI : 0; g.add(board);
    const backing = new THREE.Mesh(new THREE.BoxGeometry(44, 18.4, 1.2), new THREE.MeshLambertMaterial({ color: 0x1b2633 })); backing.position.set(0, RIM + 15, z + s * 0.7); g.add(backing);
    for (const x of [-14, 14]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8, 1.4), new THREE.MeshLambertMaterial({ color: 0x3b4652 })); leg.position.set(x, RIM + 3, z + s * 0.7); g.add(leg); }
    const m = blockM(7, 0.6); m.position.set(0, RIM + 27, z + s * 0.4); m.rotation.y = s > 0 ? Math.PI : 0; g.add(m);
  }
  drawBoard();
  buildCrowd(g);
  buildRush(g);
  buildPlayers();
  landmarks['The Big House'] = { x: ST.x + 0, z: ST.z + 160 };
  landmarks['Big House 50-yard line'] = { x: ST.x - 27, z: ST.z };
}
function drawField(g, w, h) {
  const ppm = w / 48.8, yd = 0.9144 * ppm;
  g.fillStyle = '#3f7a3b'; g.fillRect(0, 0, w, h);
  const ez = 10 * yd, top = ez;
  for (let i = 0; i < 20; i++) { g.fillStyle = i % 2 ? '#3f7a3b' : '#47863f'; g.fillRect(0, top + i * 5 * yd, w, 5 * yd); }
  // end zones
  g.fillStyle = '#00274c'; g.fillRect(0, 0, w, ez); g.fillRect(0, h - ez, w, ez);
  g.save(); g.fillStyle = '#ffcb05'; g.font = `700 ${ez * 0.62}px Oswald, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.translate(w / 2, ez / 2); g.rotate(Math.PI); g.fillText('MICHIGAN', 0, 0); g.restore();
  g.save(); g.fillStyle = '#ffcb05'; g.font = `700 ${ez * 0.62}px Oswald, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('MICHIGAN', w / 2, h - ez / 2); g.restore();
  // lines
  g.fillStyle = '#f4f4f0';
  for (let i = 0; i <= 20; i++) { const y = top + i * 5 * yd; g.fillRect(0, y - 1.5, w, 3); }
  for (let i = 0; i <= 100; i++) { const y = top + i * yd; g.fillRect(w * 0.06, y - 1, 6, 2); g.fillRect(w * 0.94 - 6, y - 1, 6, 2); g.fillRect(w * 0.38, y - 1, 5, 2); g.fillRect(w * 0.62 - 5, y - 1, 5, 2); }
  g.font = `600 ${yd * 2}px Oswald, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 1; i < 10; i++) { const y = top + i * 10 * yd, n = String(i <= 5 ? i * 10 : (10 - i) * 10);
    g.save(); g.translate(w * 0.16, y); g.rotate(Math.PI / 2); g.fillText(n, 0, 0); g.restore();
    g.save(); g.translate(w * 0.84, y); g.rotate(-Math.PI / 2); g.fillText(n, 0, 0); g.restore(); }
  drawM(g, w / 2, h / 2, w * 0.36, '#ffcb05', '#00274c', 8);
  // snow along the sidelines
  const grd = g.createLinearGradient(0, 0, w * 0.1, 0); grd.addColorStop(0, 'rgba(255,255,255,.85)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, w * 0.1, h);
  const grd2 = g.createLinearGradient(w, 0, w * 0.9, 0); grd2.addColorStop(0, 'rgba(255,255,255,.85)'); grd2.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd2; g.fillRect(w * 0.9, 0, w * 0.1, h);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(255,255,255,${0.05 + Math.random() * 0.2})`; g.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 6, 2 + Math.random() * 4); }
}
function fmtClock(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function drawBoard() {
  if (!boardTex) return;
  const g = boardTex.userData.g, w = 1024, h = 400;
  g.fillStyle = '#0b0f14'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#00274c'; g.fillRect(0, 0, w, 64); g.fillStyle = '#ffcb05'; g.font = '700 40px Oswald, Impact, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillText('THE GAME', w / 2, 34); drawM(g, 70, 32, 70); drawM(g, w - 70, 32, 70);
  if (game.msg && game.msgT > 0 && Math.floor(performance.now() / 350) % 2) {
    g.fillStyle = '#ffcb05'; g.fillRect(0, 64, w, h - 64); g.fillStyle = '#00274c'; g.font = '700 110px Oswald, Impact, sans-serif'; g.fillText(game.msg, w / 2, 230);
    boardTex.needsUpdate = true; return;
  }
  const team = (x, name, score, bg, fg, has) => { g.fillStyle = bg; g.fillRect(x, 80, 340, 60); g.fillStyle = fg; g.font = '700 42px Oswald, Impact, sans-serif'; g.fillText(name, x + 170, 112); g.fillStyle = '#ffcb05'; g.font = '700 140px Oswald, Impact, sans-serif'; g.fillText(String(score), x + 170, 222); if (has && !game.final) { g.fillStyle = '#ffcb05'; g.beginPath(); g.ellipse(x + 170, 300, 16, 10, 0, 0, 7); g.fill(); } };
  team(30, 'MICHIGAN', game.m, '#00274c', '#ffcb05', game.poss === 'M');
  team(w - 370, 'OHIO STATE', game.o, '#bb0000', '#ffffff', game.poss === 'O');
  g.fillStyle = '#ff4d3a'; g.font = '700 96px Oswald, Impact, sans-serif'; g.fillText(game.final > 0 ? 'FINAL' : fmtClock(game.clock), w / 2, 140);
  g.fillStyle = '#e9eef3'; g.font = '600 34px Oswald, Impact, sans-serif';
  g.fillText(game.final > 0 ? 'GO BLUE' : '4TH QTR', w / 2, 212);
  if (!game.final && game.down) {
    const dn = ['', '1ST', '2ND', '3RD', '4TH'][game.down];
    const bo = game.ballOn === 50 ? '50' : game.ballOn < 50 ? 'MICH ' + game.ballOn : 'OSU ' + (100 - game.ballOn);
    const goal = game.poss === 'M' ? game.ballOn + game.toGo >= 100 : game.ballOn - game.toGo <= 0;
    g.font = '600 34px Oswald, Impact, sans-serif'; g.fillStyle = '#ffcb05'; g.fillText(`${dn} & ${goal ? 'GOAL' : game.toGo}  ·  ${bo}`, w / 2, 268);
  }
  g.fillStyle = '#131a22'; g.fillRect(0, 318, w, 62);
  g.fillStyle = '#ffffff'; g.font = '500 28px "Work Sans", sans-serif';
  let s = game.text || ''; while (g.measureText(s).width > w - 40 && s.length > 8) s = s.slice(0, -2); if (s !== game.text) s += '…';
  g.fillText(s, w / 2, 350);
  g.fillStyle = '#00274c'; g.fillRect(0, h - 20, w, 20);
  boardTex.needsUpdate = true;
}
let CROWD_G = null;
function buildCrowd(g) {
  const bodies = [], spacing = quality === 'high' ? 0.85 : 1.25;
  seed = 4242;
  const mCols = [0xffcb05, 0xffcb05, 0x00274c, 0x00274c, 0x0b3d6e, 0xf2f2f2, 0x2b2b2b, 0x8a8f96, 0xffd94a];
  for (let r = 1; r < BOWL.rows - 1; r++) {
    const s = S_FIELD + (S_TOP - S_FIELD) * (r + 0.5) / BOWL.rows; const R = ringAtS(s); const y = BOWL.front + r * BOWL.rise;
    for (let i = 0; i < R.length; i++) {
      const a = R[i], b = R[(i + 1) % R.length]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let d = rnd() * spacing; d < L; d += spacing) {
        if (rnd() < 0.08) continue;
        const x = lerp(a[0], b[0], d / L), z = lerp(a[1], b[1], d / L);
        const ang = Math.atan2(x, z);
        if ((Math.floor((ang + Math.PI) / (Math.PI * 2) * 36)) % 3 === 0 && Math.abs(((ang + Math.PI) / (Math.PI * 2) * 36) % 3) < 0.12) continue; // aisles
        const osu = ang > 2.25 && ang < 2.85 && r > 8; // visiting section, north-east corner
        const students = ang < -2.3 || ang > 2.95 ? false : (ang > 0.55 && ang < 1.25);
        let col = osu ? (rnd() < 0.7 ? SCARLET : OSU_GRAY) : students ? MAIZE : mCols[Math.floor(rnd() * mCols.length)];
        bodies.push([x, y, z, Math.atan2(-x, -z), col]);
      }
    }
  }
  // real little people: legs, coat torso with arms that go up when the crowd cheers, a head, and often a hat
  const merge = parts => { const P = [], N = [], A = []; for (const [geo, arm] of parts) { const gg = geo.index ? geo.toNonIndexed() : geo; const pp = gg.attributes.position, nn = gg.attributes.normal; for (let i = 0; i < pp.count; i++) { P.push(pp.getX(i), pp.getY(i), pp.getZ(i)); N.push(nn.getX(i), nn.getY(i), nn.getZ(i)); A.push(arm); } } const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); out.setAttribute('aArm', new THREE.Float32BufferAttribute(A, 1)); return out; };
  const box = (w, h, d, x, y, z) => { const g2 = new THREE.BoxGeometry(w, h, d); g2.translate(x, y, z); return g2; };
  const torsoG = merge([[box(0.44, 0.56, 0.27, 0, 0.78, 0), 0], [box(0.11, 0.5, 0.12, -0.28, 0.8, 0), -1], [box(0.11, 0.5, 0.12, 0.28, 0.8, 0), 1]]);
  const legG = merge([[box(0.36, 0.52, 0.22, 0, 0.26, 0), 0]]);
  const headG = (() => { const g2 = new THREE.SphereGeometry(0.125, 7, 5); g2.scale(1, 1.1, 1); g2.translate(0, 1.22, 0); return merge([[g2, 0]]); })();
  const hatG = (() => { const g2 = new THREE.SphereGeometry(0.135, 7, 3, 0, Math.PI * 2, 0, Math.PI * 0.5); g2.translate(0, 1.255, 0); return merge([[g2, 0]]); })();
  const mk = () => {
    const m = new THREE.MeshLambertMaterial();
    m.onBeforeCompile = sh => {
      sh.uniforms.uTime = { value: 0 }; sh.uniforms.uCheer = { value: 0 }; m.userData.sh = sh;
      sh.vertexShader = 'uniform float uTime; uniform float uCheer; attribute float aArm;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 ip = instanceMatrix[3];
        float th = atan(ip.x, ip.z);
        float rnd = fract(sin(dot(ip.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float wave = smoothstep(0.86, 1.0, cos(th - uTime * 0.9));
        float pump = max(0.0, sin(uTime * (4.0 + rnd * 3.0) + rnd * 20.0));
        float raise = clamp(wave + uCheer * (0.55 + 0.45 * pump) + step(0.93, rnd) * pump * 0.6, 0.0, 1.0);
        if (aArm != 0.0) { // swing the arm up around the shoulder
          vec2 piv = vec2(aArm * 0.28, 1.04); vec2 q = transformed.xy - piv; float an = -aArm * raise * 2.7;
          transformed.xy = piv + vec2(q.x * cos(an) - q.y * sin(an), q.x * sin(an) + q.y * cos(an));
        }
        float jig = max(0.0, sin(uTime * (5.0 + rnd * 3.0) + ip.z * 3.1)) * 0.08 * (0.25 + uCheer);
        transformed.y += wave * 0.35 + jig + uCheer * 0.18 * pump;`);
    };
    return m;
  };
  CROWD_G = { torsoG, legG, headG, hatG };
  const tm = mk(), lm = mk(), hm = mk(), cm = mk(); crowdMats = [tm, lm, hm, cm];
  const n = bodies.length;
  const T = new THREE.InstancedMesh(torsoG, tm, n), Lg = new THREE.InstancedMesh(legG, lm, n), Hd = new THREE.InstancedMesh(headG, hm, n), Ht = new THREE.InstancedMesh(hatG, cm, n);
  const m4 = new THREE.Matrix4(), z0 = new THREE.Matrix4().makeScale(0, 0, 0), c = new THREE.Color();
  const skins = [0xf1c9a5, 0xd8a47f, 0xa86f4c, 0x6e4630, 0xe8b996, 0x4a2f22], pants = [0x26324a, 0x1e1e22, 0x3c5a80, 0x4a4a4f], hats = [0xffcb05, 0x00274c, 0xffcb05, 0x2b2b2b, 0xffffff];
  bodies.forEach((b, i) => {
    const sc = 0.92 + hash(i * 3) * 0.16; m4.makeRotationY(b[3]); m4.scale(new THREE.Vector3(sc, sc, sc)); m4.setPosition(b[0], b[1], b[2]);
    T.setMatrixAt(i, m4); Lg.setMatrixAt(i, m4); Hd.setMatrixAt(i, m4);
    const osu = b[4] === SCARLET || b[4] === OSU_GRAY, hasHat = hash(i * 7) < 0.6;
    Ht.setMatrixAt(i, hasHat ? m4 : z0);
    T.setColorAt(i, c.setHex(b[4])); Lg.setColorAt(i, c.setHex(pants[i % 4])); Hd.setColorAt(i, c.setHex(skins[Math.floor(hash(i * 5) * 6)]));
    Ht.setColorAt(i, c.setHex(osu ? (hash(i) < 0.6 ? SCARLET : OSU_GRAY) : hats[Math.floor(hash(i * 11) * hats.length)]));
  });
  for (const im of [T, Lg, Hd, Ht]) { im.computeBoundingSphere(); im.castShadow = false; im.receiveShadow = false; g.add(im); }
  console.log('crowd', n);
  return bodies.length;
}
// ---- characters
function makePerson(o) {
  // o: {coat, pants, skin, hair, hairStyle, hat, scarf, build, helmet, number}
  const grp = new THREE.Group(); const L = c => new THREE.MeshLambertMaterial({ color: c });
  const fb = !!o.helmet; // football player: pads, capsule limbs, facemask
  const wide = o.build === 'slim' ? 0.9 : fb ? 1.08 : 1;
  const body = new THREE.Group(); grp.add(body);
  const legs = [], arms = [], knees = [], elbows = [], feet = [];
  const limb = (r, len, col) => { const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len - 2 * r, 4, 10), L(col)); m.position.y = -len / 2; return m; };
  for (const s of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(s * 0.11 * wide, 0.9, 0); body.add(hip);
    hip.add(limb(fb ? 0.1 : 0.085, 0.5, o.pants));
    const knee = new THREE.Group(); knee.position.y = -0.44; hip.add(knee);
    knee.add(limb(fb ? 0.075 : 0.075, 0.42, fb ? (o.sock || o.pants) : o.pants));
    const shoe = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.16, 3, 8), L(fb ? 0x111111 : 0x2a2522)); shoe.rotation.x = Math.PI / 2; shoe.scale.set(1.15, 1, 0.75); shoe.position.set(0, -0.42, 0.05); knee.add(shoe); feet.push(shoe);
    legs.push(hip); knees.push(knee);
    const sh = new THREE.Group(); sh.position.set(s * 0.27 * wide * (fb ? 1.12 : 1), 1.46, 0); body.add(sh);
    sh.add(limb(fb ? 0.075 : 0.07, 0.34, o.coat));
    const el = new THREE.Group(); el.position.y = -0.29; sh.add(el);
    el.add(limb(fb ? 0.06 : 0.06, 0.28, fb ? o.skin : o.coat));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), L(fb ? (o.glove || 0xffffff) : (o.mitten || MAIZE))); hand.scale.set(1, 1.25, 0.8); hand.position.y = -0.32; el.add(hand);
    arms.push(sh); elbows.push(el);
  }
  if (fb) {
    const pel = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.12, 3, 10), L(o.pants)); pel.rotation.z = Math.PI / 2; pel.scale.set(0.9, 1.08, 0.75); pel.position.y = 0.93; body.add(pel);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.3 * wide, 0.21, 0.6, 10), L(o.coat)); torso.scale.z = 0.62; torso.position.y = 1.2; body.add(torso);
    const pads = new THREE.Mesh(new THREE.SphereGeometry(0.36 * wide, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), L(o.coat)); pads.scale.set(1, 0.42, 0.62); pads.position.y = 1.43; body.add(pads);
    if (o.stripe) for (const s of [-1, 1]) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.42, 0.025), L(o.stripe)); st.position.set(s * 0.115 * wide + s * 0.09, 0.72, 0); body.add(st); }
  } else { // puffy winter coat
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.2 * wide, 0.36, 6, 14), L(o.coat)); torso.scale.set(1.12, 1, 0.72); torso.position.y = 1.2; body.add(torso);
    const hem = new THREE.Mesh(new THREE.CylinderGeometry(0.21 * wide, 0.23 * wide, 0.16, 14), L(o.coat)); hem.scale.z = 0.75; hem.position.y = 0.93; body.add(hem);
    const zip = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.5, 0.01), L(0x1a1a1a)); zip.position.set(0, 1.18, 0.155); body.add(zip);
    const pel = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.12, 3, 10), L(o.pants)); pel.rotation.z = Math.PI / 2; pel.scale.set(0.9, 1.05, 0.75); pel.position.y = 0.9; body.add(pel);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.1, 10), L(o.skin)); neck.position.y = 1.5; body.add(neck);
  }
  if (o.number != null) {
    const t = canvasTex(64, 64, g => { g.fillStyle = o.numColor; g.font = '700 46px Oswald, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(o.number), 32, 34); });
    for (const z of [0.2, -0.2]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.32), new THREE.MeshBasicMaterial({ map: t, transparent: true })); p.position.set(0, 1.2, z); if (z < 0) p.rotation.y = Math.PI; body.add(p); }
  }
  const head = new THREE.Group(); head.position.y = 1.53; body.add(head);
  if (fb) {
    const hm = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), new THREE.MeshPhongMaterial({ color: o.helmet, shininess: 70 })); hm.position.y = 0.17; hm.scale.set(1, 1.02, 1.15); head.add(hm);
    if (o.wings) { const w = new THREE.Mesh(new THREE.SphereGeometry(0.172, 14, 10, -0.55, 1.1, 0, 1.35), L(o.wings)); w.position.y = 0.17; w.scale.set(1, 1.02, 1.15); head.add(w); }
    if (o.stripe) { const st = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.016, 4, 18, Math.PI), L(o.stripe)); st.rotation.y = Math.PI / 2; st.position.y = 0.17; st.scale.set(1.15, 1.02, 1); head.add(st); }
    const fm = L(0x9a9fa6);
    for (const y of [0.06, 0.12]) { const bar = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.011, 4, 14, Math.PI), fm); bar.rotation.x = Math.PI / 2; bar.position.set(0, y, 0.04); bar.scale.set(1, 1.2, 1); head.add(bar); }
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.05), L(o.skin)); face.position.set(0, 0.13, 0.15); head.add(face);
  } else {
    // rounded head with a simple face
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.125, 18, 14), L(o.skin)); skull.scale.set(1, 1.12, 1.02); skull.position.y = 0.16; head.add(skull);
    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), L(o.skin)); jaw.scale.set(1, 0.8, 1); jaw.position.set(0, 0.09, 0.02); head.add(jaw);
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.017, 8, 6), L(0x1d1d1d)); e.position.set(s * 0.045, 0.18, 0.115); head.add(e);
      const w = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 6), L(0xf5f5f2)); w.scale.z = 0.5; w.position.set(s * 0.045, 0.18, 0.108); head.add(w);
      const br = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.011, 0.01), L(o.hair)); br.position.set(s * 0.047, 0.218, 0.118); br.rotation.z = -s * 0.12; head.add(br);
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), L(o.skin)); ear.scale.set(0.5, 1, 0.8); ear.position.set(s * 0.125, 0.16, 0); head.add(ear);
    }
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), L(new THREE.Color(o.skin).multiplyScalar(0.92).getHex())); nose.scale.set(0.9, 1.1, 1.2); nose.position.set(0, 0.15, 0.127); head.add(nose);
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.008, 0.01), L(0x7a3b33)); mouth.position.set(0, 0.105, 0.118); head.add(mouth);
    const hs = o.hairStyle;
    if (hs !== 'buzz') {
      const t = new THREE.Mesh(new THREE.SphereGeometry(0.133, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.36), L(o.hair)); t.scale.set(1, 1.1, 1.05); t.position.set(0, 0.165, -0.008); head.add(t);
      const b = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, hs === 'long' ? 0.24 : 0.04, 4, 10), L(o.hair)); b.scale.set(1.12, 1, 0.55); b.position.set(0, hs === 'long' ? 0.08 : 0.17, -0.075); head.add(b);
    } else { const t = new THREE.Mesh(new THREE.SphereGeometry(0.128, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.45), L(o.hair)); t.scale.set(1, 1.1, 1.03); t.position.y = 0.162; head.add(t); }
    if (o.hat && o.hat !== 'none') { // knit beanie with cuff and pom-pom
      const col = o.hat === 'maize' ? MAIZE : NAVY, band = o.hat === 'maize' ? NAVY : MAIZE;
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), L(col)); cap.scale.set(1, 1.15, 1.05); cap.position.y = 0.245; head.add(cap);
      const bd = new THREE.Mesh(new THREE.CylinderGeometry(0.142, 0.142, 0.06, 18), L(band)); bd.scale.z = 1.05; bd.position.y = 0.255; head.add(bd);
      const pom = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), L(band)); pom.position.y = 0.42; head.add(pom);
    }
  }
  if (o.scarf) {
    const s1 = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.045, 8, 16), L(NAVY)); s1.rotation.x = Math.PI / 2; s1.scale.set(1.15, 1, 1); s1.position.y = 1.49; body.add(s1);
    const s2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.04, 0.24, 3, 8), L(MAIZE)); s2.scale.z = 0.5; s2.position.set(0.08, 1.33, 0.15); s2.rotation.z = 0.08; body.add(s2);
  }
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 16), new THREE.MeshBasicMaterial({ color: 0x334455, transparent: true, opacity: 0.22, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.02; grp.add(shadow);
  if (SHADOWS) { grp.traverse(o => { if (o.isMesh && o !== shadow) o.castShadow = true; }); shadow.visible = false; }
  grp.userData = { legs, arms, knees, elbows, feet, body, head, phase: 0, shadow, cur: null, baseY: 0 };
  return grp;
}
// Pose targets: hips (hl,hr), knees (kl,kr), shoulders x (al,ar) and z spread (sl,sr), elbows (el,er), body lean (lean), body drop (dy), body roll (roll)
function poseFor(u, speed, dt, mode, k) {
  const P = { hl: 0, hr: 0, kl: 0, kr: 0, al: 0, ar: 0, sl: 0, sr: 0, el: -0.15, er: -0.15, lean: 0, dy: 0, roll: 0, pitch: 0 };
  if (mode === 'golf' || mode === 'putt') { const putt = mode === 'putt', amp = putt ? 0.32 : 1.95;
    let lean = putt ? 0.8 : 0.62; const ft = !putt && k > 0.55 ? Math.min(1, (k - 0.55) / 0.45) : 0; lean -= ft * 0.42;
    const th = 0.22 * (1 - ft * 0.5), sh = 0.05; // thigh tilt (knees ahead of hips) and shin tilt, both from vertical
    P.lean = lean; P.hl = P.hr = -lean - th; P.kl = P.kr = th - sh; if (ft) { P.kr = th - sh + ft * 0.7; P.hr = -lean - th - ft * 0.15; }
    P.bz = -(0.9 * Math.sin(lean) + 0.44 * Math.sin(th) + 0.42 * Math.sin(sh));
    P.al = P.ar = -lean - (putt ? 0.12 : 0.2); P.el = P.er = -0.08; P.sl = -0.22 + k * amp; P.sr = 0.22 + k * amp;
    return P; }
  const ph = u.phase;
  if (mode === 'bike') { P.hl = -1.1 + Math.sin(ph) * 0.5; P.hr = -1.1 - Math.sin(ph) * 0.5; P.kl = 1.3 - Math.sin(ph) * 0.5; P.kr = 1.3 + Math.sin(ph) * 0.5; P.al = P.ar = -1.0; P.el = P.er = -0.3; P.lean = 0.25; return P; }
  if (mode === 'climb') { const s = Math.sin(ph * 1.6); P.hl = -0.6 + s * 0.5; P.hr = -0.6 - s * 0.5; P.kl = 0.9; P.kr = 0.9; P.al = -2.6 + s * 0.5; P.ar = -2.6 - s * 0.5; return P; }
  if (mode === 'air') { P.hl = -0.7; P.hr = 0.3; P.kl = 1.0; P.kr = 0.4; P.al = -0.8; P.ar = 0.5; P.el = P.er = -0.6; return P; }
  if (mode === 'stance3') { P.hl = -1.25; P.hr = -0.95; P.kl = 1.9; P.kr = 1.55; P.lean = 1.0; P.dy = -0.5; P.ar = -1.0; P.er = 0; P.al = -0.15; P.el = -0.9; return P; }
  if (mode === 'stance2') { P.hl = P.hr = -0.75; P.kl = P.kr = 1.15; P.lean = 0.45; P.dy = -0.24; P.al = P.ar = -0.35; P.el = P.er = -0.6; P.sl = 0.15; P.sr = -0.15; return P; }
  if (mode === 'block') { const s = Math.sin(ph * 1.4) * 0.25; P.hl = -0.9 + s; P.hr = -0.9 - s; P.kl = P.kr = 1.2; P.lean = 0.55; P.dy = -0.22; P.al = P.ar = -1.35; P.el = P.er = -0.5; P.sl = 0.25; P.sr = -0.25; return P; }
  if (mode === 'down') { P.hl = P.hr = 0.1; P.kl = 0.2; P.kr = 0.5; P.al = -2.8; P.ar = -2.5; P.pitch = 1.48; P.dy = -0.05; return P; }
  if (mode === 'sit') { P.hl = P.hr = -1.5; P.kl = P.kr = 1.45; P.al = P.ar = -1.0; P.el = P.er = -0.45; P.sl = -0.12; P.sr = 0.12; return P; }
  if (mode === 'sled') { P.hl = P.hr = -1.45; P.kl = P.kr = 0.25; P.dy = -0.6; P.al = P.ar = -0.7; P.el = P.er = -0.5; P.lean = -0.1; return P; }
  if (mode === 'kneel') { P.hl = -1.5; P.hr = 0.05; P.kl = 1.6; P.kr = 1.6; P.dy = -0.48; P.al = -0.4; P.ar = -0.4; P.el = P.er = -1.2; return P; }
  if (mode === 'throw') { // k: 0 = wind up, 1 = release
    P.hl = -0.4; P.hr = 0.2; P.kl = 0.4; P.kr = 0.3; P.lean = lerp(-0.12, 0.25, k); P.roll = 0;
    P.ar = lerp(-2.6, -0.8, k); P.er = lerp(-1.6, -0.2, k); P.sr = lerp(-0.4, 0, k); P.al = lerp(-1.2, 0.2, k); P.el = -0.6; return P; }
  if (mode === 'kick') { P.hr = lerp(0.6, -1.5, k); P.kr = lerp(1.1, 0.1, k); P.hl = 0.1; P.al = 0.4; P.ar = -0.9; P.sl = 0.5; P.sr = -0.4; P.lean = -0.15; return P; }
  if (mode === 'celebrate') { const j = Math.abs(Math.sin(ph * 1.2)); P.al = P.ar = -2.9; P.sl = 0.35; P.sr = -0.35; P.el = P.er = -0.2 * j; P.dy = j * 0.35; P.hl = P.hr = -0.3 * (1 - j); P.kl = P.kr = 0.6 * (1 - j); return P; }
  if (mode === 'highfive') { P.ar = -2.7; P.er = -0.2; P.sr = -0.2; P.al = 0.1; P.hl = -0.2; P.kl = 0.3; P.lean = 0.1; return P; }
  if (mode === 'sad') { const s = Math.sin(ph) * Math.min(1, speed / 3) * 0.5; P.hl = s; P.hr = -s; P.kl = 0.2 + Math.max(0, -s); P.kr = 0.2 + Math.max(0, s); P.al = P.ar = 0.05; P.lean = 0.15; P.pitch = 0; P.head = 0.5; return P; }
  // walk / run (carry tucks the ball under the right arm)
  const sw = Math.min(1, speed / 4) * (speed > 5 ? 0.95 : 0.7);
  const s = Math.sin(ph) * sw, c = Math.cos(ph);
  P.hl = -s; P.hr = s;
  P.kl = 0.1 + Math.max(0, Math.sin(ph + 1.2)) * sw * (speed > 5 ? 1.7 : 1.0);
  P.kr = 0.1 + Math.max(0, Math.sin(ph + 1.2 + Math.PI)) * sw * (speed > 5 ? 1.7 : 1.0);
  P.al = s * 0.9; P.ar = -s * 0.9; P.el = P.er = -0.25 - sw * (speed > 5 ? 1.1 : 0.4);
  P.lean = speed > 5 ? 0.22 : speed > 2 ? 0.08 : 0; P.dy = Math.abs(c) * 0.05 * sw - (speed > 5 ? 0.06 : 0);
  if (mode === 'carry') { P.ar = -0.55; P.er = -1.7; P.sr = 0.12; }
  return P;
}
const _fv = new THREE.Vector3();
function animatePerson(p, speed, dt, mode, k) {
  const u = p.userData; u.phase += dt * (mode === 'bike' ? 7 : mode === 'celebrate' ? 6 : 2.2 + Math.min(speed, 9) * 1.45);
  const P = poseFor(u, speed, dt, mode, k || 0);
  const f = u.cur ? 1 - Math.exp(-dt * (mode === 'throw' || mode === 'kick' || mode === 'golf' || mode === 'putt' ? 32 : 14)) : 1; u.cur = true;
  const R = (o, ax, v) => { o.rotation[ax] += (v - o.rotation[ax]) * f; };
  R(u.legs[0], 'x', P.hl); R(u.legs[1], 'x', P.hr); R(u.knees[0], 'x', P.kl); R(u.knees[1], 'x', P.kr);
  R(u.arms[0], 'x', P.al); R(u.arms[1], 'x', P.ar); R(u.arms[0], 'z', P.sl); R(u.arms[1], 'z', P.sr);
  R(u.elbows[0], 'x', P.el); R(u.elbows[1], 'x', P.er);
  R(u.body, 'x', P.lean + P.pitch); R(u.body, 'z', P.roll); R(u.head, 'x', P.head || 0);
  u.baseY += (P.dy - u.baseY) * f; u.body.position.y = u.baseY;
  // keep the feet on the ground whatever the pose (no sinking into the turf)
  if (u.feet && !u.noIK && mode !== 'down' && mode !== 'sled' && mode !== 'bike' && mode !== 'climb' && mode !== 'air') {
    p.updateMatrixWorld(true); const gy = p.getWorldPosition(_fv).y; let lo = 1e9;
    for (const ft of u.feet) lo = Math.min(lo, ft.getWorldPosition(_fv).y - 0.045 - gy);
    const corr = mode === 'celebrate' ? Math.max(0, -lo) : -lo;
    if (Math.abs(corr) < 0.8) u.body.position.y = u.baseY + corr;
  }
  // a pitched-forward body lies on the ground: shift it so it doesn't sink
  u.body.position.z += ((P.pitch ? -0.9 : P.bz || 0) - u.body.position.z) * f;
  u.body.rotation.y += ((mode === 'golf' ? (k || 0) * 0.6 : 0) - u.body.rotation.y) * f;
}
function makeBike() {
  const g = new THREE.Group(); const L = c => new THREE.MeshLambertMaterial({ color: c });
  const wheelG = new THREE.TorusGeometry(0.34, 0.04, 6, 18);
  const w1 = new THREE.Mesh(wheelG, L(0x1a1a1a)), w2 = w1.clone(); w1.rotation.y = w2.rotation.y = Math.PI / 2; w1.position.set(0, 0.36, 0.55); w2.position.set(0, 0.36, -0.55); g.add(w1, w2);
  const bar = (len, x, y, z, rx, col = MAIZE) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, len, 6), L(col)); m.position.set(x, y, z); m.rotation.x = rx; g.add(m); return m; };
  bar(0.95, 0, 0.66, 0.06, Math.PI / 2 - 0.15); bar(0.62, 0, 0.55, -0.32, 0.6); bar(0.6, 0, 0.6, 0.45, -0.35); bar(0.55, 0, 0.47, -0.08, -0.4, NAVY);
  const hb = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.04, 0.04), L(0x222222)); hb.position.set(0, 0.98, 0.5); g.add(hb);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.26), L(0x222222)); seat.position.set(0, 0.92, -0.25); g.add(seat);
  g.userData = { wheels: [w1, w2] };
  return g;
}
// ---- The real 4th quarter: Ohio State at Michigan, Nov 25 2023 (Michigan 30, Ohio State 24).
// Play text follows ESPN's play-by-play; clocks inside a drive are spread between ESPN's drive times.
// y = ball spot in yards from Michigan's own goal line (MICH 25 = 25, OSU 25 = 75).
const Q4 = [
  { c: '15:00', o: 'M', dn: 1, ds: 10, y: 46, t: 'pass', ye: 80, tg: 10, txt: 'Donovan Edwards pass complete to Colston Loveland for 34 yds to the OSU 20' },
  { c: '14:21', o: 'M', dn: 1, ds: 10, y: 80, t: 'run', ye: 82, txt: 'Blake Corum run for 2 yds to the OSU 18' },
  { c: '13:40', o: 'M', dn: 2, ds: 8, y: 82, t: 'run', ye: 85, txt: 'Donovan Edwards run for 3 yds to the OSU 15' },
  { c: '12:58', o: 'M', dn: 3, ds: 5, y: 85, t: 'pass', ye: 80, tg: 9, txt: 'J.J. McCarthy pass to Semaj Morgan for a loss of 5 yds to the OSU 20' },
  { c: '12:02', o: 'M', dn: 4, ds: 10, y: 80, t: 'fg', txt: 'James Turner 38 yd field goal is GOOD', sm: 27, ce: '11:57', big: 'FIELD GOAL', cheer: 3 },
  { c: '11:57', o: 'M', t: 'ko', y: 35, land: 92, ye: 65, txt: 'Tommy Doman kickoff for 57 yds, returned to the OSU 35' },
  { c: '11:51', o: 'O', dn: 1, ds: 10, y: 65, t: 'run', ye: 60, txt: 'TreVeyon Henderson run for 5 yds to the OSU 40' },
  { c: '11:15', o: 'O', dn: 2, ds: 5, y: 60, t: 'run', ye: 53, txt: 'TreVeyon Henderson run for 7 yds to the OSU 47, 1st down' },
  { c: '10:38', o: 'O', dn: 1, ds: 10, y: 53, t: 'pass', ye: 25, tg: 9, txt: 'Kyle McCord pass complete to Julian Fleming for 28 yds to the MICH 25' },
  { c: '10:04', o: 'O', dn: 1, ds: 10, y: 25, t: 'inc', tg: 7, txt: 'Kyle McCord pass incomplete', cheer: 1 },
  { c: '9:58', o: 'O', dn: 2, ds: 10, y: 25, t: 'run', ye: 23, txt: 'TreVeyon Henderson run for 2 yds to the MICH 23' },
  { c: '9:21', o: 'O', dn: 3, ds: 8, y: 23, t: 'run', ye: 14, txt: 'Xavier Johnson run for 9 yds to the MICH 14, 1st down' },
  { c: '8:46', o: 'O', dn: 1, ds: 10, y: 14, t: 'run', ye: 14, txt: 'TreVeyon Henderson run for no gain', cheer: 1 },
  { c: '8:11', o: 'O', dn: 2, ds: 10, y: 14, t: 'pass', ye: 0, tg: 7, txt: 'Kyle McCord pass to Marvin Harrison Jr. for a 14 yd TOUCHDOWN', so: 23, ce: '8:05', big: 'OSU TD' },
  { c: '8:05', o: 'O', t: 'xp', y: 3, txt: 'Jayden Fielding extra point is good', so: 24 },
  { c: '8:05', o: 'O', t: 'ko', y: 65, land: -4, ye: 25, tb: true, txt: 'Jayden Fielding kickoff for 65 yds, touchback' },
  { c: '8:05', o: 'M', dn: 1, ds: 10, y: 25, t: 'pass', ye: 31, tg: 8, txt: 'J.J. McCarthy pass complete to Cornelius Johnson for 6 yds' },
  { c: '7:24', o: 'M', dn: 2, ds: 4, y: 31, t: 'run', ye: 33, txt: 'Blake Corum run for 2 yds to the MICH 33' },
  { c: '6:44', o: 'M', dn: 3, ds: 2, y: 33, t: 'pass', ye: 36, tg: 8, txt: 'J.J. McCarthy pass to Cornelius Johnson for 3 yds, 1st down', cheer: 1.5 },
  { c: '5:59', o: 'M', dn: 1, ds: 10, y: 36, t: 'run', ye: 42, txt: 'Blake Corum run for 6 yds to the MICH 42' },
  { c: '5:17', o: 'M', dn: 2, ds: 4, y: 42, t: 'run', ye: 48, txt: 'Donovan Edwards run for 6 yds to the MICH 48, 1st down', cheer: 1.5 },
  { c: '4:34', o: 'M', dn: 1, ds: 10, y: 48, t: 'run', ye: 52, txt: 'Blake Corum run for 4 yds to the OSU 48' },
  { c: '3:51', o: 'M', dn: 2, ds: 6, y: 52, t: 'pass', ye: 57, tg: 8, txt: 'J.J. McCarthy pass complete to Cornelius Johnson for 5 yds' },
  { c: '3:06', o: 'M', dn: 3, ds: 1, y: 57, t: 'run', ye: 61, txt: 'Blake Corum run for 4 yds to the OSU 39, 1st down', ce: '2:07', cheer: 2 },
  { c: '2:07', o: 'M', t: 'to', y: 61, dn: 1, ds: 10, txt: 'Timeout, Ohio State', big: 'TIMEOUT OSU' },
  { c: '2:07', o: 'M', dn: 1, ds: 10, y: 61, t: 'run', ye: 75, txt: 'Blake Corum run for 14 yds to the OSU 25, 1st down', cheer: 2.5 },
  { c: '2:05', o: 'M', dn: 1, ds: 10, y: 75, t: 'run', ye: 77, txt: 'Blake Corum run for 2 yds to the OSU 23', ce: '2:03' },
  { c: '2:03', o: 'M', t: 'to', y: 77, dn: 2, ds: 8, txt: 'Timeout, Ohio State', big: 'TIMEOUT OSU' },
  { c: '2:03', o: 'M', dn: 2, ds: 8, y: 77, t: 'run', ye: 79, txt: 'Blake Corum run for 2 yds to the OSU 21', ce: '1:10' },
  { c: '1:10', o: 'M', t: 'to', y: 79, dn: 3, ds: 6, txt: 'Timeout, Michigan', big: 'TIMEOUT MICH' },
  { c: '1:10', o: 'M', dn: 3, ds: 6, y: 79, t: 'run', ye: 81, txt: 'Blake Corum run for 2 yds to the OSU 19' },
  { c: '1:05', o: 'M', dn: 4, ds: 4, y: 81, t: 'fg', txt: 'James Turner 37 yd field goal is GOOD', sm: 30, big: 'FIELD GOAL', cheer: 4 },
  { c: '1:05', o: 'M', t: 'ko', y: 35, land: 96, ye: 81, txt: 'Tommy Doman kickoff for 61 yds, returned to the OSU 19', ce: '1:00' },
  { c: '1:00', o: 'O', dn: 1, ds: 10, y: 81, t: 'inc', tg: 8, txt: 'Kyle McCord pass incomplete', cheer: 1.5 },
  { c: '0:55', o: 'O', dn: 2, ds: 10, y: 81, t: 'pass', ye: 59, tg: 7, txt: 'Kyle McCord pass complete to Marvin Harrison Jr. for 22 yds to the OSU 41' },
  { c: '0:45', o: 'O', dn: 1, ds: 10, y: 59, t: 'pass', ye: 38, tg: 9, txt: 'McCord to Julian Fleming for 21 yds. Fleming fumbles, recovered by OSU Emeka Egbuka', ce: '0:31' },
  { c: '0:31', o: 'O', t: 'pen', y: 38, ye: 22, dn: 1, ds: 10, txt: 'Flag: unsportsmanlike conduct on Michigan (Jaylen Harrell), 15 yds', big: 'FLAG', ce: '0:25' },
  { c: '0:25', o: 'O', dn: 1, ds: 10, y: 22, t: 'int', land: 7, ye: 11, tg: 7, txt: 'Kyle McCord pass INTERCEPTED by Rod Moore!', big: 'INTERCEPTION', cheer: 8, ce: '0:20' },
  { c: '0:20', o: 'M', dn: 1, ds: 10, y: 11, t: 'kneel', ye: 9, txt: 'J.J. McCarthy takes a knee. Michigan wins The Game.', ce: '0:00', cheer: 6 },
];
const DUR = { run: 18, pass: 20, inc: 17, fg: 18, xp: 14, ko: 20, to: 9, pen: 11, int: 24, kneel: 15 };
const PRE = 5.6;
const OFF_SLOTS = [[-4.2, 1], [-2.1, 1], [0, 1], [2.1, 1], [4.2, 1], [0, 4.6], [1.6, 6.3], [-18, 1], [17, 1], [10, 1.8], [6.4, 1.2]];
const DEF_SLOTS = [[-3.1, -1.2], [-1, -1.2], [1, -1.2], [3.1, -1.2], [-5.5, -5], [0, -5.5], [5.5, -5], [-18, -6], [17, -6], [-8, -13], [8, -13]];
const FG_SLOTS = [[-4.2, 1], [-2.1, 1], [0, 1], [2.1, 1], [4.2, 1], [0, 6.4], [-1.6, 8.6], [-6.2, 1.3], [6.2, 1.3], [-7.4, 1.6], [7.4, 1.6]];
const KICK_SLOTS = [[-22, 0.5], [-17, 0.5], [-12, 0.5], [-7, 0.5], [-2.5, 0.5], [2.5, 0.5], [0, 6], [7, 0.5], [12, 0.5], [17, 0.5], [22, 0.5]];
const RECV_SLOTS = [[-15, -12], [-6, -12], [6, -12], [15, -12], [-10, -24], [0, -24], [10, -24], [-14, -34], [14, -34], [-5, -44], [0, -50]];
const MNUMS = [77, 65, 50, 72, 70, 9, 2, 1, 6, 80, 18], ONUMS = [74, 79, 70, 73, 58, 6, 32, 18, 2, 4, 8];
const M_DEF_ORDER = [0, 1, 2, 3, 4, 9, 6, 7, 8, 5, 10]; // Michigan's #9 plays deep safety on defense (Rod Moore)
const game = { q: 4, clock: 900, m: 24, o: 17, ballOn: 46, down: 1, toGo: 10, poss: 'M', msg: '', msgT: 0, final: 0, text: 'Start of the 4th quarter. Michigan 24, Ohio State 17.', i: 0, rush: 0 };
const parseClock = s => { const [m, x] = s.split(':').map(Number); return m * 60 + x; };
const yardZ = y => 45.72 - y * 0.9144;
const dirOf = team => team === 'M' ? -1 : 1;
let play = null;
function buildPlayers() {
  MNUMS.forEach((n, i) => { const m = makePerson({ coat: NAVY, pants: MAIZE, sock: NAVY, skin: [0x8d5a3b, 0x6e4630, 0xc68a62, 0x5a3a28][i % 4], helmet: NAVY, wings: MAIZE, stripe: NAVY, glove: i % 2 ? MAIZE : NAVY, number: n, numColor: '#ffcb05' }); m.userData.noIK = true; players.push({ mesh: m, team: 'M', i, pos: new THREE.Vector2(0, 0), home: new THREE.Vector2() }); fieldGrp.add(m); });
  ONUMS.forEach((n, i) => { const m = makePerson({ coat: 0xffffff, pants: 0xb8c0c6, sock: 0xffffff, skin: [0x6e4630, 0x8d5a3b, 0xc68a62, 0x5a3a28][i % 4], helmet: 0xb8c0c6, stripe: SCARLET, glove: SCARLET, number: n, numColor: '#bb0000' }); m.userData.noIK = true; players.push({ mesh: m, team: 'O', i, pos: new THREE.Vector2(0, 0), home: new THREE.Vector2() }); fieldGrp.add(m); });
  for (let i = 0; i < 3; i++) { const r = makePerson({ coat: 0xdddddd, pants: 0x111111, skin: 0xd8a47f, mitten: 0x111111, hair: 0x222222, hairStyle: 'short', hat: 'none' }); const stripes = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.6, 0.28), new THREE.MeshLambertMaterial({ map: canvasTex(16, 16, g => { for (let x = 0; x < 16; x += 4) { g.fillStyle = '#111'; g.fillRect(x, 0, 2, 16); g.fillStyle = '#fff'; g.fillRect(x + 2, 0, 2, 16); } }) })); stripes.position.y = 1.21; r.userData.body.add(stripes); players.push({ mesh: r, team: 'R', i, pos: new THREE.Vector2(), home: new THREE.Vector2() }); fieldGrp.add(r); }
  ball = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshLambertMaterial({ color: 0x7a3e1d })); ball.scale.set(1, 1, 1.7); fieldGrp.add(ball);
  flag = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.05, 0.25), new THREE.MeshBasicMaterial({ color: 0xffd400 })); flag.visible = false; fieldGrp.add(flag);
  // the two teams on their sidelines: little people (jersey, pants, head, helmet), instanced
  if (CROWD_G) for (const s of [-1, 1]) {
    const parts = [[CROWD_G.torsoG, s < 0 ? NAVY : 0xffffff], [CROWD_G.legG, s < 0 ? MAIZE : 0xb8c0c6], [CROWD_G.headG, null], [CROWD_G.hatG, s < 0 ? NAVY : 0xb8c0c6]];
    const m4 = new THREE.Matrix4(), c = new THREE.Color(), sk = [0x8d5a3b, 0x6e4630, 0xc68a62, 0x5a3a28, 0xd8a47f];
    for (const [geo, col] of parts) {
      const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), 40);
      for (let i = 0; i < 40; i++) { m4.makeRotationY((s < 0 ? Math.PI / 2 : -Math.PI / 2) + (hash(i + 3) - 0.5) * 0.8); m4.scale(new THREE.Vector3(1.15, 1.15, 1.15)); m4.setPosition(s * (27.5 + hash(i) * 2.5), 0, -22 + i * 1.1 + hash(i + 9) * 0.6); im.setMatrixAt(i, m4); im.setColorAt(i, c.setHex(col === null ? sk[i % 5] : col)); }
      fieldGrp.add(im);
    }
  }
  setupPlay(0, true);
}
let flag;
const team = t => players.filter(p => p.team === t);
function setupPlay(i, snapNow) {
  const p = Q4[i]; game.i = i;
  play = Object.assign({}, p, { T: p.t, t: 0, dur: DUR[p.t], carrier: null, thrown: false, done: false, c0: parseClock(p.c), c1: parseClock(p.ce || (Q4[i + 1] ? Q4[i + 1].c : '0:00')) });
  if (p.dn) { game.down = p.dn; game.toGo = p.ds; } else game.down = 0;
  game.ballOn = p.y; game.poss = p.o; game.clock = play.c0;
  const off = team(p.o), def = team(p.o === 'M' ? 'O' : 'M'), d = dirOf(p.o), zL = yardZ(p.y);
  play.d = d; play.zL = zL; play.off = off; play.def = def;
  const place = (list, slots, order, sign) => list.forEach((pl, k) => { const s = slots[order ? order[k] : k]; pl.home.set(s[0], zL - d * s[1] * sign); pl.role = order ? order[k] : k; });
  const defOrder = p.o === 'M' ? null : M_DEF_ORDER.map((_, k) => M_DEF_ORDER.indexOf(k));
  if (p.t === 'ko') {
    place(off, KICK_SLOTS, null, 1); place(def, RECV_SLOTS, null, 1);
    def[10].home.set(0, yardZ(Math.min(100, Math.max(0, p.land)) ));
  } else if (p.t === 'fg' || p.t === 'xp') { place(off, FG_SLOTS, null, 1); place(def, DEF_SLOTS.map(s => [s[0], Math.max(s[1], -2.5)]), defOrder, 1); }
  else if (p.t === 'to' || p.t === 'pen') { off.forEach(pl => pl.home.set(pl.pos.x * 0.6, zL - d * (6 + (pl.i % 4)))); def.forEach(pl => pl.home.set(pl.pos.x * 0.6, zL + d * (7 + (pl.i % 4)))); }
  else { place(off, OFF_SLOTS, null, 1); place(def, DEF_SLOTS, defOrder, 1); }
  const refs = team('R'); refs[0].home.set(-26, zL); refs[1].home.set(26, zL); refs[2].home.set(0, zL + d * 12);
  if (snapNow) { players.forEach(pl => { pl.pos.copy(pl.home); pl.face = pl.team === 'R' ? pl.face : (pl.team === p.o ? (play.d < 0 ? Math.PI : 0) : (play.d < 0 ? 0 : Math.PI)); }); if (p.t !== 'to' && p.t !== 'pen') play.t = PRE - 1.8; }
  players.forEach(pl => { pl.downT = 0; pl.emoteT = 0; pl.walkTo = null; if (snapNow && pl.vel) pl.vel.set(0, 0); });
  flag.visible = false;
}
function moveTo(p, tx, tz, speed) { p.tgt = p.tgt || new THREE.Vector3(); p.tgt.set(tx, tz, speed); p.hasT = true; }
const arc = (from, to, f, h) => { ball.position.lerpVectors(from, to, f); ball.position.y += Math.sin(f * Math.PI) * h; };
function updateGame(dt) {
  if (!play) return;
  if (game.msgT > 0) game.msgT -= dt;
  if (game.final > 0) { updateRush(dt); game.final -= dt; if (game.final <= 0) restartQuarter(); placePlayers(dt); return; }
  play.t += dt; if (play.done) play.doneT = (play.doneT || 0) + dt; const t = play.t, k = t - PRE, d = play.d, zL = play.zL, off = play.off, def = play.def;
  // game clock runs from this snap's clock toward the next one
  if (play.t > PRE && play.t2 == null) play.t2 = 0;
  game.clock = play.t <= PRE ? play.c0 : lerp(play.c0, play.c1, clamp((play.t - PRE) / (play.dur - PRE - 1), 0, 1));
  const endZ = play.ye != null ? yardZ(play.ye) : zL;
  if (t < PRE || play.T === 'to') {
    const scrim = play.T !== 'ko' && play.T !== 'to' && play.T !== 'pen';
    const hc = new THREE.Vector2(0, zL - d * 9);
    players.forEach(p => {
      const offense = p.team === play.o, faceDir = offense ? (d < 0 ? Math.PI : 0) : (d < 0 ? 0 : Math.PI);
      if (scrim && offense && t < 2.2) { const a = p.i / 11 * Math.PI * 2; moveTo(p, hc.x + Math.sin(a) * 1.5, hc.y + Math.cos(a) * 1.5, 5); if (p.pos.distanceTo(hc) < 2.3) p.lookAt = Math.atan2(hc.x - p.pos.x, hc.y - p.pos.y); return; }
      moveTo(p, p.home.x, p.home.y, offense ? 6.5 : 5);
      const there = p.pos.distanceTo(p.home) < 0.35;
      if (there || p.spd < 0.3) p.lookAt = p.team === 'R' ? null : faceDir;
      if (scrim && there && t > PRE - 1.6 && p.team !== 'R') {
        if (play.T === 'fg' || play.T === 'xp') p.pose = (p.role < 5 || (!offense && p.role < 4)) ? 'stance3' : p.role === 6 && offense ? null : 'stance2';
        else if (play.T === 'kneel') p.pose = offense ? (p.role < 5 ? 'stance3' : 'stance2') : (p.role < 4 ? 'stance3' : null);
        else p.pose = (offense ? p.role < 5 : p.role < 4) ? 'stance3' : (offense && p.role === 5) ? 'stance2' : 'stance2';
      }
    });
    if (play.T !== 'ko') ball.position.set(0, 0.2, zL); else ball.position.set(0, 0.35, zL);
    if (play.T === 'to' && k > 0 && !play.done) { play.done = true; resolve(); }
  } else if (play.done && play.T !== 'to' && play.T !== 'pen') {
    // whistle: everyone stops chasing; after a moment they walk back toward their own sideline of the ball
    if (play.doneT > 1.4) {
      const spotZ = play.carrier ? play.carrier.pos.y : endZ;
      players.forEach(p => {
        if (p.team === 'R' || p.downT > 0) return;
        if (!p.walkTo) { const side = p.team === play.o ? -d : d; p.walkTo = new THREE.Vector2(clamp(p.pos.x * 0.8 + (hash(p.i * 5 + game.i) - 0.5) * 6, -22, 22), spotZ + side * (5 + hash(p.i * 3 + game.i) * 7)); }
        moveTo(p, p.walkTo.x, p.walkTo.y, 1.5);
      });
    }
    if (play.carrier) ball.position.set(play.carrier.pos.x + 0.25, 1.05, play.carrier.pos.y);
  } else if (!play.done || k < play.dur - PRE) {
    const T = play.T;
    const qb = off[5];
    if (T === 'run' || T === 'kneel') {
      const rb = T === 'kneel' ? qb : off[6];
      if (T === 'kneel') { moveTo(qb, 0, zL - d * 1.2, 2, dt); if (k > 0.6) qb.pose = 'kneel'; ball.position.set(qb.pos.x, k > 0.6 ? 0.75 : 1.0, qb.pos.y); }
      else if (k < 0.7) { moveTo(rb, 0.4, zL - d * 4.2, 4, dt); moveTo(qb, 0, zL - d * 3.5, 3, dt); ball.position.set(qb.pos.x, 1.2, qb.pos.y); }
      else { play.carrier = rb; const sp = Math.max(5.5, Math.abs(endZ - rb.pos.y) / 3.2); moveTo(rb, rb.pos.x * 0.98 + (hash(game.i) - 0.5) * 0.1, endZ, sp, dt); ball.position.set(rb.pos.x, 1.2, rb.pos.y); }
    } else if (T === 'pass' || T === 'inc' || T === 'int') {
      const tg = off[play.tg];
      if (!play.from) {
        const catchZ = T === 'pass' ? (Math.abs(endZ - zL) > 6 ? endZ - d * 3 : endZ) : T === 'int' ? yardZ(play.land) : zL + d * 14;
        play.catchP = new THREE.Vector2(clamp(tg.pos.x * 0.55, -20, 20), clamp(catchZ, -54, 54));
        play.from = 1;
      }
      if (!play.thrown) moveTo(qb, 0, zL - d * 6.5, 3, dt);
      off.forEach(p => { if (p.role >= 7 && p !== tg) moveTo(p, p.home.x * 0.8, zL + d * (10 + p.role * 1.5), 6.5, dt); });
      if (!play.caught) moveTo(tg, play.catchP.x + (T === 'inc' ? 3 : 0), play.catchP.y, 7.5, dt);
      if (!play.thrown && k > 2.3) {
        play.thrown = true; play.tt = 0; play.fromV = new THREE.Vector3(qb.pos.x, 2.1, qb.pos.y);
        play.toV = T === 'inc' ? new THREE.Vector3(play.catchP.x + 5, 0.15, play.catchP.y + d * 4) : new THREE.Vector3(play.catchP.x, 1.4, play.catchP.y);
        play.flight = Math.max(0.8, play.fromV.distanceTo(play.toV) / 21);
      }
      if (!play.thrown) { ball.position.set(qb.pos.x, k > 1.6 ? 2.0 : 1.3, qb.pos.y); if (k > 1.5) { qb.pose = 'throw'; qb.poseK = clamp((k - 1.6) / 0.7, 0, 1); qb.lookAt = Math.atan2(play.catchP.x - qb.pos.x, play.catchP.y - qb.pos.y); } }
      else if ((play.hold = (play.hold || 0) + dt) < 0.35) { qb.pose = 'throw'; qb.poseK = 1; } // follow-through, then the ball flies
      else if (!play.caught) {
        play.tt += dt; const f = Math.min(1, play.tt / play.flight); arc(play.fromV, play.toV, f, Math.min(9, play.flight * 3.5));
        if (f >= 1 && T !== 'inc') { play.caught = true; play.carrier = T === 'int' ? play.picker : tg; if (T === 'int') { bigMsg(play.big, 6); flashCrowd(play.cheer); } }
      }
      if (T === 'int') { if (!play.picker) play.picker = def.find(p => p.team === 'M' && MNUMS[p.i] === 9) || def[9]; if (!play.caught) moveTo(play.picker, play.catchP.x, play.catchP.y, 8, dt); }
      if (play.caught) { const c = play.carrier; moveTo(c, c.pos.x * 0.95, T === 'int' ? yardZ(play.ye) : endZ, 7, dt); ball.position.set(c.pos.x, 1.3, c.pos.y); }
    } else if (T === 'fg' || T === 'xp') {
      const holder = off[5], kicker = off[6];
      if (k < 0.5) ball.position.set(0, 0.25, zL);
      else if (k < 0.9) { const f = (k - 0.5) / 0.4; ball.position.set(0, 0.6, lerp(zL, holder.pos.y, f)); }
      else if (k < 1.6) { moveTo(kicker, holder.pos.x - 0.4, holder.pos.y + d * 0.4, 3, dt); ball.position.set(holder.pos.x, 0.3, holder.pos.y); if (k > 1.3) { kicker.pose = 'kick'; kicker.poseK = (k - 1.3) / 0.3; } }
      if (k > 0.4) holder.pose = 'kneel';
      if (k >= 1.6 && k < 2.1) { kicker.pose = 'kick'; kicker.poseK = 1; }
      else { if (!play.fromV) { play.fromV = new THREE.Vector3(holder.pos.x, 0.3, holder.pos.y); play.toV = new THREE.Vector3(0, 4.6, d * 56.5); } const f = Math.min(1, (k - 1.6) / 1.6); arc(play.fromV, play.toV, f, 7); if (f >= 1 && !play.done) { play.done = true; resolve(); } }
    } else if (T === 'ko') {
      const kicker = off[6], ret = def[10], landZ = yardZ(Math.max(-4, Math.min(104, play.land)));
      if (k < 1.3) { moveTo(kicker, 0, zL - d * 0.3, 5, dt); ball.position.set(0, 0.35, zL); if (k > 1.0) { kicker.pose = 'kick'; kicker.poseK = (k - 1.0) / 0.3; } }
      else {
        if (!play.fromV) { play.fromV = new THREE.Vector3(0, 0.4, zL); play.toV = new THREE.Vector3(ret.pos.x, 1.4, landZ); play.tt = 0; }
        off.forEach(p => { if (p !== kicker || k > 2) moveTo(p, p.home.x * 0.5 + (play.caught ? ret.pos.x * 0.5 : 0), play.caught ? ret.pos.y - d * 1.5 : landZ, 6.8, dt); });
        if (!play.caught) { play.tt += dt; const f = Math.min(1, play.tt / 3.4); arc(play.fromV, play.toV, f, 24); moveTo(ret, ret.pos.x, landZ, 3, dt); if (f >= 1) { play.caught = true; play.carrier = ret; } }
        else if (!play.tb) { moveTo(ret, ret.pos.x * 0.95, endZ, 7.2, dt); ball.position.set(ret.pos.x, 1.3, ret.pos.y); }
        else ball.position.set(ret.pos.x, 1.2, ret.pos.y);
        def.forEach(p => { if (p !== ret && play.caught && !play.tb) moveTo(p, ret.pos.x + (p.i % 3 - 1) * 2, ret.pos.y + d * 3, 6, dt); });
      }
    } else if (T === 'pen') {
      if (!flag.visible) { flag.visible = true; flag.position.set(-6, 0.1, zL + d * 3); bigMsg(play.big, 4); }
      if (k > 3 && !play.done) { play.done = true; resolve(); }
    }
    // linemen hold, defense pursues the ball
    if (T !== 'ko' && T !== 'pen') {
      for (let i = 0; i < 5; i++) { const o = off[i]; moveTo(o, o.home.x + Math.sin(k * 1.3 + i) * 0.4, zL - d * (0.6 + Math.min(1.5, k * 0.4)), 1.2); if (k < 3.6) { o.pose = 'block'; o.lookAt = d < 0 ? Math.PI : 0; } }
      def.forEach(p => { if (p.role < 4 && k < 2.6 && T !== 'kneel') { p.pose = 'block'; p.lookAt = d < 0 ? 0 : Math.PI; } });
      const c = play.carrier || (T === 'run' || T === 'kneel' ? off[5] : null);
      def.forEach(p => {
        if (p === play.picker) return;
        if (T === 'kneel' || T === 'fg' || T === 'xp') { moveTo(p, p.home.x, zL + d * 0.8, 1.5, dt); return; }
        if (c) { const lag = p.role < 4 ? (k < 2.6 ? 0.8 : 3.2) : 6.4; moveTo(p, c.pos.x + (p.i % 3 - 1) * 0.9, c.pos.y + d * 0.8, k < 0.8 ? 2 : lag, dt); }
        else moveTo(p, p.home.x * 0.9, p.home.y + d * 4, 4, dt);
      });
    }
    const refs = team('R'); refs.forEach((p, i) => moveTo(p, p.home.x, (play.carrier || off[5]).pos.y + (i === 2 ? play.d * -10 : 0), 4, dt));
    // the play ends when the carrier reaches the spot
    if (!play.done && (T === 'run' || T === 'pass' || T === 'int' || T === 'kneel' || T === 'inc' || T === 'ko')) {
      const c = play.carrier;
      const reached = T === 'inc' ? (play.thrown && play.tt >= play.flight + 0.6) : T === 'kneel' ? k > 2.2 : c && Math.abs(c.pos.y - (T === 'int' ? yardZ(play.ye) : endZ)) < 0.3 && (T !== 'ko' || play.caught);
      if (reached || (T === 'ko' && play.tb && play.caught)) { play.done = true; resolve(); }
    }
  } 
  // safety net: never let a play hang (players standing around) if its end condition is missed
  if (!play.done && play.t > play.dur + 3) { play.done = true; resolve(); }
  // move on quickly once the whistle blows (keeps the action flowing, especially when fast-forwarding)
  if (play.done && (t >= play.dur || play.doneT >= (play.T === 'to' || play.T === 'pen' ? 1.4 : play.T === 'int' ? 3.5 : play.T === 'fg' || play.T === 'xp' ? 2.8 : 2.2))) { if (game.i + 1 < Q4.length) setupPlay(game.i + 1, true); }
  placePlayers(dt);
}
function placePlayers(dt) {
  const n = players.length;
  for (const p of players) {
    if (!p.vel) { p.vel = new THREE.Vector2(); p.mul = 0.9 + hash(p.i * 7 + p.team.charCodeAt(0)) * 0.2; p.acc = p.role != null && p.role < 5 ? 7 : 10; }
    let dvx = 0, dvz = 0;
    if (p.hasT && !(p.downT > 0)) {
      const dx = p.tgt.x - p.pos.x, dz = p.tgt.y - p.pos.y, L = Math.hypot(dx, dz);
      const want = Math.min(p.tgt.z * p.mul, L * 2.6); // arrive: slow down near the target
      if (L > 0.04) { dvx = dx / L * want; dvz = dz / L * want; }
    }
    const ax = dvx - p.vel.x, az = dvz - p.vel.y, aL = Math.hypot(ax, az), amax = (p.acc || 10) * dt * (p.hasT ? 1 : 1.6);
    if (aL > amax) { p.vel.x += ax / aL * amax; p.vel.y += az / aL * amax; } else { p.vel.x = dvx; p.vel.y = dvz; }
    p.hasT = false;
  }
  // keep players from overlapping
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const A = players[a], B = players[b]; const dx = B.pos.x - A.pos.x, dz = B.pos.y - A.pos.y, d2 = dx * dx + dz * dz;
    if (d2 < 0.55 && d2 > 1e-6 && !(A.downT > 0) && !(B.downT > 0)) { const d = Math.sqrt(d2), push = (0.74 - d) * 0.5 * Math.min(1, dt * 10) / d; A.pos.x -= dx * push; A.pos.y -= dz * push; B.pos.x += dx * push; B.pos.y += dz * push; }
  }
  for (const p of players) {
    p.pos.x += p.vel.x * dt; p.pos.y += p.vel.y * dt;
    const sp = p.vel.length(); p.spd = sp;
    if (sp > 0.35) p.wantFace = Math.atan2(p.vel.x, p.vel.y);
    if (p.lookAt != null) p.wantFace = p.lookAt;
    if (p.wantFace != null) { if (p.face == null) p.face = p.wantFace; let d = p.wantFace - p.face; d = Math.atan2(Math.sin(d), Math.cos(d)); p.face += d * Math.min(1, dt * (sp > 4 ? 6 : 9)); }
    if (p.downT > 0) p.downT -= dt;
    if (p.emoteT > 0) p.emoteT -= dt;
    const mode = p.downT > 0 ? 'down' : p.emoteT > 0 ? p.emote : p.pose || (p === (play && play.carrier) ? 'carry' : 'walk');
    p.mesh.position.set(p.pos.x, 0.05, p.pos.y); if (p.face != null) p.mesh.rotation.y = p.face;
    animatePerson(p.mesh, sp, dt, mode, p.poseK || 0);
    p.pose = null; p.lookAt = null;
  }
}
function bigMsg(m, s) { if (!m) return; game.msg = m; game.msgT = s; drawBoard(); }
function resolve() {
  const p = play;
  // tackle: the ball carrier and the closest defender go down together
  const c = p.carrier, T = p.T;
  if (c && (T === 'run' || T === 'pass' || T === 'int' || (T === 'ko' && !p.tb)) && !p.big) {
    const foes = players.filter(q => q.team !== c.team && q.team !== 'R');
    let best = null, bd = 1e9; foes.forEach(q => { const dd = q.pos.distanceTo(c.pos); if (dd < bd) { bd = dd; best = q; } });
    c.downT = 1.6; if (best && bd < 9) { best.pos.set(c.pos.x + 0.5, c.pos.y + (c.team === 'M' ? -0.7 : 0.7)); best.vel.set(0, 0); best.downT = 1.8; best.face = Math.atan2(c.pos.x - best.pos.x, c.pos.y - best.pos.y); }
    c.vel.set(0, 0);
  }
  const scorer = (p.sm != null && p.sm !== game.m) ? 'M' : (p.so != null && p.so !== game.o) ? 'O' : T === 'int' ? 'M' : null;
  if (scorer) players.forEach(q => { if (q.team === scorer && q !== c) { q.emote = 'celebrate'; q.emoteT = 2.5 + hash(q.i) * 1.5; } });
  if (p.sm != null) game.m = p.sm; if (p.so != null) game.o = p.so;
  if (p.ye != null) game.ballOn = p.ye;
  game.text = p.txt;
  if (p.big && p.T !== 'int' && p.T !== 'pen') bigMsg(p.big, p.T === 'to' ? 3 : 5);
  if (p.cheer) flashCrowd(p.cheer);
  toastIfNear(p.txt);
  if (p.T === 'kneel') endGame();
  drawBoard();
}
function endGame() {
  game.final = 170; game.clock = 0; game.msg = 'FINAL'; game.msgT = 0; game.text = 'FINAL: Michigan 30, Ohio State 24. Fans are rushing the field!';
  flashCrowd(30); startRush(); if (Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 260) missionEvent('final');
}
function restartQuarter() {
  Object.assign(game, { q: 4, clock: 900, m: 24, o: 17, final: 0, msg: '', msgT: 0, text: 'Start of the 4th quarter. Michigan 24, Ohio State 17.' });
  stopRush(); setupPlay(0, true); drawBoard();
}
function nearStadium() { return Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 420; }
function cycleFF() { const S = [1, 2, 4, 8]; game.speed = S[(S.indexOf(game.speed || 1) + 1) % S.length]; $('#ffSpd').textContent = '⏩ ' + game.speed + '×'; }
function nextPlay() {
  if (game.final > 0) { restartQuarter(); return; }
  if (!play.done) { play.done = true; if (play.T === 'ko' && play.carrier == null) play.carrier = null; resolve(); }
  if (game.final > 0) return;
  if (game.i + 1 < Q4.length) setupPlay(game.i + 1, true);
}
function updateFFUI() {
  const on = state === 'play' && nearStadium(); $('#ff').classList.toggle('hide', !on); $('#kbFF').classList.toggle('hide', !on);
  if (!on && game.speed > 1) { game.speed = 1; $('#ffSpd').textContent = '⏩ 1×'; }
  if (on) $('#ffLbl').textContent = game.final > 0 ? 'FINAL' : ('Q4 ' + fmtClock(game.clock));
  $('#ffNext').textContent = game.final > 0 ? 'Replay Q4 ⟲' : 'Next play ⏭';
}
function flashCrowd(sec) { crowdCheer = Math.max(crowdCheer, sec || 0); }
// ---- the field rush
let rushers = null; const rush = { on: false, t: 0, list: [], joined: false };
function buildRush(g) {
  const N = quality === 'high' ? 1400 : 650;
  const bodyG = new THREE.BoxGeometry(0.5, 0.95, 0.3); bodyG.translate(0, 0.48, 0);
  const headG = new THREE.BoxGeometry(0.26, 0.28, 0.26); headG.translate(0, 1.1, 0);
  const B = new THREE.InstancedMesh(bodyG, new THREE.MeshLambertMaterial(), N), H = new THREE.InstancedMesh(headG, new THREE.MeshLambertMaterial(), N);
  const cols = [MAIZE, MAIZE, MAIZE, NAVY, NAVY, 0xffffff, 0x2b2b2b, 0xffd94a], heads = [0xffcb05, 0x00274c, 0xf1c9a5, 0xd8a47f, 0x6e4630, 0xffffff];
  const c = new THREE.Color(); seed = 777;
  for (let i = 0; i < N; i++) {
    const r = 1 + Math.floor(rnd() * 22), s = S_FIELD + (S_TOP - S_FIELD) * (r + 0.5) / BOWL.rows;
    const R = ringAtS(s), a = R[Math.floor(rnd() * R.length)];
    rush.list.push({ sx: a[0], sz: a[1], x: a[0], z: a[1], tx: (rnd() - 0.5) * 50, tz: (rnd() - 0.5) * 104, sp: 4 + rnd() * 3.5, delay: rnd() * 7, ph: rnd() * 6 });
    B.setColorAt(i, c.setHex(cols[Math.floor(rnd() * cols.length)])); H.setColorAt(i, c.setHex(heads[Math.floor(rnd() * heads.length)]));
  }
  B.frustumCulled = H.frustumCulled = false; B.visible = H.visible = false;
  g.add(B, H); rushers = [B, H];
}
function startRush() {
  rush.on = true; rush.t = 0; rush.joined = false; rushers.forEach(m => m.visible = true);
  rush.list.forEach(p => { p.x = p.sx; p.z = p.sz; });
  if (Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 450) toast('Rod Moore picks it off and Michigan wins! Fans are rushing the field. Run down and join them!', 7);
  interactables.push(rushAct);
}
function stopRush() { [teamAct, congratsAct].forEach(a => { const j = interactables.indexOf(a); if (j >= 0) interactables.splice(j, 1); }); rush.celebAt = null; rush.on = false; if (rushers) rushers.forEach(m => m.visible = false); const i = interactables.indexOf(rushAct); if (i >= 0) interactables.splice(i, 1); }
const PLAYER_NAMES = { 9: 'Rod Moore', 2: 'Blake Corum', 1: 'Roman Wilson', 18: 'Colston Loveland', 6: 'Cornelius Johnson', 77: 'Trevor Keegan' };
const CONGRATS = ['Great game!', 'Go Blue!', 'Three in a row!', 'Beat the Bucks!', 'What a pick!'];
const teamAct = { x: ST.x, z: ST.z, r: 9, label: 'Celebrate with the team', act: () => {
  me.emote = 'celebrate'; me.emoteT = 6; rush.celebAt = new THREE.Vector2(me.pos.x - ST.x, me.pos.z - ST.z); rush.celebT = 12;
  players.forEach(p => { if (p.team === 'M') { p.emote = 'celebrate'; p.emoteT = 5 + hash(p.i) * 3; } });
  crowdCheer = 12; toast('The team pulls you into the huddle. "The Team, The Team, The Team!"', 6);
  if (!achieved.has('Team celebration')) { achieved.add('Team celebration'); store.set('mq.ach', [...achieved]); }
} };
const congratsAct = { x: 0, z: 0, r: 2.6, label: '', target: null, act: () => {
  const p = congratsAct.target; if (!p) return; const nm = PLAYER_NAMES[MNUMS[p.i]] || ('#' + MNUMS[p.i]);
  me.emote = 'highfive'; me.emoteT = 1.4; me.heading = Math.atan2(ST.x + p.pos.x - me.pos.x, ST.z + p.pos.y - me.pos.z);
  p.emote = 'highfive'; p.emoteT = 1.6; p.face = Math.atan2(me.pos.x - ST.x - p.pos.x, me.pos.z - ST.z - p.pos.y);
  toast(nm === 'Rod Moore' ? 'You high-five Rod Moore. "That pick sealed it!"' : 'You high-five ' + nm + '. ' + CONGRATS[Math.floor(Math.random() * CONGRATS.length)], 4);
} };
const rushAct = { x: ST.x, z: ST.z, r: 135, anyY: true, label: 'Jump onto the field', act: () => { if (me.onBike) toggleBike(); const a = Math.random() * 6.28; me.pos.set(ST.x + Math.cos(a) * 12, 0, ST.z + Math.sin(a) * 30); me.vy = 0; cam.snap = true; } };
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(1, 1, 1), _v = new THREE.Vector3();
function updateRush(dt) {
  if (!rush.on) return; rush.t += dt; const t = rush.t;
  const [B, H] = rushers;
  rush.list.forEach((p, i) => {
    if (t > p.delay) { const dx = p.tx - p.x, dz = p.tz - p.z, L = Math.hypot(dx, dz); if (L > 0.3) { const st = Math.min(L, p.sp * dt); p.x += dx / L * st; p.z += dz / L * st; p.f = Math.atan2(dx, dz); } else p.f = (p.f || 0) + dt * 0.5; }
    const y = stadiumH(ST.x + p.x, ST.z + p.z) + (Math.hypot(p.tx - p.x, p.tz - p.z) < 0.5 ? Math.max(0, Math.sin(t * 7 + p.ph)) * 0.35 : 0);
    _e.set(0, p.f || 0, 0); _q.setFromEuler(_e); _v.set(p.x, y, p.z); _m4.compose(_v, _q, _s); B.setMatrixAt(i, _m4); H.setMatrixAt(i, _m4);
  });
  B.instanceMatrix.needsUpdate = H.instanceMatrix.needsUpdate = true;
  // players: Michigan celebrates at midfield, Ohio State walks to the south tunnel
  players.forEach(p => {
    if (p.team === 'M') { const gx = rush.celebAt ? rush.celebAt.x : 0, gz = rush.celebAt ? rush.celebAt.y : 0, a = p.i / 11 * Math.PI * 2, r = rush.celebAt ? 2.2 : 3.5; moveTo(p, gx + Math.sin(a) * r, gz + Math.cos(a) * r, 3.5); if (p.spd < 0.6 && !(p.emoteT > 0)) p.pose = 'celebrate'; }
    else if (p.team === 'O') { moveTo(p, (p.i - 5) * 1.5, 62, 1.6); p.pose = 'sad'; }
    else moveTo(p, p.pos.x, p.pos.y, 1);
  });
  if (rush.celebT > 0) { rush.celebT -= dt; if (rush.celebT <= 0) rush.celebAt = null; }
  ball.position.set(0, 1.6 + Math.abs(Math.sin(t * 3)) * 2.5, 0);
  // on the field: offer to celebrate with the team or congratulate the nearest Michigan player
  const onField = me.pos.y < 0.6 && Math.abs(me.pos.x - ST.x) < 30 && Math.abs(me.pos.z - ST.z) < 62;
  const hasA = a => interactables.includes(a);
  if (onField) {
    let best = null, bd = 2.6; players.forEach(p => { if (p.team !== 'M') return; const dd = Math.hypot(ST.x + p.pos.x - me.pos.x, ST.z + p.pos.y - me.pos.z); if (dd < bd) { bd = dd; best = p; } });
    if (best) { congratsAct.target = best; congratsAct.x = me.pos.x; congratsAct.z = me.pos.z; const nm = PLAYER_NAMES[MNUMS[best.i]]; congratsAct.label = 'Congratulate ' + (nm || '#' + MNUMS[best.i]); if (!hasA(congratsAct)) interactables.push(congratsAct); }
    else { const j = interactables.indexOf(congratsAct); if (j >= 0) interactables.splice(j, 1); }
    const cx = rush.celebAt ? rush.celebAt.x : 0, cz = rush.celebAt ? rush.celebAt.y : 0; teamAct.x = ST.x + cx; teamAct.z = ST.z + cz;
    if (!best && !hasA(teamAct)) interactables.push(teamAct); else if (best) { const j = interactables.indexOf(teamAct); if (j >= 0) interactables.splice(j, 1); }
  }
  if (!rush.joined && Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 120 && bowlS(me.pos.x - ST.x, me.pos.z - ST.z) < S_FIELD && me.pos.y < 0.6) {
    rush.joined = true; act('field_rush'); achieved.add('Field rush'); store.set('mq.ach', [...achieved]); toast('You rushed the field at the Big House! Michigan 30, Ohio State 24. Go Blue!', 7); crowdCheer = 30;
  }
}


// ---------------------------------------------------------------------
// Snowfall
// ---------------------------------------------------------------------
let snow;
function buildSnow() {
  const N = quality === 'high' ? 9000 : 3500, pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { pos[3 * i] = (Math.random() - 0.5) * 140; pos[3 * i + 1] = Math.random() * 60; pos[3 * i + 2] = (Math.random() - 0.5) * 140; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const flake = canvasTex(32, 32, g => { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.5, 'rgba(255,255,255,.7)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); });
  snow = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.22, map: flake, transparent: true, depthWrite: false, fog: false, opacity: 0.95 }));
  snow.frustumCulled = false; scene.add(snow);
}
function updateSnow(dt, t) {
  const p = snow.geometry.attributes.position.array, cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  const wx = Math.sin(t * 0.3) * 1.2 + 0.8, wz = Math.cos(t * 0.21) * 0.6;
  for (let i = 0; i < p.length; i += 3) {
    p[i] += (wx + Math.sin(t * 2 + i) * 0.35) * dt; p[i + 1] -= (1.3 + (i % 7) * 0.08) * dt; p[i + 2] += wz * dt;
    let dx = p[i] - cx; if (dx > 70) p[i] -= 140; else if (dx < -70) p[i] += 140;
    let dz = p[i + 2] - cz; if (dz > 70) p[i + 2] -= 140; else if (dz < -70) p[i + 2] += 140;
    let dy = p[i + 1] - cy; if (dy < -25) p[i + 1] += 60; else if (dy > 35) p[i + 1] -= 60;
  }
  snow.geometry.attributes.position.needsUpdate = true;
}

// ---------------------------------------------------------------------
// Audio: wind (synth), real stadium crowd recordings, soft holiday music
// Recordings: Wikimedia Commons (public domain / CC0 / CC BY-SA, see footer credits)
// ---------------------------------------------------------------------
const MUSIC = ['audio/carol_tannenbaum.mp3', 'audio/carol_deck.mp3', 'audio/carol_wish.mp3', 'audio/carol_wexford.mp3', 'audio/carol_army_tannen.mp3'];
const audio = {
  ctx: null, crowd: null, wind: null, bed: null, bedG: null, bufs: {}, music: null, mi: Math.floor(Math.random() * 5), musicOn: false, soundOn: false, out: null, master: null, lastCheer: 0, near: 0,
  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; } try {
      const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)(); this.master = ctx.createGain(); this.master.gain.value = this.soundOn ? 1 : 0; this.master.connect(ctx.destination); this.out = this.master;
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const mk = (f, q, gain) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q; const g = ctx.createGain(); g.gain.value = gain; s.connect(bp).connect(g).connect(audio.out); s.start(); return g; };
      this.crowd = mk(900, 0.7, 0); // (no wind/snow hiss: it sounded like speaker noise)
      const load = n => fetch('audio/' + n + '.mp3').then(r => r.arrayBuffer()).then(b => new Promise((res, rej) => ctx.decodeAudioData(b, res, rej))).then(b => (this.bufs[n] = b)).catch(() => null);
      load('crowd_bed').then(b => { if (!b) return; this.crowd.gain.value = 0; const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; this.bedG = ctx.createGain(); this.bedG.gain.value = 0; s.connect(this.bedG).connect(audio.out); s.start(); this.bed = s; });
      ['cheer_big', 'cheer_applause', 'cheer_hurray'].forEach(load);
      this.music = new Audio(); this.music.preload = 'auto'; this.music.volume = 0; this.music.onended = () => this.nextSong(); this.nextSong();
    } catch (e) { console.warn(e); }
  },
  club(on) {
    if (!this.ctx) return; const ctx = this.ctx; clearInterval(this.clubI); this.inClub = on; if (!on) return;
    let n = 0; this.clubI = setInterval(() => { // four-on-the-floor kick + offbeat hat, muffled
      const t = ctx.currentTime; const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3); o.connect(g).connect(audio.out); o.start(t); o.stop(t + 0.32);
      if (n++ % 2) { const b = ctx.createBufferSource(); const buf = ctx.createBuffer(1, 2205, 44100), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length); b.buffer = buf; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000; const hg = ctx.createGain(); hg.gain.value = 0.08; b.connect(hp).connect(hg).connect(audio.out); b.start(t + 0.24); }
    }, 476);
  },
  nextSong() { if (!this.music) return; this.mi = (this.mi + 1) % MUSIC.length; this.music.src = MUSIC[this.mi]; if (this.musicOn) this.music.play().catch(() => {}); },
  toggleSound() { this.soundOn = !this.soundOn; if (this.master) this.master.gain.setTargetAtTime(this.soundOn ? 1 : 0, this.ctx.currentTime, 0.05); return this.soundOn; },
  toggleMusic() { this.musicOn = !this.musicOn; if (this.music) { if (this.musicOn) this.music.play().catch(() => {}); else this.music.pause(); } return this.musicOn; },
  bell(freq, t0, gain) { // synthesized carillon bell: inharmonic partials with long decay
    if (!this.ctx) return; const ctx = this.ctx;
    for (const [m, a, d] of [[0.5, 0.35, 3.2], [1, 1, 2.6], [1.19, 0.45, 1.8], [1.5, 0.3, 1.4], [2, 0.35, 1.2], [2.74, 0.12, 0.7], [3.0, 0.1, 0.6]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.value = freq * m; g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain * a, t0 + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d * 1.6); o.connect(g).connect(this.out); o.start(t0); o.stop(t0 + d * 1.7);
    }
  },
  carillon(vol) { // Westminster quarters, then a few hour strikes
    if (!this.ctx) return; const t = this.ctx.currentTime + 0.05, N = { E4: 329.6, 'G#4': 415.3, 'F#4': 370, B3: 246.9, E3: 164.8 };
    const seq = ['G#4', 'F#4', 'E4', 'B3', null, 'E4', 'G#4', 'F#4', 'B3', null, 'E4', 'F#4', 'G#4', 'E4', null, 'G#4', 'E4', 'F#4', 'B3', null, 'B3', 'F#4', 'G#4', 'E4'];
    seq.forEach((n, i) => { if (n) this.bell(N[n], t + i * 0.62, 0.16 * vol); });
    for (let k = 0; k < 3; k++) this.bell(N.E3, t + seq.length * 0.62 + 1.2 + k * 2.2, 0.2 * vol);
  },
  // one-shot cheer: intensity ~1 (nice play) .. 8 (interception) .. 30 (field rush)
  cheer(k) {
    if (!this.ctx || this.near < 0.05) return; const ctx = this.ctx, t = ctx.currentTime;
    const play = (n, gain, delay, rate) => { const b = this.bufs[n]; if (!b) return; const s = ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = rate || 1; const g = ctx.createGain(); g.gain.value = 0; g.gain.setTargetAtTime(gain, t + delay, 0.15); g.gain.setTargetAtTime(0, t + delay + Math.min(b.duration, 4 + k * 1.2), 1.2); s.connect(g).connect(audio.out); s.start(t + delay); };
    const v = this.near * Math.min(1, 0.35 + k * 0.12);
    play('cheer_big', v * 0.9, 0, 0.95 + Math.random() * 0.1);
    if (k >= 2) play('cheer_applause', v * 0.7, 0.4, 1);
    if (k >= 4) { play('cheer_big', v * 0.6, 1.2, 0.9); play('cheer_hurray', v * 0.5, 0.3, 0.9); }
  },
  update(distToStadium) {
    if (!this.ctx) return; const t = this.ctx.currentTime;
    const inside = distToStadium < 150 ? 1 : clamp(1 - (distToStadium - 150) / 450, 0, 1);
    this.near = inside;
    if (this.room) { if (this.bedG) this.bedG.gain.setTargetAtTime(this.room, t, 0.4); if (this.music) this.music.volume += (0 - this.music.volume) * 0.1; return; }
    if (this.inClub) { if (this.bedG) this.bedG.gain.setTargetAtTime(0.22, t, 0.4); if (this.music) this.music.volume += (0 - this.music.volume) * 0.1; return; }
    if (this.bedG) this.bedG.gain.setTargetAtTime(inside * 0.32 * (1 + Math.min(crowdCheer, 3) * 0.35), t, 0.4);
    else if (this.crowd) this.crowd.gain.setTargetAtTime(inside * 0.09 * (1 + Math.min(crowdCheer, 3) * 1.6), t, 0.3);
    if (crowdCheer > this.lastCheer + 0.5) this.cheer(crowdCheer); this.lastCheer = crowdCheer;
    if (this.music) { const want = this.musicOn ? 0.16 * (1 - inside * 0.9) : 0; this.music.volume += (want - this.music.volume) * 0.05; }
  },
};

// ---------------------------------------------------------------------
// Students walking around campus + Deef, who hands out cookies on the Diag
// ---------------------------------------------------------------------
const NPC_FIRST = ['Maya', 'Josh', 'Priya', 'Tyler', 'Emma', 'Marcus', 'Sofia', 'Ethan', 'Aisha', 'Ben', 'Hannah', 'Kevin', 'Lily', 'Noah', 'Grace', 'Omar', 'Chloe', 'Jake', 'Zoe', 'Ryan', 'Ava', 'Daniel', 'Mia', 'Sam'];
const NPC_LINES = [
  'Go Blue! You going to The Game later?', 'I have a midterm in Angell Hall in ten minutes and I have not studied.', 'Have you been to the Fishbowl? It is packed during finals.',
  'Do not step on the M on the Diag. Trust me.', 'I am getting a Mighty Good coffee before lecture.', 'Bus to North Campus is always late when it snows.',
  'Who painted the Rock this time?', 'Hail to the Victors!', 'My roommate camped out all night for Big House tickets.', 'Have you seen Deef? He has cookies on the Diag.',
  'The squirrels here are bolder than the freshmen.', 'If you climb Burton Tower you can see the whole campus.', 'Zingerman’s line is out the door again.', 'I just walked past the Cube. Someone spun it so hard it squeaked.',
  'Beat Ohio! Well, we already did. Three years in a row.', 'Library closes at 2 tonight, I live there now.',
];
const npcs = []; let deef = null, cookies = store.get('mq.cookies', 0), cookieHand = null, cookieT = 0, deefCool = 0;
const talkAct = { x: 0, z: 0, r: 2.6, label: '', act: () => talkAct.target && talkTo(talkAct.target) };
function randomLook(h) {
  const pk = (a, s) => a[Math.floor(hash(h * 7.1 + s) * a.length)];
  return { build: hash(h + 3) < 0.5 ? 'classic' : 'slim', skin: pk(SKINS, 1), hairStyle: pk(['short', 'long', 'buzz', 'long'], 2), hair: pk([0x161210, 0x3b2a20, 0x6b4428, 0xa87a46, 0xe2c27c, 0x161210], 3),
    coat: pk([NAVY, NAVY, MAIZE, 0x1d1d1f, 0x8a9099, 0x3a4a5a, 0x6b2a2a, 0x2f6b4a, 0xe8e4dc, 0x5a4636], 4), pants: pk(PANTS, 5), hat: pk(['none', 'none', 'maize', 'navy', 'none'], 6), scarf: hash(h + 9) < 0.5, mitten: pk([MAIZE, 0x1d1d1f, NAVY, 0x8a3030], 7) };
}
function pathPointNear(minD, maxD) {
  for (let k = 0; k < 60; k++) {
    const pi = Math.floor(Math.random() * paths.length), p = paths[pi]; if (!p || p.length < 4) continue;
    const si = Math.floor(Math.random() * (p.length / 2 - 1)); const x = p[si * 2], z = p[si * 2 + 1];
    const d = Math.hypot(x - me.pos.x, z - me.pos.z); if (d >= minD && d <= maxD && !insideSolid(x, z, 0.4)) return { pi, si, x, z };
  }
  return null;
}
function placeNPC(n, minD, maxD) {
  const q = pathPointNear(minD, maxD); if (!q) { n.mesh.visible = false; n.off = true; return; }
  n.off = false; n.pi = q.pi; n.si = q.si; n.dir = Math.random() < 0.5 ? 1 : -1; n.x = q.x; n.z = q.z; n.side = (Math.random() - 0.5) * 1.6; n.pause = 0;
}

// ---- Greenwood Avenue: the houses, the block party, the Supreme Chancellor and the chicken parm run to Rubin
const GW_ROAD = [207, 819, 175, 821, 149, 822, 124, 823, 97, 825, 74, 826, 55, 827, 44, 829, 36, 836, 28, 842, 18, 851, 8, 858, -2, 867, -20, 882, -27, 888];
const GW_PACK = [-71, 833, -48, 861, -27, 888, -10, 909, 13, 937];
function gwDist(x, z, L = GW_ROAD) { let d = 1e9, bx = 0, bz = 0; for (let i = 0; i + 3 < L.length; i += 2) { const ax = L[i], az = L[i + 1], dx = L[i + 2] - ax, dz = L[i + 3] - az, l2 = dx * dx + dz * dz, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), qx = ax + dx * t, qz = az + dz * t, e = Math.hypot(x - qx, z - qz); if (e < d) { d = e; bx = qx; bz = qz; } } return { d, x: bx, z: bz }; }
function gwHouse(cx, cz, area) { return area < 600 && (gwDist(cx, cz).d < 26 || (gwDist(cx, cz, GW_PACK).d < 20 && cx > -40 && cx < 20 && cz > 855 && cz < 905)); }
// old wood-frame student houses, c. 1900-1915: painted clapboard with white trim, a couple of brick ones
const GW_WALLS = ['#e9e5da', '#c9cdc6', '#8e9aa3', '#d8c79a', '#6f8090', '#b7a98c', '#a8b4a4', '#f1ede2', '#9a5a46', '#7d8b80', '#cfc0a2', '#5f6b75'];
function gwStyle(cx, cz, area, bi) { if (!gwHouse(cx, cz, area)) return null; const r = hash(bi * 5 + 2);
  return { wall: GW_WALLS[Math.floor(r * GW_WALLS.length)], trim: '#f6f4ee', roof: r < 0.7 ? 1 : 2, roofCol: ['#3f454c', '#4a4f55', '#55504a', '#2f3338'][Math.floor(hash(bi + 4) * 4)], win: 'house', steep: 1.25 }; }
const GW = { built: false, crowd: [], parm: false, hand: null, rubinT: 0, chanCool: 0 };
function buildGreenwood() {
  if (!D || !D.B) return; const L = c => new THREE.MeshLambertMaterial({ color: c }); GW.built = true;
  const g = new THREE.Group(); scene.add(g); GW.grp = g; const gy = (x, z) => stadiumH(x, z);
  const wood = L(0xf4f2ec), deckM = L(0x8a7a6a), stepM = L(0x9b9b96);
  GW.porches = [];
  const roofM = L(0x3f454c), doorM = L(0x3a2a22), lattice = L(0xe9e6de);
  for (let bi = 0; bi < D.B.length; bi++) { const b = D.B[bi], f = b.slice(6), n = f.length / 2; if (n < 3) continue; const [cx, cz] = centroid(f), area = Math.abs(ringArea(f)); if (!gwHouse(cx, cz, area) || area < 65) continue;
    const onPack = gwDist(cx, cz, GW_PACK).d < gwDist(cx, cz).d - 4, road = onPack ? GW_PACK : GW_ROAD;
    let best = null; for (let k = 0; k < n; k++) { const ax = f[2 * k], az = f[2 * k + 1], bx = f[2 * ((k + 1) % n)], bz = f[2 * ((k + 1) % n) + 1], len = Math.hypot(bx - ax, bz - az); if (len < 4) continue;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2; let nx = (bz - az) / len, nz = -(bx - ax) / len; if ((mx - cx) * nx + (mz - cz) * nz < 0) { nx = -nx; nz = -nz; }
      const q = gwDist(mx, mz, road), facing = ((q.x - mx) * nx + (q.z - mz) * nz) / Math.max(0.1, q.d); if (q.d > 16) continue; const sc = q.d - facing * 6 - len * 0.2; if (facing > 0.6 && (!best || sc < best.sc)) best = { sc, mx, mz, nx, nz, len, ux: (bx - ax) / len, uz: (bz - az) / len, bi }; }
    if (!best) continue; GW.porches.push(best);
    const W = Math.min(best.len - 0.4, 7.2), Dp = 2.4, px = best.mx + best.nx * Dp / 2, pz = best.mz + best.nz * Dp / 2, y0 = gy(px, pz), DK = 0.62;
    const pg = new THREE.Group(); pg.position.set(px, y0, pz); pg.rotation.y = Math.atan2(best.nx, best.nz); g.add(pg);
    const bx = (w, h, d, x, y, z, m) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); pg.add(o); return o; };
    bx(W, 0.12, Dp, 0, DK - 0.06, 0, deckM); bx(W, DK - 0.12, Dp - 0.06, 0, (DK - 0.12) / 2, 0, lattice);
    // shed roof: meets the wall at 3.5 m, drops to 3.0 m over the posts, small overhang
    const RD = Dp + 0.45, back = 3.5, front = 2.95, ang = Math.atan2(back - front, RD); const rf = bx(W + 0.35, 0.12, Math.hypot(RD, back - front), 0, (back + front) / 2, -Dp / 2 + RD / 2, roofM); rf.rotation.x = ang;
    bx(W + 0.1, 0.24, 0.16, 0, front - 0.06, Dp / 2 - 0.12, wood); // beam over the posts
    const nP = W > 5.5 ? 4 : 3; for (let i = 0; i < nP; i++) bx(0.18, front - DK - 0.1, 0.18, -W / 2 + 0.16 + i * (W - 0.32) / (nP - 1), DK + (front - DK - 0.1) / 2, Dp / 2 - 0.12, wood);
    // railings each side of the steps and along both ends: top rail, bottom rail, a slatted panel
    const rail = (len, x, z, ry) => { const r1 = bx(len, 0.07, 0.07, x, DK + 0.88, z, wood), r2 = bx(len, 0.06, 0.06, x, DK + 0.12, z, wood), pn = bx(len, 0.7, 0.025, x, DK + 0.5, z, lattice); for (const o of [r1, r2, pn]) o.rotation.y = ry; };
    const sideL = (W - 1.7) / 2; rail(sideL, -W / 2 + sideL / 2, Dp / 2 - 0.12, 0); rail(sideL, W / 2 - sideL / 2, Dp / 2 - 0.12, 0);
    rail(Dp - 0.3, -W / 2 + 0.1, -0.05, Math.PI / 2); rail(Dp - 0.3, W / 2 - 0.1, -0.05, Math.PI / 2);
    for (let i = 0; i < 3; i++) bx(1.6, 0.2, 0.34, 0, 0.1 + i * 0.2, Dp / 2 + 0.85 - i * 0.32, stepM);
    bx(1.05, 2.1, 0.08, 0, DK + 1.05, -Dp / 2 + 0.04, doorM); bx(1.25, 0.12, 0.1, 0, DK + 2.16, -Dp / 2 + 0.05, wood);
    best.top = { x: best.mx + best.nx * 1.15, z: best.mz + best.nz * 1.15, y: y0 + DK, face: Math.atan2(best.nx, best.nz) };
    best.yard = { x: best.mx + best.nx * 5.5, z: best.mz + best.nz * 5.5 };
  }
  // the block party: kegs, red cups, beer pong, speakers, a banner over the street
  const kegM = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.8, roughness: 0.3 }), cupM = L(0xd0202a), tblM = L(0xeeeeee);
  GW.porches.forEach((pc, i) => { if (i % 2) return; const kx = pc.yard.x + pc.ux * 2.2, kz = pc.yard.z + pc.uz * 2.2, ky = gy(kx, kz);
    const keg = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.62, 14), kegM); keg.position.set(kx, ky + 0.31, kz); g.add(keg);
    const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.38, 0.4, 14), L(0x2a62b8)); tub.position.set(kx, ky + 0.2, kz); g.add(tub);
    interactables.push({ x: kx, z: kz, r: 1.8, label: 'Hit the keg ($3 a cup)', act: () => { if (cash < 3) return toast('A cup is $3. Shovel some walks or clean up cans for quick cash.', 3.5); setCash(cash - 3); drink(['You pump the keg on a Greenwood lawn and fill a red cup.', 'Someone hands you the tap. Red cup, full.', 'Keg on the lawn. You top off your cup.'][Math.floor(Math.random() * 3)]); act('gw_keg'); } });
    if (i % 4 === 0) { const tx = pc.yard.x - pc.ux * 2.5, tz = pc.yard.z - pc.uz * 2.5, ty = gy(tx, tz); const t = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.05, 2.4), tblM); t.position.set(tx, ty + 0.72, tz); t.rotation.y = Math.atan2(pc.ux, pc.uz); g.add(t);
      for (const e of [-1, 1]) for (let c = 0; c < 6; c++) { const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.035, 0.12, 8), cupM); const a2 = c < 3 ? c - 1 : c - 4.5, r2 = c < 3 ? 0 : 0.11; cup.position.set(tx + pc.ux * e * (1.05 - r2) + pc.nx * a2 * 0.1, ty + 0.8, tz + pc.uz * e * (1.05 - r2) + pc.nz * a2 * 0.1); g.add(cup); } }
    if (i % 6 === 2) { for (const sd of [-1, 1]) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.0, 0.45), L(0x151515)); const sx = pc.top.x + pc.ux * sd * 2.5, sz = pc.top.z + pc.uz * sd * 2.5; sp.position.set(sx, pc.top.y + 0.5, sz); sp.rotation.y = pc.top.face; g.add(sp); } }
  });
  { const N = 220, im = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.035, 0.12, 6), cupM, N), q = new THREE.Object3D();
    for (let i = 0; i < N; i++) { const k = Math.floor(hash(i * 3.1) * (GW_ROAD.length / 2 - 1)), t = hash(i * 5.7), x = GW_ROAD[2 * k] + (GW_ROAD[2 * k + 2] - GW_ROAD[2 * k]) * t, z = GW_ROAD[2 * k + 1] + (GW_ROAD[2 * k + 3] - GW_ROAD[2 * k + 1]) * t, ox = (hash(i * 9.3) - 0.5) * 22, oz = (hash(i * 2.9) - 0.5) * 22;
      q.position.set(x + ox, gy(x + ox, z + oz) + 0.04, z + oz); q.rotation.set(Math.PI / 2, hash(i) * 6, 0); q.updateMatrix(); im.setMatrixAt(i, q.matrix); } g.add(im); }
  { const bx = 92, bz = 825, a = Math.atan2(124 - 74, 823 - 826); const ban = textPanel(10, 1.4, 'GREENWOOD BLOCK PARTY', '#00274c', '#ffcb05', '700 64px Oswald, Impact, sans-serif'); ban.material.side = THREE.DoubleSide; ban.position.set(bx, gy(bx, bz) + 5.2, bz); ban.rotation.y = a; g.add(ban);
    for (const sd of [-1, 1]) { const px = bx + Math.cos(a) * sd * 5.6, pz = bz - Math.sin(a) * sd * 5.6; const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 6, 6), L(0x555555)); pole.position.set(px, gy(px, pz) + 3, pz); g.add(pole); } }
  // the crowd: the whole street, cups in hand
  const NC = quality === 'high' ? 130 : 70;
  for (let i = 0; i < NC; i++) { const k = Math.floor(hash(i * 7.7 + 1) * (GW_ROAD.length / 2 - 1)), t = hash(i * 3.3 + 2), x0 = GW_ROAD[2 * k] + (GW_ROAD[2 * k + 2] - GW_ROAD[2 * k]) * t, z0 = GW_ROAD[2 * k + 1] + (GW_ROAD[2 * k + 3] - GW_ROAD[2 * k + 1]) * t;
    const dx = GW_ROAD[2 * k + 2] - GW_ROAD[2 * k], dz = GW_ROAD[2 * k + 3] - GW_ROAD[2 * k + 1], l = Math.hypot(dx, dz) || 1, off = (hash(i * 1.9) - 0.5) * 16; let x = x0 - dz / l * off, z = z0 + dx / l * off;
    if (i % 4 === 3 && GW.porches.length) { const pc = GW.porches[Math.floor(hash(i * 2.3) * GW.porches.length)], u = (hash(i * 8.1) - 0.5) * 4; x = pc.yard.x + pc.ux * u + (hash(i * 3.9) - 0.5) * 3; z = pc.yard.z + pc.uz * u + (hash(i * 5.3) - 0.5) * 3; }
    const m = makePerson(randomLook(7700 + i)); m.position.set(x, gy(x, z), z); m.rotation.y = hash(i * 4.4) * Math.PI * 2; g.add(m);
    const el = m.userData.elbows && m.userData.elbows[1]; if (el) { const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.04, 0.13, 8), cupM); cup.position.set(0, -0.36, 0.07); el.add(cup); }
    GW.crowd.push({ mesh: m, mode: hash(i * 6.1) < 0.35 ? 'celebrate' : 'walk', ph: hash(i) * 6 }); }
  // the Supreme Chancellor of Greenwood, on his porch up the street (brown hair)
  const porchAt = (hx, hz) => { let bp = null, bd = 1e9; for (const pc of GW.porches) { const [cx, cz] = centroid(D.B[pc.bi].slice(6)), d = Math.hypot(cx - hx, cz - hz); if (d < bd) { bd = d; bp = pc; } } return bd < 12 ? bp : null; };
  const chanPorch = porchAt(117, 812), rubinPorch = porchAt(-2, 884);
  const spot = (pc, fx, fz) => pc ? { x: pc.top.x, z: pc.top.z, y: pc.top.y, face: pc.top.face } : { x: fx, z: fz, y: gy(fx, fz), face: 0 };
  { const s0 = spot(chanPorch, 117, 818); const m = makePerson({ build: 'classic', skin: 0xf1cfb4, hairStyle: 'short', hair: 0x6b4428, coat: NAVY, pants: 0x3a3f47, hat: 'none', scarf: true, mitten: MAIZE });
    m.position.set(s0.x, s0.y, s0.z); m.rotation.y = s0.face; g.add(m); GW.chan = { mesh: m, ...s0 };
    const tag = nameSprite('Supreme Chancellor', 'of Greenwood'); tag.scale.set(3.6, 0.9, 1); tag.position.set(s0.x + Math.sin(s0.face) * 1.9, s0.y + 3.55, s0.z + Math.cos(s0.face) * 1.9); tag.material.depthTest = false; tag.renderOrder = 5; g.add(tag); GW.chanTag = tag;
    interactables.push({ x: s0.x + Math.sin(s0.face) * 1.6, z: s0.z + Math.cos(s0.face) * 1.6, r: 2.6, label: 'Talk to the Supreme Chancellor of Greenwood', act: talkChancellor });
    landmarks['Supreme Chancellor of Greenwood'] = { x: s0.x, z: s0.z, minor: true }; }
  { const s1 = spot(rubinPorch, -6, 880); const m = makePerson({ build: 'classic', skin: 0xe8c3a0, hairStyle: 'short', hair: 0x1d1612, coat: 0x2f3a46, pants: 0x4a5a70, hat: 'maize', scarf: false, mitten: 0x1d1d1f });
    m.position.set(s1.x, s1.y, s1.z); m.rotation.y = s1.face; g.add(m); GW.rubin = { mesh: m, ...s1 };
    const tag = nameSprite('Rubin', 'End of Greenwood'); tag.scale.set(2.8, 0.7, 1); tag.position.set(s1.x + Math.sin(s1.face) * 1.9, s1.y + 3.5, s1.z + Math.cos(s1.face) * 1.9); tag.material.depthTest = false; tag.renderOrder = 5; g.add(tag); GW.rubinTag = tag;
    interactables.push({ x: s1.x + Math.sin(s1.face) * 1.6, z: s1.z + Math.cos(s1.face) * 1.6, r: 2.6, label: 'Talk to Rubin', act: talkRubin });
    landmarks['Rubin'] = { x: s1.x, z: s1.z, minor: true }; }
  { const rp = porchAt(34, 824); if (rp) { const x = rp.yard.x + rp.nx * 0.6 + rp.ux * 0.3, z = rp.yard.z + rp.nz * 0.6 + rp.uz * 0.3, face = Math.atan2(rp.nx, rp.nz);
      const m = makePerson({ build: 'classic', skin: 0xf0cdb0, hairStyle: 'short', hair: 0x3b2a20, coat: 0x1d1d1f, pants: 0x8a7a66, hat: 'navy', scarf: false, mitten: 0xffffff }); m.position.set(x, gy(x, z), z); m.rotation.y = face; g.add(m);
      const cg = new THREE.Group(), sh = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 1.05, 6), L(0xc9ccd1)); sh.position.y = -0.52; cg.add(sh); const hd = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.14), L(0x2b2e33)); hd.position.set(0, -1.05, 0.05); cg.add(hd);
      const gr = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 6), L(0x111111)); gr.position.y = -0.08; cg.add(gr); cg.position.set(0, -0.3, 0.02); cg.rotation.x = 0.5; m.userData.elbows[0].add(cg);
      GW.ric = { mesh: m, x, z, face, t: 0, line: 0 };
      interactables.push({ x: x + Math.sin(face + Math.PI / 2) * 1.4, z: z + Math.cos(face + Math.PI / 2) * 1.4, r: 2.6, label: 'Talk to Ric', act: talkRic }); } }
  // keep the crowd from standing on top of the named characters
  for (const c of GW.crowd) for (const o of [GW.chan, GW.rubin, GW.ric]) { if (!o) continue; const dx = c.mesh.position.x - o.x, dz = c.mesh.position.z - o.z, dd = Math.hypot(dx, dz); if (dd < 4.5) { const k = (4.5 - dd + 0.5) / (dd || 1); const x = c.mesh.position.x + (dd ? dx : 1) * k, z = c.mesh.position.z + (dd ? dz : 0) * k; c.mesh.position.set(x, gy(x, z), z); } }
  { const jx = 99, jz = 826; interactables.push({ x: jx, z: jz, r: 2.4, label: 'Shovel walks on Greenwood ($3 each)', act: () => startJob('shovel') }); interactables.push({ x: 84, z: 827, r: 2.4, label: 'Clean up cans for the Chancellor ($1 each)', act: () => startJob('cans') });
    const sh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.05, 0.4), L(0xb3121f)); sh.position.set(jx, gy(jx, jz) + 0.03, jz); g.add(sh); const hdl = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.2, 6), L(0x6b4428)); hdl.position.set(jx, gy(jx, jz) + 0.6, jz + 0.2); hdl.rotation.x = 0.35; g.add(hdl);
    const bag = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), L(0x1a1a1a)); bag.scale.y = 1.2; bag.position.set(84, gy(84, 827) + 0.4, 827); g.add(bag); }
  landmarks['Greenwood Block Party'] = { x: 92, z: 826 };
}
function gwGiveParm(on) {
  if (!GW.hand) { const grp = new THREE.Group(); const tray = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.06, 0.2), new THREE.MeshStandardMaterial({ color: 0xd9dbdf, metalness: 0.7, roughness: 0.35 })); grp.add(tray);
    const parm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.04, 0.14), new THREE.MeshLambertMaterial({ color: 0xc8752e })); parm.position.y = 0.04; grp.add(parm); GW.hand = grp; }
  const el = me.mesh && me.mesh.userData.elbows && me.mesh.userData.elbows[1]; if (el && GW.hand.parent !== el) { GW.hand.position.set(0, -0.36, 0.1); el.add(GW.hand); }
  GW.hand.visible = on; GW.parm = on;
}
function talkChancellor() { act('gw_chancellor');
  if (GW.parm) return toast('Supreme Chancellor: “Why are you still here? Rubin is waiting on his porch at the end of the street. Do not let it get soggy.”', 5);
  if (GW.chanCool > 0) return toast('Supreme Chancellor: “Greenwood thanks you for your service. The kitchen is closed. For now.”', 4);
  gwGiveParm(true); toast('The Supreme Chancellor of Greenwood hands you a tray of chicken parm. “Take this to Rubin. He’s on his porch at the end of Greenwood. Hurry, it’s still crispin.”', 6);
  if (typeof missionEvent === 'function') missionEvent('gw_parm');
}
function talkRubin() {
  if (GW.rubinT > 0 && performance.now() - GW.rubinAt < 6000) return; // mid-reaction: let him finish
  if (!GW.parm) return toast(GW.fed ? 'Rubin: “Yup, you can just tell the way that thing’s crispin.”' : 'Rubin: “Have you seen the Supreme Chancellor? He’s up the street. He owes me a chicken parm.”', 4.5);
  gwGiveParm(false); GW.fed = true; GW.chanCool = 20; GW.rubinT = 6; GW.rubinLine = 0; GW.rubinAt = performance.now(); toast('Rubin: “Gahhh, is that chicken parm?”', 3.2); act('gw_parm'); setCash(cash + 10);
  if (!achieved.has('Chicken parm delivered')) { achieved.add('Chicken parm delivered'); store.set('mq.ach', [...achieved]); }
}
const RIC_LINES = [
  'Ric: “You golf? I’m out at the U-M course every week. Best round I’ve ever had out there: a 68. Three under.”',
  'Ric: “Riggs’ swing? Completely trash. Looks like he’s trying to kill a snake with a rake.”',
  'Ric: “The 4th green breaks way more than it looks. Don’t say I never told you anything.”',
  'Ric: “Riggs asked me for a lesson once. I told him to start by putting the club down. Forever.”'];
function talkRic() { act('ric_talk'); const R = GW.ric; R.talkT = 3.5; const best = store.get('mq.golfBest', 0);
  if (achieved.has('Beat Ric’s 68')) return toast(`Ric: “${best} at U-M? Yeah, I heard. Lucky bounces. Rematch next weekend.”`, 5);
  if (R.line === 0) { R.line = 1; toast(RIC_LINES[0], 5.5); return; }
  if (R.line === 1) { R.line = 2; const i = MISSIONS.findIndex(m => m.id === 'ric68'); if (i >= 0 && !mState.done.includes('ric68')) { mState.cur = i; mState.step = 0; mState.n = 0; mSave(); drawMission(); }
    toast('Ric: “Think you can beat my 68? Go play 18 at the U-M Golf Course. Shoot 67 or better and you can talk.”  New mission: Beat Ric’s 68', 6.5); return; }
  toast(RIC_LINES[1 + ((R.line++ - 2) % 3)], 5);
}
function ricRound(tot) { const b = store.get('mq.golfBest', 0); if (!b || tot < b) store.set('mq.golfBest', tot);
  if (tot < 68) { if (!achieved.has('Beat Ric’s 68')) { achieved.add('Beat Ric’s 68'); store.set('mq.ach', [...achieved]); } missionEvent('ric_beat'); setTimeout(() => toast(`You shot ${tot}. That beats Ric’s 68! Go rub it in on Greenwood.`, 6), 7500); }
  else if (tot === 68) setTimeout(() => toast('68. You tied Ric. He will never let that go.', 5), 7500); }
function updateGreenwood(dt) {
  if (!GW.built) return; const d = Math.hypot(me.pos.x - 90, me.pos.z - 840), near = d < 300; GW.grp.visible = near; if (!near) return;
  if (GW.chanCool > 0) GW.chanCool -= dt; if (GW.rubinT > 0) { GW.rubinT -= dt; if (GW.rubinLine === 0 && performance.now() - GW.rubinAt > 2800) { GW.rubinLine = 1; toast('Rubin: “Yup, you can just tell the way that thing’s crispin.”', 5); } }
  if (d < 160) for (const c of GW.crowd) { c.ph += dt; animatePerson(c.mesh, 0, dt, c.mode); }
  for (const [o, k] of [[GW.chan, 'c'], [GW.rubin, 'r']]) { if (!o) continue; const dd = Math.hypot(me.pos.x - o.x, me.pos.z - o.z); if (dd > 60) continue;
    const want = dd < 7 ? Math.atan2(me.pos.x - o.x, me.pos.z - o.z) : o.face; let a = want - o.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); o.mesh.rotation.y += a * Math.min(1, dt * 4);
    animatePerson(o.mesh, 0, dt, k === 'r' && GW.rubinT > 0 ? 'celebrate' : 'walk'); }
  for (const [tg, o] of [[GW.chanTag, GW.chan], [GW.rubinTag, GW.rubin]]) if (tg && o) tg.visible = Math.hypot(me.pos.x - o.x, me.pos.z - o.z) < 28;
  const R = GW.ric; if (R && d < 160) { if (R.talkT > 0) { R.talkT -= dt; const want = Math.atan2(me.pos.x - R.x, me.pos.z - R.z); let a = want - R.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); R.mesh.rotation.y += a * Math.min(1, dt * 5); animatePerson(R.mesh, 0, dt, 'walk'); }
    else { let a = R.face - R.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); R.mesh.rotation.y += a * Math.min(1, dt * 5);
      R.t = (R.t + dt) % 4.2; const t = R.t; // address, slow takeaway, fast downswing, hold the finish, reset
      const k = t < 0.8 ? 0 : t < 1.9 ? -Math.sin((t - 0.8) / 1.1 * Math.PI / 2) : t < 2.2 ? -1 + (t - 1.9) / 0.3 * 2 : t < 3.3 ? 1 : 1 - (t - 3.3) / 0.9;
      animatePerson(R.mesh, 0, dt, 'golf', k); } }
}

// ---- Sammi's House on Cambridge Rd: a name sign over the house, a map pin, and Sammi on the front lawn with her TO problem set
const SAMMI = { built: false, house: [636, 723], x: 641, z: 733.5, face: 0, q: [], n: 0, done: false, talkT: 0 };
const SAMMI_Q = [ // [question, correct, wrong, wrong, why]
  ['Pizza House has 30 people inside on average, and each one stays 1.5 hours. How many people walk in per hour?', '20 an hour', '45 an hour', '31.5 an hour', 'Little’s Law: 30 ÷ 1.5 = 20.'],
  ['Order takes 2 min, making it takes 5 min, bagging takes 1 min, one worker each. What’s the bottleneck?', 'Making the pizza', 'Bagging, it’s the fastest', 'Ordering, it comes first', 'The slowest step sets the pace: 5 min a pizza, 12 an hour.'],
  ['The make station can do 12 pizzas an hour and 9 an hour get ordered. What’s its utilization?', '75%', '133%', '25%', '9 ÷ 12 = 75%.'],
  ['If the cost of placing an order goes up, what happens to the EOQ?', 'It goes up', 'It goes down', 'Nothing changes', 'Bigger batches, less often.'],
  ['Utilization at the Skeeps door goes from 80% to 95%. What happens to the wait?', 'It gets way, way longer', 'About 15% longer', 'It gets shorter', 'Waits blow up as you get close to 100%.'],
  ['Little’s Law is I = R × T. What’s T?', 'Flow time', 'Total revenue', 'Tuesday', 'How long one unit spends in the process.'],
];
function buildSammi() {
  if (!D || !D.B) return; SAMMI.built = true; const g = new THREE.Group(); scene.add(g); SAMMI.grp = g;
  // the house itself: the footprint on Cambridge Rd closest to SAMMI.house
  let bi = -1, bd = 1e9; for (let i = 0; i < D.B.length; i++) { const f = D.B[i].slice(6); if (f.length < 6) continue; const [cx, cz] = centroid(f), d = Math.hypot(cx - SAMMI.house[0], cz - SAMMI.house[1]); if (d < bd) { bd = d; bi = i; } }
  let hx = SAMMI.house[0], hz = SAMMI.house[1], top = 9;
  if (bi >= 0 && bd < 10) { [hx, hz] = centroid(D.B[bi].slice(6)); const L = D.L && D.L[bi]; top = Math.max(D.B[bi][0] || 7, L ? L[3] || 0 : 0); }
  const gy = (x, z) => stadiumH(x, z), y0 = gy(hx, hz);
  const sign = nameSprite("Sammi's House"); sign.scale.set(6, 1.5, 1); sign.position.set(hx, y0 + top + 1.8, hz); sign.material.depthTest = false; sign.renderOrder = 5; g.add(sign); SAMMI.sign = sign;
  // Sammi: long black hair, out on the front lawn with her laptop open
  const x = SAMMI.x, z = SAMMI.z; SAMMI.face = Math.atan2(x - hx, z - hz) + 0.5;
  const m = makePerson({ build: 'slim', skin: 0xf0d2bc, hairStyle: 'long', hair: 0x0e0c0c, coat: 0xe6e0d6, pants: 0x2a3140, hat: 'none', scarf: true, mitten: NAVY });
  m.position.set(x, gy(x, z), z); m.rotation.y = SAMMI.face; g.add(m); SAMMI.mesh = m;
  const lap = new THREE.Group(), lm = new THREE.MeshLambertMaterial({ color: 0xb9bdc3 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.22), lm); lap.add(base);
  const lid = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 0.015), lm); lid.position.set(0, 0.1, -0.11); lid.rotation.x = -0.25; lap.add(lid);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.29, 0.19), new THREE.MeshBasicMaterial({ color: 0xdfe9f5, toneMapped: false })); scr.position.set(0, 0.1, -0.101); scr.rotation.x = -0.25; lap.add(scr);
  const el = m.userData.elbows && m.userData.elbows[1]; if (el) { lap.position.set(-0.12, -0.38, 0.12); el.add(lap); }
  const tag = nameSprite('Sammi', 'TO homework, due at midnight'); tag.scale.set(3.2, 0.8, 1); tag.position.set(x, gy(x, z) + 2.5, z); tag.material.depthTest = false; tag.renderOrder = 5; g.add(tag); SAMMI.tag = tag;
  interactables.push({ x: x + Math.sin(SAMMI.face) * 1.3, z: z + Math.cos(SAMMI.face) * 1.3, r: 2.6, label: 'Talk to Sammi', act: talkSammi });
  landmarks["Sammi's House"] = { x: hx, z: hz, icon: 'house' };
  SAMMI.done = !!store.get('mq.sammiTO', 0);
}
function sammiChoice(body, opts) { // opts: [[label, fn], ...] up to 3
  state = 'choice'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  const btn = [$('#chLine'), $('#chSkip'), $('#chNo')]; $('#choiceT').textContent = 'Sammi · TO homework'; $('#choiceB').textContent = body;
  btn.forEach((b, k) => { const o = opts[k]; b.style.display = o ? '' : 'none'; if (o) { b.textContent = o[0]; b.onclick = () => { closeChoice(); btn.forEach(q => q.style.display = ''); netRestore(); o[1](); }; } });
  $('#choice').classList.remove('hide');
}
function sammiAsk() {
  const q = SAMMI_Q[SAMMI.q[SAMMI.n]], order = [1, 2, 3].sort(() => Math.random() - 0.5);
  sammiChoice(`Question ${SAMMI.n + 1} of 3. “${q[0]}”`, order.map(a => [q[a], () => {
    if (a !== 1) { SAMMI.n = 0; act('sammi_wrong'); return toast(`Sammi: “Hmm, the answer key says ${q[1].toLowerCase()}. ${q[4]} …okay, maybe I should go to office hours.” Talk to her again to start over.`, 6.5); }
    SAMMI.n++; if (SAMMI.n < 3) { toast(`Sammi: “${['Ohhh. Okay that actually makes sense.', 'Wait, you’re good at this.'][SAMMI.n - 1]} ${q[4]}”`, 3); return setTimeout(sammiAsk, 1200); }
    SAMMI.done = true; store.set('mq.sammiTO', 1); act('sammi_to'); setCash(cash + 15);
    if (!achieved.has('TO study buddy')) { achieved.add('TO study buddy'); store.set('mq.ach', [...achieved]); }
    toast('Sammi: “Submitted! Three hours early, that’s a first. You’re officially my TO study buddy.” She Venmos you $15 for pizza.', 6);
  }]));
}
function talkSammi() { SAMMI.talkT = 4; act('sammi_talk');
  if (SAMMI.done) return toast(['Sammi: “Problem set’s in. Now I just have to survive the TO exam.”', 'Sammi: “If you ever need someone to explain Little’s Law at a party, I’m your girl now.”', 'Sammi: “Want to come inside? It is genuinely so cold out here.”'][Math.floor(Math.random() * 3)], 4.5);
  sammiChoice('“Ugh. My TO problem set is due at midnight and the bottleneck is me. Are you any good at operations?”', [
    ['“Sure, let’s do it.”', () => { SAMMI.q = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5).slice(0, 3); SAMMI.n = 0; sammiAsk(); }],
    ['“What even is TO?”', () => toast('Sammi: “Technology and Operations. Ross. It’s basically how to make a line at Pizza House move faster. Talk to me again if you want to help.”', 6)],
    ['“Good luck with that.”', () => toast('Sammi: “Wow. Thanks. Very helpful.”', 3)]]);
}
function updateSammi(dt) {
  if (!SAMMI.built) return; const d = Math.hypot(me.pos.x - SAMMI.x, me.pos.z - SAMMI.z), near = d < 250; SAMMI.grp.visible = near; if (!near) return;
  SAMMI.tag.visible = d < 28; SAMMI.sign.visible = d < 160; if (d > 60) return;
  const want = d < 7 || SAMMI.talkT > 0 ? Math.atan2(me.pos.x - SAMMI.x, me.pos.z - SAMMI.z) : SAMMI.face; if (SAMMI.talkT > 0) SAMMI.talkT -= dt;
  let a = want - SAMMI.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); SAMMI.mesh.rotation.y += a * Math.min(1, dt * 4); animatePerson(SAMMI.mesh, 0, dt, 'walk');
}

// ---- Scorekeepers ("Skeeps"), 310 Maynard: the line down the Maynard sidewalk, a bouncer, cheap drinks and dancing on two levels
const SK = { at: null, line: [], slots: [], queued: -1, qT: 0, door: null, room: null };
function buildScorekeepers(a) {
  SK.at = a; const g = wallFrame(a), lam = c => new THREE.MeshLambertMaterial({ color: c }); // local +x along the wall, +z out to the sidewalk
  const brick = canvasTex(128, 128, (c, w, h) => { c.fillStyle = '#2a1c18'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 8; x < w; x += 16) { c.fillStyle = `rgb(${92 + Math.random() * 24},${42 + Math.random() * 14},${34 + Math.random() * 10})`; c.fillRect(x + 1, y + 1, 14, 6); } }, true);
  const bm = new THREE.MeshLambertMaterial({ map: brick });
  // storefront: brick piers, black frames, warm lit windows with neon beer signs, a black awning with the name
  const W = 11; const face = new THREE.Mesh(new THREE.BoxGeometry(W, 4.6, 0.3), bm); face.position.set(0, 2.3, 0.15); g.add(face);
  for (const x of [-4.1, -1.4, 2.6]) { const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(128, 128, (c, w, h) => { const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#ffcf8a'); gr.addColorStop(1, '#7a3c1c'); c.fillStyle = gr; c.fillRect(0, 0, w, h); c.fillStyle = 'rgba(30,15,10,.55)'; for (let i = 0; i < 5; i++) c.fillRect(6 + i * 25, h * 0.55, 16, h * 0.45); }) })); win.position.set(x, 1.55, 0.32); g.add(win);
    const fr = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 0.06), lam(0x111111)); fr.position.set(x, 1.55, 0.3); g.add(fr); }
  for (const [x, txt, col] of [[-4.1, 'BUD LIGHT', '#4fc3ff'], [-1.4, 'MILLER LITE', '#ff4d4d'], [2.6, 'OPEN', '#ff3d4d']]) { const n = textPanel(1.5, 0.42, txt, 'rgba(0,0,0,0)', col, '700 64px Oswald, Impact, sans-serif'); n.material.transparent = true; n.position.set(x, 2.15, 0.34); g.add(n); }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 2.3), lam(0x161616)); door.position.set(4.6, 1.15, 0.32); g.add(door);
  const aw = new THREE.Mesh(new THREE.BoxGeometry(W + 0.4, 0.12, 1.5), lam(0x0d0d0d)); aw.position.set(0, 3.15, 0.95); aw.rotation.x = 0.28; g.add(aw);
  const val = textPanel(W + 0.4, 0.45, 'SCOREKEEPERS  ·  SPORTS GRILL & PUB', '#0d0d0d', '#ffffff', '700 40px Oswald, Impact, sans-serif'); val.position.set(0, 2.92, 1.68); g.add(val);
  // the big lit sign over the awning: white letters on red with a black outline
  const sg = textPanel(7.6, 1.25, 'SCOREKEEPERS', '#b3121f', '#ffffff', '700 112px Oswald, Impact, sans-serif'); sg.position.set(0, 4.15, 0.34); g.add(sg);
  const sgb = new THREE.Mesh(new THREE.BoxGeometry(7.9, 1.5, 0.14), lam(0x111111)); sgb.position.set(0, 4.15, 0.24); g.add(sgb);
  for (const x of [-3.4, 3.4]) { const sp = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), glowMat(0xfff1c8)); sp.position.set(x, 4.95, 0.6); g.add(sp); }
  // stanchions, the bouncer, a tag
  for (const x of [3.3, 5.9]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 1.0, 8), lam(0xc9a227)); post.position.set(x, 0.5, 1.5); g.add(post); }
  const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.6, 6), lam(0x8b0000)); rope.rotation.z = Math.PI / 2; rope.position.set(4.6, 0.85, 1.5); g.add(rope);
  const bouncer = makePerson({ build: 'classic', skin: 0xd9a77e, hairStyle: 'buzz', hair: 0x3b2a20, coat: 0x111111, pants: 0x1e1e22, hat: 'none', scarf: false, mitten: 0x111111 }); bouncer.position.set(5.6, 0.1, 0.9); bouncer.rotation.y = -0.4; bouncer.scale.setScalar(1.12); g.add(bouncer); SK.bouncer = bouncer;
  const tag = nameSprite('Scorekeepers', 'Line or skip ($15)'); tag.scale.set(3.4, 0.85, 1); tag.position.set(4.6, 5.9, 0.8); g.add(tag);
  // the line: from the rope down the Maynard sidewalk, away from the door
  const ux = a.nz, uz = -a.nx, P = (lx, lz) => [a.px + ux * lx + a.nx * lz, a.pz + uz * lx + a.nz * lz];
  SK.door = (() => { const [x, z] = P(4.6, 1.0); return { x, z }; })();
  const slots = []; for (let i = 0; i < 30; i++) slots.push(P(3.0 - i * 0.92, 1.9 + (i % 2) * 0.25)); SK.slots = slots;
  for (let i = 0; i < 24; i++) { const pm = makePerson(randomLook(1500 + i)); pm.position.set(slots[i][0], stadiumH(slots[i][0], slots[i][1]), slots[i][1]); scene.add(pm); SK.line.push({ mesh: pm, slot: i }); }
  interactables.push({ x: SK.door.x, z: SK.door.z, r: 2.6, label: 'Talk to the bouncer at Scorekeepers', act: skChoice });
  landmarks['Scorekeepers'] = { x: SK.door.x, z: SK.door.z, biz: true };
  // quick-cash job board in the window: hand out Skeeps flyers around Maynard and State
  { const [jx, jz] = P(-4.1, 1.4); interactables.push({ x: jx, z: jz, r: 2.2, label: 'Hand out Scorekeepers flyers ($2 each)', act: () => startJob('flyers') }); }
  buildScorekeepersInside(a);
}
function skChoice() {
  if (SK.queued >= 0) { toast('Bouncer: You’re in line, hang tight.'); return; }
  state = 'choice'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  $('#choiceT').textContent = 'Scorekeepers'; $('#choiceB').textContent = `Bouncer: "Line's down the block, Skeeps is packed. Fifteen bucks and you skip it." You have $${cash}.`;
  netRestore(); $('#chSkip').textContent = 'Skip the line ($15)'; $('#chLine').onclick = skJoin; $('#chSkip').onclick = skSkip; $('#choice').classList.remove('hide');
}
function skJoin() { act('sk_line'); closeChoice(); $('#chLine').onclick = joinLine; $('#chSkip').onclick = skipLine;
  const n = SK.line.length; SK.queued = n; const s = SK.slots[Math.min(n, SK.slots.length - 1)]; me.pos.set(s[0], stadiumH(s[0], s[1]), s[1]); cam.snap = true; SK.qT = 2.2; toast('You got in the Skeeps line. It moves every couple of seconds. Stay in your spot!', 4); }
function skSkip() { act('sk_skip'); closeChoice(); $('#chLine').onclick = joinLine; $('#chSkip').onclick = skipLine;
  if (cash < 15) { toast('Bouncer: "No cash, no skip." Get in line, or grab a quick job for some cash.', 4); return; }
  setCash(cash - 15); toast('You hand the bouncer $15. "Go ahead." ($' + cash + ' left)', 3.5); setTimeout(() => enterRoom(SK.room), 900); }
function updateSkLine(dt) {
  if (!SK.at) return; const dm = Math.hypot(me.pos.x - SK.at.px, me.pos.z - SK.at.pz); if (dm > 160 && SK.queued < 0) return;
  for (const q of SK.line) { const s = SK.slots[q.slot]; q.mesh.position.x += (s[0] - q.mesh.position.x) * Math.min(1, dt * 3); q.mesh.position.z += (s[1] - q.mesh.position.z) * Math.min(1, dt * 3); q.mesh.rotation.y = Math.atan2(SK.door.x - q.mesh.position.x, SK.door.z - q.mesh.position.z); if (dm < 60) animatePerson(q.mesh, Math.hypot(s[0] - q.mesh.position.x, s[1] - q.mesh.position.z) > 0.1 ? 1.2 : 0, dt, 'walk'); }
  if (SK.queued >= 0) { const s = SK.slots[Math.min(SK.queued, SK.slots.length - 1)];
    if (Math.hypot(me.pos.x - s[0], me.pos.z - s[1]) > 3.5) { SK.queued = -1; toast('You left the line.'); return; }
    if ((SK.qT -= dt) < 0) { SK.qT = 2.2; const front = SK.line.find(q => q.slot === 0); SK.line.forEach(q => q.slot--); if (front) { front.slot = SK.line.length; const b = SK.slots[Math.min(front.slot, SK.slots.length - 1)]; front.mesh.position.set(b[0], 0, b[1]); }
      SK.queued--; if (SK.queued <= 0) { SK.queued = -1; toast('Bouncer checks your ID. "You’re good. Have fun."', 3); setTimeout(() => enterRoom(SK.room), 800); }
      else { const t = SK.slots[SK.queued]; me.pos.set(t[0], me.pos.y, t[1]); toast(`${SK.queued} people ahead of you.`, 2); } } }
}
function buildScorekeepersInside(at) {
  const W = 24, L = 18, H = 5.2;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#1c1414'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 8; x < w; x += 16) { c.fillStyle = `rgb(${70 + Math.random() * 20},${34 + Math.random() * 10},${28 + Math.random() * 8})`; c.fillRect(x + 1, y + 1, 14, 6); } c.fillStyle = '#0d0d0d'; c.fillRect(0, h * 0.62, w, h * 0.38); c.fillStyle = '#b3121f'; c.fillRect(0, h * 0.62, w, 3); });
  const r = roomShell('Scorekeepers', 4600, -3200, W, L, H, wt, 0x2a2420, 0x111111); r.noList = true;
  r.name = 'Scorekeepers'; r.at = at; r.hemi = 0.62; r.amb = 0.22; r.spawn = [W / 2 - 2, L / 2 - 2, Math.PI * 1.15]; r.camDist = 3.2; r.hello = 'Scorekeepers. Cheap drinks, sticky floors, the game on every TV and a packed dance floor upstairs and down.'; r.bye = 'Back out onto Maynard.'; SK.room = r;
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  // the bar along the left wall
  const bar = new THREE.Mesh(new THREE.BoxGeometry(1, 1.1, 12), lam(0x3a2414)); bar.position.set(-W / 2 + 2.4, 0.55, 0); g.add(bar); boxSolid(r, -W / 2 + 1.9, -6, -W / 2 + 2.9, 6, 1.15);
  const btop = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.07, 12.2), lam(0x150c06)); btop.position.set(-W / 2 + 2.4, 1.13, 0); g.add(btop);
  const shelf = textPanel(11, 1.2, '', '#1a0f08', '#fff'); shelf.material.map = canvasTex(512, 56, (c, w, h) => { c.fillStyle = '#1a0f08'; c.fillRect(0, 0, w, h); for (let i = 0; i < 64; i++) { c.fillStyle = ['#7a4a1a', '#2e6b3a', '#c49a6c', '#e9e3c9', '#7fb3d5', '#b3121f'][i % 6]; const hh = 14 + (i * 37 % 16); c.fillRect(4 + i * 7.9, 40 - hh, 5, hh); } c.fillStyle = '#4a2a14'; c.fillRect(0, 40, w, 4); }); shelf.position.set(-W / 2 + 0.06, 2.0, 0); shelf.rotation.y = Math.PI / 2; g.add(shelf);
  for (const z of [-4, 2]) { const b = makePerson({ build: 'slim', skin: SKINS[Math.floor(Math.random() * 6)], hairStyle: z < 0 ? 'long' : 'short', hair: 0x3b2a20, coat: 0x111111, pants: 0x111111, hat: 'none', scarf: false, mitten: 0x111111 }); b.position.set(-W / 2 + 1.3, 0, z); b.rotation.y = Math.PI / 2; g.add(b); r.people.push({ mesh: b, mode: 'walk', ph: z }); }
  // TVs with the game all around
  for (const [x, z, ry] of [[-6, -L / 2 + 0.06, 0], [0, -L / 2 + 0.06, 0], [6, -L / 2 + 0.06, 0], [W / 2 - 0.06, -4, -Math.PI / 2], [W / 2 - 0.06, 3, -Math.PI / 2], [-W / 2 + 0.06, -6.5, Math.PI / 2]]) { const tv = textPanel(1.9, 1.05, 'MICH 30  OSU 24', '#0a2a5a', '#ffcb05', '700 50px Oswald, Impact, sans-serif'); tv.position.set(x, 3.0, z); tv.rotation.y = ry; g.add(tv); }
  const ne = textPanel(5, 1.1, 'SKEEPS', 'rgba(0,0,0,0)', '#ff3d4d', 'italic 700 110px Georgia, serif'); ne.material.transparent = true; ne.position.set(2, 3.6, L / 2 - 0.06); ne.rotation.y = Math.PI; g.add(ne);
  // ground-floor dance floor with light-up tiles
  const tiles = []; for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) { const t = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), new THREE.MeshBasicMaterial({ color: 0x220022, toneMapped: false })); t.rotation.x = -Math.PI / 2; t.position.set(-3 + i * 1.2, 0.08, 1 + j * 1.2); g.add(t); tiles.push(t); }
  // the second level: a raised platform across the back with stairs and a rail, more dancing up there
  const PH = 1.7, pz0 = -L / 2, pz1 = -L / 2 + 5.5;
  const plat = new THREE.Mesh(new THREE.BoxGeometry(W - 6, PH, pz1 - pz0), lam(0x1a1412)); plat.position.set(3, PH / 2, (pz0 + pz1) / 2); g.add(plat); stepSolid(r, -6, pz0, W / 2, pz1, PH);
  for (let k = 0; k < 5; k++) { const st = new THREE.Mesh(new THREE.BoxGeometry(2.2, PH * (k + 1) / 5, 0.4), lam(0x2a201c)); st.position.set(-4.7, PH * (k + 1) / 10, pz1 + 2.0 - k * 0.4); g.add(st); stepSolid(r, -5.8, pz1 + 1.8 - k * 0.4, -3.6, pz1 + 2.2 - k * 0.4, PH * (k + 1) / 5); }
  const rail = new THREE.Mesh(new THREE.BoxGeometry(W / 2 + 3.4, 0.06, 0.06), lam(0xc9a227)); rail.position.set((-3.4 + W / 2) / 2, PH + 1.0, pz1); g.add(rail);
  for (let i = 0; i < 6; i++) { const t = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), new THREE.MeshBasicMaterial({ color: 0x220022, toneMapped: false })); t.rotation.x = -Math.PI / 2; t.position.set(0 + i * 1.6, PH + 0.02, -L / 2 + 2.8); g.add(t); tiles.push(t); }
  const lights = []; for (const [c, x, z] of [[0xff2d55, -1, 2], [0x2d7bff, 3, 3], [0xffcb05, 5, -6], [0xaa33ff, -2, -6]]) { const l = new THREE.PointLight(c, 14, 12, 1.6); l.position.set(x, H - 0.4, z); g.add(l); lights.push(l); }
  r.tick = (dt, t) => { const beat = Math.floor(t * 2.2); tiles.forEach((tl, i) => tl.material.color.setHex([0xff2d55, 0x2d7bff, 0xffcb05, 0xaa33ff, 0x00e5ff, 0x220022][(i * 7 + beat) % 6])); lights.forEach((l, i) => { l.intensity = 10 + 10 * Math.max(0, Math.sin(t * 6.6 + i * 1.7)); }); };
  // the crowd: at the bar, on both dance floors, around the tables
  const N = quality === 'high' ? 34 : 18;
  for (let i = 0; i < N; i++) { const pm = makePerson(randomLook(1600 + i)); let x, y = 0, z, mode = 'celebrate';
    if (i < 6) { x = -W / 2 + 3.6; z = -5 + i * 2; mode = 'walk'; pm.rotation.y = -Math.PI / 2; } else if (i < 6 + N * 0.45) { x = -3 + Math.random() * 6.5; z = 1 + Math.random() * 4.4; } else if (i < N - 4) { x = -1 + Math.random() * 10; z = -L / 2 + 1.4 + Math.random() * 3; y = PH; } else { x = 6 + Math.random() * 4; z = 3 + Math.random() * 4; mode = 'walk'; }
    pm.position.set(x, y, z); if (mode === 'celebrate') pm.rotation.y = Math.random() * 6; g.add(pm); r.people.push({ mesh: pm, mode, ph: Math.random() * 6 }); }
  interactables.push({ x: r.x + W / 2 - 2, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z + 3.4, r: 1.6, label: 'Buy a beer ($4)', act: () => { if (cash < 4) return toast('Not enough cash. Grab a quick job: flyers out front, shoveling on Greenwood.', 3.5); setCash(cash - 4); act('sk_beer'); drink('A $4 Skeeps beer in a plastic cup. Cheap and cold.'); } });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z + 0.6, r: 1.6, label: 'Buy a pitcher for the group ($12)', act: () => { if (cash < 12) return toast('A pitcher is $12. Not enough cash.', 3); setCash(cash - 12); act('sk_beer'); drink('You bring a pitcher back to the group. Everyone cheers your name.'); } });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z - 2.4, r: 1.4, label: 'Ask for a water (free)', act: drinkWater });
  interactables.push({ x: r.x + 0, z: r.z + 3, r: 3.2, label: 'Dance', act: () => { me.danceT = 6; act('sk_dance'); toast(['The DJ drops Mr. Brightside. The whole floor screams the words.', 'You dance under the flashing lights. Someone spills on your shoes.', 'Sweet Caroline. BAH BAH BAH.'][Math.floor(Math.random() * 3)], 4); } });
  interactables.push({ x: r.x + 4, z: r.z - L / 2 + 2.8, r: 3.4, anyY: true, label: 'Dance upstairs', act: () => { me.danceT = 6; act('sk_dance'); toast('Up on the second level, looking down on the crowd. Everyone is jumping.', 4); } });
}
// ---- quick cash jobs: a few short checkpoint runs that pay per stop
const JOBS = {
  flyers: { name: 'Skeeps flyers', each: 2, n: 6, limit: 75, start: 'Hand a flyer to someone at each yellow ring around Maynard and State. $2 each.', step: ['“Thursday at Skeeps? Maybe.”', '“Cheap pitchers? I’m in.”', 'They take the flyer and keep walking.', '“My roommate works the door there.”', '“Skeeps? Every weekend.”', '“See you in line.”'],
    pts: () => { const out = []; for (let i = 0; i < 6; i++) { const q = pathPointNear(18 + i * 6, 70 + i * 8); if (q) out.push({ x: q.x, z: q.z }); } return out; } },
  shovel: { name: 'Shovel the walks', each: 3, n: 5, limit: 75, start: 'Shovel the front walks on Greenwood. Run to each yellow ring. $3 a walk.', step: ['Walk shoveled.', 'You clear the steps too.', 'Someone on the porch tosses you a thumbs up.', 'Snow flies. Walk clear.', 'Last one, done.'],
    pts: () => { const ps = (GW.porches || []).slice().sort(() => Math.random() - 0.5).slice(0, 5); ps.sort((a, b) => Math.hypot(a.yard.x - me.pos.x, a.yard.z - me.pos.z) - Math.hypot(b.yard.x - me.pos.x, b.yard.z - me.pos.z)); return ps.map(p => ({ x: p.yard.x, z: p.yard.z })); } },
  cans: { name: 'Block party cleanup', each: 1, n: 10, limit: 70, start: 'Pick up empty cans along Greenwood. $1 a can from the Supreme Chancellor.', step: ['Can.', 'Another can.', 'Two cans stuck together.', 'A can in a snowbank.', 'Can.', 'Half-full. Gross.', 'Can.', 'Can under a porch step.', 'Can.', 'Last can.'],
    pts: () => { const out = []; for (let i = 0; i < 10; i++) { const k = Math.floor(Math.random() * (GW_ROAD.length / 2 - 1)), t = Math.random(), x = GW_ROAD[2 * k] + (GW_ROAD[2 * k + 2] - GW_ROAD[2 * k]) * t + (Math.random() - 0.5) * 10, z = GW_ROAD[2 * k + 1] + (GW_ROAD[2 * k + 3] - GW_ROAD[2 * k + 1]) * t + (Math.random() - 0.5) * 10; out.push({ x, z }); }
      let cx = me.pos.x, cz = me.pos.z; const o = []; while (out.length) { let bi = 0, bd = 1e9; out.forEach((q, i) => { const d = Math.hypot(q.x - cx, q.z - cz); if (d < bd) { bd = d; bi = i; } }); const q = out.splice(bi, 1)[0]; o.push(q); cx = q.x; cz = q.z; } return o; } },
};
function startJob(k) { const J = JOBS[k];
  if (dash.on) return toast('Finish what you are doing first.'); const pts = J.pts(); if (pts.length < 2) return toast('No work right now. Try again in a minute.');
  dash.kind = 'job'; dash.job = J; dash.jobK = k; dash.earned = 0; dash.cps = pts.map((q, i) => ({ x: q.x, z: q.z, name: J.name })); dash.limit = J.limit; dash.i = 0; dash.t = 0; dash.on = true;
  if (!dash.ring) { dash.ring = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.22, 8, 32), new THREE.MeshBasicMaterial({ color: MAIZE })); scene.add(dash.ring); }
  dash.ring.visible = true; dash.routeFor = -1; dash.routeT = 0; act('job_' + k); toast(J.start + ` ${J.limit} s on the clock.`, 5); $('#dash').classList.remove('hide');
}
function jobTick(c, d) { const J = dash.job;
  $('#dash').innerHTML = `${Math.max(0, dash.limit - dash.t).toFixed(0)}s<small>${J.name} · ${dash.i + 1}/${dash.cps.length} · ${Math.round(d)} m · $${dash.earned} earned</small>`;
  const end = (msg) => { dash.on = false; dash.ring.visible = false; showRoute(null); if (dash.earned) setCash(cash + dash.earned); toast(msg, 5); act('job_done'); const n = store.get('mq.jobs', 0) + 1; store.set('mq.jobs', n); if (n === 5) { achieved.add('Hustler: 5 quick jobs'); store.set('mq.ach', [...achieved]); } setTimeout(() => $('#dash').classList.add('hide'), 4000); };
  if (dash.t > dash.limit) return end(`Time’s up. You made $${dash.earned}. ($${cash + dash.earned} total)`);
  if (d < 3.2) { dash.earned += J.each; toast(J.step[dash.i % J.step.length] + `  +$${J.each}`, 1.6); dash.i++; if (dash.i >= dash.cps.length) end(`${J.name} done! +$${dash.earned}. Go buy a beer.`); }
}

// ---- Recruiting night at Pizza House: Gilded Squirrel Partners (a made-up bank). Impress three bankers for a $1,000 signing bonus, or drink too much and get blacklisted.
const RN = { bank: 'Gilded Squirrel Partners', rec: [], need: [2, 2, 2] };
const NET_Q = [
  [ // the analyst-turned-associate: fit and basics
    ['Why banking?', ['I want to learn fast and work on live deals with a great team.', 'Honestly? The bottle service.', 'My dad said I had to.']],
    ['Walk me through a DCF.', ['Project free cash flows, discount them at WACC, add a discounted terminal value.', 'Add up five years of revenue and multiply by ten.', 'It’s like a DFC but for companies.']],
    ['What’s enterprise value?', ['Equity value plus net debt, roughly. What the whole business is worth.', 'Market cap times two.', 'The value of the Enterprise. From Star Trek.']],
    ['Tell me about yourself.', ['Econ at Michigan, ran a stock pitch club, interned in corporate finance. Here’s why that leads to banking.', 'I’m a Scorpio and I go to Skeeps on Thursdays.', 'Where do I start. I was born in—']],
  ],
  [ // the VP: technicals
    ['Depreciation goes up by $10 with a 40% tax rate. What happens to cash?', ['Cash goes up $4: net income drops $6, but you add back the $10.', 'Cash goes down $6, the same as net income.', 'Cash goes up $10, since depreciation is added back.']],
    ['If interest rates rise, what happens to a DCF value?', ['It goes down: a higher discount rate shrinks present values.', 'It goes up: future cash flows grow faster.', 'No change: rates only matter for the debt.']],
    ['Why would a company issue debt instead of equity?', ['Debt is cheaper, interest is tax-deductible, and it doesn’t dilute owners.', 'Equity is cheaper because shareholders aren’t paid back.', 'Debt raises the share count less than a stock issue does.']],
    ['How do you value a company with negative earnings?', ['Use revenue or EBITDA multiples or a DCF, not P/E.', 'Use a P/E multiple on next year’s earnings.', 'Use book value only; nothing else works.']],
  ],
  [ // the managing director: hard
    ['$100 EBITDA, trades at 8x, $300 of net debt. What’s the equity value?', ['$500', '$800', '$1,100']],
    ['A company buys a $100 machine with cash. Walk me through the three statements on day one.', ['No income statement change. Cash down $100, PP&E up $100. Cash flow: $100 out in investing.', 'Net income drops $100 and cash drops $100 in operating.', 'Cash down $100 in financing, PP&E up $100.']],
    ['Why should we hire you over the Ross kid behind you?', ['I know your recent deals, I’m prepared, and I will outwork anyone on the team.', 'Honestly, I’ve applied everywhere, so I’ll take whatever comes.', 'I have the highest GPA in my section.']],
    ['An LBO: what makes a good candidate?', ['Steady cash flow, low capex, room for debt and a clear way to exit.', 'Fast growth and heavy capex, so the debt funds expansion.', 'A company that already has lots of debt, so the deal is cheaper.']],
  ],
];
function netBlack() { const t = store.get('mq.blacklist', 0); return t && Date.now() - t < 10 * 60 * 1000; }
function buildNetworking(r, W, L) {
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const ban = textPanel(4.6, 0.8, 'GILDED SQUIRREL PARTNERS · RECRUITING NIGHT', '#0b2240', '#e7c766', '700 30px Oswald, Impact, sans-serif'); ban.position.set(3.2, 2.85, -1.6); g.add(ban);
  const sq = textPanel(0.8, 0.8, '🐿', 'rgba(0,0,0,0)', '#e7c766', '64px serif'); sq.material.transparent = true; sq.position.set(0.5, 2.85, -1.58); g.add(sq);
  for (const [x, z] of [[3.3, 1.6]]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.05, 16), lam(0x222222)); t.position.set(x, 1.05, z); g.add(t); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.05, 6), lam(0x333333)); l.position.set(x, 0.52, z); g.add(l); boxSolid(r, x - 0.45, z - 0.45, x + 0.45, z + 0.45, 1.05); }
  // the open bar: free, and that's the trap
  const ob = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.95, 0.6), lam(0xf2f2ee)); ob.position.set(-3.3, 0.47, 1.4); g.add(ob); boxSolid(r, -4.1, 1.1, -2.5, 1.7, 0.95);
  for (let i = 0; i < 6; i++) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.3, 8), lam([0x2e6b3a, 0x6b1a2a, 0xc49a6c][i % 3])); b.position.set(-3.9 + i * 0.23, 1.1, 1.3); g.add(b); }
  const obs = textPanel(1.6, 0.3, 'OPEN BAR', '#0b2240', '#e7c766', '700 40px Oswald, Impact, sans-serif'); obs.position.set(-3.3, 0.6, 1.71); g.add(obs);
  const suit = [{ coat: 0x1d2433, pants: 0x1d2433 }, { coat: 0x2b2f36, pants: 0x2b2f36 }, { coat: 0x111418, pants: 0x111418 }];
  const roles = [['Associate', 'Jordan'], ['VP', 'Morgan'], ['Managing Director', 'Whitaker']], spots = [[2.4, 0.6, 2.6], [4.3, 1.2, -1.9], [3.0, 2.9, 3.6]];
  roles.forEach(([role, nm], i) => { const [x, z, ry] = spots[i]; const m = makePerson({ build: 'classic', skin: [0xf1cfb4, 0x8d5a3b, 0xe0b48f][i], hairStyle: i === 1 ? 'long' : 'short', hair: [0x3b2a20, 0x161210, 0xa8a8a8][i], ...suit[i], hat: 'none', scarf: false, mitten: suit[i].coat });
    m.position.set(x, 0, z); m.rotation.y = ry; g.add(m); r.people.push({ mesh: m, mode: 'walk', ph: i });
    const tag = nameSprite(nm + ' · ' + role, 'Gilded Squirrel Partners'); tag.scale.set(2.4, 0.6, 1); tag.position.set(x, 2.35, z); g.add(tag);
    RN.rec.push({ role, nm, pts: 0, out: false, done: false });
    interactables.push({ x: r.x + x, z: r.z + z, r: 1.6, label: `Network with ${nm} (${role})`, act: () => netTalk(i) }); });
  interactables.push({ x: r.x - 3.3, z: r.z + 2.2, r: 1.5, label: 'Open bar (free)', act: () => { act('net_bar'); drink(['Free beer from the open bar. Gilded Squirrel is paying.', 'The bartender pours you a glass of red. Free.', 'Free drinks. The recruiters are watching, though.'][Math.floor(Math.random() * 3)]); } });
}
function netAsk(i, q, done) {
  state = 'choice'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  const R = RN.rec[i], [qq, ans] = q, order = [0, 1, 2].sort(() => Math.random() - 0.5), btn = [$('#chLine'), $('#chSkip'), $('#chNo')];
  $('#choiceT').textContent = `${R.nm} · ${R.role}`; $('#choiceB').textContent = `“${qq}”`;
  order.forEach((ai, k) => { btn[k].textContent = ans[ai]; btn[k].onclick = () => { closeChoice(); netRestore(); done(ai === 0); }; });
  $('#choice').classList.remove('hide');
}
function netRestore() { $('#chLine').textContent = 'Get in line (free, about 30 s)'; $('#chSkip').textContent = 'Skip the line ($20)'; $('#chNo').textContent = 'Never mind'; $('#chLine').onclick = joinLine; $('#chSkip').onclick = skipLine; $('#chNo').onclick = closeChoice; }
function netTalk(i) { act('networking'); const R = RN.rec[i];
  if (store.get('mq.offer', 0)) return toast(`${R.nm}: “Welcome to the team. See you in New York in June. Bring a charger.”`, 4.5);
  if (netBlack()) return toast(`${R.nm} looks right through you. Word travels fast: you’re blacklisted at Gilded Squirrel. (Try again in a few minutes.)`, 5);
  if (BUZZ.lvl >= 3) { store.set('mq.blacklist', Date.now()); RN.rec.forEach(q => { q.pts = 0; q.out = false; q.done = false; }); achieved.add('Blacklisted'); store.set('mq.ach', [...achieved]); act('blacklisted');
    return toast(`You slur “sooo… what’s a DCF” at ${R.nm} and spill on their shoes. Every Gilded Squirrel banker is told within the minute. BLACKLISTED.`, 6.5); }
  if (R.out) return toast(`${R.nm}: “Great chatting. We’ll be in touch.” (They will not be in touch.)`, 4);
  if (R.done) return toast(`${R.nm}: “Really enjoyed it. Go talk to the ${i < 2 ? RN.rec[i + 1].role : 'team'}.”`, 3.5);
  if (i > 0 && !RN.rec[i - 1].done) return toast(`${R.nm} is deep in conversation. Impress the ${RN.rec[i - 1].role} (${RN.rec[i - 1].nm}) first.`, 4);
  if (!R.shot) { R.shot = true; const D = [['“Grab a beer with me first. Open bar, it’s on the firm.”', 'Take the beer', 'You crack a beer with ' + R.nm + '. “Love it.”', 1],
      ['“I’m getting a whiskey. You want one? Neat?”', 'Take the whiskey', R.nm + ' clinks your glass. “Atta kid.” It burns on the way down.', 1],
      ['“Before we talk: take a shot with us. Team tradition.”', 'Take the shot', 'You take the shot. ' + R.nm + ' laughs. “Okay, okay.” The room tilts a little.', 2]][i];
    state = 'choice'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock(); $('#choiceT').textContent = `${R.nm} · ${R.role}`; $('#choiceB').textContent = D[0];
    const b = [$('#chLine'), $('#chSkip'), $('#chNo')]; b[0].textContent = D[1]; b[1].textContent = '“I’m good, but I’ll grab a water with you.”'; b[2].textContent = 'Walk away';
    b[0].onclick = () => { closeChoice(); netRestore(); BUZZ.lvl = Math.min(5, BUZZ.lvl + D[3]); act('net_drink'); toast(D[2], 4); };
    b[1].onclick = () => { closeChoice(); netRestore(); toast(`${R.nm} nods. “Smart. Most kids say yes.” Talk to ${R.nm} again.`, 3.5); };
    b[2].onclick = () => { closeChoice(); netRestore(); }; $('#choice').classList.remove('hide'); return; }
  const pool = NET_Q[i], used = R.used || (R.used = []); const left = pool.map((q, k) => k).filter(k => !used.includes(k)); const k = left[Math.floor(Math.random() * left.length)]; used.push(k);
  netAsk(i, pool[k], ok => {
    if (BUZZ.lvl >= 2 && Math.random() < 0.5) ok = false; // tipsy: you blank on it half the time
    if (!ok) { R.out = true; return toast(`${R.nm}’s smile freezes for half a second. “Interesting. Well, thanks for coming out.” You’re out with the ${R.role}.`, 5); }
    R.pts++; if (R.pts < RN.need[i]) return toast(`${R.nm}: “Nice.” They lean in. One more question. Talk to ${R.nm} again.`, 3.5);
    R.done = true; act('net_impress');
    if (i < 2) return toast(`${R.nm}: “I like you. Go meet ${RN.rec[i + 1].nm}, our ${RN.rec[i + 1].role}. I’ll put in a word.”`, 4.5);
    store.set('mq.offer', 1); setCash(cash + 1000); achieved.add('Offer from Gilded Squirrel'); store.set('mq.ach', [...achieved]); act('net_offer');
    toast(`${R.nm} shakes your hand. “We want you. Summer analyst offer, $1,000 signing bonus.” +$1,000!`, 7); });
}
function buildNPCs() {
  const N = quality === 'high' ? 34 : 18;
  for (let i = 0; i < N; i++) {
    const mesh = makePerson(randomLook(i + 11)); mesh.traverse(o => { if (o.isMesh) o.castShadow = quality === 'high'; }); scene.add(mesh);
    const n = { mesh, i, name: NPC_FIRST[i % NPC_FIRST.length], speed: 1.15 + hash(i * 13) * 0.5, x: 0, z: 0, pi: 0, si: 0, dir: 1, side: 0, pause: 0, off: true, line: 0 };
    npcs.push(n); placeNPC(n, 0, 160);
  }
  // Deef: light skin, brown hair, maize-and-blue, with a tin of cookies by the Diag boards
  deef = { mesh: makePerson({ build: 'classic', skin: 0xf3d2b8, hairStyle: 'short', hair: 0x6b4428, coat: NAVY, pants: 0x3c5a80, hat: 'none', scarf: true, mitten: MAIZE }), x: 26, z: 24, face: 0 };
  scene.add(deef.mesh); deef.mesh.position.set(deef.x, stadiumH(deef.x, deef.z), deef.z);
  const tag = nameSprite('Deef', 'Cookies on the Diag'); tag.scale.set(2.6, 0.65, 1); tag.position.set(deef.x, 2.55, deef.z); scene.add(tag);
  const tin = new THREE.Group(); const L = c => new THREE.MeshLambertMaterial({ color: c });
  const box = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.08, 20), L(0xb22222)); tin.add(box);
  for (let k = 0; k < 6; k++) { const ck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.02, 12), L(0xc58a45)); ck.position.set(Math.cos(k) * 0.11, 0.05, Math.sin(k) * 0.11); tin.add(ck); }
  tin.position.set(0, -0.34, 0.12); deef.mesh.userData.elbows[0].add(tin);
  interactables.push({ x: deef.x, z: deef.z, r: 3, label: 'Talk to Deef', act: talkDeef });
  landmarks['Deef \u{1F36A}'] = { x: deef.x, z: deef.z, minor: true };
}
const DEEF_LINES = [
  'Hey! I’m Deef. Want a cookie? Chocolate chip, baked them this morning.',
  'Back again? Fine, one more cookie. Don’t tell the squirrels.',
  'That’s cookie number {n}. You might have a problem. Here you go.',
  'Go Blue! Cookie for the road. The Big House is southwest of here.',
];
function talkDeef() { act('deef_cookie');
  if (deefCool > 0) { toast('Deef: Easy, I’m still unwrapping the next batch. Come back in a sec.'); return; }
  cookies++; store.set('mq.cookies', cookies); deefCool = 8;
  const line = DEEF_LINES[Math.min(cookies - 1, DEEF_LINES.length - 1)].replace('{n}', cookies);
  toast('Deef: ' + line + '   (Cookies: ' + cookies + ')', 5);
  if (!achieved.has('Deef’s cookie')) { achieved.add('Deef’s cookie'); store.set('mq.ach', [...achieved]); }
  giveCookie(); if (typeof missionEvent === 'function') missionEvent('cookie');
}
function giveCookie() {
  if (!cookieHand) { cookieHand = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.022, 14), new THREE.MeshLambertMaterial({ color: 0xc58a45 })); cookieHand.rotation.x = Math.PI / 2; }
  const el = me.mesh && me.mesh.userData.elbows && me.mesh.userData.elbows[1]; if (el) { cookieHand.position.set(0, -0.4, 0.06); el.add(cookieHand); }
  cookieHand.visible = true; cookieT = 25;
}
function talkTo(n) {
  n.pause = 4; n.line = (n.line + 1 + Math.floor(Math.random() * 3)) % NPC_LINES.length;
  toast(n.name + ': ' + NPC_LINES[n.line], 4.5); if (typeof missionEvent === 'function') missionEvent('talk');
}
const _np = new THREE.Vector3();
function updateNPCs(dt) {
  updateGreenwood(dt); updateSammi(dt);
  if (deefCool > 0) deefCool -= dt;
  if (cookieT > 0) { cookieT -= dt; if (cookieT <= 0 && cookieHand) cookieHand.visible = false; }
  let best = null, bd = 2.6;
  for (const n of npcs) {
    const dPl = Math.hypot(n.x - me.pos.x, n.z - me.pos.z);
    if (n.off || dPl > 210) { placeNPC(n, 90, 180); continue; }
    const p = paths[n.pi]; let moving = false;
    if (n.pause > 0) n.pause -= dt;
    else {
      // target: next vertex in the walking direction
      const ti = n.dir > 0 ? n.si + 1 : n.si; const tx = p[ti * 2], tz = p[ti * 2 + 1];
      const dx = tx - n.x, dz = tz - n.z, d = Math.hypot(dx, dz);
      if (d < 0.4 || tx === undefined) {
        // advance segment; at the end of a path, hop onto a connecting path or turn around
        if (n.dir > 0 && n.si + 2 < p.length / 2) n.si++;
        else if (n.dir < 0 && n.si > 0) n.si--;
        else { const q = connectAt(n.x, n.z, n.pi); if (q) { n.pi = q.pi; n.si = q.si; n.dir = q.dir; } else n.dir = -n.dir; if (Math.random() < 0.25) n.pause = 1 + Math.random() * 3; }
      } else {
        const st = Math.min(d, n.speed * dt); const nx = n.x + dx / d * st, nz = n.z + dz / d * st;
        if (Math.hypot(nx - me.pos.x, nz - me.pos.z) > 0.9) { n.x = nx; n.z = nz; moving = true; }
        let a = Math.atan2(dx, dz) - n.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); n.mesh.rotation.y += a * Math.min(1, dt * 6);
      }
    }
    if (n.pause > 0 && dPl < 4) { let a = Math.atan2(me.pos.x - n.x, me.pos.z - n.z) - n.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); n.mesh.rotation.y += a * Math.min(1, dt * 5); }
    const vis = dPl < 170; n.mesh.visible = vis; if (!vis) continue;
    // offset sideways from the path centre line so people don't walk single file
    const p2 = paths[n.pi], ti = Math.min(n.si + 1, p2.length / 2 - 1); const sx = p2[ti * 2] - p2[n.si * 2], sz = p2[ti * 2 + 1] - p2[n.si * 2 + 1], sl = Math.hypot(sx, sz) || 1;
    const ox = n.x - sz / sl * n.side, oz = n.z + sx / sl * n.side;
    n.mesh.position.set(ox, stadiumH(ox, oz), oz);
    if (n.hitT > 0) n.hitT -= dt;
    if (dPl < 80) animatePerson(n.mesh, moving ? n.speed : 0, dt, n.hitT > 0 ? 'celebrate' : 'walk');
    if (dPl < bd) { bd = dPl; best = n; }
  }
  if (deef) {
    const dd = Math.hypot(deef.x - me.pos.x, deef.z - me.pos.z);
    if (dd < 90) { const want = dd < 8 ? Math.atan2(me.pos.x - deef.x, me.pos.z - deef.z) : 0; let a = want - deef.mesh.rotation.y; a = Math.atan2(Math.sin(a), Math.cos(a)); deef.mesh.rotation.y += a * Math.min(1, dt * 4); animatePerson(deef.mesh, 0, dt, dd < 4 && deefCool > 6 ? 'highfive' : 'walk'); }
  }
  const has = interactables.includes(talkAct);
  if (best && Math.hypot(deef.x - me.pos.x, deef.z - me.pos.z) > 3) { talkAct.target = best; talkAct.x = me.pos.x; talkAct.z = me.pos.z; talkAct.label = 'Talk to ' + best.name; if (!has) interactables.push(talkAct); }
  else if (has) interactables.splice(interactables.indexOf(talkAct), 1);
}
function connectAt(x, z, notPi) {
  for (let k = 0; k < 400; k++) {
    const pi = Math.floor(Math.random() * paths.length); if (pi === notPi) continue; const p = paths[pi]; if (!p || p.length < 4) continue; const m = p.length / 2;
    if (Math.hypot(p[0] - x, p[1] - z) < 3) return { pi, si: 0, dir: 1 };
    if (Math.hypot(p[(m - 1) * 2] - x, p[(m - 1) * 2 + 1] - z) < 3) return { pi, si: m - 2, dir: -1 };
  }
  return null;
}

// ---------------------------------------------------------------------
// Real campus businesses (OpenStreetMap): storefront signs, awnings, and something to do
// ---------------------------------------------------------------------
const BIZ_STYLE = {
  food: { bg: '#7a1f1f', fg: '#fff3d6', aw: 0x8e2a22 }, coffee: { bg: '#3b2a20', fg: '#f3e2c4', aw: 0x4a3426 }, sweet: { bg: '#f4d8e4', fg: '#6a1f45', aw: 0xd77fa1 },
  bar: { bg: '#1f3b2c', fg: '#f1d48a', aw: 0x24452f }, bank: { bg: '#f2f2f2', fg: '#123a6b', aw: 0x2c4f7c }, books: { bg: '#2c3e50', fg: '#f6e7c1', aw: 0x2f4a3a },
  show: { bg: '#111', fg: '#ffcb05', aw: 0x7a0f14 }, grocery: { bg: '#fff', fg: '#b3261e', aw: 0xc23b2e }, shop: { bg: '#00274c', fg: '#ffcb05', aw: 0x1f4f7a },
};
const BIZ_DO = {
  food: n => ['You grab a bite at ' + n + '. Warm and worth it.', 'Takeout from ' + n + '. Perfect study fuel.', 'The line at ' + n + ' was long, but the food was worth it.'],
  coffee: n => ['A hot latte from ' + n + ' warms your mittens.', 'You order a peppermint mocha at ' + n + '. Finals mode: on.', 'You find the last open table at ' + n + ' and pretend to study.'],
  sweet: n => ['Something sweet from ' + n + '. Even in the snow.', 'You treat yourself at ' + n + '. You earned it.'],
  bar: n => [n + ' is packed with fans in maize and blue.', 'Someone at ' + n + ' is still talking about the interception.'],
  bank: n => ['You check your balance at ' + n + '. Textbooks were expensive.'],
  books: n => ['You browse the shelves at ' + n + ' and leave with a paperback.', n + ' smells like old paper and snow boots.'],
  show: n => ['You check what’s playing at ' + n + '.', 'The marquee at ' + n + ' lights up the snowy street.'],
  grocery: n => ['You pick up snacks at ' + n + '. Dorm fridge restocked.', 'Quick run to ' + n + ' for ramen and hot chocolate.'],
  shop: n => ['You look around ' + n + '. Maybe after the next paycheck.', 'You find a maize scarf at ' + n + '. Very on brand.'],
};
const visitedBiz = new Set(store.get('mq.biz', []));
let SHOP_TEX = null;
function shopTex() { // looking into a warm shop: back wall shelves, a counter, pendant lights, a couple of people, glass reflections
  if (SHOP_TEX) return SHOP_TEX;
  SHOP_TEX = canvasTex(256, 256, (c, W, H) => {
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#fff4dc'); g.addColorStop(0.6, '#e9c896'); g.addColorStop(1, '#8a6a48'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.fillStyle = 'rgba(90,60,35,.55)'; for (let y = 40; y < 150; y += 34) c.fillRect(0, y, W, 5);
    for (let y = 18; y < 150; y += 34) for (let x = 6; x < W; x += 10 + Math.random() * 8) { c.fillStyle = ['#b8553a', '#3d6f9c', '#e8d27a', '#6a8f4e', '#f2efe6', '#7a4a2a'][Math.floor(Math.random() * 6)]; c.fillRect(x, y + 22 - (8 + Math.random() * 12), 6, 8 + Math.random() * 12); }
    c.fillStyle = '#5a3a22'; c.fillRect(0, 170, W, 40); c.fillStyle = '#3a2516'; c.fillRect(0, 168, W, 6);
    for (const x of [40, 128, 216]) { c.fillStyle = '#2a2a2a'; c.fillRect(x - 1, 0, 2, 22); c.fillStyle = '#fff2c0'; c.beginPath(); c.arc(x, 26, 9, 0, Math.PI); c.fill(); }
    c.fillStyle = 'rgba(30,25,20,.75)'; for (const [x, h] of [[70, 70], [170, 64]]) { c.beginPath(); c.arc(x, 210 - h, 11, 0, 7); c.fill(); c.fillRect(x - 13, 210 - h + 10, 26, h - 10); }
    c.fillStyle = 'rgba(255,255,255,.18)'; c.beginPath(); c.moveTo(0, 0); c.lineTo(70, 0); c.lineTo(0, 120); c.fill(); c.beginPath(); c.moveTo(150, 0); c.lineTo(190, 0); c.lineTo(90, H); c.lineTo(60, H); c.fill();
  });
  return SHOP_TEX;
}
function buildBusinesses() {
  const list = D.BZ || []; if (!list.length) return;
  const SW = 512, SH = 84, COLS = 4, ROWS = 24, PER = COLS * ROWS; const atlases = [];
  const accs = [], awn = new Acc(); const used = []; const sfF = new Acc(), sfG = new Acc(true);
  const isFeat = n => /^Rick's|^Zingerman's Deli$/.test(n) || FEATURED.some(([re]) => re.test(n));
  const GLOW = { food: 0xffd9a0, bar: 0xffb870, coffee: 0xffe6c0, sweet: 0xfff0d8, bank: 0xe8f0ff, books: 0xffe2b0, show: 0xffd090, grocery: 0xf2f6ff, shop: 0xfff2dc };
  let placed = 0;
  for (const [name, cat, bx, bz] of list) {
    if (/^Rick's/.test(name)) continue; // custom facade in buildRicks
    // nearest building wall whose outside faces open ground (so signs end up on the street, not a party wall)
    let best = null, bd = 22;
    for (const id of near(bx, bz, 22)) {
      const s = solids[id]; if (!s.f || s.top > 120 || s.mh > 1) continue; const f = s.f, n = f.length / 2;
      let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += f[i * 2]; cz += f[i * 2 + 1]; } cx /= n; cz /= n;
      for (let i = 0; i < n; i++) {
        const ax = f[i * 2], az = f[i * 2 + 1], qx = f[((i + 1) % n) * 2], qz = f[((i + 1) % n) * 2 + 1];
        const ex = qx - ax, ez = qz - az, el = Math.hypot(ex, ez); if (el < 3.6) continue;
        let t = ((bx - ax) * ex + (bz - az) * ez) / (el * el); t = clamp(t, 1.8 / el, 1 - 1.8 / el);
        const px = ax + ex * t, pz = az + ez * t; let nx = ez / el, nz = -ex / el;
        if ((px - cx) * nx + (pz - cz) * nz < 0) { nx = -nx; nz = -nz; }
        if (insideSolid(px + nx * 5, pz + nz * 5, 1)) continue;
        const d = Math.hypot(px - bx, pz - bz); if (d < bd) { bd = d; best = { px, pz, nx, nz, ex: ex / el, ez: ez / el, el, t, h: s.top, ax, az }; }
      }
    }
    if (!best) continue;
    // nudge along the wall if another sign is already here
    let { px, pz } = best; for (let k = 0; k < 6; k++) { if (!used.some(u => Math.hypot(u[0] - px, u[1] - pz) < 3.6)) break; px += best.ex * 3.7 * (k % 2 ? -k : k + 1) / 1; pz += best.ez * 3.7 * (k % 2 ? -k : k + 1); }
    { const tt = clamp((px - best.ax) * best.ex + (pz - best.az) * best.ez, Math.min(1.95, best.el / 2), Math.max(best.el - 1.95, best.el / 2)); px = best.ax + best.ex * tt; pz = best.az + best.ez * tt; } // keep the whole front on this wall
    used.push([px, pz]);
    BIZ_AT[name] = { px, pz, nx: best.nx, nz: best.nz, ex: best.ex, ez: best.ez, h: best.h };
    const slot = placed % PER, ai = Math.floor(placed / PER); placed++;
    if (!atlases[ai]) { const c = document.createElement('canvas'); c.width = SW * COLS; c.height = SH * ROWS; atlases[ai] = c; accs[ai] = new Acc(true); }
    const st = BIZ_STYLE[cat] || BIZ_STYLE.shop, g = atlases[ai].getContext('2d'), sx = (slot % COLS) * SW, sy = Math.floor(slot / COLS) * SH;
    g.fillStyle = st.bg; g.fillRect(sx, sy, SW, SH); g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 3; g.strokeRect(sx + 4, sy + 4, SW - 8, SH - 8);
    let fs = 50; g.font = `600 ${fs}px Oswald, Impact, sans-serif`; while (g.measureText(name).width > SW - 36 && fs > 22) { fs -= 2; g.font = `600 ${fs}px Oswald, Impact, sans-serif`; }
    g.fillStyle = st.fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, sx + SW / 2, sy + SH / 2 + 2);
    const W2 = 1.8, H = 0.3, y = Math.min(3.7, Math.max(2.6, best.h - 0.8)), o = 0.14, A = accs[ai], wc = new THREE.Color(0xffffff);
    const u0 = sx / (SW * COLS), u1 = (sx + SW) / (SW * COLS), v1 = 1 - sy / (SH * ROWS), v0 = 1 - (sy + SH) / (SH * ROWS);
    const lx = px + best.nx * o - best.ex * W2, lz = pz + best.nz * o - best.ez * W2, rx = px + best.nx * o + best.ex * W2, rz = pz + best.nz * o + best.ez * W2;
    // quad facing outward: left edge (as seen from the street) is the -e side when n x e points up
    const flip = (best.nx * best.ez - best.nz * best.ex) > 0;
    const L0 = flip ? [rx, rz] : [lx, lz], R0 = flip ? [lx, lz] : [rx, rz];
    A.v(L0[0], y - H, L0[1], best.nx, 0, best.nz, wc, u0, v0); A.v(R0[0], y - H, R0[1], best.nx, 0, best.nz, wc, u1, v0); A.v(R0[0], y + H, R0[1], best.nx, 0, best.nz, wc, u1, v1);
    A.v(L0[0], y - H, L0[1], best.nx, 0, best.nz, wc, u0, v0); A.v(R0[0], y + H, R0[1], best.nx, 0, best.nz, wc, u1, v1); A.v(L0[0], y + H, L0[1], best.nx, 0, best.nz, wc, u0, v1);
    // awning below the sign, snow on top
    const ac = new THREE.Color(st.aw), sn = new THREE.Color(0xf4f6f8), ay = y - H - 0.12, d0 = 0.1, d1 = 1.3, aw = W2 * 0.95;
    const P = (s, d, yy) => [px + best.ex * aw * s + best.nx * d, yy, pz + best.ez * aw * s + best.nz * d];
    const a1 = P(-1, d0, ay), a2 = P(1, d0, ay), a3 = P(1, d1, ay - 0.55), a4 = P(-1, d1, ay - 0.55);
    awn.tri(a1, a2, a3, ac); awn.tri(a1, a3, a4, ac);
    const up = 0.03; awn.tri([a1[0], a1[1] + up, a1[2]], [a2[0], a2[1] + up, a2[2]], [(a2[0] + a3[0]) / 2, (a2[1] + a3[1]) / 2 + up, (a2[2] + a3[2]) / 2], sn);
    awn.tri([a1[0], a1[1] + up, a1[2]], [(a2[0] + a3[0]) / 2, (a2[1] + a3[1]) / 2 + up, (a2[2] + a3[2]) / 2], [(a1[0] + a4[0]) / 2, (a1[1] + a4[1]) / 2 + up, (a1[2] + a4[2]) / 2], sn);
    const v = P(1, d1, ay - 0.55), w = P(-1, d1, ay - 0.55); awn.tri(w, v, [v[0], v[1] - 0.3, v[2]], ac, false); awn.tri(w, [v[0], v[1] - 0.3, v[2]], [w[0], w[1] - 0.3, w[2]], ac, false);
    // storefront under the sign: dark frame, lit display windows and a door (so no sign floats on a blank wall)
    if (!isFeat(name)) {
      const Q = (acc, s0, s1, y0, y1, d, c) => { const p = (s, yy) => [px + best.ex * s + best.nx * d, yy, pz + best.ez * s + best.nz * d]; const a = p(s0, y0), b = p(s1, y0), cc = p(s1, y1), e = p(s0, y1); const uo = hash(placed * 3 + s0 * 7) * 0.5, U = [[uo, 0], [uo + 0.5, 0], [uo + 0.5, 1], [uo, 1]]; const flip = (best.nx * best.ez - best.nz * best.ex) > 0; const uv = flip ? [U[1], U[0], U[3], U[2]] : U; [[a, uv[0]], [b, uv[1]], [cc, uv[2]], [a, uv[0]], [cc, uv[2]], [e, uv[3]]].forEach(([q, t]) => acc.v(q[0], q[1], q[2], best.nx, 0, best.nz, c, t[0], t[1])); };
      const fc = new THREE.Color(cat === 'bank' ? 0x2a2f36 : hash(placed * 7) < 0.5 ? 0x1f1f22 : 0x3a2b22), gc = new THREE.Color(GLOW[cat] || GLOW.shop).multiplyScalar(0.85 + hash(placed * 13) * 0.15), dc = new THREE.Color(0x15181c);
      const top = Math.min(ay - 0.3, 2.9);
      Q(sfF, -1.85, 1.85, 0, top + 0.12, 0.07, fc);
      Q(sfG, -1.65, -0.6, 0.55, top - 0.1, 0.13, gc); Q(sfG, 0.6, 1.65, 0.55, top - 0.1, 0.13, gc);
      Q(sfF, -0.42, 0.42, 0.02, Math.min(2.2, top - 0.1), 0.13, dc);
      for (const m of [-1.12, 1.12]) Q(sfF, m - 0.035, m + 0.035, 0.55, top - 0.1, 0.15, fc); Q(sfF, -1.65, -0.6, top - 0.6, top - 0.54, 0.15, fc); Q(sfF, 0.6, 1.65, top - 0.6, top - 0.54, 0.15, fc); Q(sfG, -0.3, 0.3, 1.45, Math.min(2.05, top - 0.2), 0.16, gc.clone().multiplyScalar(0.7));
    }
    // something to do here
    const ix = px + best.nx * 2.2, iz = pz + best.nz * 2.2;
    if (!/^(Good Time Charley's|State Theatre|Pizza House|Zingerman's Deli|Zingerman's Delicatessen|Krazy Jim's Blimpy Burger|Literati Bookstore|Scorekeepers)$/.test(name)) interactables.push({ x: ix, z: iz, r: 2.6, label: (cat === 'food' || cat === 'coffee' || cat === 'sweet' ? 'Grab something at ' : 'Visit ') + name, act: () => {
      const opts = (BIZ_DO[cat] || BIZ_DO.shop)(name); toast(opts[Math.floor(Math.random() * opts.length)], 4.5);
      if (!visitedBiz.has(name)) { visitedBiz.add(name); store.set('mq.biz', [...visitedBiz]); } missionEvent('shop');
    } });
    if (/^(Insomnia Cookies|Jimmy John's|Domino's|Cottage Inn|NYPD|Mr\. Spot's)/.test(name)) interactables.push({ x: ix - best.nz * 2.6, z: iz + best.nx * 2.6, r: 2.2, label: 'Start a late-night delivery for ' + name, act: () => startDelivery(name) });
    if (/^(Zingerman|Comet Coffee|Michigan Theater|State Theatre|Pizza House|Brown Jug|Literati|Blimpy|Insomnia Cookies|Good Time Charley|Rick's|Frita|Ashley's|Fleetwood)/.test(name)) landmarks[name] = { x: ix, z: iz, biz: true };
  }
  for (let i = 0; i < atlases.length; i++) {
    const tex = new THREE.CanvasTexture(atlases[i]); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = MAX_ANISO || 4;
    const m = new THREE.Mesh(accs[i].geo(), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: 0xe8e8e8 })); scene.add(m);
  }
  if (!sfF.empty) { const m = new THREE.Mesh(sfF.geo(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })); m.receiveShadow = true; scene.add(m); }
  if (!sfG.empty) scene.add(new THREE.Mesh(sfG.geo(), new THREE.MeshBasicMaterial({ vertexColors: true, map: shopTex(), toneMapped: false, side: THREE.DoubleSide, color: 0xb8b0a4 })));
  const am = new THREE.Mesh(awn.geo(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })); am.castShadow = true; am.receiveShadow = true; scene.add(am);
  console.log('businesses placed', placed);
}

// ---------------------------------------------------------------------
// Featured storefronts (theater marquees, lit windows) and Rick's: the line, the bouncer, the basement bar
// ---------------------------------------------------------------------
const BIZ_AT = {};
let cash = store.get('mq.cash', 60);
function setCash(v) { cash = v; store.set('mq.cash', cash); const el = $('#cash'); if (el) el.textContent = '$' + cash; }
function glowMat(c) { return new THREE.MeshBasicMaterial({ color: c, toneMapped: false }); }
function wallFrame(a) { // local frame on a storefront wall: x along the wall, z out of the wall
  const g = new THREE.Group(); g.position.set(a.px, 0, a.pz); g.rotation.y = Math.atan2(a.nx, a.nz); scene.add(g); return g;
}
function textPanel(w, h, txt, bg, fg, font) { return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(512, Math.round(512 * h / w), (g, W, H) => { g.fillStyle = bg; g.fillRect(0, 0, W, H); g.fillStyle = fg; g.font = font || `700 ${Math.round(H * 0.62)}px Oswald, Impact, sans-serif`; for (let k = 0; k < 30 && g.measureText(txt).width > W * 0.94; k++) g.font = g.font.replace(/(\d+(?:\.\d+)?)px/, (m, n) => Math.max(8, n * 0.92).toFixed(1) + 'px'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, W / 2, H / 2 + 2); }) })); }
function marquee(a, title, lines, vertical) {
  const g = wallFrame(a);
  // vertical blade sign with chaser bulbs
  const blade = new THREE.Group(); blade.position.set(2.6, 6.8, 0.9); g.add(blade);
  const bb = new THREE.Mesh(new THREE.BoxGeometry(0.35, 6, 1.5), new THREE.MeshLambertMaterial({ color: 0x7a0f14 })); blade.add(bb);
  for (const s of [-1, 1]) { const tp = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 5.8), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(128, 512, (c, W, H) => { c.fillStyle = '#7a0f14'; c.fillRect(0, 0, W, H); c.fillStyle = '#ffe9a8'; c.font = '700 68px Oswald, Impact, sans-serif'; c.textAlign = 'center'; const L = vertical.split(''); L.forEach((ch, i) => c.fillText(ch, W / 2, 70 + i * (H - 90) / Math.max(1, L.length - 1) * 0.92)); }) })); tp.position.x = s * 0.18; tp.rotation.y = s * Math.PI / 2; blade.add(tp); }
  const bulbs = []; const bm = glowMat(0xfff2b0);
  for (let i = 0; i < 28; i++) { const t = i / 27; const b = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 4), bm.clone()); b.position.set(0.19 * (i % 2 ? 1 : -1), -2.9 + t * 5.8, 0.75); blade.add(b); bulbs.push(b); }
  // marquee box over the doors
  const mq = new THREE.Group(); mq.position.set(0, 3.4, 1.4); g.add(mq);
  mq.add(new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.4, 2.6), new THREE.MeshLambertMaterial({ color: 0x1a1a1a })));
  const front = textPanel(6.8, 1.1, '', '#fff8e1', '#111'); front.material.map = canvasTex(512, 82, (c, W, H) => { c.fillStyle = '#fff8e1'; c.fillRect(0, 0, W, H); c.fillStyle = '#1a1a1a'; c.font = '700 30px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.fillText(lines[0], W / 2, 34); c.font = '600 24px Oswald, Impact, sans-serif'; c.fillText(lines[1] || '', W / 2, 66); }); front.position.z = 1.31; mq.add(front);
  for (let i = 0; i < 30; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 4), bm.clone()); b.position.set(-3.5 + i * 7 / 29, -0.72, 1.31); mq.add(b); bulbs.push(b); }
  const snowTop = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.08, 2.6), new THREE.MeshLambertMaterial({ color: 0xf4f6f8 })); snowTop.position.y = 0.74; mq.add(snowTop);
  chasers.push(bulbs);
}
const chasers = [];
function bulbRow(parent, x0, x1, y, z, n, out) { const m = glowMat(0xfff2b0); for (let i = 0; i < n; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 4), m.clone()); b.position.set(x0 + (x1 - x0) * i / (n - 1), y, z); parent.add(b); out.push(b); } }
function brickPanel(g, w, h, base, mortar, band, z) { // re-clad the wall section in the building's real brick colour
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: canvasTex(256, Math.round(256 * h / w), (c, W, H) => { c.fillStyle = mortar; c.fillRect(0, 0, W, H); const bh = Math.max(3, Math.round(H / (h / 0.075) * 1)); for (let y = 0; y < H; y += 4) for (let x = ((y / 4) % 2) * 4; x < W; x += 8) { const v = (Math.random() - 0.5) * 18; const col = new THREE.Color(base); c.fillStyle = `rgb(${Math.round(col.r * 255 + v)},${Math.round(col.g * 255 + v)},${Math.round(col.b * 255 + v)})`; c.fillRect(x + 0.5, y + 0.5, 7, 3); } if (band) { c.fillStyle = band; for (let y = H * 0.12; y < H; y += H * 0.1) c.fillRect(0, y, W, 2); } }) }));
  m.position.set(0, h / 2, z || 0.07); g.add(m); return m;
}
function stateTheatre(a) { // from photos: cream art-deco tower sign with red neon STATE, teal trim, red THEATRE box, cream marquee with teal edges; buff brick pylons with brown bands
  const g = wallFrame(a), bulbs = []; const L = c => new THREE.MeshLambertMaterial({ color: c });
  brickPanel(g, 18, Math.min(11, a.h + 0.2), '#d8b874', '#c9b48a', null);
  const tower = new THREE.Group(); tower.position.set(-0.5, 7.4, 1.2); g.add(tower);
  const tw = new THREE.Mesh(new THREE.BoxGeometry(1.9, 6.4, 1.1), L(0xe9cf86)); tower.add(tw);
  for (const sx of [-1, 1]) { const tr = new THREE.Mesh(new THREE.BoxGeometry(0.08, 6.5, 1.15), glowMat(0x39c6b8)); tr.position.x = sx * 0.97; tower.add(tr); const fin = new THREE.Mesh(new THREE.BoxGeometry(0.25, 4.2, 0.9), L(0xe9cf86)); fin.position.set(sx * 1.15, -1, 0); tower.add(fin); }
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 6.2), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(128, 512, (c, W, H) => { c.fillStyle = '#ecd48c'; c.fillRect(0, 0, W, H); c.strokeStyle = '#ff3a2a'; c.lineWidth = 5; c.font = '700 96px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.fillStyle = 'rgba(255,90,60,.25)'; 'STATE'.split('').forEach((ch, i) => { c.fillText(ch, W / 2, 96 + i * 96); c.strokeText(ch, W / 2, 96 + i * 96); }); }) })); face.position.z = 0.56; tower.add(face);
  const box = textPanel(3.6, 0.8, 'THEATRE', '#c8401f', '#ffe08a'); box.position.set(-0.5, 3.75, 1.85); g.add(box);
  const boxB = new THREE.Mesh(new THREE.BoxGeometry(3.7, 0.85, 0.4), L(0xc8401f)); boxB.position.set(-0.5, 3.75, 1.62); g.add(boxB);
  const mq = new THREE.Group(); mq.position.set(0, 3.0, 1.7); g.add(mq);
  mq.add(new THREE.Mesh(new THREE.BoxGeometry(9.5, 1.6, 3.4), L(0xead79a)));
  const board = new THREE.Mesh(new THREE.PlaneGeometry(9.0, 1.25), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(512, 72, (c, W, H) => { c.fillStyle = '#fbfaf2'; c.fillRect(0, 0, W, H); c.strokeStyle = '#33b5a8'; c.lineWidth = 6; c.strokeRect(3, 3, W - 6, H - 6); c.fillStyle = '#111'; c.font = '700 22px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.fillText('HOLIDAY CLASSICS · MIDNIGHT MOVIES', W / 2, 30); c.fillText('GO BLUE · BEAT OSU', W / 2, 58); }) })); board.position.z = 1.71; mq.add(board);
  const snowTop = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.08, 3.4), L(0xf4f6f8)); snowTop.position.y = 0.84; mq.add(snowTop);
  bulbRow(mq, -4.6, 4.6, -0.84, 1.6, 40, bulbs); chasers.push(bulbs);
  // banded pylons either side
  for (const x of [-6, 5.6]) { const py = new THREE.Mesh(new THREE.BoxGeometry(2.2, 10, 0.5), new THREE.MeshLambertMaterial({ map: canvasTex(64, 256, (c, W, H) => { c.fillStyle = '#d9b876'; c.fillRect(0, 0, W, H); c.fillStyle = '#8a5a3a'; for (let y = 0; y < H; y += 16) c.fillRect(0, y, W, 5); }) })); py.position.set(x, 5, 0.25); g.add(py); }
}
function michiganTheater(a) { // from photos: tall dark blade sign with white MICHIGAN, black marquee with gold crest M, blue/white diamond tile band, white cupolas
  const g = wallFrame(a), bulbs = []; const L = c => new THREE.MeshLambertMaterial({ color: c });
  brickPanel(g, 17, Math.min(12, a.h + 0.2), '#8c6a4e', '#7a6656', null);
  const blade = new THREE.Group(); blade.position.set(-5.2, 7.8, 1.0); g.add(blade);
  blade.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 7.2, 1.4), L(0x1d2433)));
  for (const s of [-1, 1]) { const tp = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 7.0), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(96, 512, (c, W, H) => { c.fillStyle = '#161c2a'; c.fillRect(0, 0, W, H); c.fillStyle = '#f4f1e6'; c.font = '700 54px Oswald, Impact, sans-serif'; c.textAlign = 'center'; 'MICHIGAN'.split('').forEach((ch, i) => c.fillText(ch, W / 2, 62 + i * 58)); }) })); tp.position.x = s * 0.21; tp.rotation.y = s * Math.PI / 2; blade.add(tp); }
  const mq = new THREE.Group(); mq.position.set(0, 3.2, 1.6); g.add(mq);
  mq.add(new THREE.Mesh(new THREE.BoxGeometry(7.6, 1.5, 3.2), L(0x121212)));
  const top = textPanel(4.6, 0.6, 'MICHIGAN', '#121212', '#f4f1e6'); top.position.set(0, 1.08, 1.0); mq.add(top);
  const topB = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.7, 0.2), L(0x121212)); topB.position.set(0, 1.08, 0.88); mq.add(topB);
  const crest = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), glowMat(0xc9a227)); crest.position.set(0, 1.7, 1.0); mq.add(crest);
  const cm = blockM(0.55, 0.04, NAVY, null); cm.position.set(0, 1.7, 1.03); mq.add(cm);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.15), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(512, 80, (c, W, H) => { c.fillStyle = '#0d0d0d'; c.fillRect(0, 0, W, H); c.fillStyle = '#f3ecd8'; c.font = '600 24px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.fillText('IT’S A WONDERFUL LIFE', W / 2, 32); c.fillText('HOLIDAY SING-ALONG · SAT 7PM', W / 2, 64); }) })); board.position.z = 1.61; mq.add(board);
  const snowTop = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.08, 3.2), L(0xf4f6f8)); snowTop.position.y = 0.79; mq.add(snowTop);
  bulbRow(mq, -3.7, 3.7, -0.8, 1.5, 32, bulbs); chasers.push(bulbs);
  const lobby = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.4), glowMat(0xffc27a)); lobby.position.set(0, 1.2, 0.18); g.add(lobby);
  // blue and white diamond tile band and arched windows with medallions
  const tile = new THREE.Mesh(new THREE.PlaneGeometry(16, 0.9), new THREE.MeshLambertMaterial({ map: canvasTex(256, 16, (c, W, H) => { c.fillStyle = '#e9e5da'; c.fillRect(0, 0, W, H); c.fillStyle = '#2e5b9a'; for (let x = 0; x < W; x += 16) { c.beginPath(); c.moveTo(x + 8, 1); c.lineTo(x + 15, 8); c.lineTo(x + 8, 15); c.lineTo(x + 1, 8); c.fill(); } }) })); tile.position.set(0, 9.4, 0.14); g.add(tile);
  for (const x of [-2.4, 0, 2.4]) { const arch = new THREE.Mesh(new THREE.CircleGeometry(1.0, 20, 0, Math.PI), L(0xe6dcc6)); arch.position.set(x, 7.3, 0.13); g.add(arch); const med = new THREE.Mesh(new THREE.CircleGeometry(0.25, 16), L(0x7a3a2a)); med.position.set(x, 7.75, 0.15); g.add(med); }
  for (const x of [-4.4, 4.4]) { const pil = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.0, 1.2), L(0xe8e4da)); pil.position.set(x, 10.6, 0.3); g.add(pil); const dome = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), L(0xf2f0ea)); dome.position.set(x, 11.1, 0.3); g.add(dome); }
}

function barberPole(g) { // spinning red, white and blue stripes
  const t = canvasTex(64, 128, (c, W, H) => { c.fillStyle = '#fff'; c.fillRect(0, 0, W, H); for (let i = -4; i < 12; i++) { c.fillStyle = i % 2 ? '#c8102e' : '#1d3a8a'; c.beginPath(); c.moveTo(0, i * 16); c.lineTo(W, i * 16 + 32); c.lineTo(W, i * 16 + 40); c.lineTo(0, i * 16 + 8); c.fill(); } }, true);
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.0, 12), new THREE.MeshBasicMaterial({ map: t, toneMapped: false })); p.position.set(-1.95, 2.0, 0.3); g.add(p); poles.push(t);
}
const poles = [];
function featuredFront(a, neon, glow) { // lit display windows, a door and a neon sign behind the glass
  const g = wallFrame(a);
  const win = new THREE.MeshBasicMaterial({ map: shopTex(), toneMapped: false, color: new THREE.Color(glow || 0xffd9a0).multiplyScalar(0.78) });
  const fr = new THREE.Mesh(new THREE.BoxGeometry(3.7, 2.75, 0.08), new THREE.MeshLambertMaterial({ color: 0x2b2b2b })); fr.position.set(0, 1.375, 0.08); g.add(fr);
  for (const x of [-1.15, 1.15]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.9), win); w.position.set(x, 1.5, 0.2); g.add(w); }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 2.2), new THREE.MeshLambertMaterial({ color: 0x3a2a20 })); door.position.set(0, 1.1, 0.2); g.add(door);
  const n = textPanel(1.1, 0.32, neon, 'rgba(0,0,0,0)', '#ff4f8b', '600 64px "Brush Script MT", cursive'); n.material.transparent = true; n.position.set(1.15, 1.95, 0.26); g.add(n);
  return g;
}
const FEATURED = [
  [/^Michigan Theater$/, a => michiganTheater(a)],
  [/^State Theatre$/, a => stateTheatre(a)],
  [/^Pizza House$/, a => featuredFront(a, 'Open late', 0xffe0b0)],
  [/^The Brown Jug$/, a => featuredFront(a, 'Go Blue', 0xffcf8a)],
  [/^Good Time Charley's$/, a => featuredFront(a, 'Charley’s', 0xffd59a)],
  [/^Ashley's Ann Arbor$/, a => featuredFront(a, 'Pub', 0xffcf8a)],
  [/^Comet Coffee$/, a => featuredFront(a, 'Coffee', 0xfff0d0)],
  [/^Insomnia Cookies$/, a => featuredFront(a, 'Warm cookies', 0xffe6c0)],
  [/^Michigan Creamery$/, a => featuredFront(a, 'Ice cream', 0xfff3e0)],
  [/^Sava's$/, a => featuredFront(a, 'Sava’s', 0xffe6c0)],
  [/^Starbucks$/, a => featuredFront(a, 'Coffee', 0xfff0d0)],
  [/^Literati Bookstore$/, a => featuredFront(a, 'Books', 0xffe6c0)],
  [/^Cottage Inn/, a => featuredFront(a, 'Pizza', 0xffe0b0)],
  [/^Raising Cane's$/, a => featuredFront(a, 'Chicken', 0xffe0b0)],
  [/^Chipotle$/, a => featuredFront(a, 'Burritos', 0xffd8a8)],
  [/^Sweetgreen$/, a => featuredFront(a, 'Salads', 0xf3ffe8)],
  [/^Potbelly/, a => featuredFront(a, 'Sandwiches', 0xffe0b0)],
  [/^Panera/, a => featuredFront(a, 'Bakery', 0xffe6c0)],
  [/^Ben & Jerry's$/, a => featuredFront(a, 'Scoops', 0xf6fbff)],
  [/^Bruegger's/, a => featuredFront(a, 'Bagels', 0xffe6c0)],
  [/^BO's Bagels$/, a => featuredFront(a, 'Bagels', 0xffe6c0)],
  [/^Mercy's/, a => featuredFront(a, 'Bistro', 0xffd59a)],
  [/^Red Hawk/, a => featuredFront(a, 'Bar & Grill', 0xffcf8a)],
  [/^Wazoo Records$/, a => featuredFront(a, 'Vinyl', 0xffd0f0)],
  [/^Rally House$/, a => featuredFront(a, 'Go Blue', 0xfff3d0)],
  [/^Underground Printing/, a => featuredFront(a, 'Michigan gear', 0xfff3d0)],
  [/^No Thai!$/, a => featuredFront(a, 'Pad Thai', 0xffe0b0)],
  [/^Taste of India/, a => featuredFront(a, 'Curry', 0xffd59a)],
  [/^Joe's Pizza$/, a => featuredFront(a, 'Slices', 0xffe0b0)],
  [/^Pita Kabob/, a => featuredFront(a, 'Kabobs', 0xffe0b0)],
  [/^Totoro Sushi$/, a => featuredFront(a, 'Sushi', 0xfff0e0)],
  [/^Slurping Turtle$/, a => featuredFront(a, 'Ramen', 0xffe0b0)],
  [/^Dascola Barbers$|^Church Street Barbers$/, a => { const g = featuredFront(a, 'Barber', 0xfff6e8); barberPole(g); }],
  [/^Target( Grocery)?$/, a => featuredFront(a, 'Open', 0xfff4f4)],
  [/^Amer's Delicatessen$/, a => featuredFront(a, 'Deli', 0xffe0b0)],
  [/^Frita Batidos$/, a => featuredFront(a, 'Cuban', 0xfff2d0)],
  [/^Fleetwood Diner$/, a => featuredFront(a, 'Open 24 hrs', 0xffe6c0)],
  [/^Jolly Pumpkin$/, a => featuredFront(a, 'Brewery', 0xffd59a)],
  [/^Miss Kim$/, a => featuredFront(a, 'Korean', 0xffe0b0)],
  [/^Frank's Restaurant$/, a => featuredFront(a, 'Breakfast', 0xffe6c0)],
  [/Blimpy Burger$/, a => featuredFront(a, 'Burgers', 0xffd8a8)],
  [/^Sottini's Sub Shop$/, a => featuredFront(a, 'Subs', 0xffe0b0)],
  [/^Pancheros/, a => featuredFront(a, 'Burritos', 0xffd8a8)],
  [/^Blank Slate Creamery$/, a => featuredFront(a, 'Ice cream', 0xf6fbff)],
  [/^Cherry Republic$/, a => featuredFront(a, 'Cherries', 0xffe0e0)],
  [/^Shinola$/, a => featuredFront(a, 'Detroit', 0xfff4e0)],
  [/^Bivouac$/, a => featuredFront(a, 'Outfitters', 0xfff2d0)],
  [/^The Caravan Shop$/, a => featuredFront(a, 'Gifts', 0xffe6f0)],
  [/^Encore Records$/, a => featuredFront(a, 'Records', 0xffd0f0)],
  [/^Dawn Treader Book Shop$/, a => featuredFront(a, 'Books', 0xffe6c0)],
  [/^HopCat$/, a => featuredFront(a, 'Craft beer', 0xffcf8a)],
  [/^Conor O'Neill's$/, a => featuredFront(a, 'Irish pub', 0xd8ffd0)],
  [/^Heidelberg Restaurant$/, a => featuredFront(a, 'German', 0xffd59a)],
  [/^Knight's Downtown Steakhouse$/, a => featuredFront(a, 'Steaks', 0xffd59a)],
  [/^Mani Osteria and Bar$/, a => featuredFront(a, 'Pizza', 0xffd59a)],
  [/^Isalita$/, a => featuredFront(a, 'Tacos', 0xffe0b0)],
  [/^Grizzly Peak Brewing Company$/, a => featuredFront(a, 'Brewpub', 0xffcf8a)],
  [/^Ray's Red Hots$/, a => featuredFront(a, 'Hot dogs', 0xffd8a8)],
  [/^Le Dog La Soup$/, a => featuredFront(a, 'Soup', 0xffe0b0)],
  [/^Sharetea$/, a => featuredFront(a, 'Bubble tea', 0xfff0f6)],
  [/^Cinnaholic$/, a => featuredFront(a, 'Cinnamon rolls', 0xffe6f0)],
  [/^Playa Bowls$/, a => featuredFront(a, 'Acai', 0xf3ffe8)],
  [/^Rocket Fizz$/, a => featuredFront(a, 'Candy', 0xffe0f6)],
  [/^Elmo's Liberty Street T-Shirts$/, a => featuredFront(a, 'T-shirts', 0xfff3d0)],
  [/^The Blind Pig/, a => featuredFront(a, 'Live music', 0xe0d0ff)],
  [/^Scorekeepers$/, a => buildScorekeepers(a)],
  [/^Ann Arbor Running Company$/, a => featuredFront(a, 'Running', 0xfff3d0)],
  [/^Iorio Gelato$/, a => featuredFront(a, 'Gelato', 0xf6fbff)],
  [/^Hola Seoul$/, a => featuredFront(a, 'Korean', 0xffe0b0)],
  [/^Ahmo/, a => featuredFront(a, 'Gyros', 0xffe0b0)],
  [/^Bodega Bros$/, a => featuredFront(a, 'Bodega', 0xfff3d0)],
  [/^Maize and Blue Delicatessen$/, a => featuredFront(a, 'Deli', 0xfff3d0)],
];
// ---- Rick's
const RICKS = { at: null, line: [], slots: [], room: { x: 3200, z: -3200 }, inside: false, queued: -1, qT: 0, people: [], lights: [], grp: null, door: null, beat: null };
function curtainWall(w, h, lit) { // glass curtain wall: blue-grey panes, dark mullions, warm lit floors
  return new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(256, Math.round(256 * h / w), (c, W, H) => {
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#8fa6b8'); g.addColorStop(1, '#4d6070'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    const fl = Math.max(1, Math.round(h / 4.2)), cols = Math.max(2, Math.round(w / 1.6)), fh = H / fl, cw = W / cols;
    for (let i = 0; i < fl; i++) for (let j = 0; j < cols; j++) if (Math.random() < lit) { c.fillStyle = `rgba(255,${200 + Math.random() * 40 | 0},${140 + Math.random() * 60 | 0},${0.35 + Math.random() * 0.35})`; c.fillRect(j * cw, i * fh + fh * 0.25, cw, fh * 0.7); }
    c.fillStyle = '#2a3038'; for (let i = 0; i <= fl; i++) c.fillRect(0, i * fh - 2, W, 4); for (let j = 0; j <= cols; j++) c.fillRect(j * cw - 1, 0, 2, H);
  }) });
}
function edgeOf(bi, k) { const f = D.B[bi].slice(6), n = f.length / 2, ax = f[2 * k], az = f[2 * k + 1], bx = f[2 * ((k + 1) % n)], bz = f[2 * ((k + 1) % n) + 1], L = Math.hypot(bx - ax, bz - az); let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += f[2 * i]; cz += f[2 * i + 1]; } cx /= n; cz /= n; let nx = (bz - az) / L, nz = -(bx - ax) / L; const px = (ax + bx) / 2, pz = (az + bz) / 2; if ((px - cx) * nx + (pz - cz) * nz < 0) { nx = -nx; nz = -nz; } return { px, pz, nx, nz, L }; }
function findB(name, x, z) { let best = -1, bd = 1e9; for (let i = 0; i < D.B.length; i++) { const b = D.B[i]; if (b[3] < 0 || NAMES[b[3]].replace(/\u00a0/g, ' ') !== name.replace(/\u00a0/g, ' ')) continue; const d = Math.hypot(b[6] - x, b[7] - z); if (d < bd) { bd = d; best = i; } } return best; }
function buildRoss() { // Stephen M. Ross School of Business (2009): buff brick and limestone with the tall glass Winter Garden on Tappan; Blau Hall (2016): pale stone and glass on Monroe
  const L = c => new THREE.MeshLambertMaterial({ color: c });
  const rb = findB('Ross School of Business Building', 40, 490);
  if (rb >= 0) {
    const e = edgeOf(rb, 16), g = wallFrame(e), H = 19.6, W = Math.min(40, e.L - 2);
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.62, H - 1), curtainWall(W * 0.62, H - 1, 0.55)); gl.position.set(-W * 0.17, (H - 1) / 2, 0.25); g.add(gl);
    for (let x = -W * 0.48; x <= W * 0.14; x += W * 0.62 / 6) { const fin = new THREE.Mesh(new THREE.BoxGeometry(0.25, H - 1, 0.6), L(0x3a3f46)); fin.position.set(x, (H - 1) / 2, 0.4); g.add(fin); }
    const cap = new THREE.Mesh(new THREE.BoxGeometry(W * 0.66, 0.6, 1.6), L(0xe3dccb)); cap.position.set(-W * 0.17, H - 0.6, 0.6); g.add(cap);
    const band = new THREE.Mesh(new THREE.BoxGeometry(W * 0.36, 1.2, 0.5), L(0xe3dccb)); band.position.set(W * 0.31, 4.2, 0.25); g.add(band);
    const sign = textPanel(W * 0.34, 0.8, 'STEPHEN M. ROSS SCHOOL OF BUSINESS', '#e3dccb', '#2c3440', '600 25px Oswald, Impact, sans-serif'); sign.position.set(W * 0.31, 4.2, 0.51); g.add(sign);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(6, 3.2), glowMat(0xffd9a8)); door.position.set(-W * 0.17, 1.6, 0.3); g.add(door);
    const can = new THREE.Mesh(new THREE.BoxGeometry(8, 0.35, 3), L(0x3a3f46)); can.position.set(-W * 0.17, 3.6, 1.5); g.add(can);
    const cs = new THREE.Mesh(new THREE.BoxGeometry(8, 0.06, 3), L(0xf4f6f8)); cs.position.set(-W * 0.17, 3.8, 1.5); g.add(cs);
    landmarks['Ross School of Business'] = { x: e.px + e.nx * 8, z: e.pz + e.nz * 8 };
  }
  const bh = findB('Blau Hall', 140, 420);
  if (bh >= 0) {
    const e = edgeOf(bh, 0), g = wallFrame(e), H = 20.5, W = e.L - 1;
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.55, H - 4), curtainWall(W * 0.55, H - 4, 0.5)); gl.position.set(W * 0.15, (H - 4) / 2 + 4, 0.36); g.add(gl);
    const box = new THREE.Mesh(new THREE.BoxGeometry(W * 0.55 + 0.6, H - 3.6, 0.3), L(0xeef0f2)); box.position.set(W * 0.15, (H - 4) / 2 + 4, 0.1); g.add(box);
    const lob = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.5, 3.4), glowMat(0xffe2b8)); lob.position.set(W * 0.15, 1.8, 0.4); g.add(lob);
    const sign = textPanel(10, 0.9, 'JEFF T. BLAU HALL', 'rgba(0,0,0,0)', '#2c3440', '600 44px Oswald, Impact, sans-serif'); sign.material.transparent = true; sign.position.set(-W * 0.3, 3.4, 0.42); g.add(sign);
    const ms = blockM(1.6, 0.12, MAIZE, NAVY); ms.position.set(-W * 0.3, 6, 0.42); g.add(ms);
    landmarks['Blau Hall'] = { x: e.px + e.nx * 14, z: e.pz + e.nz * 14, minor: true, nx: e.nx, nz: e.nz };
  }
}
function frontEdge(name, dx, dz, minL) { // the facade of a named building facing a direction: the outermost long edge that faces it
  let bi = -1, ba = 0; for (let i = 0; i < D.B.length; i++) { const b = D.B[i]; if (b[3] < 0 || NAMES[b[3]].replace(/\u00a0/g, ' ') !== name.replace(/\u00a0/g, ' ')) continue; const a = Math.abs(ringArea(b.slice(6))); if (a > ba) { ba = a; bi = i; } }
  if (bi < 0) return null; const f = D.B[bi].slice(6), n = f.length / 2; let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += f[2 * i]; cz += f[2 * i + 1]; } cx /= n; cz /= n;
  let best = null, bs = -1e9;
  for (let k = 0; k < n; k++) { const e = edgeOf(bi, k); if (e.L < (minL || 12) || e.nx * dx + e.nz * dz < 0.8) continue; const sc = e.px * dx + e.pz * dz; if (sc > bs) { bs = sc; best = e; } }
  if (best) best.h = D.B[bi][0]; return best;
}
function portico(e, o) { // classical front: steps, a row of columns, entablature with the carved name, optional pediment and arched windows
  const g = wallFrame(e), stone = new THREE.MeshLambertMaterial({ color: o.col || 0xe4dccb }), W = Math.min(o.w || e.L - 4, e.L - 1), H = o.h, D2 = o.depth || 2.6;
  const steps = 4; for (let i = 0; i < steps; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(W + 1 - i * 0.4, 0.22, D2 + 1.6 - i * 0.45), stone); st.position.set(0, 0.11 + i * 0.22, (D2 + 1.6 - i * 0.45) / 2); g.add(st); }
  const base = steps * 0.22, colG = new THREE.CylinderGeometry(o.r || 0.42, (o.r || 0.42) * 1.12, H - base - 1.6, 14);
  for (let i = 0; i < o.n; i++) { const x = -W / 2 + 0.8 + i * (W - 1.6) / (o.n - 1); const c = new THREE.Mesh(colG, stone); c.position.set(x, base + (H - base - 1.6) / 2, D2 - 0.6); g.add(c); const cap = new THREE.Mesh(new THREE.BoxGeometry((o.r || 0.42) * 2.6, 0.3, (o.r || 0.42) * 2.6), stone); cap.position.set(x, H - 1.75, D2 - 0.6); g.add(cap); }
  const ent = new THREE.Mesh(new THREE.BoxGeometry(W + 0.6, 1.6, D2 + 0.3), stone); ent.position.set(0, H - 0.8, D2 / 2); g.add(ent);
  if (o.text) { const t = textPanel(Math.min(W * 0.8, o.text.length * 0.75), 0.9, o.text, '#' + new THREE.Color(o.col || 0xe4dccb).getHexString(), '#5a5446', '600 50px Georgia, serif'); t.position.set(0, H - 0.8, D2 + 0.16); g.add(t); }
  if (o.pediment) { const sh = new THREE.Shape(); sh.moveTo(-W / 2 - 0.3, 0); sh.lineTo(W / 2 + 0.3, 0); sh.lineTo(0, W * 0.16); sh.lineTo(-W / 2 - 0.3, 0); const pg = new THREE.ExtrudeGeometry(sh, { depth: D2 + 0.3, bevelEnabled: false }); const pm = new THREE.Mesh(pg, stone); pm.position.set(0, H, 0); g.add(pm); }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(3.2, W * 0.15), 3.4), new THREE.MeshLambertMaterial({ color: o.door || 0x4a3a2a })); door.position.set(0, base + 1.7, 0.12); g.add(door);
  if (o.arches) for (let i = 0; i < o.arches; i++) { const x = -W / 2 + W * (i + 0.5) / o.arches; if (Math.abs(x) < 1.6 && o.arches % 2) continue; const w = new THREE.Mesh(new THREE.PlaneGeometry(1.6, H * 0.45), new THREE.MeshLambertMaterial({ color: 0x2c3440 })); w.position.set(x, base + 1 + H * 0.225, 0.1); g.add(w); const ar = new THREE.Mesh(new THREE.CircleGeometry(0.8, 14, 0, Math.PI), new THREE.MeshLambertMaterial({ color: 0x2c3440 })); ar.position.set(x, base + 1 + H * 0.45, 0.1); g.add(ar); }
  addSolid({ f: (() => { const P = (a, d) => [e.px + (-e.nz) * a + e.nx * d, e.pz + e.nx * a + e.nz * d]; const c = [P(-W / 2, 0), P(W / 2, 0), P(W / 2, D2 + 1.5), P(-W / 2, D2 + 1.5)]; let r = c.flat(); if (ringArea(r) < 0) r = reverseRing(r); return r; })(), top: base, mh: 0, name: 'steps', kind: 9 });
  return g;
}
function towerBay(e, o) { // projecting limestone entrance bay (Union, League): arched doorway, stacked window strips, crenellated top, steps
  const g = wallFrame(e), L = c => new THREE.MeshLambertMaterial({ color: c }), stone = L(o.stone || 0xddd3bd), dark = new THREE.MeshLambertMaterial({ color: 0x27303a, emissive: 0x2a1c0c });
  const bw = o.w, H = (e.h || 15) + (o.extra || 0), D2 = o.depth || 1.6;
  const bay = new THREE.Mesh(new THREE.BoxGeometry(bw, H, D2), stone); bay.position.set(0, H / 2, D2 / 2); g.add(bay);
  if (o.brickTower) { const t = new THREE.Mesh(new THREE.BoxGeometry(bw + 3, H + 3, D2 * 0.6), L(o.brickTower)); t.position.set(0, (H + 3) / 2, D2 * 0.3 - 0.4); g.add(t); }
  for (let i = 0; i < 5; i++) { const m = new THREE.Mesh(new THREE.BoxGeometry(bw / 9, 0.9, D2 + 0.1), stone); m.position.set(-bw / 2 + bw / 18 + i * bw / 4 - (i === 4 ? bw / 9 : 0), H + 0.45, D2 / 2); g.add(m); }
  const dw = Math.min(3.2, bw * 0.4); const door = new THREE.Mesh(new THREE.PlaneGeometry(dw, 3.2), L(0x5a3a22)); door.position.set(0, 1.6 + 0.6, D2 + 0.02); g.add(door);
  const arch = new THREE.Mesh(new THREE.CircleGeometry(dw / 2, 16, 0, Math.PI), L(0x5a3a22)); arch.position.set(0, 3.8, D2 + 0.02); g.add(arch);
  const fan = new THREE.Mesh(new THREE.CircleGeometry(dw / 2 - 0.25, 16, 0, Math.PI), glowMat(0xffd9a8)); fan.position.set(0, 3.85, D2 + 0.03); g.add(fan);
  const cols = o.cols || 3, sw = bw * 0.6 / cols;
  for (let c = 0; c < cols; c++) { const x = -bw * 0.3 + (c + 0.5) * sw; const w = new THREE.Mesh(new THREE.PlaneGeometry(sw * 0.75, H - 8.5), dark); w.position.set(x, 6 + (H - 8.5) / 2, D2 + 0.02); g.add(w);
    for (let y = 9; y < H - 2.5; y += 3.6) { const sp = new THREE.Mesh(new THREE.PlaneGeometry(sw * 0.8, 0.5), stone); sp.position.set(x, y, D2 + 0.03); g.add(sp); } }
  if (o.text) { const t = textPanel(bw * 0.85, 0.7, o.text, '#' + new THREE.Color(o.stone || 0xddd3bd).getHexString(), '#5a5446', '600 44px Georgia, serif'); t.position.set(0, 5.3, D2 + 0.03); g.add(t); }
  const steps = 4; for (let i = 0; i < steps; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(bw + 4 - i * 0.6, 0.18, 3 - i * 0.5), stone); st.position.set(0, 0.09 + i * 0.18, D2 + (3 - i * 0.5) / 2); g.add(st); }
  addSolid({ f: (() => { const P = (a, d) => [e.px + (-e.nz) * a + e.nx * d, e.pz + e.nx * a + e.nz * d]; const c = [P(-bw / 2, 0), P(bw / 2, 0), P(bw / 2, D2), P(-bw / 2, D2)]; let r = c.flat(); if (ringArea(r) < 0) r = reverseRing(r); return r; })(), top: H, mh: 0, name: o.name || 'bay', kind: 2 });
  return g;
}
const FRONTS = {};
function screenFront(e, o) { // pier-and-window front (from photos): steps, square piers, tall windows over doors, a band carrying the carved name, optional medallions and copper cornice
  const g = wallFrame(e), L = c => new THREE.MeshLambertMaterial({ color: c }), W = Math.min(o.w || e.L - 4, e.L - 1), H = o.h, D2 = o.depth || 1.2;
  const pier = L(o.pier), stone = L(o.stone || o.pier), glass = new THREE.MeshLambertMaterial({ color: 0x27303a, emissive: 0x2a1c0c }), wood = L(o.door || 0x5a3e26);
  const steps = o.steps || 4; for (let i = 0; i < steps; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(W + 2 - i * 0.5, 0.2, 2.4 + D2 - i * 0.5), stone); st.position.set(0, 0.1 + i * 0.2, (2.4 + D2 - i * 0.5) / 2); g.add(st); }
  const base = steps * 0.2, bayW = W / o.n, pierW = bayW * (o.pierFrac || 0.32), bandY = H - (o.band || 2.2);
  if (o.panel) { const p = new THREE.Mesh(new THREE.BoxGeometry(W + 0.4, bandY - base, 0.3), L(o.panel)); p.position.set(0, base + (bandY - base) / 2, 0.15); g.add(p); }
  for (let i = 0; i <= o.n; i++) { const x = -W / 2 + i * bayW; const pm = new THREE.Mesh(new THREE.BoxGeometry(pierW, bandY - base, D2), pier); pm.position.set(x, base + (bandY - base) / 2, D2 / 2); g.add(pm); }
  for (let i = 0; i < o.n; i++) { const x = -W / 2 + (i + 0.5) * bayW, ww = bayW - pierW - 0.3; const doorH = o.doors && (o.doors === 'all' || Math.abs(i - (o.n - 1) / 2) < 1.1) ? 3 : 0;
    if (doorH) { const d = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(ww, 2.4), doorH), wood); d.position.set(x, base + doorH / 2, 0.32); g.add(d); }
    const wy0 = base + (doorH ? doorH + 0.5 : 0.9), wh = bandY - 0.6 - wy0; const w = new THREE.Mesh(new THREE.PlaneGeometry(ww, wh), glass); w.position.set(x, wy0 + wh / 2, 0.32); g.add(w);
    for (let k = 1; k < 4; k++) { const m = new THREE.Mesh(new THREE.PlaneGeometry(ww, 0.08), L(0x1b1f24)); m.position.set(x, wy0 + wh * k / 4, 0.33); g.add(m); }
    if (o.medallion) { const m = new THREE.Mesh(new THREE.CircleGeometry(Math.min(0.7, pierW * 0.4), 20), stone); m.position.set(-W / 2 + i * bayW, bandY - 1.3, D2 + 0.02); g.add(m); } }
  const band = new THREE.Mesh(new THREE.BoxGeometry(W + 1, H - bandY, D2 + 0.2), L(o.bandCol || o.pier)); band.position.set(0, bandY + (H - bandY) / 2, D2 / 2); g.add(band);
  if (o.cornice) { const c = new THREE.Mesh(new THREE.BoxGeometry(W + 1.8, 0.6, D2 + 1), L(o.cornice)); c.position.set(0, H + 0.3, D2 / 2 + 0.3); g.add(c); }
  if (o.text) { const bg = '#' + new THREE.Color(o.bandCol || o.pier).getHexString(); const t = textPanel(Math.min(W * 0.85, o.text.length * 0.8), 1, o.text, bg, o.textCol || '#e6dcc6', '600 50px Georgia, serif'); t.position.set(0, bandY + (H - bandY) / 2, D2 + 0.12); g.add(t); }
  addSolid({ f: (() => { const P = (a, d) => [e.px + (-e.nz) * a + e.nx * d, e.pz + e.nx * a + e.nz * d]; const c = [P(-W / 2, 0), P(W / 2, 0), P(W / 2, D2 + 2), P(-W / 2, D2 + 2)]; let r = c.flat(); if (ringArea(r) < 0) r = reverseRing(r); return r; })(), top: base, mh: 0, name: 'steps', kind: 9 });
  return g;
}
function buildNickels() { // Nickels Arcade (1918) on State St: cream terracotta front, two giant columns in the arcade mouth, name in the frieze, glass-roofed passage behind
  const e = frontEdge('Nickels Arcade', 1, 0, 12); if (!e) return; const g = wallFrame(e), L = c => new THREE.MeshLambertMaterial({ color: c });
  const tx = -e.nz, tz = e.nx; let a0 = 0, bd = 1e9; for (const u of D.U || []) for (let i = 1; i < u.length; i += 2) { const d = Math.hypot(u[i] - e.px, u[i + 1] - e.pz); if (d < bd && d < 15) { bd = d; a0 = (u[i] - e.px) * tx + (u[i + 1] - e.pz) * tz; } }
  const W = e.L, H = 12.5, cream = L(0xe8e2d2), trimM = L(0xd9d1bd), dark = new THREE.MeshLambertMaterial({ color: 0x2a3440, emissive: 0x1a140c }), ow = 6.4;
  const bay = (x0, x1) => { if (x1 - x0 < 0.5) return; const w = x1 - x0, cx = (x0 + x1) / 2; const b = new THREE.Mesh(new THREE.BoxGeometry(w, H, 0.4), cream); b.position.set(cx, H / 2, 0.2); g.add(b);
    for (const y of [5.6, 8.6]) { const n = Math.max(1, Math.round(w / 2.6)); for (let k = 0; k < n; k++) { const wx = x0 + (k + 0.5) * w / n; const wm = new THREE.Mesh(new THREE.PlaneGeometry(w / n - 0.7, 2.1), dark); wm.position.set(wx, y, 0.41); g.add(wm); } }
    const sf = new THREE.Mesh(new THREE.PlaneGeometry(w - 1, 2.8), glowMat(0xffe4bd)); sf.position.set(cx, 1.9, 0.41); g.add(sf);
    const aw = new THREE.Mesh(new THREE.BoxGeometry(w - 0.8, 0.5, 0.9), L(0x1d2733)); aw.position.set(cx, 3.6, 0.8); g.add(aw); };
  bay(-W / 2, a0 - ow / 2); bay(a0 + ow / 2, W / 2);
  for (const x of [a0 - ow / 2 - 0.5, a0 + ow / 2 + 0.5]) { const pl = new THREE.Mesh(new THREE.BoxGeometry(1, H - 1.4, 0.9), trimM); pl.position.set(x, (H - 1.4) / 2, 0.45); g.add(pl); }
  const cg = new THREE.CylinderGeometry(0.42, 0.48, 8.2, 16); for (const x of [a0 - 1.15, a0 + 1.15]) { const c = new THREE.Mesh(cg, cream); c.position.set(x, 4.1, 0.6); g.add(c); const cap = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.4, 1.2), trimM); cap.position.set(x, 8.3, 0.6); g.add(cap); }
  const lint = new THREE.Mesh(new THREE.BoxGeometry(ow + 2, H - 8.5, 0.9), cream); lint.position.set(a0, 8.5 + (H - 8.5) / 2, 0.45); g.add(lint);
  const t = textPanel(ow + 0.5, 0.75, 'NICKELS ARCADE', '#e8e2d2', '#6a6252', '600 44px Georgia, serif'); t.position.set(a0, 9.6, 0.91); g.add(t);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(ow - 0.6, 3.2), new THREE.MeshLambertMaterial({ color: 0x9fb3c2, emissive: 0x2a3a48, transparent: true, opacity: 0.6, side: THREE.DoubleSide })); glass.position.set(a0, 8.3, -1.5); glass.rotation.x = -0.25; g.add(glass);
  const corn = new THREE.Mesh(new THREE.BoxGeometry(W + 0.6, 0.6, 1.1), trimM); corn.position.set(0, H + 0.3, 0.5); g.add(corn);
  landmarks['Nickels Arcade'] = { x: e.px + e.nx * 6 + tx * a0, z: e.pz + e.nz * 6 + tz * a0 }; FRONTS['Nickels Arcade'] = e;
}
function loggia(e, o) { // three open arches between flat pilasters, name in the frieze, broad steps (Clements Library, from photo)
  const g = wallFrame(e), L = c => new THREE.MeshLambertMaterial({ color: c }), stone = L(o.col), dark = new THREE.MeshLambertMaterial({ color: 0x2a2e33, emissive: 0x1a120a });
  const W = o.w, H = o.h, D2 = 2.4, n = 3, aw = W / (n + 0.9), ah = H * 0.62;
  for (let i = 0; i < 5; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(W + 3 - i * 0.6, 0.2, D2 + 3 - i * 0.6), stone); st.position.set(0, 0.1 + i * 0.2, (D2 + 3 - i * 0.6) / 2); g.add(st); }
  const back = new THREE.Mesh(new THREE.PlaneGeometry(W, ah), dark); back.position.set(0, 1 + ah / 2, 0.05); g.add(back);
  for (let i = 0; i < 3; i++) { const x = (i - 1) * aw * 1.05; const d = new THREE.Mesh(new THREE.PlaneGeometry(aw * 0.45, 2.8), glowMat(0xffdcae)); d.position.set(x, 2.4, 0.07); g.add(d); }
  const xs = [-W / 2, -aw * 0.525 - aw / 2 + aw * 0.5 - aw * 0.525, 0, 0, W / 2];
  const pil = x => { const pm = new THREE.Mesh(new THREE.BoxGeometry(0.9, H - 1, D2), stone); pm.position.set(x, 1 + (H - 1) / 2, D2 / 2); g.add(pm); };
  for (let i = 0; i <= 3; i++) pil((i - 1.5) * aw * 1.05);
  for (let i = 0; i < 3; i++) { const x = (i - 1) * aw * 1.05; const sp = new THREE.Mesh(new THREE.BoxGeometry(aw * 1.05 - 0.9, H - 1 - ah, D2), stone); sp.position.set(x, 1 + ah + (H - 1 - ah) / 2, D2 / 2); g.add(sp);
    const ring = new THREE.Mesh(new THREE.RingGeometry(aw * 0.45, aw * 0.55, 20, 1, 0, Math.PI), stone); ring.position.set(x, 1 + ah - aw * 0.5, D2 + 0.01); g.add(ring);
    const sh = new THREE.Shape(); const r = aw * 0.5; sh.moveTo(-r, 0); sh.lineTo(-r, r); sh.lineTo(r, r); sh.lineTo(r, 0); sh.absarc(0, 0, r, 0, Math.PI, false); const sm = new THREE.Mesh(new THREE.ShapeGeometry(sh, 16), stone); sm.position.set(x, 1 + ah - r, D2 + 0.005); g.add(sm); }
  const ent = new THREE.Mesh(new THREE.BoxGeometry(W + 0.8, 1.2, D2 + 0.3), stone); ent.position.set(0, H + 0.6, D2 / 2); g.add(ent);
  if (o.text) { const t = textPanel(Math.min(W * 0.9, o.text.length * 0.6), 0.7, o.text, '#' + new THREE.Color(o.col).getHexString(), '#5a5446', '600 44px Georgia, serif'); t.position.set(0, H + 0.6, D2 + 0.16); g.add(t); }
  return g;
}
function buildStadiumM() { // the granite block M sculpture outside the Big House's main gate, under the big M sign
  let at = null; for (let a = -0.9; a < 0.9 && !at; a += 0.15) for (let r = 150; r < 200; r += 8) { const x = ST.x + Math.sin(Math.PI * 0.75 + a) * r, z = ST.z + Math.cos(Math.PI * 0.75 + a) * r; if (!insideSolid(x, z, 6) && !insideSolid(x + 6, z + 6, 3) && !insideSolid(x - 6, z - 6, 3)) { at = { x, z }; break; } }
  if (!at) return; const g = new THREE.Group(), gran = new THREE.MeshLambertMaterial({ color: 0x3f4550 });
  const M = blockM(5, 1.4, 0x3f4550, null); M.rotation.x = -Math.PI / 2 + 0.35; M.position.set(0, 1.1, 0); g.add(M);
  const base = new THREE.Mesh(new THREE.BoxGeometry(7, 0.6, 4.5), new THREE.MeshLambertMaterial({ color: 0x8a8580 })); base.position.y = 0.3; g.add(base);
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 7, 0.5), new THREE.MeshLambertMaterial({ color: 0x2a2f36 })); post.position.set(-4.5, 3.5, -3); g.add(post);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.4, 0.5), new THREE.MeshLambertMaterial({ color: 0x00274c })); sign.position.set(-4.5, 7.5, -3); g.add(sign);
  for (const sd of [1, -1]) { const m2 = blockM(2.4, 0.06, MAIZE, null); m2.position.set(-4.5, 7.5, -3 + sd * 0.29); if (sd < 0) m2.rotation.y = Math.PI; g.add(m2); }
  g.position.set(at.x, stadiumH(at.x, at.z), at.z); g.rotation.y = Math.atan2(ST.x - at.x, ST.z - at.z) + Math.PI; scene.add(g);
  addSolid({ f: [at.x - 3.5, at.z - 2.3, at.x + 3.5, at.z - 2.3, at.x + 3.5, at.z + 2.3, at.x - 3.5, at.z + 2.3], top: 0.6, mh: 0, name: 'Block M', kind: 9 });
  interactables.push({ x: at.x, z: at.z, r: 6, label: 'Take a photo at the Block M', act: () => { me.danceT = 2.5; toast('Click. Every Michigan student has this exact photo. Go Blue!', 4); act('block_m_photo'); } });
  landmarks['Stadium Block M'] = { x: at.x + 5, z: at.z + 5, minor: true };
}
function buildLandmarkFronts() { // signature fronts of the big central-campus buildings, from photos
  const F = [
    ['Angell Hall', -1, 0, { n: 8, h: 15, w: 34, r: 0.75, col: 0xe1d8c5, text: 'ANGELL HALL', depth: 3.4, arches: 0 }], // eight giant Doric columns on State Street
    ['University of Michigan Museum of Art', -1, 0, { n: 4, h: 10, w: 13, r: 0.45, col: 0xe6ded0, text: 'ALUMNI MEMORIAL HALL', depth: 2.4 }],
    ['Rackham School of Graduate Studies', 0, 1, { n: 6, h: 9, w: 18, r: 0.45, col: 0xe0d8c6, text: 'HORACE H. RACKHAM', depth: 2, door: 0x6a5232 }],
  ];
  const done = [];
  for (const [name, dx, dz, o] of F) { try { const e = frontEdge(name, dx, dz, 12); if (!e) continue; portico(e, o); FRONTS[name] = e; done.push(name); } catch (err) { console.warn(name, err); } }
  const S = [ // pier-and-window fronts matched to photos
    ['Hill Auditorium', 0, 1, { n: 5, h: 13, w: 22, pier: 0xe3d8c2, panel: 0xd9cdb4, bandCol: 0x8a4630, text: 'HILL AUDITORIUM', doors: 'all', pierFrac: 0.3, band: 2.6, cornice: 0x9a4a32 }], // cream limestone screen with 6 piers and doors in brick, name carved above, red tile roofline
    ['Hatcher Graduate Library', 0, -1, { n: 7, h: 13, w: 30, pier: 0x7e4330, stone: 0xd8cfbc, bandCol: 0x7e4330, text: 'GRADUATE LIBRARY', doors: 1, medallion: 1, pierFrac: 0.38, band: 2.4, cornice: 0x5e8f7e, steps: 5 }], // dark brick piers, tall windows, round medallions, green copper cornice, broad steps
  ];
  const T = [ // limestone entrance bays, from photos
    ['Michigan Union', 1, 0, { w: 9, extra: 6, brickTower: 0x8a4a36, text: 'MICHIGAN UNION', cols: 3, name: 'Michigan Union' }], // brick tower over a limestone bay on State Street
    ['Michigan League', 0, 1, { w: 10, extra: 2, text: 'MICHIGAN LEAGUE', cols: 3, name: 'Michigan League' }],
  ];
  for (const [name, dx, dz, o] of T) { try { const e = frontEdge(name, dx, dz, 12); if (!e) continue; towerBay(e, o); FRONTS[name] = e; done.push(name); } catch (err) { console.warn(name, err); } }
  try { const e = frontEdge('William L. Clements Library', 0, -1, 12); if (e) { loggia(e, { w: 15, h: 9, col: 0xe3dac6, text: 'WILLIAM L. CLEMENTS LIBRARY' }); FRONTS['William L. Clements Library'] = e; done.push('Clements'); } } catch (err) { console.warn(err); }
  for (const [name, dx, dz, o] of S) { try { const e = frontEdge(name, dx, dz, 12); if (!e) continue; screenFront(e, o); FRONTS[name] = e; done.push(name); } catch (err) { console.warn(name, err); } }
  console.log('landmark fronts', done.length, done.join(', '));
}
function openFront(name) { // longest edge of a named building whose outside is open ground (a street or lawn)
  let bi = -1, ba = 0; for (let i = 0; i < D.B.length; i++) { const b = D.B[i]; if (b[3] < 0 || NAMES[b[3]].replace(/\u00a0/g, ' ') !== name.replace(/\u00a0/g, ' ')) continue; const a = Math.abs(ringArea(b.slice(6))); if (a > ba) { ba = a; bi = i; } }
  if (bi < 0) return null; const n = (D.B[bi].length - 6) / 2; let best = null;
  for (let k = 0; k < n; k++) { const e = edgeOf(bi, k); if (e.L < 10) continue; if (insideSolid(e.px + e.nx * 7, e.pz + e.nz * 7, 1) || insideSolid(e.px + e.nx * 2, e.pz + e.nz * 2, 1)) continue; if (!best || e.L > best.L) best = e; }
  if (best) best.h = D.B[bi][0]; return best;
}
function dormFront(name, label, o) { // entrance: stone surround, lit double doors, a canopy and the carved name
  const e = openFront(name); if (!e) return false; o = o || {}; FRONTS[name] = e;
  const g = wallFrame(e), L = c => new THREE.MeshLambertMaterial({ color: c }), stone = L(o.stone || 0xd9cfba);
  const sur = new THREE.Mesh(new THREE.BoxGeometry(4.4, 4.2, 0.35), stone); sur.position.set(0, 2.1, 0.17); g.add(sur);
  const door = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.9), glowMat(0xb88a52)); door.position.set(0, 1.45, 0.36); g.add(door);
  const mull = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.9, 0.05), L(0x2a2a2a)); mull.position.set(0, 1.45, 0.38); g.add(mull);
  if (o.arch) { const ar = new THREE.Mesh(new THREE.CircleGeometry(1.3, 18, 0, Math.PI), glowMat(0x9a6a3a)); ar.position.set(0, 2.9, 0.37); g.add(ar); }
  const can = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.25, 1.8), L(o.canopy || 0x23303e)); can.position.set(0, o.arch ? 4.4 : 3.3, 0.9); g.add(can);
  const sn = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.06, 1.8), L(0xf4f6f8)); sn.position.set(0, (o.arch ? 4.4 : 3.3) + 0.15, 0.9); g.add(sn);
  const t = textPanel(Math.min(9, label.length * 0.42 + 1), 0.7, label, o.signBg || '#d9cfba', o.signFg || '#3a3226', '600 44px Georgia, serif'); t.position.set(0, (o.arch ? 4.4 : 3.3) + 1.0, 0.2); g.add(t);
  for (const sx of [-1.7, 1.7]) { const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), glowMat(0xffe2a8)); lamp.position.set(sx * 1.45, 2.7, 0.5); g.add(lamp); }
  landmarks[label] = { x: e.px + e.nx * 4, z: e.pz + e.nz * 4, minor: true };
  return true;
}
function buildDorms() {
  const L = [['East Quadrangle', 'EAST QUAD', { arch: true }], ['West Quadrangle', 'WEST QUAD', { arch: true }], ['South Quadrangle', 'SOUTH QUAD', { canopy: 0x00274c }], ['North Quadrangle', 'NORTH QUAD', { canopy: 0x2e3a44, stone: 0xbfb6a6 }],
    ['Mosher-Jordan Hall', 'MOSHER-JORDAN', { arch: true }], ['Markley Hall', 'MARKLEY HALL', { canopy: 0x00274c }], ['Stockwell', 'STOCKWELL HALL', { arch: true }], ['Alice Lloyd Hall', 'ALICE LLOYD HALL', {}], ['Couzens Hall', 'COUZENS HALL', { arch: true }],
    ['Bursley Hall', 'BURSLEY HALL', { canopy: 0x00274c }], ['Martha Cook Building', 'MARTHA COOK', { arch: true, stone: 0xcfc6b2 }], ['Betsy Barbour Residence', 'BETSY BARBOUR', { arch: true }], ['Helen Newberry Residence', 'HELEN NEWBERRY', { arch: true }],
    ['Fletcher Hall', 'FLETCHER HALL', {}], ['Munger Graduate Residences', 'MUNGER RESIDENCES', { canopy: 0x2e3a44 }], ['Henderson House', 'HENDERSON HOUSE', {}]];
  DORM_NAMES = L.map(x => x[0]);
  let n = 0; for (const [nm, lab, o] of L) { try { if (dormFront(nm, lab, o)) n++; } catch (e) { console.warn(nm, e); } }
  console.log('dorm fronts', n);
  const U = [['Shapiro Undergraduate Library', 'SHAPIRO LIBRARY · THE UGLI', { canopy: 0x2e3a44 }], ['Mason Hall', 'MASON HALL', {}], ['Haven Hall', 'HAVEN HALL', {}], ['Tisch Hall', 'TISCH HALL', {}],
    ['East Hall', 'EAST HALL', { arch: true }], ['Department of Chemistry Building', 'CHEMISTRY', { arch: true }], ['Weiser Hall', 'WEISER HALL', { canopy: 0x2e3a44 }], ['Ruthven Building', 'RUTHVEN BUILDING', { arch: true }],
    ['Robben W. and Aldyth L. Fleming Building', 'FLEMING ADMINISTRATION', {}], ['Duderstadt Center', 'DUDERSTADT CENTER', { canopy: 0x2e3a44 }], ['Pierpont Commons', 'PIERPONT COMMONS', { canopy: 0x00274c }],
    ['Crisler Center', 'CRISLER CENTER', { canopy: 0x00274c }], ['Schembechler Hall', 'SCHEMBECHLER HALL', { canopy: 0x00274c }], ['Chrysler Center', 'CHRYSLER CENTER', { canopy: 0x2e3a44 }], ['Bob and Betty Beyster Building', 'BEYSTER BUILDING', { canopy: 0x2e3a44 }],
    ['Randall Lab', 'RANDALL LABORATORY', { arch: true }], ['Lorch Hall', 'LORCH HALL', { arch: true }], ['Lane Hall', 'LANE HALL', { arch: true }], ['Power Center for the Performing Arts', 'POWER CENTER', { canopy: 0x2e3a44 }],
    ['School of Education Building', 'SCHOOL OF EDUCATION', { arch: true }], ['Kelsey Museum of Archaeology', 'KELSEY MUSEUM', { arch: true }], ['Undergraduate Science Building', 'UNDERGRADUATE SCIENCE', { canopy: 0x2e3a44 }],
    ['Biological Sciences Building', 'BIOLOGICAL SCIENCES', { canopy: 0x2e3a44 }], ['Modern Languages Building', 'MODERN LANGUAGES', {}], ['College of Literature, Science, and the Arts', 'LSA BUILDING', {}],
    ['Trotter Multicultural Center', 'TROTTER CENTER', { canopy: 0x00274c }], ['Bentley Historical Library', 'BENTLEY LIBRARY', {}], ['Earl V. Moore Building', 'MOORE BUILDING · MUSIC', {}],
    ['Walgreen Drama Center', 'WALGREEN DRAMA CENTER', { canopy: 0x2e3a44 }], ['Ford Motor Company Robotics Building', 'FORD ROBOTICS', { canopy: 0x2e3a44 }], ['Gerald R. Ford School of Public Policy - Weill Hall', 'FORD SCHOOL · WEILL HALL', { canopy: 0x2e3a44 }],
    ['Palmer Commons', 'PALMER COMMONS', { canopy: 0x2e3a44 }], ['Hutchins Hall', 'HUTCHINS HALL', { arch: true, stone: 0xaaa292 }], ['West Hall', 'WEST HALL', { arch: true }], ['Herbert H. Dow Building', 'H. H. DOW BUILDING', {}]];
  let u = 0; for (const [nm, lab, o] of U) { try { if (dormFront(nm, lab, o)) u++; } catch (e) { console.warn(nm, e); } }
  console.log('university fronts', u, 'of', U.length);
}
// ---- Michigan trivia in the Fishbowl (Angell Hall), and Michigan Daily boxes around campus
const TRIVIA = [
  ['What year was the University of Michigan founded?', ['1817', '1837', '1855'], 0],
  ['What is the official name of the Cube on Regents Plaza?', ['Endover', 'The Spinner', 'Monolith'], 0],
  ['What instrument lives at the top of Burton Memorial Tower?', ['A pipe organ', 'A carillon', 'A gong'], 1],
  ['Who wrote “The Victors” in 1898?', ['Louis Elbel', 'John Philip Sousa', 'Fielding Yost'], 0],
  ['On the steps of which building did JFK propose the Peace Corps in 1960?', ['Angell Hall', 'The Michigan Union', 'Hill Auditorium'], 1],
  ['What happens if you step on the bronze M on the Diag?', ['Free cookies', 'You fail your first blue book exam', 'Good luck all year'], 1],
  ['Where is the Rock?', ['Washtenaw & Hill', 'State & Liberty', 'Main & William'], 0],
  ['Michigan Stadium’s official capacity is about…', ['85,000', '107,601', '125,000'], 1],
  ['The Michigan Daily was founded in…', ['1890', '1925', '1960'], 0],
  ['Hill Auditorium is named after…', ['Arthur Hill', 'Henry Hill', 'The hill it sits on'], 0],
];
let quiz = null;
function openTrivia() {
  if (state !== 'play') return; act('trivia'); state = 'choice'; try { document.exitPointerLock && document.exitPointerLock(); } catch (e) {}
  const order = TRIVIA.map((q, i) => i).sort(() => Math.random() - 0.5).slice(0, 5); quiz = { order, i: 0, score: 0 };
  let el = $('#trivia'); if (!el) { el = document.createElement('div'); el.id = 'trivia'; el.className = 'panel'; el.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:60;max-width:440px;width:calc(100% - 32px);padding:20px;background:rgba(0,39,76,.96);color:#fff;border-radius:14px;border:2px solid #ffcb05;font:15px Inter,system-ui,sans-serif'; document.body.appendChild(el); }
  el.style.display = 'block'; drawTrivia();
}
function drawTrivia() {
  const el = $('#trivia'), q = TRIVIA[quiz.order[quiz.i]];
  el.innerHTML = `<div style="color:#ffcb05;font-weight:700;letter-spacing:.08em;font-size:12px">THE FISHBOWL · QUESTION ${quiz.i + 1} OF 5 · SCORE ${quiz.score}</div><div style="font-size:18px;margin:10px 0 14px">${q[0]}</div>` + q[1].map((a, k) => `<button class="btn" data-k="${k}" style="display:block;width:100%;margin:6px 0;text-align:left">${k + 1}. ${a}</button>`).join('') + '<div style="opacity:.7;font-size:12px;margin-top:8px">Press 1, 2 or 3 · Esc to leave</div>';
  el.querySelectorAll('button').forEach(b => b.onclick = () => answerTrivia(+b.dataset.k));
}
function answerTrivia(k) {
  if (!quiz) return; const q = TRIVIA[quiz.order[quiz.i]], ok = k === q[2]; if (ok) quiz.score++;
  toast(ok ? 'Correct! Go Blue.' : 'Nope: ' + q[1][q[2]] + '.', 2.5); quiz.i++;
  if (quiz.i >= 5) { const sc = quiz.score; closeTrivia(); toast(`Fishbowl trivia: ${sc}/5. ` + (sc === 5 ? 'Perfect! You get a free bluebook.' : sc >= 3 ? 'Solid. You’re a real Wolverine.' : 'Go study in the Ugli.'), 5); track('trivia_done', { score: sc }); if (sc >= 3) missionEvent('trivia'); if (sc === 5) { achieved.add('Trivia master'); store.set('mq.ach', [...achieved]); } }
  else drawTrivia();
}
function closeTrivia() { const el = $('#trivia'); if (el) el.style.display = 'none'; quiz = null; state = 'play'; }
addEventListener('keydown', e => { if (!quiz) return; if (e.code === 'Escape') { e.stopImmediatePropagation(); closeTrivia(); } const k = { Digit1: 0, Digit2: 1, Digit3: 2 }[e.code]; if (k !== undefined) answerTrivia(k); }, true);
const DAILY = ['MICHIGAN BEATS OSU, STUDENTS STORM FIELD', 'SQUIRREL STEALS ENTIRE BAGEL ON DIAG', 'UGLI EXTENDS HOURS FOR FINALS SEASON', 'ROCK REPAINTED FOUR TIMES IN ONE NIGHT', 'RICK’S LINE REACHES CHURCH STREET RECORD', 'SNOWBALL FIGHT ON THE DIAG DRAWS HUNDREDS', 'CUBE SPUN SO HARD IT SQUEAKED, WITNESSES SAY'];
function buildDailyBoxes() {
  const spots = [[8, 20], [-150, 40], [-268, 205], [300, 175], [-180, -60], [60, -215]]; const blue = new THREE.MeshLambertMaterial({ color: 0x1f4e9c });
  const tex = canvasTex(256, 128, (c, W, H) => { c.fillStyle = '#f4f1e6'; c.fillRect(0, 0, W, H); c.fillStyle = '#111'; c.font = '700 22px Georgia, serif'; c.textAlign = 'center'; c.fillText('The Michigan Daily', W / 2, 30); c.fillRect(16, 40, W - 32, 2); c.font = '600 15px Georgia, serif'; c.fillText('MICHIGAN 30, OSU 24', W / 2, 66); c.fillStyle = '#777'; for (let y = 80; y < H - 8; y += 8) c.fillRect(20, y, W - 40, 3); });
  for (const [x, z] of spots) {
    if (insideSolid(x, z, 0.5)) continue;
    const g = new THREE.Group(); g.position.set(x, stadiumH(x, z), z); g.rotation.y = hash(x * 7 + z) * 6.28; scene.add(g);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.0, 0.5), blue); box.position.y = 0.5; g.add(box);
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.24), new THREE.MeshLambertMaterial({ map: tex })); win.position.set(0, 0.8, 0.26); g.add(win);
    const snow = new THREE.Mesh(new THREE.BoxGeometry(0.57, 0.06, 0.52), new THREE.MeshLambertMaterial({ color: 0xf4f6f8 })); snow.position.y = 1.03; g.add(snow);
    interactables.push({ x, z, r: 1.6, label: 'Grab a Michigan Daily', act: () => { act('daily'); toast('The Michigan Daily: “' + DAILY[Math.floor(Math.random() * DAILY.length)] + '”', 5); } });
  }
}
// ---- The Blue Bus between Central and North Campus
function makeBus(label) {
  const g = new THREE.Group(), L = c => new THREE.MeshLambertMaterial({ color: c });
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.55, 2.9, 12), L(0x00274c)); body.position.y = 1.75; g.add(body);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.57, 0.25, 12.02), L(0xffcb05)); stripe.position.y = 1.0; g.add(stripe);
  const win = new THREE.MeshBasicMaterial({ color: 0x8fb0cc, toneMapped: false });
  for (const sx of [-1, 1]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(10.4, 1.0), win); w.position.set(sx * 1.285, 2.3, -0.3); w.rotation.y = sx * Math.PI / 2; g.add(w); }
  const ws = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.4), win); ws.position.set(0, 2.2, 6.01); g.add(ws);
  const sign = textPanel(2.2, 0.32, label, '#111', '#ffb000', '700 40px Oswald, Impact, sans-serif'); sign.position.set(0, 3.0, 6.02); g.add(sign);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.1, 11.9), L(0xf4f6f8)); roof.position.y = 3.25; g.add(roof);
  for (const z of [-3.8, 3.6]) for (const sx of [-1, 1]) { const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 14), L(0x1a1a1a)); wh.rotation.z = Math.PI / 2; wh.position.set(sx * 1.2, 0.5, z); g.add(wh); }
  for (const sx of [-0.8, 0.8]) { const hl = new THREE.Mesh(new THREE.CircleGeometry(0.16, 10), glowMat(0xfff4d0)); hl.position.set(sx, 0.9, 6.02); g.add(hl); }
  return g;
}
function buildBuses() {
  const stops = [{ name: 'Central Campus', x: 20, z: -205, to: 1, sign: 'NORTHWOOD' }, { name: 'North Campus (Pierpont)', x: 1705, z: -1600, to: 0, sign: 'CENTRAL' }];
  for (const st of stops) {
    const r = nearestRoad(st.x, st.z); if (!r) continue; st.rx = r[0]; st.rz = r[1];
    const dx = st.x - r[0], dz = st.z - r[1], L = Math.hypot(dx, dz) || 1; st.nx = dx / L; st.nz = dz / L; // toward the sidewalk
    const bus = makeBus(st.sign); bus.position.set(r[0] + st.nx * 1.2, 0, r[1] + st.nz * 1.2); bus.rotation.y = Math.atan2(-st.nz, st.nx); scene.add(bus);
    const sx = r[0] + st.nx * 4.2, sz = r[1] + st.nz * 4.2; st.sx = sx; st.sz = sz;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), new THREE.MeshLambertMaterial({ color: 0x555555 })); pole.position.set(sx, 1.3, sz); scene.add(pole);
    const ps = textPanel(0.9, 0.5, 'BUS', '#00274c', '#ffcb05'); ps.position.set(sx, 2.4, sz); ps.rotation.y = Math.atan2(-st.nx, -st.nz); scene.add(ps);
    const ps2 = ps.clone(); ps2.rotation.y += Math.PI; scene.add(ps2);
    landmarks['Blue Bus · ' + st.name] = { x: sx, z: sz, minor: true };
  }
  for (const st of stops) { if (st.sx === undefined) continue; const dst = stops[st.to]; if (dst.sx === undefined) continue;
    interactables.push({ x: st.sx, z: st.sz, r: 5, label: 'Ride the Blue Bus to ' + dst.name, act: () => { act('blue_bus'); missionEvent('bus'); fade(() => { teleport(dst.sx + dst.nx * 2, dst.sz + dst.nz * 2); toast('The Blue Bus drops you at ' + dst.name + '. ' + (dst.to === 0 ? 'Duderstadt, the Wave Field and Lurie Tower are close by.' : 'Back in the middle of it all.'), 5); }); } }); }
}
function buildZingermans() { // the deli in Kerrytown: brick corner building and a line out the door
  const a = Object.entries(BIZ_AT).find(([k]) => /^Zingerman's Deli$/.test(k)); if (!a) return; const at = a[1];
  const g = featuredFront(at, 'Deli', 0xffe2b0);
  for (let i = 0; i < 9; i++) { const p = makePerson(randomLook(2200 + i)); p.position.set(2.6 + i * 0.75, 0, 1.2 + Math.sin(i) * 0.15); p.rotation.y = -Math.PI / 2; g.add(p); }
  const ch = textPanel(1.6, 0.9, 'Reubens!', '#1d1d1d', '#f4f1e6', '600 40px Georgia, serif'); ch.position.set(-2.6, 0.75, 0.9); g.add(ch);
  landmarks["Zingerman's Deli"] = { x: at.px + at.nx * 3, z: at.pz + at.nz * 3, biz: true };
}
function buildYost() { // Yost Ice Arena: walk in and skate (slippery!) under the banners
  const at = openFront('Yost Ice Arena'); if (!at) return;
  const W = 34, L = 66, H = 14;
  landmarks['Yost Ice Arena'] = { x: at.px + at.nx * 4, z: at.pz + at.nz * 4 };
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#7a3a2a'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 12; x < w; x += 24) { c.fillStyle = `rgb(${120 + Math.random() * 30},${55 + Math.random() * 15},${40 + Math.random() * 10})`; c.fillRect(x + 1, y + 1, 22, 6); } }, true); wt.repeat.set(8, 2);
  const r = roomShell('Yost Ice Arena', 3500, -3200, W, L, H, wt, 0xdfe9f2, 0x2a2f36);
  r.name = 'Yost Ice Arena'; r.at = at; r.hemi = 0.9; r.amb = 0.18; r.ice = true; r.spawn = [0, L / 2 - 1.6, Math.PI]; r.hello = 'Yost Ice Arena. The ice is slick: you’re skating now. Go Blue hockey!'; r.bye = 'Back out on State Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const ice = new THREE.Mesh(new THREE.PlaneGeometry(26, 58), new THREE.MeshLambertMaterial({ map: canvasTex(128, 256, (c, w, h) => { c.fillStyle = '#f4f9fd'; c.fillRect(0, 0, w, h); c.fillStyle = '#c8102e'; c.fillRect(0, h / 2 - 2, w, 4); c.fillRect(0, h * 0.06, w, 1.5); c.fillRect(0, h * 0.94, w, 1.5); c.fillStyle = '#1d3a8a'; c.fillRect(0, h * 0.36, w, 4); c.fillRect(0, h * 0.64, w, 4); c.strokeStyle = '#1d3a8a'; c.lineWidth = 2; c.beginPath(); c.arc(w / 2, h / 2, 18, 0, 7); c.stroke(); c.fillStyle = '#ffcb05'; c.font = '900 40px Arial Black, Impact'; c.textAlign = 'center'; c.fillText('M', w / 2, h / 2 + 14); }) }));
  ice.rotation.x = -Math.PI / 2; ice.position.y = 0.08; g.add(ice);
  for (const [x, z, w, d] of [[-13.2, 0, 0.3, 58], [13.2, 0, 0.3, 58], [0, -29.2, 26.6, 0.3], [0, 29.2, 26.6, 0.3]]) { const bd = new THREE.Mesh(new THREE.BoxGeometry(w, 1.1, d), lam(0xf8f8f8)); bd.position.set(x, 0.55, z); g.add(bd); const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.05, 0.12, d + 0.05), lam(0xffcb05)); cap.position.set(x, 1.12, z); g.add(cap); }
  boxSolid(r, -13.4, -29.4, -13, 29.4, 1.1); boxSolid(r, 13, -29.4, 13.4, 29.4, 1.1); boxSolid(r, -13.4, -29.4, 13.4, -29, 1.1); boxSolid(r, -13.4, 29, -3, 29.4, 1.1); boxSolid(r, 3, 29, 13.4, 29.4, 1.1);
  for (const z of [-25.5, 25.5]) { const goal = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 1.0), new THREE.MeshLambertMaterial({ color: 0xc8102e, wireframe: true })); goal.position.set(0, 0.6, z + Math.sign(z) * 0.4); g.add(goal); }
  // stands both sides with fans, banners up high
  for (const sx of [-1, 1]) { for (let row = 0; row < 6; row++) { const st = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5 + row * 0.7, 58), lam(row % 2 ? 0x1b2633 : 0x22303f)); st.position.set(sx * (14.6 + row * 0.4), (0.5 + row * 0.7) / 2, 0); g.add(st); }
    for (let i = 0; i < 26; i++) { if (hash(i * 3 + sx) < 0.35) continue; const p = makePerson(randomLook(3000 + i + (sx > 0 ? 50 : 0))); const row = i % 5; p.position.set(sx * (14.4 + row * 0.4), 0.5 + row * 0.7 - 0.2, -26 + i * 2); p.rotation.y = -sx * Math.PI / 2; g.add(p); r.people.push({ mesh: p, mode: 'celebrate', ph: Math.random() * 6 }); } }
  const ban = ['NCAA CHAMPIONS', '1948 · 1951 · 1952 · 1953', '1955 · 1956 · 1964', '1996 · 1998 · NINE TITLES', 'GO BLUE'];
  ban.forEach((t, i) => { const b2 = textPanel(5, 1.4, t, '#00274c', '#ffcb05', '700 44px Oswald, Impact, sans-serif'); b2.position.set(-12 + i * 6, H - 3, -L / 2 + 0.1); g.add(b2); });
  for (const [x, z] of [[-8, -15], [8, -15], [-8, 15], [8, 15], [0, 0]]) { const l = new THREE.PointLight(0xffffff, 12, 30, 1.5); l.position.set(x, H - 1, z); g.add(l); }
  interactables.push({ x: r.x, z: r.z + L / 2 - 2, r: 2.6, label: 'Leave Yost', act: exitRoom });
  interactables.push({ x: at.px + at.nx * 2, z: at.pz + at.nz * 2, r: 3, label: 'Go into Yost Ice Arena (skate!)', act: () => { act('yost_skate'); enterRoom(r); missionEvent('yost'); } });
}
const SLED = { on: false, tray: null, v: new THREE.Vector2(), t: 0 };
function buildSledHill() {
  const R = 30, S = 48, pos = [], idx = [];
  for (let i = 0; i <= R; i++) for (let j = 0; j < S; j++) { const d = HILL.r * i / R, a = j / S * Math.PI * 2, x = HILL.x + Math.sin(a) * d, z = HILL.z + Math.cos(a) * d; pos.push(x, hillH(x, z) + 0.06 - (i === R ? 0.08 : 0), z); }
  for (let i = 0; i < R; i++) for (let j = 0; j < S; j++) { const a = i * S + j, b = i * S + (j + 1) % S, c = a + S, d = b + S; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0xf4f7fb })); m.receiveShadow = true; scene.add(m);
  // sled tracks and a few sledders
  for (let k = 0; k < 6; k++) { const a = k * 1.05 + 0.3, tr = new THREE.Mesh(new THREE.PlaneGeometry(0.5, HILL.r * 0.8), new THREE.MeshBasicMaterial({ color: 0xdfe6ee })); const mx = HILL.x + Math.sin(a) * HILL.r * 0.45, mz = HILL.z + Math.cos(a) * HILL.r * 0.45; tr.position.set(mx, hillH(mx, mz) + 0.12, mz); tr.rotation.order = 'YXZ'; tr.rotation.y = a; tr.rotation.x = -Math.PI / 2 + Math.atan(HILL.h * Math.PI / (2 * HILL.r)) * 0.8; scene.add(tr); }
  SLED.tray = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.05, 1.05), new THREE.MeshLambertMaterial({ color: 0xc23a2b })); SLED.tray.visible = false; scene.add(SLED.tray);
  const top = { x: HILL.x, z: HILL.z };
  const sign = textPanel(4.2, 0.9, 'ARB SLEDDING HILL', '#00274c', '#ffcb05', '700 40px Oswald, Impact, sans-serif'); sign.position.set(top.x + 3.5, HILL.h + 2.4, top.z + 1.2); scene.add(sign);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6), new THREE.MeshLambertMaterial({ color: 0x5a4632 })); post.position.set(top.x + 3.5, HILL.h + 1.2, top.z + 1.15); scene.add(post);
  interactables.push({ x: top.x, z: top.z + 2, r: 3.5, label: 'Grab a dining hall tray and sled down', act: () => { if (SLED.on) return; SLED.on = true; SLED.t = 0; SLED.v.set(Math.sin(me.heading) * 5, Math.cos(me.heading) * 5); SLED.tray.visible = true; act('sled'); toast('Tray sledding, a Michigan tradition. A/D to steer.', 3); } });
  landmarks['Arb sledding hill'] = { x: top.x, z: top.z + 3 };
}
function sledUpdate(dt, steer) { // returns true while the tray owns the player
  if (!SLED.on) return false;
  SLED.t += dt; const e = 0.8, gx = (hillH(me.pos.x + e, me.pos.z) - hillH(me.pos.x - e, me.pos.z)) / (2 * e), gz = (hillH(me.pos.x, me.pos.z + e) - hillH(me.pos.x, me.pos.z - e)) / (2 * e);
  SLED.v.x -= gx * 22 * dt; SLED.v.y -= gz * 22 * dt; const sp = SLED.v.length();
  if (sp > 0.1 && steer) { const a = -steer * 1.6 * dt; const c = Math.cos(a), s2 = Math.sin(a); SLED.v.set(SLED.v.x * c - SLED.v.y * s2, SLED.v.x * s2 + SLED.v.y * c); }
  SLED.v.multiplyScalar(Math.exp(-dt * (hillH(me.pos.x, me.pos.z) > 0.05 ? 0.12 : 0.9)));
  me.pos.x += SLED.v.x * dt; me.pos.z += SLED.v.y * dt; me.pos.y = groundAt(me.pos.x, me.pos.z, me.pos.y + 1); me.vy = 0; me.grounded = true;
  if (sp > 0.3) me.heading = Math.atan2(SLED.v.x, SLED.v.y); me.speed = sp;
  SLED.tray.position.set(me.pos.x, me.pos.y + 0.12, me.pos.z); SLED.tray.rotation.set(-gz * 0.6, me.heading, gx * 0.6, 'YXZ');
  if (SLED.t > 1 && (sp < 0.6 || hillH(me.pos.x, me.pos.z) <= 0 && sp < 2)) { SLED.on = false; SLED.tray.visible = false; me.speed = 0; toast('What a run! Climb back up for another.'); missionEvent('sled'); }
  return true;
}
function buildFeatured() {
  try { buildTour(); } catch (e) { console.warn(e); }
  try { buildSledHill(); } catch (e) { console.warn(e); }
  try { buildYost(); } catch (e) { console.warn(e); }
  try { buildBuses(); } catch (e) { console.warn(e); }
  try { buildZingermans(); } catch (e) { console.warn(e); }
  try { buildDailyBoxes(); } catch (e) { console.warn(e); }
  { const e = frontEdge('Angell Hall', -1, 0, 12); if (e) interactables.push({ x: e.px + e.nx * 5.5, z: e.pz + e.nz * 5.5 + 9, r: 2.6, label: 'Play Fishbowl trivia', act: openTrivia }); }
  try { buildDorms(); } catch (e) { console.warn(e); }
  try { buildLandmarkFronts(); } catch (e) { console.warn(e); }
  try { buildNickels(); } catch (e) { console.warn(e); }
  try { buildStadiumM(); } catch (e) { console.warn(e); }
  try { buildRoss(); } catch (e) { console.warn(e); }
  try { buildCharleys(); } catch (e) { console.warn(e); }
  try { buildReadingRoom(); } catch (e) { console.warn(e); }
  try { buildZingInside(); } catch (e) { console.warn(e); }
  try { buildUnionInside(); } catch (e) { console.warn(e); }
  try { buildBlimpy(); } catch (e) { console.warn(e); }
  try { buildFratParty(); } catch (e) { console.warn(e); }
  try { buildCrislerHoops(); } catch (e) { console.warn(e); }
  try { buildLiterati(); } catch (e) { console.warn(e); }
  try { buildStateTheatreInside(); } catch (e) { console.warn(e); }
  try { buildHillInside(); } catch (e) { console.warn(e); }
  try { buildUMMA(); } catch (e) { console.warn(e); }
  try { buildPizzaHouse(); } catch (e) { console.warn(e); }
  for (const [re, fn] of FEATURED) for (const n in BIZ_AT) if (re.test(n)) { try { fn(BIZ_AT[n]); } catch (e) { console.warn(e); } }
  buildRicks();
}
function buildRicks() {
  // 611 Church St, from the venue's own photo: grey concrete building with a deep canopy over Amer's and Yogurtrush,
  // Rick's entrance at the right-hand (south) corner in a red-brick bay with a glowing glass-block window and red neon script above,
  // and the alley on the right where the line wraps
  const a = { px: 306.2, pz: 286.6, nx: -1, nz: 0, ex: 0, ez: 1, h: 11.7 }; RICKS.at = a; const g = wallFrame(a); // local +x = south (your right as you face it), +z = out to the street
  const lam = c => new THREE.MeshLambertMaterial({ color: c });
  // canopy band with recessed downlights over the storefronts
  const cx0 = -24.6, cx1 = 0.4, cw = cx1 - cx0;
  const can = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.75, 3.0), lam(0x7d8083)); can.position.set((cx0 + cx1) / 2, 4.1, 1.5); g.add(can);
  const canS = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.06, 3.0), lam(0xf4f6f8)); canS.position.set((cx0 + cx1) / 2, 4.5, 1.5); g.add(canS);
  const band = new THREE.Mesh(new THREE.PlaneGeometry(cw, 0.75), lam(0xb9b4aa)); band.position.set((cx0 + cx1) / 2, 4.1, 3.01); g.add(band);
  for (let x = cx0 + 1.2; x < cx1; x += 2.4) { const d = new THREE.Mesh(new THREE.CircleGeometry(0.09, 10), glowMat(0xfff1c8)); d.rotation.x = Math.PI / 2; d.position.set(x, 3.72, 2.4); g.add(d); }
  // storefronts under the canopy: Amer's and Yogurtrush with black sign boards and lit windows
  const front = (x0, x1, name, sub) => {
    const w = x1 - x0, cx = (x0 + x1) / 2;
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.6, 2.5), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(256, 96, (c, W, H) => { const gr = c.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#f6d7a4'); gr.addColorStop(1, '#8a5a34'); c.fillStyle = gr; c.fillRect(0, 0, W, H); c.fillStyle = 'rgba(60,35,20,.55)'; for (let i = 0; i < 6; i++) c.fillRect(10 + i * 42, H * 0.55, 26, H * 0.45); }) })); glass.position.set(cx, 1.45, 0.2); g.add(glass);
    for (let k = 0; k <= 3; k++) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.6, 0.1), lam(0x222222)); m.position.set(x0 + 0.3 + k * (w - 0.6) / 3, 1.45, 0.24); g.add(m); }
    const sb = textPanel(w - 0.4, 0.62, '', '#111', '#fff'); sb.material.map = canvasTex(512, Math.round(512 * 0.62 / (w - 0.4)), (c, W, H) => { c.fillStyle = '#101010'; c.fillRect(0, 0, W, H); c.fillStyle = '#f2e6c8'; c.textAlign = 'center'; c.font = `700 ${Math.round(H * 0.5)}px Georgia, serif`; c.fillText(name, W / 2, H * 0.55); c.font = `400 ${Math.round(H * 0.2)}px "Work Sans", sans-serif`; c.fillText(sub, W / 2, H * 0.86); }); sb.position.set(cx, 3.35, 0.3); g.add(sb);
  };
  front(-24, -13.5, "AMER'S", 'DELICATESSEN · ESPRESSO'); front(-13, -4, 'yogurtrush', 'naturally sweet');
  // the brick entrance bay with the glowing glass-block window and door
  const brick = canvasTex(128, 128, (c, w, h) => { c.fillStyle = '#5a2c22'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 8; x < w; x += 16) { c.fillStyle = `rgb(${140 + Math.random() * 30},${60 + Math.random() * 20},${45 + Math.random() * 15})`; c.fillRect(x + 1, y + 1, 14, 6); } }, true);
  const bm = new THREE.MeshLambertMaterial({ map: brick });
  for (const x of [-3.6, 0.9]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.8, 3.7, 0.7), bm); p.position.set(x, 1.85, 0.35); g.add(p); }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(5.3, 0.5, 0.7), bm); lintel.position.set(-1.35, 3.45, 0.35); g.add(lintel);
  const gb = canvasTex(256, 192, (c, w, h) => { c.fillStyle = '#ff7a2a'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 24) for (let x = 0; x < w; x += 24) { const gr = c.createRadialGradient(x + 12, y + 12, 2, x + 12, y + 12, 15); gr.addColorStop(0, '#ffd27a'); gr.addColorStop(1, '#e2441c'); c.fillStyle = gr; c.fillRect(x + 1.5, y + 1.5, 21, 21); } });
  const blk = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.6), new THREE.MeshBasicMaterial({ map: gb, toneMapped: false })); blk.position.set(-1.35, 2.3, 0.22); g.add(blk);
  const dr = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.5), lam(0x2a1a14)); dr.position.set(-1.35, 0.75, 0.22); g.add(dr);
  // red neon "Rick's" script above the canopy
  const neon = textPanel(3.6, 1.2, "Rick's", 'rgba(0,0,0,0)', '#ff3d4d', 'italic 700 150px "Brush Script MT", Georgia, serif'); neon.material.transparent = true; neon.position.set(-1.2, 5.6, 0.12); g.add(neon);
  const neonBack = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.5), new THREE.MeshBasicMaterial({ color: 0xff2a3a, transparent: true, opacity: 0.12, toneMapped: false })); neonBack.position.set(-1.2, 5.6, 0.1); g.add(neonBack);
  // street lamp at the curb, rope stanchions and the bouncer
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 4.2, 8), lam(0x1a1a1a)); pole.position.set(-2.5, 2.1, 6.4); g.add(pole);
  const globe = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), glowMat(0xfff4d6)); globe.position.set(-2.5, 4.4, 6.4); g.add(globe);
  for (const x of [1.2, 2.6]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 1.0, 8), new THREE.MeshLambertMaterial({ color: 0xc9a227 })); post.position.set(x, 0.5, 1.4); g.add(post); }
  const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.4, 6), lam(0x8b0000)); rope.rotation.z = Math.PI / 2; rope.position.set(1.9, 0.85, 1.4); g.add(rope);
  const bouncer = makePerson({ build: 'classic', skin: 0x6e4630, hairStyle: 'buzz', hair: 0x161210, coat: 0x111111, pants: 0x1e1e22, hat: 'navy', scarf: false, mitten: 0x111111 });
  bouncer.position.set(-0.2, 0.15, 1.1); bouncer.scale.setScalar(1.12); g.add(bouncer); RICKS.bouncer = bouncer;
  const tag = nameSprite("Rick's American Cafe", 'Line or skip ($20)'); tag.scale.set(3.6, 0.9, 1); tag.position.set(-1.3, 7.2, 0.8); g.add(tag);
  // the line: down the sidewalk to the corner, then around it and down the alley on the right
  const slots = [[304.7, 288.2], [304.7, 289.3], [304.9, 290.5], [305.9, 291.4]];
  for (let x = 307.0; x < 336 && slots.length < 30; x += 0.95) slots.push([x, 291.2 + (slots.length % 2) * 0.25]);
  RICKS.slots = slots;
  for (let i = 0; i < 22; i++) { const p = makePerson(randomLook(300 + i)); p.position.set(slots[i][0], stadiumH(slots[i][0], slots[i][1]), slots[i][1]); scene.add(p); RICKS.line.push({ mesh: p, slot: i, ph: Math.random() * 6 }); }
  RICKS.door = { x: a.px - 1.6, z: a.pz - 1.35 };
  interactables.push({ x: RICKS.door.x, z: RICKS.door.z, r: 2.6, label: "Talk to the bouncer at Rick's", act: ricksChoice });
  landmarks["Rick's American Cafe"] = { x: RICKS.door.x, z: RICKS.door.z, biz: true };
  buildRicksInside();
}
function ricksChoice() {
  if (RICKS.queued >= 0) { toast('Bouncer: You’re in line, hang tight.'); return; }
  state = 'choice'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  netRestore(); $('#choiceT').textContent = "Rick's American Cafe"; $('#choiceB').textContent = `Bouncer: "Line's down the alley. Or twenty bucks and you're in." You have $${cash}.`;
  $('#choice').classList.remove('hide');
}
function closeChoice() { $('#choice').classList.add('hide'); state = 'play'; }
function joinLine() { act('ricks_line');
  closeChoice(); const n = RICKS.line.length; RICKS.queued = n; const s = RICKS.slots[Math.min(n, RICKS.slots.length - 1)];
  me.pos.set(s[0], stadiumH(s[0], s[1]), s[1]); cam.snap = true; RICKS.qT = 2.4; toast('You got in line. It moves every few seconds. Stay in your spot!', 4);
}
function skipLine() { act('ricks_skip_line');
  if (cash < 20) { closeChoice(); toast('Bouncer: "No cash, no skip." Get in line.'); return; }
  setCash(cash - 20); closeChoice(); toast('You slip the bouncer $20. "Go ahead, downstairs." ($' + cash + ' left)', 4); setTimeout(enterRicks, 900);
}
function updateRicksLine(dt) {
  updateSkLine(dt);
  if (!RICKS.at) return; const dm = Math.hypot(me.pos.x - RICKS.at.px, me.pos.z - RICKS.at.pz); if (dm > 160 && RICKS.queued < 0) return;
  for (const q of RICKS.line) { const s = RICKS.slots[q.slot]; q.mesh.position.x += (s[0] - q.mesh.position.x) * Math.min(1, dt * 3); q.mesh.position.z += (s[1] - q.mesh.position.z) * Math.min(1, dt * 3); q.mesh.rotation.y = Math.atan2(RICKS.door.x - q.mesh.position.x, RICKS.door.z - q.mesh.position.z); if (dm < 60) animatePerson(q.mesh, Math.hypot(s[0] - q.mesh.position.x, s[1] - q.mesh.position.z) > 0.1 ? 1.2 : 0, dt, 'walk'); }
  if (RICKS.queued >= 0) {
    const s = RICKS.slots[Math.min(RICKS.queued, RICKS.slots.length - 1)];
    if (Math.hypot(me.pos.x - s[0], me.pos.z - s[1]) > 3.5) { RICKS.queued = -1; toast('You left the line.'); return; }
    if ((RICKS.qT -= dt) < 0) {
      RICKS.qT = 2.4; // front person goes in, everyone shuffles up, they rejoin at the back behind you
      const front = RICKS.line.find(q => q.slot === 0); RICKS.line.forEach(q => q.slot--); if (front) { front.slot = RICKS.line.length; const b = RICKS.slots[Math.min(front.slot, RICKS.slots.length - 1)]; front.mesh.position.set(b[0], 0, b[1]); }
      RICKS.queued--; if (RICKS.queued <= 0) { RICKS.queued = -1; toast('Bouncer checks your ID. "You’re good. Head down."', 3); setTimeout(enterRicks, 800); }
      else { const t = RICKS.slots[RICKS.queued]; me.pos.set(t[0], me.pos.y, t[1]); $('#dash').classList.add('hide'); toast(`${RICKS.queued} people ahead of you.`, 2); }
    }
  }
}
function buildRicksInside() {
  const R = RICKS.room, W = 26, L = 20, H = 3.3, g = new THREE.Group(); g.position.set(R.x, 0, R.z); scene.add(g); RICKS.grp = g; g.visible = false;
  const lam = c => new THREE.MeshLambertMaterial({ color: c });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, L), lam(0x241a15)); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.06; g.add(floor);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, L), lam(0x111111)); ceil.rotation.x = Math.PI / 2; ceil.position.y = H; g.add(ceil);
  const wallT = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#3a1f1a'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 12; x < w; x += 24) { c.fillStyle = `rgb(${70 + Math.random() * 30},${30 + Math.random() * 15},${25 + Math.random() * 10})`; c.fillRect(x + 1, y + 1, 22, 6); } }, true); wallT.repeat.set(6, 1);
  const wm = new THREE.MeshLambertMaterial({ map: wallT });
  for (const [x, z, ry, w] of [[0, -L / 2, 0, W], [0, L / 2, Math.PI, W], [-W / 2, 0, Math.PI / 2, L], [W / 2, 0, -Math.PI / 2, L]]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), wm); m.position.set(x, H / 2, z); m.rotation.y = ry; g.add(m); }
  const wallsF = [[-W / 2, -L / 2 - 1, W / 2, -L / 2], [-W / 2, L / 2, W / 2, L / 2 + 1], [-W / 2 - 1, -L / 2, -W / 2, L / 2], [W / 2, -L / 2, W / 2 + 1, L / 2]];
  for (const [x0, z0, x1, z1] of wallsF) addSolid({ f: [R.x + x0, R.z + z0, R.x + x1, R.z + z0, R.x + x1, R.z + z1, R.x + x0, R.z + z1], top: 60, mh: 0, name: "Rick's American Cafe", kind: 9 });
  // the bar along the back wall, backlit bottle shelves, taps, bartenders
  const bar = new THREE.Mesh(new THREE.BoxGeometry(14, 1.1, 0.9), lam(0x4a2c1a)); bar.position.set(-2, 0.55, -L / 2 + 2.2); g.add(bar);
  const top = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.06, 1.1), lam(0x1d1410)); top.position.set(-2, 1.12, -L / 2 + 2.2); g.add(top);
  addSolid({ f: [R.x - 9, R.z - L / 2 + 1.7, R.x + 5, R.z - L / 2 + 1.7, R.x + 5, R.z - L / 2 + 2.7, R.x - 9, R.z - L / 2 + 2.7], top: 1.15, mh: 0, name: "Rick's American Cafe", kind: 9 });
  const shelf = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.6), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(512, 64, (c, w, h) => { c.fillStyle = '#2a1408'; c.fillRect(0, 0, w, h); for (let i = 0; i < 70; i++) { c.fillStyle = ['#7fd3ff', '#ffb347', '#b5ff8a', '#ff6b6b', '#f5f5dc', '#c49a6c'][i % 6]; const x = 4 + i * 7.2, hh = 14 + Math.random() * 12; c.fillRect(x, 30 - hh, 4, hh); c.fillRect(x + 1, 28 - hh - 5, 2, 6); c.fillRect(x, 60 - hh, 4, hh); } }) })); shelf.position.set(-2, 2.0, -L / 2 + 0.05); g.add(shelf);
  for (const x of [-6, 1]) { const b = makePerson({ build: 'slim', skin: SKINS[Math.floor(Math.random() * 6)], hairStyle: 'short', hair: 0x161210, coat: 0x111111, pants: 0x111111, hat: 'none', scarf: false, mitten: 0x111111 }); b.position.set(x, 0, -L / 2 + 1.1); g.add(b); RICKS.people.push({ mesh: b, mode: 'walk', ph: 0 }); }
  // dance floor with light-up tiles, DJ booth, neon signs, TVs, high-tops
  const tiles = []; for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) { const t = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), glowMat(0x220022)); t.rotation.x = -Math.PI / 2; t.position.set(3 + i * 1.2, 0.08, 1 + j * 1.2); g.add(t); tiles.push(t); } RICKS.tiles = tiles;
  const dj = new THREE.Mesh(new THREE.BoxGeometry(3, 1.2, 1), lam(0x111111)); dj.position.set(6, 0.6, L / 2 - 1.2); g.add(dj);
  const djs = textPanel(2.8, 0.5, 'DJ', '#000', '#00e5ff'); djs.position.set(6, 1.0, L / 2 - 1.71); djs.rotation.y = Math.PI; g.add(djs);
  const dj1 = makePerson({ build: 'classic', skin: 0xe0ac86, hairStyle: 'long', hair: 0x3b2a20, coat: 0x2a2a2a, pants: 0x111111, hat: 'none', scarf: false }); dj1.position.set(6, 0, L / 2 - 0.5); dj1.rotation.y = Math.PI; g.add(dj1); RICKS.people.push({ mesh: dj1, mode: 'celebrate', ph: 0.4 });
  const neon = textPanel(4.5, 1.1, "Rick's", 'rgba(0,0,0,0)', '#ff2d55', 'italic 700 150px Georgia, serif'); neon.material.transparent = true; neon.position.set(-W / 2 + 0.06, 2.2, 1); neon.rotation.y = Math.PI / 2; g.add(neon);
  const neon2 = textPanel(3.4, 0.8, 'GO BLUE', 'rgba(0,0,0,0)', '#ffcb05'); neon2.material.transparent = true; neon2.position.set(W / 2 - 0.06, 2.2, -2); neon2.rotation.y = -Math.PI / 2; g.add(neon2);
  for (const x of [-9, -3, 3]) { const tv = textPanel(1.6, 0.9, 'MICH 30  OSU 24', '#0a2a5a', '#ffcb05', '700 50px Oswald, Impact, sans-serif'); tv.position.set(x, 2.55, -L / 2 + 0.06); g.add(tv); }
  for (const [x, z] of [[-9, 2], [-6, 5], [-9, 6.5], [-4, 1.5]]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 16), lam(0x1d1410)); t.position.set(x, 1.05, z); g.add(t); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.05, 6), lam(0x333333)); l.position.set(x, 0.52, z); g.add(l); }
  // stairs up to the street at the front-left corner
  for (let i = 0; i < 8; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.2 + i * 0.2, 0.35), lam(0x3c3c3c)); st.position.set(-W / 2 + 1.2, (0.2 + i * 0.2) / 2, L / 2 - 0.4 - i * 0.35); g.add(st); }
  const exitS = textPanel(1, 0.3, 'EXIT', '#200', '#ff3030'); exitS.position.set(-W / 2 + 1.2, 3.0, L / 2 - 0.06); exitS.rotation.y = Math.PI; g.add(exitS);
  // crowd: dancing on the floor, hanging at the bar and the high-tops
  const N = quality === 'high' ? 34 : 20;
  for (let i = 0; i < N; i++) {
    const p = makePerson(randomLook(500 + i)); let x, z, mode;
    if (i < N * 0.5) { x = 3 + Math.random() * 7; z = 1 + Math.random() * 6; mode = 'celebrate'; }
    else if (i < N * 0.75) { x = -8 + Math.random() * 11; z = -L / 2 + 3.1; mode = 'walk'; }
    else { x = -10 + Math.random() * 7; z = 1 + Math.random() * 7; mode = 'walk'; }
    p.position.set(x, 0, z); p.rotation.y = mode === 'celebrate' ? Math.random() * 6 : (z < -5 ? Math.PI : Math.random() * 6); g.add(p); RICKS.people.push({ mesh: p, mode, ph: Math.random() * 4 });
  }
  // coloured club lights
  for (const [c, x, z] of [[0xff2d55, 5, 3], [0x2d7bff, 9, 5], [0xffcb05, -5, -4], [0xaa33ff, -8, 5]]) { const L1 = new THREE.PointLight(c, 18, 14, 1.6); L1.position.set(x, 2.9, z); g.add(L1); RICKS.lights.push(L1); }
  interactables.push({ x: R.x - W / 2 + 1.2, z: R.z + L / 2 - 1.6, r: 2.2, label: 'Head back upstairs', act: exitRicks, anyY: false });
  interactables.push({ x: R.x - 2, z: R.z - L / 2 + 3.2, r: 1.8, label: 'Buy a beer ($6)', act: () => { if (cash < 6) return toast('Not enough cash. Maybe do a delivery run?', 3); setCash(cash - 6); drink(['Bartender: "Here you go." An ice-cold beer, $6.', 'You finally get the bartender’s attention. One beer, $6.', 'A beer in a plastic cup. Rick’s classic.'][Math.floor(Math.random() * 3)]); } });
  interactables.push({ x: R.x + 0.6, z: R.z - L / 2 + 3.2, r: 1.5, label: 'Ask for a water (free)', act: drinkWater });
  interactables.push({ x: R.x + 6, z: R.z + 4, r: 3.5, label: 'Dance', act: () => { me.danceT = 6; toast('You hit the dance floor. Mr. Brightside comes on. Everyone screams.', 4); } });
}
const _savedLight = {};
function fade(cb) { const f = $('#fader'); f.classList.add('on'); setTimeout(() => { cb(); setTimeout(() => f.classList.remove('on'), 120); }, 380); }
function enterRicks() { track('place_entered', { place: "Rick's" });
  fade(() => {
    const R = RICKS.room; RICKS.inside = true; RICKS.grp.visible = true; me.pos.set(R.x - 9, 0, R.z + 5.2); me.heading = Math.PI * 0.7; cam.yaw = -Math.PI * 0.3; cam.pitch = 0.18; cam.dist = 4; cam.snap = true;
    _savedLight.h = hemi.intensity; _savedLight.s = sun.intensity; hemi.intensity = 0.5; sun.intensity = 0; if (snow) snow.visible = false; $('#mini').style.visibility = 'hidden';
    audio.club(true); achieved.add("Got into Rick's"); store.set('mq.ach', [...achieved]); missionEvent('ricks');
    toast("You head down the stairs into Rick's. It’s loud, packed, and warm.", 4.5);
  });
}
function exitRicks() {
  fade(() => {
    RICKS.inside = false; RICKS.grp.visible = false; hemi.intensity = _savedLight.h; sun.intensity = _savedLight.s; if (snow) snow.visible = true; $('#mini').style.visibility = '';
    audio.club(false); const d = RICKS.door; me.pos.set(d.x + RICKS.at.nx * 1.5, 0, d.z + RICKS.at.nz * 1.5); cam.snap = true; toast('Back out into the snow on Church Street.', 3);
  });
}
function updateRicks(dt, t) {
  for (const t of poles) t.offset.y = (t.offset.y + dt * 0.6) % 1;
  for (const b of chasers) for (let i = 0; i < b.length; i++) b[i].material.color.setHex(((i + Math.floor(t * 8)) % 4) ? 0xfff2b0 : 0x5a4a20);
  updateRicksLine(dt);
  if (!RICKS.inside) return;
  const beat = Math.floor(t * 2.1);
  RICKS.tiles.forEach((tl, i) => tl.material.color.setHex([0xff2d55, 0x2d7bff, 0xffcb05, 0xaa33ff, 0x00e5ff, 0x220022][(i * 7 + beat) % 6]));
  RICKS.lights.forEach((l, i) => { l.intensity = 12 + 10 * Math.max(0, Math.sin(t * 6.6 + i * 1.7)); });
  for (const p of RICKS.people) { if (Math.hypot(p.mesh.position.x + RICKS.room.x - me.pos.x, p.mesh.position.z + RICKS.room.z - me.pos.z) < 30) animatePerson(p.mesh, 0, dt, p.mode === 'celebrate' && Math.sin(t * 2 + p.ph) > -0.3 ? 'celebrate' : 'walk'); }
}

// ---------------------------------------------------------------------
// Enterable places: Good Time Charley's (bar & grill) and the State Theatre (a movie playing)
// ---------------------------------------------------------------------
const ROOMS = { cur: null, list: {} };
function curRoom() { return RICKS.inside ? { x: RICKS.room.x, z: RICKS.room.z, hw: 13, hl: 10, H: 3.3, jump: 1.3 } : ROOMS.cur; }
function roomShell(id, x, z, W, L, H, wallTex, floorC, ceilC) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.visible = false; scene.add(g);
  const lam = c => new THREE.MeshLambertMaterial({ color: c });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, L), lam(floorC)); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.06; g.add(floor);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, L), lam(ceilC)); ceil.rotation.x = Math.PI / 2; ceil.position.y = H; g.add(ceil);
  const wm = new THREE.MeshLambertMaterial({ map: wallTex });
  for (const [px, pz, ry, w] of [[0, -L / 2, 0, W], [0, L / 2, Math.PI, W], [-W / 2, 0, Math.PI / 2, L], [W / 2, 0, -Math.PI / 2, L]]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), wm); m.position.set(px, H / 2, pz); m.rotation.y = ry; g.add(m); }
  for (const [x0, z0, x1, z1] of [[-W / 2, -L / 2 - 1, W / 2, -L / 2], [-W / 2, L / 2, W / 2, L / 2 + 1], [-W / 2 - 1, -L / 2, -W / 2, L / 2], [W / 2, -L / 2, W / 2 + 1, L / 2]]) addSolid({ f: [x + x0, z + z0, x + x1, z + z0, x + x1, z + z1, x + x0, z + z1], top: 60, mh: 0, name: id, kind: 9 });
  const r = { id, x, z, hw: W / 2, hl: L / 2, H, jump: Math.min(1.3, H - 2.2), grp: g, people: [], lights: [], tick: null, door: null, at: null };
  ROOMS.list[id] = r; return r;
}
function stepSolid(r, x0, z0, x1, z1, top) { addSolid({ f: [r.x + x0, r.z + z0, r.x + x1, r.z + z0, r.x + x1, r.z + z1, r.x + x0, r.z + z1], top, mh: 0, name: r.id, kind: 9, step: true }); }
function boxSolid(r, x0, z0, x1, z1, top) { addSolid({ f: [r.x + x0, r.z + z0, r.x + x1, r.z + z0, r.x + x1, r.z + z1, r.x + x0, r.z + z1], top, mh: 0, name: r.id, kind: 9 }); }
function enterRoom(r) { track('place_entered', { place: r.id });
  fade(() => {
    ROOMS.cur = r; ROOMS.enteredAt = performance.now(); r.grp.visible = true; me.pos.set(r.x + r.spawn[0], r.spawn[3] || 0, r.z + r.spawn[1]); me.vy = 0; me.heading = r.spawn[2]; cam.yaw = r.spawn[2] + Math.PI; cam.pitch = r.camPitch || 0.12; cam.dist = r.camDist || 3.6; cam.snap = true;
    _savedLight.h = hemi.intensity; _savedLight.s = sun.intensity; hemi.intensity = r.hemi; sun.intensity = 0; if (snow) snow.visible = false; $('#mini').style.visibility = 'hidden';
    audio.room = r.amb; achieved.add('Went into ' + r.name); store.set('mq.ach', [...achieved]); missionEvent('shop');
    toast(r.hello, 4.5);
  });
}
function exitRoom() { if (SHOOT.on) SHOOT.quit();
  const r = ROOMS.cur; if (!r) return;
  fade(() => {
    ROOMS.cur = null; r.grp.visible = false; if (r.seated) { me.fp = !!r.wasFp; r.seated = false; } hemi.intensity = _savedLight.h; sun.intensity = _savedLight.s; if (snow) snow.visible = true; $('#mini').style.visibility = ''; audio.room = 0; me.seated = false;
    me.pos.set(r.at.px + r.at.nx * 2.6, 0, r.at.pz + r.at.nz * 2.6); me.heading = Math.atan2(r.at.nx, r.at.nz); cam.yaw = me.heading + Math.PI; cam.snap = true; toast(r.bye, 3);
  });
}
function updateRooms(dt, t) {
  const r = ROOMS.cur; if (!r) return;
  if (r.tick) r.tick(dt, t);
  for (const p of r.people) if (!p.still) animatePerson(p.mesh, 0, dt, p.mode === 'celebrate' && Math.sin(t * 1.3 + p.ph) > 0.6 ? 'celebrate' : p.mode === 'sled' ? 'sled' : 'walk');
}
function buildReadingRoom() { // Hatcher's Reading Room: long oak tables with green lamps, tall arched windows, shelves, a hushed barrel-vaulted hall
  const at = FRONTS['Hatcher Graduate Library']; if (!at) return;
  const W = 40, L = 16, H = 9;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#d8cdb6'; c.fillRect(0, 0, w, h); c.fillStyle = '#5a3a22'; c.fillRect(0, h * 0.62, w, h * 0.38); for (let x = 0; x < w; x += 8) { c.fillStyle = ['#7a2a22', '#2a4a6a', '#3a5a2a', '#8a6a2a', '#5a2a4a'][Math.floor(Math.random() * 5)]; c.fillRect(x + 1, h * 0.65 + (x % 3), 6, h * 0.14); c.fillRect(x + 1, h * 0.82 + (x % 2), 6, h * 0.14); } });
  const r = roomShell('Hatcher Reading Room', 3600, -3200, W, L, H, wt, 0x6a4a2e, 0xe6dcc6);
  r.name = 'the Hatcher Reading Room'; r.at = at; r.hemi = 0.75; r.amb = 0.02; r.spawn = [0, L / 2 - 2, Math.PI]; r.hello = 'The Reading Room. Silent study only. Find a seat at one of the long tables.'; r.bye = 'Back out onto the Diag.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  // vaulted ceiling ribs and tall arched windows on the long walls
  for (let x = -W / 2 + 4; x < W / 2; x += 6) { const rib = new THREE.Mesh(new THREE.TorusGeometry(L / 2, 0.15, 6, 24, Math.PI), lam(0xcfc3a8)); rib.rotation.y = Math.PI / 2; rib.position.set(x, H - 3, 0); rib.scale.set(1, 0.4, 1); g.add(rib);
    for (const sd of [-1, 1]) { const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 3.6), new THREE.MeshBasicMaterial({ color: 0xcfe0f0, toneMapped: false })); win.position.set(x, H - 3.2, sd * (L / 2 - 0.05)); win.rotation.y = sd > 0 ? Math.PI : 0; g.add(win); const arch = new THREE.Mesh(new THREE.CircleGeometry(1.1, 16, 0, Math.PI), win.material); arch.position.set(x, H - 1.4, sd * (L / 2 - 0.05)); arch.rotation.y = win.rotation.y; g.add(arch); } }
  const seats = [];
  for (let i = 0; i < 4; i++) { const x = -W / 2 + 6 + i * 9.5;
    for (const z of [-3, 2.5]) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(7, 0.08, 1.4), lam(0x6b4423)); t.position.set(x, 0.78, z); g.add(t);
      for (const lx of [-2.6, 2.6]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.78, 1.2), lam(0x4a2c16)); leg.position.set(x + lx, 0.39, z); g.add(leg); }
      boxSolid(r, x - 3.5, z - 0.7, x + 3.5, z + 0.7, 0.82);
      for (const lx of [-2, 0, 2]) { const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.22, 0.18, 10, 1, true), new THREE.MeshBasicMaterial({ color: 0x1f6b3a, side: THREE.DoubleSide })); lamp.position.set(x + lx, 1.12, z); g.add(lamp); const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 4), glowMat(0xfff0c0)); bulb.position.set(x + lx, 1.05, z); g.add(bulb); const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.3, 4), lam(0xb8962e)); stem.position.set(x + lx, 0.95, z); g.add(stem); }
      for (const sd of [-1, 1]) for (const lx of [-2.4, -0.8, 0.8, 2.4]) { const ch = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 0.45), lam(0x5a3a1e)); ch.position.set(x + lx, 0.46, z + sd * 1.05); g.add(ch); seats.push([x + lx, z + sd * 1.05, sd]); }
    } }
  // students studying (seated, heads down), a librarian at the desk
  const N = quality === 'high' ? 22 : 12;
  for (let i = 0; i < N; i++) { const [x, z, sd] = seats[Math.floor(hash(i * 7 + 1) * seats.length)]; const p = makePerson(randomLook(7100 + i)); p.position.set(x, 0.32, z); p.rotation.y = sd > 0 ? Math.PI : 0; g.add(p); r.people.push({ mesh: p, mode: 'sled', ph: Math.random() * 6 }); }
  const desk = new THREE.Mesh(new THREE.BoxGeometry(4, 1.1, 1), lam(0x4a2c16)); desk.position.set(W / 2 - 3, 0.55, 0); desk.rotation.y = Math.PI / 2; g.add(desk); boxSolid(r, W / 2 - 3.5, -2, W / 2 - 2.5, 2, 1.1);
  const lib = makePerson(randomLook(7300)); lib.position.set(W / 2 - 1.8, 0, 0); lib.rotation.y = -Math.PI / 2; g.add(lib);
  const quiet = textPanel(3, 0.6, 'QUIET PLEASE', '#4a2c16', '#e6dcc6', '600 40px Georgia, serif'); quiet.position.set(W / 2 - 0.06, 3, 0); quiet.rotation.y = -Math.PI / 2; g.add(quiet);
  for (const [x, z] of [[-12, 0], [0, 0], [12, 0]]) { const l = new THREE.PointLight(0xfff0d0, 12, 22, 1.5); l.position.set(x, H - 2, z); g.add(l); }
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Leave the Reading Room', act: exitRoom });
  interactables.push({ x: r.x + seats[1][0], z: r.z + seats[1][1] + 0.9, r: 2.6, label: 'Sit down and study', act: () => { fade(() => { toast(['Two hours later: problem set done. Your EECS 281 project still compiles. Barely.', 'You read 80 pages for Econ 101 and remember about 12 of them.', 'Three hours in the Reading Room. You are now 40% smarter (citation needed).'][Math.floor(Math.random() * 3)], 5); }); act('study'); missionEvent('study'); } });
  interactables.push({ x: r.x + W / 2 - 4, z: r.z, r: 2.4, label: 'Ask the librarian', act: () => toast('Librarian: "' + ['The Hatcher and Shapiro libraries are connected by a bridge, you know."', 'Please keep your voice down. Finals are coming."', 'Michigan’s library holds millions of volumes. Start with the ones on your syllabus."'][Math.floor(Math.random() * 3)], 4.5) });
  interactables.push({ x: at.px + at.nx * 4.6, z: at.pz + at.nz * 4.6, r: 2.8, label: 'Go into Hatcher Library (Reading Room)', act: () => enterRoom(r) });
}
function buildZingInside() { // Zingerman's Deli: chalkboard menus, bread racks, the cheese case and a line at the counter
  const a = Object.entries(BIZ_AT).find(([k]) => /^Zingerman's Deli$/.test(k)); if (!a) return; const at = a[1];
  const W = 16, L = 12, H = 3.4;
  const wt = canvasTex(256, 128, (c, w, h) => { for (let y = 0; y < h; y += 8) for (let x = (y / 8 % 2) * 10; x < w; x += 20) { c.fillStyle = `rgb(${140 + Math.random() * 30},${70 + Math.random() * 20},${50 + Math.random() * 12})`; c.fillRect(x, y, 19, 7); } });
  const r = roomShell("Zingerman's Deli", 3700, -3200, W, L, H, wt, 0x8a6a4a, 0xe8e0d0);
  r.name = "Zingerman's Deli"; r.at = at; r.hemi = 0.7; r.amb = 0.06; r.spawn = [W / 2 - 2, L / 2 - 1.8, Math.PI * 1.15]; r.hello = "Zingerman's Deli: it smells like rye bread and pastrami. Get in line."; r.bye = 'Back out to Detroit Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const counter = new THREE.Mesh(new THREE.BoxGeometry(11, 1.1, 1), lam(0x6b4423)); counter.position.set(-1, 0.55, -L / 2 + 3); g.add(counter); boxSolid(r, -6.5, -L / 2 + 2.5, 4.5, -L / 2 + 3.5, 1.1);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(5, 0.6, 0.9), new THREE.MeshLambertMaterial({ color: 0xcfe6ee, transparent: true, opacity: 0.45 })); glass.position.set(-3, 1.4, -L / 2 + 3); g.add(glass);
  for (let i = 0; i < 14; i++) { const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 10), lam([0xf2d46a, 0xf6efd8, 0xe8b04a, 0xd9c48a][i % 4])); ch.position.set(-5.2 + i * 0.32, 1.18, -L / 2 + 3); g.add(ch); }
  const menu = (x, txt) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.6), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(340, 160, (c, w, h) => { c.fillStyle = '#1e2420'; c.fillRect(0, 0, w, h); c.strokeStyle = '#8a6a3a'; c.lineWidth = 8; c.strokeRect(0, 0, w, h); c.fillStyle = '#f4f1e6'; c.font = '600 22px Georgia, serif'; txt.split('|').forEach((l, i) => c.fillText(l, 16, 34 + i * 30)); }) })); m.position.set(x, 2.5, -L / 2 + 0.06); g.add(m); };
  menu(-5, "#2 Zingerman's Reuben|#15 Pastrami on rye|#42 Turkey & swiss|#73 Tarzan's Revenge"); menu(-1, 'Corned beef|Chopped liver|Matzo ball soup|Potato salad'); menu(3, 'Rye, pumpernickel|Challah, sourdough|Black & whites|Brownies');
  for (let i = 0; i < 4; i++) { const rack = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 2.4), lam(0x4a2c16)); rack.position.set(W / 2 - 0.5, 0.8 + i * 0.5, -2); g.add(rack); for (let k = 0; k < 5; k++) { const lf = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), lam(0xb07a3a)); lf.scale.set(1, 0.6, 1.6); lf.position.set(W / 2 - 0.5, 0.92 + i * 0.5, -3 + k * 0.5); g.add(lf); } }
  for (let i = 0; i < 3; i++) { const s = makePerson({ ...randomLook(8000 + i), coat: 0x2a3a2a, hat: 'none' }); s.position.set(-4 + i * 3, 0, -L / 2 + 2); g.add(s); }
  for (let i = 0; i < 7; i++) { const p = makePerson(randomLook(8100 + i)); p.position.set(-4 + i * 1.1, 0, -L / 2 + 4.3 + (i % 2) * 0.2); p.rotation.y = Math.PI; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: Math.random() * 6 }); }
  for (const [x, z] of [[-4, 0], [4, 0]]) { const l = new THREE.PointLight(0xffe2b8, 9, 14, 1.6); l.position.set(x, 3, z); g.add(l); }
  interactables.push({ x: r.x + W / 2 - 2, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x + 3.5, z: r.z - L / 2 + 4.2, r: 2.4, label: 'Order a #2 Reuben ($19)', act: () => { if (cash < 19) return toast('Not enough cash. Try a delivery shift at Pizza House first.', 4); setCash(cash - 19); toast('The #2 Reuben: corned beef, swiss, sauerkraut and Russian dressing on grilled rye. Enormous. Worth it.', 5); act('zing_reuben'); missionEvent('reuben'); } });
  interactables.push({ x: r.x - 3, z: r.z - L / 2 + 4.2, r: 2.2, label: 'Try a free sample', act: () => toast(['A sample of aged cheddar. You want the whole wheel.', 'A bite of fresh rye bread, still warm.', 'A taste of the brownie. Dangerous.'][Math.floor(Math.random() * 3)], 4) });
  interactables.push({ x: at.px + at.nx * 1.6 + at.nz * 1.8, z: at.pz + at.nz * 1.6 - at.nx * 1.8, r: 2.2, label: "Go into Zingerman's Deli", act: () => enterRoom(r) });
}
function buildUnionInside() { // the Michigan Union: a wood-panelled lobby, the food court and a study lounge with big windows
  const at = FRONTS['Michigan Union']; if (!at) return;
  const W = 30, L = 22, H = 7;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#e4dccb'; c.fillRect(0, 0, w, h); c.fillStyle = '#6b4a2e'; c.fillRect(0, h * 0.55, w, h * 0.45); for (let x = 0; x < w; x += 32) { c.fillStyle = '#5a3c24'; c.fillRect(x, h * 0.55, 3, h * 0.45); } c.fillStyle = '#8a6a44'; c.fillRect(0, h * 0.55, w, 4); });
  const r = roomShell('Michigan Union', 3800, -3200, W, L, H, wt, 0x9a7a5a, 0xf0ead8);
  r.name = 'the Michigan Union'; r.at = at; r.hemi = 0.8; r.amb = 0.08; r.spawn = [0, L / 2 - 2, Math.PI]; r.hello = 'The Michigan Union: food court to the left, study lounge to the right.'; r.bye = 'Back out onto State Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  // big arched windows on the back wall
  for (let x = -10; x <= 10; x += 5) { const w = new THREE.Mesh(new THREE.PlaneGeometry(3, 4), new THREE.MeshBasicMaterial({ color: 0xd8e6f2, toneMapped: false })); w.position.set(x, 3.6, -L / 2 + 0.05); g.add(w); const a = new THREE.Mesh(new THREE.CircleGeometry(1.5, 16, 0, Math.PI), w.material); a.position.set(x, 5.6, -L / 2 + 0.05); g.add(a); }
  // a maize M inlaid in the lobby floor
  const fm = blockM(2.4, 0.02, MAIZE, null); fm.rotation.x = -Math.PI / 2; fm.position.set(0, 0.08, 3); g.add(fm);
  // food court counters on the left
  const stalls = [['UNION MARKET', 0x2e6b3a], ['PIZZA', 0xb8432a], ['NOODLES', 0x8a5a1a], ['COFFEE', 0x4a2c16]];
  stalls.forEach(([t, c], i) => { const z = -8 + i * 4.5; const cn = new THREE.Mesh(new THREE.BoxGeometry(1, 1.1, 3.4), lam(0xd8d0c0)); cn.position.set(-W / 2 + 2, 0.55, z); g.add(cn); boxSolid(r, -W / 2 + 1.5, z - 1.7, -W / 2 + 2.5, z + 1.7, 1.1);
    const sg = textPanel(3.2, 0.6, t, '#' + new THREE.Color(c).getHexString(), '#ffffff', '700 40px Oswald, Impact, sans-serif'); sg.position.set(-W / 2 + 0.06, 2.6, z); sg.rotation.y = Math.PI / 2; g.add(sg);
    const st = makePerson({ ...randomLook(9000 + i), hat: 'none', coat: c }); st.position.set(-W / 2 + 1, 0, z); st.rotation.y = Math.PI / 2; g.add(st); });
  // tables in the middle, lounge chairs by the windows on the right
  const seats = [];
  for (const [x, z] of [[-6, -6], [-6, 0], [-6, 6], [-1, -6], [-1, 0], [4, -6]]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.05, 16), lam(0x5a3a1e)); t.position.set(x, 0.76, z); g.add(t); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.76, 6), lam(0x333333)); l.position.set(x, 0.38, z); g.add(l); boxSolid(r, x - 0.6, z - 0.6, x + 0.6, z + 0.6, 0.8); seats.push([x - 1, z], [x + 1, z]); }
  for (let i = 0; i < 6; i++) { const x = W / 2 - 3, z = -8 + i * 3; const ch = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.5, 1.1), lam(0x1d3a5a)); ch.position.set(x, 0.25, z); g.add(ch); const bk = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.7, 1.1), lam(0x1d3a5a)); bk.position.set(x + 0.55, 0.6, z); g.add(bk); boxSolid(r, x - 0.6, z - 0.55, x + 0.7, z + 0.55, 0.5); }
  const N = quality === 'high' ? 24 : 14;
  for (let i = 0; i < N; i++) { const p = makePerson(randomLook(9100 + i)); if (i < seats.length) { const [x, z] = seats[i]; p.position.set(x, 0, z); p.rotation.y = x < -5 ? Math.PI / 2 : -Math.PI / 2; } else { p.position.set(-W / 2 + 4, 0, -9 + (i - seats.length) * 1.3); p.rotation.y = -Math.PI / 2; } g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: Math.random() * 6 }); }
  const plaque = textPanel(3.4, 1.4, 'JFK · PEACE CORPS · 1960', '#7a5a2a', '#f2e6c4', '600 30px Georgia, serif'); plaque.position.set(W / 2 - 0.06, 2.2, 7); plaque.rotation.y = -Math.PI / 2; g.add(plaque);
  for (const [x, z] of [[-8, 0], [0, 0], [8, 0]]) { const l = new THREE.PointLight(0xfff0d8, 12, 22, 1.5); l.position.set(x, H - 1, z); g.add(l); }
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - W / 2 + 3.5, z: r.z - 8, r: 2.6, label: 'Grab food at the Union ($9)', act: () => { if (cash < 9) return toast('Not enough cash.', 3); setCash(cash - 9); toast(['A chicken bowl from the Union Market. Fuel for the afternoon.', 'A slice and a pop between classes.', 'Pad see ew from the noodle counter. Solid.'][Math.floor(Math.random() * 3)], 4); act('union_food'); missionEvent('union'); } });
  interactables.push({ x: r.x - W / 2 + 3.5, z: r.z + 5.5, r: 2.4, label: 'Get a coffee ($4)', act: () => { if (cash < 4) return toast('Not enough cash.', 3); setCash(cash - 4); toast('A large coffee. You can now survive your 2 PM lecture.', 3.5); } });
  interactables.push({ x: r.x + W / 2 - 2, z: r.z + 7, r: 2.4, label: 'Read the plaque', act: () => toast('At 2 AM on October 14, 1960, John F. Kennedy spoke on the Union steps and challenged students to serve abroad. The Peace Corps began a few months later.', 7) });
  interactables.push({ x: r.x + W / 2 - 4, z: r.z - 2, r: 2.6, label: 'Nap in a lounge chair', act: () => fade(() => toast('You wake up 40 minutes later. Nobody noticed. Probably.', 4)) });
  interactables.push({ x: at.px + at.nx * 4.4, z: at.pz + at.nz * 4.4, r: 2.6, label: 'Go into the Michigan Union', act: () => enterRoom(r) });
}
function buildBlimpy() { // Krazy Jim's Blimpy Burger: a tiny grill counter where you order your sliders the house way
  const a = Object.entries(BIZ_AT).find(([k]) => /Blimpy Burger/.test(k)); if (!a) return; const at = a[1];
  const W = 14, L = 10, H = 3.2;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#efe4c8'; c.fillRect(0, 0, w, h); c.fillStyle = '#b8241c'; c.fillRect(0, h * 0.6, w, h * 0.4); for (let i = 0; i < 30; i++) { c.fillStyle = ['#2a4a8a', '#e8b030', '#2e6b3a'][i % 3]; c.fillRect(Math.random() * w, Math.random() * h * 0.5, 14, 10); } });
  const r = roomShell('Blimpy Burger', 3900, -3200, W, L, H, wt, 0x3a3a3a, 0xe8e0d0);
  r.name = "Krazy Jim's Blimpy Burger"; r.at = at; r.hemi = 0.7; r.amb = 0.08; r.spawn = [W / 2 - 2, L / 2 - 1.6, Math.PI * 1.1]; r.hello = "Blimpy Burger: cheaper than food. Know your order before you reach the grill."; r.bye = 'Back outside, full and happy.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const grill = new THREE.Mesh(new THREE.BoxGeometry(8, 1, 1.2), lam(0x8a8a8a)); grill.position.set(-1, 0.5, -L / 2 + 1.6); g.add(grill); boxSolid(r, -5, -L / 2 + 1, 3, -L / 2 + 2.2, 1);
  const top = new THREE.Mesh(new THREE.BoxGeometry(8, 0.05, 1.2), lam(0x222222)); top.position.set(-1, 1.03, -L / 2 + 1.6); g.add(top);
  for (let i = 0; i < 10; i++) { const pt = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 10), lam(0x5a2e16)); pt.position.set(-4.5 + i * 0.7, 1.08, -L / 2 + 1.6); g.add(pt); }
  const steam = []; for (let i = 0; i < 6; i++) { const sm = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 })); g.add(sm); steam.push(sm); }
  r.tick = (dt, t) => steam.forEach((sm, i) => { const k = (t * 0.4 + i / 6) % 1; sm.position.set(-4 + i * 1.3, 1.2 + k * 1.6, -L / 2 + 1.6); sm.material.opacity = 0.3 * (1 - k); });
  const menu = new THREE.Mesh(new THREE.PlaneGeometry(5, 1.4), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(500, 140, (c, w, h) => { c.fillStyle = '#1a1a1a'; c.fillRect(0, 0, w, h); c.fillStyle = '#ffcb05'; c.font = '700 30px Oswald, Impact, sans-serif'; c.fillText('1. HOW MANY PATTIES?  2. BUN?', 16, 42); c.fillText('3. CHEESE?  4. GRILL TOPPINGS?', 16, 82); c.fillStyle = '#fff'; c.fillText('5. COLD TOPPINGS. NO DAWDLING!', 16, 122); }) })); menu.position.set(-1, 2.3, -L / 2 + 0.06); g.add(menu);
  for (let i = 0; i < 2; i++) { const ck = makePerson({ ...randomLook(9500 + i), coat: 0xffffff, hat: 'none' }); ck.position.set(-3 + i * 3, 0, -L / 2 + 0.7); g.add(ck); }
  for (let i = 0; i < 5; i++) { const p = makePerson(randomLook(9600 + i)); p.position.set(-4 + i * 1.2, 0, -L / 2 + 3); p.rotation.y = Math.PI; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: Math.random() * 6 }); }
  for (const z of [1.5, 3.5]) { const t = new THREE.Mesh(new THREE.BoxGeometry(3, 0.06, 0.9), lam(0xb8241c)); t.position.set(W / 2 - 2.5, 0.76, z); g.add(t); boxSolid(r, W / 2 - 4, z - 0.45, W / 2 - 1, z + 0.45, 0.8); }
  const l = new THREE.PointLight(0xfff0d8, 10, 16, 1.5); l.position.set(0, 2.8, 0); g.add(l);
  interactables.push({ x: r.x + W / 2 - 2, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x + 2, z: r.z - L / 2 + 3, r: 2.4, label: 'Order a quad with everything ($14)', act: () => { if (cash < 14) return toast('Not enough cash for a quad. Delivery shifts at Pizza House pay tips.', 4); setCash(cash - 14); toast(['Cook: "How many?" You: "Quad, onion roll, swiss, grilled onions and mushrooms." Cook: "Respect."', 'You hesitated at the grill and got a look. The burger is still incredible.', 'Four smashed patties, fried egg on top. You will not need dinner.'][Math.floor(Math.random() * 3)], 5); act('blimpy'); missionEvent('blimpy'); } });
  interactables.push({ x: at.px + at.nx * 1.6 - at.nz * 1.8, z: at.pz + at.nz * 1.6 + at.nx * 1.8, r: 2.2, label: 'Go into Blimpy Burger', act: () => enterRoom(r) });
  landmarks['Blimpy Burger'] = { x: at.px + at.nx * 3, z: at.pz + at.nz * 3, biz: true };
}
function buildFratParty() { // a Greek Row house on a game-day Saturday: dance floor, DJ, cornhole in the back, a crowd in maize and blue
  const gk = greek.filter(g => Math.hypot(g.x - 700, g.z - 380) < 600).sort((a, b) => Math.hypot(a.x - (landmarks['Greek Row'] || a).x, a.z - (landmarks['Greek Row'] || a).z) - Math.hypot(b.x - (landmarks['Greek Row'] || b).x, b.z - (landmarks['Greek Row'] || b).z));
  let at = openFront('Pi Kappa Alpha') || frontEdge('Pi Kappa Alpha', 1, 0, 6), house = at ? 'Pi Kappa Alpha' : null; if (!at) for (const g of gk) { const e = openFront(g.name); if (e) { at = e; house = g.name; break; } } if (!at) return;
  const PIKE = house === 'Pi Kappa Alpha', HN = PIKE ? 'Frat' : house;
  const W = 18, L = 14, H = 3.2;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#efe7d8'; c.fillRect(0, 0, w, h); c.fillStyle = '#5a3a22'; c.fillRect(0, h * 0.7, w, h * 0.3); for (let i = 0; i < 6; i++) { c.fillStyle = i % 2 ? '#7a1f2b' : '#c8a24a'; c.fillRect(10 + i * 40, 18, 30, 40); } });
  const r = roomShell('Greek Row party', 4000, -3200, W, L, H, wt, 0x6b4a2e, 0xf0ead8);
  r.name = PIKE ? 'the Frat Party' : HN + ' (party)'; r.at = at; r.hemi = 0.45; r.amb = 0.2; r.spawn = [0, L / 2 - 3.6, Math.PI]; r.hello = 'Game-day party at ' + (PIKE ? 'the frat house' : house) + '. Music is loud, everyone is in maize. Dance (E), grab a beer from the keg, play beer pong or cornhole.'; r.bye = 'Back out onto Greek Row.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const letters = greekLetters(house) || 'ΑΒΓ'; const lt = textPanel(3.6, 1.2, letters, 'rgba(0,0,0,0)', '#ffcb05', '700 90px "Times New Roman", serif'); lt.material.transparent = true; lt.position.set(0, 2.2, -L / 2 + 0.06); g.add(lt);
  const dj = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1, 0.8), lam(0x1a1a1a)); dj.position.set(0, 0.5, -L / 2 + 1.2); g.add(dj); boxSolid(r, -1.2, -L / 2 + 0.8, 1.2, -L / 2 + 1.6, 1);
  for (const sx of [-2.3, 2.3]) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.6, 0.7), lam(0x111111)); sp.position.set(sx, 0.8, -L / 2 + 1); g.add(sp); }
  const djp = makePerson({ ...randomLook(9900), hat: 'none' }); djp.position.set(0, 0, -L / 2 + 0.5); g.add(djp); r.people.push({ mesh: djp, mode: 'celebrate', ph: 0 });
  const lights = []; for (let i = 0; i < 4; i++) { const l = new THREE.PointLight([0xffcb05, 0x2a6aff, 0xff3a8a, 0x3affb0][i], 8, 12, 1.5); l.position.set(-5 + i * 3.3, 2.8, -2); g.add(l); lights.push(l); }
  const base = new THREE.PointLight(0xffe0c0, 4, 20, 1.5); base.position.set(0, 2.9, 3); g.add(base);
  r.tick = (dt, t) => lights.forEach((l, i) => { l.intensity = 4 + 6 * Math.max(0, Math.sin(t * 4 + i * 1.7)); });
  // cornhole boards in the back corner
  const board = (x, z) => { const b = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.06, 1.2), lam(0x00274c)); b.position.set(x, 0.2, z); b.rotation.x = -0.25; g.add(b); const hole = new THREE.Mesh(new THREE.CircleGeometry(0.08, 10), lam(0x000000)); hole.rotation.x = -Math.PI / 2 - 0.25; hole.position.set(x, 0.3, z - 0.3); g.add(hole); };
  board(W / 2 - 2, -3); board(W / 2 - 2, 3.5);
  const N = quality === 'high' ? 26 : 16;
  for (let i = 0; i < N; i++) { const p = makePerson({ ...randomLook(9910 + i), coat: hash(i) < 0.6 ? MAIZE : NAVY }); p.position.set(-6 + hash(i * 3) * 10, 0, -4 + hash(i * 5) * 7); p.rotation.y = hash(i * 7) * 6.28; g.add(p); r.people.push({ mesh: p, mode: hash(i * 11) < 0.7 ? 'celebrate' : 'walk', ph: Math.random() * 6 }); }
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - 1, z: r.z - 1, r: 4.5, label: 'Dance', act: () => { me.danceT = 5; act('frat_dance'); missionEvent('party'); toast(['The DJ drops "Mr. Brightside". The whole room screams the lyrics.', 'You start a "Go Blue" chant. It catches on.', 'Someone teaches you a dance move. You are now unstoppable.'][Math.floor(Math.random() * 3)], 4); } });
  let ch = 0; interactables.push({ x: r.x + W / 2 - 2, z: r.z + 2.4, r: 2.4, label: 'Play cornhole', act: () => { const pts = [0, 1, 1, 3][Math.floor(Math.random() * 4)]; ch += pts; toast(pts === 3 ? 'In the hole! 3 points. (' + ch + ' total)' : pts === 1 ? 'On the board. 1 point. (' + ch + ' total)' : 'Off the board. (' + ch + ' total)', 3); if (ch >= 6) { missionEvent('cornhole'); ch = 0; toast('You win the cornhole game! Your partner hoists you up.', 4); } } });
  { // a front door you can actually see: lit porch, open door, music spilling out, a PARTY banner
    const dx = at.px + at.nz * 2.2, dz = at.pz - at.nx * 2.2, ry = Math.atan2(at.nx, at.nz), dg = new THREE.Group(); dg.position.set(dx + at.nx * 0.12, 0, dz + at.nz * 0.12); dg.rotation.y = ry; scene.add(dg);
    const fr = new THREE.Mesh(new THREE.BoxGeometry(1.7, 2.6, 0.2), lam(0xf2ede2)); fr.position.y = 1.3; dg.add(fr);
    const op = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.2), new THREE.MeshBasicMaterial({ color: 0xffb040 })); op.position.set(0, 1.1, 0.11); dg.add(op);
    const dr = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.2, 1.1), lam(0x00274c)); dr.position.set(0.62, 1.1, 0.6); dg.add(dr);
    const ban = textPanel(3.2, 0.7, PIKE ? 'FRAT PARTY · GAME DAY' : 'GAME DAY PARTY', '#7a1f2b', '#e8c45a', '700 64px Oswald, Impact, sans-serif'); ban.position.set(0, 3.1, 0.14); dg.add(ban);
    const lp = new THREE.PointLight(0xffc070, 6, 9, 1.6); lp.position.set(0, 2.4, 1); dg.add(lp);
    for (const sx of [-1.2, 1.2]) { const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.045, 0.12, 8), lam(0xd01818)); cup.position.set(sx, 0.06, 0.8 + Math.abs(sx) * 0.3); dg.add(cup); } }
  const doorAt = { x: at.px + at.nx * 1.6 + at.nz * 2.2, z: at.pz + at.nz * 1.6 - at.nx * 2.2 };
  { const tx = at.nz, tz = -at.nx, lx = at.px + tx * 3.3 + at.nx * 1.3, lz = at.pz + tz * 3.3 + at.nz * 1.3;
    const luca = makePerson({ build: 'classic', skin: 0xf3d2b8, hairStyle: 'short', hair: 0x6b4428, coat: 0x7a1f2b, pants: 0x1e1e22, hat: 'none', scarf: false, name: 'Daniel' }); luca.position.set(lx, 0, lz); luca.rotation.y = Math.atan2(at.nx, at.nz); scene.add(luca); LUCA.mesh = luca; }
  LUCA.room = r;
  interactables.push({ x: doorAt.x, z: doorAt.z, r: 3.2, label: PIKE ? 'Talk to Daniel at the Frat Party door' : 'Go into the party at ' + house, act: () => PIKE ? lucaChoice() : enterRoom(r) });
  landmarks['Greek Row party'] = { x: doorAt.x + at.nx * 1.2, z: doorAt.z + at.nz * 1.2, label: 'Frat Party' };
  // a keg and a beer pong table
  const keg = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.6, 14), new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.8, roughness: 0.3 })); keg.position.set(-W / 2 + 0.9, 0.3 + 0.3, -4.5); g.add(keg);
  const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.4, 0.3, 14), lam(0x2a5aa8)); tub.position.set(-W / 2 + 0.9, 0.15, -4.5); g.add(tub); boxSolid(r, -W / 2 + 0.4, -5, -W / 2 + 1.4, -4, 0.9);
  const pt = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.76, 2.6), lam(0xf4f4f0)); pt.position.set(-6.3, 0.38, 3.6); g.add(pt); boxSolid(r, -6.9, 2.3, -5.7, 4.9, 0.76);
  const cupM = lam(0xd01818); for (const e of [-1, 1]) for (let rw = 0; rw < 3; rw++) for (let k = 0; k <= rw; k++) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.045, 0.12, 8), cupM); c.position.set(-6.3 + (k - rw / 2) * 0.13, 0.82, 3.6 + e * (1.1 - rw * 0.12)); g.add(c); }
  interactables.push({ x: r.x - W / 2 + 1.9, z: r.z - 2.6, r: 1.4, label: 'Grab a water bottle from the cooler', act: drinkWater });
  { const cool = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.5), lam(0x2a7ad0)); cool.position.set(-W / 2 + 0.8, 0.25, -2.6); g.add(cool); const lid = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.08, 0.52), lam(0xf4f4f4)); lid.position.set(-W / 2 + 0.8, 0.54, -2.6); g.add(lid); }
  interactables.push({ x: r.x - W / 2 + 1.9, z: r.z - 4.5, r: 1.8, label: 'Grab a beer from the keg (free)', act: () => drink('You pump the keg and fill a red cup.') });
  let pong = { me: 0, them: 0 };
  interactables.push({ x: r.x - 6.3, z: r.z + 5.4, r: 1.8, label: 'Play beer pong', act: () => {
    const mine = Math.random() < 0.45, theirs = Math.random() < 0.4; if (mine) pong.me++; if (theirs) { pong.them++; BUZZ.lvl = Math.min(5, BUZZ.lvl + 0.5); }
    toast((mine ? 'Sunk it! ' : 'Rimmed out. ') + (theirs ? 'They hit one back, so you drink. ' : '') + `(${pong.me}–${pong.them})`, 3);
    if (pong.me >= 6 || pong.them >= 6) { const won = pong.me >= 6; toast(won ? 'You clear the table and win beer pong! The whole house cheers.' : 'They clear your cups. Rematch?', 4); if (won) { act('beer_pong'); missionEvent('party'); achieved.add('Beer pong champion'); store.set('mq.ach', [...achieved]); } pong = { me: 0, them: 0 }; } } });
}
// Daniel works the Pike door: name 5 brothers or talk your way in
const LUCA = { mesh: null, room: null, ok: false, fails: 0 };
const SHOOT = { on: false, fly: false, start: null, fire: null, quit: null };
const LUCA_BLUFFS = [
  ['“My older brother was in the frat. I’m a legacy, bro.”', 0.55, ['Daniel squints. “Legacy, huh? …Yeah, you’ve got the family face. Go ahead.”', 'Daniel: “Every guy tonight is a legacy. Nice try.”']],
  ['“I’m on the list. Check again.”', 0.4, ['Daniel scrolls his phone for a long time. “…Huh. Must’ve missed you. You’re good.”', 'Daniel: “There’s no list, man. I just made that up.”']],
  ['“I’m the DJ’s cousin. He needs his charger.”', 0.5, ['You hold up a random phone charger. Daniel shrugs. “Hurry up, he’s at 3%.”', 'Daniel: “The DJ is an only child. I asked.”']],
  ['Start a “GO BLUE!” chant', 0.35, ['Daniel can’t help himself. “GO BLUE!” He high-fives you right through the door.', 'Daniel chants along, then blocks the door again. “Still need five names.”']],
];
function lucaChoice() {
  if (LUCA.ok) { toast('Daniel nods. “You again. Go on in.”', 2.5); return enterRoom(LUCA.room); }
  state = 'luca'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock();
  $('#lucaB').textContent = 'Daniel, the door guy at the frat, crosses his arms. “Brothers and friends only. Name five brothers and you’re in.”';
  const ins = document.querySelectorAll('#lucaNames input'); ins.forEach(i => { i.value = ''; }); $('#lucaMsg').textContent = '';
  const bl = $('#lucaBluffs'); bl.innerHTML = ''; LUCA_BLUFFS.forEach(([line, p, res], i) => { const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Bluff: ' + line; b.onclick = () => lucaBluff(i); bl.appendChild(b); });
  $('#luca').classList.remove('hide'); setTimeout(() => ins[0] && ins[0].focus(), 50);
}
function closeLuca() { $('#luca').classList.add('hide'); if (state === 'luca') state = 'play'; }
function lucaLetIn(msg) { LUCA.ok = true; closeLuca(); act('luca_in'); toast(msg, 4.5); setTimeout(() => enterRoom(LUCA.room), 1400); }
function lucaNames() {
  const names = [...document.querySelectorAll('#lucaNames input')].map(i => i.value.trim()).filter(Boolean);
  if (names.length < 5) { $('#lucaMsg').textContent = `Daniel: “That’s ${names.length}. I said five.”`; return; }
  if (new Set(names.map(n => n.toLowerCase())).size < 5) { $('#lucaMsg').textContent = 'Daniel: “You said the same guy twice. Five different brothers.”'; return; }
  act('luca_names'); lucaLetIn(`Daniel: “${names[0]}, ${names[2]}, ${names[4]}… yeah, those are my boys. Get in here.”`);
}
function lucaBluff(i) {
  const [line, p, res] = LUCA_BLUFFS[i]; act('luca_bluff');
  if (Math.random() < p + LUCA.fails * 0.12) { LUCA.fails = 0; achieved.add('Bluffed past Daniel'); store.set('mq.ach', [...achieved]); return lucaLetIn(res[0]); }
  LUCA.fails++; $('#lucaMsg').textContent = res[1] + (LUCA.fails >= 2 ? ' (He’s cracking. Try again.)' : '');
}
function buildCrislerHoops() { // Crisler Center: shoot free throws on the maize court
  const at = openFront('Crisler Center'); if (!at) return;
  const W = 36, L = 40, H = 14;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#00274c'; c.fillRect(0, 0, w, h); for (let y = 10; y < h; y += 8) for (let x = 0; x < w; x += 5) { c.fillStyle = Math.random() < 0.6 ? '#ffcb05' : '#2a4a7a'; c.fillRect(x, y, 3, 4); } });
  const r = roomShell('Crisler Center', 4100, -3200, W, L, H, wt, 0x0f2a48, 0x1a1f26);
  r.name = 'Crisler Center'; r.at = at; r.hemi = 0.8; r.amb = 0.14; r.spawn = [-5, 3, Math.PI / 2]; r.camDist = 2.8; r.camPitch = 0.22; r.hello = 'Crisler Center: Michigan vs. Ohio State, live! Watch courtside, or grab a seat. At a timeout you can shoot free throws (E at the scorer’s table).'; r.bye = 'Back outside by the Big House.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const courtTex = canvasTex(300, 560, (c, w, h) => { const m = 20; c.fillStyle = '#dcb37a'; c.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 6) { c.fillStyle = `rgba(120,70,20,${0.04 + Math.random() * 0.06})`; c.fillRect(x, 0, 1, h); } for (let i = 0; i < 400; i++) { c.fillStyle = 'rgba(120,70,20,.08)'; c.fillRect(Math.floor(Math.random() * 50) * 6, Math.random() * h, 6, 1); }
    c.strokeStyle = '#ffffff'; c.lineWidth = 3; c.strokeRect(4, 4, w - 8, h - 8); c.beginPath(); c.moveTo(4, h / 2); c.lineTo(w - 4, h / 2); c.stroke(); c.beginPath(); c.arc(w / 2, h / 2, 1.8 * m, 0, 7); c.stroke();
    for (const e of [0, 1]) { const by = e ? h - 4 : 4, sg = e ? -1 : 1, hy = by + sg * 1.575 * m; c.fillStyle = '#00274c'; c.fillRect(w / 2 - 2.45 * m, e ? by - 5.8 * m : by, 4.9 * m, 5.8 * m); c.strokeRect(w / 2 - 2.45 * m, e ? by - 5.8 * m : by, 4.9 * m, 5.8 * m);
      c.beginPath(); c.arc(w / 2, by + sg * 5.8 * m, 1.8 * m, e ? Math.PI : 0, e ? 2 * Math.PI : Math.PI); c.stroke();
      const a = Math.acos(6.6 / 6.75); c.beginPath(); c.moveTo(w / 2 - 6.6 * m, by); c.lineTo(w / 2 - 6.6 * m, hy); if (!e) c.arc(w / 2, hy, 6.75 * m, Math.PI - a, a, true); else c.arc(w / 2, hy, 6.75 * m, Math.PI + a, -a); c.lineTo(w / 2 + 6.6 * m, by); c.stroke();
      c.save(); c.translate(w / 2, by + sg * 9.5 * m); if (e) c.rotate(Math.PI); c.fillStyle = '#00274c'; c.font = '700 34px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('MICHIGAN', 0, 0); c.restore(); } });
  const court = new THREE.Mesh(new THREE.PlaneGeometry(15, 28), new THREE.MeshLambertMaterial({ map: courtTex })); court.rotation.x = -Math.PI / 2; court.position.y = 0.07; g.add(court);
  const key = new THREE.Mesh(new THREE.PlaneGeometry(4.9, 5.8), lam(0x00274c)); key.rotation.x = -Math.PI / 2; key.position.set(0, 0.075, -14 + 2.9);
  const cm = blockM(3, 0.01, MAIZE, null); cm.rotation.x = -Math.PI / 2; cm.position.set(0, 0.08, 0); g.add(cm);
  const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.2, 0.3), lam(0x333333)); pole.position.set(0, 1.6, -15.2); g.add(pole);
  const bb = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.05, 0.05), lam(0xffffff)); bb.position.set(0, 3.4, -14.8); g.add(bb);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.02, 6, 20), lam(0xff6a00)); rim.rotation.x = Math.PI / 2; rim.position.set(0, 3.05, -14.45); g.add(rim);
  const RIM = new THREE.Vector3(0, 3.05, -14.45);
  const crowdTex = canvasTex(512, 64, (c, w, h) => { c.fillStyle = '#14243a'; c.fillRect(0, 0, w, h); for (let x = 2; x < w; x += 8) { const maize = Math.random() < 0.72; c.fillStyle = maize ? '#ffcb05' : Math.random() < 0.5 ? '#00274c' : '#e8e8e8'; c.fillRect(x, 28 + Math.random() * 6, 6, 30); c.fillStyle = ['#f0c8a0', '#c68a62', '#8d5a3b', '#5a3a28', '#e0ac86'][Math.floor(Math.random() * 5)]; c.beginPath(); c.arc(x + 3, 22 + Math.random() * 4, 3.2, 0, 7); c.fill(); if (Math.random() < 0.15) { c.fillStyle = '#ffcb05'; c.fillRect(x + 4, 6, 2, 14); } } });
  crowdTex.wrapS = THREE.RepeatWrapping; crowdTex.repeat.set(9, 1); const crowdM = new THREE.MeshLambertMaterial({ map: crowdTex }), stepM = lam(0x0f1c2c);
  const ROWS = 10, RISE = 0.45, RUN = 0.8, seatPos = [];
  for (const sd of [-1, 1]) for (let row = 0; row < ROWS; row++) { const top = RISE * (row + 1), x0 = 8.2 + row * RUN;
    const st = new THREE.Mesh(new THREE.BoxGeometry(RUN, top, L - 6), stepM); st.position.set(sd * (x0 + RUN / 2), top / 2, 0); g.add(st);
    stepSolid(r, sd > 0 ? x0 : -W / 2, -(L - 6) / 2, sd > 0 ? W / 2 : -x0, (L - 6) / 2, top);
    for (let z = -(L - 6) / 2 + 0.5; z < (L - 6) / 2 - 0.3; z += 0.55) { if (Math.abs(((z + 17) % 8.25) - 4.1) < 0.45) continue; seatPos.push([sd * (x0 + RUN * 0.62), top, z, sd > 0 ? -Math.PI / 2 : Math.PI / 2]); } }
  { const endTex = crowdTex.clone(); endTex.needsUpdate = true; endTex.repeat.set(4, 1); const endM = new THREE.MeshLambertMaterial({ map: endTex });
    for (let row = 0; row < 5; row++) { const top = RISE * (row + 1), z0 = 16.6 + row * RUN; const st = new THREE.Mesh(new THREE.BoxGeometry(16, top, RUN), stepM); st.position.set(0, top / 2, -(z0 + RUN / 2)); g.add(st); stepSolid(r, -8, -L / 2, 8, -z0, top);
      for (let x = -7.6; x < 7.7; x += 0.55) { if (Math.abs(x) < 0.6) continue; seatPos.push([x, top, -(z0 + RUN * 0.62), 0]); } } }
  { const seatG = new THREE.BoxGeometry(0.46, 0.42, 0.42), sm = new THREE.InstancedMesh(seatG, lam(0xffcb05), seatPos.length), q = new THREE.Object3D();
    seatPos.forEach(([x, y, z, ry], i) => { q.position.set(x, y + 0.21, z); q.rotation.set(0, ry, 0); q.updateMatrix(); sm.setMatrixAt(i, q.matrix); }); g.add(sm);
    // the backs of the seats in navy so the bowl reads as rows of chairs
    const backG = new THREE.BoxGeometry(0.46, 0.4, 0.06), bm = new THREE.InstancedMesh(backG, lam(0xe6b800), seatPos.length);
    seatPos.forEach(([x, y, z, ry], i) => { q.position.set(x - Math.sin(ry) * 0.2, y + 0.6, z - Math.cos(ry) * 0.2); q.rotation.set(0, ry, 0); q.updateMatrix(); bm.setMatrixAt(i, q.matrix); }); g.add(bm); }
  { // LED ribbon board running around the fascia above the top row
    const rt = canvasTex(1024, 32, (c, w, h) => { c.fillStyle = '#00152b'; c.fillRect(0, 0, w, h); c.font = '700 24px Oswald, Impact, sans-serif'; c.textBaseline = 'middle'; for (let x = 0, k = 0; x < w; x += 256, k++) { c.fillStyle = k % 2 ? '#ffcb05' : '#ffffff'; c.fillText(['GO BLUE', 'MICHIGAN', 'MAIZE RAGE', 'HAIL!'][k % 4], x + 20, h / 2 + 1); } }); rt.wrapS = THREE.RepeatWrapping; rt.repeat.set(3, 1);
    for (const sd of [-1, 1]) { const rb = new THREE.Mesh(new THREE.PlaneGeometry(L - 2, 0.7), new THREE.MeshBasicMaterial({ map: rt, toneMapped: false })); rb.position.set(sd * (W / 2 - 0.08), 6.4, 0); rb.rotation.y = sd > 0 ? -Math.PI / 2 : Math.PI / 2; g.add(rb); }
    const rb2 = new THREE.Mesh(new THREE.PlaneGeometry(W - 2, 0.7), new THREE.MeshBasicMaterial({ map: rt, toneMapped: false })); rb2.position.set(0, 6.4, -L / 2 + 0.08); g.add(rb2); r.ribbon = rt; }

  const BAN = [['BIG TEN', 'CHAMPIONS'], ['FINAL FOUR', ''], ['GO BLUE', ''], ['BIG TEN', 'TOURNAMENT'], ['MAIZE', 'RAGE'], ['HAIL TO THE', 'VICTORS']];
  BAN.forEach(([a, b2], i) => { const t = canvasTex(128, 256, (c, w, h) => { c.fillStyle = i % 2 ? '#ffcb05' : '#00274c'; c.fillRect(0, 0, w, h); c.fillStyle = i % 2 ? '#00274c' : '#ffcb05'; c.fillRect(0, 0, w, 10); c.fillRect(0, h - 10, w, 10); c.font = '700 24px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.fillText(a, w / 2, 110); c.fillText(b2, w / 2, 142); c.font = '900 52px Oswald, Impact, sans-serif'; c.fillText('M', w / 2, 70); });
    const bn = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 3.2), new THREE.MeshLambertMaterial({ map: t, side: THREE.DoubleSide })); const sd = i < 3 ? -1 : 1; bn.position.set(sd * (W / 2 - 0.3), H - 3, -10 + (i % 3) * 10); bn.rotation.y = sd > 0 ? -Math.PI / 2 : Math.PI / 2; g.add(bn); });
  { const ex = canvasTex(128, 48, (c, w, h) => { c.fillStyle = '#300'; c.fillRect(0, 0, w, h); c.fillStyle = '#ff3030'; c.font = '700 34px Oswald, Impact, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('EXIT', w / 2, h / 2 + 2); });
    const es = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.52), new THREE.MeshBasicMaterial({ map: ex, toneMapped: false })); es.position.set(0, 3.2, L / 2 - 0.08); es.rotation.y = Math.PI; g.add(es);
    const tun = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.8), new THREE.MeshBasicMaterial({ color: 0x05080c })); tun.position.set(0, 1.4, L / 2 - 0.06); tun.rotation.y = Math.PI; g.add(tun); }
  { const cs = lam(0xffcb05); for (const sd of [-1, 1]) for (let k = 0; k < 10; k++) { const ch = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), lam(0x00274c)); ch.position.set(sd * 7.9, 0.25, -11 + k * 2.4); if (!(sd > 0 && k >= 5 && k <= 7)) g.add(ch); } }
  const fans = quality === 'high' ? 70 : 34; for (let i = 0; i < fans; i++) { const [x, y, z, ry] = seatPos[Math.floor(hash(i * 17 + 3) * seatPos.length)]; const p = makePerson({ ...randomLook(9950 + i), coat: hash(i) < 0.75 ? MAIZE : NAVY }); p.userData.noIK = true; p.position.set(x - Math.sin(ry) * 0.05, y + 0.3, z - Math.cos(ry) * 0.05); p.rotation.y = ry; g.add(p); r.people.push({ mesh: p, mode: hash(i * 5) < 0.4 ? 'celebrate' : 'sled', ph: Math.random() * 6 }); }

  for (const z of [-10, 0, 10]) { const l = new THREE.PointLight(0xffffff, 22, 34, 1.3); l.position.set(0, H - 2, z); g.add(l); } for (const sd of [-1, 1]) { const l = new THREE.PointLight(0xfff2d8, 10, 24, 1.4); l.position.set(sd * 12, H - 3, 0); g.add(l); }
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), lam(0xd9661f)); ball.visible = false; g.add(ball);
  const shot = { on: false, t: 0, make: false, n: 0, made: 0, from: new THREE.Vector3() };
  // a live game: Michigan (navy/maize) vs Ohio State (white/scarlet), 5 on 5, full court
  const HOOP = [new THREE.Vector3(0, 3.05, -14.45), new THREE.Vector3(0, 3.05, 14.45)];
  const pole2 = pole.clone(); pole2.position.z = 15.2; g.add(pole2); const bb2 = bb.clone(); bb2.position.z = 14.8; g.add(bb2); const rim2 = rim.clone(); rim2.position.z = 14.45; g.add(rim2);
  const hp = []; for (let tm = 0; tm < 2; tm++) for (let i = 0; i < 5; i++) { const m = makePerson(tm === 0 ? { coat: NAVY, pants: NAVY, skin: [0x8d5a3b, 0x6e4630, 0xc68a62, 0x5a3a28, 0xd8a47f][i], hairStyle: 'short', hair: 0x1a1a1a, hat: 'none', scarf: false, number: [1, 3, 5, 12, 24][i], numColor: '#ffcb05' } : { coat: 0xffffff, pants: 0xffffff, skin: [0x6e4630, 0xd8a47f, 0x8d5a3b, 0xc68a62, 0x5a3a28][i], hairStyle: 'short', hair: 0x1a1a1a, hat: 'none', scarf: false, number: [0, 2, 4, 10, 33][i], numColor: '#bb0000' }); m.userData.noIK = true; m.position.set((i - 2) * 2.2, 0, tm ? 3 : -3); g.add(m); hp.push({ m, tm, i, x: (i - 2) * 2.2, z: tm ? 3 : -3, tx: 0, tz: 0, spd: 0 }); }
  const gball = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), lam(0xd9661f)); g.add(gball);
  const sbTex = canvasTex(256, 96, () => {}); const sb = new THREE.Mesh(new THREE.BoxGeometry(4, 1.5, 4), [0, 0, 0, 0, 0, 0].map(() => new THREE.MeshBasicMaterial({ map: sbTex, toneMapped: false }))); sb.position.set(0, H - 3.6, 0); sb.scale.set(1.6, 1.7, 1.6); g.add(sb);
  const G = { poss: 0, ph: 'up', t: 0, sc: [0, 0], carrier: 0, shotFrom: new THREE.Vector3(), make: false, clock: 1200, paused: false };
  const drawSB = () => { const c = sbTex.image.getContext('2d'); c.fillStyle = '#0a0f16'; c.fillRect(0, 0, 256, 96); c.font = '700 30px Oswald, Impact, sans-serif'; c.fillStyle = '#ffcb05'; c.fillText('MICH ' + G.sc[0], 12, 40); c.fillStyle = '#ff5050'; c.fillText('OSU ' + G.sc[1], 150, 40); c.fillStyle = '#fff'; c.font = '600 26px Oswald, Impact, sans-serif'; c.fillText('2ND  ' + Math.floor(G.clock / 60) + ':' + String(Math.floor(G.clock % 60)).padStart(2, '0'), 70, 82); sbTex.needsUpdate = true; };
  drawSB(); let sbT = 0;
  const setPhase = ph => { G.ph = ph; G.t = 0; };
  const atk = () => HOOP[G.poss === 0 ? 0 : 1]; // Michigan attacks the north hoop (z -14.45)
  function gameTick(dt) {
    G.t += dt; G.clock = Math.max(0, G.clock - dt * 0.5); if ((sbT -= dt) < 0) { sbT = 1; drawSB(); }
    const h = atk(), dir = Math.sign(h.z), off = hp.filter(p => p.tm === G.poss), def = hp.filter(p => p.tm !== G.poss), c = off[G.carrier];
    if (G.paused) { hp.forEach((p, k) => { p.tx = (p.tm ? 7.2 : -7.2); p.tz = -6 + p.i * 2.6; }); gball.position.set(-6.8, 0.6, 0); }
    else {
      const spots = [[0, 7.5], [-4.5, 5.5], [4.5, 5.5], [-2.2, 2.5], [2.2, 2.5]];
      if (G.ph === 'up') { off.forEach((p, k) => { p.tx = spots[k][0] * 0.8; p.tz = h.z - dir * (spots[k][1] + 9 - Math.min(9, G.t * 2.2)); }); if (G.t > 4.5) { setPhase('set'); G.carrier = Math.floor(Math.random() * 5); } }
      else if (G.ph === 'set') { off.forEach((p, k) => { p.tx = spots[k][0] + Math.sin(G.t * 1.5 + k) * 1.2; p.tz = h.z - dir * (spots[k][1] + Math.cos(G.t * 1.2 + k) * 0.8); }); if (G.t > 1.2 && Math.random() < dt * 0.8) { G.carrier = Math.floor(Math.random() * 5); } if (G.t > 4 + Math.random() * 3) { setPhase('shot'); G.make = Math.random() < 0.5; G.shotFrom.set(c.x, 2.3, c.z); } }
      else if (G.ph === 'shot') { const T = 1.1, f = Math.min(1, G.t / T), to = G.make ? h.clone().setY(2.9) : h.clone().add(new THREE.Vector3(0.35, 0.1, -dir * 0.2)); gball.position.lerpVectors(G.shotFrom, to, f); gball.position.y += Math.sin(f * Math.PI) * 2.2; if (f >= 1) { if (G.make) { const pts = Math.hypot(c.x - h.x, c.z - h.z) > 6.7 ? 3 : 2; G.sc[G.poss] += pts; drawSB(); if (G.poss === 0) { crowdCheer = 2.5; toast(['Three from the corner! Crisler erupts.', 'Michigan scores! The Maize Rage is going nuts.', 'And-one! Go Blue!'][pts === 3 ? 0 : Math.floor(Math.random() * 3)], 2.2); } } G.poss = 1 - G.poss; G.carrier = 0; setPhase('up'); } }
      def.forEach((p, k) => { const o = off[k]; p.tx = o.tx + (h.x - o.tx) * 0.18; p.tz = o.tz + (h.z - o.tz) * 0.18; });
      if (G.ph !== 'shot') { const cc = off[G.carrier]; gball.position.set(cc.x + 0.3, 0.3 + Math.abs(Math.sin(G.t * 8)) * 0.7, cc.z); }
    }
    hp.forEach(p => { const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz), sp = Math.min(d * 2.5, 5.5); if (d > 0.05) { p.x += dx / d * sp * dt; p.z += dz / d * sp * dt; p.m.rotation.y = Math.atan2(dx, dz); } else p.m.rotation.y = Math.atan2(h.x - p.x, h.z - p.z); p.m.position.set(p.x, 0, p.z); animatePerson(p.m, d > 0.05 ? sp : 0, dt, G.paused && hash(p.i + p.tm * 5) < 0.3 ? 'celebrate' : 'walk'); });
  }
  const S = SHOOT, CFG = { ft: { aimTol: 0.14, p: 0.55, pTol: 0.11, sp: 2.4, T: 1.05, arc: 1.6, spot: [0, -7.6] }, half: { aimTol: 0.07, p: 0.8, pTol: 0.05, sp: 3.2, T: 1.6, arc: 4.6, spot: [0.4, 0.2] } };
  S.start = kind => { if (S.fly) return; const c = CFG[kind]; S.kind = kind; S.on = true; if (kind === 'ft' && !S.ftN) { S.ftN = 0; S.ftMade = 0; }
    me.pos.set(r.x + c.spot[0], 0, r.z + c.spot[1]); me.vy = 0; me.heading = Math.PI; cam.yaw = 0; cam.pitch = kind === 'half' ? 0.1 : 0.16; cam.dist = 3.4; cam.snap = true; if (r.seated) { me.fp = !!r.wasFp; r.seated = false; }
    S.aim = (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.45); S.ph = Math.random() * 6; $('#shootUI').classList.remove('hide'); try { if (document.exitPointerLock && locked()) document.exitPointerLock(); } catch (e) {}
    toast(kind === 'ft' ? 'Free throw challenge: make 6 of 10. A/D (or ◀ ▶) to aim, then E or Space when the power is in the green.' : 'Half-court shot! Line it up with A/D, then time the power. Make it and win $50.', 5); };
  S.quit = () => { S.on = false; $('#shootUI').classList.add('hide'); };
  S.fire = () => { if (!S.on || S.fly) return; const c = CFG[S.kind], pw = (Math.sin(S.ph) + 1) / 2, ae = S.aim, pe = pw - c.p;
    S.make = Math.abs(ae) < c.aimTol && Math.abs(pe) < c.pTol; S.fly = true; S.t = 0; S.pe = pe; S.ae = ae; me.emote = 'throw'; me.emoteT = 0.5;
    S.from = new THREE.Vector3(me.pos.x - r.x, 2.2, me.pos.z - r.z); S.to = S.make ? RIM.clone().setY(2.9) : RIM.clone().add(new THREE.Vector3(ae * 2.4 + (Math.abs(ae) < c.aimTol ? 0.3 * Math.sign(ae || 1) : 0), 0.08, -pe * 5)); ball.visible = true; };
  function shootTick(dt) { const ui = S.on && !S.fly;
    if (S.on) { const c = CFG[S.kind]; if (ui) { S.ph += dt * c.sp; if (keys.has('KeyA') || keys.has('ArrowLeft')) S.aim -= dt * 0.8; if (keys.has('KeyD') || keys.has('ArrowRight')) S.aim += dt * 0.8; S.aim = clamp(S.aim, -1, 1); }
      const pw = (Math.sin(S.ph) + 1) / 2, pct = v => ((v + 1) / 2 * 100).toFixed(1) + '%';
      $('#shAimZ').style.left = pct(-c.aimTol); $('#shAimZ').style.width = (c.aimTol * 100).toFixed(1) + '%'; $('#shAimM').style.left = pct(S.aim);
      $('#shPowZ').style.left = ((c.p - c.pTol) * 100).toFixed(1) + '%'; $('#shPowZ').style.width = (c.pTol * 200).toFixed(1) + '%'; $('#shPowM').style.left = (pw * 100).toFixed(1) + '%';
      const tt = S.kind === 'ft' ? `Free throws · shot ${Math.min(10, (S.ftN || 0) + 1)} of 10 · made ${S.ftMade || 0}` : 'Half-court shot · win $50'; if ($('#shTitle').textContent !== tt) $('#shTitle').textContent = tt; }
    if (!S.fly) return; const c = CFG[S.kind]; S.t += dt; const f = Math.min(1, S.t / c.T); ball.position.lerpVectors(S.from, S.to, f); ball.position.y += Math.sin(f * Math.PI) * c.arc;
    if (f >= 1) { if (!S.make) ball.position.y -= (S.t - c.T) * 6; }
    if (S.t > c.T + 0.45) { S.fly = false; ball.visible = false;
      if (S.kind === 'ft') { S.ftN++; if (S.make) { S.ftMade++; crowdCheer = 2; } toast((S.make ? 'Swish! ' : Math.abs(S.ae) >= CFG.ft.aimTol ? 'Pushed it wide. ' : S.pe > 0 ? 'Long, off the back iron. ' : 'Short, front rim. ') + S.ftMade + '/' + S.ftN, 2.5);
        if (S.ftN >= 10) { act('hoops'); if (S.ftMade >= 6) { missionEvent('hoops'); toast(S.ftMade + '/10 from the line. The Maize Rage chants your name!', 4.5); } else toast(S.ftMade + '/10. Need 6 to win. Hit the button to try again.', 4); S.ftN = 0; S.ftMade = 0; S.quit(); }
        else S.aim = clamp(S.aim + (Math.random() - 0.5) * 0.5, -1, 1); }
      else if (S.make) { crowdCheer = 8; setCash(cash + 50); act('halfcourt'); achieved.add('Half-court hero'); store.set('mq.ach', [...achieved]); toast('NOTHING BUT NET FROM HALF COURT! Crisler goes crazy. You win $50!', 6); S.quit(); }
      else { toast((Math.abs(S.ae) >= CFG.half.aimTol ? 'Way off line. ' : S.pe > 0 ? 'Off the top of the backboard. ' : 'Air ball! The student section lets you hear it. ') + 'Line it up and try again.', 3); S.aim = (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.45); } } }
  r.tick = (dt) => { gameTick(dt); G.paused = S.on || S.fly; shootTick(dt); r.ribbon.offset.x = (r.ribbon.offset.x + dt * 0.05) % 1; };
  r.actions = () => S.on ? [] : [['🏀 Free throws (1)', () => S.start('ft')], ['🎯 Half-court shot (2)', () => S.start('half')]];
  const table = new THREE.Mesh(new THREE.BoxGeometry(1, 0.9, 5), lam(0x00274c)); table.position.set(7.4, 0.45, 4); g.add(table); boxSolid(r, 6.9, 1.5, 7.9, 6.5, 0.9);
  interactables.push({ x: r.x + 6.6, z: r.z + 4, r: 2, label: 'Shoot free throws (make 6 of 10)', act: () => S.start('ft') });
  interactables.push({ x: r.x, z: r.z + 2.2, r: 1.6, label: 'Try the half-court shot ($50 prize)', act: () => S.start('half') });

  interactables.push({ x: r.x, z: r.z + L / 2 - 1.5, r: 3, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - 7.2, z: r.z - 2, r: 2, label: 'Join the Maize Rage (or walk up the stands)', act: () => { me.pos.set(r.x - 15.8, 4.5, r.z - 2); me.vy = 0; me.heading = Math.PI / 2; cam.yaw = me.heading + Math.PI; cam.pitch = 0.3; cam.snap = true; r.wasFp = me.fp; me.fp = true; r.seated = true; me.emote = 'celebrate'; me.emoteT = 3; crowdCheer = 2; act('maize_rage'); toast('You squeeze into the Maize Rage. Everyone is in maize and nobody sits down. (Leave button up top to head out)', 5); } });
  interactables.push({ x: at.px + at.nx * 3, z: at.pz + at.nz * 3, r: 2.8, label: 'Go into Crisler Center (shoot hoops)', act: () => enterRoom(r) });
  landmarks['Crisler Center'] = { x: at.px + at.nx * 5, z: at.pz + at.nz * 5 };
}
function buildLiterati() { // Literati Bookstore: shelves floor to ceiling, the typewriter upstairs, tables of new releases
  const a = Object.entries(BIZ_AT).find(([k]) => /^Literati Bookstore$/.test(k)); if (!a) return; const at = a[1];
  const W = 14, L = 12, H = 3.6;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#4a2c16'; c.fillRect(0, 0, w, h); for (let y = 6; y < h; y += 24) { for (let x = 0; x < w; x += 6) { c.fillStyle = ['#7a2a22', '#2a4a6a', '#3a5a2a', '#c9a227', '#5a2a4a', '#e8e0d0'][Math.floor(Math.random() * 6)]; c.fillRect(x + 1, y, 5, 18 - (x % 4)); } c.fillStyle = '#2a180c'; c.fillRect(0, y + 18, w, 4); } });
  const r = roomShell('Literati Bookstore', 4200, -3200, W, L, H, wt, 0x7a5a3a, 0xece4d4);
  r.name = 'Literati Bookstore'; r.at = at; r.hemi = 0.75; r.amb = 0.03; r.spawn = [0, L / 2 - 1.6, Math.PI]; r.hello = 'Literati: new releases up front, staff picks on every shelf, and a typewriter for anyone to use.'; r.bye = 'Back out onto Washington Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  for (const [x, z] of [[-3, 0], [0, 0], [3, 0], [-3, -3], [3, -3]]) { const t = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 1.2), lam(0x5a3a1e)); t.position.set(x, 0.4, z); g.add(t); boxSolid(r, x - 1, z - 0.6, x + 1, z + 0.6, 0.8);
    for (let k = 0; k < 6; k++) { const bk = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.05, 0.4), lam([0x7a2a22, 0x2a4a6a, 0xc9a227, 0x3a5a2a, 0xe8e0d0, 0x5a2a4a][k])); bk.position.set(x - 0.75 + (k % 3) * 0.75, 0.83, z - 0.3 + Math.floor(k / 3) * 0.6); g.add(bk); } }
  const desk = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.75, 0.7), lam(0x3a2414)); desk.position.set(W / 2 - 1.5, 0.375, -L / 2 + 1.5); g.add(desk); boxSolid(r, W / 2 - 2.1, -L / 2 + 1.15, W / 2 - 0.9, -L / 2 + 1.85, 0.75);
  const tw = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.15, 0.35), lam(0x1a1a1a)); tw.position.set(W / 2 - 1.5, 0.83, -L / 2 + 1.5); g.add(tw); const pap = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 0.3), lam(0xffffff)); pap.position.set(W / 2 - 1.5, 1.02, -L / 2 + 1.38); pap.rotation.x = -0.3; g.add(pap);
  const cash = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1, 0.8), lam(0x5a3a1e)); cash.position.set(-W / 2 + 2, 0.5, L / 2 - 3); g.add(cash); boxSolid(r, -W / 2 + 0.8, L / 2 - 3.4, -W / 2 + 3.2, L / 2 - 2.6, 1);
  for (let i = 0; i < 8; i++) { const p = makePerson(randomLook(9990 + i)); p.position.set(-5 + hash(i * 3) * 10, 0, -4 + hash(i * 5) * 6); p.rotation.y = hash(i * 7) * 6.28; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: Math.random() * 6 }); }
  for (const [x, z] of [[-3, 0], [3, 0]]) { const l = new THREE.PointLight(0xffe8c8, 9, 14, 1.6); l.position.set(x, 3.2, z); g.add(l); }
  const picks = ['"The Big House" is a real book? No, but it should be.', 'Staff pick: a novel set in a snowed-in Michigan town. Perfect for December.', 'Staff pick: a history of Ann Arbor, from 1824 to now.', 'You find a signed copy of a book by a Michigan alum. Lucky.'];
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x, z: r.z + 1.2, r: 2.6, label: 'Browse the staff picks', act: () => toast(picks[Math.floor(Math.random() * picks.length)], 4.5) });
  interactables.push({ x: r.x + W / 2 - 1.5, z: r.z - L / 2 + 2.4, r: 2, label: 'Type on the public typewriter', act: () => { const lines = ['"Go Blue. Also, I forgot my umbrella here last week."', '"Hail to the victors, and to whoever restocks the poetry shelf."', '"Ann Arbor in December: 24 degrees and still walking to class."']; toast('You type: ' + lines[Math.floor(Math.random() * lines.length)], 5); act('typewriter'); missionEvent('typewriter'); } });
  interactables.push({ x: r.x - W / 2 + 3.6, z: r.z + L / 2 - 3, r: 2.2, label: 'Buy a book ($18)', act: () => { if (cash < 18) return toast('Not enough cash.', 3); setCash(cash - 18); toast('You buy the staff pick. Bookmark included.', 3.5); } });
  interactables.push({ x: at.px + at.nx * 1.6 + at.nz * 1.8, z: at.pz + at.nz * 1.6 - at.nx * 1.8, r: 2.2, label: 'Go into Literati Bookstore', act: () => enterRoom(r) });
}
function buildHillInside() { // Hill Auditorium: cream hall, concentric arches over the stage, gold organ pipes, a symphony on stage
  const at = FRONTS['Hill Auditorium']; if (!at) return;
  const W = 28, L = 32, H = 12;
  const wt = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#e9dcc0'; c.fillRect(0, 0, w, h); c.fillStyle = '#d8c7a2'; for (let x = 0; x < w; x += 64) c.fillRect(x, 0, 8, h); c.fillStyle = '#c9a85a'; c.fillRect(0, 40, w, 5); c.fillRect(0, 200, w, 3); c.fillStyle = '#7a2a22'; c.fillRect(0, h - 26, w, 26); });
  const r = roomShell('Hill Auditorium', 4300, -3200, W, L, H, wt, 0x7a2a22, 0xe8dcc0);
  r.name = 'Hill Auditorium'; r.at = at; r.hemi = 0.6; r.amb = 0.02; r.spawn = [0, L / 2 - 2, Math.PI]; r.camDist = 4.2;
  r.hello = 'Hill Auditorium. The University Symphony Orchestra is warming up. Find a seat.'; r.bye = 'Back out onto North University.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c }), sz = -L / 2 + 7;
  const stage = new THREE.Mesh(new THREE.BoxGeometry(W - 4, 1.1, 7), lam(0x6a4426)); stage.position.set(0, 0.55, -L / 2 + 3.5); g.add(stage); boxSolid(r, -W / 2 + 2, -L / 2, W / 2 - 2, sz, 1.1);
  for (let k = 0; k < 4; k++) { const a = new THREE.Mesh(new THREE.TorusGeometry(8.5 + k * 1.4, 0.28, 6, 40, Math.PI), lam(k % 2 ? 0xc9a85a : 0xf0e6cc)); a.position.set(0, 1.1, sz + 0.3 + k * 0.5); g.add(a); }
  const pipeM = new THREE.MeshLambertMaterial({ color: 0xc9a24a, emissive: 0x3a2a08 });
  for (let i = -11; i <= 11; i++) { const h = 4 + (11 - Math.abs(i)) * 0.45; const pp = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, h, 8), pipeM); pp.position.set(i * 0.5, 1.1 + 2.5 + h / 2, -L / 2 + 0.4); g.add(pp); }
  const pod = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.3, 0.8), lam(0x2a1a10)); pod.position.set(0, 1.25, sz - 1); g.add(pod);
  const cond = makePerson({ ...randomLook(4301), coat: 0x111111, pants: 0x111111, hat: 'none', scarf: false }); cond.userData.noIK = true; cond.position.set(0, 1.4, sz - 1); g.add(cond); r.people.push({ mesh: cond, mode: 'celebrate', ph: 0 });
  const inst = [0x7a3a1a, 0x8a4a22, 0xc9a24a, 0x6a2a12];
  for (let i = 0; i < 18; i++) { const row = i < 8 ? 0 : i < 14 ? 1 : 2, n = [8, 6, 4][row], k = i - [0, 8, 14][row], a = (k / (n - 1) - 0.5) * 2.2, rad = 3 + row * 1.6;
    const x = Math.sin(a) * rad, z = sz - 1 - Math.cos(a) * rad + 0.6; const p = makePerson({ ...randomLook(4310 + i), coat: 0x111111, pants: 0x111111, hat: 'none', scarf: false }); p.userData.noIK = true; p.position.set(x, 1.1 + 0.32, z); p.rotation.y = Math.atan2(-x, (sz - 1) - z); g.add(p); r.people.push({ mesh: p, mode: 'sled', ph: i });
    const ch = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.5), lam(0x1a1a1a)); ch.position.set(x, 1.1 + 0.22, z); g.add(ch);
    const ins = new THREE.Mesh(row === 2 ? new THREE.CylinderGeometry(0.05, 0.16, 0.9, 6) : new THREE.BoxGeometry(0.18, 0.5, 0.08), lam(inst[i % 4])); ins.position.set(x + 0.25, 1.1 + 0.8, z); ins.rotation.z = 0.4; g.add(ins); }
  // seats: rows of red velvet, a center aisle and side aisles
  const seats = []; for (let z = sz + 3, row = 0; z < L / 2 - 4; z += 1.35, row++) for (let x = -W / 2 + 2.6; x <= W / 2 - 2.6; x += 0.66) if (Math.abs(x) > 1.2) seats.push([x, z, row]);
  const sg = new THREE.BoxGeometry(0.56, 0.95, 0.55), sm = new THREE.InstancedMesh(sg, lam(0x9a1c24), seats.length), M4 = new THREE.Matrix4();
  seats.forEach(([x, z], i) => { M4.makeTranslation(x, 0.47, z + 0.15); sm.setMatrixAt(i, M4); }); g.add(sm);
  for (let z = sz + 3; z < L / 2 - 4; z += 1.35) { boxSolid(r, -W / 2 + 2.3, z - 0.15, -1.1, z + 0.45, 0.95); boxSolid(r, 1.1, z - 0.15, W / 2 - 2.3, z + 0.45, 0.95); }
  const N = quality === 'high' ? 70 : 34; for (let i = 0; i < N; i++) { const [x, z] = seats[Math.floor(hash(i * 13 + 2) * seats.length)]; const p = makePerson(randomLook(4400 + i)); p.userData.noIK = true; p.position.set(x, 0.42, z - 0.1); p.rotation.y = Math.PI; g.add(p); r.people.push({ mesh: p, mode: 'sled', ph: i }); }
  for (const [x, z, c] of [[-6, sz - 3, 0xffd8a0], [6, sz - 3, 0xffd8a0], [0, sz - 1, 0xfff0d0], [0, 4, 0xffe8c8]]) { const l = new THREE.PointLight(c, z > 0 ? 10 : 22, 22, 1.5); l.position.set(x, z > 0 ? 9 : 6, z); g.add(l); }
  for (let i = -2; i <= 2; i++) { const ch = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff0c8 })); ch.position.set(i * 4.5, H - 1, 2); g.add(ch); }
  r.tick = (dt, t) => { cond.rotation.y = Math.PI + Math.sin(t * 1.4) * 0.35; };
  const prog = ['Hill Auditorium opened in 1913 and seats about 3,500 people.', 'Hill’s acoustics are famous: a whisper on stage carries to the back of the balcony.', 'The gold pipes behind the stage belong to the Frieze Memorial Organ.', 'Tonight: the University Symphony Orchestra plays a winter program.'];
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x, z: r.z + 6, r: 2.6, label: 'Take a seat for the concert', act: () => { me.pos.set(r.x, 0, r.z + sz + 4.4); me.vy = 0; me.heading = Math.PI; cam.yaw = 0; cam.pitch = 0.02; cam.snap = true; r.wasFp = me.fp; me.fp = true; r.seated = true; act('concert'); missionEvent('concert'); toast('The lights dim and the orchestra starts. Goosebumps. (V to switch view)', 4.5); } });
  interactables.push({ x: r.x - 2, z: r.z + L / 2 - 3, r: 2, label: 'Read the program', act: () => toast(prog[Math.floor(Math.random() * prog.length)], 5) });
  interactables.push({ x: at.px + at.nx * 2.2, z: at.pz + at.nz * 2.2, r: 3, label: 'Go into Hill Auditorium (concert tonight)', act: () => enterRoom(r) });
  landmarks['Hill Auditorium (inside)'] = { x: at.px + at.nx * 5, z: at.pz + at.nz * 5, minor: true };
}
function buildUMMA() { // Museum of Art: white galleries, original abstract paintings, a bronze sculpture, benches
  const at = FRONTS['University of Michigan Museum of Art'] || openFront('University of Michigan Museum of Art'); if (!at) return;
  const W = 22, L = 16, H = 6;
  const wt = canvasTex(128, 128, (c, w, h) => { c.fillStyle = '#f4f2ee'; c.fillRect(0, 0, w, h); c.fillStyle = '#d8d4cc'; c.fillRect(0, h - 6, w, 6); });
  const r = roomShell('Museum of Art', 4400, -3200, W, L, H, wt, 0xc9a87a, 0xf6f4f0);
  r.name = 'the Museum of Art (UMMA)'; r.at = at; r.hemi = 0.95; r.amb = 0.01; r.spawn = [0, L / 2 - 1.6, Math.PI]; r.hello = 'The University of Michigan Museum of Art. Free admission. Walk up to a painting to look closer.'; r.bye = 'Back out onto State Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const PAL = [['#ffcb05', '#00274c', '#f4efe6', '#c4472d'], ['#1d3557', '#e63946', '#f1faee', '#a8dadc'], ['#2a2a2a', '#d9d2c3', '#b5651d', '#6b8f71'], ['#0b3c5d', '#328cc1', '#d9b310', '#f4f4f4'], ['#5c2a3e', '#e8b04a', '#f2e8d5', '#3a6b5a']];
  const TITLES = [['Maize Study No. 3', 'R. Okafor'], ['Diag in Snow', 'L. Brandt'], ['Huron River, Dusk', 'M. Castillo'], ['Composition with Blue Bus', 'J. Wen'], ['Eighth Street Window', 'A. Novak'], ['Untitled (Victors)', 'S. Haddad'], ['North Campus Grid', 'T. Lindqvist'], ['The Long Winter', 'E. Moreau']];
  const art = (seed, pal) => canvasTex(256, 192, (c, w, h) => { let s0 = seed * 9301 + 49297; const rnd = () => ((s0 = (s0 * 9301 + 49297) % 233280) / 233280); c.fillStyle = pal[2]; c.fillRect(0, 0, w, h); const kind = seed % 3;
    if (kind === 0) for (let i = 0; i < 7; i++) { c.fillStyle = pal[Math.floor(rnd() * 4)]; c.fillRect(rnd() * w, rnd() * h, 30 + rnd() * 110, 20 + rnd() * 90); }
    else if (kind === 1) for (let i = 0; i < 9; i++) { c.fillStyle = pal[Math.floor(rnd() * 4)]; c.globalAlpha = 0.85; c.beginPath(); c.arc(rnd() * w, rnd() * h, 10 + rnd() * 60, 0, 7); c.fill(); }
    else { for (let y = 0; y < h; y += 24) { c.fillStyle = pal[Math.floor(rnd() * 4)]; c.fillRect(0, y, w, 14 + rnd() * 10); } c.fillStyle = pal[1]; c.fillRect(w * 0.6, 0, 18, h); }
    c.globalAlpha = 1; });
  const spots = [[-W / 2 + 0.06, -4, Math.PI / 2], [-W / 2 + 0.06, 3, Math.PI / 2], [W / 2 - 0.06, -4, -Math.PI / 2], [W / 2 - 0.06, 3, -Math.PI / 2], [-6, -L / 2 + 0.06, 0], [0, -L / 2 + 0.06, 0], [6, -L / 2 + 0.06, 0], [-6, L / 2 - 0.06, Math.PI]];
  spots.forEach(([x, z, ry], i) => { const fw = i === 5 ? 3.6 : 2.4, fh = i === 5 ? 2.6 : 1.8;
    const fr = new THREE.Mesh(new THREE.BoxGeometry(fw + 0.2, fh + 0.2, 0.08), lam(i % 2 ? 0x2a2018 : 0xb89a5a)); fr.position.set(x, 2.4, z); fr.rotation.y = ry; g.add(fr);
    const pm = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), new THREE.MeshLambertMaterial({ map: art(i + 3, PAL[i % PAL.length]) })); pm.position.set(x + Math.sin(ry) * 0.05, 2.4, z + Math.cos(ry) * 0.05); pm.rotation.y = ry; g.add(pm);
    const [t, a] = TITLES[i]; interactables.push({ x: r.x + x + Math.sin(ry) * 1.6, z: r.z + z + Math.cos(ry) * 1.6, r: 1.6, label: 'Look at “' + t + '”', act: () => { toast(`“${t}” by ${a}. ` + ['You stand there long enough to look thoughtful.', 'Somebody next to you whispers “I could make that.” You could not.', 'You read the wall label twice. It mentions the color maize.', 'The guard nods at you. Art appreciated.'][i % 4], 5); act('museum'); missionEvent('museum'); } }); });
  const ped = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 1.4), lam(0xf8f8f6)); ped.position.set(0, 0.45, 0); g.add(ped); boxSolid(r, -0.7, -0.7, 0.7, 0.7, 0.9);
  const sc = new THREE.Mesh(new THREE.TorusKnotGeometry(0.5, 0.16, 80, 10, 2, 3), new THREE.MeshStandardMaterial({ color: 0x8a6a3a, metalness: 0.8, roughness: 0.35 })); sc.position.set(0, 1.75, 0); g.add(sc);
  for (const [x, z] of [[-5, 0], [5, 0]]) { const b = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.45, 0.6), lam(0x5a4030)); b.position.set(x, 0.22, z); g.add(b); boxSolid(r, x - 1.2, z - 0.3, x + 1.2, z + 0.3, 0.45); }
  const P = []; for (let i = 0; i < 6; i++) { const p = makePerson(randomLook(4450 + i)); p.position.set(-7 + i * 2.8, 0, -2 + (i % 3) * 2); g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: i, still: true }); P.push({ p, a: hash(i) * 6.28, cx: -7 + i * 2.8, cz: (i % 2 ? 3 : -3.5) }); }
  for (const [x, z] of [[-6, 0], [0, 0], [6, 0]]) { const l = new THREE.PointLight(0xfff8ee, 8, 14, 1.6); l.position.set(x, H - 0.6, z); g.add(l); }
  r.tick = (dt, t) => { sc.rotation.y += dt * 0.25; for (const q of P) { q.a += dt * 0.12; const x = q.cx + Math.sin(q.a) * 1.5, z = q.cz + Math.cos(q.a * 0.7) * 0.6, dx = x - q.p.position.x, dz = z - q.p.position.z; q.p.position.x = x; q.p.position.z = z; if (Math.hypot(dx, dz) > 1e-4) q.p.rotation.y = Math.atan2(dx, dz); animatePerson(q.p, 0.25, dt, 'walk'); } };
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x, z: r.z + 1.4, r: 1.8, label: 'Look at the bronze sculpture', act: () => { toast('A twisting bronze knot. The label calls it “Endless Lecture.”', 4.5); act('museum'); missionEvent('museum'); } });
  interactables.push({ x: at.px + at.nx * 2.2, z: at.pz + at.nz * 2.2, r: 3, label: 'Go into the Museum of Art (free)', act: () => enterRoom(r) });
}
function buildPizzaHouse() { // Pizza House on Church St: wood booths, a long counter, pizza ovens, open late
  const a = Object.entries(BIZ_AT).find(([k]) => /^Pizza House$/.test(k)); if (!a) return; const at = a[1];
  const W = 16, L = 14, H = 3.4;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#e8dcc4'; c.fillRect(0, 0, w, h); c.fillStyle = '#8a3a26'; c.fillRect(0, h * 0.55, w, h * 0.45); c.strokeStyle = '#6a2a1a'; c.lineWidth = 1; for (let y = h * 0.55; y < h; y += 8) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); for (let x = (y / 8) % 2 ? 0 : 12; x < w; x += 24) { c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + 8); c.stroke(); } } c.fillStyle = '#4a2a16'; c.fillRect(0, h * 0.53, w, 5); });
  const r = roomShell('Pizza House', 4500, -3200, W, L, H, wt, 0x3a2a20, 0xe8e0d0);
  r.name = 'Pizza House'; r.at = at; r.hemi = 0.7; r.amb = 0.07; r.spawn = [0, L / 2 - 1.6, Math.PI]; r.hello = 'Pizza House: every booth is full, and Gilded Squirrel Partners is hosting a recruiting night by the right wall. Open bar. Careful.'; r.bye = 'Back out onto Church Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  const ctr = new THREE.Mesh(new THREE.BoxGeometry(W - 6, 1.05, 0.8), lam(0x5a3a22)); ctr.position.set(0, 0.52, -L / 2 + 3); g.add(ctr); boxSolid(r, -(W - 6) / 2, -L / 2 + 2.6, (W - 6) / 2, -L / 2 + 3.4, 1.05);
  const top = new THREE.Mesh(new THREE.BoxGeometry(W - 5.8, 0.06, 0.95), lam(0xc8b898)); top.position.set(0, 1.07, -L / 2 + 3); g.add(top);
  for (const x of [-3, 0, 3]) { const ov = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.6, 1), lam(0x2a2a2c)); ov.position.set(x, 1.2, -L / 2 + 0.6); g.add(ov); const mouth = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.35), new THREE.MeshBasicMaterial({ color: 0xff7a1a })); mouth.position.set(x, 1.2, -L / 2 + 1.11); g.add(mouth); }
  const menu = canvasTex(512, 160, (c, w, h) => { c.fillStyle = '#111'; c.fillRect(0, 0, w, h); c.fillStyle = '#ffcb05'; c.font = '700 34px Oswald, Impact, sans-serif'; c.fillText('PIZZA HOUSE', 18, 44); c.fillStyle = '#fff'; c.font = '500 22px Oswald, Impact, sans-serif'; c.fillText('SLICE $4  ·  CHIPATI $9  ·  MILKSHAKE $6', 18, 90); c.fillStyle = '#ff7a1a'; c.fillText('OPEN LATE  ·  DELIVERY TO EVERY DORM', 18, 132); });
  const mb = new THREE.Mesh(new THREE.PlaneGeometry(5, 1.56), new THREE.MeshBasicMaterial({ map: menu, toneMapped: false })); mb.position.set(0, 2.6, -L / 2 + 0.08); g.add(mb);
  const boothM = lam(0x8a1c1c), tblM = lam(0x6a4a2a); const seats = [];
  for (const sx of [-1, 1]) for (let k = 0; k < 3; k++) { const x = sx * (W / 2 - 1.3), z = -1.5 + k * 2.6;
    const t = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.75, 0.9), tblM); t.position.set(x, 0.375, z); g.add(t); boxSolid(r, x - 0.7, z - 0.45, x + 0.7, z + 0.45, 0.75);
    for (const dz of [-0.85, 0.85]) { const bs = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.45, 0.5), boothM); bs.position.set(x, 0.22, z + dz); g.add(bs); const bb = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.8, 0.15), boothM); bb.position.set(x, 0.8, z + dz * 1.25); g.add(bb); boxSolid(r, x - 0.7, z + dz - 0.25, x + 0.7, z + dz + 0.25, 0.45); seats.push([x, z + dz, dz]); }
    const pz = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 16), lam(0xe0a040)); pz.position.set(x, 0.78, z); g.add(pz); }
  for (let i = 0; i < 9; i++) { const [x, z, dz] = seats[Math.floor(hash(i * 5 + 1) * seats.length)]; const p = makePerson(randomLook(4500 + i)); p.userData.noIK = true; p.position.set(x + (hash(i) - 0.5) * 0.6, 0.3, z); p.rotation.y = dz > 0 ? Math.PI : 0; g.add(p); r.people.push({ mesh: p, mode: 'sled', ph: i }); }
  for (let i = 0; i < 3; i++) { const p = makePerson({ ...randomLook(4520 + i), coat: 0xb02020, hat: 'none', scarf: false }); p.position.set(-3 + i * 3, 0, -L / 2 + 2); p.rotation.y = 0; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: i }); }
  for (let i = 0; i < 4; i++) { const p = makePerson(randomLook(4530 + i)); p.position.set(-1.5 + i * 1, 0, -L / 2 + 4.2 + i * 0.4); p.rotation.y = Math.PI; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: i }); }
  const tv = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1, 0.08), new THREE.MeshBasicMaterial({ color: 0x2a4a8a })); tv.position.set(W / 2 - 0.1, 2.4, 2); tv.rotation.y = -Math.PI / 2; g.add(tv);
  for (const [x, z] of [[-4, 0], [4, 0], [0, -3]]) { const l = new THREE.PointLight(0xffd8a0, 8, 12, 1.6); l.position.set(x, 3, z); g.add(l); }
  r.tick = (dt, t) => { tv.material.color.setHSL(0.6, 0.5, 0.3 + Math.sin(t * 3) * 0.05); };
  const buy = (c, msg, ev) => () => { if (cash < c) return toast('Not enough cash.', 3); setCash(cash - c); toast(msg, 4); act('pizza'); missionEvent(ev || 'pizza'); };
  interactables.push({ x: r.x, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - 3, z: r.z - L / 2 + 4.4, r: 1.8, label: 'Order a slice ($4)', act: buy(4, 'One giant slice, folded in half. Perfect at 1 AM.') });
  interactables.push({ x: r.x, z: r.z - L / 2 + 4.4, r: 1.8, label: 'Order a chipati ($9)', act: buy(9, 'The famous chipati: salad stuffed in warm pita with the secret sauce. Legendary.') });
  interactables.push({ x: r.x + 3, z: r.z - L / 2 + 4.4, r: 1.8, label: 'Order a milkshake ($6)', act: buy(6, 'Thick enough that the straw stands up.') });
  buildNetworking(r, W, L);
  interactables.push({ x: r.x + W / 2 - 3, z: r.z - L / 2 + 4.4, r: 1.6, label: 'Pick up a delivery order', act: () => { exitRoom(); setTimeout(() => startDelivery('Pizza House'), 700); } });
  interactables.push({ x: at.px + at.nx * 1.8, z: at.pz + at.nz * 1.8, r: 3.2, label: 'Go into Pizza House', act: () => enterRoom(r) });
}
function buildCharleys() {
  const a = Object.entries(BIZ_AT).find(([k]) => /^Good Time Charley/.test(k)); if (!a) return; const at = a[1];
  const W = 22, L = 16, H = 3.6;
  const wt = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#5b3a22'; c.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 16) { c.fillStyle = `rgb(${80 + Math.random() * 25},${52 + Math.random() * 14},${30 + Math.random() * 10})`; c.fillRect(x + 1, 0, 14, h * 0.45); } c.fillStyle = '#2f5d3a'; c.fillRect(0, h * 0.45, w, h * 0.55); c.fillStyle = '#c9a227'; c.fillRect(0, h * 0.45, w, 3); for (let y = h * 0.55; y < h; y += 24) for (let x = 6; x < w; x += 40) { c.fillStyle = 'rgba(255,240,200,.15)'; c.fillRect(x, y, 24, 16); } }, true); wt.repeat.set(5, 1);
  const r = roomShell("Good Time Charley's", 3300, -3200, W, L, H, wt, 0x3b2616, 0x2a1d14);
  r.name = "Good Time Charley's"; r.at = at; r.hemi = 0.55; r.amb = 0.1; r.spawn = [-W / 2 + 2, L / 2 - 2, Math.PI * 0.85]; r.hello = "Good Time Charley's: packed booths, wings and the game on every TV."; r.bye = 'Back out onto South U.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  // long wooden bar on the left wall with brass rail and stools
  const bar = new THREE.Mesh(new THREE.BoxGeometry(1, 1.1, 11), lam(0x5a321c)); bar.position.set(-W / 2 + 2.4, 0.55, -1); g.add(bar);
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.07, 11.2), lam(0x2a160c)); top.position.set(-W / 2 + 2.4, 1.13, -1); g.add(top);
  const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 11, 6), lam(0xc9a227)); rail.rotation.x = Math.PI / 2; rail.position.set(-W / 2 + 3.05, 0.25, -1); g.add(rail);
  boxSolid(r, -W / 2 + 1.9, -6.5, -W / 2 + 2.9, 4.5, 1.15);
  for (let z = -6; z <= 4; z += 1.3) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), lam(0x8a1c1c)); st.position.set(-W / 2 + 3.4, 0.75, z); g.add(st); const lg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.75, 6), lam(0x333333)); lg.position.set(-W / 2 + 3.4, 0.37, z); g.add(lg); }
  const shelf = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.4), new THREE.MeshBasicMaterial({ toneMapped: false, map: canvasTex(512, 72, (c, w, h) => { c.fillStyle = '#24140a'; c.fillRect(0, 0, w, h); for (let i = 0; i < 60; i++) { c.fillStyle = ['#7a4a1a', '#2e6b3a', '#c49a6c', '#e9e3c9', '#7fb3d5'][i % 5]; const x = 4 + i * 8.4, hh = 14 + Math.random() * 14; c.fillRect(x, 32 - hh, 5, hh); c.fillRect(x, 68 - hh, 5, hh); } }) })); shelf.position.set(-W / 2 + 0.06, 2.0, -1); shelf.rotation.y = Math.PI / 2; g.add(shelf);
  for (const z of [-5, 0, 3]) { const b = makePerson({ build: 'slim', skin: SKINS[Math.floor(Math.random() * 6)], hairStyle: 'short', hair: 0x3b2a20, coat: 0x1d3a26, pants: 0x111111, hat: 'none', scarf: false, mitten: 0x1d3a26 }); b.position.set(-W / 2 + 1.3, 0, z); b.rotation.y = Math.PI / 2; g.add(b); r.people.push({ mesh: b, mode: 'walk', ph: z }); if (z === 3) break; }
  // booths along the back wall and tables in the middle
  for (let i = 0; i < 5; i++) { const x = -3 + i * 3.2, z = -L / 2 + 1.2;
    const t = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.06, 0.9), lam(0x2a160c)); t.position.set(x, 0.76, z + 0.4); g.add(t);
    for (const s of [-1, 1]) { const bs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.2, 1.2), lam(0x7a1b1b)); bs.position.set(x + s * 1.0, 0.6, z + 0.4); g.add(bs); }
    boxSolid(r, x - 1.3, z - 0.3, x + 1.3, z + 1.0, 1.2); }
  for (const [x, z] of [[-2, -1], [2, -1], [6, -1], [-2, 3], [2, 3], [6, 3]]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.05, 16), lam(0x2a160c)); t.position.set(x, 0.76, z); g.add(t); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.76, 6), lam(0x222222)); l.position.set(x, 0.38, z); g.add(l); const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 12), lam(0xf2efe6)); plate.position.set(x + 0.2, 0.8, z); g.add(plate); const food = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), lam(0xb5651d)); food.position.set(x + 0.2, 0.84, z); g.add(food); boxSolid(r, x - 0.5, z - 0.5, x + 0.5, z + 0.5, 0.8); }
  // TVs with the game, neon signs, pennants
  for (const [x, z, ry] of [[-2, -L / 2 + 0.06, 0], [4, -L / 2 + 0.06, 0], [10, -L / 2 + 0.06, 0], [W / 2 - 0.06, 0, -Math.PI / 2], [W / 2 - 0.06, 5, -Math.PI / 2]]) { const tv = textPanel(1.8, 1.0, 'MICH 30  OSU 24', '#0a2a5a', '#ffcb05', '700 50px Oswald, Impact, sans-serif'); tv.position.set(x, 2.6, z); tv.rotation.y = ry; g.add(tv); }
  const ne = textPanel(4.6, 1.1, "Good Time Charley's", 'rgba(0,0,0,0)', '#ffcb05', 'italic 700 80px Georgia, serif'); ne.material.transparent = true; ne.position.set(5, 2.4, L / 2 - 0.06); ne.rotation.y = Math.PI; g.add(ne);
  const gb = textPanel(2.6, 0.7, 'GO BLUE', 'rgba(0,0,0,0)', '#4fc3ff'); gb.material.transparent = true; gb.position.set(W / 2 - 0.06, 2.3, -4); gb.rotation.y = -Math.PI / 2; g.add(gb);
  for (let i = 0; i < 10; i++) { const pn = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.9, 3), lam(i % 2 ? MAIZE : NAVY)); pn.rotation.z = Math.PI / 2; pn.position.set(-6 + i * 1.8, 3.2, L / 2 - 0.15); g.add(pn); }
  const N = quality === 'high' ? 26 : 14;
  const seats = [[-2, -1], [2, -1], [6, -1], [-2, 3], [2, 3], [6, 3]].flatMap(([x, z]) => [[x - 0.8, z], [x + 0.8, z], [x, z + 0.8]]);
  for (let i = 0; i < N; i++) { const p = makePerson(randomLook(900 + i)); let x, z, ry, mode = 'walk';
    if (i < 6) { x = -W / 2 + 3.6; z = -6 + i * 1.8; ry = -Math.PI / 2; } else if (i < 6 + seats.length) { [x, z] = seats[i - 6]; ry = Math.random() * 6; mode = hash(i) < 0.3 ? 'celebrate' : 'walk'; } else { x = -3 + Math.random() * 13; z = 5 + Math.random() * 2; ry = Math.random() * 6; }
    p.position.set(x, 0, z); p.rotation.y = ry; g.add(p); r.people.push({ mesh: p, mode, ph: Math.random() * 6 }); }
  for (const [x, z] of [[-4, 0], [5, 0], [0, -5]]) { const l = new THREE.PointLight(0xffc27a, 10, 14, 1.6); l.position.set(x, 3.2, z); g.add(l); }
  interactables.push({ x: r.x - W / 2 + 2, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Head back outside', act: exitRoom });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z + 1.8, r: 1.6, label: 'Buy a beer ($6)', act: () => { if (cash < 6) return toast('Not enough cash.', 3); setCash(cash - 6); drink('A cold draft beer. Michigan just got a first down on every TV.'); } });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z + 3.6, r: 1.4, label: 'Ask for a water (free)', act: drinkWater });
  interactables.push({ x: r.x - W / 2 + 3.4, z: r.z - 1, r: 1.8, label: 'Order food at the bar', act: () => { if (cash >= 12) setCash(cash - 12); toast(['Charley’s burger and tots, $12. Worth it.', 'A basket of wings and a pop. Go Blue.', 'Mozzarella sticks for the table. Everyone cheers a first down on TV.'][Math.floor(Math.random() * 3)], 4); } });
  interactables.push({ x: r.x + 4, z: r.z - L / 2 + 2.6, r: 3, label: 'Watch the game', act: () => { me.danceT = 3; toast('Michigan picks up a first down. The whole bar yells.', 3.5); } });
  interactables.push({ x: at.px + at.nx * 1.8, z: at.pz + at.nz * 1.8, r: 2.6, label: "Go into Good Time Charley's", act: () => enterRoom(r) });
  landmarks["Good Time Charley's"] = { x: at.px + at.nx * 2, z: at.pz + at.nz * 2, biz: true };
}
function filmFrame(c, W, H, t) { // "A Wolverine Winter": an original little animated short drawn live on the canvas
  const T = t % 48, sc = Math.floor(T / 12), k = (T % 12) / 12;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  if (sc === 0) { // title card
    c.fillStyle = '#0b1a33'; c.fillRect(0, 0, W, H); c.fillStyle = '#ffcb05'; c.textAlign = 'center'; c.font = '700 54px Georgia, serif'; c.globalAlpha = Math.min(1, k * 3); c.fillText('A Wolverine Winter', W / 2, H / 2 - 6); c.font = 'italic 22px Georgia, serif'; c.fillStyle = '#e8e4dc'; c.fillText('an Ann Arbor picture', W / 2, H / 2 + 34); c.globalAlpha = 1;
  } else if (sc === 1) { // night town, moon, snow, a squirrel hopping
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0a1430'); g.addColorStop(1, '#3a4f7a'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.fillStyle = '#f4efd2'; c.beginPath(); c.arc(W * 0.8, H * 0.22, 26, 0, 7); c.fill();
    for (let i = 0; i < 14; i++) { const bw = 34 + (i * 37 % 30), bh = 60 + (i * 53 % 90), bx = i * 44 - k * 40; c.fillStyle = '#1b2238'; c.fillRect(bx, H * 0.78 - bh, bw, bh); c.fillStyle = '#ffd98a'; for (let y = H * 0.78 - bh + 8; y < H * 0.75; y += 16) for (let x = bx + 5; x < bx + bw - 6; x += 11) if ((x * 7 + y * 3 | 0) % 5 < 2) c.fillRect(x, y, 5, 7); }
    c.fillStyle = '#eef2f7'; c.fillRect(0, H * 0.78, W, H); const sx = W * (0.1 + k * 0.8), sy = H * 0.76 - Math.abs(Math.sin(k * 30)) * 30; c.fillStyle = '#8a5a3a'; c.beginPath(); c.ellipse(sx, sy, 14, 9, 0, 0, 7); c.fill(); c.beginPath(); c.ellipse(sx - 14, sy - 10, 8, 16, -0.6, 0, 7); c.fill(); c.beginPath(); c.arc(sx + 12, sy - 6, 6, 0, 7); c.fill();
  } else if (sc === 2) { // sledding down a hill
    c.fillStyle = '#9fc3e8'; c.fillRect(0, 0, W, H); c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(0, H * 0.3); c.quadraticCurveTo(W * 0.5, H * 0.5, W, H * 0.9); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    const x = W * k, y = H * 0.3 + (H * 0.6) * (k * k * 0.6 + k * 0.4) - 18; c.fillStyle = '#bb2222'; c.fillRect(x - 22, y + 10, 44, 6); c.fillStyle = '#00274c'; c.fillRect(x - 8, y - 18, 18, 28); c.fillStyle = '#ffcb05'; c.beginPath(); c.arc(x + 1, y - 24, 9, 0, 7); c.fill(); c.fillStyle = '#e0ac86'; c.beginPath(); c.arc(x + 1, y - 20, 7, 0, 3.2); c.fill();
  } else { // the end: block M sunrise
    c.fillStyle = '#00274c'; c.fillRect(0, 0, W, H); c.fillStyle = '#ffcb05'; c.textAlign = 'center'; c.font = '900 120px Arial Black, Impact, sans-serif'; c.fillText('M', W / 2, H / 2 + 30); c.font = 'italic 26px Georgia, serif'; c.fillStyle = '#e8e4dc'; c.fillText(k < 0.5 ? 'The End' : 'Go Blue', W / 2, H - 30);
  }
  if (sc === 1 || sc === 2) { c.fillStyle = 'rgba(255,255,255,.85)'; for (let i = 0; i < 70; i++) { const x = (i * 97.3 + Math.sin(t + i) * 12) % W, y = (i * 53.1 + t * 40 * (0.6 + (i % 5) * 0.1)) % H; c.fillRect(x, y, 2, 2); } }
  c.fillStyle = 'rgba(255,255,255,.05)'; for (let i = 0; i < 40; i++) c.fillRect(Math.random() * W, Math.random() * H, 1, 1 + Math.random() * 3); // film grain
}
function buildStateTheatreInside() {
  const a = Object.entries(BIZ_AT).find(([k]) => /^State Theatre$/.test(k)); if (!a) return; const at = a[1];
  const W = 20, L = 26, H = 8;
  const wt = canvasTex(128, 128, (c, w, h) => { c.fillStyle = '#4a1418'; c.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 16) { c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(x, 0, 4, h); } c.fillStyle = '#c9a227'; c.fillRect(0, h - 6, w, 3); }, true); wt.repeat.set(6, 1);
  const r = roomShell('State Theatre', 3400, -3200, W, L, H, wt, 0x2a0f12, 0x120a0a);
  r.name = 'the State Theatre'; r.at = at; r.hemi = 0.18; r.amb = 0; r.spawn = [W / 2 - 2, L / 2 - 2, Math.PI * 1.15]; r.hello = 'The lights are down. Tonight: A Wolverine Winter.'; r.bye = 'Back out under the marquee on State Street.';
  const g = r.grp, lam = c => new THREE.MeshLambertMaterial({ color: c });
  // the screen with the film on it, curtains either side
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256; const ctx = cv.getContext('2d'); const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(14, 6.4), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })); scr.position.set(0, 4.3, -L / 2 + 0.1); g.add(scr);
  const frame = new THREE.Mesh(new THREE.PlaneGeometry(15, 7.2), lam(0x0a0a0a)); frame.position.set(0, 4.3, -L / 2 + 0.06); g.add(frame);
  for (const s of [-1, 1]) { const cu = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 7.6), new THREE.MeshLambertMaterial({ map: canvasTex(64, 128, (c, w, h) => { c.fillStyle = '#8a1018'; c.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 8) { c.fillStyle = 'rgba(0,0,0,.3)'; c.fillRect(x, 0, 3, h); } }) })); cu.position.set(s * 8.4, 3.9, -L / 2 + 0.15); g.add(cu); }
  const stage = new THREE.Mesh(new THREE.BoxGeometry(W, 0.6, 2.2), lam(0x1a0c0c)); stage.position.set(0, 0.3, -L / 2 + 1.1); g.add(stage); boxSolid(r, -W / 2, -L / 2, W / 2, -L / 2 + 2.2, 0.6);
  // raked rows of red seats with an aisle on the right; people watching
  const seatM = lam(0x9a1620), riser = lam(0x2a0f12); let n = 0;
  for (let row = 0; row < 9; row++) { const z = -L / 2 + 6 + row * 1.6, y = row * 0.32;
    if (y > 0) { const st = new THREE.Mesh(new THREE.BoxGeometry(W - 3, y, 1.6), riser); st.position.set(-1.5, y / 2, z + 0.2); g.add(st); }
    const back = new THREE.Mesh(new THREE.BoxGeometry(W - 4.2, 0.9, 0.12), seatM); back.position.set(-1.8, y + 0.45, z + 0.65); g.add(back);
    const cush = new THREE.Mesh(new THREE.BoxGeometry(W - 4.2, 0.12, 0.5), seatM); cush.position.set(-1.8, y + 0.45, z + 0.35); g.add(cush);
    boxSolid(r, -W / 2, z - 0.6, W / 2 - 3, z + 0.8, y + 0.3);
    for (let s = 0; s < 14; s++) { if (hash(row * 31 + s) > 0.55) continue; const p = makePerson(randomLook(1300 + n++)); p.position.set(-W / 2 + 1.3 + s * 1.18, y - 0.35, z + 0.4); p.rotation.y = Math.PI; g.add(p); r.people.push({ mesh: p, mode: 'walk', ph: 0, still: true }); }
  }
  // sconces and an exit sign
  for (const z of [-6, 0, 6]) for (const s of [-1, 1]) { const sc = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), glowMat(0x6a4020)); sc.position.set(s * (W / 2 - 0.1), 4, z); g.add(sc); }
  const ex = textPanel(1, 0.3, 'EXIT', '#200', '#ff3030'); ex.position.set(W / 2 - 2, 3, L / 2 - 0.06); ex.rotation.y = Math.PI; g.add(ex);
  const glow = new THREE.PointLight(0x9fb8ff, 14, 30, 1.4); glow.position.set(0, 4, -L / 2 + 5); g.add(glow);
  let acc = 0;
  r.tick = (dt, t) => { acc += dt; if (acc > 1 / 20) { acc = 0; filmFrame(ctx, 512, 256, t); tex.needsUpdate = true; const T = t % 48, sc = Math.floor(T / 12); glow.color.setHex([0xffd060, 0x6f86c8, 0xcfe4ff, 0x3a5aa0][sc]); } };
  interactables.push({ x: r.x + W / 2 - 2, z: r.z + L / 2 - 1.2, r: 2.2, label: 'Leave the theater', act: exitRoom });
  interactables.push({ x: r.x + W / 2 - 1.5, z: r.z + 1, r: 2.6, label: 'Take a seat and watch', act: () => { me.pos.set(r.x + 1.2, 0.96 + 0.3, r.z - L / 2 + 6 + 3 * 1.6 + 0.4); me.vy = 0; me.heading = Math.PI; cam.yaw = 0; cam.pitch = 0.05; cam.dist = 2.4; cam.snap = true; r.wasFp = me.fp; me.fp = true; r.seated = true; toast('You squeeze into a seat in row D. Shh! (V to switch view)', 3); } });
  interactables.push({ x: r.x + W / 2 - 1.5, z: r.z + L / 2 - 4, r: 2.2, label: 'Buy popcorn ($6)', act: () => { if (cash < 6) return toast('Not enough cash for popcorn.', 3); setCash(cash - 6); toast('A big buttery popcorn. Perfect.', 3); } });
  interactables.push({ x: at.px + at.nx * 1.8, z: at.pz + at.nz * 1.8, r: 2.6, label: 'Go into the State Theatre (movie playing)', act: () => enterRoom(r) });
}

// ---------------------------------------------------------------------
// Missions
// ---------------------------------------------------------------------
const MISSIONS = [
  { id: 'game', title: 'The Game', steps: [
    { txt: 'Head to the Big House', at: () => ({ x: ST.x, z: ST.z }), check: () => Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 150, onDone: () => { if (game.final <= 0) toast('Welcome to the Big House! The 4th quarter is under way. F fast-forwards, N skips to the next play.', 6); } },
    { txt: 'Watch Michigan beat Ohio State (F fast-forwards)', at: () => ({ x: ST.x, z: ST.z }), ev: 'final' },
    { txt: 'Rush the field!', at: () => ({ x: ST.x, z: ST.z }), check: () => rush.joined },
  ], reward: 'You watched Michigan beat Ohio State 30-24 and rushed the field. Go Blue!' },
  { id: 'deef', title: 'Deef’s cookies', steps: [
    { txt: 'Find Deef on the Diag and get a cookie', at: () => deef && { x: deef.x, z: deef.z }, ev: 'cookie' },
  ], reward: 'Deef’s cookies are legendary. Come back for more any time.' },
  { id: 'trad', title: 'Campus traditions', steps: [
    { txt: 'Spin the Cube in Regents Plaza', at: () => landmarks['The Cube'], ev: 'cube' },
    { txt: 'Paint the Rock', at: () => landmarks['The Rock'], ev: 'rock' },
  ], reward: 'You spun the Cube and painted the Rock. You are officially a Wolverine.' },
  { id: 'eat', title: 'Eat like a local', steps: [
    { txt: 'Visit 3 real businesses on State St, South U or Main St (walk up to a sign)', n: 3, at: () => ({ x: -205, z: -235 }), ev: 'shop' },
  ], reward: 'You know your way around Ann Arbor now. Zingerman\u2019s next?' },
  { id: 'deliver', title: 'Late-night delivery', steps: [
    { txt: 'Start a delivery at Pizza House and get it to a dorm', at: () => landmarks['Pizza House'], ev: 'delivery' },
  ], reward: 'Tips earned. Spend them at Rick’s or Charley’s.' },
  { id: 'study', title: 'Midterm season', steps: [
    { txt: 'Study in the Hatcher Reading Room', at: () => FRONTS['Hatcher Graduate Library'] && { x: FRONTS['Hatcher Graduate Library'].px + FRONTS['Hatcher Graduate Library'].nx * 5, z: FRONTS['Hatcher Graduate Library'].pz + FRONTS['Hatcher Graduate Library'].nz * 5 }, ev: 'study' },
    { txt: "Reward yourself with a Reuben at Zingerman's Deli", at: () => landmarks["Zingerman's Deli"], ev: 'reuben' },
  ], reward: 'Studied hard, ate well. That is the Michigan way.' },
  { id: 'cheap', title: 'Cheap eats tour', steps: [
    { txt: 'Grab food inside the Michigan Union', at: () => FRONTS['Michigan Union'] && { x: FRONTS['Michigan Union'].px + FRONTS['Michigan Union'].nx * 5, z: FRONTS['Michigan Union'].pz + FRONTS['Michigan Union'].nz * 5 }, ev: 'union' },
    { txt: 'Order a quad at Blimpy Burger', at: () => landmarks['Blimpy Burger'], ev: 'blimpy' },
  ], reward: 'Union food and a Blimpy quad. You know where the real food is.' },
  { id: 'weekend', title: 'Saturday in Ann Arbor', steps: [
    { txt: 'Make 6 of 10 free throws at Crisler Center', at: () => landmarks['Crisler Center'], ev: 'hoops' },
    { txt: 'Dance at the Frat Party on Greek Row', at: () => landmarks['Greek Row party'], ev: 'party' },
    { txt: 'Type a note on the typewriter at Literati', at: () => landmarks['Literati Bookstore'], ev: 'typewriter' },
  ], reward: 'Hoops, a party and a bookstore. A perfect Ann Arbor Saturday.' },
  { id: 'culture', title: 'Culture night', steps: [
    { txt: 'Look at the art in the Museum of Art (UMMA) on State St', at: () => FRONTS['University of Michigan Museum of Art'] && { x: FRONTS['University of Michigan Museum of Art'].px + FRONTS['University of Michigan Museum of Art'].nx * 5, z: FRONTS['University of Michigan Museum of Art'].pz + FRONTS['University of Michigan Museum of Art'].nz * 5 }, ev: 'museum' },
    { txt: 'Take a seat for the concert at Hill Auditorium', at: () => landmarks['Hill Auditorium (inside)'] || landmarks['Hill Auditorium'], ev: 'concert' },
    { txt: 'Late-night food at Pizza House (try the chipati)', at: () => landmarks['Pizza House'], ev: 'pizza' },
  ], reward: 'Art, a symphony, and a chipati at 1 AM. Very Ann Arbor.' },
  { id: 'meet', title: 'Make some friends', steps: [
    { txt: 'Talk to 3 students around campus', n: 3, ev: 'talk' },
  ], reward: 'Three new friends. Your group chat is about to get busy.' },
  { id: 'dash', title: 'Campus Dash', steps: [
    { txt: 'Step on the M on the Diag and finish the Campus Dash', at: () => ({ x: -1, z: 6.2 }), ev: 'dash' },
  ], reward: 'You ran across campus. Your 8 AM is still early, though.' },
  { id: 'squirrel', title: 'Life on the Diag', steps: [
    { txt: 'Feed the Diag squirrels (E by the lawn east of the M)', at: () => ({ x: 14, z: 22 }), ev: 'squirrel' },
    { txt: 'Catch the campus tour on the Diag and listen in', at: () => TOUR.on && { x: TOUR.guide.position.x, z: TOUR.guide.position.z }, ev: 'tour' },
  ], reward: 'The Diag squirrels are the most fearless on earth. Now you know why.' },
  { id: 'winter', title: 'Winter in Ann Arbor', steps: [
    { txt: 'Hit 5 students with snowballs (T) on the Diag', at: () => ({ x: -1, z: 16 }), ev: 'snowhit', n: 5 },
    { txt: 'Skate at Yost Ice Arena', at: () => (landmarks['Yost Ice Arena']) || { x: -233, z: 1016 }, ev: 'yost' },
    { txt: 'Hear the Burton Tower carillon', at: () => landmarks['Burton Memorial Tower'], ev: 'carillon' },
    { txt: 'Tray-sled down the Arb hill', at: () => landmarks['Arb sledding hill'], ev: 'sled' },
  ], reward: 'Snowballs, skating and bells. Peak Michigan winter.' },
  { id: 'hero', title: 'Campus web-slinger', steps: [
    { txt: 'Swing from a rooftop with your web (hold R)', at: () => ({ x: 330, z: 175 }), ev: 'web' },
    { txt: 'Ride the Blue Bus to North Campus', at: () => landmarks['Blue Bus · Central Campus'], ev: 'bus' },
    { txt: 'Ace Fishbowl trivia (3 or more right) at Angell Hall', at: () => ({ x: -190, z: 40 }), ev: 'trivia' },
  ], reward: 'Web-slinger, bus rider, trivia whiz. Ann Arbor’s friendly neighborhood Wolverine.' },
  { id: 'ric68', title: 'Beat Ric’s 68', steps: [
    { txt: 'Play 18 at the U-M Golf Course and shoot 67 or better', at: () => landmarks['U-M Golf Course'], ev: 'ric_beat' },
  ], reward: 'Ric has to buy at Rick’s. He says he will. He won’t.' },
];
const mState = Object.assign({ done: [], cur: 0, step: 0, n: 0 }, store.get('mq.missions', {}));
function mSave() { store.set('mq.missions', mState); }
function curMission() { return MISSIONS.find((m, i) => i >= mState.cur && !mState.done.includes(m.id)) || MISSIONS.find(m => !mState.done.includes(m.id)); }
function missionStepDone() {
  const m = curMission(); if (!m) return; const st = m.steps[mState.step]; if (st.onDone) st.onDone();
  mState.step++; mState.n = 0;
  if (mState.step >= m.steps.length) {
    mState.done.push(m.id); mState.step = 0; mState.cur = MISSIONS.indexOf(m) + 1;
    track('mission_completed', { mission: m.id, title: m.title }); { const nm = curMission(); if (nm) track('mission_started', { mission: nm.id, title: nm.title }); }
    toast('★ Mission complete: ' + m.title + '. ' + m.reward, 7); achieved.add('Mission: ' + m.title); store.set('mq.ach', [...achieved]);
  }
  mSave(); drawMission();
}
function missionEvent(ev) { markDid(ev);
  const m = curMission(); if (!m) return; const st = m.steps[mState.step];
  if (st.ev !== ev) return; mState.n++; if (mState.n >= (st.n || 1)) missionStepDone(); else { mSave(); drawMission(); }
}
function missionTarget() { const m = curMission(); if (!m) return null; const st = m.steps[mState.step]; return st.at ? st.at() : null; }
function updateMission() { const m = curMission(); if (!m) return; const st = m.steps[mState.step]; if (st.check && st.check()) missionStepDone(); else drawMission(); }
function drawMission() {
  const el = $('#mission'); if (!el) return; const m = curMission();
  if (!m) { el.innerHTML = '<b>All missions done</b><span>More coming soon. Go Blue!</span>'; return; }
  const st = m.steps[mState.step]; const t = missionTarget(); const d = t ? Math.round(Math.hypot(t.x - me.pos.x, t.z - me.pos.z)) : 0;
  el.innerHTML = `<i>Mission ${MISSIONS.indexOf(m) + 1}/${MISSIONS.length} · ${m.title}</i><b>${st.txt}${st.n ? ` (${mState.n}/${st.n})` : ''}</b>${t && d > 25 ? `<span>${d} m away · gold star on your map</span>` : ''}`;
}
function skipMission() { const m = curMission(); if (!m) return; mState.cur = (MISSIONS.indexOf(m) + 1) % MISSIONS.length; mState.step = 0; mState.n = 0; mSave(); drawMission(); toast('Next mission: ' + curMission().title); }
function drawStar(g, x, y, r) { g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } g.closePath(); g.fillStyle = '#ffcb05'; g.strokeStyle = '#00274c'; g.lineWidth = 2; g.fill(); g.stroke(); }

// ---------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------
const DEFAULT_LOOK = { name: '', build: 'classic', skin: 0xe0ac86, hairStyle: 'short', hair: 0x3b2a20, coat: NAVY, pants: 0x3c5a80, hat: 'maize', scarf: true };
let look = Object.assign({}, DEFAULT_LOOK, store.get('mq.look', {}));
const me = { pos: new THREE.Vector3(-1, 0, 22), vy: 0, heading: Math.PI, grounded: true, onBike: false, climbing: false, mesh: null, bike: makeBike(), bikeOut: false, speed: 0, fp: false };
scene.add(me.bike); me.bike.visible = false;
let nameTag = null;
function rebuildMe() {
  if (me.mesh) scene.remove(me.mesh);
  me.mesh = makePerson(look); scene.add(me.mesh);
  if (nameTag) { scene.remove(nameTag); nameTag = null; }
  if (look.name) { nameTag = nameSprite(look.name); nameTag.scale.set(3, 0.75, 1); scene.add(nameTag); }
}
const cam = { yaw: 0, pitch: 0.32, dist: 7, drag: false };
const keys = new Set();
const input = { x: 0, z: 0, run: false, jump: false, touchRun: false };
function groundAt(x, z, y) {
  let g = stadiumH(x, z);
  for (const id of near(x, z)) { const s = solids[id], b = s.bb; if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue; if (s.top <= y + 0.55 && s.top > g && pip(s.f, x, z)) g = s.top; }
  return g;
}
function collide(p, y, r) {
  let hit = null;
  for (let it = 0; it < 2; it++) for (const id of near(p.x, p.z, 1)) {
    const s = solids[id], b = s.bb;
    if (y >= s.top - 0.05 || y + 1.7 <= s.mh || (s.step && s.top - y <= 0.5)) continue;
    if (p.x < b[0] - r || p.x > b[2] + r || p.z < b[1] - r || p.z > b[3] + r) continue;
    const f = s.f, n = f.length / 2; const ins = pip(f, p.x, p.z);
    let best = 1e9, bx = 0, bz = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = f[2 * i], az = f[2 * i + 1], ex = f[2 * j] - ax, ez = f[2 * j + 1] - az;
      const L2 = ex * ex + ez * ez || 1; const t = clamp(((p.x - ax) * ex + (p.z - az) * ez) / L2, 0, 1);
      const cx = ax + ex * t, cz = az + ez * t, d = Math.hypot(p.x - cx, p.z - cz);
      if (d < best) { best = d; bx = cx; bz = cz; }
    }
    if (ins) { // push out through the nearest edge
      const dx = bx - p.x, dz = bz - p.z, L = Math.hypot(dx, dz) || 1; p.x = bx + dx / L * r; p.z = bz + dz / L * r; hit = s;
    } else if (best < r) { const dx = p.x - bx, dz = p.z - bz, L = best || 1; p.x = bx + dx / L * r; p.z = bz + dz / L * r; hit = s; }
  }
  return hit;
}
const achieved = new Set(store.get('mq.ach', []));
// ---- Web-slinging: hold R (or the Web button) to shoot a line to the nearest rooftop ahead and swing; let go to fly
const WEB = { on: false, air: false, a: new THREE.Vector3(), L: 0, vel: new THREE.Vector3(), line: null, used: false };
function webFire() { setTimeout(() => WEB.on && missionEvent('web'), 600);
  if (me.onBike || curRoom() || state !== 'play') return;
  const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw); let best = null;
  for (let d = 10; d <= 62 && !best; d += 2.5) for (const side of [0, -5, 5, -10, 10]) {
    const x = me.pos.x + fx * d - fz * side, z = me.pos.z + fz * d + fx * side;
    for (const id of near(x, z)) { const s = solids[id]; if (s.top > me.pos.y + 4 && s.top < 160 && s.kind !== 9 && pip(s.f, x, z) && !pip(s.f, me.pos.x, me.pos.z)) { best = [x, Math.min(s.top, me.pos.y + 45), z]; break; } }
    if (best) break;
  }
  if (!best) { toast('Nothing tall enough to swing from here. Try near buildings or trees downtown.', 2.5); return; }
  WEB.a.set(best[0], best[1], best[2]); WEB.L = me.pos.distanceTo(WEB.a) * 0.9; WEB.on = true;
  if (!WEB.air) { WEB.vel.set(Math.sin(me.heading) * me.speed, Math.max(me.vy, 2), Math.cos(me.heading) * me.speed); WEB.air = true; }
  { const hx = WEB.a.x - me.pos.x, hz = WEB.a.z - me.pos.z, hl = Math.hypot(hx, hz) || 1; WEB.vel.x += hx / hl * 9; WEB.vel.z += hz / hl * 9; WEB.vel.y += 5; } // the pull of the line
  me.grounded = false;
  if (!WEB.line) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3)); WEB.line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xf4f6ff })); WEB.line.frustumCulled = false; scene.add(WEB.line); }
  WEB.line.visible = true;
  if (!WEB.used) { WEB.used = true; act('web_swing'); achieved.add('Web-slinger'); store.set('mq.ach', [...achieved]); toast('Thwip! Hold R to swing, Space to reel in, let go to fly. Steer with WASD.', 5); }
}
function webRelease() { if (!WEB.on) return; WEB.on = false; WEB.vel.y += 3.5; if (WEB.line) WEB.line.visible = false; }
const _wd = new THREE.Vector3();
function webUpdate(dt, mx, mz, mag, jump) { // returns true while web physics owns the player
  if (!WEB.air) return false;
  if (me.onBike || curRoom()) { WEB.air = false; webRelease(); return false; }
  const v = WEB.vel; v.y -= 22 * dt;
  if (mag > 0.05) { v.x += mx / mag * 10 * dt; v.z += mz / mag * 10 * dt; }
  me.pos.addScaledVector(v, dt);
  if (WEB.on) {
    if (jump) WEB.L = Math.max(4, WEB.L - 10 * dt);
    _wd.subVectors(me.pos, WEB.a); const L = _wd.length();
    if (L > WEB.L) { _wd.multiplyScalar(1 / L); me.pos.copy(WEB.a).addScaledVector(_wd, WEB.L); const vr = v.dot(_wd); if (vr > 0) v.addScaledVector(_wd, -vr); }
    const hs = Math.hypot(v.x, v.z); if (hs > 0.5 && hs < 28) { v.x *= 1 + 0.35 * dt; v.z *= 1 + 0.35 * dt; }
  } else { v.x *= Math.exp(-dt * 0.2); v.z *= Math.exp(-dt * 0.2); }
  const sp = v.length(); if (sp > 42) v.multiplyScalar(42 / sp);
  me.pos.x = clamp(me.pos.x, WB.x0, WB.x1); me.pos.z = clamp(me.pos.z, WB.z0, WB.z1);
  if (collide(me.pos, me.pos.y, 0.4)) { v.x *= 0.85; v.z *= 0.85; if (WEB.on) { v.y = Math.max(v.y, 9); WEB.L = Math.max(3, WEB.L - 9 * dt); } } // hit a wall on the line: run up it toward the anchor
  if (WEB.on && me.pos.y > WEB.a.y - 1.2) { webRelease(); v.y = Math.max(v.y, 4); const hx = WEB.a.x - me.pos.x, hz = WEB.a.z - me.pos.z, hl = Math.hypot(hx, hz) || 1; v.x += hx / hl * 3; v.z += hz / hl * 3; } // pop up onto the roof
  const g = groundAt(me.pos.x, me.pos.z, me.pos.y);
  if (me.pos.y <= g) { me.pos.y = g; if (WEB.on) v.y = Math.max(0, v.y); else { WEB.air = false; me.vy = 0; me.grounded = true; me.speed = Math.min(7.8, Math.hypot(v.x, v.z)); return false; } }
  if (Math.hypot(v.x, v.z) > 0.5) { const want = Math.atan2(v.x, v.z); let d = want - me.heading; d = Math.atan2(Math.sin(d), Math.cos(d)); me.heading += d * Math.min(1, dt * 8); }
  me.speed = Math.hypot(v.x, v.z); me.vy = v.y; me.grounded = false;
  if (WEB.on && WEB.line) { const a = WEB.line.geometry.attributes.position; a.setXYZ(0, me.pos.x + Math.sin(me.heading + 0.5) * 0.25, me.pos.y + 1.75, me.pos.z + Math.cos(me.heading + 0.5) * 0.25); a.setXYZ(1, WEB.a.x, WEB.a.y, WEB.a.z); a.needsUpdate = true; }
  return true;
}
function updatePlayer(dt) {
  // input direction relative to camera
  let ix = input.x, iz = input.z;
  if (keys.has('KeyW') || keys.has('ArrowUp')) iz -= 1; if (keys.has('KeyS') || keys.has('ArrowDown')) iz += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1; if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
  const il = Math.hypot(ix, iz); if (il > 1) { ix /= il; iz /= il; }
  if (SHOOT.on || GOLF.lock) { ix = 0; iz = 0; }
  const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw), rx = -fz, rz = fx;
  let mx = rx * ix - fx * iz, mz = rz * ix - fz * iz; let mag = Math.hypot(mx, mz);
  if (BUZZ.lvl > 0.3 && mag > 0.01 && !me.onBike) { const a = (Math.sin(performance.now() / 650) + Math.sin(performance.now() / 1700) * 0.6) * 0.1 * BUZZ.lvl, c = Math.cos(a), sn = Math.sin(a); const nx = mx * c - mz * sn; mz = mx * sn + mz * c; mx = nx; }
  const run = keys.has('ShiftLeft') || keys.has('ShiftRight') || input.touchRun;
  const jump = (keys.has('Space') || input.jump) && !SHOOT.on && !GOLF.lock;
  const prev = me.pos.clone();
  let mode = 'walk';
  if (me.onBike) {
    // bike: W/S (or stick up/down) = pedal/brake, A/D (stick left/right) = steer
    let thr = -input.z, steer = -input.x;
    if (keys.has('KeyW') || keys.has('ArrowUp')) thr += 1; if (keys.has('KeyS') || keys.has('ArrowDown')) thr -= 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) steer += 1; if (keys.has('KeyD') || keys.has('ArrowRight')) steer -= 1;
    thr = clamp(thr, -1, 1); steer = clamp(steer, -1, 1);
    const vmax = run ? 15 : 10.5;
    if (thr > 0.05) me.speed = Math.min(vmax, me.speed + (me.speed > vmax ? -4 : 5.5) * thr * dt);
    else if (thr < -0.05) me.speed = me.speed > 0 ? Math.max(0, me.speed + 14 * thr * dt) : Math.max(-2.5, me.speed + 3 * thr * dt);
    else me.speed *= Math.exp(-dt * 0.45);
    if (me.speed > vmax) me.speed = lerp(me.speed, vmax, 1 - Math.exp(-dt * 2));
    const grip = clamp(Math.abs(me.speed) / 3, 0.35, 1) / (1 + Math.abs(me.speed) * 0.04);
    me.steerV = lerp(me.steerV || 0, steer, 1 - Math.exp(-dt * 8));
    me.heading += me.steerV * 2.3 * grip * dt * Math.sign(me.speed || 1);
    me.lean = lerp(me.lean || 0, -me.steerV * Math.min(1, Math.abs(me.speed) / 7) * 0.32, 1 - Math.exp(-dt * 6));
    me.pos.x += Math.sin(me.heading) * me.speed * dt; me.pos.z += Math.cos(me.heading) * me.speed * dt;
    mode = 'bike';
  } else if (SLED.on && sledUpdate(dt, (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - input.x)) {
    mode = 'sled';
  } else if (webUpdate(dt, mx, mz, mag, jump)) {
    mode = WEB.on ? 'climb' : 'air';
  } else {
    const sp = run ? 7.8 : 4.3; me.speed = mag * sp;
    const rmI = curRoom(); if (rmI && rmI.ice) { // skating: momentum and a long glide
      me.iv = me.iv || new THREE.Vector2(); if (mag > 0.05) { me.iv.x += mx / mag * 7 * dt; me.iv.y += mz / mag * 7 * dt; } me.iv.multiplyScalar(Math.exp(-dt * 0.35)); const ivl = me.iv.length(); if (ivl > (run ? 11 : 7.5)) me.iv.multiplyScalar((run ? 11 : 7.5) / ivl);
      me.pos.x += me.iv.x * dt; me.pos.z += me.iv.y * dt; me.speed = Math.min(ivl, 6); if (ivl > 0.3) { const want = Math.atan2(me.iv.x, me.iv.y); let d = want - me.heading; d = Math.atan2(Math.sin(d), Math.cos(d)); me.heading += d * Math.min(1, dt * 6); } mag = 0;
    }
    if (mag > 0.05) { me.pos.x += mx / mag * me.speed * dt; me.pos.z += mz / mag * me.speed * dt; const want = Math.atan2(mx, mz); let d = want - me.heading; d = Math.atan2(Math.sin(d), Math.cos(d)); me.heading += d * Math.min(1, dt * 12); }
  }
  const webbing = WEB.air;
  const CR = curRoom();
  if (!CR) { me.pos.x = clamp(me.pos.x, WB.x0, WB.x1); me.pos.z = clamp(me.pos.z, WB.z0, WB.z1); }
  else { me.pos.x = clamp(me.pos.x, CR.x - CR.hw + 0.4, CR.x + CR.hw - 0.4); me.pos.z = clamp(me.pos.z, CR.z - CR.hl + 0.4, CR.z + CR.hl - 0.4); { const cap = Math.min(groundAt(me.pos.x, me.pos.z, me.pos.y) + CR.jump, (CR.H || 4) - 1.9); if (me.pos.y > cap) { me.pos.y = cap; if (me.vy > 0) me.vy = 0; } } }
  const hit = webbing ? null : collide(me.pos, me.pos.y, me.onBike ? 0.5 : 0.33);
  if (me.onBike && hit && dt > 0) { const mv = Math.hypot(me.pos.x - prev.x, me.pos.z - prev.z) / dt; me.speed = Math.sign(me.speed) * Math.min(Math.abs(me.speed), mv + 0.5); }
  // climbing: hold jump against a wall
  if (webbing) { /* web physics already moved us */ }
  else if (!me.onBike && hit && jump && mag > 0.1 && hit.top > me.pos.y + 0.6) {
    me.climbing = true; me.vy = 0; me.pos.y += 3.4 * dt; mode = 'climb';
    if (me.pos.y > hit.top - 0.1) { me.pos.y = hit.top + 0.05; me.pos.x += mx / mag * 0.7; me.pos.z += mz / mag * 0.7; }
  } else {
    me.climbing = false;
    const g = groundAt(me.pos.x, me.pos.z, me.pos.y);
    if (me.grounded && jump && !me.onBike && !me.jumpHeld) { me.vy = 7.6; me.grounded = false; }
    me.vy -= 22 * dt; me.pos.y += me.vy * dt;
    if (me.pos.y <= g) { if (me.vy < -16) toast('Ouch. Watch that step.'); me.pos.y = g; me.vy = 0; me.grounded = true; }
    else if (me.grounded && me.pos.y - g < 0.45 && me.vy <= 0) { me.pos.y = g; me.vy = 0; } // stick to stairs going down
    else me.grounded = me.pos.y - g < 0.02;
    if (!me.grounded) mode = me.onBike ? 'bike' : 'air';
  }
  me.jumpHeld = jump;
  if (mode === 'climb') me.climbHint = true;
  // achievements for tall things
  for (const id of near(me.pos.x, me.pos.z)) { const s = solids[id]; if (s.ach && me.grounded && Math.abs(me.pos.y - s.top) < 0.3 && s.top > 60 - (s.name === 'Lurie Tower' ? 12 : 0) && !achieved.has(s.name)) { achieved.add(s.name); store.set('mq.ach', [...achieved]); toast(s.ach, 6); } }
  // visuals
  const vy = me.pos.y + 0.13;
  me.mesh.position.set(me.pos.x, vy, me.pos.z); me.mesh.rotation.y = me.heading;
  if (me.emoteT > 0) { me.emoteT -= dt; if (mode === 'walk' && me.speed < 0.5) mode = me.emote; else me.emoteT = 0; }
  if (me.danceT > 0) { me.danceT -= dt; if (Math.abs(me.speed) < 0.5) mode = 'celebrate'; }
  if (GOLF.on && GOLF.pose != null) { mode = GOLF.club === PUTTER ? 'putt' : 'golf'; }
  animatePerson(me.mesh, me.speed, dt, mode, GOLF.on && GOLF.pose != null ? GOLF.pose : undefined);
  golfClub();
  me.mesh.userData.shadow.position.y = (groundAt(me.pos.x, me.pos.z, me.pos.y) - me.pos.y) + 0.03;
  if (me.onBike) {
    me.bike.position.set(me.pos.x, vy, me.pos.z); me.bike.rotation.set(0, me.heading, me.lean);
    me.bike.userData.wheels.forEach(w => w.rotation.x -= me.speed * dt / 0.34);
    me.mesh.rotation.set(0, me.heading, me.lean);
    me.mesh.position.set(me.pos.x - Math.sin(me.heading) * 0.12, vy + 0.02, me.pos.z - Math.cos(me.heading) * 0.12);
    me.mesh.userData.body.position.y = 0;
  } else me.mesh.rotation.set(0, me.heading, 0);
  if (nameTag) { nameTag.position.set(me.pos.x, vy + 2.35, me.pos.z); nameTag.visible = !me.fp; }
  me.mesh.visible = !me.fp && !GOLF.hideMe;
}
function toggleBike() { if (!me.onBike) act('bike');
  if (me.onBike) { me.onBike = false; me.speed = 0; me.lean = 0; me.bike.position.x += Math.cos(me.heading) * 0.9; me.bike.position.z -= Math.sin(me.heading) * 0.9; return; }
  if (me.bikeOut && me.bike.position.distanceTo(me.pos) < 3) { me.onBike = true; me.pos.x = me.bike.position.x; me.pos.z = me.bike.position.z; me.heading = me.bike.rotation.y; return; }
}
function callBike() {
  if (me.onBike) return;
  me.bikeOut = true; me.bike.visible = true;
  me.bike.position.set(me.pos.x + Math.cos(me.heading) * 1.2, me.pos.y + 0.13, me.pos.z - Math.sin(me.heading) * 1.2); me.bike.rotation.y = me.heading;
  toast('Your bike is here. Press E (or Bike) to hop on.');
}

// ---------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------
const BUZZ = { lvl: 0, n: 0, said: 0 };
function drink(msg) {
  if (BUZZ.lvl >= 4.5) return toast('You’ve been cut off. “Water for you, champ.”', 3.5);
  BUZZ.lvl = Math.min(5, BUZZ.lvl + 1); BUZZ.n++; act('beer'); missionEvent('beer');
  const L = Math.min(5, Math.ceil(BUZZ.lvl - 0.01));
  toast(msg + ' ' + ['', 'Feeling good.', 'You’re buzzed. Everyone is your best friend.', 'The room is starting to tilt…', 'Whoa. The floor is moving. Maybe a water?', 'You are very, very drunk. HAIL TO THE VICTORS!'][L], 4.5);
  if (BUZZ.n === 3) { achieved.add('Three beers deep'); store.set('mq.ach', [...achieved]); }
}
function drinkWater() { if (BUZZ.lvl <= 0.05) return toast('Ice water. Refreshing, but you’re already sober.', 2.5); act('water'); BUZZ.lvl = Math.max(0, BUZZ.lvl - 1.5); toast(BUZZ.lvl > 0.5 ? 'Ice water. The room slows down a little.' : 'Ice water. You feel clear-headed.', 3); }
function buzzUpdate(dt) {
  if (BUZZ.lvl <= 0) return; BUZZ.lvl = Math.max(0, BUZZ.lvl - dt / 50); // about 50 s per beer to wear off
  const t = performance.now() / 1000, k = BUZZ.lvl / 5;
  camera.rotateZ(Math.sin(t * 0.9) * 0.09 * k + Math.sin(t * 2.3) * 0.015 * k); camera.rotateX(Math.sin(t * 0.7 + 1) * 0.035 * k); camera.rotateY(Math.sin(t * 0.5 + 2) * 0.03 * k);
}
function updateCamera(dt) { updateCamera0(dt); buzzUpdate(dt); }
function updateCamera0(dt) {
  const tgt = GOLF.cam ? GOLF.cam.clone().setY(GOLF.cam.y + 0.6) : new THREE.Vector3(me.pos.x, me.pos.y + (me.onBike ? 1.9 : 1.6), me.pos.z);
  if (me.onBike && !cam.drag && Math.abs(me.speed) > 0.8) { let d = (me.heading + Math.PI) - cam.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); cam.yaw += d * Math.min(1, dt * 3.2); }
  if (me.fp) {
    camera.position.copy(tgt); camera.position.y += 0.05;
    camera.lookAt(tgt.x - Math.sin(cam.yaw) * 10 * Math.cos(cam.pitch), tgt.y - Math.sin(cam.pitch) * 10, tgt.z - Math.cos(cam.yaw) * 10 * Math.cos(cam.pitch));
    return;
  }
  let d = cam.dist;
  const dir = new THREE.Vector3(Math.sin(cam.yaw) * Math.cos(cam.pitch), Math.sin(cam.pitch), Math.cos(cam.yaw) * Math.cos(cam.pitch));
  for (let k = 0; k < 10; k++) { const p = tgt.clone().addScaledVector(dir, d); if (!insideSolid(p.x, p.z, p.y)) break; d *= 0.75; }
  const p = tgt.clone().addScaledVector(dir, d);
  const gy = groundAt(p.x, p.z, p.y) + 0.4; if (p.y < gy) p.y = gy;
  camera.position.lerp(p, cam.snap ? 1 : 1 - Math.exp(-dt * 14)); cam.snap = false;
  const CR = curRoom();
  if (CR) { // keep the camera under the ceiling and inside the walls
    camera.position.x = clamp(camera.position.x, CR.x - CR.hw + 0.4, CR.x + CR.hw - 0.4); camera.position.z = clamp(camera.position.z, CR.z - CR.hl + 0.4, CR.z + CR.hl - 0.4); camera.position.y = clamp(camera.position.y, 0.4, CR.H - 0.3);
  }
  camera.lookAt(tgt);
}

// ---------------------------------------------------------------------
// HUD: location, clock, minimap, toasts, hints
// ---------------------------------------------------------------------
const DISTRICTS = [
  ['Central Campus', 0, -60, 620], ['North Campus', 1900, -1750, 850], ['Athletic Campus', -700, 1150, 520], ['Medical Campus', 820, -700, 380],
  ['Greek Row · Washtenaw & Hill', 720, 380, 330], ['South University', 420, 180, 230], ['Burns Park', 1050, 1150, 520], ['Kerrytown', -720, -660, 300],
  ['Downtown Ann Arbor', -800, -320, 380], ['Nichols Arboretum', 1350, -380, 420], ['Old West Side', -1300, 500, 520], ['Lower Town', 300, -1400, 420], ['Huron River', 1300, -1300, 380],
];
function districtAt(x, z) { let best = null, bs = 1.25; for (const [n, cx, cz, r] of DISTRICTS) { const s = Math.hypot(x - cx, z - cz) / r; if (s < bs) { bs = s; best = n; } } return best || 'Ann Arbor'; }
function placeAt(x, z) {
  if (Math.abs(x - ST.x) < 130 && Math.abs(z - ST.z) < 140 && bowlS(x - ST.x, z - ST.z) < 1.1) return 'Michigan Stadium · The Big House';
  let best = null, bd = 14;
  for (const id of near(x, z, 14)) { const s = solids[id]; if (!s.name) continue; const b = s.bb; const dx = Math.max(b[0] - x, 0, x - b[2]), dz = Math.max(b[1] - z, 0, z - b[3]); const d = Math.hypot(dx, dz); if (d < bd) { bd = d; best = s.name; } }
  if (best) return best;
  for (const a of namedAreas) { if (a.area < 400000 && Math.abs(a.x - x) < 600 && Math.abs(a.z - z) < 600 && pip(a.f, x, z)) return a.name; }
  for (const p of D.P) if (Math.hypot(p[0] - x, p[1] - z) < 12) return NAMES[p[2]];
  return null;
}
let toastT = 0;
function toast(msg, sec = 3.5) { const el = $('#toast'); el.textContent = msg; el.classList.add('on'); toastT = sec; }
function toastIfNear(msg) { if (Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 350) toast(msg); }
const gameStart = Date.now();
function updateClock() {
  const mins = 14 * 60 + 41 + Math.floor((Date.now() - gameStart) / 15000);
  const h = Math.floor(mins / 60) % 24, m = mins % 60; const ap = h >= 12 ? 'PM' : 'AM';
  $('#clock').textContent = `Sat, Nov 28 · ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap} · 24°F · Snow`;
}
let mapImg, MS = 0.6;
function renderMapImage() {
  const W = Math.ceil((WB.x1 - WB.x0) * MS), H = Math.ceil((WB.z1 - WB.z0) * MS);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const X = x => (x - WB.x0) * MS, Z = z => (z - WB.z0) * MS;
  g.fillStyle = '#eef2f6'; g.fillRect(0, 0, W, H);
  const poly = (f, fill) => { g.beginPath(); for (let i = 0; i < f.length; i += 2) i ? g.lineTo(X(f[i]), Z(f[i + 1])) : g.moveTo(X(f[i]), Z(f[i + 1])); g.closePath(); g.fillStyle = fill; g.fill(); };
  const AC = { 1: '#9fc0db', 2: '#cfd3d8', 3: '#d8e6cf', 4: '#c9d8c6', 5: '#dde9d8', 6: '#d7dade', 7: '#e8e4d6' };
  for (const a of D.A) if (AC[a[0]]) poly(a.slice(2), AC[a[0]]);
  if (GD) { poly(GD.courseF, '#c4dcb0'); for (const f of GD.fairwayF) poly(f, '#9ccc7c'); for (const f of GD.teeF) poly(f, '#8cc46c'); for (const f of GD.greenF) poly(f, '#6fbf4a'); for (const f of GD.bunkerF) poly(f, '#eadcb2'); for (const f of GD.waterF) poly(f, '#9fc0db'); }
  const RC = { 1: ['#ffffff', 8], 2: ['#ffffff', 7], 3: ['#ffffff', 6], 4: ['#ffffff', 4.5], 5: ['#f7f8fa', 2.5], 6: ['#c8ccd2', 1], 7: ['#c8ccd2', 2], 8: ['#d4d7db', 0.8], 9: ['#9fc0db', 18], 10: ['#9fc0db', 2.5] };
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const pass of [0, 1]) for (const r of D.R) { const st = RC[r[0]]; if (!st) continue; if (pass === 0 && r[0] > 4) continue; g.beginPath(); for (let i = 1; i < r.length; i += 2) i > 1 ? g.lineTo(X(r[i]), Z(r[i + 1])) : g.moveTo(X(r[i]), Z(r[i + 1])); g.strokeStyle = pass === 0 ? '#b9c0c9' : st[0]; g.lineWidth = (pass === 0 ? st[1] + 1.6 : st[1]) * MS * 1.6; g.stroke(); }
  const BC = ['#b8b0a6', '#c9c2b8', '#b08877', '#a8a39c', '#c27b62', '#b7aea3', '#bdb2a5', '#b4b6b9'];
  for (const b of D.B) poly(b.slice(6), BC[b[2]] || BC[0]);
  // stadium
  g.save(); g.translate(X(ST.x), Z(ST.z));
  const R = ringAtS(1); g.beginPath(); R.forEach((p, i) => i ? g.lineTo(p[0] * MS, p[1] * MS) : g.moveTo(p[0] * MS, p[1] * MS)); g.closePath(); g.fillStyle = '#8d97a3'; g.fill();
  const R0 = ringAtS(S_FIELD); g.beginPath(); R0.forEach((p, i) => i ? g.lineTo(p[0] * MS, p[1] * MS) : g.moveTo(p[0] * MS, p[1] * MS)); g.closePath(); g.fillStyle = '#4f8a4a'; g.fill();
  g.restore();
  mapImg = c;
}
const mini = $('#mini'), mg = mini.getContext('2d'); mini.width = mini.height = 400;
function drawMini() {
  const W = mini.width, s = 1.45; // px per map px
  mg.save(); mg.clearRect(0, 0, W, W); mg.beginPath(); mg.arc(W / 2, W / 2, W / 2, 0, 7); mg.clip();
  mg.fillStyle = '#eef2f6'; mg.fillRect(0, 0, W, W);
  mg.translate(W / 2, W / 2); mg.rotate(cam.yaw); mg.scale(s * 1.4, s * 1.4);
  mg.drawImage(mapImg, -(me.pos.x - WB.x0) * MS, -(me.pos.z - WB.z0) * MS);
  if (marker) { mg.fillStyle = '#e53935'; mg.beginPath(); mg.arc((marker.x - me.pos.x) * MS, (marker.z - me.pos.z) * MS, 5, 0, 7); mg.fill(); }
  { const t = missionTarget(); if (t) { let dx = (t.x - me.pos.x) * MS, dz = (t.z - me.pos.z) * MS; const R = (W / 2 - 18) / (s * 1.4), dd = Math.hypot(dx, dz); if (dd > R) { dx *= R / dd; dz *= R / dd; } drawStar(mg, dx, dz, 9); } }
  if (dash.on && routePts) { mg.strokeStyle = '#ffcb05'; mg.lineWidth = 4 / (s * 1.4); mg.lineJoin = 'round'; mg.beginPath(); for (let i = 0; i < routePts.length; i += 2) { const X = (routePts[i] - me.pos.x) * MS, Y = (routePts[i + 1] - me.pos.z) * MS; i ? mg.lineTo(X, Y) : mg.moveTo(X, Y); } mg.stroke(); mg.strokeStyle = '#00274c'; mg.lineWidth = 1.5 / (s * 1.4); mg.stroke(); }
  if (dash.on) { const c = dash.cps[dash.i]; mg.fillStyle = '#ffcb05'; mg.strokeStyle = '#00274c'; mg.lineWidth = 2; mg.beginPath(); mg.arc((c.x - me.pos.x) * MS, (c.z - me.pos.z) * MS, 6, 0, 7); mg.fill(); mg.stroke(); }
  mg.restore();
  // player arrow (screen-up = camera forward)
  mg.save(); mg.translate(W / 2, W / 2); mg.rotate(cam.yaw - me.heading + Math.PI);
  mg.fillStyle = '#00274c'; mg.strokeStyle = '#ffcb05'; mg.lineWidth = 3; mg.beginPath(); mg.moveTo(0, -13); mg.lineTo(9, 10); mg.lineTo(0, 5); mg.lineTo(-9, 10); mg.closePath(); mg.fill(); mg.stroke(); mg.restore();
  // north tick
  mg.save(); mg.translate(W / 2, W / 2); mg.rotate(cam.yaw); mg.fillStyle = '#00274c'; mg.font = '700 30px Oswald, sans-serif'; mg.textAlign = 'center'; mg.fillText('N', 0, -W / 2 + 34); mg.restore();
}

// ---------------------------------------------------------------------
// Full map overlay
// ---------------------------------------------------------------------
let marker = null;
const mapView = { x: 0, z: 0, s: 0.35, open: false };
const mapc = $('#mapc'), mapg = mapc.getContext('2d');
function insideName() { if (RICKS.inside) return "Rick's American Cafe"; const r = ROOMS.cur; return r ? r.name.replace(/^the /, 'The ').replace(/ \(party\)$/, ' (party)') : null; }
function mapPos() { if (RICKS.inside && RICKS.door) return { x: RICKS.door.x, z: RICKS.door.z }; const r = ROOMS.cur; if (r && r.at) return { x: r.at.px, z: r.at.pz }; return { x: me.pos.x, z: me.pos.z }; }
function travel(x, z, name) { closeMap(); fade(() => { leaveInsideNow(); teleport(x, z); toast(name ? 'Welcome to ' + name : 'You made it.', 3); }); act('map_travel'); }
function leaveInside() { if (RICKS.inside) exitRicks(); else if (ROOMS.cur) exitRoom(); }
function openMap() { act('map');
  if (document.exitPointerLock && locked()) document.exitPointerLock();
  mapView.open = true; $('#map').classList.remove('hide'); { const mp = mapPos(); mapView.x = mp.x; mapView.z = mp.z; } mapView.s = innerWidth < 640 ? 0.4 : 0.65; resizeMap(); drawMap();
}
function closeMap() { mapView.open = false; $('#map').classList.add('hide'); }
function resizeMap() { mapc.width = innerWidth * Math.min(2, devicePixelRatio); mapc.height = innerHeight * Math.min(2, devicePixelRatio); }
const MAP_LABELS = [];
const MAPHITS = [];
function mapTarget(cx, cy) { // what's under the cursor: a name label or pin first, then whatever building or area is there
  for (let i = MAPHITS.length - 1; i >= 0; i--) { const h = MAPHITS[i], X = cx * h.dpr, Y = cy * h.dpr; if (X >= h.r[0] && X <= h.r[2] && Y >= h.r[1] && Y <= h.r[3]) return { n: h.n, x: h.p.x, z: h.p.z }; }
  const x = mapView.x + (cx - innerWidth / 2) / mapView.s, z = mapView.z + (cy - innerHeight / 2) / mapView.s; if (x < WB.x0 || x > WB.x1 || z < WB.z0 || z > WB.z1) return null;
  const nm = placeAt(x, z); if (nm && landmarks[nm]) return { n: nm, x: landmarks[nm].x, z: landmarks[nm].z };
  return { n: nm || districtAt(x, z) || 'here', x, z };
}
function drawMap() {
  const dpr = mapc.width / innerWidth, W = mapc.width, H = mapc.height, g = mapg;
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#e9eef3'; g.fillRect(0, 0, W, H);
  const k = mapView.s * dpr; // screen px per metre
  const sx = x => W / 2 + (x - mapView.x) * k, sz = z => H / 2 + (z - mapView.z) * k;
  g.imageSmoothingEnabled = true;
  g.drawImage(mapImg, sx(WB.x0), sz(WB.z0), (WB.x1 - WB.x0) * k, (WB.z1 - WB.z0) * k);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  // district labels
  g.font = `700 ${Math.round(15 * dpr)}px Oswald, Impact, sans-serif`;
  for (const [n, x, z] of DISTRICTS) { g.fillStyle = 'rgba(0,39,76,.75)'; g.fillText(n.toUpperCase(), sx(x), sz(z)); }
  // landmarks
  g.font = `600 ${Math.round(12 * dpr)}px "Work Sans", sans-serif`;
  { // landmark pins + labels that never overlap: major places first, labels try 4 spots, otherwise hidden until you zoom in
    MAPHITS.length = 0; const boxes = [], TOPL = /^(The Big House|Crisler Center|The Diag|Michigan Union|Hill Auditorium|Yost Ice Arena|Greek Row party|Rick's American Cafe|Nichols Arboretum|U-M Golf Course)$/, ents = Object.entries(landmarks).sort((a, b) => (TOPL.test(a[0]) ? 0 : 1) - (TOPL.test(b[0]) ? 0 : 1) || (a[1].minor ? 1 : 0) - (b[1].minor ? 1 : 0) || (a[1].biz ? 1 : 0) - (b[1].biz ? 1 : 0));
    const hit = r => boxes.some(b => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1]);
    for (const [n, p] of ents) { const x = sx(p.x), y = sz(p.z); if (x < -50 || y < -50 || x > W + 50 || y > H + 50) continue; boxes.push([x - 7 * dpr, y - 7 * dpr, x + 7 * dpr, y + 7 * dpr]); }
    for (const [n, p] of ents) {
      const x = sx(p.x), y = sz(p.z); if (x < -50 || y < -50 || x > W + 50 || y > H + 50) continue;
      g.fillStyle = p.minor ? '#fff' : '#ffcb05'; g.strokeStyle = '#00274c'; g.lineWidth = 2.5 * dpr; g.beginPath(); g.arc(x, y, (p.biz ? 4 : 6.5) * dpr, 0, 7); g.fill(); g.stroke();
      if (p.icon === 'house') { const u = dpr; g.fillStyle = '#ffcb05'; g.beginPath(); g.arc(x, y, 11 * u, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#00274c'; g.beginPath(); g.moveTo(x - 7 * u, y - 0.5 * u); g.lineTo(x, y - 7 * u); g.lineTo(x + 7 * u, y - 0.5 * u); g.lineTo(x + 5 * u, y - 0.5 * u); g.lineTo(x + 5 * u, y + 6 * u); g.lineTo(x - 5 * u, y + 6 * u); g.lineTo(x - 5 * u, y - 0.5 * u); g.closePath(); g.fill(); g.fillStyle = '#ffcb05'; g.fillRect(x - 1.5 * u, y + 2 * u, 3 * u, 4 * u); }
      const lbl = p.label || n, tw = g.measureText(lbl).width + 12 * dpr, th = 20 * dpr;
      const spots = [[x - tw / 2, y - 12 * dpr - th], [x - tw / 2, y + 11 * dpr], [x + 11 * dpr, y - th / 2], [x - 11 * dpr - tw, y - th / 2]];
      MAPHITS.push({ r: [x - 9 * dpr, y - 9 * dpr, x + 9 * dpr, y + 9 * dpr], n, p, dpr });
      for (const [lx, ly] of spots) { const r = [lx, ly, lx + tw, ly + th]; if (hit(r)) continue; boxes.push(r); MAPHITS.push({ r, n, p, dpr });
        g.fillStyle = 'rgba(0,39,76,.88)'; g.beginPath(); g.roundRect ? g.roundRect(lx, ly, tw, th, 4 * dpr) : g.rect(lx, ly, tw, th); g.fill();
        g.fillStyle = p.minor ? '#fff' : '#ffcb05'; g.textBaseline = 'middle'; g.fillText(lbl, lx + tw / 2, ly + th / 2 + 1 * dpr); g.textBaseline = 'middle'; break; }
    }
  }
  if (mapView.s > 0.8) { g.font = `500 ${Math.round(10 * dpr)}px "Work Sans", sans-serif`; g.fillStyle = '#334'; for (const n of named) if (n.kind === 2 || n.kind === 4 || n.kind === 3) { const x = sx(n.x), y = sz(n.z); if (x > 0 && y > 0 && x < W && y < H) g.fillText(n.name.length > 28 ? n.name.slice(0, 27) + '…' : n.name, x, y); } }
  if (marker) { g.fillStyle = '#e53935'; g.beginPath(); g.arc(sx(marker.x), sz(marker.z), 7 * dpr, 0, 7); g.fill(); }
  // me
  const mp = mapPos(), ins = insideName(); if (ins) { g.font = `700 ${Math.round(12 * dpr)}px "Work Sans", sans-serif`; const t = 'You are inside ' + ins, tw = g.measureText(t).width + 16 * dpr; g.fillStyle = '#ffcb05'; g.fillRect(sx(mp.x) - tw / 2, sz(mp.z) + 16 * dpr, tw, 22 * dpr); g.fillStyle = '#00274c'; g.fillText(t, sx(mp.x), sz(mp.z) + 27 * dpr); }
  g.save(); g.translate(sx(mp.x), sz(mp.z)); g.rotate(-me.heading + Math.PI); g.fillStyle = '#00274c'; g.strokeStyle = '#ffcb05'; g.lineWidth = 3 * dpr; g.beginPath(); g.moveTo(0, -12 * dpr); g.lineTo(8 * dpr, 9 * dpr); g.lineTo(0, 4 * dpr); g.lineTo(-8 * dpr, 9 * dpr); g.closePath(); g.fill(); g.stroke(); g.restore();
}
function teleport(x, z) {
  let tx = x, tz = z; for (let k = 0; k < 30 && insideSolid(tx, tz, 0.5); k++) { tx += 4; }
  if (SLED.on) { SLED.on = false; SLED.tray.visible = false; }
  me.pos.set(tx, stadiumH(tx, tz), tz); me.vy = 0; if (me.onBike) { me.bike.position.copy(me.pos); } else if (me.bikeOut) { me.bike.visible = false; me.bikeOut = false; }
  cam.snap = true; updateChunkVis(true);
}
function setupMap() {
  const links = $('#maplinks');
  const list = ['The Diag', 'The Cube', 'Burton Memorial Tower', 'Michigan Union', 'Hill Auditorium', 'Law Quad', 'The Rock', 'Greek Row', 'Greek Row party', "Rick's American Cafe", 'The Big House', 'Big House 50-yard line', 'Crisler Center', 'U-M Golf Course', 'Lurie Tower', 'Nichols Arboretum', 'Kerrytown'];
  for (const n of list) {
    const p = landmarks[n]; if (!p) continue;
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = p.label || n; b.onclick = () => travel(p.x, p.z, p.label || n); links.appendChild(b);
  }
  let drag = null, pinch = null; const pts = new Map();
  mapc.addEventListener('pointerdown', e => { mapc.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); drag = { x: e.clientX, y: e.clientY, moved: 0 }; });
  mapc.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; const prev = pts.get(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) mapView.s = clamp(mapView.s * d / pinch, 0.08, 3); pinch = d; drawMap(); return; }
    mapView.x -= (e.clientX - prev.x) / mapView.s; mapView.z -= (e.clientY - prev.y) / mapView.s; if (drag) drag.moved += Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y); drawMap();
  });
  const up = e => {
    pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
    if (drag && drag.moved < 6 && pts.size === 0) {
      const tg = mapTarget(e.clientX, e.clientY); $('#maphover').classList.add('hide');
      if (tg) { drag = null; travel(tg.x, tg.z, tg.n === 'here' ? null : tg.n); return; }
    }
    if (drag) drag = { ...drag, last: performance.now() };
  };
  let lastTap = 0;
  mapc.addEventListener('pointerup', e => up(e));
  mapc.addEventListener('pointermove', e => { const hv = $('#maphover'); if (e.pointerType === 'touch' || pts.size) { hv.classList.add('hide'); return; } const tg = mapTarget(e.clientX, e.clientY); if (!tg) { hv.classList.add('hide'); return; } hv.textContent = 'Click to go to ' + (tg.n === 'here' ? 'this spot' : tg.n); hv.style.left = e.clientX + 'px'; hv.style.top = e.clientY + 'px'; hv.classList.remove('hide'); });
  mapc.addEventListener('pointerleave', () => $('#maphover').classList.add('hide'));
  mapc.addEventListener('wheel', e => { e.preventDefault(); mapView.s = clamp(mapView.s * Math.exp(-e.deltaY * 0.0015), 0.08, 3); drawMap(); }, { passive: false });
  $('#mapclose').onclick = closeMap;
  $('#mini').onclick = openMap;
  addEventListener('resize', () => { if (mapView.open) { resizeMap(); drawMap(); } });
}

// ---------------------------------------------------------------------
// Campus Dash (checkpoint run)
// ---------------------------------------------------------------------
const dash = { on: false, cps: [], i: 0, t: 0, ring: null };
// ---------------------------------------------------------------------
// Walkable network (sidewalks + roads) and route finding, used to light up the Campus Dash route
// ---------------------------------------------------------------------
const NET = { pts: [], adj: [], key: new Map(), grid: new Map(), built: false };
function netNode(x, z) {
  const k = Math.round(x / 1.5) + ',' + Math.round(z / 1.5); let i = NET.key.get(k);
  if (i === undefined) { i = NET.pts.length / 2; NET.pts.push(x, z); NET.adj.push([]); NET.key.set(k, i); const g = gkey(Math.floor(x / 40), Math.floor(z / 40)); let a = NET.grid.get(g); if (!a) NET.grid.set(g, a = []); a.push(i); }
  return i;
}
function buildNet() {
  if (NET.built) return; NET.built = true;
  for (const r of D.R) {
    if (r[0] > 8) continue; const pen = r[0] <= 3 ? 1.6 : r[0] <= 5 ? 1.25 : 1; // prefer sidewalks and paths over big roads
    let prev = -1;
    for (let i = 1; i < r.length; i += 2) {
      // split long segments so nearby paths can join mid-way
      if (prev >= 0) { const px = NET.pts[prev * 2], pz = NET.pts[prev * 2 + 1], L = Math.hypot(r[i] - px, r[i + 1] - pz), n = Math.max(1, Math.ceil(L / 12));
        for (let s = 1; s <= n; s++) { const j = netNode(px + (r[i] - px) * s / n, pz + (r[i + 1] - pz) * s / n); if (j !== prev) { const w = Math.hypot(NET.pts[j * 2] - NET.pts[prev * 2], NET.pts[j * 2 + 1] - NET.pts[prev * 2 + 1]) * pen; NET.adj[prev].push(j, w); NET.adj[j].push(prev, w); } prev = j; } }
      else prev = netNode(r[i], r[i + 1]);
    }
  }
  // stitch dangling path ends to anything within 6 m
  for (let i = 0; i < NET.adj.length; i++) if (NET.adj[i].length <= 2) { const x = NET.pts[i * 2], z = NET.pts[i * 2 + 1]; for (const j of netNear(x, z, 6)) if (j !== i) { const w = Math.hypot(NET.pts[j * 2] - x, NET.pts[j * 2 + 1] - z) * 1.2; NET.adj[i].push(j, w); NET.adj[j].push(i, w); } }
}
function netNear(x, z, r) { const out = []; for (let gi = Math.floor((x - r) / 40); gi <= Math.floor((x + r) / 40); gi++) for (let gj = Math.floor((z - r) / 40); gj <= Math.floor((z + r) / 40); gj++) { const a = NET.grid.get(gkey(gi, gj)); if (a) for (const i of a) if (Math.hypot(NET.pts[i * 2] - x, NET.pts[i * 2 + 1] - z) < r) out.push(i); } return out; }
function netClosest(x, z) { for (const r of [15, 40, 90, 200]) { let b = -1, bd = 1e9; for (const i of netNear(x, z, r)) { const d = Math.hypot(NET.pts[i * 2] - x, NET.pts[i * 2 + 1] - z); if (d < bd) { bd = d; b = i; } } if (b >= 0) return b; } return -1; }
function findRoute(x0, z0, x1, z1) {
  buildNet(); const a = netClosest(x0, z0), b = netClosest(x1, z1); if (a < 0 || b < 0) return [x0, z0, x1, z1];
  const N = NET.adj.length, g = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const bx = NET.pts[b * 2], bz = NET.pts[b * 2 + 1], h = i => Math.hypot(NET.pts[i * 2] - bx, NET.pts[i * 2 + 1] - bz);
  const heap = [[h(a), a]]; g[a] = 0;
  const push = it => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  let found = false, it = 0;
  while (heap.length && it++ < 200000) { const [, u] = pop(); if (closed[u]) continue; if (u === b) { found = true; break; } closed[u] = 1; const ad = NET.adj[u]; for (let k = 0; k < ad.length; k += 2) { const v = ad[k], ng = g[u] + ad[k + 1]; if (ng < g[v]) { g[v] = ng; from[v] = u; push([ng + h(v), v]); } } }
  if (!found) return [x0, z0, x1, z1];
  const out = [x1, z1]; for (let u = b; u >= 0; u = from[u]) out.push(NET.pts[u * 2], NET.pts[u * 2 + 1]); out.push(x0, z0);
  const res = []; for (let i = out.length - 2; i >= 0; i -= 2) res.push(out[i], out[i + 1]); return res;
}
const routeTex = canvasTex(64, 64, g => { g.fillStyle = 'rgba(255,203,5,0.55)'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#fff6c8'; g.beginPath(); g.moveTo(16, 8); g.lineTo(44, 32); g.lineTo(16, 56); g.lineTo(26, 56); g.lineTo(54, 32); g.lineTo(26, 8); g.closePath(); g.fill(); }, true);
routeTex.wrapS = THREE.RepeatWrapping;
let routeMesh = null, routePts = null;
function showRoute(pts) {
  if (routeMesh) { scene.remove(routeMesh); routeMesh.geometry.dispose(); routeMesh = null; } routePts = pts; if (!pts) return;
  const P = [], U = [], w = 0.75; let dist = 0;
  for (let i = 0; i < pts.length - 2; i += 2) {
    const x0 = pts[i], z0 = pts[i + 1], x1 = pts[i + 2], z1 = pts[i + 3], L = Math.hypot(x1 - x0, z1 - z0); if (L < 0.01) continue;
    const nx = -(z1 - z0) / L * w, nz = (x1 - x0) / L * w, y0 = stadiumH(x0, z0) + 0.26, y1 = stadiumH(x1, z1) + 0.26, u0 = dist / 1.6, u1 = (dist + L) / 1.6; dist += L;
    P.push(x0 - nx, y0, z0 - nz, x1 - nx, y1, z1 - nz, x1 + nx, y1, z1 + nz, x0 - nx, y0, z0 - nz, x1 + nx, y1, z1 + nz, x0 + nx, y0, z0 + nz);
    U.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  routeMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: routeTex, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4 })); routeMesh.renderOrder = 2; scene.add(routeMesh);
}

let DORM_NAMES = [];
function startDelivery(from) {
  if (dash.on) return toast('Finish what you are doing first.');
  const opts = DORM_NAMES.map(n => [n, FRONTS[n]]).filter(([n, e]) => e && Math.hypot(e.px - me.pos.x, e.pz - me.pos.z) > 150 && Math.hypot(e.px - me.pos.x, e.pz - me.pos.z) < 1100);
  if (!opts.length) return toast('No orders right now. Try again later.');
  const [dn, e] = opts[Math.floor(Math.random() * opts.length)]; const x = e.px + e.nx * 3.5, z = e.pz + e.nz * 3.5, d = Math.hypot(x - me.pos.x, z - me.pos.z);
  const room = ['room 214', 'room 3112', 'the lobby', 'room 427', 'the 5th floor lounge', 'room 108'][Math.floor(Math.random() * 6)];
  dash.kind = 'delivery'; dash.from = from; dash.limit = Math.round(d / 4.2 + 25); dash.cps = [{ x, z, name: dn + ', ' + room }]; dash.i = 0; dash.t = 0; dash.on = true;
  if (!dash.ring) { dash.ring = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.22, 8, 32), new THREE.MeshBasicMaterial({ color: MAIZE })); scene.add(dash.ring); }
  dash.ring.visible = true; dash.routeFor = -1; dash.routeT = 0; act('delivery');
  toast(`Order up! ${from} to ${dn}, ${room}. ${dash.limit} s for a full tip. Grab your bike (B) and follow the maize path.`, 5);
  $('#dash').classList.remove('hide');
}
function startDash() { act('campus_dash');
  if (dash.on) return; dash.kind = 'dash'; dash.job = null;
  const pts = [];
  const pick = (re) => { const n = lookupNamed(re); if (n) pts.push({ ...edgePoint(n, -1, 6), name: n.name }); };
  pts.push({ x: -304, z: 128, name: 'The Cube' });
  pick(/^Michigan Union$/); pick(/^Hutchins Hall$/); pick(/^Hill Auditorium$/);
  pts.push({ x: landmarks['Burton Memorial Tower'].x, z: landmarks['Burton Memorial Tower'].z, name: 'Burton Tower' });
  pick(/^Hatcher Graduate Library$/);
  pts.push({ x: -1, z: 12, name: 'Back to the M' });
  dash.cps = pts; dash.i = 0; dash.t = 0; dash.on = true;
  if (!dash.ring) { dash.ring = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.22, 8, 32), new THREE.MeshBasicMaterial({ color: MAIZE })); scene.add(dash.ring); }
  dash.ring.visible = true; dash.routeFor = -1; dash.routeT = 0;
  toast('Campus Dash: follow the glowing maize path to each ring, then get back to the M. Go!');
  $('#dash').classList.remove('hide');
}
function updateDash(dt) {
  if (!dash.on) return;
  dash.t += dt; const c = dash.cps[dash.i];
  if (dash.routeFor !== dash.i || (dash.routeT -= dt) < 0) { // re-plan when you hit a ring, or every few seconds if you wander off
    let off = true; if (routePts && dash.routeFor === dash.i) for (let i = 0; i < routePts.length; i += 2) if (Math.hypot(routePts[i] - me.pos.x, routePts[i + 1] - me.pos.z) < 12) { off = false; break; }
    if (off || dash.routeFor !== dash.i) showRoute(findRoute(me.pos.x, me.pos.z, c.x, c.z)); dash.routeFor = dash.i; dash.routeT = 3;
  }
  routeTex.offset.x -= dt * 1.2;
  dash.ring.position.set(c.x, stadiumH(c.x, c.z) + 2.6, c.z); dash.ring.rotation.y += dt * 1.5;
  const d = Math.hypot(me.pos.x - c.x, me.pos.z - c.z);
  if (dash.kind === 'job') return jobTick(c, d);
  const best = store.get('mq.dashBest', 0);
  if (dash.kind === 'delivery') $('#dash').innerHTML = `${Math.max(0, dash.limit - dash.t).toFixed(0)}s<small>Delivery · ${c.name} · ${Math.round(d)} m${dash.t > dash.limit ? ' · late!' : ''}</small>`;
  else $('#dash').innerHTML = `${dash.t.toFixed(1)}s<small>${dash.i + 1}/${dash.cps.length} · ${c.name} · ${Math.round(d)} m${best ? ' · best ' + best.toFixed(1) + 's' : ''}</small>`;
  if (d < 4.2 && dash.kind === 'delivery') {
    dash.on = false; dash.ring.visible = false; showRoute(null); const late = dash.t > dash.limit, tip = late ? 0 : 3 + Math.round((dash.limit - dash.t) / dash.limit * 9), pay = 8 + tip;
    setCash(cash + pay); const n = store.get('mq.deliveries', 0) + 1; store.set('mq.deliveries', n);
    toast(late ? `Delivered, but it's cold. $8 and a sigh. (${n} deliver${n === 1 ? "y" : "ies"})` : `Delivered in ${dash.t.toFixed(0)} s! $8 plus a $${tip} tip. (${n} deliver${n === 1 ? "y" : "ies"})`, 5); missionEvent('delivery'); track('delivery_done', { from: dash.from, late, t: Math.round(dash.t) });
    setTimeout(() => $('#dash').classList.add('hide'), 4000); return;
  }
  if (d < 4.2) {
    dash.i++;
    if (dash.i >= dash.cps.length) {
      dash.on = false; dash.ring.visible = false; showRoute(null);
      const t = dash.t; const nb = !best || t < best; if (nb) store.set('mq.dashBest', t);
      toast(`Finished in ${t.toFixed(1)} s${nb ? '. New personal best!' : '.'}`, 5); missionEvent('dash');
      setTimeout(() => $('#dash').classList.add('hide'), 4000);
    }
  }
}

// ---------------------------------------------------------------------
// Chunk visibility (distance culling)
// ---------------------------------------------------------------------
function updateChunkVis(force) {
  const far = scene.fog.far + 200, x = camera.position.x, z = camera.position.z;
  const tfar = { low: 360, medium: 420, high: 600, ultra: 820 }[TIER];
  for (const c of chunks.values()) { const d = Math.hypot(c.cx - x, c.cz - z); c.grp.visible = d < far; if (c.tgrp) c.tgrp.visible = d < tfar; }
  for (let i = 0; i < greekSigns.length; i++) { const g = greekSigns[i]; g.visible = Math.hypot(g.position.x - me.pos.x, g.position.z - me.pos.z) < 120; }
}

// ---------------------------------------------------------------------
// "Things to do": every place you can go inside, every activity, every mission
// ---------------------------------------------------------------------
const TODO = { tab: 'in' };
const findInter = re => interactables.find(i => re.test(i.label));
const atInter = re => () => { const i = findInter(re); return i && { x: i.x, z: i.z }; };
const ROOM_BLURB = [
  [/Charley/, 'Wings, packed booths and the game on every TV.'], [/State Theatre/, 'Catch the movie and buy popcorn.'], [/Yost/, 'Lace up and skate on the ice.'],
  [/Reading Room/, 'Find a seat at the long tables and study.'], [/Zingerman/, 'Try a sample, then order a #2 Reuben.'], [/Union/, 'Food court, study lounge, nap in a chair.'],
  [/Blimpy/, 'Order a quad with everything.'], [/party/, 'Get past Daniel at the door, then dance, beer pong, the keg and cornhole.'], [/Crisler/, 'Michigan vs. Ohio State live. Shoot free throws at a timeout.'],
  [/Literati/, 'Staff picks and a public typewriter.'], [/Hill Auditorium/, 'A symphony concert under the famous arches. Take a seat.'],
  [/Museum of Art/, 'Free galleries: paintings and a bronze sculpture.'], [/Pizza House/, 'Slices, chipatis, milkshakes, and delivery runs.'],
];
const ACTS = [
  { k: 'golf_round', name: 'Play 18 at the U-M Golf Course', d: 'The real 18 holes (par 71), cleared of snow. Take a cart or walk, 14 clubs, aim and swing, putt out, keep a scorecard.', go: () => { closeTodo(); const L = landmarks['U-M Golf Course']; if (!L) return; fade(() => { leaveInsideNow(); teleport(L.x, L.z); setTimeout(() => golfChoice(), 450); }); } },
  { k: 'hoops', name: 'Free throw challenge at Crisler', d: 'Aim and time your shots. Make 6 of 10.', go: () => { closeTodo(); leaveInsideNow(); enterRoom(ROOMS.list['Crisler Center']); setTimeout(() => SHOOT.start && SHOOT.start('ft'), 900); } },
  { k: 'halfcourt', name: 'Half-court shot at Crisler', d: 'One shot from half court. Make it and win $50.', go: () => { closeTodo(); leaveInsideNow(); enterRoom(ROOMS.list['Crisler Center']); setTimeout(() => SHOOT.start && SHOOT.start('half'), 900); } },
  { k: 'concert', name: 'Symphony at Hill Auditorium', d: 'Take a seat under the arches.', at: () => landmarks['Hill Auditorium (inside)'] || landmarks['Hill Auditorium'] },
  { k: 'museum', name: 'Visit the Museum of Art', d: 'Free, on State Street. Look at the paintings.', at: () => { const e = FRONTS['University of Michigan Museum of Art']; return e && { x: e.px + e.nx * 4, z: e.pz + e.nz * 4 }; } },
  { k: 'final', name: 'Watch The Game at the Big House', d: 'Michigan vs. Ohio State, 4th quarter. F fast-forwards.', at: () => landmarks['The Big House'] },
  { k: 'field_rush', name: 'Rush the field', d: 'When the clock hits zero, jump onto the field at the Big House.', at: () => landmarks['Big House 50-yard line'] },
  { k: 'cube', name: 'Spin the Cube', d: 'Regents Plaza. Spin it for good luck.', at: atInter(/Spin the Cube/) },
  { k: 'rock', name: 'Paint the Rock', d: 'Pick your colors and leave your mark.', at: atInter(/Paint the Rock/) },
  { k: 'squirrel', name: 'Feed the Diag squirrels', d: 'The most fearless squirrels on earth.', at: atInter(/Feed the Diag squirrels/) },
  { k: 'tour', name: 'Join the campus tour', d: 'The guide walks backwards across the Diag.', at: () => TOUR.on && TOUR.guide ? { x: TOUR.guide.position.x + 3, z: TOUR.guide.position.z + 3 } : landmarks['The Diag'] },
  { k: 'cookie', name: 'Get a cookie from Deef', d: 'Find Deef on the Diag.', at: () => deef && { x: deef.x + 2, z: deef.z + 2 } },
  { k: 'snowhit', name: 'Snowball fight', d: 'Press T to throw. Hit 5 students for a badge.', at: () => landmarks['The Diag'] },
  { k: 'talk', name: 'Talk to students', d: 'Walk up to anyone and press E.', at: () => landmarks['The Diag'] },
  { k: 'trivia', name: 'Fishbowl trivia', d: 'Five Michigan questions in Angell Hall.', at: atInter(/Play Fishbowl trivia/) },
  { k: 'carillon', name: 'Ring the Burton Tower carillon', d: 'Listen to the bells over campus.', at: atInter(/carillon/) },
  { k: 'dash', name: 'Campus Dash', d: 'Step on the M on the Diag and race the clock.', at: atInter(/Start the Campus Dash/) },
  { k: 'delivery', name: 'Late-night delivery', d: 'Pick up an order and run it to a dorm for tips.', at: () => { const i = interactables.find(i => /late-night delivery for Pizza House/.test(i.label)) || findInter(/late-night delivery/); return i && { x: i.x, z: i.z }; } },
  { k: 'sled', name: 'Tray-sled the Arb hill', d: 'Grab a dining hall tray and send it.', at: atInter(/tray and sled/) },
  { k: 'web', name: 'Web-swing across campus', d: 'Hold R near tall buildings to swing.', at: () => ({ x: 330, z: 175 }) },
  { k: 'bus', name: 'Ride the Blue Bus', d: 'Hop between Central and North Campus.', at: () => landmarks['Blue Bus · Central Campus'] || atInter(/Ride the Blue Bus/)() },
  { k: 'block_m_photo', name: 'Photo at the stadium Block M', d: 'The big granite M by the Big House.', at: atInter(/Take a photo at the Block M/) },
  { k: 'daily', name: 'Grab a Michigan Daily', d: 'Newsstands all over campus.', at: atInter(/Grab a Michigan Daily/) },
  { k: 'bike', name: 'Ride your bike', d: 'Press B anywhere to call it.', at: null },
  { k: 'gw_keg', name: 'Greenwood Block Party', d: 'The whole street is out: kegs on the lawns, beer pong, music on the porches.', at: () => ({ x: -12, z: 878 }) },
  { k: 'gw_parm', name: 'Chicken parm run', d: 'The Supreme Chancellor of Greenwood has a delivery for Rubin, on his porch at the end of the street.', at: () => GW.chan && { x: GW.chan.x + Math.sin(GW.chan.face) * 3, z: GW.chan.z + Math.cos(GW.chan.face) * 3 } },
  { k: 'sammi_to', name: 'Help Sammi with her TO homework', d: 'She’s on the front lawn of Sammi’s House with a problem set due at midnight.', at: () => SAMMI.built && { x: SAMMI.x + Math.sin(SAMMI.face) * 2, z: SAMMI.z + Math.cos(SAMMI.face) * 2 } },
  { k: 'job_flyers', name: 'Quick cash: hand out flyers', d: 'Six stops around Maynard and State, $2 each. About a minute.', at: atInter(/Scorekeepers flyers/) },
  { k: 'job_shovel', name: 'Quick cash: shovel walks', d: 'Five front walks on Greenwood, $3 each. About a minute.', at: atInter(/Shovel walks/) },
  { k: 'job_cans', name: 'Quick cash: block party cleanup', d: 'Pick up 10 cans on Greenwood, $1 each.', at: atInter(/Clean up cans/) },
  { k: 'net_offer', name: 'Recruiting night at Pizza House', d: 'Gilded Squirrel Partners is hiring. Impress three bankers for a $1,000 signing bonus. Go easy on the open bar.', go: () => { closeTodo(); leaveInsideNow(); enterRoom(ROOMS.list['Pizza House']); } },
  { k: 'beer', name: 'Grab a beer', d: '$4 at Scorekeepers, or Rick’s, Charley’s, the Greenwood kegs, or the keg at the Frat Party. Water sobers you up.', at: () => landmarks["Rick's American Cafe"] },
  { k: 'shop', name: 'Visit real Ann Arbor businesses', d: 'Walk up to any storefront sign on State, South U or Main.', at: () => landmarks['Nickels Arcade'] || { x: -205, z: -235 } },
];
function leaveInsideNow() { if (SHOOT.on) SHOOT.quit();
  if (RICKS.inside) { RICKS.inside = false; RICKS.grp.visible = false; hemi.intensity = _savedLight.h; sun.intensity = _savedLight.s; if (snow) snow.visible = true; $('#mini').style.visibility = ''; audio.club(false); }
  const r = ROOMS.cur; if (r) { ROOMS.cur = null; r.grp.visible = false; if (r.seated) { me.fp = !!r.wasFp; r.seated = false; } hemi.intensity = _savedLight.h; sun.intensity = _savedLight.s; if (snow) snow.visible = true; $('#mini').style.visibility = ''; audio.room = 0; me.seated = false; }
}
function goTo(p, msg) { if (!p) return; closeTodo(); fade(() => { leaveInsideNow(); teleport(p.x, p.z); if (msg) toast(msg, 3.5); }); }
function todoRows() {
  if (TODO.tab === 'in') {
    const rows = [{ name: "Rick's American Cafe", d: 'Wait in line or skip it for $20, then dance downstairs.', done: achieved.has("Got into Rick's"), go: () => goTo(RICKS.door && { x: RICKS.door.x + RICKS.at.nx * 2, z: RICKS.door.z + RICKS.at.nz * 2 }, "Rick's. Talk to the bouncer (E).") }];
    rows.push({ name: 'Scorekeepers', d: 'Skeeps: wait in the line on Maynard or skip it for $15. $4 beers and dancing on two levels.', done: achieved.has('Went into Scorekeepers'), go: () => goTo(SK.door && { x: SK.door.x + SK.at.nx * 2, z: SK.door.z + SK.at.nz * 2 }, 'Scorekeepers. Talk to the bouncer (E).') });
    for (const r of Object.values(ROOMS.list)) { if (!r.at || !r.name || r.noList) continue; const nm = r.name.replace(/^the /, 'The ').replace(/ \(party\)$/, ' party (frat house)');
      rows.push({ name: nm, d: (ROOM_BLURB.find(([re]) => re.test(r.name)) || [0, ''])[1], done: achieved.has('Went into ' + r.name), go: () => { closeTodo(); leaveInsideNow(); enterRoom(r); } }); }
    return rows;
  }
  if (TODO.tab === 'act') return ACTS.map(a => ({ name: a.name, d: a.d, done: DID.has(a.k) || (a.k === 'field_rush' && achieved.has('Field rush')), go: a.go || (a.at ? () => goTo(a.at(), a.name) : null) }));
  return MISSIONS.map((m, i) => { const done = mState.done.includes(m.id), cur = curMission() === m;
    return { name: (i + 1) + '. ' + m.title, d: m.steps.map(s => s.txt).join(' · '), done, cur, label: cur ? 'Go' : 'Start', go: () => { if (!cur) { mState.cur = i; mState.step = 0; mState.n = 0; mSave(); drawMission(); toast('Mission: ' + m.title, 3); } const st = m.steps[cur ? mState.step : 0]; const t = st && st.at && st.at(); if (t) goTo(t); else closeTodo(); } }; });
}
function drawTodo() {
  document.querySelectorAll('#todo .tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === TODO.tab));
  const rows = todoRows(), n = rows.filter(r => r.done).length, list = $('#todoList'); list.innerHTML = '';
  $('#todoSum').textContent = `${n} of ${rows.length} done` + (TODO.tab === 'in' ? ' · Go takes you straight inside' : TODO.tab === 'act' ? ' · Go takes you there' : ' · Start a mission to track it at the top left');
  for (const r of rows) { const el = document.createElement('div'); el.className = 'trow' + (r.done ? ' done' : '') + (r.cur ? ' cur' : '');
    el.innerHTML = `<div class="ck${r.done ? '' : ' no'}">${r.done ? '✓' : '○'}</div><div><b></b><span></span></div>`; el.querySelector('b').textContent = r.name; el.querySelector('span').textContent = r.d;
    const b = document.createElement('button'); b.className = 'go'; b.textContent = r.go ? (r.label || 'Go') : 'Anywhere'; b.disabled = !r.go; if (r.go) b.onclick = r.go; el.appendChild(b); list.appendChild(el); }
}
function openTodo() { if (state !== 'play') return; act('todo_menu'); state = 'todo'; keys.clear(); if (document.exitPointerLock && locked()) document.exitPointerLock(); drawTodo(); $('#todo').classList.remove('hide'); }
function closeTodo() { $('#todo').classList.add('hide'); if (state === 'todo') state = 'play'; }

// ---------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------
let state = 'title'; // title | play | custom | pause
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (state === 'play' && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Escape' || (e.code === 'KeyL' && state === 'todo')) { if (state === 'todo') { closeTodo(); return; } }
  if (e.code === 'Escape' && state === 'luca') { closeLuca(); return; }
  if (e.code === 'Escape' && HM.open) { holeMapOpen(false); return; }
  if (e.code === 'Escape' && state === 'golfpick') { $('#golfPick').classList.add('hide'); state = 'play'; return; }
  if (e.code === 'Escape' && state === 'golfcard') { golfNext(); return; }
  if (e.code === 'Escape' && state === 'play' && !$('#golfCard').classList.contains('hide')) { $('#golfCard').classList.add('hide'); return; }
  if ((e.code === 'Enter' || e.code === 'Space') && state === 'golfcard') { e.preventDefault(); golfNext(); return; }
  if (e.code === 'Escape') { if (state === 'rock') { closeRockPaint(); return; } if (state === 'choice') { closeChoice(); return; } if (mapView.open) { closeMap(); return; } if (state === 'play') return pause(true); if (state === 'pause') return pause(false); }
  if (state !== 'play') return;
  if (mapView.open) { if (e.code === 'KeyM') closeMap(); return; }
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyE') useAction();
  if ((e.code === 'Digit1' || e.code === 'Digit2') && ROOMS.cur && ROOMS.cur.actions) { const a = ROOMS.cur.actions()[e.code === 'Digit1' ? 0 : 1]; if (a) a[1](); }
  if (e.code === 'KeyQ' && SHOOT.on) SHOOT.quit();
  if (GOLF.on) {
    if (e.code === 'Space') { if (GOLF.phase === 'address') toast('Swing on the pad at right: press, pull down, then push up through the ball.', 2.5); return; }
    if (GOLF.phase === 'address' && !SWP.ph && (e.code === 'KeyW' || e.code === 'ArrowUp')) { GOLF.club = Math.max(0, GOLF.club - 1); if (!GOLF.manualAim) GOLF.aim = smartAim(); return; }
    if (GOLF.phase === 'address' && !SWP.ph && (e.code === 'KeyS' || e.code === 'ArrowDown')) { GOLF.club = Math.min(PUTTER, GOLF.club + 1); if (!GOLF.manualAim) GOLF.aim = smartAim(); return; }
    if (e.code === 'KeyQ') return golfStepAway();
    if (e.code === 'KeyC') return golfCard(false);
    if (e.code === 'KeyX') return holeMapOpen();
  }
  if (e.code === 'Space' && SHOOT.on) SHOOT.fire();
  if (e.code === 'KeyR') webFire();
  if (e.code === 'KeyT') playerThrow();
  if (e.code === 'KeyJ') skipMission();
  if (e.code === 'KeyB') callBike();
  if (e.code === 'KeyM') openMap();
  if (e.code === 'KeyL') openTodo();
  if (e.code === 'KeyV') me.fp = !me.fp;
  if (e.code === 'KeyP') pause(true);
  if (e.code === 'KeyF' && nearStadium()) cycleFF();
  if (e.code === 'KeyN' && nearStadium()) nextPlay();
  if (e.code === 'KeyG' && !me.onBike) { me.emote = 'celebrate'; me.emoteT = 3; }
  if (e.code === 'KeyH') { const kb = $('#keybar'); kb.classList.toggle('hide'); store.set('mq.keybar', !kb.classList.contains('hide')); }
});
addEventListener('keyup', e => { keys.delete(e.code); if (e.code === 'KeyR') webRelease(); });
$('#ffSpd').addEventListener('click', e => { e.stopPropagation(); cycleFF(); });
$('#ffNext').addEventListener('click', e => { e.stopPropagation(); nextPlay(); });
addEventListener('blur', () => keys.clear());
let nearAct = null;
function useAction() {
  if (me.onBike) return toggleBike();
  if (me.bikeOut && me.bike.position.distanceTo(me.pos) < 3) return toggleBike();
  if (SHOOT.on) return SHOOT.fire();
  if (nearAct) { if (nearAct.act === exitRoom && ROOMS.enteredAt && performance.now() - ROOMS.enteredAt < 1500) return; nearAct.act(); }
}
// mouse look
let lastPtr = null;
// mouse look: click once to capture the mouse, then just move it to look around (Esc releases)
const locked = () => document.pointerLockElement === canvas;
canvas.addEventListener('pointerdown', e => {
  if (state !== 'play' || e.pointerType === 'touch') return; audio.start();
  if (!locked() && canvas.requestPointerLock) { try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (err) {} }
  cam.drag = true; lastPtr = { x: e.clientX, y: e.clientY };
});
addEventListener('mousemove', e => {
  if (state !== 'play' || mapView.open) return;
  if (locked()) { cam.yaw -= e.movementX * 0.0032; cam.pitch = clamp(cam.pitch + e.movementY * 0.0026, -0.5, 1.35); return; }
  if (!cam.drag || !lastPtr) return; cam.yaw -= (e.clientX - lastPtr.x) * 0.005; cam.pitch = clamp(cam.pitch + (e.clientY - lastPtr.y) * 0.004, -0.5, 1.35); lastPtr = { x: e.clientX, y: e.clientY };
});
addEventListener('mouseup', () => { cam.drag = false; });
document.addEventListener('pointerlockchange', () => { if (!locked()) cam.drag = false; const h = $('#lookHint'); if (h) h.classList.toggle('hide', locked() || state !== 'play' || TOUCH); });
canvas.addEventListener('wheel', e => { if (state !== 'play') return; cam.dist = clamp(cam.dist * Math.exp(e.deltaY * 0.001), 2.5, 40); }, { passive: true });
// touch controls
function setupTouch() {
  if (!TOUCH) return;
  const stick = $('#stick'), knob = stick.querySelector('i'); let sid = null, sx = 0, sy = 0, lid = null, lx = 0, ly = 0;
  const pinch = new Map(); let pd = null;
  addEventListener('touchstart', e => {
    if (state !== 'play' || mapView.open) return; audio.start();
    for (const t of e.changedTouches) {
      if (t.target.classList.contains('tb') || t.target.id === 'mini' || t.target.id === 'pbtn') continue;
      if (t.clientX < innerWidth * 0.45 && sid === null) { sid = t.identifier; sx = t.clientX; sy = t.clientY; stick.style.display = 'block'; stick.style.left = sx + 'px'; stick.style.top = sy + 'px'; }
      else if (lid === null) { lid = t.identifier; lx = t.clientX; ly = t.clientY; }
      else pinch.set(t.identifier, t);
    }
  }, { passive: true });
  addEventListener('touchmove', e => {
    if (state !== 'play') return;
    for (const t of e.changedTouches) {
      if (t.identifier === sid) { let dx = t.clientX - sx, dy = t.clientY - sy; const L = Math.hypot(dx, dy), m = 50; if (L > m) { dx *= m / L; dy *= m / L; } knob.style.transform = `translate(${dx}px,${dy}px)`; input.x = dx / m; input.z = dy / m; input.touchRun = input.touchRun || L > 95 && false; }
      else if (t.identifier === lid) { cam.yaw -= (t.clientX - lx) * 0.007; cam.pitch = clamp(cam.pitch + (t.clientY - ly) * 0.005, -0.5, 1.35); lx = t.clientX; ly = t.clientY; }
    }
  }, { passive: true });
  const end = e => { for (const t of e.changedTouches) { if (t.identifier === sid) { sid = null; stick.style.display = 'none'; knob.style.transform = ''; input.x = input.z = 0; } if (t.identifier === lid) lid = null; pinch.delete(t.identifier); } };
  addEventListener('touchend', end); addEventListener('touchcancel', end);
  const hold = (id, on, off) => { const b = $(id); b.addEventListener('touchstart', e => { e.preventDefault(); on(b); }, { passive: false }); b.addEventListener('touchend', e => { e.preventDefault(); off && off(b); }); };
  hold('#tJump', () => input.jump = true, () => input.jump = false);
  hold('#tRun', b => { input.touchRun = !input.touchRun; b.classList.toggle('on', input.touchRun); });
  hold('#tAct', () => useAction());
  hold('#tWeb', () => webFire(), () => webRelease());
  hold('#tSnow', () => playerThrow());
  hold('#tBike', () => { if (me.onBike || (me.bikeOut && me.bike.position.distanceTo(me.pos) < 3)) toggleBike(); else callBike(); });
  hold('#tView', () => { cam.dist = cam.dist > 10 ? 4 : cam.dist > 5 ? 14 : 7; });
  hold('#tMap', () => openMap());
  $('#keys').innerHTML = '<b>Left thumb</b><span>Move (drag)</span><b>Right thumb</b><span>Look around</span><b>Jump</b><span>Jump; hold while pushing into a wall to climb</span><b>Run</b><span>Toggle running</span><b>Bike</b><span>Call your bike, get on or off</span><b>Use</b><span>Spin the Cube, paint the Rock, start the Dash</span><b>Minimap</b><span>Tap for the campus map</span>';
}

// ---------------------------------------------------------------------
// Menus & customizer
// ---------------------------------------------------------------------
function pause(on) {
  state = on ? 'pause' : 'play'; $('#pause').classList.toggle('hide', !on); keys.clear();
  if (on && document.exitPointerLock && locked()) document.exitPointerLock();
  $('#lookHint').classList.toggle('hide', on || TOUCH || locked());
  $('#pQuality').textContent = gfxLabel();
  syncSoundUI();
}
const SKINS = [0xf3d2b8, 0xe0ac86, 0xc68a62, 0x9c6644, 0x6e4630, 0x4a2f22];
const HAIRS = [0x161210, 0x3b2a20, 0x6b4428, 0xa87a46, 0xe2c27c, 0xb5462c, 0xd0d0d0, 0x2f5fb0];
const COATS = [NAVY, MAIZE, 0x1d1d1f, 0x8a9099, 0xb03030, 0x2f6b4a, 0xf1f1ee, 0x7c4a9e];
const PANTS = [0x3c5a80, 0x1e1e22, 0xb8a37e, 0x6d7278, 0x00274c];
function buildCustomizer() {
  const seg = (el, opts, key) => { el.innerHTML = ''; for (const [v, l] of opts) { const b = document.createElement('button'); b.textContent = l; b.className = look[key] === v ? 'on' : ''; b.onclick = () => { look[key] = v; buildCustomizer(); rebuildMe(); }; el.appendChild(b); } };
  const sw = (el, cols, key) => { el.innerHTML = ''; for (const c of cols) { const b = document.createElement('button'); b.style.background = '#' + c.toString(16).padStart(6, '0'); b.className = look[key] === c ? 'on' : ''; b.onclick = () => { look[key] = c; buildCustomizer(); rebuildMe(); }; el.appendChild(b); } };
  seg($('#cBuild'), [['classic', 'Classic'], ['slim', 'Slim']], 'build');
  sw($('#cSkin'), SKINS, 'skin');
  seg($('#cHairS'), [['short', 'Short'], ['long', 'Long'], ['buzz', 'Buzz']], 'hairStyle');
  sw($('#cHair'), HAIRS, 'hair'); sw($('#cCoat'), COATS, 'coat'); sw($('#cPants'), PANTS, 'pants');
  seg($('#cHat'), [['none', 'None'], ['maize', 'Maize beanie'], ['navy', 'Blue beanie']], 'hat');
  seg($('#cScarf'), [[true, 'Scarf'], [false, 'No scarf']], 'scarf');
  $('#cName').value = look.name || '';
}
let customFrom = 'title';
function openCustom(from) { act('customize');
  customFrom = from; state = 'custom'; $('#touch').classList.add('hide'); $('#title').classList.add('off'); $('#pause').classList.add('hide'); $('#custom').classList.remove('hide'); $('#hud').classList.add('hide');
  buildCustomizer();
}
$('#cName').addEventListener('input', e => { look.name = e.target.value.trim(); });
$('#cName').addEventListener('change', () => rebuildMe());
$('#cRandom').onclick = () => { const pk = a => a[Math.floor(Math.random() * a.length)]; Object.assign(look, { build: pk(['classic', 'slim']), skin: pk(SKINS), hairStyle: pk(['short', 'long', 'buzz']), hair: pk(HAIRS), coat: pk(COATS), pants: pk(PANTS), hat: pk(['none', 'maize', 'navy']), scarf: Math.random() < 0.6 }); buildCustomizer(); rebuildMe(); };
$('#cDone').onclick = () => { store.set('mq.look', look); rebuildMe(); $('#custom').classList.add('hide'); if (customFrom === 'title') { state = 'title'; $('#title').classList.remove('off'); } else startPlay(); };
$('#bCustom').onclick = () => openCustom('title');
$('#bPlay').onclick = () => { $('#newGolf').classList.add('hide'); startPlay(); };
$('#ngLater').onclick = () => { $('#newGolf').classList.add('hide'); store.set('mq.golfNew', store.get('mq.golfNew', 0) + 1); };
$('#ngGo').onclick = () => { $('#newGolf').classList.add('hide'); store.set('mq.golfNew', 9); track('new_golf_popup_play', {}); startPlay(); const L = landmarks['U-M Golf Course']; if (!L) return; fade(() => { leaveInsideNow(); teleport(L.x, L.z); setTimeout(() => golfChoice(), 450); }); };
$('#bHow').onclick = () => { pause(true); $('#pause h2').textContent = 'How to play'; $('#pResume').textContent = 'Play'; $('#title').classList.add('off'); };
$('#pResume').onclick = () => { $('#pause h2').textContent = 'Paused'; $('#pResume').textContent = 'Resume'; startPlay(); };
$('#pMap').onclick = () => { pause(false); startPlay(); openMap(); };
$('#pCustom').onclick = () => openCustom('pause');
function syncSoundUI() { const S = audio.soundOn, M = audio.musicOn; $('#pSound').textContent = 'Sound: ' + (S ? 'On' : 'Off'); $('#pMusic').textContent = 'Holiday music: ' + (M ? 'On' : 'Off'); $('#tSound').textContent = (S ? '🔊' : '🔇') + ' Sound: ' + (S ? 'On' : 'Off'); $('#tMusic').textContent = (M ? '🎵' : '🔇') + ' Music: ' + (M ? 'On' : 'Off'); $('#tSound').classList.toggle('on', S); $('#tMusic').classList.toggle('on', M); }
$('#pMusic').onclick = () => { audio.start(); audio.toggleMusic(); syncSoundUI(); };
$('#pSound').onclick = () => { audio.start(); audio.toggleSound(); syncSoundUI(); };
$('#tMusic').onclick = () => { audio.start(); audio.toggleMusic(); syncSoundUI(); track('music_toggle', { on: audio.musicOn, where: 'start' }); };
$('#tSound').onclick = () => { audio.start(); audio.toggleSound(); syncSoundUI(); track('sound_toggle', { on: audio.soundOn, where: 'start' }); };
syncSoundUI();
$('#pQuality').onclick = () => { const o = ['auto', ...GFX_TIERS]; gfxPref = o[(o.indexOf(gfxPref) + 1) % o.length]; store.set('mq.gfx', gfxPref); $('#pQuality').textContent = 'Graphics: ' + gfxPref[0].toUpperCase() + gfxPref.slice(1) + ' (reload to apply)'; };
$('#pTitle').onclick = () => { $('#pause').classList.add('hide'); state = 'title'; $('#hud').classList.add('hide'); $('#touch').classList.add('hide'); $('#title').classList.remove('off'); };
$('#pbtn').onclick = () => pause(true);
$('#shGo').onclick = () => SHOOT.fire && SHOOT.fire(); $('#shQuit').onclick = () => SHOOT.quit && SHOOT.quit();
for (const [id, d] of [['#shL', -0.06], ['#shR', 0.06]]) { let iv = null; const stop = () => { clearInterval(iv); iv = null; }; $(id).addEventListener('pointerdown', () => { stop(); const step = () => { if (SHOOT.on && !SHOOT.fly) SHOOT.aim = clamp(SHOOT.aim + d, -1, 1); }; step(); iv = setInterval(step, 70); }); $(id).addEventListener('pointerup', stop); $(id).addEventListener('pointerleave', stop); }
$('#buzzWater').onclick = () => { if (state === 'play') drinkWater(); };
// golf buttons
$('#gCart').onclick = () => golfBegin('cart'); $('#gWalk').onclick = () => golfBegin('walk'); $('#gPickNo').onclick = () => { $('#golfPick').classList.add('hide'); if (state === 'golfpick') state = 'play'; };

$('#gUp').onclick = e => { e.stopPropagation(); if (GOLF.phase === 'address' && !SWP.ph) { GOLF.club = Math.max(0, GOLF.club - 1); if (!GOLF.manualAim) GOLF.aim = smartAim(); } };
$('#gDn').onclick = e => { e.stopPropagation(); if (GOLF.phase === 'address' && !SWP.ph) { GOLF.club = Math.min(PUTTER, GOLF.club + 1); if (!GOLF.manualAim) GOLF.aim = smartAim(); } };
$('#gReAim').onclick = e => { e.stopPropagation(); if (GOLF.phase === 'address') { GOLF.aim = smartAim(); GOLF.manualAim = false; } };
for (const [id, k] of [['#gL', 'KeyA'], ['#gR', 'KeyD']]) { const b = $(id); b.addEventListener('pointerdown', e => { e.stopPropagation(); keys.add(k); }); for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => keys.delete(k)); }
$('#gCardB').onclick = e => { e.stopPropagation(); golfCard(false); };
$('#gQuit').onclick = e => { e.stopPropagation(); golfQuit(); toast('Round over. Come back to the 1st tee any time.', 3); };
$('#gcNext').onclick = () => golfNext(); $('#gcClose').onclick = () => { if (state === 'golfcard') golfNext(); else $('#golfCard').classList.add('hide'); };
$('#lucaGo').onclick = lucaNames; $('#lucaNo').onclick = closeLuca; document.querySelectorAll('#lucaNames input').forEach((inp, i, all) => inp.addEventListener('keydown', e => { if (e.key === 'Enter') { if (all[i + 1]) all[i + 1].focus(); else lucaNames(); } if (e.key === 'Escape') closeLuca(); }));
$('#leaveBtn').onclick = () => { if (state === 'play') leaveInside(); };
$('#todoBtn').onclick = () => { if (state === 'play') openTodo(); };
$('#pTodo').onclick = () => { pause(false); startPlay(); openTodo(); };
$('#todoClose').onclick = () => closeTodo();
document.querySelectorAll('#todo .tabs button').forEach(b => b.onclick = () => { TODO.tab = b.dataset.t; drawTodo(); });
let started = false;
const AN = { area: null, pend: null, pendT: 0, min: 0, t0: performance.now() };
setInterval(() => { if (state === 'play' && !document.hidden) { AN.min++; track('heartbeat', { area: AN.area, minutes_played: AN.min }); } }, 60000);
addEventListener('pagehide', () => { if (started) track('session_end', { minutes_played: AN.min }); });
function startPlay() {
  state = 'play'; $('#title').classList.add('off'); $('#pause').classList.add('hide'); $('#custom').classList.add('hide'); $('#hud').classList.remove('hide');
  if (TOUCH) $('#touch').classList.remove('hide'); else if (store.get('mq.keybar', true)) $('#keybar').classList.remove('hide');
  audio.start(); cam.snap = true;
  if (!TOUCH) { $('#lookHint').classList.toggle('hide', locked()); try { const r = canvas.requestPointerLock && canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  if (!started) { track('play_started', { quality }); { const m = curMission(); if (m) track('mission_started', { mission: m.id, title: m.title }); } started = true; toast(TOUCH ? 'Welcome to the Diag. Drag on the left to walk, tap Bike to ride.' : 'Welcome to the Diag. WASD to walk, B for your bike, M for the map, Space against a wall to climb.', 6); }
  canvas.focus();
}

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------
async function boot() {
  const bar = $('#loadbar'), note = $('#loadnote');
  const step = async (f, msg) => { note.textContent = msg; bar.style.transform = `scaleX(${f})`; await nextFrame(); await nextFrame(); };
  try {
    if (!renderer.capabilities.isWebGL2 && !renderer.getContext()) throw new Error('WebGL is not available');
    await step(0.05, 'Downloading Ann Arbor…');
    const res = await fetch('data.json'); if (!res.ok) throw new Error('Could not load campus data (' + res.status + ')');
    D = await res.json(); D.N = D.N.map(n => n === 'Delta Kappa Epsilon' ? 'Pi Kappa Alpha' : n === 'Delta Chi' ? 'Zeta Beta Tau' : n); NAMES = D.N; await loadGolf();
    await step(0.35, 'Plowing the roads…'); buildGround();
    await step(0.5, 'Raising 11,000 buildings…');
    wallMats = { plain: enhanceWall(new THREE.MeshLambertMaterial({ vertexColors: true })) }; for (const [k, t] of Object.entries(FAC)) wallMats[k] = enhanceWall(new THREE.MeshLambertMaterial({ vertexColors: true, map: t.map, normalMap: t.normal, normalScale: new THREE.Vector2(0.9, 0.9) }), t.mask);
    buildBuildings();
    for (const ch of chunks.values()) {
      for (const [k, a] of Object.entries(ch.wall)) if (!a.empty) { const m = new THREE.Mesh(a.geo(), wallMats[k] || wallMats.plain); m.castShadow = m.receiveShadow = true; ch.grp.add(m); }
      if (!ch.roof.empty) { const m = new THREE.Mesh(ch.roof.geo(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })); m.castShadow = m.receiveShadow = true; ch.grp.add(m); }
      ch.wall = ch.roof = null;
    }
    await step(0.66, 'Building the Big House…'); buildStadium();
    await step(0.75, 'Landmarks…'); buildBurton(); buildLurie(); buildDiag(); buildGreekSigns(); buildNPCs(); buildGreenwood(); buildSammi(); buildBusinesses(); buildFeatured(); buildGolf();
    // extra landmark positions from the data
    const addL = (label, re) => { const n = lookupNamed(re); if (n) landmarks[label] = edgePoint(n, n.x + 1, n.z + 60); };
    addL('Michigan Union', /^Michigan Union$/); addL('Hill Auditorium', /^Hill Auditorium$/); landmarks['Law Quad'] = { x: -86, z: 296 }; // inside the quad's courtyard addL('Crisler Center', /^Crisler Center$/);
    { const gs = greek.filter(g => Math.hypot(g.x - 700, g.z - 380) < 600); if (gs.length) { let bx = 0, bz = 0; gs.forEach(g => { bx += g.x; bz += g.z; }); bx /= gs.length; bz /= gs.length; gs.sort((a, b) => Math.hypot(a.x - bx, a.z - bz) - Math.hypot(b.x - bx, b.z - bz)); landmarks['Greek Row'] = edgePoint(gs[0], bx + 30, bz); } else landmarks['Greek Row'] = { x: 690, z: 360 }; } landmarks['Nichols Arboretum'] = { x: 1250, z: -380 }; landmarks['Kerrytown'] = { x: -720, z: -660 };
    { const cr = lookupNamed(/^Crisler Center$/); if (cr) { const m = blockM(14, 1); m.position.set(cr.x, 24, cr.z); m.rotation.y = Math.PI / 2; scene.add(m); const m2 = m.clone(); m2.rotation.y = -Math.PI / 2; scene.add(m2); } }
    { const sh = lookupNamed(/^Schembechler Hall$/); if (sh) { const m = blockM(6, 0.5); const t = solids.find(s => s.name === 'Schembechler Hall'); m.position.set(sh.x, (t ? t.top : 12) + 3.2, sh.z); scene.add(m); } }
    await step(0.82, 'Planting trees and stringing banners…'); const nt = plantTrees(); placeLampsAndBanners();
    await step(0.9, 'Drawing the map…'); renderMapImage(); setupMap(); setupRockPaint();
    await step(0.95, 'Let it snow…'); buildSnow(); rebuildMe(); setupTouch();
    me.pos.set(-1, 0, 24); me.heading = Math.PI;
    await initPost();
    { // warm-up: compile shaders and upload geometry for everything, including hidden things (rushers, the Big House crowd, Rick's), so arriving somewhere doesn't hitch
      const hid = []; scene.traverse(o => { if (!o.visible) { hid.push(o); o.visible = true; } });
      renderer.compile(scene, camera);
      const fc = [], cp = camera.position.clone(), cq = camera.quaternion.clone(), cf = camera.far; camera.far = 1e5; camera.updateProjectionMatrix();
      scene.traverse(o => { if (o.isMesh && o.frustumCulled) { fc.push(o); o.frustumCulled = false; } });
      try { renderer.render(scene, camera); if (GFX.composer) GFX.composer.render(); } catch (e) { console.warn(e); }
      for (const o of fc) o.frustumCulled = true; for (const o of hid) o.visible = false; camera.far = cf; camera.updateProjectionMatrix(); camera.position.copy(cp); camera.quaternion.copy(cq);
    }
    await step(1, '');
    note.textContent = ''; $('#loadwrap').classList.add('hide'); $('#mainmenu').classList.remove('hide');
    if (GD && store.get('mq.golfNew', 0) < 3 && !DID.has('golf_round')) { $('#newGolf').classList.remove('hide'); track('new_golf_popup_shown', {}); }
    track('game_loaded', { load_ms: Math.round(performance.now()), quality, tier: TIER, gfx: gfxPref, gpu: GPU_NAME.slice(0, 80), touch: TOUCH, webgl2: renderer.capabilities.isWebGL2 });
    window.__mq = { GFX, TIER, sun, scene, camera, renderer, THREE, state: () => state, GW, SAMMI, talkSammi, stadiumH, dash, ROOMS, enterRoom, RN, NET_Q, closeTodo, leaveInsideNow, GOLF, SWP, HM, smartAim, slopeAt, demH, bounceIn, rollStep, holeMapOpen, drawHoleMap, golfUpdate, golfBegin, golfChoice, golfSwing, golfHit, golfNext, golfHole, golfCard, courseH, golfLie, GD: () => GD, mapHits: () => MAPHITS, closeMap, inter: () => interactables, nearAct: () => nearAct, BIZ_AT_ALL: () => BIZ_AT, updateGame, TOUR, startDelivery, dash, FRONTS, SLED, FEED, squirrels, feedSquirrels, landmarks, ROOMS, enterRoom, exitRoom, RICKS, BIZ_AT, ricksChoice, joinLine, skipLine, enterRicks, exitRicks, startDash, dash, openRockPaint, closeRockPaint, npcs, deef, talkDeef, mState, audio, getPlay: () => play, players, nextPlay, cycleFF, rushState: rush, ready: true, trees: nt, solids: solids.length, teleport, cam, me, openMap, game, setupPlay, endGame, rush };
  } catch (err) {
    note.textContent = 'Could not start: ' + (err && err.message || err) + '. Try reloading or a newer browser.';
    console.error(err); window.__mq = { error: String(err) };
  }
}

// ---------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------
const clockT = new THREE.Clock(); let acc = 0, hudT = 0, clockTick = 0, visT = 0, titleT = 0, lastInside = false;
function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, clockT.getDelta()); const t = clockT.elapsedTime;
  if (!D || !me.mesh) { renderer.render(scene, camera); return; }
  sky.position.copy(camera.position); skyU.uTime.value = t;
  if (cube) { cube.rotation.set(Math.atan(Math.SQRT1_2), cube.rotation.y + cubeSpin * dt, Math.PI / 4, 'YXZ'); cubeSpin *= Math.exp(-dt * 0.6); cube.rotation.order = 'YXZ'; }
  { const here = state !== 'play' || Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z) < 300;
    if (state === 'play' && here && !game.here) { if (!game.seen && game.final <= 0) { game.seen = true; restartQuarter(); } else if (game.final <= 0) setupPlay(game.i, true); }
    if (state === 'play') game.here = here;
    if (here) { const n = game.speed || 1; for (let i = 0; i < n; i++) updateGame(dt); } }
  if (crowdCheer > 0) crowdCheer = Math.max(0, crowdCheer - dt);
  for (const m of crowdMats) if (m.userData.sh) { m.userData.sh.uniforms.uTime.value = t; m.userData.sh.uniforms.uCheer.value = Math.min(1, crowdCheer); }
  if ((clockTick -= dt) < 0) { clockTick = 0.5; drawBoard(); }
  if (state === 'title' || state === 'custom') {
    titleT += dt;
    if (state === 'custom') { const p = me.pos; me.mesh.position.set(p.x, p.y + 0.13, p.z); me.mesh.rotation.y = Math.PI + Math.sin(t * 0.6) * 0.5; animatePerson(me.mesh, 0, dt, 'walk'); const off = innerWidth < 900 ? 1.3 : 0.9; camera.position.set(p.x + off * 0.6, p.y + 1.5, p.z - 3.8); camera.lookAt(p.x + off, p.y + 1.0, p.z); if (nameTag) nameTag.position.set(p.x, p.y + 2.3, p.z); }
    else {
      // flyover: alternate the Diag/Burton Tower and the Big House
      const seg = Math.floor(titleT / 14) % 2, k = (titleT % 14) / 14;
      const c = seg ? { x: ST.x, z: ST.z, r: 230, h: 95 } : { x: -20, z: -120, r: 260, h: 120 };
      const a = (seg ? 0.6 : 2.3) + k * 0.9;
      camera.position.set(c.x + Math.sin(a) * c.r, c.h, c.z + Math.cos(a) * c.r); camera.lookAt(c.x, seg ? 5 : 30, c.z);
      me.mesh.position.set(me.pos.x, 0.13, me.pos.z);
    }
    updateSnow(dt, t); updateChunkVis();
    governor(state === 'title'); draw(); return;
  }
  if (state === 'play' && !mapView.open) {
    updatePlayer(dt);
    updateDash(dt);
  }
  updateCamera(dt); updateSun(); updateSnow(dt, t); updateSquirrels(dt); updateTour(dt); updateNPCs(dt); updateRicks(dt, t); updateRooms(dt, t); golfUpdate(dt); updateSnowballs(dt); updateBells(dt);
  if ((visT -= dt) < 0) { visT = 0.4; updateChunkVis(); }
  if ((hudT -= dt) < 0) {
    hudT = 0.25; updateFFUI();
    const pl = placeAt(me.pos.x, me.pos.z), dist = districtAt(me.pos.x, me.pos.z);
    { const ins = insideName(), lb = $('#leaveBtn'); if (ins) { $('#locA').textContent = ins; $('#locB').textContent = 'Inside · ' + districtAt(mapPos().x, mapPos().z); } else { if (onCourse(me.pos.x, me.pos.z) || GOLF.on) { $('#locA').textContent = 'U-M Golf Course'; $('#locB').textContent = GOLF.on ? 'Hole ' + GD.holes[GOLF.hole].n + ' · Par ' + GD.holes[GOLF.hole].par : 'Athletic Campus'; } else { $('#locA').textContent = (pl === 'Pi Kappa Alpha' ? 'Frat House' : pl) || dist; $('#locB').textContent = pl ? dist : 'Ann Arbor, Michigan'; } }
      { const ra = $('#roomActs'), acts = (ROOMS.cur && ROOMS.cur.actions && state === 'play') ? ROOMS.cur.actions() : [], key = acts.map(a => a[0]).join('|'); if (ra.dataset.k !== key) { ra.dataset.k = key; ra.innerHTML = ''; for (const [l, fn] of acts) { const b = document.createElement('button'); b.textContent = l; b.onclick = fn; ra.appendChild(b); } } }
      lb.classList.toggle('hide', !ins || state !== 'play'); if (ins) { const t = '⟵ Leave ' + ins; if (lb.textContent !== t) lb.textContent = t; } }
    { const cr = curRoom(), area = cr ? (cr.id || "Rick's American Cafe") : (pl || dist); if (area !== AN.pend) { AN.pend = area; AN.pendT = 0; } else if ((AN.pendT += 0.25) >= 3 && AN.area !== area) { AN.area = area; track('area_entered', { area, district: cr ? 'Inside' : dist }); } }
    { const bp = $('#buzz'), L = Math.ceil(BUZZ.lvl - 0.05); bp.classList.toggle('hide', BUZZ.lvl < 0.1); if (BUZZ.lvl >= 0.1) { const t = '🍺 ' + ['Sober', 'Tipsy', 'Buzzed', 'Wobbly', 'Drunk', 'Very drunk'][Math.max(0, Math.min(5, L))]; if ($('#buzzLvl').textContent !== t) $('#buzzLvl').textContent = t; } const bl = BUZZ.lvl > 2.5 ? ((BUZZ.lvl - 2.5) * 0.6).toFixed(2) + 'px' : ''; const f = bl ? 'blur(' + bl + ') saturate(' + (1 + BUZZ.lvl * 0.08).toFixed(2) + ')' : ''; if (canvas.style.filter !== f) canvas.style.filter = f; }
    updateClock(); updateMission(); if ($('#cash').textContent !== '$' + cash) $('#cash').textContent = '$' + cash; drawMini(); audio.update(Math.hypot(me.pos.x - ST.x, me.pos.z - ST.z));
    if (clocks.length && Math.floor(t) % 30 === 0) clocks.forEach(drawClock);
    // interactions
    nearAct = null; let hint = '';
    { let bd = 1e9; for (const it of interactables) { const d = Math.hypot(me.pos.x - it.x, me.pos.z - it.z); if (d < it.r && (it.anyY ? me.pos.y > 0.8 : Math.abs(me.pos.y - stadiumH(it.x, it.z)) < 3) && (it.anyY ? 1e6 : d) < bd) { bd = it.anyY ? 1e6 : d; nearAct = it; } } }
    const bikeNear = !me.onBike && me.bikeOut && me.bike.position.distanceTo(me.pos) < 3;
    if (me.onBike) hint = (TOUCH ? '<kbd>Bike</kbd>' : '<kbd>E</kbd>') + 'Get off';
    else if (bikeNear) hint = (TOUCH ? '<kbd>Bike</kbd>' : '<kbd>E</kbd>') + 'Ride';
    else if (nearAct && !(dash.on && nearAct.label.startsWith('Start'))) hint = (TOUCH ? '<kbd>Use</kbd>' : '<kbd>E</kbd>') + nearAct.label;
    const onM = Math.hypot(me.pos.x + 1, me.pos.z - 6.2) < 2.6 && me.pos.y < 1;
    if (onM && !lastInside) interactables[0].onEnter(); lastInside = onM;
    $('#hint').innerHTML = hint; $('#hint').classList.toggle('on', !!hint);
  }
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('#toast').classList.remove('on'); }
  governor(state === 'play'); draw();
}
camera.position.set(200, 120, 200); camera.lookAt(0, 0, 0);
requestAnimationFrame(frame);
boot();
