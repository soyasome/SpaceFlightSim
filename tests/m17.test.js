// 見た目の確認用ビューアー (docs/design-viewer.md)。定義の作り方と自由カメラ
import { test, assert, near } from './harness.js';
import { Vector3 } from 'three';
import { bodyDef, generateSystem, REAL_SCALE } from '../src/universe/system.js';
import { buildSwarm, makeSwarm, swarmCoverage } from '../src/universe/swarm.js';
import { sectorStars, HOME_STAR } from '../src/universe/galaxy.js';
import { withKey, planetBase, presetDef, presetList, habitatDefs, swarmDef } from '../src/viewer/subjects.js';
import { FreeCamera } from '../src/viewer/freeCamera.js';

test('M17 bodyDef: 同じ種なら同じ天体、種類と縮尺が反映される', () => {
  const a = bodyDef('desert', { seed: 42, radius: 300e3 });
  const b = bodyDef('desert', { seed: 42, radius: 300e3 });
  assert(JSON.stringify(a) === JSON.stringify(b), '同じ種で定義が変わる');
  assert(a.type === 'desert' && a.terrain.type === 'desert' && a.atmosphere, '砂漠惑星になっていない');
  assert(JSON.stringify(bodyDef('desert', { seed: 43, radius: 300e3 })) !== JSON.stringify(a), '種を変えても同じ');
  const real = bodyDef('desert', { seed: 42, radius: 300e3, scale: 'real' });
  near(real.radius, 300e3 * REAL_SCALE, 1e-6, '実寸の半径');
  near(real.detailScale, REAL_SCALE, 1e-9, '実寸の細かさの倍率');
  near(real.terrain.cAmp, a.terrain.cAmp, 1e-6, '実寸でも起伏の高さは同じ');
  assert(real.fictitious, '実寸の天体に見かけの力がない');
  const city = bodyDef('city', { seed: 5 });
  assert(city.type === 'city' && city.terrain.type === 'city', '都市惑星になっていない');
  const gas = bodyDef('gas', { seed: 5, radius: 2600e3 });
  assert(gas.gas && gas.gas.bands.length >= 2 && !gas.terrain, 'ガス巨星になっていない');
});

test('M17 buildSwarm: 半径を指定しても帯の向きは同じ、makeSwarm と一致する', () => {
  // スウォームのある恒星を探す
  let star = null;
  for (let i = 0; i < 40 && !star; i++) star = sectorStars(i, 2, -3).find((s) => swarmCoverage(s) > 0) || null;
  assert(star, 'スウォームのある恒星が見つからない');
  const inner = 0.4 * 1.496e11;
  const a = makeSwarm(star, inner);
  const b = buildSwarm({ seed: star.seed, starRadius: star.radius, inner, coverage: swarmCoverage(star) });
  assert(JSON.stringify(a) === JSON.stringify(b), 'makeSwarm と buildSwarm が違う');
  const c = buildSwarm({ seed: star.seed, starRadius: star.radius, inner, coverage: swarmCoverage(star), radius: 3e10 });
  near(c.radius, 3e10, 1e-3, '指定した半径');
  near(c.panel, 3e10 * 0.016, 1, 'パネルの大きさ');
  for (let k = 0; k < a.rings.length; k++) {
    near(c.rings[k].w[0], a.rings[k].w[0], 1e-12, '帯の向き');
    near(c.rings[k].offset, a.rings[k].offset, 1e-12, '帯のずれ');
  }
  const d = swarmDef({ seed: 7, coverage: 0.5, radiusK: 40 }, 7e8);
  near(d.radius, 40 * 7e8, 1e-3, 'ビューアーのスウォームの半径');
  near(d.coverage, 0.5, 1e-12, '被覆率');
});

test('M17 withKey: 地形が変われば key が変わり、大気だけなら変わらない', () => {
  const def = bodyDef('terran', { seed: 9 });
  const k0 = withKey(def).key;
  assert(k0.startsWith('viewer:'), 'key の形');
  const t = structuredClone(def);
  t.terrain.cAmp *= 2;
  assert(withKey(t).key !== k0, '地形を変えても key が同じ');
  const air = structuredClone(def);
  air.atmosphere.surfaceDensity *= 2;
  air.clouds = { altitude: 3000, cover: 0.5 };
  assert(withKey(air).key === k0, '大気だけ変えたのに key が変わる');
  const seed = structuredClone(def);
  seed.seed = 10;
  assert(withKey(seed).key !== k0, '種を変えても key が同じ');
});

