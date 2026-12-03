import * as THREE from "three";
import { createPhysics, STEP } from "./game/physics";
import { KeyboardInput } from "./game/input";
import { CarView } from "./game/car-view";
import { createTestTrack } from "./game/track";
import { TrackView } from "./game/track-view";
import { createTuningPanel, loadSavedTuning } from "./game/tuning-panel";
import { RunTimer, formatDelta, formatTime } from "./game/timing";
import { ReplayRecorder, isReplay, quantizeInput, type Replay } from "./game/replay";
import { Ghost } from "./game/ghost";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const TRACK_SLUG = "first-steps";
const BEST_KEY = `time-trial:best:${TRACK_SLUG}`;

/** Meilleur tour enregistré localement : temps, splits et commandes à rejouer. */
interface BestRun {
  timeMs: number;
  splits: number[];
  replay: Replay | null;
}

function loadBest(): BestRun | null {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    // Ancien format : un simple nombre de millisecondes, sans enregistrement.
    if (typeof value === "number") {
      return Number.isFinite(value) && value > 0 ? { timeMs: value, splits: [], replay: null } : null;
    }
    const run = value as BestRun;
    if (!run || typeof run !== "object" || !Number.isFinite(run.timeMs) || run.timeMs <= 0) return null;
    return {
      timeMs: run.timeMs,
      splits: Array.isArray(run.splits) ? run.splits.filter((v) => Number.isFinite(v)) : [],
      replay: isReplay(run.replay) ? run.replay : null,
    };
  } catch {
    return null;
  }
}

function saveBest(run: BestRun) {
  try {
    localStorage.setItem(BEST_KEY, JSON.stringify(run));
  } catch {
    /* stockage plein ou indisponible : on garde le record en mémoire */
  }
}

const hud = document.getElementById("hud") as HTMLDivElement;

/** Dit si l'API répond, pour l'afficher dans le HUD. */
async function checkApi(): Promise<string> {
  try {
    const res = await fetch(`${API_URL}/health`);
    return res.ok ? "en ligne" : `erreur ${res.status}`;
  } catch {
    return "hors ligne";
  }
}

