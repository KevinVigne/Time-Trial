import * as THREE from "three";
import type { Physics } from "@time-trial/shared/physics";
import { HITBOXES, TIRE_HALF_WIDTH, WHEELS } from "@time-trial/shared/car-model";

/**
 * Affiche la hitbox de la voiture en fil de fer (outil d'administration) : les pavés de la
 * carrosserie en jaune, les roues en cyan. Elle suit le corps physique, pas le modèle 3D.
 */
export class HitboxView {
  readonly group = new THREE.Group();

  constructor(private physics: Physics) {
    const body = new THREE.LineBasicMaterial({ color: 0xffd23c, depthTest: false, transparent: true });
    const tire = new THREE.LineBasicMaterial({ color: 0x2fd3c4, depthTest: false, transparent: true });
    for (const b of HITBOXES) {
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(b.hx * 2, b.hy * 2, b.hz * 2)), body);
      lines.position.set(b.x, b.y, b.z);
      this.group.add(lines);
    }
    WHEELS.forEach((w, i) => {
      const geo = new THREE.CylinderGeometry(w.radius * 0.96, w.radius * 0.96, TIRE_HALF_WIDTH[i] * 2, 16);
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 1), tire);
      lines.position.set(w.x, w.yCenter, w.z);
      lines.rotation.z = Math.PI / 2;
      this.group.add(lines);
    });
    this.group.renderOrder = 10; // par-dessus la voiture
    this.group.visible = false;
    this.group.name = "hitbox";
  }

  update() {
    if (!this.group.visible) return;
    const t = this.physics.chassis.translation();
    const q = this.physics.chassis.rotation();
    this.group.position.set(t.x, t.y, t.z);
    this.group.quaternion.set(q.x, q.y, q.z, q.w);
  }
}
