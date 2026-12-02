import RAPIER from "@dimforge/rapier3d-compat";
import type { Obstacle, Track } from "./track";

/**
 * Physique du jeu, volontairement indépendante du rendu (aucun import DOM / Three.js).
 * Elle tourne à pas fixe : c'est ce qui permettra plus tard d'enregistrer les inputs
 * et de les rejouer à l'identique (fantômes + validation côté serveur).
 */

export const PHYSICS_HZ = 60;
export const STEP = 1 / PHYSICS_HZ;

export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (droite) .. 1 (gauche)
}

export const NO_INPUT: CarInput = { throttle: 0, brake: 0, steer: 0 };

// Dimensions du châssis (demi-tailles, en mètres)
export const CHASSIS_HALF = { x: 0.9, y: 0.3, z: 2.0 };
export const WHEEL_RADIUS = 0.4;
const SUSPENSION_REST = 0.35;
const WHEEL_X = 0.85;
const WHEEL_Z = 1.3;
const WHEEL_Y = -0.1;

const ENGINE_FORCE = 2600;
const REVERSE_FORCE = 1300;
const BRAKE_FORCE = 60;
const MAX_STEER = 0.5; // radians
const STEER_SPEED = 3.5; // vitesse de braquage (fraction du braquage max par seconde)
const STEER_RETURN = 6; // vitesse de retour au centre
const HIGH_SPEED_STEER = 0.4; // fraction du braquage restant à haute vitesse
const HIGH_SPEED = 40; // m/s

// Boost
const BOOST_DURATION = 1.2; // s
const BOOST_ACCEL = 14; // m/s²
const BOOST_MAX_SPEED = 70; // m/s, pas de poussée au-delà

// Drift : freiner à haute vitesse en braquant fort déclenche une glissade contrôlée.
const DRIFT_MIN_SPEED = 60 / 3.6; // m/s pour déclencher
const DRIFT_EXIT_SPEED = 30 / 3.6; // m/s en dessous : fin du drift
const DRIFT_STEER_MIN = 0.6; // fraction du braquage max requise pour déclencher
const DRIFT_REAR_GRIP = 0.3; // adhérence latérale arrière pendant le drift
const DRIFT_YAW_TORQUE = 6000; // N·m, fait pivoter la voiture dans le virage
const DRIFT_MAX_SLIP = (45 * Math.PI) / 180; // au-delà, plus de couple de rotation
const DRIFT_SPIN_SLIP = (80 * Math.PI) / 180; // au-delà : tête-à-queue, fin du drift
const DRIFT_ALIGN = 0.9; // rad/s : la vitesse se réaligne vers le nez de la voiture
const DRIFT_BRAKE_FACTOR = 0.15; // le frein ne fait qu'entretenir la glisse
const DRIFT_RELEASE_TIME = 0.25; // s sans direction avant de sortir du drift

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

