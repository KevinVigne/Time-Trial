/**
 * Paysage « Heure dorée » (planche « Décor et éléments de piste ») : la piste passe au fond
 * d'une vallée. Trois plans :
 *  - proche (0 à 15 m du bord) : herbe plate, rochers isolés, rien de haut ;
 *  - moyen : collines qui montent en s'éloignant de la piste, bosquets d'arbres, rochers
 *    à l'extérieur des virages pour les annoncer de loin ;
 *  - lointain : deux couches de montagnes en simple silhouette, fondues dans la brume.
 *
 * Le relief (shared/src/relief.ts) est aussi solide dans la physique : sortie de piste par-
 * dessus une bordure, la voiture roule dans l'herbe et bute sur les collines. Tout est déterministe (même paysage à chaque chargement).
 * Budget : ~45 000 triangles et 6 appels de dessin, arbres et rochers instanciés.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Track } from "@time-trial/shared/track";
import { createRelief, decorFor, hash, noise, rng, terrainGrid } from "@time-trial/shared/relief";
import { DECOR } from "./art";


// --- Sol ------------------------------------------------------------------------------

function createTerrain(track: Track): THREE.Mesh {
  // Même grille que le sol physique (shared/src/relief.ts) : on roule sur ce qu'on voit.
  // Après la rotation, les sommets du plan vont ligne par ligne selon z, puis selon x : le
  // même ordre que les hauteurs de la grille.
  const g = terrainGrid(track);
  const geo = new THREE.PlaneGeometry(g.size, g.size, g.segments, g.segments);
  geo.rotateX(-Math.PI / 2);
  geo.translate(g.minX + g.size / 2, 0, g.minZ + g.size / 2);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i++) pos.setY(i, g.heights[i]);

  // Facettes à plat : chaque triangle a sa propre couleur, selon son altitude et sa pente.
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  const fp = flat.getAttribute("position");
  const fn = flat.getAttribute("normal");
  const colors = new Float32Array(fp.count * 3);
  const tones = {
    grass: new THREE.Color(DECOR.grass),
    shade: new THREE.Color(DECOR.grassShade),
    hill: new THREE.Color(DECOR.grassHill),
    gold: new THREE.Color(DECOR.grassGold),
    rock: new THREE.Color(DECOR.rock),
  };
  const c = new THREE.Color();
  for (let i = 0; i < fp.count; i += 3) {
    const x = (fp.getX(i) + fp.getX(i + 1) + fp.getX(i + 2)) / 3;
    const y = (fp.getY(i) + fp.getY(i + 1) + fp.getY(i + 2)) / 3;
    const z = (fp.getZ(i) + fp.getZ(i + 1) + fp.getZ(i + 2)) / 3;
    const steep = fn.getY(i) < 0.8; // pente forte : la roche affleure
    const patch = noise(x * 2.3, z * 2.3) * 0.7 + hash(x, z) * 0.3;
    if (steep) c.copy(tones.rock);
    else if (y > 24) c.copy(patch > 0.5 ? tones.gold : tones.hill);
    else if (y > 7) c.copy(patch > 0.55 ? tones.hill : tones.grass);
    else c.copy(patch < 0.35 ? tones.shade : patch < 0.75 ? tones.grass : tones.hill);
    c.multiplyScalar(0.96 + hash(z, x) * 0.08);
    for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
  }
  flat.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.dispose();

  const mesh = new THREE.Mesh(
    flat,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true }),
  );
  mesh.receiveShadow = true;
  return mesh;
}

// --- Arbres et rochers ---------------------------------------------------------------

/** Colore toute une géométrie (couleur par sommet) avant fusion. */
function tinted(geo: THREE.BufferGeometry, hex: number) {
  const g = geo.toNonIndexed();
  const color = new THREE.Color(hex);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.deleteAttribute("uv");
  return g;
}

