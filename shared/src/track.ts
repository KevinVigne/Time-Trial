/**
 * Circuit décrit comme une suite de segments (lignes droites et virages), échantillonné
 * en points réguliers le long de la ligne centrale. Données pures (ni Rapier ni Three.js) :
 * la physique et le rendu partagent exactement la même géométrie.
 *
 * Convention : yaw = 0 regarde vers +z, un yaw croissant tourne vers la gauche (+x).
 */

export type Segment =
  | {
      kind: "straight";
      length: number;
      /** Dénivelé sur le segment (m, > 0 = montée). */
      rise?: number;
      /** Pente linéaire (tremplin, cassure nette) au lieu d'une pente adoucie aux extrémités. */
      linear?: boolean;
    }
  | {
      kind: "arc";
      radius: number;
      angle: number; // degrés, > 0 = virage à gauche
      rise?: number;
      linear?: boolean;
      /** Dévers en degrés : l'intérieur du virage est plus bas. Monte et redescend en douceur. */
      bank?: number;
    };

export interface Pose {
  x: number;
  /** Hauteur de la surface de la route. */
  y: number;
  z: number;
  yaw: number;
  /** Dévers (rad) : > 0 = bord gauche plus bas que le bord droit. */
  bank: number;
}

export interface Sample extends Pose {
  s: number; // distance le long de la ligne centrale
  curved: boolean;
}

export interface BoostPad extends Pose {
  halfLength: number;
  halfWidth: number;
  /** Position le long de la piste et décalage latéral : le rendu épouse pente et dévers. */
  s: number;
  lateral: number;
}

/**
 * Porte à franchir : un plan en travers de la piste, à la distance `s` sur la ligne
 * centrale. On la franchit en allant vers l'avant, en restant dans `halfWidth` et à
 * hauteur de la route (une porte ne compte pas si on passe dessous, sur un pont).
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
  /** Hauteur absolue du centre (remplace celle de la route). */
  y: number;
  shape: Shape;
  dynamic: boolean; // true = peut être percuté et déplacé
}

export interface Track {
  width: number;
  wallHeight: number;
  wallThickness: number;
  length: number;
  samples: Sample[];
  /** Bordures des deux côtés (false : terrain dégagé, pour les mesures et les tests). */
  bordered: boolean;
  boostPads: BoostPad[];
  obstacles: Obstacle[];
  /** Ligne de départ et d'arrivée : le tour commence et finit ici. */
  finishLine: Gate;
  /** Checkpoints à franchir dans l'ordre avant de pouvoir boucler le tour. */
  checkpoints: Gate[];
  spawn: Pose;
  /** Vrai si la route quitte le sol plat (relief ou dévers) : la physique ajoute alors sa surface. */
  elevated: boolean;
  poseAt(s: number, lateral?: number): Pose;
}

const SAMPLE_STEP = 2; // mètres entre deux échantillons, en ligne droite
const ARC_STEP = 1; // en virage
const ARC_MAX_DEG = 1.5;

/**
 * Profil des bordures, style Trackmania : (écart au bord de la route, hauteur) en mètres,
 * de la route vers l'extérieur. Une bosse symétrique (faces inclinées à ~80° côté piste et
 * côté extérieur, dessus arrondi), puis un flanc qui descend sous la route (il habille le
 * tablier des parties en hauteur).
 */
export const BORDER_PROFILE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.12, 0.68],
  [0.24, 0.92],
  [0.4, 1.02],
  [0.56, 0.92],
  [0.68, 0.68],
  [0.8, 0],
  [0.8, -0.9],
];
/**
 * Profil physique des bordures : une paroi verticale au pied de la bordure visible, plus
 * haute qu'elle (2,2 m). Une face inclinée soulèverait la voiture à chaque contact et
 * finirait par la faire passer par-dessus ; une paroi verticale la renvoie à plat, le long.
 */
