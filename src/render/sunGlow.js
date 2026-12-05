import * as THREE from 'three';

/** 恒星のまわりの光のにじみ (加算で重ねるスプライトの模様)。ゲームと見た目の確認用ビューアーで共有する。 */
export function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(255,250,235,1)');
  grad.addColorStop(0.08, 'rgba(255,240,200,0.85)');
  grad.addColorStop(0.25, 'rgba(255,210,150,0.22)');
  grad.addColorStop(1, 'rgba(255,180,120,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}
