import * as THREE from 'three';
import { Planet } from '../planet/planet.js';
import { HabitatView, DAY_LENGTH } from '../render/habitat.js';
import { SwarmView } from '../render/swarm.js';
import { createStarfield } from '../render/starfield.js';
import { glowTexture } from '../render/sunGlow.js';
import { HABITAT, hullContact } from '../universe/habitat.js';
import { nearestPanel } from '../universe/swarm.js';
import { CRATER_DEFAULT, DEFAULT_TERRAIN } from '../terrain/terrainFn.js';
import { loadMap, loadMaps, mapNamesOf } from '../terrain/maps.js';
import { geoToLocal, localToGeo } from '../terrain/geo.js';
import { FreeCamera } from './freeCamera.js';
import { buildPanel } from './panel.js';
import {
  PLANET_TYPES, TYPE_LABEL, STAR_CLASSES, SUN_RADIUS, AU, AIR_DEFAULT, CLOUDS_DEFAULT, GAS_DEFAULT, ringsDefault,
  presetList, planetBase, withKey, starClass, swarmDef, habitatDefs,
} from './subjects.js';

// 見た目の確認用ビューアー (docs/design-viewer.md)。惑星・恒星・オニール・シリンダーを、ゲームと同じクラスで描き、
// パラメータを変えて作り直す。カメラは自由に動かせる (freeCamera.js)。

const STORE = 'starwake-viewer';
const REBUILD_DELAY = 250; // パラメータを変えてから作り直すまで (ms)
const DEG = Math.PI / 180;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const DEFAULTS = {
  subject: 'planet',
  view: { fov: 62, exposure: 0.8, timeSpeed: 0, follow: true, under: false, wire: false },
  sun: { az: 40, el: 25, cls: 'G', lum: 1, dist: 1 },
  planet: { preset: '', type: 'terran', seed: 1, radiusKm: 400, scale: 'game', spin: 0, def: null },
  star: { cls: 'G', radius: 1, color: [1, 0.96, 0.86], lum: 1, swarm: true, coverage: 0.5, swarmRadius: 40, swarmSeed: 7 },
  habitat: { seed: 1, hour: 10, spin: true, interior: 'auto' },
};

/** 保存した設定を読む。項目が足りなければ初期値で埋める。 */
function loadState() {
  const s = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (saved) {
      if (saved.subject) s.subject = saved.subject;
      for (const k of ['view', 'sun', 'planet', 'star', 'habitat']) Object.assign(s[k], saved[k] || {});
    }
  } catch (err) {
    console.warn('保存した設定を読めなかった:', err);
  }
  return s;
}

// ---------------------------------------------------------------- 描画の準備

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2e14);
scene.add(camera);

const starfield = createStarfield();
scene.add(starfield);
const sun = new THREE.Mesh(
  new THREE.SphereGeometry(SUN_RADIUS, 48, 24),
  new THREE.MeshBasicMaterial({ color: 0xfff4dc, toneMapped: false }),
);
const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
  map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
}));
scene.add(sun, sunGlow);
const sunLight = new THREE.DirectionalLight(0xfff2e0, 3.2);
const ambient = new THREE.HemisphereLight(0x7f95c0, 0x1a1c28, 0.8);
scene.add(sunLight, ambient);

const state = loadState();
const cam = new FreeCamera();
cam.attach(canvas);

let planet = null; // 惑星 (Planet)
let swarm = null; // ダイソン・スウォーム (SwarmView)
let habitats = []; // オニール・シリンダー (HabitatView × 2)
let subjectApi = null; // カメラに渡す窓口 (upAt, distance, orbitRadius, clamp)
let buildToken = 0;
let simTime = 0;
let loading = '';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qOld = new THREE.Quaternion();
const _sunWorld = new THREE.Vector3();
const _sunLocal = new THREE.Vector3();

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch (err) {
    console.warn('設定を保存できなかった:', err);
  }
}

// ---------------------------------------------------------------- 対象を作る・捨てる

function disposeSubject() {
  if (planet) {
    scene.remove(planet.group);
    planet.dispose();
    planet = null;
  }
  if (swarm) {
    scene.remove(swarm.group);
    swarm.dispose();
    swarm = null;
  }
  for (const h of habitats) {
    scene.remove(h.group);
    h.dispose();
  }
  habitats = [];
  subjectApi = null;
}

/** 惑星の定義を基本の値から作り直す (細かい値は初期値に戻る)。 */
function resetPlanetDef() {
  state.planet.def = planetBase(state.planet);
}

