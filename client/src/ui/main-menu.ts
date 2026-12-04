import "./main-menu.css";
import { formatTime } from "@time-trial/shared/timing";
import type { Track } from "@time-trial/shared/track";
import { buildCarPicker, type CarActions } from "./car-picker";

/**
 * Menu d'accueil, affiché à l'arrivée sur le site :
 *  - au centre, le choix des cartes (plan vu du dessus coloré par l'altitude, longueur,
 *    dénivelé, records), et sous elles le classement en ligne (top 10) de la carte choisie ;
 *  - à droite, le style du véhicule, avec la voiture qui tourne au-dessus ;
 *  - en bas à droite, l'engrenage des options (bouton commun à tout le jeu).
 * Le jeu est en pause tant que le menu est ouvert.
 */

export interface MenuTrack {
  slug: string;
  name: string;
  description: string;
  track: Track;
  /** Ton record local sur ce circuit (règles actuelles), ou null. */
  bestMs: number | null;
}

export interface BoardEntry {
  username: string;
  timeMs: number;
}

export interface MainMenuActions {
  tracks: MenuTrack[];
  /** Circuit chargé en ce moment (le jouer ne recharge pas la page). */
  current: string;
  play(slug: string): void;
  car: CarActions;
  /** Top 10 en ligne d'un circuit (null si le serveur est injoignable). */
  onlineBoard(slug: string): Promise<BoardEntry[] | null>;
  /** Pseudo du joueur connecté, pour surligner sa ligne du classement. */
  username(): string | null;
  onOpenChange(open: boolean): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  parent?: HTMLElement,
) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

const SVG = "http://www.w3.org/2000/svg";
const LOW = [47, 211, 196]; // turquoise : en bas
const HIGH = [255, 201, 60]; // doré : en haut

/** Plan du circuit vu du dessus, coloré du turquoise (bas) au doré (haut). */
function trackMap(track: Track): SVGSVGElement {
  const pts = track.samples;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const pad = 16;
  const svg = document.createElementNS(SVG, "svg");
  // Vu du ciel : x vers la droite, z vers le bas de l'image (repère du jeu, sans miroir)
  svg.setAttribute(
    "viewBox",
    `${minX - pad} ${minZ - pad} ${maxX - minX + 2 * pad} ${maxZ - minZ + 2 * pad}`,
  );
  svg.setAttribute("aria-hidden", "true");
  const width = Math.max(maxX - minX, maxZ - minZ) / 26;
  const range = maxY - minY;
  const line = (
    d: string,
    stroke: string,
    w: number,
    cap: "round" | "butt" = "round",
  ) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("stroke", stroke);
    path.setAttribute("stroke-width", String(w));
    path.setAttribute("stroke-linecap", cap);
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("fill", "none");
    svg.appendChild(path);
  };
  const xy = (p: { x: number; z: number }) =>
    `${p.x.toFixed(1)} ${p.z.toFixed(1)}`;
  const colorAt = (y: number) => {
    const t = range > 0.5 ? (y - minY) / range : 0;
    return `rgb(${LOW.map((v, k) => Math.round(v + (HIGH[k] - v) * t)).join(",")})`;
  };
  // Liseré sombre sous tout le tracé, d'un seul trait
  line(`M${pts.map(xy).join("L")}`, "#0f1726", width * 1.8);
  // Tronçons colorés par l'altitude, du plus bas au plus haut : un pont passe par-dessus
  // la route qu'il enjambe, avec son propre liseré
  if (range <= 0.5) {
    line(`M${pts.map(xy).join("L")}`, colorAt(minY), width); // circuit plat : un seul trait
    return finish(svg);
  }
  const step = 8;
  const segs: { d: string; y: number }[] = [];
  for (let i = 0; i < pts.length - 1; i += step) {
    const run = pts.slice(i, Math.min(i + step + 1, pts.length));
    segs.push({
      d: `M${run.map(xy).join("L")}`,
      y: run.reduce((a, p) => a + p.y, 0) / run.length,
    });
  }
  segs.sort((a, b) => a.y - b.y);
  // Bouts droits : des bouts arrondis déborderaient sur le tronçon voisin (effet de perles)
  for (const s of segs) {
    if (range > 0.5 && s.y - minY > 4)
      line(s.d, "#0f1726", width * 1.8, "butt"); // tronçon surélevé
    line(s.d, colorAt(s.y), width, "butt");
  }
  return finish(svg);

  /** Point blanc du départ, par-dessus le tracé. */
  function finish(svg: SVGSVGElement) {
    const start = document.createElementNS(SVG, "circle");
    start.setAttribute("cx", String(track.finishLine.x));
    start.setAttribute("cy", String(track.finishLine.z));
    start.setAttribute("r", String(width * 1.6));
    start.setAttribute("fill", "#f5f1e8");
    start.setAttribute("stroke", "#0f1726");
    start.setAttribute("stroke-width", String(width * 0.6));
    svg.appendChild(start);
    return svg;
  }
}

export class MainMenu {
  private root: HTMLDivElement;
  private refreshCar: () => void;
  private openState = false;

