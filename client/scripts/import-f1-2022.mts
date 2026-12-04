/**
 * Convertit le modèle « F1 2022 » (STL, une seule pièce sans couleurs) en GLB prêt pour le jeu.
 *
 *   npm run import:f1-2022 -w client -- <chemin/vers/f1+2022.stl>
 *
 * Le STL n'a ni matériaux ni noms : on le découpe en pièces connexes, puis on range chaque
 * pièce par sa position (roues, aileron avant, aileron arrière, pièces techniques,
 * carrosserie). Le résultat est écrit directement dans le repère du corps physique :
 *   - les roues sont recentrées sur les roues simulées et mises à leur rayon, pour qu'elles
 *     touchent le sol et tournent comme dans la physique ;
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
import { CHASSIS_REST_HEIGHT, WHEELS } from "@time-trial/shared/car-model";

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
  const wheel = wheelOf(part);
  if (wheel !== null) {
    const w = WHEELS[wheel];
    const srcCenter = new THREE.Vector3(
      wheel % 2 === 0 ? SRC.centerX + SRC.halfTrack : SRC.centerX - SRC.halfTrack,
      wheel < 2 ? SRC.frontAxleY : SRC.rearAxleY,
      SRC.wheelCenterZ,
    );
    const k = w.radius / SRC.wheelRadius;
    for (const t of part.tris) {
      // Jante : triangles proches de l'axe ; pneu : la bande extérieure
      const c = [0, 1, 2].map((i) => new THREE.Vector3().fromBufferAttribute(pos, index[t + i]));
      const centroid = c[0].clone().add(c[1]).add(c[2]).divideScalar(3);
      const radial = Math.hypot(centroid.y - srcCenter.y, centroid.z - srcCenter.z);
      const name = `${radial < SRC.wheelRadius * 0.62 ? "Rim" : "Tire"}_${WHEEL_SUFFIX[wheel]}`;
      for (const v of c) {
        const d = v.clone().sub(srcCenter).multiplyScalar(k);
        // Même passage de repère que la carrosserie, sans translation : axe x conservé
        push(name, w.x + d.x, w.yCenter + d.z, w.z - d.y);
      }
    }
    continue;
  }
  const name = ZONE_NAME[zoneOf(part)];
  for (const t of part.tris) {
    for (let k = 0; k < 3; k++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, index[t + k]);
      push(name, ...bodyPoint(v.x, v.y, v.z));
    }
  }
}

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
