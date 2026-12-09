/**
 * Relief du décor autour d'un circuit : herbe plate près de la piste, puis collines de plus
 * en plus hautes. Partagé entre l'affichage (`client/src/game/landscape.ts`) et la physique,
 * qui en fait un sol solide (on peut sortir de la piste par-dessus une bordure et rouler
 * dans le décor). Tout est déterministe : même relief au client, au serveur et au fantôme.
 */
import { GROUND_UNDER_ELEVATED, type Track } from "./track";

/** Rien de haut à moins de cette distance de la ligne centrale (bord de piste à 7-9 m). */
export const CLEAR_ZONE = 26;
/** Taille des facettes du sol (m) : même grille pour l'affichage et la physique. */
export const TERRAIN_FACET = 9;
/** Le sol s'étend jusqu'au pied des montagnes lointaines. */
const TERRAIN_MARGIN = 420;

export function hash(x: number, z: number) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Bruit de valeur lissé, deux octaves, entre 0 et 1. */
export function noise(x: number, z: number) {
  const octave = (f: number) => {
    const X = x * f;
    const Z = z * f;
    const ix = Math.floor(X);
    const iz = Math.floor(Z);
    const fx = X - ix;
    const fz = Z - iz;
    const u = fx * fx * (3 - 2 * fx);
    const v = fz * fz * (3 - 2 * fz);
    const a = hash(ix, iz);
    const b = hash(ix + 1, iz);
    const c = hash(ix, iz + 1);
    const d = hash(ix + 1, iz + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return octave(1 / 70) * 0.7 + octave(1 / 28) * 0.3;
}

export interface Relief {
  /** Distance horizontale à la ligne centrale de la piste. */
  distance(x: number, z: number): number;
  /** Hauteur du sol : celle du sol plat près de la piste, puis collines de plus en plus hautes. */
  height(x: number, z: number): number;
  /** Centre du circuit, autour duquel le paysage est construit. */
  center: { x: number; z: number };
  /** Distance du centre au point du circuit le plus éloigné. */
  radius: number;
}

export function createRelief(track: Track): Relief {
  // Toutes les routes, raccourcis compris : le décor reste plat et dégagé autour d'elles
  const pts = [...track.samples, ...track.branches.flatMap((b) => b.samples)];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const center = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
  let radius = 0;
  for (const p of pts) radius = Math.max(radius, Math.hypot(p.x - center.x, p.z - center.z));

  const distance = (x: number, z: number) => {
    let best = Infinity;
    for (const p of pts) {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };

  // Circuit en relief : le sol est creusé le long de la route (comme le sol physique), pour
  // que les virages relevés et le tablier restent dégagés ; il remonte en s'éloignant.
  const base = track.elevated ? GROUND_UNDER_ELEVATED : 0;
  const height = (x: number, z: number) => {
    const d = distance(x, z);
    if (d < CLEAR_ZONE - 4) return base;
    const n = noise(x + 1000, z - 500);
    const hills = smooth(CLEAR_ZONE - 4, 95, d) * (2.5 + 10 * n);
    const highlands = smooth(95, 280, d) * (8 + 30 * n);
    return hills + highlands + base * (1 - smooth(CLEAR_ZONE - 4, CLEAR_ZONE + 30, d));
  };

  return { distance, height, center, radius };
}

export interface TerrainGrid {
  /** Coin (x, z minimaux) de la grille. */
  minX: number;
  minZ: number;
  size: number;
  segments: number;
  /** Hauteurs des sommets, ligne par ligne : `heights[iz * (segments + 1) + ix]`. */
  heights: Float32Array;
}

const grids = new WeakMap<Track, TerrainGrid>();

/**
 * Grille du sol, mise en cache par circuit (le calcul prend une fraction de seconde, et la
 * physique reconstruit son monde à chaque nouvel essai).
 */
export function terrainGrid(track: Track): TerrainGrid {
  const cached = grids.get(track);
  if (cached) return cached;
  const relief = createRelief(track);
  const segments = Math.ceil((2 * (relief.radius + TERRAIN_MARGIN)) / TERRAIN_FACET);
  const size = segments * TERRAIN_FACET;
  const minX = relief.center.x - size / 2;
  const minZ = relief.center.z - size / 2;
  const n = segments + 1;
  const heights = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) heights[iz * n + ix] = relief.height(minX + ix * TERRAIN_FACET, minZ + iz * TERRAIN_FACET);
  }
  const grid = { minX, minZ, size, segments, heights };
  grids.set(track, grid);
  return grid;
}

// --- Arbres et rochers -----------------------------------------------------------------

/** Générateur pseudo-aléatoire à graine : même décor à chaque chargement, partout. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return (s >>> 8) / 0x1000000;
  };
}

/**
 * Partie solide de chaque essence (sapin, sapin à étages, feuillu ; formes dans
 * `landscape.ts`) : pas seulement le tronc (40 cm), qui laissait passer la voiture sous le
 * feuillage, mais un cylindre sous la ramure. On percute l'arbre qu'on voit.
 */
export const TREE_SOLID = [
  { radius: 1.3, height: 6 },
  { radius: 1.4, height: 6 },
  { radius: 1.3, height: 6 },
] as const;

export interface TreePlacement {
  model: 0 | 1 | 2;
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
}

export interface RockPlacement {
  x: number;
  y: number;
  z: number;
  /** Échelle de l'icosaèdre de rayon 1, par axe. */
  sx: number;
  sy: number;
  sz: number;
  /** Rotation (angles d'Euler, ordre XYZ). */
  rx: number;
  ry: number;
  rz: number;
}

export interface Decor {
  trees: TreePlacement[];
  rocks: RockPlacement[];
}

const MAX_TREES = 900;
const decors = new WeakMap<Track, Decor>();

/**
 * Arbres et rochers, partagés par l'affichage et la physique (on les percute). Mis en cache
 * par circuit. L'ordre des tirages ne doit pas changer : il fixe le décor.
 */
export function decorFor(track: Track): Decor {
  const cached = decors.get(track);
  if (cached) return cached;
  const relief = createRelief(track);
  const decor = { trees: scatterTrees(relief), rocks: placeRocks(track, relief) };
  decors.set(track, decor);
  return decor;
}

function scatterTrees(relief: Relief): TreePlacement[] {
  const random = rng(20261203);
  const trees: TreePlacement[] = [];
  // Bosquets de 5 à 15 arbres, jamais une pluie uniforme ; clairières entre eux.
  for (let attempt = 0; attempt < 700 && trees.length < MAX_TREES; attempt++) {
    const angle = random() * Math.PI * 2;
    const radius = 40 + random() * (relief.radius + 120);
    const cx = relief.center.x + Math.cos(angle) * radius;
    const cz = relief.center.z + Math.sin(angle) * radius;
    const dc = relief.distance(cx, cz);
    if (dc < CLEAR_ZONE + 8 || dc > 300) continue;
    const count = 5 + Math.floor(random() * 11);
    const spread = 5 + random() * 9;
    const variant = random(); // essence dominante du bosquet
    for (let k = 0; k < count && trees.length < MAX_TREES; k++) {
      const x = cx + (random() - 0.5) * 2 * spread;
      const z = cz + (random() - 0.5) * 2 * spread;
      if (relief.distance(x, z) < CLEAR_ZONE) continue;
      const model = (random() < 0.75 ? (variant < 0.45 ? 0 : variant < 0.75 ? 1 : 2) : Math.floor(random() * 3)) as 0 | 1 | 2;
      const scale = 0.8 + random() * 0.6;
      const rotY = random() * Math.PI * 2;
      // Légèrement enfoncé : pas de tronc qui flotte sur une pente.
      trees.push({ model, x, y: relief.height(x, z) - 0.4, z, scale, rotY });
    }
  }
  return trees;
}

function placeRocks(track: Track, relief: Relief): RockPlacement[] {
  const random = rng(7);
  const out: RockPlacement[] = [];
  const add = (x: number, z: number, size: number) => {
    const rx = random() * 0.5;
    const ry = random() * Math.PI * 2;
    const rz = random() * 0.5;
    const y = relief.height(x, z) + size * 0.15;
    // Jamais sur une route (un raccourci peut passer par là) ; tirages faits quand même, pour
    // que le reste du décor ne bouge pas
    if (relief.distance(x, z) < 9 + size) return;
    out.push({ x, y, z, sx: size * (1 + random() * 0.6), sy: size, sz: size * (1 + random() * 0.4), rx, ry, rz });
  };

  // Un groupe de rochers à l'extérieur de chaque virage : on le voit venir de loin.
  const s = track.samples;
  for (let i = 1; i < s.length; i++) {
    if (!s[i].curved || s[i - 1].curved) continue;
    let j = i;
    while (j + 1 < s.length && s[j + 1].curved) j++;
    const mid = s[Math.floor((i + j) / 2)];
    let turn = s[j].yaw - s[i].yaw;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const outside = turn > 0 ? -1 : 1; // virage à gauche : l'extérieur est à droite
    for (let k = 0; k < 3; k++) {
      const lateral = (23 + random() * 6) * outside;
      const along = (random() - 0.5) * 16;
      const p = track.poseAt(mid.s + along, lateral);
      add(p.x, p.z, 1.6 + random() * 1.6);
    }
  }
  // Rochers épars, bas, jusque près de la piste
  for (let n = 0; n < 160 && out.length < 70; n++) {
    const angle = random() * Math.PI * 2;
    const radius = 20 + random() * 260;
    const x = relief.center.x + Math.cos(angle) * radius;
    const z = relief.center.z + Math.sin(angle) * radius;
    if (relief.distance(x, z) < 16) continue;
    add(x, z, 0.6 + random() * 1.4);
  }
  return out;
}