export const BORDER_COLLIDER_PROFILE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 2.2],
  [0.8, 2.2],
  [0.8, -0.9],
];
/** Hauteur du sol plat sous un circuit en relief (m). */
export const GROUND_UNDER_ELEVATED = -3;
/** Largeur occupée par une bordure, depuis le bord de la route. */
export const BORDER_WIDTH = 0.8;
/**
 * Bordure franchie : la bosse visible, sans le flanc. Elle ne touche la voiture que lancée
 * assez vite et d'assez biais (voir `physics.ts`), dans un sens comme dans l'autre : la
 * voiture monte la face et passe par-dessus.
 */
export const BORDER_VAULT_PROFILE = BORDER_PROFILE.slice(0, 7);
/** Vibreurs : bande roulable au bord de la route, dans les virages (largeur, m). */
export const KERB_WIDTH = 1;

export function forwardOf(yaw: number) {
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}

export function leftOf(yaw: number) {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

/** Point de la surface de la route à `lateral` mètres à gauche de la ligne centrale. */
export function lateralPoint(p: Pose, lateral: number) {
  const l = leftOf(p.yaw);
  const c = Math.cos(p.bank);
  return { x: p.x + l.x * lateral * c, y: p.y - lateral * Math.sin(p.bank), z: p.z + l.z * lateral * c };
}

const smoothstep = (t: number) => t * t * (3 - 2 * t);

function sampleCenterline(segments: Segment[]): Sample[] {
  const samples: Sample[] = [{ x: 0, y: 0, z: 0, yaw: 0, bank: 0, s: 0, curved: false }];
  let x = 0;
  let y = 0;
  let z = 0;
  let yaw = 0;
  let s = 0;

  for (const seg of segments) {
    const rise = seg.rise ?? 0;
    const heightAt = (t: number) => y + rise * (seg.linear ? t : smoothstep(t));
    if (seg.kind === "straight") {
      const n = Math.max(1, Math.ceil(seg.length / SAMPLE_STEP));
      const f = forwardOf(yaw);
      for (let i = 1; i <= n; i++) {
        const d = (seg.length * i) / n;
        samples.push({ x: x + f.x * d, y: heightAt(i / n), z: z + f.z * d, yaw, bank: 0, s: s + d, curved: false });
      }
      x += f.x * seg.length;
      z += f.z * seg.length;
      s += seg.length;
    } else {
      const sign = Math.sign(seg.angle);
      const total = (Math.abs(seg.angle) * Math.PI) / 180;
      const len = seg.radius * total;
      // Virages découpés finement (≤ 1 m et ≤ 1,5° par tranche) : pas de facettes visibles
      // dans une épingle, pas d'arête sur laquelle la voiture accroche.
      const n = Math.max(2, Math.ceil(len / ARC_STEP), Math.ceil(Math.abs(seg.angle) / ARC_MAX_DEG));
      const l0 = leftOf(yaw);
      const cx = x + sign * seg.radius * l0.x;
      const cz = z + sign * seg.radius * l0.z;
      const yaw0 = yaw;
      // Dévers : monte sur les premiers mètres du virage, redescend sur les derniers
      const bank = (sign * (seg.bank ?? 0) * Math.PI) / 180;
      // Transition douce : sur le bord extérieur, la route redescend d'autant à la sortie ;
      // trop brusque, elle s'échapperait sous les roues (la voiture décollerait).
      const ramp = Math.min(45, len * 0.4);
      for (let i = 1; i <= n; i++) {
        const a = yaw0 + (sign * total * i) / n;
        const l = leftOf(a);
        const d = (len * i) / n;
        const k = smoothstep(Math.min(1, d / ramp, (len - d) / ramp));
        samples.push({
          x: cx - sign * seg.radius * l.x,
          y: heightAt(i / n),
          z: cz - sign * seg.radius * l.z,
          yaw: a,
          bank: bank * k,
          s: s + d,
          curved: true,
        });
      }
      const last = samples[samples.length - 1];
      x = last.x;
      z = last.z;
      yaw = last.yaw;
      s += len;
    }
    y += rise;
  }
  return samples;
}

/** Quaternion d'une base orthonormée (colonnes : axes x, y, z du repère local). */
function quatFromBasis(
  ax: { x: number; y: number; z: number },
  ay: { x: number; y: number; z: number },
  az: { x: number; y: number; z: number },
) {
  const m00 = ax.x, m01 = ay.x, m02 = az.x;
  const m10 = ax.y, m11 = ay.y, m12 = az.y;
  const m20 = ax.z, m21 = ay.z, m22 = az.z;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const k = 0.5 / Math.sqrt(trace + 1);
    return { w: 0.25 / k, x: (m21 - m12) * k, y: (m02 - m20) * k, z: (m10 - m01) * k };
  }
  if (m00 > m11 && m00 > m22) {
    const k = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return { w: (m21 - m12) / k, x: 0.25 * k, y: (m01 + m10) / k, z: (m02 + m20) / k };
  }
  if (m11 > m22) {
    const k = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return { w: (m02 - m20) / k, x: (m01 + m10) / k, y: 0.25 * k, z: (m12 + m21) / k };
  }
  const k = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return { w: (m10 - m01) / k, x: (m02 + m20) / k, y: (m12 + m21) / k, z: 0.25 * k };
}