/** 今の設定で対象を作り直す。resetCamera: カメラを対象の全体が見える所へ戻す */
async function rebuild(resetCamera = false) {
  const token = ++buildToken;
  const s = state.subject;
  if (s === 'planet') {
    if (!state.planet.def) resetPlanetDef();
    const def = withKey(structuredClone(state.planet.def));
    // 本物の地形のマップと夜の街明かりは、作る前に読み込む (src/main.js の preloadMaps と同じ)。
    // 読めなかったマップは maps.js が覚えていて、Planet がノイズの地形で作る
    const names = mapNamesOf(def.terrain);
    if (names.length || def.nightLights) {
      loading = '地形データを読み込み中…';
      await loadMaps(names).catch((err) => console.error('マップを読み込めなかった:', err));
      if (def.nightLights) await loadMap(def.nightLights).catch((err) => console.error(err));
      loading = '';
      if (token !== buildToken) return; // 読んでいる間に別の作り直しが始まった
    }
    disposeSubject();
    planet = new Planet(def, 22 * state.sun.lum);
    planet.lod.material.wireframe = state.view.wire;
    scene.add(planet.group);
    subjectApi = planetApi(planet);
  } else if (s === 'star') {
    disposeSubject();
    const R = state.star.radius * SUN_RADIUS;
    if (state.star.swarm) {
      const def = swarmDef({ seed: state.star.swarmSeed, coverage: state.star.coverage, radiusK: state.star.swarmRadius }, R);
      swarm = new SwarmView(def, state.star.color);
      scene.add(swarm.group);
    }
    subjectApi = starApi();
  } else {
    disposeSubject();
    habitats = habitatDefs(state.habitat.seed).map((d) => new HabitatView(d));
    for (const h of habitats) scene.add(h.group);
    subjectApi = habitatApi();
  }
  if (resetCamera) resetView();
  refreshDefText();
}

let rebuildTimer = 0;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => rebuild(false), REBUILD_DELAY);
}

// ---------------------------------------------------------------- カメラの窓口

const Y = new THREE.Vector3(0, 1, 0);

/** 惑星: 真上は中心から外向き。地面より下へは行かない (設定で外せる)。 */
function planetApi(p) {
  return {
    orbitRadius: p.radius,
    upAt: (pos, out) => (pos.lengthSq() > 1 ? p.upAt(pos, out) : out.copy(Y)),
    distance: (pos) => (p.gas ? pos.length() - p.radius : Math.abs(p.heightAbove(pos))),
    clamp(pos) {
      if (state.view.under) return;
      if (p.gas) {
        if (pos.length() < p.radius + 10) pos.setLength(p.radius + 10);
        return;
      }
      const h = p.heightAbove(pos);
      if (h < 1.5) pos.setLength(pos.length() + 1.5 - h);
    },
  };
}

/** 恒星: 真上は中心から外向き。スウォームがあれば、いちばん近いパネルまでの距離でも速さを決める。 */
function starApi() {
  const R = state.star.radius * SUN_RADIUS;
  return {
    orbitRadius: R,
    upAt: (pos, out) => (pos.lengthSq() > 1 ? out.copy(pos).normalize() : out.copy(Y)),
    distance(pos) {
      let d = pos.length() - R;
      if (swarm) {
        const hit = nearestPanel(swarm.def, swarm.panels, pos.x, pos.y, pos.z);
        if (hit) d = Math.min(d, Math.max(hit.surface, swarm.def.thickness));
      }
      return d;
    },
    clamp(pos) {
      if (!state.view.under && pos.length() < R * 1.001) pos.setLength(R * 1.001);
    },
  };
}

/** カメラにいちばん近いシリンダーと、そのローカル座標でのカメラの位置。 */
function nearestHabitat(pos) {
  let best = null, bestD = Infinity;
  for (const h of habitats) {
    const local = h.toLocal(pos, new THREE.Vector3());
    const c = hullContact(h.def, local.x, local.y, local.z);
    const inside = Math.hypot(local.x, local.z) < h.def.radius && Math.abs(local.y) < h.def.length / 2;
    const d = inside ? -1 : c.distance;
    if (d < bestD) { bestD = d; best = { h, local, inside, distance: c.distance }; }
  }
  return best;
}

/** オニール・シリンダー: 中では真上は軸の方、外では軸 (+Y)。 */
function habitatApi() {
  return {
    orbitRadius: HABITAT.length / 2,
    upAt(pos, out) {
      const n = nearestHabitat(pos);
      if (n && n.inside) return n.h.upAt(n.local, out).applyQuaternion(n.h.quat);
      return out.copy(Y);
    },
    distance(pos) {
      const n = nearestHabitat(pos);
      if (!n) return pos.length();
      return n.inside ? Math.abs(n.h.heightAbove(n.local)) : Math.max(5, n.distance);
    },
    clamp(pos) {
      if (state.view.under) return;
      const n = nearestHabitat(pos);
      if (!n || !n.inside) return;
      const h = n.h.heightAbove(n.local);
      if (h < 1.5) pos.addScaledVector(n.h.upAt(n.local, _v2).applyQuaternion(n.h.quat), 1.5 - h);
    },
  };
}

/** カメラを、対象の全体が見える所へ戻す。 */
function resetView() {
  if (!subjectApi) return;
  const dir = new THREE.Vector3(0.62, 0.32, 0.72);
  if (state.subject === 'planet') cam.lookFrom(dir, subjectApi.orbitRadius * 1.6, subjectApi);
  else if (state.subject === 'star') {
    const k = swarm ? swarm.def.radius / subjectApi.orbitRadius * 1.6 : 3;
    cam.lookFrom(dir, subjectApi.orbitRadius * k, subjectApi);
  } else cam.lookFrom(new THREE.Vector3(1, 0.35, 0.9), 30000, subjectApi);
}

