/**
 * Empreinte des règles de simulation d'un circuit.
 *
 * Un rejeu ne redonne le même tour qu'avec exactement les mêmes règles. Dès que l'on change
 * un réglage par défaut (tuning.ts), la géométrie de la voiture ou le tracé, les anciens rejeux
 * ne sont plus fiables : l'empreinte change, le serveur refuse les tours enregistrés avec
 * l'ancienne, et le classement repart sur une page blanche pour la nouvelle.
 *
 * Les valeurs sont calculées automatiquement. Le code, lui, ne se mesure pas : quand on modifie
 * la logique de physics.ts ou timing.ts, il faut incrémenter RULES_VERSION à la main.
 */
import { CENTER_OF_MASS, CHASSIS_INERTIA, CHASSIS_MASS, HITBOXES, TIRE_HALF_WIDTH, WHEELS } from "./car-model";
import { PHYSICS_HZ, SETTLE_STEPS } from "./physics";
import { BORDER_OUTER_PROFILE, BORDER_RAMP_PROFILE, BORDER_WALL_PROFILE, type Track } from "./track";
import { defaultTuning } from "./tuning";

/** À incrémenter à chaque changement de logique dans physics.ts, timing.ts ou replay.ts. */
export const RULES_VERSION = 8;

/** Hachage FNV-1a 32 bits, suffisant pour détecter un changement (pas pour la sécurité). */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Arrondi pour l'empreinte : insensible au dernier bit d'un calcul flottant. */
const round = (_key: string, value: unknown) =>
  typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value;

const cache = new WeakMap<Track, string>();

export function physicsVersion(track: Track): string {
  const known = cache.get(track);
  if (known) return known;
  const rules = {
    hz: PHYSICS_HZ,
    settle: SETTLE_STEPS,
    tuning: defaultTuning(),
    hitboxes: HITBOXES,
    tires: TIRE_HALF_WIDTH,
    inertia: CHASSIS_INERTIA,
    centerOfMass: CENTER_OF_MASS,
    mass: CHASSIS_MASS,
    wheels: WHEELS,
  };
  const layout = {
    border: [BORDER_RAMP_PROFILE, BORDER_WALL_PROFILE, BORDER_OUTER_PROFILE],
    boostPads: track.boostPads,
    obstacles: track.obstacles,
    finish: track.finishLine,
    checkpoints: track.checkpoints,
    spawn: track.spawn,
  };
  const version = `${RULES_VERSION}-${fnv1a(JSON.stringify({ rules, layout }, round))}`;
  cache.set(track, version);
  return version;
}
