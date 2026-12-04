/**
 * Déroulement d'un tour, pas par pas. Le client et le serveur utilisent **la même**
 * fonction : c'est ce qui garantit que le serveur rejoue un tour exactement comme le
 * joueur l'a conduit.
 */
import { createPhysics, type CarInput, type Physics } from "./physics";
import { ReplayPlayer, type Replay } from "./replay";
import { RunTimer, isIdleInput, type RunState } from "./timing";
import type { Track } from "./track";

/** Distance au-delà des bordures (m) qui déclenche un respawn automatique. */
export const OFF_TRACK_RESPAWN = 12;

/**
 * Avance le tour d'un pas.
 *
 * Tant que le chrono n'est pas parti et qu'aucune commande n'est donnée, la physique est
 * figée : attendre 2 s ou 2 min sur la ligne mène au même état de départ.
 *
 * Renvoie true si ce pas fait partie du tour chronométré : c'est celui qu'il faut
 * enregistrer, et celui où le fantôme doit avancer lui aussi.
 */
export function stepRun(physics: Physics, timer: RunTimer, command: CarInput): boolean {
  const before = timer.state.phase;
  if (before === "ready" && isIdleInput(command)) return false;
  // Respawn : la voiture repart du dernier checkpoint ; le chrono, lui, continue. Automatique
  // quand la voiture s'est trop éloignée de la piste (bordure franchie) : au-delà, le décor
  // n'est plus plat et rien ne la ramènerait.
  if (before === "running" && (command.respawn || physics.offTrack() > OFF_TRACK_RESPAWN)) {
    const { pose, speed } = timer.respawnPoint();
    physics.respawn(pose, speed);
  }
  physics.step(command);
  const p = physics.chassis.translation();
  timer.step(command, p.x, p.z, p.y, physics.speedKmh() / 3.6);
  const after = timer.state.phase;
  return after === "running" || (before === "running" && after === "finished");
}

export interface SimulationResult {
  /** Le rejeu boucle-t-il le tour ? */
  finished: boolean;
  /** Temps recalculé, en millisecondes (null si le tour n'est pas bouclé). */
  timeMs: number | null;
  state: RunState;
  /** Commandes rejouées avant l'arrivée (ou jusqu'à épuisement). */
  stepsUsed: number;
}

/** Rejoue un enregistrement dans un monde neuf et recalcule le temps du tour. */
export async function simulateRun(track: Track, replay: Replay): Promise<SimulationResult> {
  const physics = await createPhysics(track);
  try {
    const timer = new RunTimer(track);
    const player = new ReplayPlayer(replay);
    let stepsUsed = 0;
    while (player.running && timer.state.phase !== "finished") {
      stepRun(physics, timer, player.next());
      stepsUsed++;
    }
    const state = timer.state;
    return {
      finished: state.phase === "finished",
      timeMs: state.phase === "finished" ? state.lastRunMs : null,
      state,
      stepsUsed,
    };
  } finally {
    physics.dispose();
  }
}
