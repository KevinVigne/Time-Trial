/**
 * Tests du code de jeu, sans navigateur : `npm test -w shared`.
 *
 *  1. Conduite : la voiture accélère, freine, tourne, drifte, et les réglages agissent.
 *  2. Chrono : portes, checkpoints, raccourcis.
 *  3. Rejeu : rejouer les commandes d'un tour redonne exactement le même tour, y compris
 *     dans les conditions réelles (tentative ratée, R, attente sur la ligne). C'est la
 *     condition du fantôme et de la validation des temps par le serveur.
 *  4. Col des Lacets : relief, virages relevés, saut et pont.
 */
import { createPhysics, type CarInput, type Physics } from "../src/physics.ts";
import { BORDER_WIDTH, createLacetsTrack, createTestTrack, forwardOf, lateralPoint, leftOf, type Track } from "../src/track.ts";
import { resetTuning, tuning } from "../src/tuning.ts";
import { RunTimer, formatTime, gateCrossing } from "../src/timing.ts";
import { ReplayPlayer, ReplayRecorder, isReplay, quantizeInput, type Replay } from "../src/replay.ts";
import { simulateRun, stepRun } from "../src/simulate.ts";
import { TREE_SOLID, createRelief, decorFor } from "../src/relief.ts";
import { physicsVersion } from "../src/version.ts";
import { autopilot, playLap as playLapOn, trackVia, type LapOptions } from "../src/testing/autopilot.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "OK  " : "FAIL"} ${name} ${detail}`);
  if (!ok) failures++;
}
function section(title: string) {
  console.log(`\n— ${title} —`);
}

const track = createTestTrack();
const fresh = () => createPhysics(track);
function drive(p: Physics, input: CarInput, frames: number) {
  for (let i = 0; i < frames; i++) p.step(input);
}
const yawOf = (p: Physics) => {
  const q = p.chassis.rotation();
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
};
const GO: CarInput = { throttle: 1, brake: 0, steer: 0 };

// ---------------------------------------------------------------------------
section("Conduite");
resetTuning();

let p = await fresh();
drive(p, GO, 240);
const topSpeed = p.speedKmh();
check("accélère en 4 s", topSpeed > 40, `(${topSpeed.toFixed(0)} km/h)`);

// Maintenir le frein enclenche ensuite la marche arrière : on mesure le temps pour s'arrêter.
let stopFrame = -1;
for (let i = 0; i < 300 && stopFrame < 0; i++) {
  p.step({ throttle: 0, brake: 1, steer: 0 });
  if (p.speedKmh() < 3) stopFrame = i;
}
check("freine jusqu'à l'arrêt", stopFrame >= 0, stopFrame >= 0 ? `(arrêt en ${(stopFrame / 60).toFixed(1)} s)` : "");

p = await fresh();
drive(p, GO, 120);
const y0 = yawOf(p);
drive(p, { throttle: 1, brake: 0, steer: 1 }, 60);
check("tourne à gauche", yawOf(p) - y0 > 0.1, `(Δcap ${(yawOf(p) - y0).toFixed(2)} rad)`);

p = await fresh();
drive(p, GO, 400);
let drifted = false;
for (let i = 0; i < 90; i++) {
  p.step({ throttle: 0, brake: 1, steer: 1 });
  if (p.telemetry().drifting) drifted = true;
}
check("le drift se déclenche", drifted);

p = await fresh();
drive(p, GO, 180);
const baseSpeed = p.speedKmh();
tuning.power = 1.5;
p = await fresh();
drive(p, GO, 180);
check("puissance plus haute → plus rapide", p.speedKmh() > baseSpeed + 5, `(${baseSpeed.toFixed(0)} → ${p.speedKmh().toFixed(0)} km/h)`);
resetTuning();