test('M17 プリセット: SOL の天体を原点に置いて複製する', () => {
  const list = presetList();
  const n = generateSystem(HOME_STAR).planets.length + generateSystem(HOME_STAR, { scale: 'real' }).planets.length;
  assert(list.length === n, 'プリセットの数');
  const terra = presetDef('game:0');
  assert(terra.name === 'TERRA' && terra.position.every((v) => v === 0), 'TERRA が原点にない');
  terra.terrain.heightScale = 5;
  assert(presetDef('game:0').terrain.heightScale === 1, 'プリセットを書き換えると元も変わる');
  assert(planetBase({ preset: 'real:1', type: 'gas', seed: 1, radiusKm: 1, scale: 'game' }).name === 'LUNA', 'プリセットが優先されない');
  assert(planetBase({ preset: '', type: 'ice', seed: 3, radiusKm: 200, scale: 'game' }).type === 'ice', 'プリセットなしで種類が効かない');
});

test('M17 habitatDefs: 組の中心が原点、軸が +Y', () => {
  const [a, b] = habitatDefs(1);
  near(a.axis[1], 1, 1e-12, '軸');
  near(a.position[0] + b.position[0], 0, 1e-6, '組の中心 x');
  near(a.position[1] + b.position[1], 0, 1e-6, '組の中心 y');
  near(a.position[2] + b.position[2], 0, 1e-6, '組の中心 z');
  near(Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]), a.pair.gap, 1e-6, '2本の間隔');
  assert(habitatDefs(2)[0].seed !== a.seed, '種を変えても中の地形が同じ');
});

/** テスト用の球の対象 (半径 R)。 */
function ball(R) {
  return {
    orbitRadius: R,
    upAt: (p, out) => out.copy(p).normalize(),
    distance: (p) => p.length() - R,
    clamp(p) { if (p.length() < R + 1.5) p.setLength(R + 1.5); },
  };
}

/** カメラの傾き (ロール): 右の向きと真上の内積。0 なら水平。 */
function roll(cam, subject) {
  const right = new Vector3(1, 0, 0).applyQuaternion(cam.quat);
  return right.dot(subject.upAt(cam.pos, new Vector3()));
}

test('M17 自由カメラ: 見回しても傾かず、速さは表面までの距離に比例する', () => {
  const s = ball(1e5);
  const cam = new FreeCamera();
  cam.placeAt(new Vector3(0.3, 0.8, 0.5).setLength(1e5 + 1000), 0.7, -0.2, s);
  near(roll(cam, s), 0, 1e-9, '置いた直後の傾き');
  const f = new Vector3(0, 0, -1).applyQuaternion(cam.quat);
  near(Math.asin(f.dot(s.upAt(cam.pos, new Vector3()))), -0.2, 1e-9, '見下ろしの角度');
  // 見回し
  cam._dx = 120; cam._dy = -300;
  cam.update(1 / 60, s);
  near(roll(cam, s), 0, 1e-9, '見回した後の傾き');
  // 真上を越えて見上げない
  cam._dy = -5000;
  cam.update(1 / 60, s);
  const f2 = new Vector3(0, 0, -1).applyQuaternion(cam.quat);
  assert(f2.dot(s.upAt(cam.pos, new Vector3())) < Math.sin(1.56), '真上を越えた');
  // 前進: 速さ = 距離 × 0.8
  const p0 = cam.pos.clone();
  cam.keys.add('KeyW');
  cam.update(0.05, s);
  cam.keys.clear();
  near(cam.speed, 1000 * 0.8, 1, '速さ');
  near(cam.pos.distanceTo(p0), 1000 * 0.8 * 0.05, 0.5, '進んだ距離');
  // 球を半周しても傾かない
  for (let i = 0; i < 50; i++) {
    cam.pos.applyAxisAngle(new Vector3(1, 0, 0), 0.06);
    cam.update(1 / 60, s);
  }
  near(roll(cam, s), 0, 1e-9, '移動した後の傾き');
});

test('M17 自由カメラ: 地面の下に潜らず、周回では中心を向く', () => {
  const s = ball(1e5);
  const cam = new FreeCamera();
  cam.placeAt(new Vector3(0, 1e5 + 3, 0), 0, -1.5, s);
  cam.keys.add('KeyW');
  for (let i = 0; i < 20; i++) cam.update(0.1, s);
  cam.keys.clear();
  assert(cam.pos.length() >= 1e5 + 1.5 - 1e-6, '地面の下に潜った');
  // 周回
  cam.setMode('orbit', s);
  near(cam.orbitAlt, cam.pos.length() - 1e5, 1e-6, '周回の高さ');
  cam._wheel = 2;
  const alt = cam.orbitAlt;
  cam.update(1 / 60, s);
  near(cam.orbitAlt, alt * 1.25 * 1.25, 1e-6, 'ホイールで離れる');
  const f = new Vector3(0, 0, -1).applyQuaternion(cam.quat);
  near(f.dot(cam.pos.clone().negate().normalize()), 1, 1e-9, '中心を向いていない');
  near(cam.pos.length(), 1e5 + cam.orbitAlt, 1e-6, '周回の距離');
  // 一周回しても距離は変わらない
  cam._dx = 2000;
  cam.update(1 / 60, s);
  near(cam.pos.length(), 1e5 + cam.orbitAlt, 1e-6, '回した後の距離');
});