/** Trois modèles d'arbre (planche « Kit de décor »), hauteur ~8 à 10 m à l'échelle 1. */
function treeModels(): THREE.BufferGeometry[] {
  const trunk = () => tinted(new THREE.CylinderGeometry(0.28, 0.38, 2.2, 6).translate(0, 1.1, 0), DECOR.trunk);
  const sapin = mergeGeometries([trunk(), tinted(new THREE.ConeGeometry(2.3, 7, 7).translate(0, 5.3, 0), DECOR.tree)]);
  const etage = mergeGeometries([
    trunk(),
    tinted(new THREE.ConeGeometry(2.6, 4.6, 7).translate(0, 4.0, 0), DECOR.tree),
    tinted(new THREE.ConeGeometry(1.8, 3.8, 7).translate(0, 6.9, 0), DECOR.treeLight),
  ]);
  const feuillu = mergeGeometries([
    tinted(new THREE.CylinderGeometry(0.3, 0.4, 3, 6).translate(0, 1.5, 0), DECOR.trunk),
    tinted(new THREE.IcosahedronGeometry(2.6, 0).scale(1, 1.15, 1).translate(0, 5, 0), DECOR.leafy),
  ]);
  return [sapin, etage, feuillu];
}



function instanced(geo: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.Matrix4[]) {
  const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, matrices.length));
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = matrices.length;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// --- Montagnes -----------------------------------------------------------------------

/** Couronne de sommets en simple silhouette : aplat de couleur, la brume fait le reste. */
function mountainRing(center: THREE.Vector2, radius: number, minH: number, maxH: number, color: number, seed: number) {
  const random = rng(seed);
  const steps = 110;
  const positions: number[] = [];
  const tops: { x: number; z: number; y: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const r = radius + (random() - 0.5) * radius * 0.12;
    // Alternance de crêtes et de cols, avec quelques grands sommets
    const peak = i % 2 === 0 ? 0.55 + random() * 0.45 : random() * 0.45;
    const y = minH + (maxH - minH) * peak * (0.6 + 0.4 * noise(Math.cos(a) * 900, Math.sin(a) * 900));
    tops.push({ x: center.x + Math.cos(a) * r, z: center.y + Math.sin(a) * r, y });
  }
  for (let i = 0; i < steps; i++) {
    const t0 = tops[i];
    const t1 = tops[i + 1];
    positions.push(t0.x, -20, t0.z, t1.x, -20, t1.z, t1.x, t1.y, t1.z);
    positions.push(t0.x, -20, t0.z, t1.x, t1.y, t1.z, t0.x, t0.y, t0.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
}

// --- Assemblage ----------------------------------------------------------------------

export function createLandscape(track: Track): THREE.Group {
  const relief = createRelief(track);
  const group = new THREE.Group();
  group.name = "paysage";

  group.add(createTerrain(track));

  const vegetation = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true });
  const models = treeModels();
  // Arbres et rochers : placés dans shared/src/relief.ts, solides dans la physique
  const decor = decorFor(track);
  const up = new THREE.Vector3(0, 1, 0);
  const perModel: THREE.Matrix4[][] = [[], [], []];
  for (const t of decor.trees) {
    const q = new THREE.Quaternion().setFromAxisAngle(up, t.rotY);
    perModel[t.model].push(new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), q, new THREE.Vector3(t.scale, t.scale, t.scale)));
  }
  perModel.forEach((matrices, i) => group.add(instanced(models[i], vegetation, matrices)));

  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: DECOR.rock, roughness: 1, metalness: 0, flatShading: true });
  const rocks = decor.rocks.map((r) =>
    new THREE.Matrix4().compose(
      new THREE.Vector3(r.x, r.y, r.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(r.rx, r.ry, r.rz)),
      new THREE.Vector3(r.sx, r.sy, r.sz),
    ),
  );
  group.add(instanced(rockGeo, rockMat, rocks));

  // Deux couches de montagnes, la plus lointaine plus haute et plus bleutée
  group.add(mountainRing(new THREE.Vector2(relief.center.x, relief.center.z), relief.radius + 360, 55, 140, DECOR.mountainFar, 11));
  group.add(mountainRing(new THREE.Vector2(relief.center.x, relief.center.z), relief.radius + 230, 25, 75, DECOR.mountainNear, 23));

  return group;
}