p = await fresh();
const zStart = p.chassis.translation().z;
drive(p, { throttle: 0, brake: 1, steer: 0 }, 120);
const back = zStart - p.chassis.translation().z;
check("marche arrière", back > 3 && p.speedKmh() > 15, `(${back.toFixed(1)} m en 2 s, ${p.speedKmh().toFixed(0)} km/h)`);
drive(p, { throttle: 0, brake: 1, steer: 1 }, 60);
check("marche arrière en braquant", p.speedKmh() > 15, `(${p.speedKmh().toFixed(0)} km/h)`);

// Repères Trackmania 2020, mesurés sur un terrain plat sans murs (les lignes droites
// du circuit sont trop courtes pour atteindre 300 km/h).
const openGround = () => createPhysics({ ...track, bordered: false, obstacles: [], boostPads: [] });
p = await openGround();
let t100 = -1;
for (let i = 0; i < 300 && t100 < 0; i++) {
  p.step(GO);
  if (p.speedKmh() >= 100) t100 = i / 60;
}
check("0 → 100 km/h en moins de 2 s", t100 > 0 && t100 < 2, `(${t100.toFixed(2)} s)`);
check("rapport engagé affiché", p.telemetry().gear === 1 || p.telemetry().gear === 2, `(rapport ${p.telemetry().gear})`);

p = await openGround();
while (p.speedKmh() < 300) p.step(GO);
let maxSlip = 0;
for (let i = 0; i < 60; i++) {
  p.step({ throttle: p.speedKmh() < 300 ? 1 : 0, brake: 0, steer: 1 });
  maxSlip = Math.max(maxSlip, Math.abs(p.telemetry().slipDeg));
}
check("aucune glisse à fond de braquage à 300 km/h", maxSlip < 5 && !p.telemetry().drifting, `(${maxSlip.toFixed(1)}°)`);

p = await openGround();
while (p.speedKmh() < 250) p.step(GO);
const driftStart = p.speedKmh();
let driftAngle = 0;
for (let i = 0; i < 60; i++) {
  // Frein tapé, braquage à fond 0,4 s pour se mettre en travers, puis un filet de braquage
  p.step({ throttle: 1, brake: i < 6 ? 1 : 0, steer: i < 24 ? 1 : 0.12 });
  driftAngle = Math.max(driftAngle, Math.abs(p.telemetry().slipDeg));
}
check(
  "drift en travers sans perte de vitesse",
  p.telemetry().drifting && driftAngle > 20 && p.speedKmh() > driftStart - 10,
  `(${driftStart.toFixed(0)} → ${p.speedKmh().toFixed(0)} km/h, ${driftAngle.toFixed(0)}°)`,
);
for (let i = 0; i < 50; i++) p.step({ throttle: 1, brake: 0, steer: 0 });
check("lâcher le braquage rend l'adhérence", !p.telemetry().drifting && Math.abs(p.telemetry().slipDeg) < 3, `(${p.telemetry().slipDeg.toFixed(1)}°)`);

let drifted150 = false;
p = await openGround();
while (p.speedKmh() < 150) p.step(GO);
for (let i = 0; i < 20; i++) {
  p.step({ throttle: 0, brake: 1, steer: 1 });
  if (p.telemetry().drifting) drifted150 = true;
}
p = await openGround();
while (p.speedKmh() < 250) p.step(GO);
let longAngle = 0;
for (let i = 0; i < 96; i++) {
  p.step({ throttle: 1, brake: i < 6 ? 1 : 0, steer: 1 });
  longAngle = Math.max(longAngle, Math.abs(p.telemetry().slipDeg));
}
check("pas d'angle maximal en drift (braquage maintenu 1,6 s)", longAngle > 90, `(${longAngle.toFixed(0)}°)`);
p = await openGround();
while (p.speedKmh() < 250) p.step(GO);
for (let i = 0; i < 42; i++) p.step({ throttle: 1, brake: i < 6 ? 1 : 0, steer: 1 });
const beforeCounter = Math.abs(p.telemetry().slipDeg);
for (let i = 0; i < 15; i++) p.step({ throttle: 1, brake: 0, steer: -1 });
const counterAngle = Math.abs(p.telemetry().slipDeg);
check("contre-braquer redresse sans sortir du drift", p.telemetry().drifting && counterAngle < beforeCounter - 8, `(${beforeCounter.toFixed(0)}° → ${counterAngle.toFixed(0)}°)`);

