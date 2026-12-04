import RAPIER from "@dimforge/rapier3d-compat";
import {
  BORDER_OUTER_PROFILE,
  BORDER_RAMP_PROFILE,
  BORDER_WALL_PROFILE,
  BORDER_WIDTH,
  forwardOf,
  lateralPoint,
  leftOf,
  ribbon,
  type Obstacle,
  type Pose,
  type Track,
} from "./track";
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
  /** Repartir du dernier checkpoint (une seule fois, au pas où la touche est pressée). */
  respawn?: boolean;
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

type V3 = { x: number; y: number; z: number };
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** Part du roulis et du tangage gardée à chaque pas au sol (le reste est amorti). */
const ROLL_KEEP = 0.85;

/** Applique la rotation d'un quaternion au vecteur (x, y, z). */
function rotateByQuat(q: { x: number; y: number; z: number; w: number }, x: number, y: number, z: number): V3 {
  // v' = v + 2w (u × v) + 2 u × (u × v), avec u = partie vectorielle de q
  const cx = q.y * z - q.z * y;
  const cy = q.z * x - q.x * z;
  const cz = q.x * y - q.y * x;
  return {
    x: x + 2 * (q.w * cx + q.y * cz - q.z * cy),
    y: y + 2 * (q.w * cy + q.z * cx - q.x * cz),
    z: z + 2 * (q.w * cz + q.x * cy - q.y * cx),
  };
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
  /**
   * Replace la voiture sur un point de la piste (respawn), à l'arrêt ou lancée à `speed`
   * (m/s) dans l'axe de la piste. Les obstacles renversés restent où ils sont.
   */
  respawn(pose: Pose, speed: number): void;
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
    respawn: (pose, speed) => sim.respawn(pose, speed),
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

/** Pièces basses de la hitbox, qui ne touchent pas le sol (voir la création de la hitbox). */
const LOW_PARTS = new Set(["aileron avant", "nez", "aileron arrière"]);

/** Hauteur du sol plat sous un circuit en relief (m). */
export const GROUND_UNDER_ELEVATED = -3;

// Groupes de collision : les roues de la hitbox ignorent le sol.
const GROUND = 0x0001;
const CAR = 0x0002;
/** Paroi au pied des bordures (quand on n'a pas l'élan pour grimper) et paroi du haut. */
const BORDER = 0x0004;
/** Rampe des bordures : roulable seulement en « mode grimpe ». */
const RAMP = 0x0008;
const OUTER = 0x0010;
const ALL = 0xffff;
/** Groupes Rapier : appartenance sur les 16 bits hauts, filtre sur les 16 bits bas. */
const groups = (membership: number, filter: number) => (membership << 16) | filter;

/** Construit un monde complet : sol, murs, obstacles, voiture. Toujours dans le même ordre. */
function buildSimulation(track: Track): Simulation {
  const world = new RAPIER.World({ x: 0, y: -T.gravity, z: 0 });
  world.timestep = STEP;

  // Sol : grand pavé fixe dont la face supérieure est à y = 0.
  // Sur un circuit en relief, la route a sa propre surface partout : le sol est descendu
  // sous le point le plus bas d'un virage relevé, sinon son arête dépasserait de la route.
  const groundTop = track.elevated ? GROUND_UNDER_ELEVATED : 0;
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(3000, 0.5, 3000)
      .setTranslation(0, groundTop - 0.5, 0)
      .setFriction(1)
      .setCollisionGroups(groups(GROUND, ALL)),
  );

  // Bordures, de chaque côté, trois rubans continus sans frottement :
  //  - la paroi du pied (verticale) : sans l'élan pour grimper, on glisse le long ;
  //  - la rampe (quart de tube) : roulable quand la voiture est en « mode grimpe » ;
  //  - la paroi du haut (invisible) : on peut grimper, pas quitter la piste.
  // Les parois servent aussi à détecter le contact (glissade), la rampe à savoir si on y roule.
  const borders: RAPIER.Collider[] = [];
  const ramps: RAPIER.Collider[] = [];
  if (track.bordered) {
    const make = (profile: typeof BORDER_RAMP_PROFILE, side: 1 | -1, group: number) => {
      const { vertices, indices } = ribbon(track.samples, profile, side, track.width / 2);
      return world.createCollider(
        RAPIER.ColliderDesc.trimesh(new Float32Array(vertices), new Uint32Array(indices), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setFriction(0)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
          .setRestitution(0)
          .setCollisionGroups(groups(group, ALL)),
      );
    };
    for (const side of [1, -1] as const) {
      borders.push(make(BORDER_WALL_PROFILE, side, BORDER), make(BORDER_OUTER_PROFILE, side, OUTER));
      ramps.push(make(BORDER_RAMP_PROFILE, side, RAMP));
    }
  }

  // Surface de la route, pour les circuits qui quittent le sol plat (montées, dévers, ponts).
  // Elle déborde sous les murs ; le sol plat reste en dessous, pour les autres circuits.
  if (track.elevated) {
    const half = track.width / 2 + BORDER_WIDTH; // jusque sous les bordures
    const vertices: number[] = [];
    for (const p of track.samples) {
      for (const lat of [half, -half]) {
        const v = lateralPoint(p, lat);
        vertices.push(v.x, v.y, v.z);
      }
    }
    const indices: number[] = [];
    for (let i = 0; i < track.samples.length - 1; i++) {
      const a = i * 2;
      // Ordre des sommets : face tournée vers le haut. À l'envers, la physique repousserait
      // vers le bas tout ce qui touche la route, à travers elle.
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(vertices),
        new Uint32Array(indices),
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES, // pas d'accroc à la jonction de deux triangles
      )
        .setFriction(1)
        .setCollisionGroups(groups(GROUND, ALL)),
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
  const spawn = { x: track.spawn.x, y: track.spawn.y + CHASSIS_REST_HEIGHT + 0.02, z: track.spawn.z };
  const spawnRot = yawQuat(track.spawn.yaw);
  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(spawnRot)
      .setCanSleep(false)
      // À 300 km/h, la voiture parcourt 1,4 m par pas : il faut anticiper les contacts pour
      // ne pas traverser une bordure. CCD « douce » : elle prévoit les contacts à venir sans
      // arrêter net le mouvement (la CCD classique prenait un frôlement de la route pour un
      // impact et coupait la vitesse en sortie de virage relevé).
      .setSoftCcdPrediction(2)
      .setAngularDamping(0.5)
      // Masse et inertie fixées ici : les pièces de la hitbox n'ont pas de densité, leur
      // forme ne change donc pas la tenue de route.
      .setAdditionalMassProperties(CHASSIS_MASS, CENTER_OF_MASS, CHASSIS_INERTIA, { x: 0, y: 0, z: 0, w: 1 }),
  );
  // Hitbox de la carrosserie : plusieurs pavés qui suivent la forme de la F1
  const carColliders: RAPIER.Collider[] = [];
  /** Filtre de collision de chaque pièce, hors « mode grimpe » (qui retire la paroi du pied). */
  const carFilters: number[] = [];
  for (const b of HITBOXES) {
    // Ailerons et nez frôlent la route (entrée d'un virage relevé, bas d'une pente) : ils ne
    // touchent que murs et obstacles. Sinon la détection de choc à haute vitesse (CCD)
    // prendrait ce frôlement pour un impact et couperait net la vitesse. La coque, elle,
    // touche la route (atterrissage d'un saut).
    const touchesGround = !LOW_PARTS.has(b.name);
    carColliders.push(world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.hx, b.hy, b.hz)
        .setTranslation(b.x, b.y, b.z)
        .setDensity(0)
        .setFriction(0.1)
        .setCollisionGroups(groups(CAR, touchesGround ? ALL : ALL & ~GROUND & ~RAMP)),
      chassis,
    ));
    carFilters.push(touchesGround ? ALL : ALL & ~GROUND & ~RAMP);
  }
  // Hitbox des roues : cylindres couchés, qui touchent murs et obstacles mais pas le sol
  // (le contact au sol reste celui des rayons de suspension).
  const tireRot = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }; // axe du cylindre : y → x
  WHEELS.forEach((w, i) => {
    carColliders.push(world.createCollider(
      RAPIER.ColliderDesc.cylinder(TIRE_HALF_WIDTH[i], w.radius * 0.96)
        .setTranslation(w.x, w.yCenter, w.z)
        .setRotation(tireRot)
        .setDensity(0)
        // Sans frottement : contre un mur, la roue glisse au lieu d'y grimper et de retourner la voiture
        .setFriction(0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(groups(CAR, ALL & ~GROUND & ~RAMP)),
      chassis,
    ));
    carFilters.push(ALL & ~GROUND & ~RAMP);
  });
  /** Demi-largeur de la voiture (hitbox), pour savoir à quelle distance elle est d'une bordure. */
  const CAR_HALF_WIDTH = Math.max(
    ...HITBOXES.map((b) => Math.abs(b.x) + b.hx),
    ...WHEELS.map((w, i) => Math.abs(w.x) + TIRE_HALF_WIDTH[i]),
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
  let boostTimer = 0;
  let gear = 1;
  let shiftTimer = 0;
  let drifting = false;
  let driftDir = 0;
  let noSteerTime = 0;
  let driftTime = 0;
  let slip = 0;
  let yawRate = 0;

  // --- Bordures grimpables ---
  /**
   * « Mode grimpe » : la paroi du pied disparaît pour la voiture et ses roues roulent sur la
   * rampe. Il s'active quand la voiture arrive sur une bordure assez vite et d'assez biais,
   * et se coupe une fois qu'elle est revenue entière sur la route.
   */
  let climbing = false;
  let climbOff = 0; // temps passé hors de la rampe, en mode grimpe
  /** En mode grimpe : de combien le nez pointe vers la bordure (rad, > 0 = vers elle) et de quel côté. */
  let climbInto = 0;
  let climbSide = 1;
  let onRamp = false;
  /** Échantillon de la piste le plus proche de la voiture (suivi pas à pas). */
  let cursor = nearestSample(chassis.translation(), 0, track.samples.length);

  function nearestSample(p: V3, from: number, to: number) {
    const n = track.samples.length;
    let best = 0;
    let bestD = Infinity;
    for (let k = from; k < to; k++) {
      const i = ((k % n) + n) % n;
      const q = track.samples[i];
      const d = (p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function setClimbing(on: boolean) {
    climbing = on;
    onRamp = false;
    climbOff = 0;
    carColliders.forEach((c, i) => c.setCollisionGroups(groups(CAR, on ? carFilters[i] & ~BORDER : carFilters[i])));
  }

  /** Une roue roule-t-elle sur une rampe de bordure ? */
  function wheelOnRamp() {
    for (let i = 0; i < 4; i++) {
      const g = vehicle.wheelGroundObject(i);
      if (g && ramps.some((r) => r.handle === g.handle)) return true;
    }
    return false;
  }

  /**
   * Bordures : décide du mode grimpe pour ce pas. Position et vitesse sont mesurées dans le
   * repère de la piste (échantillon le plus proche) : écart latéral, vitesse vers le bord.
   */
  function updateClimb(t: V3, v: V3, fwd: V3, grounded: boolean) {
    if (!track.bordered) return;
    cursor = nearestSample(t, cursor - 8, cursor + 9);
    const p = track.samples[cursor];
    const l = leftOf(p.yaw);
    const f = forwardOf(p.yaw);
    const c = Math.max(0.3, Math.cos(p.bank));
    const lat = ((t.x - p.x) * l.x + (t.z - p.z) * l.z) / c;
    const side = lat >= 0 ? 1 : -1;
    climbSide = side;
    const fh = Math.hypot(fwd.x, fwd.z) || 1;
    climbInto = Math.asin(Math.max(-1, Math.min(1, ((fwd.x * l.x + fwd.z * l.z) / fh) * side)));
    const gap = track.width / 2 - Math.abs(lat) - CAR_HALF_WIDTH; // jour entre la voiture et la bordure
    if (!climbing) {
      const toward = (((v.x * l.x + v.z * l.z) / c) * side); // vitesse vers la bordure
      const along = Math.abs(v.x * f.x + v.z * f.z);
      const angle = (Math.atan2(toward, along) * 180) / Math.PI;
      const kmh = Math.hypot(v.x, v.y, v.z) * 3.6;
      if (
        toward > 0 &&
        gap < 0.4 + toward * STEP * 3 && // à grande vitesse latérale, on avance de 0,5 m par pas

        kmh >= T.borderClimbKmh &&
        angle >= T.borderClimbAngle &&
        angle <= T.borderClimbAngleMax
      ) {
        setClimbing(true);
      }
      return;
    }
    // En mode grimpe : on le garde tant qu'on roule sur la rampe, qu'on est en l'air ou que
    // la voiture déborde encore sur la bordure (la paroi du pied la traverserait).
    const touchingRamp = carColliders.some((cc) =>
      ramps.some((r) => {
        let hit = false;
        world.contactPair(cc, r, (m) => {
          if (m.numContacts() > 0) hit = true;
        });
        return hit;
      }),
    );
    onRamp = wheelOnRamp() || touchingRamp;
    // Sur la rampe, on grimpe sans être catapulté : le quart de tube changerait toute la
    // vitesse vers la bordure en vitesse verticale.
    if (onRamp && v.y > T.borderClimbLift) chassis.setLinvel({ x: v.x, y: T.borderClimbLift, z: v.z }, true);
    if (onRamp || !grounded || gap < 0.05) climbOff = 0;
    else climbOff += STEP;
    if (climbOff > 0.1) setClimbing(false);
  }

  function onBoostPad(x: number, y: number, z: number) {
    for (const p of track.boostPads) {
      if (Math.abs(y - p.y) > 2.5) continue; // pas sur un boost d'un autre étage
      const dx = x - p.x;
      const dz = z - p.z;
      const along = dx * Math.sin(p.yaw) + dz * Math.cos(p.yaw);
      const across = dx * Math.cos(p.yaw) - dz * Math.sin(p.yaw);
      if (Math.abs(along) <= p.halfLength && Math.abs(across) <= p.halfWidth) return true;
    }
    return false;
  }

  /**
   * Contre une bordure : on amortit fortement roulis et tangage (on garde le lacet). Un mur
   * ne doit pas retourner la voiture, seulement la faire glisser.
   */
  function dampRoll() {
    const q = chassis.rotation();
    const up = rotateByQuat(q, 0, 1, 0);
    const w = chassis.angvel();
    const wUp = dot(w, up);
    const k = 0.4;
    chassis.setAngvel(
      {
        x: up.x * wUp + (w.x - up.x * wUp) * k,
        y: up.y * wUp + (w.y - up.y * wUp) * k,
        z: up.z * wUp + (w.z - up.z * wUp) * k,
      },
      true,
    );
  }

  /** Normale moyenne de la route sous les roues en contact (à défaut, « haut » de la voiture). */
  function contactNormal(fallback: V3): V3 {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < 4; i++) {
      if (!vehicle.wheelIsInContact(i)) continue;
      const n = vehicle.wheelContactNormal(i);
      if (!n) continue;
      x += n.x;
      y += n.y;
      z += n.z;
    }
    const l = Math.hypot(x, y, z);
    return l > 0 ? { x: x / l, y: y / l, z: z / l } : fallback;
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
    // Repère de la voiture : tout se passe dans le plan de la route (pente et dévers
    // compris), pas dans l'horizontale du monde. Sur le plat, c'est la même chose.
    const fwd = rotateByQuat(q, 0, 0, 1);
    const left = rotateByQuat(q, 1, 0, 0);
    const up = rotateByQuat(q, 0, 1, 0);
    const vUp = dot(v, up); // composante hors du plan (sauts, bosses), laissée à la physique
    // Vitesse dans le plan : (vx = vers la gauche, vz = vers l'avant), comme un plan horizontal
    let vx = dot(v, left);
    let vz = dot(v, fwd);
    let speed = Math.hypot(vx, vz);
    const fwdSpeed = vz;
    const kmh = Math.abs(fwdSpeed) * 3.6;
    slip = speed > 2 ? Math.atan2(vx, vz) : 0;
    const carYaw = 0; // dans le repère de la voiture, le nez est à 0
    const fx = 0;
    const fz = 1;

    let contacts = 0;
    for (let i = 0; i < 4; i++) if (vehicle.wheelIsInContact(i)) contacts++;
    // Contre une bordure ? (on glisse le long, voir plus bas)
    let onBorder = false;
    for (const c of carColliders) {
      for (const b of borders) {
        world.contactPair(c, b, (manifold) => {
          if (manifold.numContacts() > 0) onBorder = true;
        });
      }
    }
    const grounded = contacts >= 2;
    updateClimb(t, v, fwd, grounded);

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
      // Frottement contre une bordure : on perd un peu de vitesse, sans être arrêté
      if (onBorder && !climbing) decel += T.borderScrape;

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
      } else if (onBorder && !climbing && speed > 3) {
        // Contre une bordure, comme dans Trackmania : la voiture s'aligne sur la direction
        // où elle glisse (le long de la bordure) au lieu de pousser contre elle.
        yawRate = gripTurn + (fwdSpeed >= 0 ? slip : wrapAngle(slip - Math.PI)) * T.borderAlign;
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
      // Sur une bordure grimpée, comme dans Trackmania : la rampe remet le nez dans l'axe de la
      // piste s'il pointe vers l'extérieur. Braquer vers la route, lui, n'est jamais freiné.
      if (climbing && onRamp && climbInto > 0) yawRate -= climbSide * climbInto * T.borderAlign;
      // Retour au repère du monde ; lacet autour de l'axe « haut » de la voiture
      chassis.setLinvel(
        {
          x: left.x * vx + fwd.x * vz + up.x * vUp,
          y: left.y * vx + fwd.y * vz + up.y * vUp,
          z: left.z * vx + fwd.z * vz + up.z * vUp,
        },
        true,
      );
      // Collée à la route, comme une voiture de Trackmania : le roulis et le tangage suivent
      // la normale de la route sous les roues (sortie d'un virage relevé, haut d'une côte),
      // et un appui qui croît avec la vitesse la plaque au sol.
      const n = contactNormal(up);
      const align = cross(up, n); // axe et sens pour amener « haut » sur la normale
      const wUp = dot(w, up);
      const perp = { x: w.x - up.x * wUp, y: w.y - up.y * wUp, z: w.z - up.z * wUp };
      const k = T.roadAlign;
      chassis.setAngvel(
        {
          x: perp.x * ROLL_KEEP + align.x * k + up.x * yawRate,
          y: perp.y * ROLL_KEEP + align.y * k + up.y * yawRate,
          z: perp.z * ROLL_KEEP + align.z * k + up.z * yawRate,
        },
        true,
      );
      if (onBorder) dampRoll();
      const press = Math.min(T.downforce * speed * speed, T.downforceMax) * STEP;
      const lv = chassis.linvel();
      chassis.setLinvel({ x: lv.x - up.x * press, y: lv.y - up.y * press, z: lv.z - up.z * press }, true);
      chassis.setAngularDamping(0.5);
    } else {
      // En l'air : pas de contrôle, mais la voiture se remet doucement à plat (elle ne
      // part pas en tonneau en quittant un virage relevé ou un tremplin).
      yawRate = dot(w, up);
      const level = cross(up, { x: 0, y: 1, z: 0 });
      const ka = T.airLevel * STEP;
      chassis.setAngvel({ x: w.x + level.x * ka, y: w.y + level.y * ka, z: w.z + level.z * ka }, true);
      if (onBorder) dampRoll();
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
    // Les rayons de suspension ne voient jamais les parois des bordures, et ne voient la
    // rampe qu'en mode grimpe : sans élan, les roues ne « montent » pas dessus.
    const rayFilter = ALL & ~BORDER & ~OUTER & ~(climbing ? 0 : RAMP);
    vehicle.updateVehicle(STEP, undefined, groups(ALL, rayFilter));
    world.step();
  }

  function free() {
    world.removeVehicleController(vehicle);
    world.free();
  }

  function speedKmh() {
    const v = chassis.linvel();
    return Math.hypot(v.x, v.y, v.z) * 3.6; // vitesse réelle, pentes comprises
  }

  function telemetry(): Telemetry {
    return { speedKmh: speedKmh(), boost: boostTimer, drifting, slipDeg: (slip * 180) / Math.PI, gear };
  }

  function respawn(pose: Pose, speed: number) {
    chassis.setTranslation({ x: pose.x, y: pose.y + CHASSIS_REST_HEIGHT + 0.05, z: pose.z }, true);
    chassis.setRotation(yawQuat(pose.yaw), true);
    chassis.setLinvel({ x: Math.sin(pose.yaw) * speed, y: 0, z: Math.cos(pose.yaw) * speed }, true);
    chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    drifting = false;
    if (climbing) setClimbing(false);
    cursor = nearestSample(pose, 0, track.samples.length);
    boostTimer = 0;
    shiftTimer = 0;
    yawRate = 0;
    slip = 0;
  }

  return { world, chassis, vehicle, props, step, respawn, free, speedKmh, telemetry };
}