/** 惑星の、カメラの真下の地表 (高さ alt) へ降りる。 */
function dropToSurface(alt = 300) {
  if (!planet || planet.gas) return;
  const p = planet.surfacePoint(cam.pos, alt, new THREE.Vector3());
  cam.setMode('fly', subjectApi);
  cam.placeAt(p, 0, -0.12, subjectApi);
  cam.speedMul = 1;
}

/** 恒星の向きを、カメラの真上へ向け直す (惑星のローカル座標から世界座標へ直す)。 */
function sunOverhead() {
  if (!subjectApi) return;
  const up = subjectApi.upAt(cam.pos, _v);
  if (planet) up.applyQuaternion(planet.quat);
  state.sun.el = Math.asin(clamp(up.y, -1, 1)) / DEG;
  state.sun.az = Math.atan2(up.x, up.z) / DEG;
  save();
  refreshPanel();
}

// ---------------------------------------------------------------- 毎フレーム

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  starfield.material.uniforms.uPixelRatio.value = renderer.getPixelRatio();
}
window.addEventListener('resize', resize);
resize();

/** 恒星の見た目 (色・大きさ) を置く。pos: 描画座標での位置 */
function placeSun(pos, radius, color) {
  sun.position.copy(pos);
  sun.scale.setScalar(radius / SUN_RADIUS);
  sun.material.color.setRGB(color[0], color[1], color[2]);
  sunGlow.position.copy(pos);
  sunGlow.scale.setScalar(radius * 40);
  sunGlow.material.color.copy(sun.material.color);
  sunLight.color.setRGB(0.5 + 0.5 * color[0], 0.5 + 0.5 * color[1], 0.5 + 0.5 * color[2]);
}

function sunDirWorld(out) {
  const az = state.sun.az * DEG, el = state.sun.el * DEG;
  return out.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
}

let fps = 60;
let last = performance.now();
let infoTimer = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(dt, 1e-4) - fps) * 0.05;
  simTime += dt * state.view.timeSpeed;

  camera.fov = state.view.fov;
  camera.updateProjectionMatrix();
  renderer.toneMappingExposure = state.view.exposure;

  if (subjectApi) {
    if (planet) planetFrame(dt);
    else if (state.subject === 'star') starFrame(dt);
    else habitatFrame(dt);
  }
  camera.quaternion.copy(cam.quat);
  renderer.render(scene, camera);

  infoTimer -= dt;
  if (infoTimer <= 0) {
    infoTimer = 0.25;
    updateInfo();
  }
}

function planetFrame(dt) {
  const p = planet;
  // 自転。カメラを自転に合わせないときは、カメラを宇宙に止めたまま惑星を回す
  _qOld.copy(p.quat);
  p.rotationPhase = (p.def.rotationPhase ?? 0) + state.planet.spin * DEG;
  p.updateRotation(simTime);
  if (!state.view.follow) {
    _q.copy(p.quat).invert().multiply(_qOld); // 古い向きのローカル座標 → 新しい向きのローカル座標
    cam.pos.applyQuaternion(_q);
    cam.quat.premultiply(_q);
    cam.orbitDir.applyQuaternion(_q);
  }
  cam.update(dt, subjectApi);

  // 描画はカメラが原点、惑星のローカル座標の向きのまま (ゲームが惑星の座標系にいるときと同じ)
  const qInv = _q.copy(p.quat).invert();
  sunDirWorld(_sunWorld);
  _sunLocal.copy(_sunWorld).applyQuaternion(qInv);
  starfield.quaternion.copy(qInv);
  p.group.position.copy(cam.pos).negate();
  p.group.quaternion.identity();
  const lum = state.sun.lum;
  p.uniforms.uSunI.value = (p.def.atmosphere && p.def.atmosphere.sunIntensity ? p.def.atmosphere.sunIntensity : 22) * lum;
  p.updateRender(cam.pos, _sunLocal);

  const c = starClass(state.sun.cls);
  const dist = state.sun.dist * AU;
  placeSun(_v.copy(_sunLocal).multiplyScalar(dist).sub(cam.pos), c.radius * SUN_RADIUS, c.color);
  sunLight.position.copy(_sunLocal);
  sunLight.intensity = 3.2 * Math.sqrt(lum);
  ambient.intensity = 0.8;

  // 昼の大気の中では星が見えなくなる (game.js と同じ)
  const r = cam.pos.length();
  const density = p.densityAt(r - p.radius);
  const sunUp = cam.pos.dot(_sunLocal) / Math.max(r, 1);
  starfield.material.uniforms.uFade.value = 1 - clamp(density * 8, 0, 1) * clamp(sunUp * 4 + 0.6, 0, 1);
}

