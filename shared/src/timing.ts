/**
 * Chronométrage d'un tour : franchissement des portes, splits, temps final.
 *
 * Comme la physique, ce module est pur (ni DOM ni Three.js) et avance par pas fixes.
 * Il pourra donc rejouer un enregistrement d'inputs et retrouver exactement le même
 * temps, côté client comme côté serveur (validation anti-triche).
 *
 * Format retenu : départ arrêté sur la ligne, le chrono part à la première commande,
 * un seul tour, tous les checkpoints à franchir dans l'ordre avant l'arrivée.
 */
import type { CarInput } from "./physics";
import { STEP } from "./physics";
import { forwardOf, leftOf, type Gate, type Pose, type Track } from "./track";

export type RunPhase = "ready" | "running" | "finished";

export interface RunState {
  phase: RunPhase;
  /** Temps écoulé depuis le départ, en millisecondes. */
  timeMs: number;
  /** Nombre de checkpoints déjà franchis. */
  checkpointsPassed: number;
  checkpointCount: number;
  /** Temps de passage à chaque checkpoint, en millisecondes. */
  splits: number[];
  /** Temps du dernier tour terminé, ou null. */
  lastRunMs: number | null;
}

/** Aucune commande : la voiture attend sur la ligne, le chrono ne part pas. */
export function isIdleInput(input: CarInput): boolean {
  return input.throttle <= 0 && input.brake <= 0 && input.steer === 0;
}

/** Position du point (x, z) par rapport au plan d'une porte. */
function gateCoords(gate: Gate, x: number, z: number) {
  const f = forwardOf(gate.yaw);
  const l = leftOf(gate.yaw);
  const dx = x - gate.x;
  const dz = z - gate.z;
  return { ahead: dx * f.x + dz * f.z, lateral: dx * l.x + dz * l.z };
}

/**
 * Franchissement d'une porte entre deux positions successives.
 * Renvoie la fraction du pas (0..1) à laquelle le plan est coupé vers l'avant,
 * ou null si la porte n'est pas franchie (mauvais sens, ou à côté de la piste).
 */
export function gateCrossing(
  gate: Gate,
  prevX: number,
  prevZ: number,
  x: number,
  z: number,
  /** Hauteur de la voiture : sur un circuit à étages, passer sous la porte ne compte pas. */
  y: number = gate.y,
): number | null {
  if (y < gate.y - 3 || y > gate.y + 7) return null;
  const a = gateCoords(gate, prevX, prevZ);
  const b = gateCoords(gate, x, z);
  if (!(a.ahead < 0 && b.ahead >= 0)) return null; // pas de passage vers l'avant
  const span = b.ahead - a.ahead;
  const t = span === 0 ? 0 : -a.ahead / span;
  const lateral = a.lateral + (b.lateral - a.lateral) * t;
  if (Math.abs(lateral) > gate.halfWidth) return null; // passé à côté de la porte
  return t;
}

/** Met en forme un temps : `1:04.230`, ou `--:--.---` si absent. */
export function formatTime(ms: number | null): string {
  if (ms == null) return "--:--.---";
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = Math.floor(total % 1000);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/** Écart signé par rapport à une référence : `+1.234` ou `−0.512`. */
export function formatDelta(ms: number): string {
  const sign = ms >= 0 ? "+" : "−"; // vrai signe moins (U+2212), de même largeur que le +
  return `${sign}${(Math.abs(ms) / 1000).toFixed(3)}`;
}

export class RunTimer {
  private prevX: number;
  private respawnSpeed = 0;
  private prevZ: number;
  private elapsedMs = 0;
  private phase: RunPhase = "ready";
  private passed = 0;
  private splits: number[] = [];
  private lastRunMs: number | null = null;

  constructor(private track: Track) {
    this.prevX = track.spawn.x;
    this.prevZ = track.spawn.z;
  }

  /** Remet la voiture en position de départ : nouveau tour, le dernier temps est conservé. */
  reset() {
    this.respawnSpeed = 0;
    this.prevX = this.track.spawn.x;
    this.prevZ = this.track.spawn.z;
    this.elapsedMs = 0;
    this.phase = "ready";
    this.passed = 0;
    this.splits = [];
  }

  /**
   * Avance d'un pas de physique. À appeler juste après `physics.step()`, avec les
   * mêmes commandes et la nouvelle position de la voiture.
   */
  /** Point de respawn : le dernier checkpoint franchi (avec la vitesse de passage), sinon le départ arrêté. */
  respawnPoint(): { pose: Pose; speed: number } {
    if (this.passed === 0) return { pose: this.track.spawn, speed: 0 };
    return { pose: this.track.checkpoints[this.passed - 1], speed: this.respawnSpeed };
  }

  /** `speed` : vitesse de la voiture (m/s), retenue au passage d'un checkpoint pour le respawn. */
  step(input: CarInput, x: number, z: number, y?: number, speed = 0) {
    const stepMs = STEP * 1000;

    // Départ arrêté : le chrono part à la première commande du joueur.
    if (this.phase === "ready" && !isIdleInput(input)) {
      this.phase = "running";
    }

    if (this.phase === "running") {
      this.elapsedMs += stepMs;

      const next = this.track.checkpoints[this.passed];
      if (next) {
        const t = gateCrossing(next, this.prevX, this.prevZ, x, z, y);
        if (t !== null) {
          this.splits.push(this.elapsedMs - stepMs * (1 - t));
          this.passed++;
          this.respawnSpeed = speed;
        }
      } else {
        // Tous les checkpoints sont passés : la ligne d'arrivée termine le tour.
        const t = gateCrossing(this.track.finishLine, this.prevX, this.prevZ, x, z, y);
        if (t !== null) {
          this.elapsedMs -= stepMs * (1 - t);
          this.lastRunMs = this.elapsedMs;
          this.phase = "finished";
        }
      }
    }

    this.prevX = x;
    this.prevZ = z;
  }

  get state(): RunState {
    return {
      phase: this.phase,
      timeMs: this.elapsedMs,
      checkpointsPassed: this.passed,
      checkpointCount: this.track.checkpoints.length,
      splits: [...this.splits],
      lastRunMs: this.lastRunMs,
    };
  }
}
