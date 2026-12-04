import RAPIER from "@dimforge/rapier3d-compat";
import type { Obstacle, Track } from "./track";
import { tuning as T } from "./tuning";
import { CENTER_OF_MASS, CHASSIS_INERTIA, CHASSIS_MASS, CHASSIS_REST_HEIGHT, HITBOXES, TIRE_HALF_WIDTH, WHEELS } from "./car-model";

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

const WHEELBASE = Math.max(...WHEELS.map((w) => w.z)) - Math.min(...WHEELS.map((w) => w.z));

/** Passages de rapport de la voiture Stadium de Trackmania 2020 (km/h). */
export const GEAR_SHIFTS_KMH = [102, 162, 235, 342] as const;

/**
 * Accélération à plein gaz (m/s²) selon la vitesse (km/h). Estimation : 0-100 en ~1,6 s,
 * 0-200 en ~4,5 s, puis de plus en plus lent ; plus rien à 1000 km/h, la vitesse max du jeu.
 */
const ACCEL_BY_KMH: readonly (readonly [number, number])[] = [
  [0, 20], [100, 14], [160, 9], [235, 5], [340, 2.6], [450, 1.3], [600, 0.5], [1000, 0],
];

/**
 * Rayon de virage à fond de braquage (m) selon la vitesse (km/h). Avec 120 m/s²
 * d'adhérence, la voiture ne commence à glisser qu'autour de 600 km/h, comme sur route.
 */
const RADIUS_BY_KMH: readonly (readonly [number, number])[] = [
  [0, 6], [50, 8], [100, 15], [150, 24], [200, 36], [300, 70], [400, 115], [500, 165], [600, 225], [800, 380], [1000, 560],
];

/** Interpolation linéaire dans une table (x croissants), bornée aux extrémités. */
function curve(table: readonly (readonly [number, number])[], x: number) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    if (x <= x1) {
      const [x0, y0] = table[i - 1];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1][1];
}

/** Tourne un vecteur horizontal (x, z) d'un angle de lacet (> 0 = vers la gauche, +x). */
function rotate(x: number, z: number, a: number): [number, number] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c + z * s, -x * s + z * c];
}