type V3 = { x: number; y: number; z: number };
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: V3): V3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

/** Normale de la route en un point (perpendiculaire à la pente et au dévers). */
export function roadNormal(a: Pose, b: Pose): V3 {
  const t = norm(sub(b, a));
  const yaw = (a.yaw + b.yaw) / 2;
  const bank = (a.bank + b.bank) / 2;
  const l = leftOf(yaw);
  const lat = { x: l.x * Math.cos(bank), y: -Math.sin(bank), z: l.z * Math.cos(bank) };
  return norm(cross(t, lat));
}

/**
 * Ruban qui suit la piste : pour chaque échantillon, un profil en travers (écart latéral,
 * hauteur le long de la normale de la route). Sert aux bordures (physique et rendu) et à
 * la surface de la route. Les faces sont tournées vers la route et vers le haut.
 *
 * `side` : +1 = bord gauche, −1 = bord droit (le profil va du bord vers l'extérieur).
 */
export function ribbon(
  samples: readonly Sample[],
  profile: readonly (readonly [number, number])[],
  side: 1 | -1,
  baseLateral: number,
): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  const m = profile.length;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    const n = roadNormal(samples[Math.max(0, i - 1)], samples[Math.min(samples.length - 1, i + 1)]);
    for (const [lat, h] of profile) {
      const v = lateralPoint(p, side * (baseLateral + lat));
      vertices.push(v.x + n.x * h, v.y + n.y * h, v.z + n.z * h);
    }
  }
  for (let i = 0; i < samples.length - 1; i++) {
    for (let k = 0; k < m - 1; k++) {
      const a = i * m + k; // (i, k)
      const b = (i + 1) * m + k; // (i+1, k)
      const c = a + 1; // (i, k+1)
      const d = b + 1; // (i+1, k+1)
      if (side > 0) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  }
  return { vertices, indices };
}

export function buildTrack(
  segments: Segment[],
  opts: { width: number; wallHeight: number; wallThickness: number; checkpointCount?: number },
): Track {
  const samples = sampleCenterline(segments);
  const first = samples[0];
  const last = samples[samples.length - 1];
  const gap = Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z);
  if (gap > 0.5) throw new Error(`Circuit non fermé : écart de ${gap.toFixed(2)} m`);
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
    const center: Pose = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      yaw: a.yaw + (b.yaw - a.yaw) * t,
      bank: a.bank + (b.bank - a.bank) * t,
    };
    return { ...center, ...lateralPoint(center, lateral) };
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
    bordered: true,
    boostPads: [],
    obstacles: [],
    finishLine,
    checkpoints,
    // La voiture démarre sur la ligne, départ arrêté.
    spawn: poseAt(0),
    elevated: samples.some((p) => Math.abs(p.y) > 0.01 || p.bank !== 0),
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
    track.boostPads.push({ ...track.poseAt(s, lateral), halfLength: 5, halfWidth: 3, s, lateral });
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

