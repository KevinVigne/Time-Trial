/**
 * Outils de test : un pilote automatique qui joue un tour comme le ferait le client
 * (même boucle `stepRun`, mêmes commandes quantifiées, même enregistrement).
 * Sert aux tests du code partagé et à ceux du serveur.
 */
import { createPhysics, type CarInput, type Physics } from "../physics";
import { ReplayRecorder, quantizeInput } from "../replay";
import { stepRun } from "../simulate";
import { RunTimer } from "../timing";
import type { Track } from "../track";
import { physicsVersion } from "../version";

const yawOf = (p: Physics) => {
  const q = p.chassis.rotation();
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
};

/** Vise un point de la ligne centrale un peu plus loin ; `targetSpeed` en m/s. */
export function autopilot(track: Track, targetSpeed = 28) {
  return (phys: Physics): CarInput => {
    const pos = phys.chassis.translation();
    let nearest = 0;
    let best = Infinity;
    track.samples.forEach((sample, i) => {
      const d = (sample.x - pos.x) ** 2 + (sample.z - pos.z) ** 2;
      if (d < best) {
        best = d;
        nearest = i;
      }
    });
    const aim = track.poseAt(track.samples[nearest].s + 18);
    let error = Math.atan2(aim.x - pos.x, aim.z - pos.z) - yawOf(phys);
    while (error > Math.PI) error -= 2 * Math.PI;
    while (error < -Math.PI) error += 2 * Math.PI;
    const speed = phys.speedKmh() / 3.6;
    return {
      throttle: speed < targetSpeed && Math.abs(error) < 0.5 ? 1 : 0,
      brake: Math.abs(error) > 0.6 && speed > 12 ? 1 : 0,
      steer: Math.max(-1, Math.min(1, error * 2.5)),
    };
  };
}

export interface LapOptions {
  slug?: string;
  targetSpeed?: number;
  /** Prépare le monde avant le tour (tentative ratée suivie d'un reset…). */
  before?: (phys: Physics) => void;
  /** Images d'attente sur la ligne avant de partir. */
  idleFrames?: number;
}

/** Joue un tour complet et renvoie l'état du chrono et l'enregistrement. */
export async function playLap(track: Track, opts: LapOptions = {}) {
  const phys = await createPhysics(track);
  try {
    opts.before?.(phys);
    const timer = new RunTimer(track);
    const rec = new ReplayRecorder();
    const pilot = autopilot(track, opts.targetSpeed);
    for (let i = 0; i < (opts.idleFrames ?? 0); i++) stepRun(phys, timer, { throttle: 0, brake: 0, steer: 0 });
    for (let i = 0; i < 60 * 120 && timer.state.phase !== "finished"; i++) {
      const cmd = quantizeInput(pilot(phys));
      if (stepRun(phys, timer, cmd)) rec.record(cmd);
    }
    const state = timer.state;
    const replay = rec.finish(state.lastRunMs ?? state.timeMs, opts.slug ?? "first-steps", physicsVersion(track));
    return { state, replay };
  } finally {
    phys.dispose();
  }
}