async function main() {
  loadSavedTuning();
  createTuningPanel();
  const track = createTestTrack();
  const physics = await createPhysics(track);
  const input = new KeyboardInput();
  const timer = new RunTimer(track);
  const recorder = new ReplayRecorder();
  let best = loadBest();
  let result = ""; // message affiché à l'arrivée
  let splitMessage = ""; // écart au record, affiché quelques secondes après un checkpoint
  let splitUntil = 0;
  let shownSplits = 0;
  let ghost: Ghost | null = null;
  let ghostVisible = true;

  const restart = () => {
    physics.reset();
    timer.reset();
    recorder.reset();
    ghost?.restart();
    result = "";
    splitMessage = "";
    shownSplits = 0;
  };
  input.onReset = restart;
  input.onToggleGhost = () => {
    ghostVisible = !ghostVisible;
  };

  // --- Rendu ---
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x87b8e8);
  scene.fog = new THREE.Fog(0x87b8e8, 80, 400);

  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 1000);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(40, 80, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -60;
  sun.shadow.camera.right = 60;
  sun.shadow.camera.top = 60;
  sun.shadow.camera.bottom = -60;
  scene.add(sun);
  scene.add(sun.target);

  // Sol + grille pour percevoir la vitesse
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1000, 1000),
    new THREE.MeshStandardMaterial({ color: 0x4a6b4f, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.GridHelper(1000, 200, 0x2f4a35, 0x3b5a41);
  grid.position.y = 0.01;
  scene.add(grid);

  const trackView = new TrackView(track, physics);
  scene.add(trackView.group);

  const car = new CarView(physics);
  scene.add(car.group);
  // Le modèle arrive en arrière-plan : le jeu est jouable avec les formes simples en attendant.
  void car.loadModel();

  /** Prépare le fantôme (second monde physique) et lui donne le tour à rejouer. */
  async function loadGhost(replay: Replay) {
    if (!ghost) {
      ghost = await Ghost.create(track);
      scene.add(ghost.view.group);
    }
    ghost.setReplay(replay);
  }
  if (best?.replay) void loadGhost(best.replay);

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // --- Caméra de poursuite ---
  // Elle suit un cap lissé entre le nez de la voiture et sa trajectoire :
  // en drift, on voit la voiture glisser en travers au lieu de tourner avec elle.
  const camTarget = new THREE.Vector3();
  const desired = new THREE.Vector3();
  const carFwd = new THREE.Vector3();
  let camYaw = track.spawn.yaw;
  function updateCamera(dt: number) {
    const tel = physics.telemetry();
    carFwd.set(0, 0, 1).applyQuaternion(car.group.quaternion);
    const carYaw = Math.atan2(carFwd.x, carFwd.z);
    const targetYaw = carYaw + (tel.slipDeg * Math.PI) / 180 * 0.6;
    const diff = Math.atan2(Math.sin(targetYaw - camYaw), Math.cos(targetYaw - camYaw));
    camYaw += diff * (1 - Math.exp(-5 * dt));

    desired.set(-Math.sin(camYaw) * 8, 3.2, -Math.cos(camYaw) * 8).add(car.group.position);
    camera.position.lerp(desired, 1 - Math.exp(-8 * dt));
    camTarget.copy(car.group.position).add(new THREE.Vector3(0, 1, 0));
    camera.lookAt(camTarget);

    // Champ de vision qui s'élargit avec la vitesse et le boost
    const fov = 70 + Math.min(tel.speedKmh, 200) * 0.06 + (tel.boost > 0 ? 8 : 0);
    camera.fov += (fov - camera.fov) * (1 - Math.exp(-4 * dt));
    camera.updateProjectionMatrix();

    sun.position.set(car.group.position.x + 40, 80, car.group.position.z + 20);
    sun.target.position.copy(car.group.position);
  }

  // --- Boucle : physique à pas fixe, rendu à la fréquence de l'écran ---
  let apiStatus = "…";
  checkApi().then((s) => (apiStatus = s));

  let last = performance.now();
  let acc = 0;
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += dt;
    while (acc >= STEP) {
      // Quantifiée dès maintenant : la voiture roule avec exactement ce que le fantôme rejouera.
      const command = quantizeInput(input.read());
      const wasRunning = timer.state.phase === "running";
      physics.step(command);
      const p = physics.chassis.translation();
      timer.step(command, p.x, p.z);
      // On n'enregistre que les pas réellement chronométrés, pour que le pas 0 du
      // rejeu corresponde au départ du tour. Le fantôme avance exactement en même temps.
      const phase = timer.state.phase;
      if (phase === "running" || (wasRunning && phase === "finished")) {
        recorder.record(command);
        ghost?.step();
      }
      acc -= STEP;
    }

    // Arrivée : on retient le temps, et le record s'il est battu — avec son rejeu.
    const run = timer.state;
    if (run.phase === "finished" && result === "") {
      const time = run.lastRunMs!;
      if (best === null || time < best.timeMs) {
        result = best === null ? "Premier temps !" : `Record battu ! ${formatDelta(time - best.timeMs)}`;
        best = { timeMs: time, splits: run.splits, replay: recorder.finish(time) };
        saveBest(best);
        void loadGhost(best.replay!);
      } else {
        result = `${formatDelta(time - best.timeMs)} du record`;
      }
    }

    // Écart au record au passage de chaque checkpoint, affiché quelques secondes.
    if (run.splits.length > shownSplits) {
      shownSplits = run.splits.length;
      const reference = best?.splits[shownSplits - 1];
      if (reference != null) {
        splitMessage = formatDelta(run.splits[shownSplits - 1] - reference);
        splitUntil = now + 2500;
      }
    }
    car.update();
    if (ghost) {
      ghost.update();
      ghost.view.group.visible = ghostVisible && ghost.hasReplay;
    }
    trackView.setCheckpointsPassed(run.checkpointsPassed);
    trackView.update(dt);
    updateCamera(dt);
    renderer.render(scene, camera);

    const tel = physics.telemetry();
    const status = [tel.boost > 0 ? "BOOST" : "", tel.drifting ? `DRIFT ${Math.abs(tel.slipDeg).toFixed(0)}°` : ""]
      .filter(Boolean)
      .join("  ");
    const lines = [
      `${formatTime(run.phase === "finished" ? run.lastRunMs : run.timeMs)}   CP ${run.checkpointsPassed}/${run.checkpointCount}`,
      `${tel.speedKmh.toFixed(0).padStart(3, " ")} km/h  ${status}`,
      `Record : ${formatTime(best?.timeMs ?? null)}`,
    ];
    if (splitMessage && now < splitUntil) lines.push(`Checkpoint ${shownSplits} : ${splitMessage}`);
    if (run.phase === "ready") lines.push("Accélère pour lancer le chrono");
    if (run.phase === "finished") lines.push(`Tour bouclé · ${result} · R pour rejouer`);
    if (ghost?.hasReplay) lines.push(`Fantôme : ${ghostVisible ? formatTime(ghost.timeMs) : "masqué"}`);
    lines.push(
      "",
      `API : ${apiStatus}`,
      "↑/Z accélérer · ↓/S freiner/reculer · ←/→ tourner · R retry · G fantôme · T réglages",
    );
    hud.textContent = lines.join("\n");
    requestAnimationFrame(frame);
  }
  camera.position.set(track.spawn.x, 4, track.spawn.z - 10);
  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
  hud.textContent = `Erreur : ${err instanceof Error ? err.message : String(err)}`;
});
