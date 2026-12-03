/**
 * Ciel « Heure dorée » : dôme en dégradé (zénith bleu, transition lilas, horizon pêche),
 * halo et disque solaire placés au même azimut que la lumière du soleil.
 *
 * Le dôme suit la caméra et ne reçoit pas la brume : sous l'horizon il prend la couleur
 * de la brume, si bien que le sol lointain, entièrement embrumé, s'y fond sans couture.
 * Les couleurs sont calculées par sommet (aucune texture, aucun shader à maintenir) et
 * affichées sans tone mapping, pour rester exactement celles de la planche.
 */
import * as THREE from "three";
import { DECOR, LIGHT } from "./art";

const RADIUS = 900;

/**
 * Direction vers le soleil. Il est placé de côté par rapport à la ligne droite de départ
 * (`trackYaw`), jamais face à la caméra : pas d'éblouissement, ombres en travers de la route.
 */
export function sunDirection(trackYaw: number): THREE.Vector3 {
  const az = THREE.MathUtils.degToRad(LIGHT.sunAzimuthDeg);
  const el = THREE.MathUtils.degToRad(LIGHT.sunElevationDeg);
  const forward = new THREE.Vector3(Math.sin(trackYaw), 0, Math.cos(trackYaw));
  const right = new THREE.Vector3(-Math.cos(trackYaw), 0, Math.sin(trackYaw));
  const horizontal = forward.multiplyScalar(Math.cos(az)).add(right.multiplyScalar(Math.sin(az)));
  return horizontal.multiplyScalar(Math.cos(el)).setY(Math.sin(el)).normalize();
}

/** Couleur du ciel dans une direction donnée (vecteur unitaire). */
function skyColor(dir: THREE.Vector3, sun: THREE.Vector3, out: THREE.Color): THREE.Color {
  const haze = new THREE.Color(DECOR.haze);
  const horizon = new THREE.Color(DECOR.skyHorizon);
  const lilac = new THREE.Color(DECOR.skyLilac);
  const zenith = new THREE.Color(DECOR.skyZenith);
  const h = dir.y;
  if (h <= 0) out.copy(haze);
  else if (h < 0.06) out.copy(haze).lerp(horizon, h / 0.06);
  else if (h < 0.3) out.copy(horizon).lerp(lilac, (h - 0.06) / 0.24);
  else out.copy(lilac).lerp(zenith, Math.min(1, (h - 0.3) / 0.5));
  // Halo large et doux autour du soleil
  const glow = Math.pow(Math.max(0, dir.dot(sun)), 6) * 0.55;
  return out.lerp(new THREE.Color(DECOR.sunGlow), glow);
}

function glowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255, 241, 200, 0.9)");
  g.addColorStop(0.25, "rgba(255, 231, 176, 0.45)");
  g.addColorStop(1, "rgba(255, 231, 176, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Sky {
  readonly group = new THREE.Group();

  constructor(sun: THREE.Vector3) {
    // Dôme : couleurs par sommet, vues de l'intérieur
    const geo = new THREE.SphereGeometry(RADIUS, 64, 32);
    const pos = geo.getAttribute("position");
    const colors = new Float32Array(pos.count * 3);
    const dir = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      dir.fromBufferAttribute(pos, i).normalize();
      skyColor(dir, sun, c).toArray(colors, i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const dome = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.BackSide,
        fog: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    dome.renderOrder = -2;
    this.group.add(dome);

    // Halo puis disque solaire, devant le dôme
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowTexture(), fog: false, depthWrite: false, toneMapped: false, transparent: true }),
    );
    halo.position.copy(sun).multiplyScalar(RADIUS * 0.95);
    halo.scale.setScalar(210);
    halo.renderOrder = -1;
    this.group.add(halo);

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(19, 40),
      new THREE.MeshBasicMaterial({ color: DECOR.sunDisc, fog: false, depthWrite: false, toneMapped: false }),
    );
    disc.position.copy(sun).multiplyScalar(RADIUS * 0.94);
    disc.lookAt(0, 0, 0);
    disc.renderOrder = -1;
    this.group.add(disc);
  }

  /** Le ciel est toujours centré sur la caméra : on ne l'atteint jamais. */
  follow(camera: THREE.Camera) {
    this.group.position.copy(camera.position);
  }
}