check("pas de drift en dessous de ~185 km/h", !drifted150);

p = await fresh();
for (let i = 0; i < 1200; i++) {
  p.step({ throttle: 1, brake: i % 200 > 150 ? 1 : 0, steer: Math.sin(i / 25) > 0 ? 1 : -1 });
}
const t = p.chassis.translation();
check("physique stable", [t.x, t.y, t.z].every(Number.isFinite) && t.y > -5 && t.y < 20, `(y=${t.y.toFixed(2)})`);

const rested = (await fresh()).chassis.translation();
check("posée sur la ligne dès la création", Math.abs(rested.z - track.spawn.z) < 0.05 && rested.y < 0.7, `(y=${rested.y.toFixed(2)})`);

// ---------------------------------------------------------------------------
section("Chrono");
// Une voiture fictive avance le long de la ligne centrale : la logique des portes
// est testée exactement, sans dépendre de la conduite.
const SPEED = 40; // m/s

/** Un tour au plus ; au-delà de `skipAfter`, on saute de `skip` mètres (raccourci). */
function driveLine(skipAfter = Infinity, skip = 0) {
  const timer = new RunTimer(track);
  let dist = 0;
  while (dist < track.length * 1.02 && timer.state.phase !== "finished") {
    dist += SPEED / 60;
    const pose = track.poseAt(dist > skipAfter ? dist + skip : dist);
    timer.step(GO, pose.x, pose.z, pose.y);
  }
  return timer.state;
}

const lap = driveLine();
check("le tour se termine", lap.phase === "finished", `(${formatTime(lap.lastRunMs)})`);
check("tous les checkpoints comptés", lap.checkpointsPassed === lap.checkpointCount, `(${lap.checkpointsPassed}/${lap.checkpointCount})`);
const expected = (track.length / SPEED) * 1000;
check("temps cohérent avec la distance", Math.abs(lap.lastRunMs! - expected) < 50, `(écart ${(lap.lastRunMs! - expected).toFixed(1)} ms)`);
check("splits croissants", lap.splits.every((v, i) => i === 0 || v > lap.splits[i - 1]));

const cheat = driveLine(10, track.length / 4 + 30);
check("un checkpoint sauté invalide le tour", cheat.phase !== "finished", `(${cheat.checkpointsPassed}/${cheat.checkpointCount} CP)`);

const gate = track.checkpoints[0];
const f = forwardOf(gate.yaw);
const l = leftOf(gate.yaw);
const at = (along: number, side: number) => [gate.x + f.x * along + l.x * side, gate.z + f.z * along + l.z * side] as const;
check("porte comptée dans le bon sens", gateCrossing(gate, ...at(-1, 0), ...at(1, 0)) !== null);
check("porte ignorée à contresens", gateCrossing(gate, ...at(1, 0), ...at(-1, 0)) === null);
check("porte ignorée hors de la piste", gateCrossing(gate, ...at(-1, gate.halfWidth + 5), ...at(1, gate.halfWidth + 5)) === null);

// ---------------------------------------------------------------------------
section("Rejeu, fantôme et validation serveur");

const playLap = (opts: LapOptions = {}) => playLapOn(track, opts);

const direct = await playLap();
check("le pilote automatique boucle le tour", direct.state.phase === "finished", `(${formatTime(direct.state.lastRunMs)})`);
check("enregistrement valide", isReplay(direct.replay), `(${direct.replay.steps} pas, ${direct.replay.data.length} octets)`);

