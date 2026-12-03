import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Physics } from "./physics";
import { CHASSIS_HALF, MODEL_OFFSET, MODEL_SCALE, MODEL_URL, WHEELS, WHEEL_PART_NAMES } from "./car-model";

/**
 * Représentation 3D de la voiture.
 *
 * Le constructeur dresse tout de suite des formes simples, pour que le jeu démarre
 * sans attendre le fichier. `loadModel()` remplace ensuite ces formes par le modèle
 * « Low Poly F1 » : chaque roue est détachée dans un pivot placé sur son centre, ce qui
 * permet de la faire tourner, braquer et suivre la suspension indépendamment de la coque.
 * Si le fichier manque ou échoue, les formes simples restent : le jeu reste jouable.
 */
export class CarView {
  readonly group = new THREE.Group();
  /** Pivots des 4 roues, dans l'ordre des roues de la physique. */
  private wheelPivots: THREE.Object3D[] = [];
  private placeholders = new THREE.Group();
  private modelLoaded = false;

  constructor(private physics: Physics) {
    this.group.add(this.placeholders);
    this.buildPlaceholders();
  }

  /** Formes de secours : une caisse, un pare-brise et quatre cylindres. */
  private buildPlaceholders() {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 2, CHASSIS_HALF.y * 2, CHASSIS_HALF.z * 2),
      new THREE.MeshStandardMaterial({ color: 0xe63946, roughness: 0.4 }),
    );
    body.castShadow = true;
    this.placeholders.add(body);

    // Repère visuel de l'avant (+z)
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 1.6, 0.35, 1.4),
      new THREE.MeshStandardMaterial({ color: 0x1d3557, roughness: 0.2 }),
    );
    cabin.position.set(0, CHASSIS_HALF.y + 0.17, 0.2);
    cabin.castShadow = true;
    this.placeholders.add(cabin);

    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    for (const w of WHEELS) {
      const geo = new THREE.CylinderGeometry(w.radius, w.radius, 0.3, 24);
      geo.rotateZ(Math.PI / 2); // axe du cylindre le long de x
      const pivot = new THREE.Group();
      const mesh = new THREE.Mesh(geo, wheelMat);
      mesh.castShadow = true;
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

    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });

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
