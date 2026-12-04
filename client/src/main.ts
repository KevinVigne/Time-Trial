import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/barlow-condensed/700-italic.css";
import "./ui/theme.css";
import * as THREE from "three";
import { HITBOXES } from "@time-trial/shared/car-model";
import { STEP, createPhysics } from "@time-trial/shared/physics";
import { ReplayRecorder, quantizeInput, type Replay } from "@time-trial/shared/replay";
import { stepRun } from "@time-trial/shared/simulate";
import { RunTimer, formatDelta, formatTime } from "@time-trial/shared/timing";
import { DEFAULT_TRACK, TRACKS, getTrackInfo } from "@time-trial/shared/tracks";
import { changedTuning } from "@time-trial/shared/tuning";
import { physicsVersion } from "@time-trial/shared/version";
import { loadBest, loadLast, saveBest, saveLast, type BestRun, type LastRun } from "./game/best-run";
import { CarAudio } from "./game/car-audio";
import { CarView } from "./game/car-view";
import { GhostDirector } from "./game/ghost-director";
import { createStage } from "./game/stage";
import { CAR_MODELS, loadCarModel, saveCarModel } from "./game/car-models";
import { CAMERA_MODES, loadCameraMode, saveCameraMode } from "./game/cameras";
import { HitboxView } from "./game/hitbox-view";
import { loadSkin, saveSkin } from "./game/skin";
import { KeyboardInput } from "./game/input";
import { KeyBindings, keyName, loadKeyboardLayout } from "./game/keybindings";
import { SkidMarks } from "./game/skid-marks";
import { DrivingEffects } from "./game/effects";
import { TrackView } from "./game/track-view";
import { createTuningPanel } from "./game/tuning-panel";
import { MainMenu } from "./ui/main-menu";
import { OptionsMenu } from "./ui/options-menu";
import { Api, ApiError, loadSession, saveSession, type RunResult, type Session } from "./online/api";
import { choosePseudo } from "./online/pseudo-dialog";
import { Hud, type SplitKind } from "./ui/hud";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
/** Circuit choisi au menu d'accueil (mémorisé), ou passé dans l'adresse : ?piste=col-des-lacets */
const TRACK_KEY = "time-trial:track";
/** Posé juste avant de recharger la page sur une autre carte : on entre directement en course. */
const SKIP_HOME_KEY = "time-trial:skip-home";
function chosenTrack(): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(TRACK_KEY);
  } catch {
    /* stockage indisponible */
  }
  for (const slug of [new URLSearchParams(location.search).get("piste"), saved]) {
    if (slug && getTrackInfo(slug)) return slug;
  }
  return DEFAULT_TRACK;
}
const TRACK_SLUG = chosenTrack();

const hud = new Hud(document.getElementById("hud") as HTMLDivElement);

/** Rang lisible : 1er, 2e, 3e… */
const ordinal = (n: number) => (n === 1 ? "1er" : `${n}e`);

function describeResult(r: RunResult): string {
  const place = `${ordinal(r.rank)} / ${r.players}`;
  if (r.personalBest && r.previousBestMs === null) return `Classement : ${place} · premier temps en ligne !`;
  if (r.personalBest) return `Classement : ${place} · record perso ${formatDelta(r.timeMs - r.previousBestMs!)}`;
  return `Classement : ${place} · ton record en ligne : ${formatTime(r.bestMs)}`;
}

/** Où afficher la vitesse sur la voiture : juste au-dessus de l'aileron arrière (repère du corps). */
const REAR_WING = HITBOXES.find((b) => b.name === "aileron arrière")!;
const REAR_SPEED_ANCHOR = new THREE.Vector3(0, REAR_WING.y + REAR_WING.hy + 0.12, REAR_WING.z - REAR_WING.hz);
/** Vue capot : œil juste devant le pilote (repère du corps), regard loin devant. */
const HOOD_EYE = new THREE.Vector3(0, 0.62, 0.9);
const HOOD_LOOK = new THREE.Vector3(0, 0.35, 30);

