/**
 * Convertit le modèle « F1 2022 » (STL, une seule pièce sans couleurs) en GLB prêt pour le jeu.
 *
 *   npm run import:f1-2022 -w client -- <chemin/vers/f1+2022.stl>
 *
 * Le STL n'a ni matériaux ni noms : on le découpe en pièces connexes, puis on range chaque
 * pièce par sa position (roues, aileron avant, aileron arrière, pièces techniques,
 * carrosserie). Le résultat est écrit directement dans le repère du corps physique :
 *   - les roues du STL (pneus creux, facettes qui scintillent en tournant) sont remplacées
 *     par des roues générées : pneu plein, jante à cinq branches, au rayon et à la largeur
 *     des roues simulées ;
 *   - la carrosserie est mise à l'échelle sur l'empattement et la voie de la physique.
 * La physique ne change donc pas d'un modèle à l'autre : le choix du modèle est cosmétique.
 *
 * Repère du STL : mètres, z vers le haut, avant de la voiture vers −y.
 */
import { readFileSync } from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CHASSIS_REST_HEIGHT, TIRE_HALF_WIDTH, WHEELS } from "@time-trial/shared/car-model";

const input = process.argv[2];
const output = new URL("../public/models/f1-2022.glb", import.meta.url).pathname;
if (!input) {
  console.error("Usage : npm run import:f1-2022 -w client -- <chemin/vers/f1+2022.stl>");
  process.exit(1);
}

// --- Mesures relevées dans le STL ---
const SRC = {
  centerX: 0.645, // axe de symétrie
  frontAxleY: -1.185,
  rearAxleY: 1.815,
  wheelCenterZ: 0.32,
  wheelRadius: 0.335,
  halfTrack: 0.73, // demi-voie (centre des roues)
  /** Bande des roues : au-delà de ces x, une pièce près d'un essieu appartient à une roue. */
  wheelInnerX: 0.125,
};

// --- Cible : roues de la physique ---
const front = WHEELS.filter((w) => w.front);
const rear = WHEELS.filter((w) => !w.front);
const avg = (list: readonly number[]) => list.reduce((a, b) => a + b, 0) / list.length;
const physFrontZ = avg(front.map((w) => w.z));
const physRearZ = avg(rear.map((w) => w.z));
const physHalfTrack = avg(WHEELS.map((w) => Math.abs(w.x)));
const groundY = -CHASSIS_REST_HEIGHT;

const scaleLength = (physFrontZ - physRearZ) / (SRC.rearAxleY - SRC.frontAxleY);
const scaleWidth = physHalfTrack / SRC.halfTrack;
const scaleHeight = scaleWidth; // la voiture garde ses proportions en hauteur
const axleMidY = (SRC.frontAxleY + SRC.rearAxleY) / 2;
const physMidZ = (physFrontZ + physRearZ) / 2;

/** Carrosserie : STL → repère du corps (avant = +z, haut = +y, gauche = +x). */
const bodyPoint = (x: number, y: number, z: number): [number, number, number] => [
  (x - SRC.centerX) * scaleWidth,
  groundY + z * scaleHeight,
  physMidZ - (y - axleMidY) * scaleLength,
];

// --- Lecture et découpage en pièces connexes ---
const raw = readFileSync(input);
const loaded = new STLLoader().parse(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
loaded.deleteAttribute("normal");
const geo = mergeVertices(loaded, 1e-4);
const index = geo.index!.array;
const pos = geo.attributes.position;
const parent = Int32Array.from({ length: pos.count }, (_, i) => i);
const find = (a: number): number => {
  while (parent[a] !== a) a = parent[a] = parent[parent[a]];
  return a;
};
for (let t = 0; t < index.length; t += 3) {
  const a = find(index[t]);
  parent[find(index[t + 1])] = a;
  parent[find(index[t + 2])] = a;
}

interface Part {
  tris: number[]; // indices du premier sommet de chaque triangle dans `index`
  min: THREE.Vector3;
  max: THREE.Vector3;
}
const parts = new Map<number, Part>();
for (let t = 0; t < index.length; t += 3) {
  const root = find(index[t]);
  let part = parts.get(root);
  if (!part) parts.set(root, (part = { tris: [], min: new THREE.Vector3(Infinity, Infinity, Infinity), max: new THREE.Vector3(-Infinity, -Infinity, -Infinity) }));
  part.tris.push(t);
  for (let k = 0; k < 3; k++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, index[t + k]);
    part.min.min(v);
    part.max.max(v);
  }
}

