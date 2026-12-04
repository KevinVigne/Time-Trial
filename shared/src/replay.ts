/**
 * Enregistrement et relecture des commandes d'un tour.
 *
 * On enregistre les commandes, pas les positions : c'est beaucoup plus léger (3 octets
 * par pas, ~11 ko pour un tour d'une minute), et surtout le serveur pourra rejouer ces
 * commandes dans le même moteur pour vérifier qu'un temps annoncé est réel.
 *
 * La relecture n'est fidèle que parce que la physique avance par pas fixes et que le
 * monde du fantôme repart du même état que celui du joueur.
 *
 * Format binaire, un pas par groupe de 3 octets :
 *   0 : accélérateur, 0..255
 *   1 : frein, 0..255
 *   2 : direction, 0..254 (127 = tout droit)
 */
import type { CarInput } from "./physics";
import { NO_INPUT } from "./physics";

export const REPLAY_VERSION = 2;
const BYTES_PER_STEP = 3;
const STEER_CENTER = 127;
/**
 * La direction n'occupe que 0..254 : la valeur 255 marque un respawn (direction neutre ce
 * pas-là). Le format reste à 3 octets par pas, et les anciens rejeux se relisent tels quels.
 */
const RESPAWN = 255;

export interface Replay {
  version: number;
  /** Circuit sur lequel le tour a été fait (slug). */
  track: string;
  /** Empreinte des règles de simulation : un rejeu n'est valable qu'avec la même (voir version.ts). */
  physics: string;
  /** Nombre de pas enregistrés. */
  steps: number;
  /** Temps du tour en millisecondes, tel que mesuré à l'enregistrement. */
  timeMs: number;
  /** Commandes encodées, en base64 (transportable en JSON). */
  data: string;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

const encodeThrottle = (v: number) => Math.round(clamp01(v) * 255);
const encodeSteer = (v: number) => Math.round((Math.max(-1, Math.min(1, v)) + 1) * STEER_CENTER);
const decodeThrottle = (b: number) => b / 255;
const decodeSteer = (b: number) => (b - STEER_CENTER) / STEER_CENTER;

/**
 * Ramène une commande à ce que l'enregistrement sait stocker (un octet par axe).
 *
 * À appeler **avant** de la donner à la physique : sinon la voiture roule avec la valeur
 * exacte et le fantôme avec la valeur arrondie. L'écart est minuscule, mais le fantôme
 * rejoue en boucle ouverte, sans se corriger : au bout de quelques secondes il part dans
 * le mur. Au clavier les valeurs sont déjà 0, 1 ou -1 ; à la manette, c'est indispensable.
 */
export function quantizeInput(input: CarInput): CarInput {
  const q: CarInput = {
    throttle: decodeThrottle(encodeThrottle(input.throttle)),
    brake: decodeThrottle(encodeThrottle(input.brake)),
    steer: input.respawn ? 0 : decodeSteer(encodeSteer(input.steer)),
  };
  if (input.respawn) q.respawn = true;
  return q;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(data: string): Uint8Array {
  const s = atob(data);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** Enregistre les commandes d'un tour, un appel par pas de physique. */
export class ReplayRecorder {
  private steps: number[] = [];

  reset() {
    this.steps = [];
  }

  /** Enregistre la commande d'un pas. Elle doit déjà être passée par `quantizeInput`. */
  record(input: CarInput) {
    this.steps.push(
      encodeThrottle(input.throttle),
      encodeThrottle(input.brake),
      input.respawn ? RESPAWN : encodeSteer(input.steer),
    );
  }

  get stepCount() {
    return this.steps.length / BYTES_PER_STEP;
  }

  /** Fige l'enregistrement. `timeMs` est le temps du tour mesuré par le joueur. */
  finish(timeMs: number, track: string, physics: string): Replay {
    return {
      version: REPLAY_VERSION,
      track,
      physics,
      steps: this.stepCount,
      timeMs,
      data: toBase64(new Uint8Array(this.steps)),
    };
  }
}

/** Rejoue un enregistrement, un appel par pas de physique. */
export class ReplayPlayer {
  private bytes: Uint8Array;
  private index = 0;

  constructor(private replay: Replay) {
    this.bytes = fromBase64(replay.data);
  }

  reset() {
    this.index = 0;
  }

  /** true tant qu'il reste des commandes à rejouer. */
  get running() {
    return this.index < this.replay.steps;
  }

  get timeMs() {
    return this.replay.timeMs;
  }

  /** Commande du pas suivant ; NO_INPUT une fois l'enregistrement épuisé. */
  next(): CarInput {
    if (!this.running) return NO_INPUT;
    const o = this.index * BYTES_PER_STEP;
    this.index++;
    const steer = this.bytes[o + 2];
    const input: CarInput = {
      throttle: decodeThrottle(this.bytes[o]),
      brake: decodeThrottle(this.bytes[o + 1]),
      steer: steer === RESPAWN ? 0 : decodeSteer(steer),
    };
    if (steer === RESPAWN) input.respawn = true;
    return input;
  }
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/** Vérifie qu'un objet venu du stockage ou du réseau est un enregistrement exploitable. */
export function isReplay(value: unknown): value is Replay {
  const r = value as Replay | null;
  return (
    !!r &&
    typeof r === "object" &&
    r.version === REPLAY_VERSION &&
    typeof r.track === "string" &&
    typeof r.physics === "string" &&
    Number.isInteger(r.steps) &&
    r.steps > 0 &&
    Number.isFinite(r.timeMs) &&
    r.timeMs > 0 &&
    typeof r.data === "string" &&
    r.data.length === base64Length(r.steps * BYTES_PER_STEP)
  );
}
