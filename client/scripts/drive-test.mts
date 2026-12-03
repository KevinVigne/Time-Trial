/**
 * Test de conduite sans navigateur : `npm run test:physics`.
 * Vérifie que la voiture accélère, tourne, freine, drifte, et que les réglages ont un effet.
 */
import { createPhysics, NO_INPUT, type CarInput } from "../src/game/physics.ts";
import { createTestTrack } from "../src/game/track.ts";
import { resetTuning, tuning } from "../src/game/tuning.ts";
import { RunTimer, formatTime, gateCrossing } from "../src/game/timing.ts";
import { forwardOf, leftOf } from "../src/game/track.ts";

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

process.exit(failures ? 1 : 0);