async function main() {
  // Réglages de conduite : valeurs par défaut tant que le serveur n'a pas confirmé un admin
  const tuningPanel = createTuningPanel();
  const bindings = new KeyBindings();
  await loadKeyboardLayout(); // pour afficher « Z » et non « W » sur un clavier AZERTY
  const track = getTrackInfo(TRACK_SLUG)!.create();
  const physics = await createPhysics(track);
  const rules = physicsVersion(track);
  const input = new KeyboardInput(bindings);
  const timer = new RunTimer(track);
  const recorder = new ReplayRecorder();
  const api = new Api(API_URL);
  let session: Session | null = loadSession();
  let apiOnline: boolean | null = null; // null : pas encore vérifié
  let best: BestRun | null = loadBest(TRACK_SLUG, rules);
  let lastRun: LastRun | null = loadLast(TRACK_SLUG, rules);

  /**
   * Couleur et référence d'un temps de passage : doré si le record perso est battu,
   * bleu si seul le dernier tour terminé l'est, rouge sinon (écart au record).
   */
  function compare(ms: number, recordMs: number | undefined, lastMs: number | undefined) {
    if (recordMs === undefined) return null; // premier tour : rien à comparer
    if (ms < recordMs) return { ms: ms - recordMs, kind: "record" as SplitKind, against: "record" };
    if (lastMs !== undefined && ms < lastMs) return { ms: ms - lastMs, kind: "last" as SplitKind, against: "dernier tour" };
    return { ms: ms - recordMs, kind: "behind" as SplitKind, against: "record" };
  }
  let result = ""; // message affiché à l'arrivée
  let onlineMessage = ""; // résultat de l'envoi au serveur
  let attempt = 0; // numéro de tentative : ignore les réponses d'une tentative abandonnée
  let split: ReturnType<typeof compare> = null; // écart affiché après un checkpoint
  let splitUntil = 0;
  let shownSplits = 0;
  let director: GhostDirector | null = null; // choix et affichage du fantôme, créé avec la scène
  // Apparence de la voiture du joueur (purement visuelle, mémorisée dans le navigateur)
  let carModel = loadCarModel();
  let skin = loadSkin();
  const skids = new SkidMarks();
  const effects = new DrivingEffects(document.body);
  const hitboxView = new HitboxView(physics);
  const audio = new CarAudio();
  let lastCommand = quantizeInput({ throttle: 0, brake: 0, steer: 0 });

  const restart = () => {
    attempt++;
    physics.reset();
    timer.reset();
    recorder.reset();
    director?.restart();
    skids.clear();
    effects.clear();
    audio.reset();
    result = "";
    onlineMessage = "";
    split = null;
    shownSplits = 0;
  };
  // Les raccourcis du jeu sont ignorés pendant la pause (menu d'options ouvert)
  input.onReset = () => {
    if (!menu.isOpen && !home.isOpen) restart();
  };
  input.onToggleGhost = () => {
    if (director && !menu.isOpen && !home.isOpen) director.visible = !director.visible;
  };
  input.onDigit = (digit) => {
    if (timer.state.phase === "ready" && !menu.isOpen && !home.isOpen) director?.selectDigit(digit);
  };
  const askPseudo = async () => {
    const chosen = await choosePseudo(api);
    if (chosen) {
      session = chosen;
      setAdmin(chosen.isAdmin === true); // un nouveau pseudo n'est jamais admin
      saveSession(chosen);
      apiOnline = true;
    }
  };
  input.onChoosePseudo = () => {
    if (!menu.isOpen && !home.isOpen) void askPseudo();
  };
  let cameraMode = loadCameraMode();
  const setCameraMode = (mode: (typeof CAMERA_MODES)[number]) => {
    cameraMode = mode;
    saveCameraMode(mode);
  };
  input.onCycleCamera = () => {
    if (menu.isOpen || home.isOpen) return;
    setCameraMode(CAMERA_MODES[(CAMERA_MODES.indexOf(cameraMode) + 1) % CAMERA_MODES.length]);
  };
  input.onToggleTuning = () => {
    if (!menu.isOpen && !home.isOpen) tuningPanel.toggle(); // sans effet si le joueur n'est pas admin
  };

  /** Rôle d'administrateur, confirmé par le serveur : réglages de conduite et hitbox. */
  function setAdmin(on: boolean) {
    tuningPanel.setAllowed(on);
    menu.setAdmin(on);
    if (!on) hitboxView.group.visible = false;
  }

  /** Rappel des principales touches, en bas à gauche, selon les touches choisies. */
  const keysHint = () => {
    const k = (a: Parameters<typeof bindings.keys>[0]) => (bindings.keys(a)[0] ? keyName(bindings.keys(a)[0]) : "—");
    hud.setKeysHint(`Échap options · ${k("respawn")} checkpoint · ${k("restart")} recommencer · ${k("camera")} caméra · ${k("ghost")} fantôme`, k("restart"));
  };
  bindings.onChange(keysHint);
  keysHint();

  // Pause : menu d'accueil ou options ouverts (aucun pas de physique, son coupé)
  let paused = false;
  const updatePause = () => {
    paused = home.isOpen || menu.isOpen;
    input.clear();
    audio.setPaused(paused);
  };
  const carActions = {
    models: CAR_MODELS,
    model: () => carModel,
    setModel: (model: (typeof CAR_MODELS)[number]) => {
      carModel = model;
      saveCarModel(model);
      void car.loadModel(model);
    },
    skin: () => skin,
    setSkin: (next: typeof skin) => {
      skin = next;
      saveSkin(next);
      car.setSkin(next);
    },
  };
  const menu = new OptionsMenu({
    restart,
    home: () => home.open(),
    choosePseudo: () => void askPseudo(),
    tuning: tuningPanel,
    sound: {
      get enabled() {
        return audio.isEnabled;
      },
      get volume() {
        return audio.currentVolume;
      },
      setEnabled: (on) => audio.setEnabled(on),
      setVolume: (v) => audio.setVolume(v),
    },
    ghost: {
      visible: () => director?.visible ?? true,
      setVisible: (on) => {
        if (director) director.visible = on;
      },
    },
    skids: {
      visible: () => skids.visible,
      setVisible: (on) => (skids.visible = on),
    },
    hitbox: {
      visible: () => hitboxView.group.visible,
      setVisible: (on) => (hitboxView.group.visible = on),
    },
    car: carActions,
    camera: { modes: CAMERA_MODES, current: () => cameraMode, set: setCameraMode },
    bindings,
    onCapture: (capturing) => {
      input.enabled = !capturing;
      input.clear();
    },
    onOpenChange: updatePause,
  });

  // Menu d'accueil : choix des cartes au centre, du véhicule à droite
  const home = new MainMenu({
    current: TRACK_SLUG,
    tracks: Object.values(TRACKS).map((info) => {
      const t = info.slug === TRACK_SLUG ? track : info.create();
      return {
        slug: info.slug,
        name: info.name,
        description: info.description,
        track: t,
        bestMs: loadBest(info.slug, physicsVersion(t))?.timeMs ?? null,
      };
    }),
    play: (slug) => {
      if (slug === TRACK_SLUG) {
        home.close();
        restart();
        return;
      }
      // Autre circuit : on recharge la page dessus, directement en course
      try {
        localStorage.setItem(TRACK_KEY, slug);
        sessionStorage.setItem(SKIP_HOME_KEY, "1");
      } catch {
        /* stockage indisponible : on passe par l'adresse */
      }
      location.href = `${location.pathname}?piste=${encodeURIComponent(slug)}`;
    },
    car: carActions,
    onlineBoard: async (slug) => {
      try {
        const board = await api.leaderboard(slug, 10);
        return board.entries.map((e) => ({ username: e.username, timeMs: e.timeMs }));
      } catch {
        return null;
      }
    },
    username: () => session?.username ?? null,
    onOpenChange: (open) => {
      updatePause();
      if (!open) camera.clearViewOffset();
    },
  });
  // À l'arrivée sur le site : le menu. Pas après un choix de carte (la page vient d'être
  // rechargée sur ce circuit) ni quand l'adresse désigne un circuit.
  let skipHome = new URLSearchParams(location.search).has("piste");
  try {
    skipHome ||= sessionStorage.getItem(SKIP_HOME_KEY) === "1";
    sessionStorage.removeItem(SKIP_HOME_KEY);
  } catch {
    /* ignoré */
  }
  if (!skipHome) home.open();

  // Au démarrage : on vérifie la session gardée, ou on propose un pseudo si le serveur répond.
  void (async () => {
    apiOnline = await api.health();
    if (!apiOnline) return;
    if (session) {
      try {
        const me = await api.me(session.token);
        setAdmin(me.isAdmin === true);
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
      const pseudoKey = bindings.keys("pseudo")[0];
      onlineMessage = `Tour non envoyé : choisis un pseudo${pseudoKey ? ` (${keyName(pseudoKey)})` : ""} pour entrer au classement`;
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

  // --- Rendu : direction artistique « Heure dorée » (game/art.ts, game/stage.ts) ---
  const { renderer, scene, camera, ...stage } = createStage(track, window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  const trackView = new TrackView(track, physics);
  scene.add(trackView.group);

  scene.add(skids.mesh);
  scene.add(effects.points);
  scene.add(hitboxView.group);

  const car = new CarView(physics);
  car.setSkin(skin);
  scene.add(car.group);
  // Le modèle arrive en arrière-plan : le jeu est jouable avec les formes simples en attendant.
  void car.loadModel(carModel);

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

  window.addEventListener("resize", () => stage.resize(window.innerWidth, window.innerHeight));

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

    if (cameraMode.id === "hood") {
      // Vue capot : fixée sur la voiture, juste devant le pilote, regard vers l'avant.
      // Matrice recalculée tout de suite : celle du rendu précédent serait un pas en retard.
      car.group.updateMatrixWorld();
      camera.position.copy(HOOD_EYE).applyMatrix4(car.group.matrixWorld);
      camTarget.copy(HOOD_LOOK).applyMatrix4(car.group.matrixWorld);
      camera.up.set(0, 1, 0);
      camera.lookAt(camTarget);
    } else {
      const { distance, height } = cameraMode;
      desired.set(-Math.sin(camYaw) * distance, height, -Math.cos(camYaw) * distance).add(car.group.position);
      // Suivi serré : à 300 km/h, un suivi plus lâche laisserait la caméra loin derrière.
      camera.position.lerp(desired, 1 - Math.exp(-14 * dt));
      camTarget.copy(car.group.position).add(new THREE.Vector3(0, 1, 0));
      camera.lookAt(camTarget);
    }

    // Champ de vision qui s'élargit avec la vitesse et le boost
    const fov = cameraMode.fov + Math.min(tel.speedKmh, 450) * 0.035 + (tel.boost > 0 ? 6 : 0);
    camera.fov += (fov - camera.fov) * (1 - Math.exp(-4 * dt));
    camera.updateProjectionMatrix();

    stage.follow(car.group.position);
  }

  /**
   * Caméra du menu d'accueil : elle tourne lentement autour de la voiture, cadrée dans la
   * colonne de droite (au-dessus du sélecteur de véhicule) grâce à un décalage de l'image.
   */
  let homeAngle = 2.4;
  function homeCamera(dt: number) {
    homeAngle += dt * 0.3;
    const c = car.group.position;
    // Assez loin pour que la voiture tienne dans la colonne (360 px) en tournant
    camera.position.set(c.x + Math.sin(homeAngle) * 12, c.y + 3.6, c.z + Math.cos(homeAngle) * 12);
    camera.lookAt(c.x, c.y + 0.2, c.z);
    camera.fov = 30;
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    // Écran large : voiture au centre de la colonne de droite (360 px), en haut
    const shift = w > 900 ? w / 2 - (w - 24 - 180) : 0;
    camera.setViewOffset(w, h, shift, h * 0.3, w, h);
    camera.updateProjectionMatrix();
    stage.follow(c);
  }

  // --- Boucle : physique à pas fixe, rendu à la fréquence de l'écran ---
  let last = performance.now();
  let acc = 0;
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    // En pause, aucun pas de physique : le chrono, le fantôme et l'enregistrement s'arrêtent
    acc = paused ? 0 : acc + dt;
    while (acc >= STEP) {
      // Quantifiée dès maintenant : la voiture roule avec exactement ce que le fantôme
      // et le serveur rejoueront.
      const command = quantizeInput(input.read());
      // Même fonction que le serveur : un pas chronométré est enregistré, et le fantôme
      // avance en même temps. Avant le départ, la physique reste figée.
      if (stepRun(physics, timer, command)) {
        recorder.record(command);
        director?.step();
        skids.record(physics, command);
      }
      lastCommand = command;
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
        // Écart final, mêmes couleurs qu'aux checkpoints (avant de mettre à jour le record)
        split = compare(time, best?.timeMs, lastRun?.timeMs);
        splitUntil = now + 4000;
        lastRun = { timeMs: time, splits: run.splits, physics: rules };
        saveLast(TRACK_SLUG, lastRun);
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

    // Écart au passage de chaque checkpoint, affiché quelques secondes.
    if (run.splits.length > shownSplits) {
      shownSplits = run.splits.length;
      const i = shownSplits - 1;
      const found = compare(run.splits[i], best?.splits[i], lastRun?.splits[i]);
      if (found) {
        split = found;
        splitUntil = now + 2500;
      }
    }
    car.update();
    skids.update();
    effects.update(physics, paused ? 0 : dt, run.phase === "running");
    hitboxView.update();
    audio.update(physics.telemetry(), lastCommand, dt);
    director?.update(run.phase === "ready");
    trackView.setCheckpointsPassed(run.checkpointsPassed);
    trackView.update(dt);
    if (home.isOpen) homeCamera(dt);
    else updateCamera(dt);
    renderer.render(scene, camera);
    // Vitesse sur l'aileron : seulement vue de derrière (pas en vue capot)
    const showRear = run.phase === "running" && cameraMode.id !== "hood";
    hud.setRearSpeed(showRear ? rearSpeedPosition() : null, physics.telemetry().speedKmh);

    const tel = physics.telemetry();
    const ghost = director?.current ?? null;
    hud.update({
      phase: run.phase,
      timeMs: run.phase === "finished" ? run.lastRunMs : run.timeMs,
      checkpointsPassed: run.checkpointsPassed,
      checkpointCount: run.checkpointCount,
      speedKmh: tel.speedKmh,
      gear: tel.gear,
      boost: tel.boost > 0,
      driftDeg: tel.drifting ? tel.slipDeg : null,
      recordMs: best?.timeMs ?? null,
      ghost: ghost ? { description: ghost.description, timeMs: ghost.timeMs } : null,
      ghostHidden: director ? !director.visible : false,
      delta: split && now < splitUntil ? split : null,
      result: result || null,
      online: onlineMessage || null,
      tuned: Object.keys(changedTuning()).length > 0,
      pilot: session?.username ?? null,
      server: apiOnline === null ? "…" : apiOnline ? "en ligne" : "hors ligne",
    });
    requestAnimationFrame(frame);
  }
  /** Point juste au-dessus de l'aileron arrière, projeté à l'écran. */
  const rearPoint = new THREE.Vector3();
  function rearSpeedPosition() {
    rearPoint.copy(REAR_SPEED_ANCHOR).applyMatrix4(car.group.matrixWorld);
    const distance = rearPoint.distanceTo(camera.position);
    rearPoint.project(camera);
    if (rearPoint.z > 1) return null; // derrière la caméra
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((rearPoint.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - rearPoint.y) / 2) * rect.height,
      scale: Math.min(1.3, Math.max(0.6, 7 / distance)),
    };
  }

  camera.position.set(track.spawn.x, 4, track.spawn.z - 10);
  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
  hud.fail(`Erreur : ${err instanceof Error ? err.message : String(err)}`);
});