function starFrame(dt) {
  cam.update(dt, subjectApi);
  starfield.quaternion.identity();
  starfield.material.uniforms.uFade.value = 1;
  const st = state.star;
  const R = st.radius * SUN_RADIUS;
  // スウォームの外から見ると、恒星はパネルにさえぎられて暗く赤い (game.js と同じ)
  let dim = 1;
  if (swarm) {
    const def = swarm.def;
    const out = clamp((cam.pos.length() - def.radius * 0.98) / (def.radius * 0.2), 0, 1);
    dim = 1 - 0.8 * def.coverage * out;
    const hit = nearestPanel(def, swarm.panels, cam.pos.x, cam.pos.y, cam.pos.z);
    swarm.update(cam.pos, hit ? hit.surface : cam.pos.length() * 0.1);
    swarm.group.position.copy(swarm.anchor).sub(cam.pos);
    swarm.group.quaternion.identity();
    const u = swarm.material.uniforms;
    u.uSunPos.value.copy(cam.pos).negate();
    u.uSunI.value = 1.6 * Math.sqrt(st.lum);
    u.uStarColor.value.set(...st.color);
    const pu = swarm.pointMaterial.uniforms;
    pu.uPxScale.value = window.innerHeight / 2 / Math.tan((camera.fov * DEG) / 2);
    pu.uPixelRatio.value = renderer.getPixelRatio();
  }
  const red = 1 - dim;
  const c = st.color;
  placeSun(_v.copy(cam.pos).negate(), R, [c[0] * dim, c[1] * dim * (1 - red * 0.5), c[2] * dim * (1 - red * 0.8)]);
  sunLight.position.copy(cam.pos).negate().normalize();
  sunLight.intensity = 3.2 * Math.sqrt(st.lum);
}

function habitatFrame(dt) {
  const hs = state.habitat;
  const t = simTime + (hs.hour / 24 - 0.3) * DAY_LENGTH; // habitat.js の updateDay: 位相 0.5 が正午
  for (const h of habitats) {
    if (!hs.spin && !h.frozen) h.freeze();
    else if (hs.spin && h.frozen) h.unfreeze(t);
    h.updateRotation(t);
  }
  cam.update(dt, subjectApi);
  starfield.quaternion.identity();
  starfield.material.uniforms.uFade.value = 1;
  // 恒星は軸の先 (+Y) の 1 天文単位にある (ゲームでも軸は恒星を向く)
  const c = starClass(state.sun.cls);
  placeSun(_v.set(0, AU, 0).sub(cam.pos), c.radius * SUN_RADIUS, c.color);
  sunLight.position.set(0, 1, 0);
  sunLight.intensity = 3.2 * Math.sqrt(state.sun.lum);
  ambient.intensity = 0.8;
  const near = nearestHabitat(cam.pos);
  for (const h of habitats) {
    h.group.position.copy(h.pos).sub(cam.pos);
    h.group.quaternion.copy(h.quat);
    const inside = near && near.h === h && near.inside;
    h.interior.visible = hs.interior === 'on' || (hs.interior === 'auto' && (inside || h.nearPort(cam.pos)));
    if (h.interior.visible) h.updateInterior(h.toLocal(cam.pos, _v2), h.group.quaternion);
  }
  // 中では、向かいの窓から差し込む鏡の光で照らす (game.js と同じ)
  if (near && near.inside) {
    near.h.lightDirAt(near.local, sunLight.position).applyQuaternion(near.h.quat);
    sunLight.intensity = 2.4 * near.h.day;
    ambient.intensity = 0.12 + 0.58 * near.h.day;
  }
}

// ---------------------------------------------------------------- 情報の表示

const infoEl = document.getElementById('info');

/** 距離を読みやすい単位で。 */
function fmtDist(m) {
  const a = Math.abs(m);
  if (a < 1e4) return `${m.toFixed(a < 100 ? 1 : 0)} m`;
  if (a < 1e9) return `${(m / 1000).toFixed(a < 1e6 ? 2 : 0)} km`;
  return `${(m / AU).toFixed(4)} AU`;
}

function updateInfo() {
  const lines = [];
  if (loading) lines.push(loading);
  lines.push(`カメラ: ${cam.mode === 'fly' ? '自由飛行' : '周回'}   速さ ${fmtDist(cam.speed)}/s  (倍率 ×${cam.speedMul.toPrecision(3)})`);
  if (planet) {
    const p = planet;
    const g = localToGeo(cam.pos.x, cam.pos.y, cam.pos.z);
    lines.push(`${p.name}  R = ${fmtDist(p.radius)}`);
    if (!p.gas) lines.push(`地面から ${fmtDist(p.heightAbove(cam.pos))}   海面から ${fmtDist(p.seaLevelAt(cam.pos))}`);
    else lines.push(`雲の頂きから ${fmtDist(p.seaLevelAt(cam.pos))}`);
    lines.push(`緯度 ${g.lat.toFixed(3)}°  経度 ${g.lon.toFixed(3)}°`);
    lines.push(`チャンク ${p.lod.visibleCount} / ${p.lod.meshCount}   岩と木 ${p.scatter ? p.scatter.count : 0} (木 ${p.scatter ? p.scatter.trees : 0})`);
  } else if (state.subject === 'star') {
    lines.push(`恒星の表面から ${fmtDist(cam.pos.length() - state.star.radius * SUN_RADIUS)}`);
    if (swarm) lines.push(`スウォーム: 半径 ${fmtDist(swarm.def.radius)}  パネル ${swarm.def.count} 枚 (1枚 ${fmtDist(swarm.def.panel)})`);
  } else if (habitats.length) {
    const n = nearestHabitat(cam.pos);
    if (n) lines.push(n.inside ? `${n.h.name} の中   地面から ${fmtDist(n.h.heightAbove(n.local))}`
      : `${n.h.name} の外壁から ${fmtDist(n.distance)}`);
    lines.push(`昼の明るさ ${habitats[0].day.toFixed(2)}`);
  }
  lines.push(`FPS ${Math.round(fps)}`);
  infoEl.textContent = lines.join('\n');
}

