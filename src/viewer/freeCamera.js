import { Vector3, Quaternion, Matrix4 } from 'three';

// 見た目の確認用ビューアーの自由カメラ (docs/design-viewer.md の2章)。
// 位置と向きは対象のローカル座標 (倍精度) で持つ。対象は次の窓口を持つ:
//   upAt(p, out)        点 p での真上の向き
//   distance(p)         点 p から対象の表面までの距離 (m)。速さを決める
//   orbitRadius         周回の中心から表面までの距離の目安 (m)
//   clamp(p)            (任意) p を地面より上へ戻す
//
// 自由飛行: 左ドラッグで見回し、WASD・Space/E・Ctrl/Q で動く。
// 周回: 左ドラッグで対象の中心のまわりを回り、ホイールと W/S で近づく・離れる。

const SENS = 0.0035; // 見回しの感度 (rad / ピクセル)
const SPEED_K = 0.8; // 速さ = 表面までの距離 × これ × 倍率 (m/s)
const MIN_SPEED = 0.5; // 最低の速さ (m/s)
const MAX_PITCH = 1.553; // 見上げ・見下ろしの上限 (rad, 約 89°)
const ZOOM_STEP = 1.25; // ホイール1段で変える倍率

const _f = new Vector3();
const _r = new Vector3();
const _u = new Vector3();
const _v = new Vector3();
const _m = new Matrix4();
const _zero = new Vector3();
const Y = new Vector3(0, 1, 0);

/** 入力欄に文字を打っているときは、カメラの操作に使わない。 */
const typing = (e) => {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') && t.type !== 'range'
    && t.type !== 'checkbox';
};

export class FreeCamera {
  constructor() {
    this.pos = new Vector3(0, 0, 1e6); // 対象のローカル座標
    this.quat = new Quaternion();
    this.mode = 'fly'; // 'fly' | 'orbit'
    this.speedMul = 1; // 速さの倍率 (ホイールで変える)
    this.speed = 0; // 今の速さ (m/s, 表示用)
    this.orbitDir = new Vector3(0, 0, 1); // 周回: 中心からカメラへの向き
    this.orbitAlt = 1e6; // 周回: 表面からの高さ (m)
    this.keys = new Set(); // 押しているキー
    this._k = this.keys; // このフレームで使うキー (update が決める)
    this._tapped = new Set(); // 前のフレームから今までに押して離したキー (短く押しても1フレームは動く)
    this._dx = 0;
    this._dy = 0;
    this._wheel = 0;
    this._drag = false;
    this._up = new Vector3(0, 1, 0); // 前のフレームの真上 (真上が決まらない所で使う)
    this.onModeChange = null;
  }

