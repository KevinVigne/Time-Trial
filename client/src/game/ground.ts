/**
 * Sol de prairie facetté : chaque triangle prend une des teintes d'herbe de la DA,
 * par plaques plutôt qu'au hasard. Aucune texture ; les facettes défilant sous la
 * caméra donnent la sensation de vitesse que donnait l'ancienne grille.
 *
 * Sol plat pour l'instant : le relief (vallée, collines, montagnes) viendra avec
 * l'étape « Paysage » de la direction artistique.
 */
import * as THREE from "three";
import { DECOR } from "./art";

const SIZE = 1600;
const SEGMENTS = 120; // facettes d'environ 13 m : ~29 000 triangles

/** Pseudo-aléatoire stable : le sol est identique à chaque chargement. */
function hash(x: number, z: number) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function createGround(): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEGMENTS, SEGMENTS).toNonIndexed();
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  const tones = [DECOR.grass, DECOR.grassShade, DECOR.grassHill, DECOR.grassGold].map((h) => new THREE.Color(h));
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i += 3) {
    // Centre du triangle
    const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    // Plaques douces + un peu de bruit par facette
    const patch = 0.5 + 0.5 * Math.sin(x * 0.012 + 1.7) * Math.cos(z * 0.0095 - 0.4);
    const v = patch * 0.75 + hash(x, z) * 0.25;
    const tone = v < 0.3 ? tones[1] : v < 0.62 ? tones[0] : v < 0.85 ? tones[2] : tones[3];
    c.copy(tone).multiplyScalar(0.96 + hash(z, x) * 0.08);
    for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const ground = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true }),
  );
  ground.receiveShadow = true;
  return ground;
}