// ---------------------------------------------------------------- 操作パネル

const panelEl = document.getElementById('panel');
const defText = document.getElementById('defText');
let refreshPanel = () => {};

/** 天体の定義の欄を今の定義に合わせる。 */
function refreshDefText() {
  if (!defText) return;
  defText.value = state.subject === 'planet' && state.planet.def ? JSON.stringify(state.planet.def, null, 1) : '';
}

/** 惑星の定義の中の値 (path は 'terrain.cAmp' のような形) を読み書きする項目を作る。 */
function defRange(path, label, opts = {}) {
  const keys = path.split('.');
  const parent = () => keys.slice(0, -1).reduce((o, k) => (o ? o[k] : undefined), state.planet.def);
  const last = keys[keys.length - 1];
  const scale = opts.scale ?? 1;
  return {
    kind: 'range', label, ...opts,
    get: () => {
      const o = parent();
      const v = o ? o[last] : undefined;
      return (v ?? (typeof opts.fallback === 'function' ? opts.fallback() : opts.fallback ?? 0)) / scale;
    },
    set: (v) => {
      const o = parent();
      if (o) o[last] = v * scale;
    },
    rebuild: true,
  };
}

/** 惑星の定義の中の [r, g, b] を読み書きする項目。kind: 'color' | 'vec3' */
function defVec(path, label, kind = 'color', opts = {}) {
  const keys = path.split('.');
  const parent = () => keys.slice(0, -1).reduce((o, k) => (o ? o[k] : undefined), state.planet.def);
  const last = keys[keys.length - 1];
  const scale = opts.scale ?? 1;
  return {
    kind, label, ...opts,
    get: () => {
      const o = parent();
      return ((o && o[last]) || opts.fallback || [1, 1, 1]).map((x) => x / scale);
    },
    set: (v) => {
      const o = parent();
      if (o) o[last] = v.map((x) => x * scale);
    },
    rebuild: true,
  };
}

/** 定義の中の部分 (大気・雲・環など) を付けたり外したりする項目。 */
const removed = {};
function defToggle(key, label, make) {
  return {
    kind: 'check', label,
    get: () => !!state.planet.def[key],
    set: (on) => {
      const d = state.planet.def;
      if (on) d[key] = removed[key] || make();
      else {
        removed[key] = d[key];
        d[key] = null;
      }
    },
    rebuild: true, rebuildPanel: true,
  };
}

