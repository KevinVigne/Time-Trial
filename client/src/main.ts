import * as THREE from "three";
import { STEP, createPhysics } from "@time-trial/shared/physics";
import { ReplayRecorder, quantizeInput, type Replay } from "@time-trial/shared/replay";
import { stepRun } from "@time-trial/shared/simulate";
import { RunTimer, formatDelta, formatTime } from "@time-trial/shared/timing";
import { DEFAULT_TRACK, getTrackInfo } from "@time-trial/shared/tracks";
import { changedTuning } from "@time-trial/shared/tuning";
import { physicsVersion } from "@time-trial/shared/version";
import { loadBest, saveBest, type BestRun } from "./game/best-run";
import { CarView } from "./game/car-view";
import { GhostDirector } from "./game/ghost-director";
import { KeyboardInput } from "./game/input";
import { TrackView } from "./game/track-view";
import { createTuningPanel, loadSavedTuning } from "./game/tuning-panel";
import { Api, ApiError, loadSession, saveSession, type RunResult, type Session } from "./online/api";
import { choosePseudo } from "./online/pseudo-dialog";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const TRACK_SLUG = DEFAULT_TRACK;

const hud = document.getElementById("hud") as HTMLDivElement;

/** Rang lisible : 1er, 2e, 3e… */
const ordinal = (n: number) => (n === 1 ? "1er" : `${n}e`);

function describeResult(r: RunResult): string {
  const place = `${ordinal(r.rank)} / ${r.players}`;
  if (r.personalBest && r.previousBestMs === null) return `Classement : ${place} · premier temps en ligne !`;
  if (r.personalBest) return `Classement : ${place} · record perso ${formatDelta(r.timeMs - r.previousBestMs!)}`;
  return `Classement : ${place} · ton record en ligne : ${formatTime(r.bestMs)}`;
}

