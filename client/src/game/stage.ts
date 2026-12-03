/**
 * Mise en scène « Heure dorée » : rendu, lumière, ciel, brume et paysage.
 * Toutes les valeurs viennent de art.ts (planche « Lumière et atmosphère »).
 */
import * as THREE from "three";
import type { Track } from "@time-trial/shared/track";
import { DECOR, LIGHT } from "./art";
import { createLandscape } from "./landscape";
import { Sky, sunDirection } from "./sky";

export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** À appeler à chaque image : la carte d'ombres et le ciel suivent la voiture et la caméra. */
  follow(target: THREE.Vector3): void;
  resize(width: number, height: number): void;
}

export function createStage(track: Track, width: number, height: number): Stage {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  // Budget de la DA : densité de pixels limitée à 1,5 pour tenir 60 i/s sur un portable.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LIGHT.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(DECOR.haze);
  // Brume couleur d'horizon : elle efface les lointains et cache la limite du monde.
  scene.fog = new THREE.Fog(DECOR.haze, LIGHT.fogNear, LIGHT.fogFar);

  const camera = new THREE.PerspectiveCamera(70, width / height, 0.1, 1000);

  // Soleil bas, en diagonale de toutes les lignes droites ; lumière d'ambiance bleutée
  // qui colore les ombres au lieu de les noircir.
  const toSun = sunDirection(track.spawn.yaw);
  scene.add(new THREE.HemisphereLight(LIGHT.hemiSky, LIGHT.hemiGround, LIGHT.hemiIntensity));
  const sun = new THREE.DirectionalLight(LIGHT.sunColor, LIGHT.sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 300 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  const sky = new Sky(toSun);
  scene.add(sky.group, createLandscape(track));

  return {
    renderer,
    scene,
    camera,
    follow(target) {
      sun.position.copy(toSun).multiplyScalar(150).add(target);
      sun.target.position.copy(target);
      sky.follow(camera);
    },
    resize(w, h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    },
  };
}
