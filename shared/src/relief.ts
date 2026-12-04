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
  const pts = track.samples;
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
