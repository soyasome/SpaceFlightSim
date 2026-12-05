// 見た目の確認用ビューアーの、対象ごとの定義の作り方 (docs/design-viewer.md の1章)。three.js には依存しない。

import { HOME_STAR, STAR_CLASSES, SUN_RADIUS, AU } from '../universe/galaxy.js';
import { generateSystem, bodyDef, TYPE_LABEL } from '../universe/system.js';
import { makeHabitatPair } from '../universe/habitat.js';
import { buildSwarm } from '../universe/swarm.js';

export { TYPE_LABEL, STAR_CLASSES, SUN_RADIUS, AU };

/** 惑星の種類 (パネルの選択肢)。 */
export const PLANET_TYPES = ['terran', 'desert', 'ice', 'lava', 'rock', 'gas', 'city'];

/** 大気を付け直したときの値 (TERRA と同じ空)。 */
export const AIR_DEFAULT = {
  surfaceDensity: 1.225, height: 60e3, scaleHeightR: 7000, scaleHeightM: 1400,
  betaR: [5.2e-6, 12.1e-6, 29.6e-6], betaM: 5e-6,
};
export const CLOUDS_DEFAULT = { altitude: 4000, cover: 0.55 };
export const ringsDefault = (radius) => ({ inner: radius * 1.3, outer: radius * 2.2, color: [0.86, 0.78, 0.62] });
export const GAS_DEFAULT = { bands: [[0.78, 0.62, 0.42], [0.6, 0.42, 0.28], [0.86, 0.78, 0.62]], count: 10 };

// 出発地 SOL の天体 (縮尺ごとに1回だけ作る)
const homeCache = new Map();
function home(scale) {
  if (!homeCache.has(scale)) homeCache.set(scale, generateSystem(HOME_STAR, { scale }));
  return homeCache.get(scale);
}

/** プリセットの一覧 [[id, 表示], ...]。id は '縮尺:番号'。 */
export function presetList() {
  const out = [];
  for (const scale of ['game', 'real']) {
    home(scale).planets.forEach((p, i) => {
      out.push([`${scale}:${i}`, `${p.name} (${scale === 'real' ? '実寸' : 'ゲーム用'})`]);
    });
  }
  return out;
}

/** プリセットの天体の定義 (複製。位置は原点)。なければ null。 */
export function presetDef(id) {
  const [scale, i] = id.split(':');
  const p = home(scale) && home(scale).planets[+i];
  return p ? { ...structuredClone(p), position: [0, 0, 0], parent: null } : null;
}

/**
 * 基本の値 { preset, type, seed, radiusKm, scale } から、天体の定義の初期値を作る。
 * プリセットがあればそれを、なければ system.js の bodyDef (ランダムな星系と同じ規則) で作る。
 */
export function planetBase({ preset, type, seed, radiusKm, scale }) {
  if (preset) {
    const d = presetDef(preset);
    if (d) return d;
  }
  return bodyDef(type, { seed, radius: radiusKm * 1000, scale });
}

/** 文字列のハッシュ (FNV-1a)。 */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/**
 * 天体の定義に、地形の中身から決まる key を付ける。地形の Worker は key ごとに地形関数を使い回すので、
 * 地形が変われば key も変わるようにする。大気や雲だけを変えたときは同じ key のまま (Worker の地形を使い回せる)。
 */
export function withKey(def) {
  const k = hash(JSON.stringify([def.seed, def.radius, def.detailScale ?? 1, def.terrain || null, def.gas || null]));
  return { ...def, key: `viewer:${k}` };
}

/** 恒星の種類 cls の値 { color, radius (太陽半径の倍数), lum }。 */
export function starClass(cls) {
  return STAR_CLASSES.find((c) => c.cls === cls) || STAR_CLASSES[2];
}

/**
 * ダイソン・スウォームの定義。恒星の中心が原点。
 * @param radiusK 帯の半径 (恒星の半径の倍数)
 */
export function swarmDef({ seed, coverage, radiusK }, starRadius) {
  return buildSwarm({ seed, starRadius, inner: starRadius * radiusK * 2, coverage, radius: starRadius * radiusK });
}

/**
 * オニール・シリンダー 2本1組の定義。組の中心が原点で、軸 (恒星の向き) が +Y。
 * habitat.js の makeHabitatPair は恒星から見た向きで作るので、恒星を -Y の遠くに置いた形で作ってから原点へずらす。
 */
export function habitatDefs(seed) {
  const center = [0, -AU, 0];
  return makeHabitatPair(`viewer:${seed}`, ['CYLINDER A', 'CYLINDER B'], center).map((d) => ({
    ...d,
    position: d.position.map((v, i) => v - center[i]),
    pair: { ...d.pair, center: [0, 0, 0] },
  }));
}
