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
  #ghost-menu { position: fixed; left: 12px; bottom: 12px; width: 330px; z-index: 5;
    color: #e8ecf5; background: rgba(11,15,26,.82); border-radius: 10px;
    font: 12px/1.4 ui-monospace, Menlo, Consolas, monospace; }
  #ghost-menu[hidden] { display: none; }
  #ghost-menu header { display: flex; justify-content: space-between; align-items: baseline;
    padding: 9px 12px 6px; border-bottom: 1px solid #2a3350; }
  #ghost-menu header strong { font-size: 13px; }
  #ghost-menu header span { opacity: .55; }
  #ghost-menu ol { list-style: none; margin: 0; padding: 4px 6px 6px; }
  #ghost-menu button { display: grid; grid-template-columns: 22px 1fr auto; gap: 2px 8px; width: 100%;
    padding: 5px 6px; border: 0; border-radius: 6px; background: transparent; color: inherit;
    font: inherit; text-align: left; cursor: pointer; }
  #ghost-menu button:hover:not(:disabled) { background: #1c2540; }
  #ghost-menu button.selected { background: #17395c; box-shadow: inset 0 0 0 1px #3aa0ff; }
  #ghost-menu button:disabled { cursor: default; opacity: .45; }
  #ghost-menu .digit { grid-row: span 2; align-self: center; text-align: center; border-radius: 4px;
    background: #2a3350; font-weight: 600; }
  #ghost-menu .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #ghost-menu .time { text-align: right; color: #8fd7ff; }
  #ghost-menu .detail { grid-column: 2 / -1; opacity: .6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #ghost-menu .status { padding: 0 12px 9px; color: #ffd166; }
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
