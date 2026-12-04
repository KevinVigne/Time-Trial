/**
 * HUD en course (planche « Interface en course ») : le centre est pour la piste.
 *  - en haut au centre : chrono et jauge des checkpoints, écart au fantôme juste dessous,
 *    puis le résultat du tour ou le message du moment ;
 *  - en haut à droite : record, fantôme, pilote ;
 *  - en bas à droite : vitesse, boost, drift ;
 *  - en bas à gauche : rappel des touches (le menu des fantômes prend sa place sur la ligne).
 *
 * Le HUD est construit une fois ; `update` ne touche une valeur de la page que si elle change.
 */
import { formatDelta, formatTime } from "@time-trial/shared/timing";
import "./hud.css";

export interface HudState {
  phase: "ready" | "running" | "finished";
  timeMs: number | null;
  checkpointsPassed: number;
  checkpointCount: number;
  speedKmh: number;
  /** Rapport engagé (1 à 5). */
  gear: number;
  boost: boolean;
  /** Angle de glisse en degrés pendant un drift, sinon null. */
  driftDeg: number | null;
  recordMs: number | null;
  /** Fantôme en piste : « Pilote, record du circuit » et son temps. */
  ghost: { description: string; timeMs: number } | null;
  ghostHidden: boolean;
  /**
   * Écart au passage du dernier checkpoint (ou à l'arrivée), tant qu'il est affiché :
   * doré = en avance sur le record perso, bleu = en avance sur le dernier tour terminé
   * seulement, rouge = en retard.
   */
  delta: { ms: number; kind: SplitKind; against: string } | null;
  /** Résultat du tour (« Record battu ! −0.312 »), à l'arrivée. */
  result: string | null;
  /** Retour du serveur sur le tour (« Classement : 3e / 12 »). */
  online: string | null;
  tuned: boolean;
  pilot: string | null;
  server: "…" | "en ligne" | "hors ligne";
}

export type SplitKind = "record" | "last" | "behind";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", parent?: HTMLElement) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

export class Hud {
  private time: HTMLElement;
  private cp: HTMLElement;
  private info: HTMLElement;
  private rearSpeed: HTMLElement;
  private delta: HTMLElement;
  private result: HTMLElement;
  private resultTitle: HTMLElement;
  private resultOnline: HTMLElement;
  private message: HTMLElement;
  private record: HTMLElement;
  private ghost: HTMLElement;
  private pilot: HTMLElement;
  private speed: HTMLElement;
  private gear: HTMLElement;
  private boost: HTMLElement;
  private drift: HTMLElement;
  private keys: HTMLElement;
  private resultHint!: HTMLElement;
  private last = new Map<HTMLElement, string>();

  constructor(private root: HTMLElement) {
    root.className = "hud";
    root.replaceChildren();

    const top = el("div", "hud-top", root);
    const chrono = el("div", "panel hud-chrono", top);
    this.time = el("span", "display hud-time", chrono);
    this.cp = el("div", "hud-cp", chrono);
    this.delta = el("span", "pill hud-delta", top);
    this.result = el("div", "panel hud-result", top);
    this.resultTitle = el("div", "display hud-result-title", this.result);
    this.resultOnline = el("div", "hud-result-online", this.result);
    this.resultHint = el("div", "hud-result-hint", this.result);
    this.resultHint.textContent = "R pour rejouer";
    this.message = el("span", "pill hud-message", top);

    const info = el("div", "panel hud-info", root);
    this.info = info;
    const row = (label: string) => {
      const line = el("div", "", info);
      el("span", "hud-label", line).textContent = label;
      return el("strong", "", line);
    };
    this.record = row("Record");
    this.ghost = row("Fantôme");
    this.pilot = el("div", "hud-pilot", info);

    const speed = el("div", "panel hud-speed", root);
    this.boost = el("span", "badge solid", speed);
    this.boost.textContent = "BOOST";
    this.drift = el("span", "badge outline", speed);
    this.speed = el("span", "display hud-kmh", speed);
    el("span", "hud-unit", speed).textContent = "km/h";
    this.gear = el("span", "hud-gear", speed);

    // Vitesse sur l'arrière de la voiture, placée à l'écran par main.ts à chaque image
    this.rearSpeed = el("div", "display hud-rear-speed", root);
    this.rearSpeed.setAttribute("aria-hidden", "true"); // doublon de la vitesse en bas
    this.rearSpeed.hidden = true;

    this.keys = el("div", "pill hud-keys", root);
    this.keys.textContent = "Échap options";
  }