async function main() {
  loadSavedTuning();
  createTuningPanel();
  const track = getTrackInfo(TRACK_SLUG)!.create();
  const physics = await createPhysics(track);
  const rules = physicsVersion(track);
  const input = new KeyboardInput();
  const timer = new RunTimer(track);
  const recorder = new ReplayRecorder();
  const api = new Api(API_URL);
  let session: Session | null = loadSession();
  let apiOnline: boolean | null = null; // null : pas encore vérifié
  let best: BestRun | null = loadBest(TRACK_SLUG, rules);
  let result = ""; // message affiché à l'arrivée
  let onlineMessage = ""; // résultat de l'envoi au serveur
  let attempt = 0; // numéro de tentative : ignore les réponses d'une tentative abandonnée
  let splitMessage = ""; // écart au record, affiché quelques secondes après un checkpoint
  let splitUntil = 0;
  let shownSplits = 0;
  let director: GhostDirector | null = null; // choix et affichage du fantôme, créé avec la scène

  const restart = () => {
    attempt++;
    physics.reset();
    timer.reset();
    recorder.reset();
    director?.restart();
    result = "";
    onlineMessage = "";
    splitMessage = "";
    shownSplits = 0;
  };
  input.onReset = restart;
  input.onToggleGhost = () => {
    if (director) director.visible = !director.visible;
  };
  input.onDigit = (digit) => {
    if (timer.state.phase === "ready") director?.selectDigit(digit);
  };
  const askPseudo = async () => {
    const chosen = await choosePseudo(api);
    if (chosen) {
      session = chosen;
      saveSession(chosen);
      apiOnline = true;
    }
  };
  input.onChoosePseudo = () => void askPseudo();

  // Au démarrage : on vérifie la session gardée, ou on propose un pseudo si le serveur répond.
  void (async () => {
    apiOnline = await api.health();
    if (!apiOnline) return;
    if (session) {
      try {
        await api.me(session.token);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          session = null; // base remise à zéro côté serveur : il faut un nouveau pseudo
          saveSession(null);
        }
      }
    }
    if (!session) await askPseudo();
  })();

  /** Envoie un tour bouclé au serveur, qui le rejoue avant de le classer. */
  async function submit(replay: Replay) {
    if (!session) {
      onlineMessage = "Tour non envoyé : choisis un pseudo (P) pour entrer au classement";
      return;
    }
    const sentFor = attempt;
    onlineMessage = "Vérification par le serveur…";
    try {
      const res = await api.submitRun(session.token, replay);
      if (sentFor === attempt) onlineMessage = describeResult(res);
      director?.boardChanged();
      apiOnline = true;
    } catch (err) {
      if (sentFor !== attempt) return;
      if (err instanceof ApiError && err.status === 0) {
        apiOnline = false;
        onlineMessage = "Serveur injoignable : tour non envoyé";
      } else if (err instanceof ApiError && err.status === 401) {
        session = null;
        saveSession(null);
        onlineMessage = "Pseudo inconnu du serveur : choisis-en un (P)";
      } else {
        onlineMessage = `Tour refusé : ${err instanceof Error ? err.message : "erreur inattendue"}`;
      }
    }
  }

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

  director = new GhostDirector({
    api,
    track,
    trackSlug: TRACK_SLUG,
    rules,
    scene,
    localBest: () => best,
    username: () => session?.username ?? null,
  });
  void director.start();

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
  let last = performance.now();
  let acc = 0;
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += dt;
    while (acc >= STEP) {
      // Quantifiée dès maintenant : la voiture roule avec exactement ce que le fantôme
      // et le serveur rejoueront.
      const command = quantizeInput(input.read());
      // Même fonction que le serveur : un pas chronométré est enregistré, et le fantôme
      // avance en même temps. Avant le départ, la physique reste figée.
      if (stepRun(physics, timer, command)) {
        recorder.record(command);
        director?.step();
      }
      acc -= STEP;
    }

    // Arrivée : record local (avec son rejeu pour le fantôme) et envoi au serveur.
    const run = timer.state;
    if (run.phase === "finished" && result === "") {
      const time = run.lastRunMs!;
      const tuned = Object.keys(changedTuning()).length > 0;
      if (tuned) {
        result = "hors classement : réglages modifiés";
      } else {
        const replay = recorder.finish(time, TRACK_SLUG, rules);
        if (best === null || time < best.timeMs) {
          result = best === null ? "Premier temps !" : `Record battu ! ${formatDelta(time - best.timeMs)}`;
          best = { timeMs: time, splits: run.splits, replay };
          saveBest(TRACK_SLUG, best);
          director?.localBestChanged();
        } else {
          result = `${formatDelta(time - best.timeMs)} du record`;
        }
        void submit(replay);
      }
    }

    // Écart au record au passage de chaque checkpoint, affiché quelques secondes.
    if (run.splits.length > shownSplits) {
      shownSplits = run.splits.length;
      // Écart au fantôme en piste, ou à défaut au record local.
      const against = director?.current;
      const reference = (against ? against.splits : best?.splits)?.[shownSplits - 1];
      if (reference != null) {
        const who = against ? against.label : "ton record";
        splitMessage = `${formatDelta(run.splits[shownSplits - 1] - reference)} sur ${who}`;
        splitUntil = now + 2500;
      }
    }
    car.update();
    director?.update(run.phase === "ready");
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
    if (onlineMessage) lines.push(onlineMessage);
    const ghost = director?.current;
    if (ghost) {
      lines.push(`Fantôme : ${director!.visible ? `${ghost.description} · ${formatTime(ghost.timeMs)}` : "masqué (G)"}`);
    }
    if (Object.keys(changedTuning()).length > 0) lines.push("Réglages modifiés : tours hors classement");
    const online = apiOnline === null ? "…" : apiOnline ? "en ligne" : "hors ligne";
    lines.push(
      "",
      `Pilote : ${session ? session.username : "invité"} · serveur ${online}`,
      "↑/Z accélérer · ↓/S freiner · ←/→ tourner · R retry · G fantôme · P pseudo · T réglages",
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