const sim = await simulateRun(track, direct.replay);
check("le serveur retrouve le même temps", sim.finished && sim.timeMs === direct.state.lastRunMs, `(${formatTime(sim.timeMs)})`);
check("le serveur retrouve les mêmes splits", JSON.stringify(sim.state.splits) === JSON.stringify(direct.state.splits));
check("le serveur consomme tout le rejeu", sim.stepsUsed === direct.replay.steps, `(${sim.stepsUsed}/${direct.replay.steps} pas)`);

// Conditions réelles : une tentative ratée, R, puis 3 s d'attente sur la ligne.
const realistic = await playLap({
  before: (phys) => {
    drive(phys, { throttle: 1, brake: 0, steer: 0.7 }, 300);
    phys.reset();
  },
  idleFrames: 180,
});
check("tour réaliste bouclé", realistic.state.phase === "finished", `(${formatTime(realistic.state.lastRunMs)})`);
const simReal = await simulateRun(track, realistic.replay);
check(
  "rejeu exact après une tentative ratée et une attente",
  simReal.finished && simReal.timeMs === realistic.state.lastRunMs,
  `(${formatTime(simReal.timeMs)} vs ${formatTime(realistic.state.lastRunMs)})`,
);
check("l'attente sur la ligne ne change pas le tour", realistic.state.lastRunMs === direct.state.lastRunMs);

// Rejeu falsifié : on modifie quelques commandes au milieu du tour.
const bytes = Uint8Array.from(atob(direct.replay.data), (c) => c.charCodeAt(0));
for (let i = 900; i < 960; i++) bytes[i * 3 + 2] = 254; // braquage à fond à gauche pendant 1 s
const forged: Replay = { ...direct.replay, data: btoa(String.fromCharCode(...bytes)) };
const simForged = await simulateRun(track, forged);
check(
  "un rejeu modifié ne redonne pas le temps annoncé",
  !simForged.finished || simForged.timeMs !== direct.state.lastRunMs,
  `(${simForged.finished ? formatTime(simForged.timeMs) : "tour non bouclé"})`,
);

// Encodage sur un octet par axe : les valeurs extrêmes passent sans perte.
const rec2 = new ReplayRecorder();
const samples: CarInput[] = [
  { throttle: 1, brake: 0, steer: -1 },
  { throttle: 0, brake: 1, steer: 1 },
  { throttle: 0, brake: 0, steer: 0 },
];
samples.forEach((c) => rec2.record(c));
const reread = new ReplayPlayer(rec2.finish(1000, "first-steps", "x"));
check(
  "commandes extrêmes encodées sans perte",
  samples.every((c) => {
    const d = reread.next();
    return Math.abs(d.throttle - c.throttle) < 0.01 && Math.abs(d.brake - c.brake) < 0.01 && Math.abs(d.steer - c.steer) < 0.01;
  }),
);

// L'empreinte des règles suit les réglages par défaut.
const v1 = physicsVersion(createTestTrack());
check("empreinte stable", v1 === physicsVersion(createTestTrack()), `(${v1})`);

