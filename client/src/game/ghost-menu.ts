/**
 * Menu de choix du fantôme, affiché tant que la voiture attend sur la ligne.
 * On choisit à la souris ou avec les touches 0 à 9 (rangée du haut ou pavé numérique).
 * Ce module ne fait que l'affichage : la logique est dans ghost-director.ts.
 */
import { formatTime } from "@time-trial/shared/timing";

export interface GhostOption {
  key: string;
  title: string;
  /** Précision sous le titre : pseudo, « sur cet appareil »… */
  detail: string;
  timeMs: number | null;
  available: boolean;
  /** Pourquoi l'option est indisponible. */
  note?: string;
}

const STYLE = `
  #ghost-menu { position: fixed; left: 16px; bottom: 16px; width: 330px; z-index: 5; }
  #ghost-menu header { display: flex; justify-content: space-between; align-items: baseline;
    padding: 10px 14px 8px; border-bottom: 1px solid var(--line); }
  #ghost-menu header strong { font: italic 700 22px/1 var(--font-display); }
  #ghost-menu header span { font-size: 12px; color: var(--text-2); }
  #ghost-menu ol { list-style: none; margin: 0; padding: 6px; }
  #ghost-menu button { display: grid; grid-template-columns: 24px 1fr auto; gap: 2px 10px; width: 100%;
    padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--text);
    font: 13px/1.4 var(--font-ui); text-align: left; cursor: pointer; }
  #ghost-menu button:hover:not(:disabled) { background: rgba(245, 241, 232, 0.06); }
  #ghost-menu button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  #ghost-menu button.selected { background: rgba(255, 201, 60, 0.14); }
  #ghost-menu button:disabled { cursor: default; opacity: .45; }
  #ghost-menu .digit { grid-row: span 2; align-self: center; text-align: center; border-radius: 5px;
    background: rgba(245, 241, 232, 0.12); font-weight: 600; font-size: 12px; line-height: 20px; }
  #ghost-menu button.selected .digit { background: var(--accent); color: var(--accent-ink); }
  #ghost-menu .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #ghost-menu .time { text-align: right; color: var(--accent); font-variant-numeric: tabular-nums; }
  #ghost-menu .detail { grid-column: 2 / -1; font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #ghost-menu .status { padding: 0 14px 10px; font-size: 12px; color: var(--accent); }
  #ghost-menu .status:empty { display: none; }
`;

export class GhostMenu {
  private root: HTMLDivElement;
  private list: HTMLOListElement;
  private status: HTMLDivElement;
  private options: GhostOption[] = [];

  constructor(private onSelect: (key: string) => void) {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.appendChild(style);

    this.root = document.createElement("div");
    this.root.id = "ghost-menu";
    this.root.className = "panel";
    this.root.innerHTML = `<header><strong>Fantôme</strong><span>clic ou touches 0–9</span></header><ol></ol><div class="status"></div>`;
    this.list = this.root.querySelector("ol")!;
    this.status = this.root.querySelector(".status")!;
    document.body.appendChild(this.root);
  }

  render(options: GhostOption[], selectedKey: string, status = "") {
    this.options = options;
    this.list.replaceChildren(
      ...options.map((o, i) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.disabled = !o.available;
        button.classList.toggle("selected", o.key === selectedKey);
        button.dataset.key = o.key;
        const digit = document.createElement("span");
        digit.className = "digit";
        digit.textContent = String(i);
        const title = document.createElement("span");
        title.className = "title";
        title.textContent = o.title;
        const time = document.createElement("span");
        time.className = "time";
        time.textContent = o.timeMs == null ? "" : formatTime(o.timeMs);
        const detail = document.createElement("span");
        detail.className = "detail";
        detail.textContent = o.available ? o.detail : (o.note ?? o.detail);
        button.append(digit, title, time, detail);
        button.addEventListener("click", () => {
          // Rend la main au jeu : Espace sur un bouton actif le recliquerait et freinerait.
          button.blur();
          this.onSelect(o.key);
        });
        li.appendChild(button);
        return li;
      }),
    );
    this.status.textContent = status;
  }

  /** Choix par touche : 0 pour la première ligne, 1 pour la deuxième… */
  selectDigit(digit: number) {
    const option = this.options[digit];
    if (option?.available && !this.root.hidden) this.onSelect(option.key);
  }

  setVisible(visible: boolean) {
    if (this.root.hidden === !visible) return;
    this.root.hidden = !visible;
  }
}
