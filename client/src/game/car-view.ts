import * as THREE from "three";
import type { Physics } from "./physics";
import { CHASSIS_HALF, WHEEL_RADIUS } from "./physics";

/** Représentation 3D de la voiture : un châssis et quatre roues, pilotés par la physique. */
export class CarView {
  readonly group = new THREE.Group();
  private wheels: THREE.Mesh[] = [];

  constructor(private physics: Physics) {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 2, CHASSIS_HALF.y * 2, CHASSIS_HALF.z * 2),
      new THREE.MeshStandardMaterial({ color: 0xe63946, roughness: 0.4 }),
    );
    body.castShadow = true;
    this.group.add(body);

    // Petit « pare-brise » pour repérer l'avant (+z)
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(CHASSIS_HALF.x * 1.6, 0.35, 1.4),
      new THREE.MeshStandardMaterial({ color: 0x1d3557, roughness: 0.2 }),
    );
    cabin.position.set(0, CHASSIS_HALF.y + 0.17, -0.2);
    cabin.castShadow = true;
    this.group.add(cabin);

    const wheelGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.3, 24);
    wheelGeo.rotateZ(Math.PI / 2); // axe du cylindre le long de x
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.castShadow = true;
      this.wheels.push(w);
      this.group.add(w);
    }
  }

  update() {
    const { chassis, vehicle } = this.physics;
    const t = chassis.translation();
    const r = chassis.rotation();
    this.group.position.set(t.x, t.y, t.z);
    this.group.quaternion.set(r.x, r.y, r.z, r.w);

    // Les roues sont enfants du groupe : leurs positions sont en repère du châssis.
    this.wheels.forEach((w, i) => {
      const hard = vehicle.wheelChassisConnectionPointCs(i);
      const len = vehicle.wheelSuspensionLength(i) ?? 0;
      if (hard) w.position.set(hard.x, hard.y - len, hard.z);
      const steer = vehicle.wheelSteering(i) ?? 0;
      const spin = vehicle.wheelRotation(i) ?? 0;
      w.rotation.set(spin, steer, 0, "YXZ");
    });
  }
}
