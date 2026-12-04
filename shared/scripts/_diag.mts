import { createPhysics } from "../src/physics.ts";
import { createLacetsTrack } from "../src/track.ts";
import { autopilot } from "../src/testing/autopilot.ts";
import { RunTimer } from "../src/timing.ts";
import { stepRun } from "../src/simulate.ts";
import { quantizeInput } from "../src/replay.ts";
const track = createLacetsTrack();
const p = await createPhysics(track);
const timer = new RunTimer(track);
const pilot = autopilot(track, +(process.argv[2] ?? 120));
let prev = 0;
const car = p.chassis;
const nearestS = (t: any) => { let b = 0, bd = 1e9; track.samples.forEach((s, i) => { const d = (s.x - t.x) ** 2 + (s.z - t.z) ** 2 + 4 * (s.y - t.y) ** 2; if (d < bd) { bd = d; b = i; } }); return track.samples[b]; };
for (let i = 0; i < 60 * 80 && timer.state.phase !== "finished"; i++) {
  const cmd = quantizeInput(pilot(p));
  stepRun(p, timer, cmd);
  const v = p.speedKmh();
  const dv = v - prev;
  if (i > 30 && cmd.throttle > 0 && dv < -0.8) {
    const others: string[] = [];
    for (let k = 0; k < car.numColliders(); k++) {
      const c = car.collider(k);
      p.world.contactPairsWith(c, (o) => {
        let n = 0; p.world.contactPair(c, o, (m) => { for (let q = 0; q < m.numContacts(); q++) if (m.contactDist(q) < 0.005) n++; });
        if (n > 0) others.push(`${k}->${o.handle}(g${(o.collisionGroups() >>> 16).toString(16)})`);
      });
    }
    const t = car.translation(); const s = nearestS(t);
    const tel = p.telemetry() as any;
    console.log(`t=${(i / 60).toFixed(2)} s=${s.s.toFixed(0)} bank=${(s.bank * 57.3).toFixed(0)}° v=${v.toFixed(0)} dv=${dv.toFixed(1)} vy=${car.linvel().y.toFixed(1)} roues=${[0,1,2,3].map(w => +p.vehicle.wheelIsInContact(w)).join("")} contacts=${others.join(",")}`);
  }
  prev = v;
}
console.log("fin", timer.state.phase, timer.state.lastRunMs);