export interface Telemetry {
  speedKmh: number;
  boost: number; // secondes de boost restantes
  drifting: boolean;
  slipDeg: number; // angle entre le nez de la voiture et sa trajectoire
  gear: number; // rapport engagé, 1 à 5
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

// Groupes de collision : les roues de la hitbox ignorent le sol.
const GROUND = 0x0001;
const CAR = 0x0002;
const ALL = 0xffff;
/** Groupes Rapier : appartenance sur les 16 bits hauts, filtre sur les 16 bits bas. */
const groups = (membership: number, filter: number) => (membership << 16) | filter;

/** Construit un monde complet : sol, murs, obstacles, voiture. Toujours dans le même ordre. */
function buildSimulation(track: Track): Simulation {
  const world = new RAPIER.World({ x: 0, y: -T.gravity, z: 0 });
  world.timestep = STEP;

  // Sol : grand pavé fixe dont la face supérieure est à y = 0.
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(3000, 0.5, 3000)
      .setTranslation(0, -0.5, 0)
      .setFriction(1)
      .setCollisionGroups(groups(GROUND, ALL)),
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
      .setCcdEnabled(true) // à 300 km/h, la voiture parcourt 1,4 m par pas : sans CCD, elle traverserait les murs
      .setAngularDamping(0.5)
      // Masse et inertie fixées ici : les pièces de la hitbox n'ont pas de densité, leur
      // forme ne change donc pas la tenue de route.
      .setAdditionalMassProperties(CHASSIS_MASS, CENTER_OF_MASS, CHASSIS_INERTIA, { x: 0, y: 0, z: 0, w: 1 }),
  );
  // Hitbox de la carrosserie : plusieurs pavés qui suivent la forme de la F1
  for (const b of HITBOXES) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.hx, b.hy, b.hz)
        .setTranslation(b.x, b.y, b.z)
        .setDensity(0)
        .setFriction(0.1)
        .setCollisionGroups(groups(CAR, ALL)),
      chassis,
    );
  }
  // Hitbox des roues : cylindres couchés, qui touchent murs et obstacles mais pas le sol
  // (le contact au sol reste celui des rayons de suspension).
  const tireRot = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }; // axe du cylindre : y → x
  WHEELS.forEach((w, i) => {
    world.createCollider(
      RAPIER.ColliderDesc.cylinder(TIRE_HALF_WIDTH[i], w.radius * 0.96)
        .setTranslation(w.x, w.yCenter, w.z)
        .setRotation(tireRot)
        .setDensity(0)
        // Sans frottement : contre un mur, la roue glisse au lieu d'y grimper et de retourner la voiture
        .setFriction(0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(groups(CAR, ALL & ~GROUND)),
      chassis,
    );
  });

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
  let boostTimer = 0;
  let gear = 1;
  let shiftTimer = 0;
  let drifting = false;
  let driftDir = 0;
  let noSteerTime = 0;
  let driftTime = 0;
  let slip = 0;
  let yawRate = 0;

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

  /**
   * Modèle de conduite « arcade » façon Trackmania : la vitesse et le lacet sont pilotés
   * directement, Rapier ne gère que la suspension, la gravité et les chocs.
   *  - accélération selon une courbe par vitesse, coupée un instant à chaque rapport ;
   *  - braquage immédiat, rayon de virage qui grandit avec la vitesse ;
   *  - adhérence « collée » : la trajectoire suit le nez dans la limite de `gripAccel` ;
   *  - drift : frein + braquage au-dessus de `driftMinKmh`, virage plus serré, presque sans perte.
   */
  function step(input: CarInput) {
    world.gravity = { x: 0, y: -T.gravity, z: 0 };
    const t = chassis.translation();
    const q = chassis.rotation();
    const v = chassis.linvel();
    const w = chassis.angvel();
    const carYaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const fx = Math.sin(carYaw);
    const fz = Math.cos(carYaw);
    let vx = v.x;
    let vz = v.z;
    let speed = Math.hypot(vx, vz);
    const fwdSpeed = vx * fx + vz * fz;
    const kmh = Math.abs(fwdSpeed) * 3.6;
    slip = speed > 2 ? wrapAngle(Math.atan2(vx, vz) - carYaw) : 0;

    let contacts = 0;
    for (let i = 0; i < 4; i++) if (vehicle.wheelIsInContact(i)) contacts++;
    const grounded = contacts >= 2;

    // Rapport engagé (sert à la pause de passage et à l'affichage)
    let newGear = 1;
    for (const g of GEAR_SHIFTS_KMH) if (kmh >= g) newGear++;
    if (newGear > gear && input.throttle > 0) shiftTimer = T.shiftTime;
    gear = newGear;
    shiftTimer = Math.max(0, shiftTimer - STEP);

    // Braquage immédiat : la commande est l'angle (clavier = à fond)
    const steer = Math.max(-1, Math.min(1, input.steer));
    const radius = curve(RADIUS_BY_KMH, kmh) * T.turnRadius;
    const gripTurn = (fwdSpeed / radius) * steer; // rad/s, > 0 = vers la gauche

    // --- Drift : entrée, maintien, sortie ---
    if (
      grounded &&
      !drifting &&
      input.brake > 0 &&
      fwdSpeed * 3.6 > T.driftMinKmh &&
      Math.abs(steer) >= T.driftSteerMin
    ) {
      drifting = true;
      driftDir = Math.sign(steer);
      noSteerTime = 0;
      driftTime = 0;
    }
    if (drifting) {
      // Braquer dans un sens ou dans l'autre garde le drift : contre-braquer sert à le doser.
      driftTime += STEP;
      noSteerTime = Math.abs(steer) > 0.1 ? 0 : noSteerTime + STEP;
      const angle = -slip; // cap de la voiture moins cap de la trajectoire
      const straightened = driftTime > 0.25 && angle * driftDir < (2 * Math.PI) / 180;
      // Vitesse totale (pas la vitesse vers l'avant) : en travers, celle-ci chute sans que la voiture ralentisse
      if (noSteerTime > T.driftReleaseTime || speed * 3.6 < T.driftExitKmh || straightened) drifting = false;
    }

    if (grounded) {
      // --- Longitudinal ---
      const reversing = !drifting && input.brake > 0 && input.throttle === 0 && fwdSpeed < 1;
      let accel = 0; // le long du nez
      if (reversing) {
        if (-fwdSpeed * 3.6 < T.reverseMaxKmh) accel = -T.reverseAccel;
      } else if (input.throttle > 0 && shiftTimer === 0) {
        accel = input.throttle * curve(ACCEL_BY_KMH, Math.max(0, fwdSpeed) * 3.6) * T.power;
      }
      if (drifting) {
        // Pendant un drift, le moteur pousse dans le sens de la glisse
        accel *= Math.cos(slip);
      }
      let decel = 0; // s'oppose au mouvement
      if (!reversing && input.brake > 0) decel += input.brake * T.brakeDecel * (drifting ? T.driftBrakeFactor : 1);
      if (input.throttle === 0 && !reversing) decel += T.coastDecel;
      // Plus la voiture est en travers, plus elle freine : rien à 0°, `driftDrag` à 90°, le double à 180°
      if (drifting) decel += T.driftDrag * (1 - Math.cos(slip));

      // Boost : pousse vers l'avant
      if (onBoostPad(t.x, t.y, t.z)) boostTimer = T.boostDuration;
      if (boostTimer > 0) accel += T.boostAccel;

      vx += fx * accel * STEP;
      vz += fz * accel * STEP;
      speed = Math.hypot(vx, vz);
      if (speed > 0) {
        const kept = Math.max(0, speed - decel * STEP) / speed;
        vx *= kept;
        vz *= kept;
        speed *= kept;
      }

      // --- Lacet et trajectoire ---
      if (drifting) {
        // La trajectoire tourne plus serré qu'en adhérence, et la voiture se met en travers
        const driftRadius = curve(RADIUS_BY_KMH, speed * 3.6) * T.turnRadius;
        const into = Math.sign(steer) === driftDir ? Math.abs(steer) : 0;
        const turn = driftDir * (speed / driftRadius) * Math.max(into, 0.5) * T.driftTurn;
        // Pas d'angle maximal : braquer dans le sens du drift met la voiture de plus en plus
        // en travers, contre-braquer la redresse. `driftAlign` (0 par défaut) la ramène seule.
        const angle = -slip;
        const rate = (T.driftAngleRate * Math.PI) / 180;
        yawRate = turn + steer * rate - T.driftAlign * angle;
        [vx, vz] = rotate(vx, vz, turn * STEP);
      } else {
        yawRate += (gripTurn - yawRate) * (1 - Math.exp(-T.yawResponse * STEP));
        // La trajectoire rejoint le nez (ou l'arrière en marche arrière), dans la limite d'adhérence
        if (speed > 0.5) {
          // Angle réel de la trajectoire, même à basse vitesse (`slip` vaut 0 sous 2 m/s, ce qui
          // ferait retourner la vitesse vers l'avant en marche arrière).
          const velSlip = wrapAngle(Math.atan2(vx, vz) - carYaw);
          const toward = fwdSpeed >= 0 ? -velSlip : wrapAngle(Math.PI - velSlip);
          const maxTurn = (T.gripAccel / speed) * STEP;
          [vx, vz] = rotate(vx, vz, Math.max(-maxTurn, Math.min(maxTurn, toward)));
        }
      }
      chassis.setLinvel({ x: vx, y: v.y, z: vz }, true);
      chassis.setAngvel({ x: w.x, y: yawRate, z: w.z }, true);
      chassis.setAngularDamping(0.5);
    } else {
      // En l'air : aucun contrôle, la voiture garde sa rotation
      yawRate = w.y;
      chassis.setAngularDamping(T.airAngularDamping);
    }
    boostTimer = Math.max(0, boostTimer - STEP);

    // --- Roues : suspension seulement (adhérence et moteur sont gérés au-dessus) ---
    const wheelAngle = steer * Math.atan(WHEELBASE / radius);
    for (let i = 0; i < 4; i++) {
      const rear = !WHEELS[i].front;
      vehicle.setWheelSuspensionStiffness(i, T.suspStiffness);
      vehicle.setWheelSuspensionCompression(i, T.suspCompression);
      vehicle.setWheelSuspensionRelaxation(i, T.suspRelaxation);
      vehicle.setWheelMaxSuspensionTravel(i, T.suspTravel);
      vehicle.setWheelEngineForce(i, 0);
      vehicle.setWheelBrake(i, 0);
      vehicle.setWheelSteering(i, rear ? 0 : wheelAngle); // pour l'affichage
      vehicle.setWheelSideFrictionStiffness(i, 0);
      vehicle.setWheelFrictionSlip(i, 0);
    }
    vehicle.updateVehicle(STEP);
    world.step();
  }

  function free() {
    world.removeVehicleController(vehicle);
    world.free();
  }

  function speedKmh() {
    const v = chassis.linvel();
    return Math.hypot(v.x, v.z) * 3.6;
  }

  function telemetry(): Telemetry {
    return { speedKmh: speedKmh(), boost: boostTimer, drifting, slipDeg: (slip * 180) / Math.PI, gear };
  }

  return { world, chassis, vehicle, props, step, free, speedKmh, telemetry };
}
