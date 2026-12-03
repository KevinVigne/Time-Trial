/**
 * Test de conduite sans navigateur : `npm run test:physics`.
 * Vérifie que la voiture accélère, tourne, freine, drifte, et que les réglages ont un effet.
 */
import { createPhysics, NO_INPUT, type CarInput } from "../src/game/physics.ts";
import { createTestTrack } from "../src/game/track.ts";
import { resetTuning, tuning } from "../src/game/tuning.ts";
import { RunTimer, formatTime, gateCrossing } from "../src/game/timing.ts";
import { forwardOf, leftOf } from "../src/game/track.ts";
import { ReplayPlayer, ReplayRecorder, isReplay, quantizeInput } from "../src/game/replay.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "OK  " : "FAIL"} ${name} ${detail}`);
  if (!ok) failures++;
}

async function fresh() {
  const p = await createPhysics(createTestTrack());
  for (let i = 0; i < 120; i++) p.step(NO_INPUT); // pose au repos
  return p;
}
function run(p: Awaited<ReturnType<typeof fresh>>, input: CarInput, frames: number) {
  for (let i = 0; i < frames; i++) p.step(input);
}

// 1. Accélération
resetTuning();
let p = await fresh();
run(p, { throttle: 1, brake: 0, steer: 0 }, 240);
const topSpeed = p.speedKmh();
check("accélère en 4 s", topSpeed > 40, `(${topSpeed.toFixed(0)} km/h)`);

// 2. Freinage
// Maintenir le frein enclenche ensuite la marche arrière : on mesure le temps pour s'arrêter.
let stopFrame = -1;
for (let i = 0; i < 300 && stopFrame < 0; i++) {
  p.step({ throttle: 0, brake: 1, steer: 0 });
  if (p.speedKmh() < 3) stopFrame = i;
}
check("freine jusqu'à l'arrêt", stopFrame >= 0, stopFrame >= 0 ? `(arrêt en ${(stopFrame / 60).toFixed(1)} s)` : "");

// 3. Virage : le cap change
p = await fresh();
run(p, { throttle: 1, brake: 0, steer: 0 }, 120);
const yawOf = () => {
  const q = p.chassis.rotation();
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
};
const y0 = yawOf();
run(p, { throttle: 1, brake: 0, steer: 1 }, 60);
check("tourne à gauche", Math.abs(yawOf() - y0) > 0.1, `(Δcap ${(yawOf() - y0).toFixed(2)} rad)`);

// 4. Drift : à haute vitesse, braquer fort + freiner
p = await fresh();
run(p, { throttle: 1, brake: 0, steer: 0 }, 400);
let drifted = false;
for (let i = 0; i < 90; i++) {
  p.step({ throttle: 0, brake: 1, steer: 1 });
  if (p.telemetry().drifting) drifted = true;
}
check("le drift se déclenche", drifted, `(vitesse avant ${topSpeed.toFixed(0)} km/h)`);

// 5. Les réglages agissent en direct
resetTuning();
p = await fresh();
run(p, { throttle: 1, brake: 0, steer: 0 }, 180);
const baseSpeed = p.speedKmh();
tuning.engineForce = 5000;
p = await fresh();
run(p, { throttle: 1, brake: 0, steer: 0 }, 180);
check("engineForce plus haut → plus rapide", p.speedKmh() > baseSpeed + 5, `(${baseSpeed.toFixed(0)} → ${p.speedKmh().toFixed(0)} km/h)`);
resetTuning();

// 6. Stabilité : tout reste fini après une conduite agitée
p = await fresh();
for (let i = 0; i < 1200; i++) {
  p.step({ throttle: 1, brake: i % 200 > 150 ? 1 : 0, steer: Math.sin(i / 25) > 0 ? 1 : -1 });
}
const t = p.chassis.translation();
check("physique stable", [t.x, t.y, t.z].every(Number.isFinite) && t.y > -5 && t.y < 20, `(y=${t.y.toFixed(2)})`);


// --- Chronométrage ---
// Une voiture fictive avance le long de la ligne centrale, pas par pas : la logique
// des portes est testée exactement, sans dépendre de la conduite.
const track = createTestTrack();
const GO: CarInput = { throttle: 1, brake: 0, steer: 0 };
const SPEED = 40; // m/s
const perStep = SPEED / 60;

/**
 * Fait rouler une voiture fictive le long de la ligne centrale, sur un tour au plus.
 * `offset` permet de simuler un raccourci : au-delà de `offsetAfter`, on saute en avant.
 */
function driveLap(offsetAfter = Infinity, offset = 0) {
  const timer = new RunTimer(track);
  const maxDist = track.length * 1.02;
  let dist = 0;
  while (dist < maxDist && timer.state.phase !== "finished") {
    dist += perStep;
    const p = track.poseAt(dist > offsetAfter ? dist + offset : dist);
    timer.step(GO, p.x, p.z);
  }
  return timer.state;
}

const lap = driveLap();
check("le tour se termine", lap.phase === "finished", `(${formatTime(lap.lastRunMs)})`);
check("tous les checkpoints comptés", lap.checkpointsPassed === lap.checkpointCount, `(${lap.checkpointsPassed}/${lap.checkpointCount})`);
const attendu = (track.length / SPEED) * 1000;
check("temps cohérent avec la distance", Math.abs(lap.lastRunMs! - attendu) < 50, `(écart ${(lap.lastRunMs! - attendu).toFixed(1)} ms)`);
check("splits croissants", lap.splits.every((v, i) => i === 0 || v > lap.splits[i - 1]), `(${lap.splits.map((v) => (v / 1000).toFixed(1)).join(", ")} s)`);

