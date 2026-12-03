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
  /** Écart au passage du dernier checkpoint, tant qu'il est affiché. */
  delta: { ms: number; against: string } | null;
  /** Résultat du tour (« Record battu ! −0.312 »), à l'arrivée. */
  result: string | null;
  /** Retour du serveur sur le tour (« Classement : 3e / 12 »). */
  online: string | null;
  tuned: boolean;
  pilot: string | null;
  server: "…" | "en ligne" | "hors ligne";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", parent?: HTMLElement) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

export class Hud {
  private time: HTMLElement;
  private pips: HTMLElement;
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
  private last = new Map<HTMLElement, string>();

  constructor(private root: HTMLElement) {
    root.className = "hud";
    root.replaceChildren();

    const top = el("div", "hud-top", root);
    const chrono = el("div", "panel hud-chrono", top);
    this.time = el("span", "display hud-time", chrono);
    this.pips = el("div", "hud-pips", chrono);
    this.delta = el("span", "pill hud-delta", top);
    this.result = el("div", "panel hud-result", top);
    this.resultTitle = el("div", "display hud-result-title", this.result);
    this.resultOnline = el("div", "hud-result-online", this.result);
    el("div", "hud-result-hint", this.result).textContent = "R pour rejouer";
    this.message = el("span", "pill hud-message", top);

    const info = el("div", "panel hud-info", root);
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

    this.keys = el("div", "pill hud-keys", root);
    this.keys.textContent = "R recommencer · G fantôme · P pseudo · T réglages";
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

    // Une barre par checkpoint : franchi, prochain, à venir
    const pips = `${s.checkpointsPassed}/${s.checkpointCount}`;
    if (this.last.get(this.pips) !== pips) {
      this.last.set(this.pips, pips);
      this.pips.replaceChildren(
        ...Array.from({ length: s.checkpointCount }, (_, i) => {
          const state = i < s.checkpointsPassed ? "passed" : i === s.checkpointsPassed ? "next" : "";
          return el("span", `hud-pip ${state}`);
        }),
      );
      this.pips.setAttribute("aria-label", `Checkpoints : ${s.checkpointsPassed} sur ${s.checkpointCount}`);
    }

    this.show(this.delta, s.delta !== null);
    if (s.delta) {
      this.set(this.delta, `${formatDelta(s.delta.ms)} sur ${s.delta.against}`);
      this.delta.classList.toggle("ahead", s.delta.ms < 0);
      this.delta.classList.toggle("behind", s.delta.ms >= 0);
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

    // Sur la ligne, le menu des fantômes occupe le coin bas gauche.
    this.show(this.keys, s.phase !== "ready");
  }

  /** Bouton son en haut à gauche ; `onToggle` renvoie le nouvel état. */
  soundButton(on: boolean, onToggle: () => boolean) {
    const button = el("button", "panel hud-sound", this.root);
    button.type = "button";
    button.tabIndex = -1; // jamais le focus : Espace (frein) ne doit pas le recliquer
    const render = (state: boolean) => {
      button.textContent = state ? "🔊 Son" : "🔇 Son coupé";
      button.setAttribute("aria-pressed", String(!state));
      button.title = state ? "Couper le son" : "Activer le son";
      button.classList.toggle("off", !state);
    };
    render(on);
    button.addEventListener("mousedown", (e) => e.preventDefault()); // pas de focus au clic
    button.addEventListener("click", () => render(onToggle()));
  }

  /** Erreur fatale au démarrage : un seul message lisible. */
  fail(text: string) {
    this.root.className = "hud";
    const box = el("div", "panel hud-error");
    box.textContent = text;
    this.root.replaceChildren(box);
  }
}