  /** マウスとキーボードをつなぐ。el: 描画の canvas */
  attach(el) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this._drag = true;
      el.setPointerCapture(e.pointerId);
      el.focus();
    });
    el.addEventListener('pointermove', (e) => {
      if (!this._drag) return;
      this._dx += e.movementX;
      this._dy += e.movementY;
    });
    const end = () => { this._drag = false; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._wheel += Math.sign(e.deltaY);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (typing(e)) return;
      if (e.code === 'KeyF' && !e.repeat) this.setMode(this.mode === 'fly' ? 'orbit' : 'fly');
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      if (this.keys.delete(e.code)) this._tapped.add(e.code);
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** 自由飛行と周回を切り替える。周回にするときは、今の位置から周回の向きと高さを決める。 */
  setMode(mode, subject = this._subject) {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === 'orbit' && subject) {
      const len = this.pos.length();
      if (len > 1e-6) this.orbitDir.copy(this.pos).divideScalar(len);
      this.orbitAlt = Math.max(1, len - subject.orbitRadius);
    }
    if (this.onModeChange) this.onModeChange(mode);
  }

  /** 対象の中心を向いて、表面から alt (m) の所に置く。dir: 中心からの向き */
  lookFrom(dir, alt, subject) {
    this.orbitDir.copy(dir).normalize();
    this.orbitAlt = alt;
    this.pos.copy(this.orbitDir).multiplyScalar(subject.orbitRadius + alt);
    this._look(_f.copy(this.pos).negate().normalize(), Math.abs(this.orbitDir.y) > 0.99 ? _v.set(0, 0, -1) : Y);
  }

  /** 点 p に置き、真上 (対象の upAt) から見て水平に、向き heading (rad, 0 = 北) を見る。pitch: 上下の角度 (rad, 負 = 見下ろす) */
  placeAt(p, heading, pitch, subject) {
    this.pos.copy(p);
    const up = subject.upAt(p, _u);
    // 北 = 対象の +Y 軸を水平面に写した向き (真上が Y 軸に重なるときは -Z)
    const north = _v.copy(Y).addScaledVector(up, -up.y);
    if (north.lengthSq() < 1e-8) north.set(0, 0, -1).addScaledVector(up, up.z);
    north.normalize();
    _f.copy(north).applyAxisAngle(up, -heading);
    _r.crossVectors(_f, up).normalize();
    _f.applyAxisAngle(_r, pitch);
    this._look(_f, up);
    this._up.copy(up);
  }

  /** 前向き f・上 up になるよう向きを作る。 */
  _look(f, up) {
    _m.lookAt(_zero, f, up);
    this.quat.setFromRotationMatrix(_m);
  }

  /** 毎フレーム呼ぶ。dt: 秒 */
  update(dt, subject) {
    this._subject = subject;
    dt = Math.min(dt, 0.1);
    // 今押しているキーと、前のフレームから今までに押して離したキー
    const k = this._k = this._tapped.size ? new Set([...this.keys, ...this._tapped]) : this.keys;
    this._tapped.clear();
    const fast = (k.has('ShiftLeft') || k.has('ShiftRight') ? 5 : 1) * (k.has('AltLeft') || k.has('AltRight') ? 0.2 : 1);
    // ホイール: 自由飛行では速さの倍率、周回では高さ
    if (this._wheel) {
      const s = Math.pow(ZOOM_STEP, this._wheel);
      if (this.mode === 'fly') this.speedMul = Math.min(1e3, Math.max(1e-3, this.speedMul / s));
      else this.orbitAlt = Math.max(1, this.orbitAlt * s);
      this._wheel = 0;
    }
    const dx = this._dx, dy = this._dy;
    this._dx = this._dy = 0;
    if (this.mode === 'orbit') this._orbit(dt, subject, dx, dy, fast);
    else this._fly(dt, subject, dx, dy, fast);
  }

  _fly(dt, subject, dx, dy, fast) {
    const k = this._k;
    // 真上 (決まらない所では前の値)
    const up = subject.upAt(this.pos, _u);
    if (!(up.lengthSq() > 0.5)) up.copy(this._up);
    this._up.copy(up);
    // 見回し: 真上まわりの左右と、横の軸まわりの上下。傾きは作らない
    const f = _f.set(0, 0, -1).applyQuaternion(this.quat);
    const turnX = dx * SENS + ((k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0)) * 1.5 * dt;
    const turnY = dy * SENS + ((k.has('ArrowDown') ? 1 : 0) - (k.has('ArrowUp') ? 1 : 0)) * 1.5 * dt;
    f.applyAxisAngle(up, -turnX);
    const el = Math.asin(Math.max(-1, Math.min(1, f.dot(up))));
    const el2 = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, el - turnY));
    _r.crossVectors(f, up);
    if (_r.lengthSq() < 1e-10) _r.set(1, 0, 0).applyQuaternion(this.quat); // 真上・真下を向いていた
    _r.normalize();
    f.applyAxisAngle(_r, el2 - el).normalize();
    this._look(f, up);

    // 移動: 前後・左右はカメラの向き、上下は対象の真上
    const fwd = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    const side = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const lift = (k.has('Space') || k.has('KeyE') ? 1 : 0) - (k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyQ') ? 1 : 0);
    const dist = Math.max(0, subject.distance(this.pos));
    this.speed = Math.max(MIN_SPEED, dist * SPEED_K) * this.speedMul * fast;
    if (fwd || side || lift) {
      _r.set(1, 0, 0).applyQuaternion(this.quat);
      _v.set(0, 0, 0).addScaledVector(f, fwd).addScaledVector(_r, side).addScaledVector(up, lift).normalize();
      this.pos.addScaledVector(_v, this.speed * dt);
    }
    if (subject.clamp) subject.clamp(this.pos);
  }

  _orbit(dt, subject, dx, dy, fast) {
    const k = this._k;
    const R = subject.orbitRadius;
    // 表面に近いほどゆっくり回る (画面の上での動きがだいたい同じになるように)
    const near = Math.min(1, Math.max(5e-5, this.orbitAlt / R));
    const yaw = dx * SENS * near + ((k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0)) * 0.8 * near * dt * fast;
    const pitch = dy * SENS * near;
    const dir = this.orbitDir;
    dir.applyAxisAngle(Y, -yaw);
    const el = Math.asin(Math.max(-1, Math.min(1, dir.y)));
    const el2 = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, el + pitch));
    _r.crossVectors(Y, dir);
    if (_r.lengthSq() > 1e-10) dir.applyAxisAngle(_r.normalize(), -(el2 - el));
    dir.normalize();
    const zoom = (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0);
    if (zoom) this.orbitAlt = Math.max(1, this.orbitAlt * Math.exp(zoom * 1.2 * dt * fast));
    this.speed = 0;
    this.pos.copy(dir).multiplyScalar(R + this.orbitAlt);
    if (subject.clamp) {
      subject.clamp(this.pos);
      this.orbitAlt = Math.max(1, this.pos.length() - R);
    }
    this._look(_f.copy(this.pos).negate().normalize(), Math.abs(dir.y) > 0.999 ? _v.set(0, 0, -1) : Y);
    this._up.copy(subject.upAt(this.pos, _u));
  }
}
