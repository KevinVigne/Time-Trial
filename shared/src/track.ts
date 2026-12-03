/**
 * Circuit décrit comme une suite de segments (lignes droites et virages), échantillonné
 * en points réguliers le long de la ligne centrale. Données pures (ni Rapier ni Three.js) :
 * la physique et le rendu partagent exactement la même géométrie.
 *
 * Convention : yaw = 0 regarde vers +z, un yaw croissant tourne vers la gauche (+x).
 */

export type Segment =
  | { kind: "straight"; length: number }
  | { kind: "arc"; radius: number; angle: number }; // angle en degrés, > 0 = virage à gauche

export interface Pose {
  x: number;
  z: number;
  yaw: number;
}

export interface Sample extends Pose {
  s: number; // distance le long de la ligne centrale
  curved: boolean;
}

export interface WallPiece extends Pose {
  halfLength: number;
  curved: boolean;
}

export interface BoostPad extends Pose {
  halfLength: number;
  halfWidth: number;
}

/**
 * Porte à franchir : un plan en travers de la piste, à la distance `s` sur la ligne
 * centrale. On la franchit en allant vers l'avant et en restant dans `halfWidth`.
 */
export interface Gate extends Pose {
  s: number;
  halfWidth: number;
}

export type Shape =
  | { type: "box"; hx: number; hy: number; hz: number }
  | { type: "cylinder"; radius: number; halfHeight: number }
  | { type: "cone"; radius: number; halfHeight: number };

export interface Obstacle extends Pose {
  y: number; // hauteur du centre
  shape: Shape;
  dynamic: boolean; // true = peut être percuté et déplacé
}

export interface Track {
  width: number;
  wallHeight: number;
  wallThickness: number;
  length: number;
  samples: Sample[];
  walls: WallPiece[];
  boostPads: BoostPad[];
  obstacles: Obstacle[];
  /** Ligne de départ et d'arrivée : le tour commence et finit ici. */
  finishLine: Gate;
  /** Checkpoints à franchir dans l'ordre avant de pouvoir boucler le tour. */
  checkpoints: Gate[];
  spawn: Pose;
  poseAt(s: number, lateral?: number): Pose;
}

const SAMPLE_STEP = 2; // mètres entre deux échantillons

export function forwardOf(yaw: number) {
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}

export function leftOf(yaw: number) {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

function sampleCenterline(segments: Segment[]): Sample[] {
  const samples: Sample[] = [{ x: 0, z: 0, yaw: 0, s: 0, curved: false }];
  let x = 0;
  let z = 0;
  let yaw = 0;
  let s = 0;

  for (const seg of segments) {
    if (seg.kind === "straight") {
      const n = Math.max(1, Math.ceil(seg.length / SAMPLE_STEP));
      const f = forwardOf(yaw);
      for (let i = 1; i <= n; i++) {
        const d = (seg.length * i) / n;
        samples.push({ x: x + f.x * d, z: z + f.z * d, yaw, s: s + d, curved: false });
      }
      x += f.x * seg.length;
      z += f.z * seg.length;
      s += seg.length;
    } else {
      const sign = Math.sign(seg.angle);
      const total = (Math.abs(seg.angle) * Math.PI) / 180;
      const len = seg.radius * total;
      const n = Math.max(2, Math.ceil(len / SAMPLE_STEP));
      const l0 = leftOf(yaw);
      const cx = x + sign * seg.radius * l0.x;
      const cz = z + sign * seg.radius * l0.z;
      const yaw0 = yaw;
      for (let i = 1; i <= n; i++) {
        const a = yaw0 + (sign * total * i) / n;
        const l = leftOf(a);
        samples.push({
          x: cx - sign * seg.radius * l.x,
          z: cz - sign * seg.radius * l.z,
          yaw: a,
          s: s + (len * i) / n,
          curved: true,
        });
      }
      const last = samples[samples.length - 1];
      x = last.x;
      z = last.z;
      yaw = last.yaw;
      s += len;
    }
  }
  return samples;
}

export function buildTrack(
  segments: Segment[],
  opts: { width: number; wallHeight: number; wallThickness: number; checkpointCount?: number },
): Track {
  const samples = sampleCenterline(segments);
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (Math.hypot(last.x - first.x, last.z - first.z) > 0.5) {
    throw new Error(`Circuit non fermé : écart de ${Math.hypot(last.x - first.x, last.z - first.z).toFixed(2)} m`);
  }
  const length = last.s;

  function poseAt(s: number, lateral = 0): Pose {
    s = ((s % length) + length) % length;
    let lo = 0;
    let hi = samples.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].s <= s) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
    const yaw = a.yaw + (b.yaw - a.yaw) * t;
    const l = leftOf(yaw);
    return {
      x: a.x + (b.x - a.x) * t + l.x * lateral,
      z: a.z + (b.z - a.z) * t + l.z * lateral,
      yaw,
    };
  }

  // Murs : un pavé entre chaque paire d'échantillons, de chaque côté.
  const walls: WallPiece[] = [];
  const off = opts.width / 2 + opts.wallThickness / 2;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    for (const side of [1, -1]) {
      const la = leftOf(a.yaw);
      const lb = leftOf(b.yaw);
      const ax = a.x + la.x * off * side;
      const az = a.z + la.z * off * side;
      const bx = b.x + lb.x * off * side;
      const bz = b.z + lb.z * off * side;
      const dx = bx - ax;
      const dz = bz - az;
      walls.push({
        x: (ax + bx) / 2,
        z: (az + bz) / 2,
        yaw: Math.atan2(dx, dz),
        halfLength: Math.hypot(dx, dz) / 2 + 0.15, // léger recouvrement, pas de trou
        curved: b.curved,
      });
    }
  }

  // Portes : l'arrivée sur la ligne de départ (s = 0), les checkpoints répartis également.
  const gateHalfWidth = opts.width / 2;
  const checkpointCount = opts.checkpointCount ?? 3;
  const finishLine: Gate = { ...poseAt(0), s: 0, halfWidth: gateHalfWidth };
  const checkpoints: Gate[] = [];
  for (let i = 1; i <= checkpointCount; i++) {
    const s = (length * i) / (checkpointCount + 1);
    checkpoints.push({ ...poseAt(s), s, halfWidth: gateHalfWidth });
  }

  return {
    ...opts,
    length,
    samples,
    walls,
    boostPads: [],
    obstacles: [],
    finishLine,
    checkpoints,
    // La voiture démarre sur la ligne, départ arrêté.
    spawn: poseAt(0),
    poseAt,
  };
}

