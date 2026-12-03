import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Physics } from "@time-trial/shared/physics";
import { CHASSIS_HALF, MODEL_OFFSET, MODEL_SCALE, MODEL_URL, WHEELS, WHEEL_PART_NAMES } from "@time-trial/shared/car-model";
import { GAME } from "./art";

/**
 * Représentation 3D de la voiture.
 *
 * Le constructeur dresse tout de suite des formes simples, pour que le jeu démarre
 * sans attendre le fichier. `loadModel()` remplace ensuite ces formes par le modèle
 * « Low Poly F1 » : chaque roue est détachée dans un pivot placé sur son centre, ce qui
 * permet de la faire tourner, braquer et suivre la suspension indépendamment de la coque.
 * Si le fichier manque ou échoue, les formes simples restent : le jeu reste jouable.
 */

type Finish = "paint" | "trim" | "keep";
interface PartStyle {
  color: number;
  finish: Finish;
  glow?: number;
}

/**
 * Livrée « Heure dorée », par pièce du modèle (planche « Voiture et fantôme ») :
 * carrosserie bleu pilote, aileron arrière et jantes jaune signal — la signature vue
 * depuis la caméra de poursuite —, nez et aileron avant blancs. Une couleur unie par
 * pièce remplace la texture de livrée d'origine. Le premier préfixe qui correspond gagne.
 */
const LIVERY: [prefix: string, style: PartStyle][] = [
  ["Body Halo", { color: GAME.graphite, finish: "trim" }],
  ["Body", { color: GAME.pilotBlue, finish: "paint" }],
  ["Rear Wing", { color: GAME.signalYellow, finish: "paint" }],
  ["Rim_", { color: GAME.signalYellow, finish: "paint" }],
  ["Front Wing Base", { color: GAME.bodyWhite, finish: "paint" }],
  ["Number", { color: GAME.bodyWhite, finish: "paint" }],
  ["Onboard Camera", { color: GAME.bodyWhite, finish: "paint" }],
  ["Cockpit", { color: GAME.ink, finish: "trim" }],
  ["Exhaust", { color: GAME.metal, finish: "trim" }],
  ["Rear Light", { color: GAME.kerbRed, finish: "trim", glow: 1 }],
  ["Tire_", { color: 0, finish: "keep" }], // flancs texturés d'origine
  ["Bottom", { color: 0, finish: "keep" }], // fond plat, invisible en jeu
  ["", { color: GAME.graphite, finish: "trim" }], // suspensions, rétros, volant…
];

const liveryCache = new Map<string, THREE.Material>();
function liveryMaterial(style: PartStyle): THREE.Material {
  const key = `${style.color}-${style.finish}-${style.glow ?? 0}`;
  let m = liveryCache.get(key);
  if (!m) {
    // Peinture satinée qui accroche le soleil ; pièces techniques plus mates.
    const paint = style.finish === "paint";
    m = new THREE.MeshStandardMaterial({
      color: style.color,
      roughness: paint ? 0.35 : 0.6,
      metalness: paint ? 0.1 : 0.2,
      emissive: style.glow ? style.color : 0x000000,
      emissiveIntensity: style.glow ?? 0,
    });
    liveryCache.set(key, m);
  }
  return m;
}

/**
 * Le chargeur glTF remplace les espaces des noms par « _ » (« Rear Wing » devient
 * « Rear_Wing ») : on compare des noms ramenés à la même forme.
 */
const normalize = (name: string) => name.replace(/_/g, " ");

/** Style d'une pièce : le nom de l'objet, ou celui de son parent pour les pièces en plusieurs morceaux. */
function styleFor(object: THREE.Object3D): PartStyle {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) {
    const name = normalize(o.name);
    const hit = LIVERY.find(([prefix]) => prefix !== "" && name.startsWith(normalize(prefix)));
    if (hit) return hit[1];
  }
  return LIVERY[LIVERY.length - 1][1];
}

/** Fantôme : blanc givré translucide, jamais coloré, pour ne pas voler la vedette au joueur. */
const ghostMaterial = new THREE.MeshStandardMaterial({
  color: GAME.ghost,
  roughness: 0.5,
  metalness: 0,
  emissive: GAME.ghost,
  emissiveIntensity: 0.12,
  transparent: true,
  opacity: 0.45,
  depthWrite: false,
});

/**
 * Fusionne les pièces fixes d'un modèle en un maillage par matériau.
 *
 * Le modèle compte 33 pièces : autant d'appels de dessin par voiture, plus la passe
 * d'ombres. Une fois la livrée appliquée, la coque n'utilise qu'une poignée de matériaux ;
 * fusionner ramène la voiture du joueur à une vingtaine d'appels (roues comprises) et le
 * fantôme, tout d'un même matériau, à 5. Les roues ne sont pas concernées : elles sont
 * déjà détachées dans leurs pivots, car elles tournent.
 */
function mergeByMaterial(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const merged: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    // Géométrie ramenée dans le repère de `root`, réduite aux attributs communs.
    const geo = (mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()).applyMatrix4(
      new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld),
    );
    for (const name of Object.keys(geo.attributes)) if (name !== "position" && name !== "normal") geo.deleteAttribute(name);
    const list = buckets.get(mesh.material) ?? [];
    list.push(geo);
    buckets.set(mesh.material, list);
    merged.push(mesh);
  });
  for (const mesh of merged) mesh.removeFromParent();
  for (const [material, geos] of buckets) {
    const geometry = mergeGeometries(geos);
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, material);
    const sample = merged.find((m) => m.material === material)!;
    mesh.castShadow = sample.castShadow;
    mesh.renderOrder = sample.renderOrder;
    root.add(mesh);
  }
}