// --- Classement des pièces ---
type Zone = "body" | "nose" | "wing" | "trim" | "floor";
const wheelOf = (p: Part): number | null => {
  const cy = (p.min.y + p.max.y) / 2;
  const axle = Math.abs(cy - SRC.frontAxleY) < 0.36 ? "front" : Math.abs(cy - SRC.rearAxleY) < 0.36 ? "rear" : null;
  if (!axle || p.max.z > 0.72) return null;
  // Bandes symétriques de part et d'autre de l'axe : x ≥ ~1.16 (gauche) ou x ≤ 0.125 (droite)
  const outerLeft = p.min.x >= SRC.centerX + (SRC.centerX - SRC.wheelInnerX) - 0.01;
  const outerRight = p.max.x <= SRC.wheelInnerX;
  if (!outerLeft && !outerRight) return null;
  // Ordre de la physique : 0 avant gauche, 1 avant droite, 2 arrière gauche, 3 arrière droite
  return (axle === "front" ? 0 : 2) + (outerLeft ? 0 : 1);
};
const zoneOf = (p: Part): Zone => {
  const size = new THREE.Vector3().subVectors(p.max, p.min);
  if (p.max.y < -1.5) return "nose"; // nez et aileron avant
  if (p.min.y > 1.95 || (p.min.y > 1.75 && p.max.z > 0.85)) return "wing"; // aileron arrière
  if (p.max.z < 0.26 && size.x > 0.5) return "floor"; // fond plat
  // Bras de suspension, halo, volant… : pièces fines ou dans le cockpit
  if (Math.min(size.x, size.y, size.z) < 0.035 && Math.max(size.x, size.y) > 0.3) return "trim";
  const cx = (p.min.x + p.max.x) / 2;
  const cy = (p.min.y + p.max.y) / 2;
  if (Math.abs(cx - SRC.centerX) < 0.15 && cy > -0.6 && cy < -0.3 && p.min.z > 0.5) return "trim";
  if (p.min.z > 0.71 && size.x < 0.06) return "trim"; // halo
  return "body";
};

// Géométries de sortie : zones de carrosserie, puis pneu et jante de chaque roue
const out = new Map<string, number[]>();
const push = (name: string, ...v: number[]) => {
  let list = out.get(name);
  if (!list) out.set(name, (list = []));
  list.push(...v);
};
const WHEEL_SUFFIX = ["FL", "FR", "RL", "RR"];
const ZONE_NAME: Record<Zone, string> = { body: "Body", nose: "Nose", wing: "Rear Wing", trim: "Trim", floor: "Floor" };

let dropped = 0;
for (const part of parts.values()) {
  // Détails de moins de 5 cm (boutons du volant, vis) : invisibles en jeu, mais près de la
  // moitié des triangles du fichier. On les retire.
  if (part.max.distanceTo(part.min) < 0.05) {
    dropped += part.tris.length;
    continue;
  }
  // Roues d'origine : remplacées plus bas par des roues générées
  if (wheelOf(part) !== null) continue;
  const name = ZONE_NAME[zoneOf(part)];
  for (const t of part.tris) {
    for (let k = 0; k < 3; k++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, index[t + k]);
      push(name, ...bodyPoint(v.x, v.y, v.z));
    }
  }
}

// --- Roues générées ---
/**
 * Roue au centre et au rayon d'une roue simulée, axe le long de x :
 *  - pneu (Tire_*) : bande de roulement et flancs arrondis, plus un moyeu sombre ;
 *  - jante (Rim_*) : cerclage et cinq branches, à la couleur du skin. Les branches
 *    rendent la rotation visible.
 */