// Raccourci : on saute par-dessus le premier checkpoint. Le tour ne doit pas se valider.
const cheat = driveLap(10, track.length / 4 + 30);
check("un checkpoint sauté invalide le tour", cheat.phase !== "finished", `(${cheat.checkpointsPassed}/${cheat.checkpointCount} CP)`);

// Sens et largeur de porte
const gate = track.checkpoints[0];
const f = forwardOf(gate.yaw);
const l = leftOf(gate.yaw);
const at = (along: number, side: number) => [gate.x + f.x * along + l.x * side, gate.z + f.z * along + l.z * side] as const;
check("porte comptée dans le bon sens", gateCrossing(gate, ...at(-1, 0), ...at(1, 0)) !== null);
check("porte ignorée à contresens", gateCrossing(gate, ...at(1, 0), ...at(-1, 0)) === null);
const far = gate.halfWidth + 5;
check("porte ignorée hors de la piste", gateCrossing(gate, ...at(-1, far), ...at(1, far)) === null);


// --- Rejeu et fantôme ---
// Le fantôme ne vaut que si rejouer les mêmes commandes redonne exactement le même
// tour. On fait tourner un pilote automatique sur la piste, puis on rejoue son
// enregistrement dans un monde neuf et on compare trajectoire, splits et temps.

/** Pilote automatique : vise un point de la ligne centrale un peu plus loin. */
function autopilot(track: ReturnType<typeof createTestTrack>) {
  const LOOKAHEAD = 18;
  const TARGET_SPEED = 28; // m/s
  return (phys: Awaited<ReturnType<typeof createPhysics>>): CarInput => {
    const t = phys.chassis.translation();
    // Point de la ligne centrale le plus proche
    let bestI = 0;
    let bestD = Infinity;
    track.samples.forEach((sample, i) => {
      const d = (sample.x - t.x) ** 2 + (sample.z - t.z) ** 2;
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    });
    const aim = track.poseAt(track.samples[bestI].s + LOOKAHEAD);
    const q = phys.chassis.rotation();
    const carYaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const wantYaw = Math.atan2(aim.x - t.x, aim.z - t.z);
    let error = wantYaw - carYaw;
    while (error > Math.PI) error -= 2 * Math.PI;
    while (error < -Math.PI) error += 2 * Math.PI;
    const steer = Math.max(-1, Math.min(1, error * 2.5));
    const speed = phys.speedKmh() / 3.6;
    return {
      throttle: speed < TARGET_SPEED && Math.abs(error) < 0.5 ? 1 : 0,
      brake: Math.abs(error) > 0.6 && speed > 12 ? 1 : 0,
      steer,
    };
  };
}

const MAX_STEPS = 60 * 90;

/** Fait un tour avec `inputs` et renvoie trajectoire finale, état du chrono et enregistrement. */
async function lapWith(inputs: (phys: Awaited<ReturnType<typeof createPhysics>>, i: number) => CarInput) {
  const course = createTestTrack();
  const phys = await createPhysics(course);
  const chrono = new RunTimer(course);
  const rec = new ReplayRecorder();
  for (let i = 0; i < MAX_STEPS && chrono.state.phase !== "finished"; i++) {
    const cmd = quantizeInput(inputs(phys, i));
    const wasRunning = chrono.state.phase === "running";
    phys.step(cmd);
    const pos = phys.chassis.translation();
    chrono.step(cmd, pos.x, pos.z);
    const phase = chrono.state.phase;
    if (phase === "running" || (wasRunning && phase === "finished")) rec.record(cmd);
  }
  const end = phys.chassis.translation();
  return {
    pos: [end.x, end.y, end.z],
    state: chrono.state,
    replay: rec.finish(chrono.state.lastRunMs ?? chrono.state.timeMs),
  };
}

const course = createTestTrack();
const drive = autopilot(course);
const original = await lapWith((phys) => drive(phys));
check("le pilote automatique boucle le tour", original.state.phase === "finished", `(${formatTime(original.state.lastRunMs)})`);
check("enregistrement valide", isReplay(original.replay), `(${original.replay.steps} pas, ${original.replay.data.length} octets)`);

const player = new ReplayPlayer(original.replay);
const rejoue = await lapWith(() => player.next());
const ecart = Math.hypot(
  rejoue.pos[0] - original.pos[0],
  rejoue.pos[1] - original.pos[1],
  rejoue.pos[2] - original.pos[2],
);
check("le fantôme suit la même trajectoire", ecart < 0.01, `(écart final ${(ecart * 100).toFixed(3)} cm)`);
check("le fantôme boucle aussi le tour", rejoue.state.phase === "finished");
check(
  "le fantôme refait le même temps",
  rejoue.state.lastRunMs === original.state.lastRunMs,
  `(${formatTime(rejoue.state.lastRunMs)})`,
);
check("le fantôme a les mêmes splits", JSON.stringify(rejoue.state.splits) === JSON.stringify(original.state.splits));

// Les commandes doivent survivre à l'encodage sur un octet
const rec2 = new ReplayRecorder();
const exemples: CarInput[] = [
  { throttle: 1, brake: 0, steer: -1 },
  { throttle: 0, brake: 1, steer: 1 },
  { throttle: 0, brake: 0, steer: 0 },
];
exemples.forEach((c) => rec2.record(c));
const relu = new ReplayPlayer(rec2.finish(1000));
check(
  "commandes extrêmes encodées sans perte",
  exemples.every((c) => {
    const d = relu.next();
    return (
      Math.abs(d.throttle - c.throttle) < 0.01 &&
      Math.abs(d.brake - c.brake) < 0.01 &&
      Math.abs(d.steer - c.steer) < 0.01
    );
  }),
);

process.exit(failures ? 1 : 0);
