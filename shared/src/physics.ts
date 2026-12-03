import RAPIER from "@dimforge/rapier3d-compat";
import type { Obstacle, Track } from "./track";
import { tuning as T } from "./tuning";
import { CHASSIS_HALF, CHASSIS_MASS, CHASSIS_REST_HEIGHT, WHEELS } from "./car-model";

/**
 * Physique du jeu, volontairement indépendante du rendu (aucun import DOM / Three.js).
 *
 * Elle doit être **reproductible au bit près** : le fantôme et la validation serveur
 * rejouent les commandes d'un tour et doivent retrouver exactement le même temps.
 * D'où trois règles :
 *  - pas fixe de 1/60 s ;
 *  - chaque tour part d'un monde **neuf** : `reset()` reconstruit tout, car Rapier garde
 *    des caches internes (impulsions de contact, état des roues) qu'un simple repositionnement
 *    ne vide pas ;
 *  - le monde neuf est posé pendant SETTLE_STEPS pas, puis le jeu le fige jusqu'à la
 *    première commande : le temps passé à attendre sur la ligne ne change rien.
 */

export const PHYSICS_HZ = 60;
export const STEP = 1 / PHYSICS_HZ;

/** Pas simulés à la création d'un monde, le temps que la voiture se pose sur ses roues. */
export const SETTLE_STEPS = 120;

export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (droite) .. 1 (gauche)
}

export const NO_INPUT: CarInput = { throttle: 0, brake: 0, steer: 0 };

// La géométrie (châssis, position et rayon des roues) vient du modèle 3D : voir car-model.ts.
// Les valeurs de conduite (moteur, direction, drift, suspension…) sont dans tuning.ts.
const SUSPENSION_REST = 0.35;




export interface Telemetry {
  speedKmh: number;
  boost: number; // secondes de boost restantes
  drifting: boolean;
  slipDeg: number; // angle entre le nez de la voiture et sa trajectoire
}

export interface Prop {
  body: RAPIER.RigidBody;
  obstacle: Obstacle;
}

/**
 * Accès à la simulation. `world`, `chassis`, `vehicle` et `props` changent d'objet à chaque
 * `reset()` : il faut les relire à chaque utilisation, ne pas les garder de côté.
 */
export interface Physics {
  readonly world: RAPIER.World;
  readonly chassis: RAPIER.RigidBody;
  readonly vehicle: RAPIER.DynamicRayCastVehicleController;
  readonly props: Prop[]; // obstacles mobiles (caisses, cônes)
  step(input: CarInput): void;
  /** Reconstruit un monde neuf et repose la voiture sur la ligne de départ. */
  reset(): void;
  /** Libère la mémoire WebAssembly ; l'objet n'est plus utilisable ensuite. */
  dispose(): void;
  speedKmh(): number;
  telemetry(): Telemetry;
}

type Simulation = Omit<Physics, "reset" | "dispose"> & { free(): void };

function yawQuat(yaw: number) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

function wrapAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function approach(value: number, target: number, maxDelta: number) {
  if (value < target) return Math.min(value + maxDelta, target);
  return Math.max(value - maxDelta, target);
}

function shapeDesc(o: Obstacle): RAPIER.ColliderDesc {
  switch (o.shape.type) {
    case "box":
      return RAPIER.ColliderDesc.cuboid(o.shape.hx, o.shape.hy, o.shape.hz);
    case "cylinder":
      return RAPIER.ColliderDesc.cylinder(o.shape.halfHeight, o.shape.radius);
    case "cone":
      return RAPIER.ColliderDesc.cone(o.shape.halfHeight, o.shape.radius);
  }
}

export async function createPhysics(track: Track): Promise<Physics> {
  await RAPIER.init();

  const fresh = () => {
    const created = buildSimulation(track);
    for (let i = 0; i < SETTLE_STEPS; i++) created.step(NO_INPUT);
    return created;
  };
  let sim = fresh();

  return {
    get world() {
      return sim.world;
    },
    get chassis() {
      return sim.chassis;
    },
    get vehicle() {
      return sim.vehicle;
    },
    get props() {
      return sim.props;
    },
    step: (input) => sim.step(input),
    reset() {
      sim.free();
      sim = fresh();
    },
    dispose() {
      sim.free();
    },
    speedKmh: () => sim.speedKmh(),
    telemetry: () => sim.telemetry(),
  };
}