function planetItems() {
  const P = state.planet;
  const d = P.def;
  const R = d.radius;
  const T = d.terrain || {};
  const type = T.type || d.type;
  const big = (v, min) => Math.max(min, Math.abs(v || 0) * 3);
  const basic = (key, label, extra) => ({ ...extra, key, label, get: () => P[key], set: (v) => { P[key] = v; }, basic: true });
  const items = [
    {
      kind: 'section', label: '惑星', items: [
        basic('preset', 'プリセット', { kind: 'select', options: [['', '(自分で作る)'], ...presetList()] }),
        basic('type', '種類', {
          kind: 'select', options: PLANET_TYPES.map((t) => [t, `${TYPE_LABEL[t]} (${t})`]),
        }),
        basic('seed', '種', { kind: 'range', min: 1, max: 9999, step: 1, digits: 0 }),
        basic('radiusKm', '半径', { kind: 'range', min: 20, max: 8000, log: true, unit: 'km' }),
        basic('scale', '縮尺', { kind: 'select', options: [['game', 'ゲーム用'], ['real', '実寸 (×16)']] }),
        { kind: 'button', label: '種をランダムに', onClick: () => { P.seed = 1 + Math.floor(Math.random() * 9999); P.preset = ''; changeBasic(); } },
        { kind: 'button', label: '細かい値を初期値に戻す', onClick: () => changeBasic() },
        { kind: 'note', text: '種類・種・半径・縮尺・プリセットを変えると、細かい値は初期値に戻る。' },
      ],
    },
  ];
  if (!d.gas) {
    items.push({
      kind: 'section', label: '地形', items: [
        defRange('terrain.land', '陸の多さ', { min: -0.4, max: 0.9, step: 0.01, fallback: DEFAULT_TERRAIN.land }),
        defRange('terrain.cAmp', '大陸の高さ', { min: 0, max: big(T.cAmp, 8000), unit: 'm', fallback: DEFAULT_TERRAIN.cAmp }),
        defRange('terrain.mAmp', '山脈の高さ', { min: 0, max: big(T.mAmp, 15000), unit: 'm', fallback: DEFAULT_TERRAIN.mAmp }),
        defRange('terrain.hAmp', '丘の高さ', { min: 0, max: big(T.hAmp, 1500), unit: 'm', fallback: DEFAULT_TERRAIN.hAmp }),
        defRange('terrain.craters', 'クレーター', { min: 0, max: 3, step: 0.05, fallback: () => CRATER_DEFAULT[type] ?? 0 }),
        defRange('terrain.canyons', '渓谷', { min: 0, max: 3, step: 0.05, fallback: 1 }),
        defRange('terrain.mesas', '台地', { min: 0, max: 3, step: 0.05, fallback: 1 }),
        defVec('terrain.tint', '色合い (掛け算)', 'vec3', { step: 0.01, digits: 2 }),
        T.maps ? defRange('terrain.heightScale', 'マップの標高の倍率', { min: 0, max: 3, step: 0.01, fallback: 1 }) : null,
        defRange('detailScale', '細かさの倍率', { min: 1, max: 32, step: 0.5, fallback: 1 }),
        { kind: 'note', text: '渓谷・台地は種類ごとに設定がある (terrainFn.js の CLIFFS)。マップを使う天体では作らない。' },
      ],
    });
  } else {
    const bands = d.gas.bands;
    items.push({
      kind: 'section', label: 'ガスの縞', items: [
        defRange('gas.count', '縞の数', { min: 1, max: 40, step: 1, digits: 0 }),
        ...bands.map((_, i) => defVec(`gas.bands.${i}`, `色 ${i + 1}`)),
        { kind: 'button', label: '色を足す', onClick: () => { bands.push([...bands[bands.length - 1]]); planetChanged(true); } },
        bands.length > 2 ? { kind: 'button', label: '色を減らす', onClick: () => { bands.pop(); planetChanged(true); } } : null,
      ],
    });
  }
  const air = d.atmosphere;
  items.push({
    kind: 'section', label: '大気', open: false, items: [
      defToggle('atmosphere', '大気がある', () => ({ ...AIR_DEFAULT })),
      ...(air ? [
        defRange('atmosphere.surfaceDensity', '地表の密度', { min: 0.01, max: 6, log: true, unit: 'kg/m³' }),
        defRange('atmosphere.height', '大気の厚さ', { min: 5, max: 400, log: true, unit: 'km', scale: 1000 }),
        defRange('atmosphere.scaleHeightR', 'スケールハイト (散乱)', { min: 500, max: 50000, log: true, unit: 'm' }),
        defRange('atmosphere.scaleHeightM', 'スケールハイト (もや)', { min: 200, max: 20000, log: true, unit: 'm' }),
        defVec('atmosphere.betaR', '散乱の強さ RGB (×10⁻⁶)', 'vec3', { scale: 1e-6, step: 0.1, digits: 2 }),
        defRange('atmosphere.betaM', 'もやの強さ (×10⁻⁶)', { min: 0, max: 60, scale: 1e-6, step: 0.1 }),
      ] : []),
      defVec('skyLight', '空の光 (地表の影の色)'),
    ],
  });
  items.push({
    kind: 'section', label: '雲・環', open: false, items: [
      defToggle('clouds', '雲の層', () => ({ ...CLOUDS_DEFAULT })),
      ...(d.clouds ? [
        defRange('clouds.cover', '雲の量', { min: 0, max: 1, step: 0.01 }),
        defRange('clouds.altitude', '雲の高さ', { min: 200, max: 30000, log: true, unit: 'm' }),
      ] : []),
      defToggle('rings', '環', () => ringsDefault(R)),
      ...(d.rings ? [
        defRange('rings.inner', '環の内側', { min: 1.02, max: 6, step: 0.01, scale: R, unit: '× 半径' }),
        defRange('rings.outer', '環の外側', { min: 1.05, max: 8, step: 0.01, scale: R, unit: '× 半径' }),
        defVec('rings.color', '環の色'),
      ] : []),
      !d.gas ? null : { kind: 'note', text: 'ガス巨星の雲の層は縞の色で描く。' },
    ],
  });
  items.push({
    kind: 'section', label: '自転', open: false, items: [
      defRange('rotationPeriod', '自転の周期', { min: 600, max: 1e7, log: true, unit: '秒' }),
      defRange('axialTilt', '自転軸の傾き', { min: 0, max: 180, step: 0.5, scale: DEG, unit: '°' }),
      { kind: 'range', label: '自転の角度', min: -180, max: 180, step: 0.5, unit: '°', get: () => P.spin, set: (v) => { P.spin = v; } },
    ],
  });
  return items;
}

