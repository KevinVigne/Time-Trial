/**
 * Voiture fantôme : rejoue les commandes d'un tour enregistré.
 *
 * Elle tourne dans son **propre** monde physique, identique à celui du joueur mais
 * séparé : les deux voitures ne se gênent pas, et les obstacles renversés par l'une
 * ne changent pas la trajectoire de l'autre. Comme la physique avance par pas fixes
 * et repart du même état, rejouer les mêmes commandes redonne le même tour.
 */
import { createPhysics, type Physics } from "@time-trial/shared/physics";
import { ReplayPlayer, type Replay } from "@time-trial/shared/replay";
import type { Track } from "@time-trial/shared/track";
import { CarView } from "./car-view";

export class Ghost {
  readonly view: CarView;
  private replayPlayer: ReplayPlayer | null = null;

  private constructor(private physics: Physics) {
    this.view = new CarView(physics, { ghost: true });
  }

  /** Construit le fantôme : second monde physique et voiture translucide. */
  static async create(track: Track): Promise<Ghost> {
    const ghost = new Ghost(await createPhysics(track));
    await ghost.view.loadModel();
    return ghost;
  }

  /** Change le tour rejoué ; null retire le fantôme de la piste. */
  setReplay(replay: Replay | null) {
    this.replayPlayer = replay ? new ReplayPlayer(replay) : null;
    this.restart();
  }

  /** Replace le fantôme sur la ligne, prêt à rejouer depuis le début. */
  restart() {
    this.physics.reset();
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
    this.physics.step(this.replayPlayer.next());
  }

  update() {
    if (this.replayPlayer) this.view.update();
  }
}
