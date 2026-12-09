import RAPIER from "@dimforge/rapier3d-compat";
import {
  BORDER_COLLIDER_PROFILE,
  BORDER_WIDTH,
  lateralPoint,
  roadNormal,
  leftOf,
  ribbon,
  roadFrame,
  roadsOf,
  borderRuns,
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
/** Hauteur des murs au-dessus de la route (m) : au-dessus, une voiture en vol passe. */
const WALL_HEIGHT = 2.2;
/** Distance au mur (m) en deçà de laquelle la voiture « touche » (étincelles, réponse). */
const WALL_TOUCH = 0.02;
/**
 * Points de la voiture testés contre les murs (repère de la voiture) : les coins de chaque
 * boîte de collision et de chaque pneu.
 */
const CAR_POINTS: readonly V3[] = (() => {
  const pts: V3[] = [];
  const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push({ x: x + sx * hx, y: y + sy * hy, z: z + sz * hz });
  };
  for (const b of HITBOXES) box(b.x, b.y, b.z, b.hx, b.hy, b.hz);
  WHEELS.forEach((w, i) => box(w.x, w.yCenter, w.z, TIRE_HALF_WIDTH[i], w.radius, w.radius));
  return pts;
})();
/** Force max par roue (N) : de quoi porter ~20 g, jamais atteinte en pratique. */
const SUSPENSION_MAX_FORCE = 50_000;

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
  /** Roues dans l'herbe (0 à 4), pour la poussière et le son. */
  grassWheels: number;
  /** Point de frottement contre une bordure (étincelles), null sinon. */
  scrapePoint: V3 | null;
  /** Aucune roue au sol. */
  airborne: boolean;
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
  /** Distance (m) de la voiture au-delà de l'extérieur des bordures ; 0 sur la piste. */
  offTrack(): number;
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
    offTrack: () => sim.offTrack(),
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

export { GROUND_UNDER_ELEVATED } from "./track";
import { GROUND_UNDER_ELEVATED } from "./track";
import { TREE_SOLID, decorFor, terrainGrid } from "./relief";

// Groupes de collision : les roues de la hitbox ignorent le sol.
const GROUND = 0x0001;
const CAR = 0x0002;
const BORDER = 0x0004;
/** Troncs d'arbres : obstacles fixes du décor. */
const SCENERY = 0x0010;
const ALL = 0xffff;
/** Sommets et faces (vers l'extérieur) de l'icosaèdre de rayon 1 : la forme des rochers affichés. */
const ICOSAHEDRON: readonly [number, number, number][] = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: [number, number, number][] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  return raw.map(([x, y, z]) => {
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  });
})();
const ICOSAHEDRON_FACES = [
  0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
  3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
];
const TRUNK_SIDES = 6;

interface Mesh {
  vertices: Float32Array;
  indices: Uint32Array;
}
const decorMeshCache = new WeakMap<Track, { trunks: Mesh; rocks: Mesh }>();

/** Arbres (prismes à 6 pans, coiffés, sous la ramure) et rochers du décor, en deux maillages. Mis en cache. */
function decorMeshes(track: Track) {
  const cached = decorMeshCache.get(track);
  if (cached) return cached;
  const decor = decorFor(track);
  const tv: number[] = [];
  const ti: number[] = [];
  for (const t of decor.trees) {
    const { radius, height } = TREE_SOLID[t.model];
    const r = radius * t.scale;
    const top = t.y + height * t.scale;
    const base = tv.length / 3;
    for (let k = 0; k < TRUNK_SIDES; k++) {
      const a = (k / TRUNK_SIDES) * Math.PI * 2;
      const x = t.x + Math.cos(a) * r;
      const z = t.z + Math.sin(a) * r;
      tv.push(x, t.y, z, x, top, z);
    }
    tv.push(t.x, top, t.z); // centre du dessus
    const cap = base + TRUNK_SIDES * 2;
    for (let k = 0; k < TRUNK_SIDES; k++) {
      const b0 = base + k * 2;
      const b1 = base + ((k + 1) % TRUNK_SIDES) * 2;
      // Faces tournées vers l'extérieur (angle croissant = sens horaire vu de dessus)
      ti.push(b0, b0 + 1, b1, b1, b0 + 1, b1 + 1, cap, b1 + 1, b0 + 1);
    }
  }
  const rv: number[] = [];
  const ri: number[] = [];
  for (const r of decor.rocks) {
    const q = eulerXYZ(r.rx, r.ry, r.rz);
    const base = rv.length / 3;
    for (const [x, y, z] of ICOSAHEDRON) {
      const p = rotateByQuat(q, x * r.sx, y * r.sy, z * r.sz);
      rv.push(r.x + p.x, r.y + p.y, r.z + p.z);
    }
    for (const f of ICOSAHEDRON_FACES) ri.push(base + f);
  }
  const meshes = {
    trunks: { vertices: new Float32Array(tv), indices: new Uint32Array(ti) },
    rocks: { vertices: new Float32Array(rv), indices: new Uint32Array(ri) },
  };
  decorMeshCache.set(track, meshes);
  return meshes;
}