/**
 * Piste de test (~1,7 km), dimensionnée pour la conduite façon Trackmania : une moitié de
 * circuit répétée deux fois (symétrie centrale, donc fermeture garantie), avec des éléments
 * différents sur chaque moitié.
 *
 * Par moitié : longue ligne droite (~280 km/h en bout) → grande courbe rapide → ligne
 * droite → chicane en S → ligne droite → épingle à drifter.
 */
export function createTestTrack(): Track {
  const half: Segment[] = [
    { kind: "straight", length: 300 },
    { kind: "arc", radius: 80, angle: 90 },
    { kind: "straight", length: 120 },
    { kind: "arc", radius: 50, angle: -45 },
    { kind: "arc", radius: 50, angle: 90 },
    { kind: "arc", radius: 50, angle: -45 },
    { kind: "straight", length: 90 },
    { kind: "arc", radius: 28, angle: 90 },
  ];
  const track = buildTrack([...half, ...half], { width: 18, wallHeight: 1.2, wallThickness: 0.6 });
  const H = track.length / 2;

  const boost = (s: number, lateral: number) => {
    track.boostPads.push({ ...track.poseAt(s, lateral), halfLength: 5, halfWidth: 3 });
  };
  const block = (s: number, lateral: number) => {
    track.obstacles.push({
      ...track.poseAt(s, lateral),
      y: 0.75,
      shape: { type: "box", hx: 2.5, hy: 0.75, hz: 1 },
      dynamic: false,
    });
  };
  const pillar = (s: number, lateral: number) => {
    track.obstacles.push({
      ...track.poseAt(s, lateral),
      y: 1.5,
      shape: { type: "cylinder", radius: 0.8, halfHeight: 1.5 },
      dynamic: false,
    });
  };
  const cone = (s: number, lateral: number) => {
    track.obstacles.push({
      ...track.poseAt(s, lateral),
      y: 0.4,
      shape: { type: "cone", radius: 0.3, halfHeight: 0.4 },
      dynamic: true,
    });
  };
  const cratePyramid = (s: number, lateral: number) => {
    const rows = [[-1.05, 0, 1.05], [-0.525, 0.525], [0]];
    rows.forEach((row, level) => {
      for (const dl of row) {
        track.obstacles.push({
          ...track.poseAt(s, lateral + dl),
          y: 0.5 + level * 1.0 + 0.01,
          shape: { type: "box", hx: 0.5, hy: 0.5, hz: 0.5 },
          dynamic: true,
        });
      }
    });
  };

  // Repères de la moitié : fin de la ligne droite, de la courbe, de la chicane…
  const sweeperEnd = 300 + (80 * Math.PI) / 2;
  const chicaneStart = sweeperEnd + 120;
  const r = 50 * (Math.PI / 4); // longueur d'un arc de 45° de rayon 50
  const chicaneEnd = chicaneStart + 4 * r;

  // --- Moitié 1 ---
  boost(30, 0);
  boost(190, -4.5);
  // s 300 → 426 : grande courbe rapide, libre
  block(sweeperEnd + 40, 4.5); // ligne droite en chicane
  block(sweeperEnd + 75, -4.5);
  for (const [s, lat] of [[chicaneStart + r / 2, -7.5], [chicaneStart + 2 * r, 7.5], [chicaneEnd - r / 2, -7.5]] as const) {
    cone(s - 1.5, lat); // cônes aux points de corde de la chicane en S
    cone(s + 1.5, lat);
  }
  boost(chicaneEnd + 20, 0); // élan avant l'épingle : il faut drifter pour passer

  // --- Moitié 2 ---
  boost(H + 15, 0);
  [70, 110, 150, 190].forEach((d, i) => pillar(H + d, i % 2 === 0 ? 4 : -4)); // slalom
  cratePyramid(H + sweeperEnd + 45, -4);
  block(H + sweeperEnd + 80, 4.5);
  boost(H + chicaneEnd + 20, 3);

  return track;
}