/**
 * « Col des Lacets » (~1,75 km) : un circuit de relief et de virages.
 *
 *  1. Départ à plat, grand virage relevé, puis la montée commence.
 *  2. Deux épingles relevées à 16° (rayon 28 m) qui grimpent les lacets jusqu'à 25 m.
 *  3. Replat en crête, tremplin (cassure nette) et longue pente de réception.
 *  4. Spirale relevée de 450° qui descend de 16 m et repasse SOUS elle-même (pont).
 *  5. Longue descente vers le sud, retour par deux virages relevés.
 *
 * Les longueurs des deux lignes droites du retour (250 m et 172 m) ont été calculées pour
 * que la boucle se referme exactement ; le dénivelé total est nul.
 */
export function createLacetsTrack(): Track {
  const segments: Segment[] = [
    { kind: "straight", length: 120 },
    { kind: "arc", radius: 60, angle: -90, bank: 12 },
    { kind: "straight", length: 60, rise: 5 },
    { kind: "arc", radius: 28, angle: 180, bank: 16, rise: 6 }, // épingle 1
    { kind: "straight", length: 130, rise: 8 },
    { kind: "arc", radius: 28, angle: -180, bank: 16, rise: 6 }, // épingle 2
    { kind: "straight", length: 130, rise: 3 }, // crête
    { kind: "straight", length: 30, rise: 1, linear: true }, // tremplin
    { kind: "straight", length: 90, rise: -7, linear: true }, // réception
    { kind: "arc", radius: 42, angle: -450, bank: 16, rise: -16 }, // spirale
    { kind: "straight", length: 250, rise: -6 },
    { kind: "arc", radius: 55, angle: -90, bank: 10 },
    { kind: "straight", length: 172 },
    { kind: "arc", radius: 55, angle: -90, bank: 10 },
  ];
  const track = buildTrack(segments, { width: 16, wallHeight: 1.2, wallThickness: 0.6, checkpointCount: 4 });

  // Repère d'un segment : distance du début du circuit au début du segment n
  const startOf = (n: number) =>
    segments.slice(0, n).reduce((s, g) => s + (g.kind === "straight" ? g.length : (g.radius * Math.abs(g.angle) * Math.PI) / 180), 0);
  const boost = (s: number, lateral: number) => {
    track.boostPads.push({ ...track.poseAt(s, lateral), halfLength: 5, halfWidth: 3, s, lateral });
  };
  const cone = (s: number, lateral: number) => {
    const p = track.poseAt(s, lateral);
    track.obstacles.push({ ...p, y: p.y + 0.4, shape: { type: "cone", radius: 0.3, halfHeight: 0.4 }, dynamic: true });
  };

  boost(40, 0); // élan au départ
  boost(startOf(4) + 30, -3); // dans la montée, entre les deux épingles
  boost(startOf(6) + 60, 0); // sur la crête : de quoi décoller au tremplin
  boost(startOf(10) + 20, 0); // sortie de spirale, en haut de la descente
  boost(startOf(12) + 70, 3); // ligne droite du bas
  // Cônes à la corde des épingles
  for (const n of [3, 5]) {
    const g = segments[n] as Extract<Segment, { kind: "arc" }>;
    const mid = startOf(n) + (g.radius * Math.PI) / 2;
    const inside = Math.sign(g.angle) * 6.5;
    cone(mid - 2, inside);
    cone(mid + 2, inside);
  }
  return track;
}