section("Bordures, vibreurs et pentes");
{
  // Voiture lancée sur la ligne droite, de biais vers une bordure
  async function towardBorder(kmh: number, deg: number, frames = 180) {
    const sp = track.spawn;
    const p = await createPhysics(track);
    const yaw = sp.yaw + (deg * Math.PI) / 180;
    p.respawn({ ...sp, yaw, x: sp.x + Math.sin(sp.yaw) * 40, z: sp.z + Math.cos(sp.yaw) * 40 }, kmh / 3.6);
    const l = leftOf(sp.yaw);
    let lat = 0; // écart latéral le plus grand atteint
    for (let i = 0; i < frames; i++) {
      p.step(GO);
      const t = p.chassis.translation();
      lat = Math.max(lat, Math.abs((t.x - sp.x) * l.x + (t.z - sp.z) * l.z));
    }
    const r = { lat, kmh: p.speedKmh() };
    p.dispose();
    return r;
  }
  const edge = track.width / 2 + BORDER_WIDTH; // extérieur de la bordure
  const graze = await towardBorder(200, 8);
  check("frôler une bordure : on glisse le long, presque sans perte", graze.lat < edge && graze.kmh > 225, `(${graze.kmh.toFixed(0)} km/h)`);
  // Les bordures sont toujours solides : on s'y appuie, on ne passe jamais par-dessus
  let crossed = 0;
  let tries = 0;
  for (const kmh of [150, 250, 350]) {
    for (const deg of [10, 25, 45, 70]) {
      for (const sign of [1, -1]) {
        const hit = await towardBorder(kmh, deg * sign, 90);
        tries++;
        if (hit.lat > edge) crossed++;
      }
    }
  }
  check("les bordures tiennent, même tapées vite et de biais", crossed === 0, `(${crossed}/${tries} traversées, jusqu'à 350 km/h et 70°)`);
  {
    // Hors piste : le décor est solide, et on revient sur la piste par-dessus la bordure
    const relief = createRelief(track);
    const sp = track.spawn;
    const f = forwardOf(sp.yaw);
    const l = leftOf(sp.yaw);
    const start = (lateral: number) => lateralPoint({ ...sp, x: sp.x + f.x * 40, z: sp.z + f.z * 40 }, lateral);
    const p = await createPhysics(track);
    const at = start(14);
    p.respawn({ ...sp, x: at.x, y: 0, z: at.z, yaw: sp.yaw + Math.PI / 2 }, 60 / 3.6);
    let maxY = 0;
    let under = 0;
    for (let i = 0; i < 60 * 8; i++) {
      p.step(GO);
      const t = p.chassis.translation();
      maxY = Math.max(maxY, t.y);
      if (t.y < relief.height(t.x, t.z) - 0.3) under++;
    }
    check("hors piste, les collines sont solides", maxY > 5 && under === 0, `(montée jusqu'à ${maxY.toFixed(1)} m)`);
    p.dispose();
    for (const kmh of [120, 250]) {
      const q = await createPhysics(track);
      const from = start(16);
      q.respawn({ ...sp, x: from.x, y: 0, z: from.z, yaw: sp.yaw - (40 * Math.PI) / 180 }, kmh / 3.6);
      let minLat = Infinity;
      for (let i = 0; i < 90; i++) {
        q.step(GO);
        const t = q.chassis.translation();
        minLat = Math.min(minLat, Math.abs((t.x - sp.x) * l.x + (t.z - sp.z) * l.z));
      }
      check(`depuis l'herbe à ${kmh} km/h : la bordure arrête la voiture`, minLat > track.width / 2 + BORDER_WIDTH);
      q.dispose();
    }
  }
  {
    // Herbe : moins d'accélération et d'adhérence qu'une route
    const sp = track.spawn;
    const f = forwardOf(sp.yaw);
    async function launch(lateral: number) {
      const p = await createPhysics(track);
      const at = lateralPoint({ ...sp, x: sp.x + f.x * 40, z: sp.z + f.z * 40 }, lateral);
      p.respawn({ ...sp, x: at.x, y: 0, z: at.z }, 0);
      for (let i = 0; i < 120; i++) p.step(GO);
      const r = { kmh: p.speedKmh(), grass: p.telemetry().grassWheels };
      p.dispose();
      return r;
    }
    const road = await launch(0);
    const grass = await launch(14);
    check("dans l'herbe, la voiture accélère moins", grass.grass === 4 && grass.kmh < road.kmh * 0.8, `(${grass.kmh.toFixed(0)} contre ${road.kmh.toFixed(0)} km/h en 2 s)`);
    // … et elle glisse : braquage à fond à 60 km/h
    const p = await createPhysics(track);
    const at = lateralPoint({ ...sp, x: sp.x + f.x * 40, z: sp.z + f.z * 40 }, 16);
    p.respawn({ ...sp, x: at.x, y: 0, z: at.z }, 60 / 3.6);
    let slide = 0;
    for (let i = 0; i < 45; i++) {
      p.step({ throttle: 1, brake: 0, steer: 1 });
      slide = Math.max(slide, Math.abs(p.telemetry().slipDeg));
    }
    check("dans l'herbe, la voiture glisse en virage", slide > 20, `(jusqu'à ${slide.toFixed(0)}° de glisse à 60 km/h)`);
    p.dispose();
  }
  {
    // Arbres solides : lancée droit sur un tronc, la voiture s'arrête net
    const relief = createRelief(track);
    // L'arbre le plus proche de la piste : terrain plat, choc de face
    const tree = decorFor(track).trees.reduce((a, b) => (relief.distance(b.x, b.z) < relief.distance(a.x, a.z) ? b : a));
    const yaw = 0.3;
    const x = tree.x - Math.sin(yaw) * 8;
    const z = tree.z - Math.cos(yaw) * 8;
    const p = await createPhysics(track);
    p.respawn({ x, y: relief.height(x, z), z, yaw, bank: 0 }, 80 / 3.6);
    let closest = Infinity;
    for (let i = 0; i < 120; i++) {
      p.step(GO);
      const t = p.chassis.translation();
      closest = Math.min(closest, Math.hypot(t.x - tree.x, t.z - tree.z));
    }
    check("les arbres sont solides (sous la ramure, pas seulement le tronc)", closest > TREE_SOLID[tree.model].radius * tree.scale && p.speedKmh() < 20, `(arrêtée à ${closest.toFixed(1)} m du tronc)`);
    p.dispose();
  }
  {
    // Murs façon Trackmania : on longe sans blocage, la perte dépend de l'angle, on rebondit
    const sp = track.spawn;
    const l = leftOf(sp.yaw);
    const f = forwardOf(sp.yaw);
    async function hit(deg: number, frames: number, input: CarInput) {
      const p = await createPhysics(track);
      p.respawn({ ...sp, yaw: sp.yaw + (deg * Math.PI) / 180, x: sp.x + f.x * 40, z: sp.z + f.z * 40 }, 200 / 3.6);
      const r = { before: 0, after: 0, hitAt: -1, minLatAfter: Infinity, maxLatAtHit: 0, travelled: 0, expected: 0 };
      let prev = p.chassis.translation();
      for (let i = 0; i < frames; i++) {
        const v0 = p.speedKmh();
        p.step(input);
        const t = p.chassis.translation();
        const lat = Math.abs((t.x - sp.x) * l.x + (t.z - sp.z) * l.z);
        if (r.hitAt < 0 && p.telemetry().scrapePoint) {
          r.hitAt = i;
          r.before = v0;
          r.maxLatAtHit = lat;
        }
        if (r.hitAt >= 0) {
          if (i === r.hitAt + 20) r.after = p.speedKmh();
          if (i > r.hitAt && i <= r.hitAt + 12) r.minLatAfter = Math.min(r.minLatAfter, lat);
          if (i > r.hitAt + 10) {
            r.travelled += Math.hypot(t.x - prev.x, t.z - prev.z);
            r.expected += (p.speedKmh() / 3.6) * (1 / 60);
          }
        }
        prev = t;
      }
      p.dispose();
      return r;
    }
    const slide = await hit(8, 200, GO);
    check("le long d'un mur, la voiture avance à sa vitesse (pas d'accroche)", slide.travelled > slide.expected * 0.97, `(${slide.travelled.toFixed(0)} m pour ${slide.expected.toFixed(0)} attendus)`);
    const coast = { throttle: 0, brake: 0, steer: 0 };
    const h30 = await hit(30, 60, coast);
    const h45 = await hit(45, 60, coast);
    const h88 = await hit(88, 60, coast);
    check("la perte au choc dépend de l'angle", h30.after > h45.after && h45.after > h88.after && h30.after / h30.before > 0.8, `(30° : ${h30.after.toFixed(0)}, 45° : ${h45.after.toFixed(0)}, 88° : ${h88.after.toFixed(0)} km/h, depuis 200)`);
    check("de face, arrêt quasi net", h88.after < 20, `(${h88.after.toFixed(0)} km/h)`);
    check("au choc, la voiture rebondit vers la piste", h30.maxLatAtHit - h30.minLatAfter > 0.3, `(${(h30.maxLatAtHit - h30.minLatAfter).toFixed(2)} m)`);
  }
  const headOn = await towardBorder(200, 80, 120);
  check("de face : mur, on ne reste pas à cheval sur la bordure", headOn.lat < track.width / 2);

  // Plus de vibreurs : le bord de la route, dans un virage, ne ralentit pas plus que le milieu
  const ci = track.samples.findIndex((q, i) => i > 10 && q.curved && track.samples[i + 15]?.curved);
  async function coastFrom(lateral: number) {
    const p = await createPhysics(track);
    const q = track.samples[ci];
    const at = lateralPoint(q, lateral);
    p.respawn({ ...q, x: at.x, y: at.y, z: at.z }, 150 / 3.6);
    for (let i = 0; i < 18; i++) p.step({ throttle: 0, brake: 0, steer: 0 }); // posée
    const v0 = p.speedKmh();
    for (let i = 0; i < 20; i++) p.step({ throttle: 0, brake: 0, steer: 0 });
    const lost = v0 - p.speedKmh();
    p.dispose();
    return lost;
  }
  const edgeLoss = await coastFrom(track.width / 2 - 1.5); // là où était le vibreur, sans toucher la bordure
  const middleLoss = await coastFrom(0);
  check("pas de ralentisseur au bord de la route", Math.abs(edgeLoss - middleLoss) < 1, `(${(edgeLoss - middleLoss).toFixed(1)} km/h d'écart en 1/3 s)`);

  // Montée : presque pas plus de perte qu'à plat (Col des Lacets, ligne droite qui monte)
  const lac = createLacetsTrack();
  async function coastOn(t: Track, s: number) {
    const p = await createPhysics(t);
    p.respawn(t.poseAt(s), 150 / 3.6);
    for (let i = 0; i < 20; i++) p.step({ throttle: 0, brake: 0, steer: 0 }); // posée
    const v0 = p.speedKmh();
    for (let i = 0; i < 60; i++) p.step({ throttle: 0, brake: 0, steer: 0 });
    const lost = v0 - p.speedKmh();
    p.dispose();
    return lost;
  }
  const flat = await coastOn(track, 60);
  const uphill = await coastOn(lac, 400);
  check("une montée ralentit à peine (façon Trackmania)", uphill - flat < 2.5, `(${(uphill - flat).toFixed(1)} km/h de plus qu'à plat en 1 s)`);
}