export interface CarViewOptions {
  /** Voiture fantôme : translucide, sans ombre, pour ne pas masquer la piste. */
  ghost?: boolean;
}

export class CarView {
  readonly group = new THREE.Group();
  /** Pivots des 4 roues, dans l'ordre des roues de la physique. */
  private wheelPivots: THREE.Object3D[] = [];
  private placeholders = new THREE.Group();
  private modelLoaded = false;

  constructor(
    private physics: Physics,
    private options: CarViewOptions = {},
  ) {
    this.group.add(this.placeholders);
    this.buildPlaceholders();
  }

  /** Formes de secours : une caisse, un pare-brise et quatre cylindres. */
  private buildPlaceholders() {
    const ghost = this.options.ghost === true;
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 2, CHASSIS_HALF.y * 2, CHASSIS_HALF.z * 2),
      ghost ? ghostMaterial : liveryMaterial({ color: GAME.pilotBlue, finish: "paint" }),
    );
    body.castShadow = !ghost;
    this.placeholders.add(body);


    // Repère visuel de l'avant (+z)
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 1.6, 0.35, 1.4),
      ghost ? ghostMaterial : liveryMaterial({ color: GAME.ink, finish: "trim" }),
    );
    cabin.position.set(0, CHASSIS_HALF.y + 0.17, 0.2);
    cabin.castShadow = !ghost;
    this.placeholders.add(cabin);

    const wheelMat = ghost ? ghostMaterial : liveryMaterial({ color: GAME.ink, finish: "trim" });
    for (const w of WHEELS) {
      const geo = new THREE.CylinderGeometry(w.radius, w.radius, 0.3, 24);
      geo.rotateZ(Math.PI / 2); // axe du cylindre le long de x
      const pivot = new THREE.Group();
      const mesh = new THREE.Mesh(geo, wheelMat);
      mesh.castShadow = !ghost;
      pivot.add(mesh);
      this.placeholders.add(pivot);
      this.wheelPivots.push(pivot);
    }
  }

  /**
   * Charge le modèle 3D et remplace les formes de secours.
   * Ne lève pas : en cas d'échec, renvoie false et laisse les formes en place.
   */
  async loadModel(): Promise<boolean> {
    const url = `${import.meta.env.BASE_URL ?? "/"}${MODEL_URL}`;
    let root: THREE.Object3D;
    try {
      root = (await new GLTFLoader().loadAsync(url)).scene;
    } catch (err) {
      console.warn(`Modèle ${url} indisponible, formes simples conservées.`, err);
      return false;
    }

    // Mise à l'échelle et recalage : l'origine du modèle vient sur celle du corps rigide.
    root.scale.setScalar(MODEL_SCALE);
    root.position.set(MODEL_OFFSET.x, MODEL_OFFSET.y, MODEL_OFFSET.z);
    this.group.add(root);
    this.group.updateMatrixWorld(true);

    // Livrée (ou blanc givré pour le fantôme) AVANT de détacher les roues dans leurs
    // pivots : sinon le parcours de `root` ne les trouverait plus.
    const ghost = this.options.ghost === true;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = !ghost;
      if (ghost) {
        mesh.material = ghostMaterial;
        mesh.renderOrder = 1;
        return;
      }
      const style = styleFor(mesh);
      if (style.finish !== "keep") mesh.material = liveryMaterial(style);
    });

    // Un pivot par roue, placé sur le centre de la roue : `attach` déplace les pièces
    // sans changer leur position à l'écran, mais les fait tourner autour de ce centre.
    const pivots: THREE.Object3D[] = [];
    WHEELS.forEach((w, i) => {
      const pivot = new THREE.Group();
      pivot.position.set(w.x, w.yCenter, w.z);
      this.group.add(pivot);
      pivot.updateMatrixWorld(true);
      for (const name of WHEEL_PART_NAMES[i]) {
        const part = root.getObjectByName(name);
        if (part) pivot.attach(part);
        else console.warn(`Pièce de roue « ${name} » absente du modèle.`);
      }
      pivots.push(pivot);
    });

    // Coque : une pièce par matériau. Pour le fantôme, chaque roue aussi (un seul matériau).
    mergeByMaterial(root);
    if (ghost) for (const pivot of pivots) mergeByMaterial(pivot);

    this.group.remove(this.placeholders);
    this.wheelPivots = pivots;
    this.modelLoaded = true;
    return true;
  }

  /** true si le modèle 3D est affiché (false = formes de secours). */
  get usingModel() {
    return this.modelLoaded;
  }

  update() {
    const { chassis, vehicle } = this.physics;
    const t = chassis.translation();
    const r = chassis.rotation();
    this.group.position.set(t.x, t.y, t.z);
    this.group.quaternion.set(r.x, r.y, r.z, r.w);

    // Les pivots sont enfants du groupe : leurs positions sont dans le repère du châssis.
    this.wheelPivots.forEach((pivot, i) => {
      const w = WHEELS[i];
      const hard = vehicle.wheelChassisConnectionPointCs(i);
      const len = vehicle.wheelSuspensionLength(i);
      if (hard && len != null) pivot.position.set(hard.x, hard.y - len, hard.z);
      else pivot.position.set(w.x, w.yCenter, w.z);
      const steer = vehicle.wheelSteering(i) ?? 0;
      const spin = vehicle.wheelRotation(i) ?? 0;
      pivot.rotation.set(spin, steer, 0, "YXZ");
    });
  }
}