function addWheel(i: number) {
  const w = WHEELS[i];
  const R = w.radius;
  const half = TIRE_HALF_WIDTH[i];
  const rimR = R * 0.64; // jante de 18 pouces sur pneu taille basse, comme en F1 depuis 2022
  const toWheel = (g: THREE.BufferGeometry) => {
    g.rotateZ(-Math.PI / 2); // axe du tour (y) → axe de la roue (x)
    g.translate(w.x, w.yCenter, w.z);
    return g;
  };
  const emit = (name: string, g: THREE.BufferGeometry) => {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position;
    for (let k = 0; k < p.count; k++) push(name, p.getX(k), p.getY(k), p.getZ(k));
  };
  const suffix = WHEEL_SUFFIX[i];

  // Pneu : profil (rayon, position le long de l'axe) tourné autour de l'axe de la roue
  const shoulder = Math.min(0.06, half * 0.35);
  const profile: THREE.Vector2[] = [];
  // Flanc −x, épaule −x, bande de roulement, épaule +x, flanc +x
  profile.push(new THREE.Vector2(rimR, -half + 0.015));
  for (let k = 0; k <= 6; k++) {
    const a = (k / 6) * (Math.PI / 2); // 0 → 90°
    profile.push(new THREE.Vector2(R - shoulder + Math.sin(a) * shoulder, -half + shoulder - Math.cos(a) * shoulder));
  }
  for (let k = 0; k <= 6; k++) {
    const a = (k / 6) * (Math.PI / 2);
    profile.push(new THREE.Vector2(R - shoulder + Math.cos(a) * shoulder, half - shoulder + Math.sin(a) * shoulder));
  }
  profile.push(new THREE.Vector2(rimR, half - 0.015));
  emit(`Tire_${suffix}`, toWheel(new THREE.LatheGeometry(profile, 48)));

  // Fond de jante sombre (moyeu), légèrement en retrait des deux côtés
  const hub = new THREE.CylinderGeometry(rimR, rimR, 2 * half - 0.08, 40);
  emit(`Tire_${suffix}`, toWheel(hub));

  // Jante : cerclage (anneau fin) et cinq branches, de chaque côté
  for (const side of [-1, 1]) {
    const x = side * (half - 0.03);
    const ring = new THREE.CylinderGeometry(rimR, rimR, 0.03, 40, 1, true);
    ring.translate(0, x, 0);
    emit(`Rim_${suffix}`, toWheel(ring));
    const lip = new THREE.RingGeometry(rimR - 0.03, rimR, 40);
    lip.rotateX(side > 0 ? -Math.PI / 2 : Math.PI / 2);
    lip.translate(0, x + side * 0.016, 0);
    emit(`Rim_${suffix}`, toWheel(lip));
    for (let k = 0; k < 5; k++) {
      const spoke = new THREE.BoxGeometry(0.045, 0.025, rimR - 0.03);
      spoke.translate(0, x + side * 0.012, (rimR - 0.03) / 2);
      spoke.rotateY((k / 5) * Math.PI * 2);
      emit(`Rim_${suffix}`, toWheel(spoke));
    }
    const cap = new THREE.CylinderGeometry(0.05, 0.05, 0.03, 16);
    cap.translate(0, x + side * 0.012, 0);
    emit(`Rim_${suffix}`, toWheel(cap));
  }
}
WHEELS.forEach((_, i) => addWheel(i));

// --- Écriture du GLB ---
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene("f1-2022");
const summary: string[] = [];
for (const [name, positions] of [...out.entries()].sort()) {
  let g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g = toCreasedNormals(g, Math.PI / 6); // facettes nettes, surfaces courbes lissées
  const material = doc.createMaterial(name).setBaseColorFactor([0.7, 0.7, 0.7, 1]).setRoughnessFactor(0.5);
  const prim = doc
    .createPrimitive()
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(g.attributes.position.array)).setBuffer(buffer))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(new Float32Array(g.attributes.normal.array)).setBuffer(buffer))
    .setMaterial(material);
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  summary.push(`${name.padEnd(10)} ${positions.length / 9} triangles`);
}
await new NodeIO().write(output, doc);
console.log(summary.join("\n"));
console.log(`${dropped} triangles de petits détails retirés`);
console.log(`Échelle : longueur ×${scaleLength.toFixed(3)}, largeur et hauteur ×${scaleWidth.toFixed(3)} → ${output}`);