function starItems() {
  const S = state.star;
  const live = (key, label, extra) => ({ ...extra, label, get: () => S[key], set: (v) => { S[key] = v; } });
  return [
    {
      kind: 'section', label: '恒星', items: [
        {
          kind: 'select', label: '種類', options: STAR_CLASSES.map((c) => [c.cls, `${c.cls} ${c.label}`]),
          get: () => S.cls,
          set: (v) => {
            const c = starClass(v);
            Object.assign(S, { cls: v, radius: c.radius, color: [...c.color], lum: c.lum });
          },
          rebuild: true, refresh: true,
        },
        live('radius', '半径', { kind: 'range', min: 0.05, max: 100, log: true, unit: '× 太陽', rebuild: true }),
        live('color', '色', { kind: 'color' }),
        live('lum', '明るさ', { kind: 'range', min: 0.05, max: 5, log: true }),
      ],
    },
    {
      kind: 'section', label: 'ダイソン・スウォーム', items: [
        live('swarm', 'スウォームがある', { kind: 'check', rebuild: true }),
        live('coverage', '被覆率', { kind: 'range', min: 0.02, max: 0.9, step: 0.01, rebuild: true }),
        live('swarmRadius', '帯の半径', { kind: 'range', min: 3, max: 400, log: true, unit: '× 恒星', rebuild: true }),
        live('swarmSeed', '種', { kind: 'range', min: 1, max: 9999, step: 1, digits: 0, rebuild: true }),
        { kind: 'note', text: 'パネルの大きさは帯の半径の 1.6%。ゲームでは帯の半径が恒星の半径の 25 倍以上になる。' },
      ],
    },
  ];
}

function habitatItems() {
  const H = state.habitat;
  const live = (key, label, extra) => ({ ...extra, label, get: () => H[key], set: (v) => { H[key] = v; } });
  return [{
    kind: 'section', label: 'オニール・シリンダー', items: [
      live('seed', '中の地形の種', { kind: 'range', min: 1, max: 9999, step: 1, digits: 0, rebuild: true }),
      live('hour', '時刻', { kind: 'range', min: 0, max: 24, step: 0.05, unit: '時' }),
      live('spin', '回転する (見た目)', { kind: 'check' }),
      live('interior', '中を描く', { kind: 'select', options: [['auto', '近いときだけ'], ['on', 'いつも'], ['off', '描かない']] }),
      { kind: 'button', label: '中の地面へ', onClick: () => goInside() },
      { kind: 'note', text: '恒星は軸の先 (+Y) にある。外壁はすり抜けられる。' },
    ],
  }];
}

/** 1本目のシリンダーの中の地面 (陸の帯の真ん中) へ降りる。 */
function goInside() {
  const h = habitats[0];
  if (!h) return;
  const local = new THREE.Vector3(0, 0, h.def.radius - 400);
  // 陸の帯の真ん中 (3本のうちどれでもよい) を探す: 地面が高い (窓でない) 向きを選ぶ
  let best = null;
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    local.set(Math.sin(a) * (h.def.radius - 400), 0, Math.cos(a) * (h.def.radius - 400));
    const hh = h.heightAbove(local);
    if (!best || hh < best.h) best = { h: hh, a };
  }
  local.set(Math.sin(best.a), 0, Math.cos(best.a)).multiplyScalar(h.def.radius - 400);
  const up = h.upAt(local, new THREE.Vector3());
  local.addScaledVector(up, 200 - h.heightAbove(local));
  const world = local.applyQuaternion(h.quat).add(h.pos);
  cam.setMode('fly', subjectApi);
  cam.placeAt(world, Math.PI / 2, 0.1, subjectApi);
  cam.speedMul = 1;
  state.habitat.interior = 'auto';
}