  /** Écrit un texte seulement s'il a changé : le HUD est mis à jour à chaque image. */
  private set(node: HTMLElement, text: string) {
    if (this.last.get(node) === text) return;
    this.last.set(node, text);
    node.textContent = text;
  }

  private show(node: HTMLElement, visible: boolean) {
    if (node.hidden === !visible) return;
    node.hidden = !visible;
  }

  update(s: HudState) {
    this.set(this.time, formatTime(s.timeMs));

    // Checkpoints franchis, en chiffres : « CP 1/3 »
    this.set(this.cp, `CP ${s.checkpointsPassed}/${s.checkpointCount}`);

    this.show(this.delta, s.delta !== null);
    if (s.delta) {
      this.set(this.delta, `${formatDelta(s.delta.ms)} ${s.delta.against}`);
      for (const kind of ["record", "last", "behind"] as const) this.delta.classList.toggle(kind, s.delta.kind === kind);
    }

    this.show(this.result, s.phase === "finished");
    if (s.phase === "finished") {
      this.set(this.resultTitle, s.result ?? "Tour bouclé");
      this.set(this.resultOnline, s.online ?? "");
      this.show(this.resultOnline, !!s.online);
    }

    const message =
      s.phase === "ready" ? "Accélère pour lancer le chrono" : s.tuned ? "Réglages modifiés : tours hors classement" : "";
    this.show(this.message, message !== "" && s.phase !== "finished");
    this.set(this.message, message);
    this.message.classList.toggle("warning", s.tuned && s.phase !== "ready");

    this.set(this.record, formatTime(s.recordMs));
    this.set(
      this.ghost,
      s.ghost ? (s.ghostHidden ? "masqué (G)" : `${s.ghost.description} · ${formatTime(s.ghost.timeMs)}`) : "aucun",
    );
    this.set(this.pilot, `${s.pilot ?? "invité"} · serveur ${s.server}`);

    this.set(this.speed, s.speedKmh.toFixed(0));
    this.set(this.gear, `R${s.gear}`);
    this.show(this.boost, s.boost);
    this.show(this.drift, s.driftDeg !== null);
    if (s.driftDeg !== null) this.set(this.drift, `DRIFT ${Math.abs(s.driftDeg).toFixed(0)}°`);

    // Pendant la course, l'écran reste dégagé : record, fantôme et rappel des touches
    // ne s'affichent qu'avant le départ et après l'arrivée. Sur la ligne, le menu des
    // fantômes occupe le coin bas gauche.
    this.show(this.info, s.phase !== "running");
    this.show(this.keys, s.phase === "finished");
  }

  /** Vitesse sur l'arrière de la voiture : position à l'écran (px), ou null pour la cacher. */
  setRearSpeed(pos: { x: number; y: number; scale: number } | null, kmh: number) {
    this.show(this.rearSpeed, pos !== null);
    if (!pos) return;
    this.set(this.rearSpeed, kmh.toFixed(0));
    this.rearSpeed.style.transform = `translate(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px) translate(-50%, -50%) scale(${pos.scale.toFixed(3)})`;
  }

  /** Rappel des touches en bas à gauche (il suit les touches choisies par le joueur). */
  setKeysHint(text: string, restartKey: string) {
    this.set(this.keys, text);
    this.set(this.resultHint, `${restartKey} pour rejouer`);
  }

  /** Erreur fatale au démarrage : un seul message lisible. */
  fail(text: string) {
    this.root.className = "hud";
    const box = el("div", "panel hud-error");
    box.textContent = text;
    this.root.replaceChildren(box);
  }
}
