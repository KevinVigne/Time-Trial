/**
 * Voiture fantôme : rejoue les commandes d'un tour enregistré.
 *
 * Elle tourne dans son **propre** monde physique, identique à celui du joueur mais
 * séparé : les deux voitures ne se gênent pas, et les obstacles renversés par l'une
 * ne changent pas la trajectoire de l'autre. Comme la physique avance par pas fixes
 * et repart du même état, rejouer les mêmes commandes redonne le même tour.
 */
import * as THREE from "three";
import { createPhysics, type Physics } from "@time-trial/shared/physics";
import { ReplayPlayer, type Replay } from "@time-trial/shared/replay";
import { stepRun } from "@time-trial/shared/simulate";
import { RunTimer } from "@time-trial/shared/timing";
import type { Track } from "@time-trial/shared/track";
import { CarView } from "./car-view";

/** Étiquette de texte toujours tournée vers la caméra, au-dessus du fantôme. */
function makeLabel(): { sprite: THREE.Sprite; set(text: string): void } {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  sprite.scale.set(4, 0.75, 1);
  sprite.position.set(0, 1.55, 0); // juste au-dessus du toit : plus haut, à hauteur des yeux de la caméra, il semblerait posé au loin
  sprite.renderOrder = 2;
  let current = "";
  const draw = (text: string) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (text) {
      ctx.font = "600 44px Inter, system-ui, sans-serif"; // police de l'interface (DA)
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const w = Math.min(canvas.width - 8, ctx.measureText(text).width + 40);
      ctx.fillStyle = "rgba(15, 23, 38, 0.78)"; // encre de la DA
      ctx.beginPath();
      ctx.roundRect((canvas.width - w) / 2, 10, w, 76, 20);
      ctx.fill();
      ctx.fillStyle = "#f5f1e8";
      ctx.fillText(text, canvas.width / 2, 50, canvas.width - 48);
    }
    texture.needsUpdate = true;
    sprite.visible = text !== "";
  };
  // La police peut arriver après le premier dessin : on redessine une fois chargée.
  void document.fonts?.ready.then(() => draw(current));
  return {
    sprite,
    set(text: string) {
      current = text;
      draw(text);
    },
  };
}

export class Ghost {
  readonly view: CarView;
  private replayPlayer: ReplayPlayer | null = null;
  private label = makeLabel();
  /** Chrono propre au fantôme : il sait où est son dernier checkpoint (respawns rejoués). */
  private timer: RunTimer;

  private constructor(
    private physics: Physics,
    track: Track,
  ) {
    this.timer = new RunTimer(track);
    this.view = new CarView(physics, { ghost: true });
    this.view.group.add(this.label.sprite);
    this.label.set("");
  }

  /** Construit le fantôme : second monde physique et voiture translucide. */
  static async create(track: Track): Promise<Ghost> {
    const ghost = new Ghost(await createPhysics(track), track);
    await ghost.view.loadModel();
    return ghost;
  }

  /**
   * Change le tour rejoué ; null retire le fantôme de la piste.
   * `elapsedSteps` : pas déjà joués par le joueur dans le tour en cours. Le fantôme les
   * rattrape d'un coup, pour rester synchronisé même s'il arrive après le départ
   * (modèle encore en chargement, rejeu téléchargé depuis le serveur…).
   */
  setReplay(replay: Replay | null, label = "", elapsedSteps = 0) {
    this.replayPlayer = replay ? new ReplayPlayer(replay) : null;
    this.label.set(replay ? label : "");
    this.restart();
    for (let i = 0; i < elapsedSteps; i++) this.step();
    this.view.update();
  }

  /** Replace le fantôme sur la ligne, prêt à rejouer depuis le début. */
  restart() {
    this.physics.reset();
    this.timer.reset();
    this.replayPlayer?.reset();
    this.view.update();
  }

  /** true si un tour est chargé. */
  get hasReplay() {
    return this.replayPlayer !== null;
  }

  /** Temps du tour rejoué, en millisecondes. */
  get timeMs() {
    return this.replayPlayer?.timeMs ?? null;
  }

  /** Avance d'un pas, à appeler en même temps que la physique du joueur. */
  step() {
    if (!this.replayPlayer) return;
    // Comme le joueur et le serveur : même boucle, respawns compris
    stepRun(this.physics, this.timer, this.replayPlayer.next());
  }

  update() {
    if (this.replayPlayer) this.view.update();
  }
}