/** Produit vectoriel. */
function crossV(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

/** Quaternion d'angles d'Euler dans l'ordre XYZ (celui de three.js par défaut). */
function eulerXYZ(x: number, y: number, z: number) {
  const c1 = Math.cos(x / 2);
  const c2 = Math.cos(y / 2);
  const c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2);
  const s2 = Math.sin(y / 2);
  const s3 = Math.sin(z / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  };
}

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

  // Décor solide : les collines autour de la piste (même grille que l'affichage). Seulement
  // sur un circuit bordé : ailleurs (tests en terrain libre), le sol plat suffit.
  if (track.bordered) {
    const g = terrainGrid(track);
    const n = g.segments + 1;
    // Rapier attend les hauteurs colonne par colonne (x), la grille les range ligne par ligne (z)
    const heights = new Float32Array(n * n);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) heights[ix * n + iz] = g.heights[iz * n + ix];
    world.createCollider(
      RAPIER.ColliderDesc.heightfield(g.segments, g.segments, heights, { x: g.size, y: 1, z: g.size })
        .setTranslation(g.minX + g.size / 2, 0, g.minZ + g.size / 2)
        .setFriction(1)
        .setCollisionGroups(groups(GROUND, ALL)),
    );
    // Arbres (tronc) et rochers : solides, on les percute. Deux maillages seulement (tous les
    // troncs, tous les rochers) : un millier de colliders séparés rendaient chaque nouvel
    // essai (le monde est reconstruit) sensiblement plus lent.
    const { trunks, rocks } = decorMeshes(track);
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(trunks.vertices, trunks.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setFriction(0.3)
        .setCollisionGroups(groups(SCENERY, ALL)),
    );
    // Les rochers comptent comme du sol pour les roues : on peut rouler sur les petits
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(rocks.vertices, rocks.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setFriction(0.6)
        .setCollisionGroups(groups(GROUND, ALL)),
    );
  }

  // Bordures : deux rubans continus (face inclinée, dessus, flanc), sans frottement pour
  // qu'on glisse le long au lieu d'accrocher. Leurs poignées servent à détecter le contact.
  // Murs physiques (pour les obstacles mobiles : la voiture, elle, est gérée par wallContact),
  // interrompus là où un embranchement s'ouvre
  const roads = roadsOf(track);
  if (track.bordered) {
    for (const road of roads) {
      for (const side of [1, -1] as const) {
        for (const [a, b] of borderRuns(roads, road, side)) {
          const { vertices, indices } = ribbon(road.samples.slice(a, b + 1), BORDER_COLLIDER_PROFILE, side, road.halfWidth);
          world.createCollider(
            RAPIER.ColliderDesc.trimesh(new Float32Array(vertices), new Uint32Array(indices), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
              .setFriction(0)
              .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
              .setRestitution(0)
              .setCollisionGroups(groups(BORDER, ALL)),
          );
        }
      }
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
        // Les murs sont gérés à la main (wallContact) : Rapier ne les voit pas pour la voiture
        .setCollisionGroups(groups(CAR, (touchesGround ? ALL : ALL & ~GROUND) & ~BORDER)),
      chassis,
    ));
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
        .setCollisionGroups(groups(CAR, ALL & ~GROUND & ~BORDER)),
      chassis,
    ));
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
  // --- Repère de la piste : herbe ---
  /** Par route et par échantillon : direction « gauche » de la route (dévers compris). */
  const roadLeft: V3[][] = roads.map((road) =>
    road.samples.map((smp) => {
      const p = lateralPoint(smp, 1);
      const l = Math.hypot(p.x - smp.x, p.y - smp.y, p.z - smp.z) || 1;
      return { x: (p.x - smp.x) / l, y: (p.y - smp.y) / l, z: (p.z - smp.z) / l };
    }),
  );
  /** Emprise de chaque embranchement (recherche rapide), marge comprise. */
  const roadBoxes = roads.map((road) => {
    const m = road.halfWidth + BORDER_WIDTH + 4;
    return {
      minX: Math.min(...road.samples.map((p) => p.x)) - m,
      maxX: Math.max(...road.samples.map((p) => p.x)) + m,
      minZ: Math.min(...road.samples.map((p) => p.z)) - m,
      maxZ: Math.max(...road.samples.map((p) => p.z)) + m,
    };
  });
  /** Échantillon de la piste le plus proche de la voiture (suivi pas à pas). */
  let cursor = nearestSample(chassis.translation(), 0, track.samples.length);
  let grassWheels = 0;
  /** Où la voiture frotte une bordure (null : nulle part), et si elle est en l'air. */
  let scrapePoint: V3 | null = null;
  let airborne = false;

  function nearestSample(p: V3, from: number, to: number) {
    const n = track.samples.length;
    let best = 0;
    let bestD = Infinity;
    for (let k = from; k < to; k++) {
      const i = ((k % n) + n) % n;
      const q = track.samples[i];
      const d = (p.x - q.x) ** 2 + 4 * (p.y - q.y) ** 2 + (p.z - q.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  /** Écart latéral d'un point à la ligne centrale, au droit de l'échantillon courant (+ = gauche). */
  function lateralOf(pt: V3) {
    const p = track.samples[cursor];
    const l = leftOf(p.yaw);
    return ((pt.x - p.x) * l.x + (pt.z - p.z) * l.z) / Math.max(0.3, Math.cos(p.bank));
  }

  /** Où est la voiture dans le repère de la piste (herbe). */
  function trackContext(t: V3) {
    cursor = nearestSample(t, cursor - 8, cursor + 9);
    // Herbe (hors de toute route, ou sous une portion surélevée) : roues au sol qui y sont
    grassWheels = 0;
    if (!track.bordered) return;
    for (let i = 0; i < 4; i++) {
      if (!vehicle.wheelIsInContact(i)) continue;
      const cp = vehicle.wheelContactPoint(i);
      if (!cp) continue;
      if (!onRoad(cp)) grassWheels++;
    }
  }

  /** Repère d'un point par rapport à une route (null : loin de cet embranchement). */
  function frameOn(r: number, p: V3) {
    const road = roads[r];
    if (r === 0) return roadFrame(road, p.x, p.y, p.z, cursor - 10, cursor + 11, true);
    const box = roadBoxes[r];
    if (p.x < box.minX || p.x > box.maxX || p.z < box.minZ || p.z > box.maxZ) return null;
    const f = roadFrame(road, p.x, p.y, p.z);
    return f.inLength ? f : null;
  }

  /**
   * Le point est-il sur une route (piste ou embranchement) ? À hauteur de son revêtement si
   * `level`, sinon n'importe où au-dessus (une voiture en plein saut reste « sur la piste »).
   */
  function onRoad(p: V3, level = true) {
    for (let r = 0; r < roads.length; r++) {
      const f = frameOn(r, p);
      if (f && Math.abs(f.lat) <= roads[r].halfWidth && f.h > -1.5 && (!level || f.h < WALL_HEIGHT)) return true;
    }
    return false;
  }


  /** Rotation donnée par un choc contre un mur (rad/s, > 0 = vers la gauche), qui s'éteint vite. */
  let wallSpin = 0;
  /** Temps de glisse restant après un choc franc contre un mur (s). */
  let wallSlide = 0;

  /** Vitesse dans le plan de la route au pas précédent (−1 : en l'air ou inconnue). */
  let lastPlanar = -1;
  /** En l'air au pas précédent : le prochain contact au sol est une réception. */
  let landing = false;

  /** La voiture touche-t-elle un obstacle (cône, caisse…, tronc d'arbre) ? */
  function hitProp() {
    for (const c of carColliders) {
      let hit = false;
      world.contactPairsWith(c, (o) => {
        // Obstacle mobile (cône…) ou tronc d'arbre
        if (hit || !(o.parent()?.isDynamic() || (o.collisionGroups() >>> 16) & SCENERY)) return;
        world.contactPair(c, o, (m) => {
          if (m.numContacts() > 0) hit = true;
        });
      });
      if (hit) return true;
    }
    return false;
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
   * Murs façon Trackmania, calculés à la main plutôt que par Rapier : contre un mur fait de
   * triangles, Rapier accrochait les jonctions et figeait parfois la voiture plusieurs pas de
   * suite (on n'avançait plus qu'à moitié en longeant un mur). Ici le mur est une limite
   * latérale continue (bord de la route, jusqu'à 2,2 m de haut) :
   *  - si un coin de la voiture la dépasse, la voiture est replacée ;
   *  - la vitesse le long du mur est gardée entière (on glisse sans perte, on peut s'appuyer
   *    sur le mur pour tourner : « wallbang ») ;
   *  - la vitesse vers le mur rebondit vers la piste, d'autant moins que le choc est de face
   *    (`wallBounce` × cos² de l'angle) : de face, arrêt quasi net ;
   *  - un choc franc fait pivoter la voiture, nez vers la piste, en proportion de sa violence
   *    (`wallSpin`), et la laisse glisser un instant (`wallSlideTime`). Aucun redressement
   *    automatique sinon.
   * Renvoie vrai si la voiture touche un mur.
   */
  function wallContact(t: V3, q: { x: number; y: number; z: number; w: number }) {
    scrapePoint = null;
    if (!track.bordered) return false;
    // La voiture est-elle sur une route (repoussée vers l'intérieur des routes) ou dehors, dans
    // l'herbe (repoussée vers l'extérieur) ? Les murs sont le bord de l'ensemble des routes :
    // là où un embranchement s'ouvre, il n'y a pas de mur.
    const outside = !onRoad(t, false);
    let deepest = -WALL_TOUCH;
    let push: V3 | null = null;
    let point: V3 | null = null;
    for (const c of CAR_POINTS) {
      const rr = rotateByQuat(q, c.x, c.y, c.z);
      const p = { x: t.x + rr.x, y: t.y + rr.y, z: t.z + rr.z };
      let inside = false;
      let pen = Infinity; // dedans : distance au bord de route le plus proche
      let penOut = -Infinity; // dehors : profondeur dans le mur le plus enfoncé
      let dir: V3 | null = null;
      let dirOut: V3 | null = null;
      for (let r = 0; r < roads.length; r++) {
        const f = frameOn(r, p);
        // Au-dessus du mur (saut) ou bien en dessous : pas de contact
        if (!f || f.h > WALL_HEIGHT || f.h < -1.5) continue;
        const hw = roads[r].halfWidth;
        const a = Math.abs(f.lat);
        if (a <= hw) {
          inside = true;
          if (!outside) break;
        }
        const L = roadLeft[r][f.index];
        const sgn = f.lat >= 0 ? 1 : -1;
        if (!outside && a - hw < pen && a - hw < BORDER_WIDTH + 2.5) {
          pen = a - hw;
          dir = { x: -sgn * L.x, y: -sgn * L.y, z: -sgn * L.z };
        }
        if (outside && a < hw + BORDER_WIDTH && hw + BORDER_WIDTH - a > penOut) {
          penOut = hw + BORDER_WIDTH - a;
          dirOut = { x: sgn * L.x, y: sgn * L.y, z: sgn * L.z };
        }
      }
      const depth = outside ? penOut : inside ? -Infinity : pen;
      const d = outside ? dirOut : dir;
      if (d && depth > deepest) {
        deepest = depth;
        push = d;
        point = p;
      }
    }
    if (!push || !point) return false;
    scrapePoint = point;
    const n = push; // normale du mur, vers la voiture
    if (deepest > 0) {
      chassis.setTranslation({ x: t.x + n.x * deepest, y: t.y + n.y * deepest, z: t.z + n.z * deepest }, true);
    }
    const v = chassis.linvel();
    const vn = dot(v, n); // < 0 : la voiture va dans le mur
    if (vn >= 0) return true;
    const tv = { x: v.x - n.x * vn, y: v.y - n.y * vn, z: v.z - n.z * vn };
    const along = Math.hypot(tv.x, tv.y, tv.z);
    const cos2 = (along * along) / (along * along + vn * vn);
    const bounce = -vn * T.wallBounce * cos2;
    chassis.setLinvel({ x: tv.x + n.x * bounce, y: tv.y + n.y * bounce, z: tv.z + n.z * bounce }, true);
    // Pivot au choc : seulement si le nez pointait vers le mur
    const f = rotateByQuat(q, 0, 0, 1);
    const into = -dot(f, n);
    // Sens du pivot : tourner le nez vers la normale du mur
    if (into > 0) wallSpin += (dot(crossV(f, n), rotateByQuat(q, 0, 1, 0)) >= 0 ? 1 : -1) * Math.min(4, -vn * T.wallSpin * into);
    if (-vn > 3) wallSlide = T.wallSlideTime;
    return true;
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
    trackContext(t);
    // Murs : gérés ici, pas par Rapier (voir wallContact)
    const onBorder = wallContact(t, q);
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
    const grounded = contacts >= 2;
    airborne = contacts === 0;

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
      // Changement de pente ou de dévers : le choc contre la route prend de la vitesse dans le
      // plan de la route. Comme dans Trackmania, on la rend : on compare à la vitesse du pas
      // précédent (gravité comprise) et on rend la perte, jusqu'à `surfaceFollow` × la vitesse.
      // Contre un mur (réponse déjà calculée par wallResponse) ou un obstacle, rien n'est rendu.
      if (lastPlanar > 1 && contacts >= (landing ? 2 : 3) && !hitProp() && speed > 1) {
        const gx = -T.gravity * left.y;
        const gz = -T.gravity * fwd.y;
        const expected = lastPlanar + ((gx * vx + gz * vz) / speed) * STEP;
        if (speed < expected) {
          const loss = expected - speed;
          // Réception d'un saut : la vitesse dans le plan de la route est gardée (seule la
          // part verticale du choc est perdue), sauf réception de travers ou contre un mur.
          // Contre un mur, rien n'est rendu : sa réponse est déjà calculée (wallResponse)
          const cap = landing ? T.landingKeep : onBorder ? 0 : T.surfaceFollow;
          // Choc franc (perte au-delà du plafond) : rien n'est rendu
          const restored = loss <= cap * expected ? expected : speed;
          vx *= restored / speed;
          vz *= restored / speed;
          speed = restored;
        }
      }
      // --- Longitudinal ---
      const reversing = !drifting && input.brake > 0 && input.throttle === 0 && fwdSpeed < 1;
      let accel = 0; // le long du nez
      if (reversing) {
        if (-fwdSpeed * 3.6 < T.reverseMaxKmh) accel = -T.reverseAccel;
      } else if (input.throttle > 0 && shiftTimer === 0) {
        accel = input.throttle * curve(ACCEL_BY_KMH, Math.max(0, fwdSpeed) * 3.6) * T.power;
        // Herbe : le moteur passe moins bien au sol
        accel *= 1 - (grassWheels / 4) * (1 - T.grassPower);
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
      // Herbe : un peu de frottement en plus
      if (grassWheels > 0) decel += (T.grassDrag * grassWheels) / 4;

      // Montée : comme dans Trackmania, la pente ne ralentit presque pas (la part de la
      // gravité qui freine dans l'axe de la voiture est compensée à `slopeAssist`).
      const climb = fwd.y * Math.sign(fwdSpeed || 1); // > 0 en montée
      if (climb > 0 && !reversing) accel += T.gravity * climb * T.slopeAssist * Math.sign(fwdSpeed || 1);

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
          // Herbe : moins d'adhérence, la voiture glisse (façon Trackmania)
          // Juste après un choc franc contre un mur, la voiture glisse un instant (le rebond
          // s'exprime) avant de retrouver son adhérence
          const afterWall = wallSlide > 0 ? 0.15 : 1;
          const grip = T.gripAccel * (1 - (grassWheels / 4) * (1 - T.grassGrip)) * afterWall;
          const maxTurn = (grip / speed) * STEP;
          [vx, vz] = rotate(vx, vz, Math.max(-maxTurn, Math.min(maxTurn, toward)));
        }
      }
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
          x: perp.x * ROLL_KEEP + align.x * k + up.x * (yawRate + wallSpin),
          y: perp.y * ROLL_KEEP + align.y * k + up.y * (yawRate + wallSpin),
          z: perp.z * ROLL_KEEP + align.z * k + up.z * (yawRate + wallSpin),
        },
        true,
      );
      if (onBorder) dampRoll();
      const press = Math.min(T.downforce * speed * speed, T.downforceMax) * STEP;
      const lv = chassis.linvel();
      chassis.setLinvel({ x: lv.x - up.x * press, y: lv.y - up.y * press, z: lv.z - up.z * press }, true);
      lastPlanar = speed;
      landing = false;
      chassis.setAngularDamping(0.5);
    } else {
      // Vitesse dans le plan de la voiture, gardée pour la réception (pas pendant qu'une
      // roue touche déjà : ce premier contact fait partie de la réception)
      if (contacts === 0) lastPlanar = speed;
      landing = true;
      // En l'air : pas de contrôle, mais la voiture se remet doucement à plat (elle ne
      // part pas en tonneau en quittant un virage relevé ou un tremplin).
      yawRate = dot(w, up);
      const level = cross(up, { x: 0, y: 1, z: 0 });
      const ka = T.airLevel * STEP;
      // Anti-roulis et anti-tangage : en l'air, la rotation hors lacet s'éteint vite (une
      // voiture qui décolle en braquant ou sur une cassure ne part pas en tonneau ni en salto).
      const wYaw = dot(w, up);
      const kd = 1 - Math.exp(-T.airRollDamp * STEP);
      chassis.setAngvel(
        {
          x: w.x + level.x * ka - (w.x - up.x * wYaw) * kd,
          y: w.y + level.y * ka - (w.y - up.y * wYaw) * kd,
          z: w.z + level.z * ka - (w.z - up.z * wYaw) * kd,
        },
        true,
      );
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
      // Plafond de force de la suspension : celui de Rapier (6 000 N) ne porte que 24 m/s² sur
      // une voiture d'une tonne, moins que gravité + appui + virage relevé. La suspension
      // partait en butée, les roues rentraient dans la route et la coque la raclait.
      vehicle.setWheelMaxSuspensionForce(i, SUSPENSION_MAX_FORCE);
      vehicle.setWheelEngineForce(i, 0);
      vehicle.setWheelBrake(i, 0);
      vehicle.setWheelSteering(i, rear ? 0 : wheelAngle); // pour l'affichage
      vehicle.setWheelSideFrictionStiffness(i, 0);
      vehicle.setWheelFrictionSlip(i, 0);
    }
    // Les rayons de suspension ne voient que la route, le sol et les obstacles : jamais les
    // bordures, sinon les roues « monteraient » dessus.
    vehicle.updateVehicle(STEP, undefined, groups(ALL, ~BORDER & 0xffff));
    // Les murs sont gérés à la main (wallContact) : plus besoin d'anticiper les chocs au-delà
    // du réglage de base.
    wallSpin *= Math.exp(-8 * STEP);
    wallSlide = Math.max(0, wallSlide - STEP);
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
    return { speedKmh: speedKmh(), boost: boostTimer, drifting, slipDeg: (slip * 180) / Math.PI, gear, grassWheels, scrapePoint, airborne };
  }

  function respawn(pose: Pose, speed: number) {
    chassis.setTranslation({ x: pose.x, y: pose.y + CHASSIS_REST_HEIGHT + 0.05, z: pose.z }, true);
    chassis.setRotation(yawQuat(pose.yaw), true);
    chassis.setLinvel({ x: Math.sin(pose.yaw) * speed, y: 0, z: Math.cos(pose.yaw) * speed }, true);
    chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    drifting = false;
    lastPlanar = -1;
    landing = false;
    cursor = nearestSample(pose, 0, track.samples.length);
    boostTimer = 0;
    shiftTimer = 0;
    yawRate = 0;
    wallSpin = 0;
    wallSlide = 0;
    slip = 0;
  }

  function offTrack() {
    if (!track.bordered) return 0;
    return Math.max(0, Math.abs(lateralOf(chassis.translation())) - (track.width / 2 + BORDER_WIDTH));
  }

  return { world, chassis, vehicle, props, step, respawn, offTrack, free, speedKmh, telemetry };
}
