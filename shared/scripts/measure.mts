/**
 * Mesures de conduite sur un terrain plat et vide : `npm run measure -w shared`.
 * Sert à comparer la voiture aux repères de Trackmania (accélération, freinage, virage, drift).
 */
import { createPhysics, STEP, type CarInput, type Physics } from "../src/physics.ts";
import { createTestTrack } from "../src/track.ts";

const base = createTestTrack();
const open = { ...base, bordered: false, obstacles: [], boostPads: [] };
const fresh = () => createPhysics(open);
const yawOf = (p: Physics) => {
  const q = p.chassis.rotation();
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
};
const GO: CarInput = { throttle: 1, brake: 0, steer: 0 };
const line = (label: string, value: string) => console.log(`${label.padEnd(36)} ${value}`);

// Accélération en ligne droite
let p = await fresh();
const marks = [100, 200, 300, 400];
const reached: Record<number, number> = {};
let dist = 0;
const atDist: Record<number, number> = {};
for (let i = 1; i <= 60 * 40; i++) {
  p.step(GO);
  dist += (p.speedKmh() / 3.6) * STEP;
  for (const m of marks) if (reached[m] === undefined && p.speedKmh() >= m) reached[m] = i * STEP;
  for (const d of [300, 500, 800]) if (atDist[d] === undefined && dist >= d) atDist[d] = p.speedKmh();
}
for (const m of marks) line(`0 → ${m} km/h`, reached[m] !== undefined ? `${reached[m].toFixed(2)} s` : "non atteint");
for (const d of [300, 500, 800]) line(`vitesse après ${d} m`, `${atDist[d]?.toFixed(0)} km/h`);
line("vitesse après 40 s", `${p.speedKmh().toFixed(0)} km/h`);

// Freinage depuis 200 km/h
p = await fresh();
while (p.speedKmh() < 200) p.step(GO);
let brakeDist = 0;
let frames = 0;
while (p.speedKmh() > 3 && frames < 600) {
  p.step({ throttle: 0, brake: 1, steer: 0 });
  brakeDist += (p.speedKmh() / 3.6) * STEP;
  frames++;
}
line("freinage 200 → 0 km/h", `${(frames * STEP).toFixed(2)} s, ${brakeDist.toFixed(0)} m`);

// Rayon de virage à fond, vitesse maintenue
for (const target of [60, 120, 200, 300]) {
  p = await fresh();
  while (p.speedKmh() < target) p.step(GO);
  const xs: number[] = [];
  const zs: number[] = [];
  const v0 = p.speedKmh();
  for (let i = 0; i < 90; i++) {
    const s = p.speedKmh();
    p.step({ throttle: s < target ? 1 : 0, brake: 0, steer: 1 });
    const t = p.chassis.translation();
    xs.push(t.x);
    zs.push(t.z);
  }
  // Rayon à partir de la vitesse de rotation de la trajectoire
  const y0 = yawOf(p);
  const vs = p.speedKmh() / 3.6;
  p.step({ throttle: 0, brake: 0, steer: 1 });
  const rate = (yawOf(p) - y0) / STEP;
  line(`virage à fond à ${target} km/h`, `rayon ≈ ${(vs / rate).toFixed(1)} m, glisse ${p.telemetry().slipDeg.toFixed(1)}°, ${v0.toFixed(0)} → ${p.speedKmh().toFixed(0)} km/h`);
}

// Drift à 250 km/h : 1,5 s de drift (frein tapé puis braquage maintenu)
p = await fresh();
while (p.speedKmh() < 250) p.step(GO);
const before = p.speedKmh();
const y0 = yawOf(p);
let maxSlip = 0;
let driftFrames = 0;
for (let i = 0; i < 90; i++) {
  p.step({ throttle: 1, brake: i < 6 ? 1 : 0, steer: 1 });
  const tel = p.telemetry();
  if (tel.drifting) driftFrames++;
  maxSlip = Math.max(maxSlip, Math.abs(tel.slipDeg));
}
line("drift 1,5 s depuis 250 km/h", `${before.toFixed(0)} → ${p.speedKmh().toFixed(0)} km/h, cap +${((((yawOf(p) - y0 + 4 * Math.PI) % (2 * Math.PI)) * 180) / Math.PI).toFixed(0)}°, angle max ${maxSlip.toFixed(0)}°, en drift ${driftFrames}/90`);

// Même virage sans drift
p = await fresh();
while (p.speedKmh() < 250) p.step(GO);
const y1 = yawOf(p);
for (let i = 0; i < 90; i++) p.step({ throttle: 1, brake: 0, steer: 1 });
line("virage 1,5 s sans drift depuis 250", `→ ${p.speedKmh().toFixed(0)} km/h, cap +${(((yawOf(p) - y1) * 180) / Math.PI).toFixed(0)}°`);

// Saut : chute de 5 m
p = await fresh();
const tr = p.chassis.translation();
p.chassis.setTranslation({ x: tr.x, y: tr.y + 5, z: tr.z }, true);
let fall = 0;
while (p.chassis.translation().y > tr.y + 0.05 && fall < 600) {
  p.step({ throttle: 0, brake: 0, steer: 0 });
  fall++;
}
line("chute de 5 m", `${(fall * STEP).toFixed(2)} s`);
process.exit(0);