  constructor(private actions: MainMenuActions) {
    this.root = el("div", "mm", document.body);
    this.root.hidden = true;

    const head = el("header", "mm-head", this.root);
    el("h1", "display", head).textContent = "Time Trial";
    el("p", "", head).textContent =
      "Contre-la-montre en ligne : bats ton record, puis celui des autres.";

    // --- Centre : choix des cartes ---
    const center = el("main", "mm-center", this.root);
    el("h2", "mm-title", center).textContent = "Choisis ta carte";
    const list = el("div", "mm-cards", center);
    for (const info of actions.tracks) {
      const card = el("button", "panel mm-card", list);
      card.type = "button";
      card.classList.toggle("current", info.slug === actions.current);
      const map = el("div", "mm-map", card);
      map.appendChild(trackMap(info.track));
      const body = el("div", "mm-card-body", card);
      el("strong", "display mm-name", body).textContent = info.name;
      el("span", "mm-desc", body).textContent = info.description;
      const heights = info.track.samples.map((p) => p.y);
      const climb = Math.max(...heights) - Math.min(...heights);
      const stats = el("div", "mm-stats", body);
      for (const text of [
        `${(info.track.length / 1000).toFixed(2).replace(".", ",")} km`,
        climb > 1 ? `${Math.round(climb)} m de dénivelé` : "plat",
        `${info.track.checkpoints.length} checkpoints`,
      ]) {
        el("span", "", stats).textContent = text;
      }
      const records = el("div", "mm-records", body);
      const mine = el("span", "", records);
      mine.textContent = `Ton record : ${info.bestMs != null ? formatTime(info.bestMs) : "aucun"}`;
      const online = el("span", "", records);
      online.textContent = "Record en ligne : …";
      void this.board(info.slug).then((b) => {
        const r = b?.[0];
        online.textContent = b === null
          ? "Record en ligne : hors ligne"
          : r
            ? `Record en ligne : ${formatTime(r.timeMs)} (${r.username})`
            : "Record en ligne : aucun";
      });
      el("span", "mm-play", body).textContent = "Jouer";
      card.setAttribute("aria-label", `Jouer sur ${info.name}`);
      card.addEventListener("click", () => actions.play(info.slug));
    }

    // --- Classement en ligne, carte par carte ---
    const lb = el("section", "panel mm-board", center);
    const lbHead = el("div", "mm-board-head", lb);
    el("h2", "mm-title", lbHead).textContent = "Classement";
    const tabs = el("div", "mm-board-tabs", lbHead);
    tabs.setAttribute("role", "tablist");
    this.boardList = el("ol", "mm-board-list", lb);
    for (const info of actions.tracks) {
      const tab = el("button", "mm-board-tab", tabs);
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.textContent = info.name;
      tab.addEventListener("click", () => this.showBoard(info.slug));
      this.boardTabs.set(info.slug, tab);
    }
    this.boardSlug = actions.current;

    // --- Droite : style du véhicule (la voiture tourne dans l'espace au-dessus) ---
    const side = el("aside", "mm-side", this.root);
    el("div", "mm-car-space", side);
    const panel = el("div", "panel mm-car", side);
    el("h2", "mm-title", panel).textContent = "Ton véhicule";
    this.refreshCar = buildCarPicker(panel, actions.car);
  }

  private boardCache = new Map<string, Promise<BoardEntry[] | null>>();
  private boardTabs = new Map<string, HTMLButtonElement>();
  private boardList: HTMLOListElement;
  private boardSlug: string;

  private board(slug: string) {
    let p = this.boardCache.get(slug);
    if (!p) {
      p = this.actions.onlineBoard(slug);
      this.boardCache.set(slug, p);
    }
    return p;
  }

  private showBoard(slug: string) {
    this.boardSlug = slug;
    for (const [s, tab] of this.boardTabs) tab.setAttribute("aria-selected", String(s === slug));
    const list = this.boardList;
    list.replaceChildren();
    const note = (text: string) => (el("li", "mm-board-note", list).textContent = text);
    note("Chargement…");
    void this.board(slug).then((entries) => {
      if (this.boardSlug !== slug) return;
      list.replaceChildren();
      if (entries === null) return void note("Serveur injoignable : classement indisponible.");
      if (entries.length === 0) return void note("Aucun temps pour l'instant : sois le premier !");
      const me = this.actions.username();
      const best = entries[0].timeMs;
      entries.forEach((e, i) => {
        const li = el("li", "mm-board-row", list);
        li.classList.toggle("me", e.username === me);
        el("span", "mm-board-rank", li).textContent = String(i + 1);
        el("span", "mm-board-name", li).textContent = e.username;
        el("span", "mm-board-time", li).textContent = formatTime(e.timeMs);
        el("span", "mm-board-gap", li).textContent = i === 0 ? "" : `+${((e.timeMs - best) / 1000).toFixed(3)}`;
      });
    });
  }

  get isOpen() {
    return this.openState;
  }

  open() {
    if (this.openState) return;
    this.openState = true;
    this.refreshCar();
    // Classement relu à chaque ouverture (un nouveau record a pu tomber)
    this.boardCache.clear();
    this.showBoard(this.boardSlug);
    this.root.hidden = false;
    document.body.classList.add("at-home");
    this.actions.onOpenChange(true);
  }

  close() {
    if (!this.openState) return;
    this.openState = false;
    this.root.hidden = true;
    document.body.classList.remove("at-home");
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    this.actions.onOpenChange(false);
  }
}