section("Raccourcis de First Steps");
{
  const base = await playLapOn(track);
  const baseMs = base.state.lastRunMs ?? Infinity;
  for (let b = 0; b < track.branches.length; b++) {
    const r = await playLapOn(track, { path: trackVia(track, b) });
    const ms = r.state.lastRunMs ?? Infinity;
    check(
      `${track.branches[b].name} : tour valide et plus rapide`,
      r.state.phase === "finished" && ms < baseMs - 150,
      `(${formatTime(ms)} contre ${formatTime(baseMs)})`,
    );
    const again = await simulateRun(track, r.replay);
    check(`${track.branches[b].name} : rejeu exact`, again.finished && again.timeMs === ms);
  }
}

section("Respawn au dernier checkpoint");
{
  const p = await createPhysics(track);
  const timer = new RunTimer(track);
  const rec = new ReplayRecorder();
  const pilot = autopilot(track);
  let respawned = false;
  let afterCp = 0;
  let timeBefore = 0;
  let distAfter = Infinity;
  for (let i = 0; i < 60 * 90 && timer.state.phase !== "finished"; i++) {
    let cmd = quantizeInput(pilot(p));
    if (timer.state.checkpointsPassed === 1 && !respawned && ++afterCp === 120) {
      cmd = quantizeInput({ ...cmd, respawn: true });
      respawned = true;
      timeBefore = timer.state.timeMs;
    }
    if (stepRun(p, timer, cmd)) rec.record(cmd);
    if (respawned && distAfter === Infinity) {
      const t = p.chassis.translation();
      const cp = track.checkpoints[0];
      distAfter = Math.hypot(t.x - cp.x, t.z - cp.z);
      check("le chrono continue pendant le respawn", timer.state.timeMs > timeBefore);
    }
  }
  check("respawn sur le dernier checkpoint", distAfter < 3, `(${distAfter.toFixed(1)} m du checkpoint)`);
  check("tour bouclé après un respawn", timer.state.phase === "finished", `(${formatTime(timer.state.lastRunMs ?? null)})`);
  const replay = rec.finish(timer.state.lastRunMs ?? 0, "first-steps", physicsVersion(track));
  const again = await simulateRun(track, replay);
  check("un tour avec respawn se rejoue à l'identique", again.finished && again.timeMs === timer.state.lastRunMs, `(${formatTime(again.timeMs)})`);
  const back = new ReplayPlayer(replay);
  let found = false;
  while (back.running) if (back.next().respawn) found = true;
  check("le respawn est enregistré dans le rejeu", found);
  p.dispose();
}