/** Construit un monde complet : sol, murs, obstacles, voiture. Toujours dans le même ordre. */
function buildSimulation(track: Track): Simulation {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = STEP;

  // Sol : grand pavé fixe dont la face supérieure est à y = 0.
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0).setFriction(1),
  );

  // Murs du circuit
  for (const w of track.walls) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(track.wallThickness / 2, track.wallHeight / 2, w.halfLength)
        .setTranslation(w.x, track.wallHeight / 2, w.z)
        .setRotation(yawQuat(w.yaw))
        .setFriction(0.2),
    );
  }

  // Obstacles : fixes, ou corps dynamiques qu'on peut percuter
  const props: Prop[] = [];
  for (const o of track.obstacles) {
    if (o.dynamic) {
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(o.x, o.y, o.z).setRotation(yawQuat(o.yaw)),
      );
      world.createCollider(shapeDesc(o).setDensity(o.shape.type === "cone" ? 20 : 40).setFriction(0.6), body);
      props.push({ body, obstacle: o });
    } else {
      world.createCollider(
        shapeDesc(o).setTranslation(o.x, o.y, o.z).setRotation(yawQuat(o.yaw)).setFriction(0.3),
      );
    }
  }

  // Châssis
  // À peine au-dessus de la hauteur de repos : la voiture se pose sans rebondir.
  const spawn = { x: track.spawn.x, y: CHASSIS_REST_HEIGHT + 0.02, z: track.spawn.z };
  const spawnRot = yawQuat(track.spawn.yaw);
  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(spawnRot)
      .setCanSleep(false)
      .setLinearDamping(T.linearDamping)
      .setAngularDamping(T.angularDamping),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(CHASSIS_HALF.x, CHASSIS_HALF.y, CHASSIS_HALF.z)
      .setMass(CHASSIS_MASS)
      .setFriction(0.1),
    chassis,
  );

  // Véhicule à raycast : 4 roues, avant = +z
  const vehicle = world.createVehicleController(chassis);
  vehicle.indexUpAxis = 1;
  vehicle.setIndexForwardAxis = 2;

  // Ordre des roues : 0 avant gauche, 1 avant droite, 2 arrière gauche, 3 arrière droite.
  // Le point d'attache est au-dessus du centre de la roue, de la longueur de la suspension.
  for (const w of WHEELS) {
    vehicle.addWheel(
      { x: w.x, y: w.yCenter + SUSPENSION_REST, z: w.z },
      { x: 0, y: -1, z: 0 },
      { x: -1, y: 0, z: 0 },
      SUSPENSION_REST,
      w.radius,
    );
  }

  // État de conduite
  let steerState = 0;
  let boostTimer = 0;
  let drifting = false;
  let driftDir = 0;
  let noSteerTime = 0;
  let rearGrip = 1;
  let slip = 0;

  function onBoostPad(x: number, y: number, z: number) {
    if (y > 2.5) return false;
    for (const p of track.boostPads) {
      const dx = x - p.x;
      const dz = z - p.z;
      const along = dx * Math.sin(p.yaw) + dz * Math.cos(p.yaw);
      const across = dx * Math.cos(p.yaw) - dz * Math.sin(p.yaw);
      if (Math.abs(along) <= p.halfLength && Math.abs(across) <= p.halfWidth) return true;
    }
    return false;
  }

  function step(input: CarInput) {
    const t = chassis.translation();
    const q = chassis.rotation();
    const v = chassis.linvel();
    // Direction du nez (+z local) projetée à l'horizontale
    const carYaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const fx = Math.sin(carYaw);
    const fz = Math.cos(carYaw);
    const speed = Math.hypot(v.x, v.z);
    const fwdSpeed = v.x * fx + v.z * fz;
    slip = speed > 2 ? wrapAngle(Math.atan2(v.x, v.z) - carYaw) : 0;

    // Direction progressive : c'est ce qui donne un « angle » de braquage au clavier
    const turningIn = input.steer !== 0 && (steerState === 0 || Math.sign(input.steer) === Math.sign(steerState));
    steerState = approach(steerState, input.steer, (turningIn ? T.steerSpeed : T.steerReturn) * STEP);

    // --- Drift ---
    if (
      !drifting &&
      input.brake > 0 &&
      fwdSpeed > (T.driftMinSpeedKmh / 3.6) &&
      Math.abs(steerState) >= T.driftSteerMin
    ) {
      drifting = true;
      driftDir = Math.sign(steerState);
      noSteerTime = 0;
    }
    if (drifting) {
      noSteerTime = input.steer === 0 ? noSteerTime + STEP : 0;
      if (noSteerTime > T.driftReleaseTime || fwdSpeed < (T.driftExitSpeedKmh / 3.6) || Math.abs(slip) > ((T.driftSpinSlipDeg * Math.PI) / 180)) {
        drifting = false;
      }
    }
    rearGrip = approach(rearGrip, drifting ? T.driftRearGrip : 1, (drifting ? 8 : 2.5) * STEP);

    if (drifting) {
      // Couple de rotation tant qu'on braque dans le sens du drift (contre-braquer le calme)
      if (Math.sign(input.steer) === driftDir && Math.abs(slip) < ((T.driftMaxSlipDeg * Math.PI) / 180)) {
        chassis.applyTorqueImpulse({ x: 0, y: driftDir * T.driftYawTorque * STEP, z: 0 }, true);
      }
      // La trajectoire suit peu à peu le nez de la voiture : glisse contrôlable, sans perte de vitesse
      if (speed > 1) {
        const maxTurn = T.driftAlign * STEP;
        const turn = Math.max(-maxTurn, Math.min(maxTurn, slip));
        const velYaw = Math.atan2(v.x, v.z) - turn;
        chassis.setLinvel({ x: Math.sin(velYaw) * speed, y: v.y, z: Math.cos(velYaw) * speed }, true);
      }
    }

    // --- Boost ---
    if (onBoostPad(t.x, t.y, t.z)) boostTimer = T.boostDuration;
    if (boostTimer > 0) {
      boostTimer = Math.max(0, boostTimer - STEP);
      if (speed < T.boostMaxSpeed) {
        const imp = chassis.mass() * T.boostAccel * STEP;
        chassis.applyImpulse({ x: fx * imp, y: 0, z: fz * imp }, true);
      }
    }

    // --- Roues ---
    const reversing = input.brake > 0 && input.throttle === 0 && fwdSpeed < 1;
    const engine = reversing ? -T.reverseForce : input.throttle * T.engineForce;
    const brake = reversing ? 0 : input.brake * T.brakeForce * (drifting ? T.driftBrakeFactor : 1);
    const speedFactor = Math.min(Math.abs(fwdSpeed) / T.highSpeed, 1);
    const maxSteer = drifting ? T.maxSteer : T.maxSteer * (1 - (1 - T.highSpeedSteer) * speedFactor);
    chassis.setLinearDamping(T.linearDamping);
    chassis.setAngularDamping(T.angularDamping);
    for (let i = 0; i < 4; i++) {
      const rear = !WHEELS[i].front;
      vehicle.setWheelSuspensionStiffness(i, T.suspStiffness);
      vehicle.setWheelSuspensionCompression(i, T.suspCompression);
      vehicle.setWheelSuspensionRelaxation(i, T.suspRelaxation);
      vehicle.setWheelMaxSuspensionTravel(i, T.suspTravel);
      // Propulsion arrière
      vehicle.setWheelEngineForce(i, rear ? engine : 0);
      vehicle.setWheelBrake(i, brake);
      // Direction sur les roues avant
      vehicle.setWheelSteering(i, rear ? 0 : steerState * maxSteer);
      vehicle.setWheelSideFrictionStiffness(i, T.sideFriction * (rear ? rearGrip : drifting ? 0.9 : 1));
      vehicle.setWheelFrictionSlip(i, rear ? T.frictionSlip * (0.5 + 0.5 * rearGrip) : T.frictionSlip);
    }
    vehicle.updateVehicle(STEP);
    world.step();
  }

  function free() {
    world.removeVehicleController(vehicle);
    world.free();
  }

  function speedKmh() {
    return Math.abs(vehicle.currentVehicleSpeed()) * 3.6;
  }

  function telemetry(): Telemetry {
    return { speedKmh: speedKmh(), boost: boostTimer, drifting, slipDeg: (slip * 180) / Math.PI };
  }

  return { world, chassis, vehicle, props, step, free, speedKmh, telemetry };
}