export interface Physics {
  world: RAPIER.World;
  chassis: RAPIER.RigidBody;
  vehicle: RAPIER.DynamicRayCastVehicleController;
  props: Prop[]; // obstacles mobiles (caisses, cônes)
  step(input: CarInput): void;
  reset(): void;
  speedKmh(): number;
  telemetry(): Telemetry;
}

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
  const spawn = { x: track.spawn.x, y: 1.5, z: track.spawn.z };
  const spawnRot = yawQuat(track.spawn.yaw);
  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(spawnRot)
      .setCanSleep(false)
      .setLinearDamping(0.05)
      .setAngularDamping(0.8),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(CHASSIS_HALF.x, CHASSIS_HALF.y, CHASSIS_HALF.z)
      .setDensity(230) // ≈ 1000 kg
      .setFriction(0.1),
    chassis,
  );

  // Véhicule à raycast : 4 roues, avant = +z
  const vehicle = world.createVehicleController(chassis);
  vehicle.indexUpAxis = 1;
  vehicle.setIndexForwardAxis = 2;

  const wheels = [
    { x: WHEEL_X, z: WHEEL_Z }, // 0 avant gauche
    { x: -WHEEL_X, z: WHEEL_Z }, // 1 avant droite
    { x: WHEEL_X, z: -WHEEL_Z }, // 2 arrière gauche
    { x: -WHEEL_X, z: -WHEEL_Z }, // 3 arrière droite
  ];
  wheels.forEach((w, i) => {
    vehicle.addWheel(
      { x: w.x, y: WHEEL_Y, z: w.z },
      { x: 0, y: -1, z: 0 },
      { x: -1, y: 0, z: 0 },
      SUSPENSION_REST,
      WHEEL_RADIUS,
    );
    vehicle.setWheelSuspensionStiffness(i, 30);
    vehicle.setWheelSuspensionCompression(i, 2.4);
    vehicle.setWheelSuspensionRelaxation(i, 2.8);
    vehicle.setWheelMaxSuspensionTravel(i, 0.3);
    vehicle.setWheelFrictionSlip(i, 3);
    vehicle.setWheelSideFrictionStiffness(i, 1);
  });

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
    steerState = approach(steerState, input.steer, (turningIn ? STEER_SPEED : STEER_RETURN) * STEP);

    // --- Drift ---
    if (
      !drifting &&
      input.brake > 0 &&
      fwdSpeed > DRIFT_MIN_SPEED &&
      Math.abs(steerState) >= DRIFT_STEER_MIN
    ) {
      drifting = true;
      driftDir = Math.sign(steerState);
      noSteerTime = 0;
    }
    if (drifting) {
      noSteerTime = input.steer === 0 ? noSteerTime + STEP : 0;
      if (noSteerTime > DRIFT_RELEASE_TIME || fwdSpeed < DRIFT_EXIT_SPEED || Math.abs(slip) > DRIFT_SPIN_SLIP) {
        drifting = false;
      }
    }
    rearGrip = approach(rearGrip, drifting ? DRIFT_REAR_GRIP : 1, (drifting ? 8 : 2.5) * STEP);

    if (drifting) {
      // Couple de rotation tant qu'on braque dans le sens du drift (contre-braquer le calme)
      if (Math.sign(input.steer) === driftDir && Math.abs(slip) < DRIFT_MAX_SLIP) {
        chassis.applyTorqueImpulse({ x: 0, y: driftDir * DRIFT_YAW_TORQUE * STEP, z: 0 }, true);
      }
      // La trajectoire suit peu à peu le nez de la voiture : glisse contrôlable, sans perte de vitesse
      if (speed > 1) {
        const maxTurn = DRIFT_ALIGN * STEP;
        const turn = Math.max(-maxTurn, Math.min(maxTurn, slip));
        const velYaw = Math.atan2(v.x, v.z) - turn;
        chassis.setLinvel({ x: Math.sin(velYaw) * speed, y: v.y, z: Math.cos(velYaw) * speed }, true);
      }
    }

    // --- Boost ---
    if (onBoostPad(t.x, t.y, t.z)) boostTimer = BOOST_DURATION;
    if (boostTimer > 0) {
      boostTimer = Math.max(0, boostTimer - STEP);
      if (speed < BOOST_MAX_SPEED) {
        const imp = chassis.mass() * BOOST_ACCEL * STEP;
        chassis.applyImpulse({ x: fx * imp, y: 0, z: fz * imp }, true);
      }
    }

    // --- Roues ---
    const reversing = input.brake > 0 && input.throttle === 0 && fwdSpeed < 1;
    const engine = reversing ? -REVERSE_FORCE : input.throttle * ENGINE_FORCE;
    const brake = reversing ? 0 : input.brake * BRAKE_FORCE * (drifting ? DRIFT_BRAKE_FACTOR : 1);
    const speedFactor = Math.min(Math.abs(fwdSpeed) / HIGH_SPEED, 1);
    const maxSteer = drifting ? MAX_STEER : MAX_STEER * (1 - (1 - HIGH_SPEED_STEER) * speedFactor);
    for (let i = 0; i < 4; i++) {
      const rear = i >= 2;
      // Propulsion arrière
      vehicle.setWheelEngineForce(i, rear ? engine : 0);
      vehicle.setWheelBrake(i, brake);
      // Direction sur les roues avant
      vehicle.setWheelSteering(i, rear ? 0 : steerState * maxSteer);
      vehicle.setWheelSideFrictionStiffness(i, rear ? rearGrip : drifting ? 0.9 : 1);
      vehicle.setWheelFrictionSlip(i, rear ? 3 * (0.5 + 0.5 * rearGrip) : 3);
    }
    vehicle.updateVehicle(STEP);
    world.step();
  }

  function reset() {
    chassis.setTranslation(spawn, true);
    chassis.setRotation(spawnRot, true);
    chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const { body, obstacle: o } of props) {
      body.setTranslation({ x: o.x, y: o.y, z: o.z }, true);
      body.setRotation(yawQuat(o.yaw), true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    steerState = 0;
    boostTimer = 0;
    drifting = false;
    rearGrip = 1;
    slip = 0;
  }

  function speedKmh() {
    return Math.abs(vehicle.currentVehicleSpeed()) * 3.6;
  }

  function telemetry(): Telemetry {
    return { speedKmh: speedKmh(), boost: boostTimer, drifting, slipDeg: (slip * 180) / Math.PI };
  }

  return { world, chassis, vehicle, props, step, reset, speedKmh, telemetry };
}