section("Col des Lacets : relief, virages relevés, saut, pont");
const lacets = createLacetsTrack();
check("circuit fermé et en relief", lacets.elevated && Math.max(...lacets.samples.map((p) => p.y)) > 20, `(${lacets.length.toFixed(0)} m)`);
{
  // La voiture tient sur la route surélevée (pas de chute à travers la surface)
  const p = await createPhysics(lacets);
  const top = lacets.poseAt(640); // sur la crête, en ligne droite
  p.chassis.setTranslation({ x: top.x, y: top.y + 1.2, z: top.z }, true);
  for (let i = 0; i < 90; i++) p.step({ throttle: 0, brake: 0, steer: 0 });
  // Hauteur au-dessus de la route, là où la voiture se trouve (elle a pu rouler dans la pente)
  const c = p.chassis.translation();
  const under = lacets.samples.reduce((a, b) => ((b.x - c.x) ** 2 + (b.z - c.z) ** 2 < (a.x - c.x) ** 2 + (a.z - c.z) ** 2 ? b : a));
  const above = c.y - under.y;
  check("la route surélevée porte la voiture", above > 0.3 && above < 1.2, `(route ${under.y.toFixed(1)} m, voiture ${above.toFixed(2)} m au-dessus)`);
  p.dispose();
}
// Sous le pont, la porte de l'étage du dessus ne compte pas
{
  const gate = lacets.checkpoints[2];
  check("porte ignorée 12 m plus haut ou plus bas", gateCrossing(gate, gate.x - 1, gate.z - 1, gate.x + 1, gate.z + 1, gate.y + 12) === null);
}
const lacetsLap = await playLapOn(lacets, { slug: "col-des-lacets" });
check("le pilote automatique boucle le Col des Lacets", lacetsLap.state.phase === "finished", `(${formatTime(lacetsLap.state.lastRunMs ?? null)})`);
const lapSim = await simulateRun(lacets, lacetsLap.replay);
check("rejeu exact sur le Col des Lacets", lapSim.finished && lapSim.timeMs === lacetsLap.state.lastRunMs, `(${formatTime(lapSim.timeMs)})`);

console.log(failures ? `\n${failures} échec(s)` : "\nTout est OK");
process.exit(failures ? 1 : 0);
