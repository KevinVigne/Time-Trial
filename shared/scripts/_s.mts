import { createPhysics } from "../src/physics.ts";
import { getTrackInfo } from "../src/tracks.ts";
const track = getTrackInfo("first-steps")!.create();
const p = await createPhysics(track);
for (let i = 0; i < 360; i++) { p.step({ throttle: 1, brake: 0, steer: 0 }); if (i % 30 === 0) { const t = p.chassis.translation(); console.log(i, p.speedKmh().toFixed(0), t.x.toFixed(1), t.y.toFixed(2), t.z.toFixed(1), [0,1,2,3].map(w => +p.vehicle.wheelIsInContact(w)).join("")); } }
