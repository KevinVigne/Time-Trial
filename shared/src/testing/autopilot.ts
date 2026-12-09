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

/**
 * Vise un point de la ligne centrale un peu plus loin et règle sa vitesse sur les virages
 * à venir : vitesse de passage selon le rayon, puis distance de freinage disponible.
 * `targetSpeed` (m/s) plafonne la vitesse. Il ne drifte pas : il freine en braquant peu.
 */
export function autopilot(track: Track, targetSpeed = 120) {
  const LAT = 60; // m/s² visés en virage, sous la limite d'adhérence
  const BRAKE = 16; // m/s² comptés pour freiner, sous le freinage réel
  return (phys: Physics): CarInput => {
    const pos = phys.chassis.translation();
    let nearest = 0;
    let best = Infinity;
    track.samples.forEach((sample, i) => {
      // Distance en 3D : sous un pont, l'étage du dessus est loin
      const d = (sample.x - pos.x) ** 2 + (sample.z - pos.z) ** 2 + 4 * (sample.y - pos.y) ** 2;
      if (d < best) {
        best = d;
        nearest = i;
      }
    });
    const s0 = track.samples[nearest].s;
    const speed = phys.speedKmh() / 3.6;

    let target = targetSpeed;
    for (let d = 0; d <= 160; d += 4) {
      const a = track.poseAt(s0 + d);
      const b = track.poseAt(s0 + d + 8);
      let dy = Math.abs(b.yaw - a.yaw);
      if (dy > Math.PI) dy = 2 * Math.PI - dy;
      if (dy < 1e-4) continue;
      const corner = Math.sqrt(LAT * (8 / dy));
      target = Math.min(target, Math.sqrt(corner * corner + 2 * BRAKE * d));
    }

    const aim = track.poseAt(s0 + Math.max(14, speed * 0.45));
    let error = Math.atan2(aim.x - pos.x, aim.z - pos.z) - yawOf(phys);
    while (error > Math.PI) error -= 2 * Math.PI;
    while (error < -Math.PI) error += 2 * Math.PI;
    const braking = speed > target + 2;
    const steer = Math.max(-1, Math.min(1, error * 3));
    return {
      throttle: !braking && speed < target ? 1 : 0,
      brake: braking ? 1 : 0,
      // En freinant, on braque peu : frein + fort braquage déclencherait un drift
      steer: braking ? Math.max(-0.45, Math.min(0.45, steer)) : steer,
    };
  };
}

export interface LapOptions {
  slug?: string;
  /** Tracé que suit le pilote (par défaut la piste ; voir trackVia pour un raccourci). */
  path?: Track;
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
    const pilot = autopilot(opts.path ?? track, opts.targetSpeed);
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

/**
 * Tracé « par un raccourci », pour le pilote automatique : la piste jusqu'à l'embranchement,
 * l'embranchement, puis la suite de la piste. Seuls `samples` et `poseAt` servent au pilote.
 */
export function trackVia(track: Track, branchIndex: number): Track {
  const branch = track.branches[branchIndex];
  const nearestS = (p: { x: number; z: number }) => {
    let best = 0;
    let bestD = Infinity;
    for (const smp of track.samples) {
      const d = (smp.x - p.x) ** 2 + (smp.z - p.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = smp.s;
      }
    }
    return best;
  };
  const sFrom = nearestS(branch.samples[0]);
  const sTo = nearestS(branch.samples[branch.samples.length - 1]);
  const bLen = branch.samples[branch.samples.length - 1].s;
  const shift = sFrom + bLen - sTo;
  const samples = [
    ...track.samples.filter((p) => p.s < sFrom),
    ...branch.samples.map((p) => ({ ...p, s: p.s + sFrom })),
    ...track.samples.filter((p) => p.s > sTo).map((p) => ({ ...p, s: p.s + shift })),
  ];
  const length = track.length + shift;
  const poseAt = (s: number) => {
    const t = ((s % length) + length) % length;
    let lo = 0;
    let hi = samples.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].s <= t) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    const u = Math.max(0, Math.min(1, (t - a.s) / Math.max(1e-6, b.s - a.s)));
    let dy = b.yaw - a.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u, yaw: a.yaw + dy * u, bank: a.bank };
  };
  return { ...track, samples, length, poseAt };
}