function viewItems() {
  const V = state.view;
  const live = (key, label, extra) => ({ ...extra, label, get: () => V[key], set: (v) => { V[key] = v; } });
  const sunI = state.subject === 'star' ? [] : [
    {
      kind: 'select', label: '恒星の種類', options: STAR_CLASSES.map((c) => [c.cls, `${c.cls} ${c.label}`]),
      get: () => state.sun.cls, set: (v) => { state.sun.cls = v; state.sun.lum = starClass(v).lum; }, refresh: true,
    },
    { kind: 'range', label: '恒星の明るさ', min: 0.05, max: 5, log: true, get: () => state.sun.lum, set: (v) => { state.sun.lum = v; } },
  ];
  const sunDir = state.subject !== 'planet' ? [] : [
    { kind: 'range', label: '恒星の方位', min: -180, max: 180, step: 0.5, unit: '°', get: () => state.sun.az, set: (v) => { state.sun.az = v; } },
    { kind: 'range', label: '恒星の仰角', min: -90, max: 90, step: 0.5, unit: '°', get: () => state.sun.el, set: (v) => { state.sun.el = v; } },
    { kind: 'range', label: '恒星までの距離', min: 0.02, max: 40, log: true, unit: 'AU', get: () => state.sun.dist, set: (v) => { state.sun.dist = v; } },
    { kind: 'button', label: '恒星を真上に', onClick: () => sunOverhead() },
  ];
  return [
    {
      kind: 'select', label: '対象', options: [['planet', '惑星'], ['star', '恒星'], ['habitat', 'オニール・シリンダー']],
      get: () => state.subject, set: (v) => { state.subject = v; }, subject: true,
    },
    {
      kind: 'section', label: 'カメラと表示', items: [
        {
          kind: 'select', label: 'カメラ', options: [['fly', '自由飛行'], ['orbit', '周回']],
          get: () => cam.mode, set: (v) => cam.setMode(v, subjectApi),
        },
        { kind: 'button', label: '全体が見える所へ', onClick: () => resetView() },
        state.subject === 'planet' ? { kind: 'button', label: '真下の地表へ降りる', onClick: () => dropToSurface() } : null,
        live('fov', '視野角', { kind: 'range', min: 10, max: 120, step: 1, unit: '°', digits: 0 }),
        live('exposure', '露出', { kind: 'range', min: 0.05, max: 8, log: true }),
        live('timeSpeed', '時間の速さ', { kind: 'select', options: [[0, '止める'], [1, '×1'], [10, '×10'], [100, '×100'], [1000, '×1000'], [10000, '×10000']] }),
        state.subject === 'planet' ? live('follow', 'カメラを自転に合わせる', { kind: 'check' }) : null,
        live('under', '地面の下へ行ける', { kind: 'check' }),
        state.subject === 'planet' ? live('wire', 'ワイヤーフレーム (地形)', { kind: 'check', wire: true }) : null,
        ...sunI,
        ...sunDir,
      ],
    },
  ];
}

function buildAllPanels() {
  const items = [...viewItems()];
  if (state.subject === 'planet' && state.planet.def) items.push(...planetItems());
  else if (state.subject === 'star') items.push(...starItems());
  else if (state.subject === 'habitat') items.push(...habitatItems());
  refreshPanel = buildPanel(panelEl, items, onItemChange);
}

/** 惑星の定義が変わった。rebuildPanel: 項目の並びも作り直す (大気を付けたなど) */
function planetChanged(rebuildPanel = false) {
  save();
  scheduleRebuild();
  if (rebuildPanel) buildAllPanels();
  refreshDefText();
}

/** 基本の値 (種類・種・半径・縮尺・プリセット) が変わった: 定義を初期値から作り直す。 */
function changeBasic() {
  resetPlanetDef();
  planetChanged(true);
}

function onItemChange(it) {
  if (it.subject) {
    save();
    buildAllPanels();
    rebuild(true).then(buildAllPanels);
    return;
  }
  if (it.basic) {
    const P = state.planet;
    if (it.key === 'type') {
      // ガス巨星は大きく、岩の天体は小さく (ランダムな星系と同じくらいに)
      if (P.type === 'gas' && P.radiusKm < 1000) P.radiusKm = 2600;
      if (P.type !== 'gas' && P.radiusKm > 1000) P.radiusKm = 400;
    }
    if (it.key !== 'preset') P.preset = '';
    changeBasic();
    if (it.key !== 'seed') setTimeout(() => resetView(), REBUILD_DELAY + 50); // 大きさが変わるので全体が見える所へ
    return;
  }
  if (it.wire && planet) planet.lod.material.wireframe = state.view.wire;
  save();
  if (it.refresh) refreshPanel();
  if (state.subject === 'planet' && it.rebuild) planetChanged(!!it.rebuildPanel);
  else if (it.rebuild) scheduleRebuild();
}

document.getElementById('defApply').addEventListener('click', () => {
  try {
    const def = JSON.parse(defText.value);
    if (!def || typeof def !== 'object' || !def.radius) throw new Error('radius がない');
    state.subject = 'planet';
    state.planet.def = def;
    planetChanged(true);
  } catch (err) {
    alert(`天体の定義を読めなかった: ${err.message}`);
  }
});
document.getElementById('defCopy').addEventListener('click', () => {
  navigator.clipboard.writeText(defText.value).catch(() => defText.select());
});
cam.onModeChange = () => refreshPanel();

// ---------------------------------------------------------------- 始める

buildAllPanels();
await rebuild(true);
buildAllPanels();
requestAnimationFrame(frame);

// デバッグ用。ブラウザのコンソールから viewer.goto(35, 139, 2000) のように呼ぶ
window.viewer = {
  state, cam, scene, renderer,
  get planet() { return planet; },
  get swarm() { return swarm; },
  get habitats() { return habitats; },
  rebuild: () => rebuild(false),
  resetView,
  /** 惑星の緯度・経度 (度。東経が正) の地面から alt (m) の所へ。heading: 向き (度, 0 = 北)、pitch: 上下 (度) */
  goto(lat = 20, lon = 30, alt = 1000, heading = 0, pitch = -5) {
    if (!planet) return 'no planet';
    const p = planet.surfacePoint(new THREE.Vector3(...geoToLocal(lat, lon)), alt, new THREE.Vector3());
    cam.setMode('fly', subjectApi);
    cam.placeAt(p, heading * DEG, pitch * DEG, subjectApi);
    return this.info();
  },
  info() { updateInfo(); return infoEl.textContent; },
};
