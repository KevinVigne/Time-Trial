import "./options-menu.css";

/**
 * Menu d'options : il s'ouvre avec l'engrenage (en bas à droite) ou Échap, et met le jeu en
 * pause. La pause ne fausse pas le classement : le chrono compte des pas de physique, et
 * aucun pas n'est joué tant que le menu est ouvert.
 */

export interface OptionsMenuActions {
  restart(): void;
  choosePseudo(): void;
  tuning: { open(): void; close(): void; readonly isOpen: boolean };
  sound: { enabled: boolean; volume: number; setEnabled(on: boolean): void; setVolume(v: number): void };
  ghost: { visible: () => boolean; setVisible(on: boolean): void };
  skids: { visible: () => boolean; setVisible(on: boolean): void };
  /** Appelé à chaque ouverture ou fermeture (pause du jeu et du son). */
  onOpenChange(open: boolean): void;
}

const GEAR_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
  <path fill="currentColor" fill-rule="evenodd" d="M10.3 2h3.4l.5 2.6a7.7 7.7 0 0 1 1.9 1.1l2.5-.9 1.7 3-2 1.7a7.9 7.9 0 0 1 0 2.2l2 1.7-1.7 3-2.5-.9a7.7 7.7 0 0 1-1.9 1.1l-.5 2.6h-3.4l-.5-2.6a7.7 7.7 0 0 1-1.9-1.1l-2.5.9-1.7-3 2-1.7a7.9 7.9 0 0 1 0-2.2l-2-1.7 1.7-3 2.5.9a7.7 7.7 0 0 1 1.9-1.1zM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z"/>
</svg>`;

const CONTROLS: [string, string][] = [
  ["Accélérer", "↑ · Z · W"],
  ["Freiner, reculer", "↓ · S · Espace"],
  ["Tourner", "← → · Q D · A D"],
  ["Drifter (au-dessus de 185 km/h)", "braquer + taper le frein"],
  ["Doser l'angle du drift", "braquer · contre-braquer"],
  ["Recommencer", "R"],
  ["Choisir le fantôme (sur la ligne)", "0 à 9"],
  ["Afficher le fantôme", "G"],
  ["Réglages de conduite", "T"],
  ["Pseudo", "P"],
  ["Options, pause", "Échap"],
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", parent?: HTMLElement) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

/** Interrupteur accessible (case à cocher stylée) avec son libellé. */
function toggle(parent: HTMLElement, label: string, checked: boolean, onChange: (on: boolean) => void) {
  const row = el("label", "om-row om-toggle", parent);
  el("span", "", row).textContent = label;
  const input = el("input", "", row);
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  return input;
}

export class OptionsMenu {
  private overlay: HTMLDivElement;
  private ghostSwitch: HTMLInputElement;
  private skidSwitch: HTMLInputElement;
  private soundSwitch: HTMLInputElement;
  private volume: HTMLInputElement;
  private openState = false;

  constructor(private actions: OptionsMenuActions) {
    // Engrenage, en bas à droite
    const gear = el("button", "panel om-gear", document.body);
    gear.type = "button";
    gear.title = "Options (Échap)";
    gear.setAttribute("aria-label", "Options");
    gear.innerHTML = GEAR_ICON; // icône fixe
    gear.addEventListener("mousedown", (e) => e.preventDefault()); // pas de focus : Espace freine
    gear.addEventListener("click", () => this.toggle());

    this.overlay = el("div", "om-overlay", document.body);
    this.overlay.hidden = true;
    this.overlay.addEventListener("pointerdown", (e) => {
      if (e.target === this.overlay) this.close(); // clic hors du panneau
    });
    const dialog = el("div", "panel om-dialog", this.overlay);
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "om-title");

    const head = el("div", "om-head", dialog);
    const title = el("h2", "display", head);
    title.id = "om-title";
    title.textContent = "Pause";
    el("span", "om-hint", head).textContent = "Le chrono est arrêté";

    const main = el("div", "om-actions", dialog);
    const action = (label: string, key: string, run: () => void, primary = false) => {
      const b = el("button", primary ? "om-button primary" : "om-button", main);
      b.type = "button";
      el("span", "", b).textContent = label;
      el("kbd", "", b).textContent = key;
      b.addEventListener("click", run);
      return b;
    };
    action("Reprendre", "Échap", () => this.close(), true);
    action("Recommencer le tour", "R", () => {
      this.close();
      actions.restart();
    });
    action("Réglages de conduite", "T", () => {
      this.close();
      actions.tuning.open();
    });
    action("Changer de pseudo", "P", () => {
      this.close();
      actions.choosePseudo();
    });

    const sound = el("section", "om-section", dialog);
    el("h3", "", sound).textContent = "Son";
    this.soundSwitch = toggle(sound, "Son du jeu", actions.sound.enabled, (on) => {
      actions.sound.setEnabled(on);
      this.volume.disabled = !on;
    });
    const volRow = el("label", "om-row om-range", sound);
    el("span", "", volRow).textContent = "Volume";
    this.volume = el("input", "", volRow);
    this.volume.type = "range";
    this.volume.min = "0";
    this.volume.max = "100";
    this.volume.step = "5";
    this.volume.value = String(Math.round(actions.sound.volume * 100));
    this.volume.disabled = !actions.sound.enabled;
    const volOut = el("output", "", volRow);
    volOut.textContent = `${this.volume.value} %`;
    this.volume.addEventListener("input", () => {
      volOut.textContent = `${this.volume.value} %`;
      actions.sound.setVolume(Number(this.volume.value) / 100);
    });

    const display = el("section", "om-section", dialog);
    el("h3", "", display).textContent = "Affichage";
    this.ghostSwitch = toggle(display, "Fantôme", actions.ghost.visible(), (on) => actions.ghost.setVisible(on));
    this.skidSwitch = toggle(display, "Traces de pneus", actions.skids.visible(), (on) => actions.skids.setVisible(on));

    const controls = el("section", "om-section", dialog);
    el("h3", "", controls).textContent = "Commandes";
    const list = el("dl", "om-controls", controls);
    for (const [what, keys] of CONTROLS) {
      el("dt", "", list).textContent = what;
      el("dd", "", list).textContent = keys;
    }

    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.repeat) return;
      // Échap ferme d'abord le panneau de réglages s'il est ouvert
      if (!this.openState && actions.tuning.isOpen) {
        actions.tuning.close();
        return;
      }
      e.preventDefault();
      this.toggle();
    });
  }

  get isOpen() {
    return this.openState;
  }

  toggle() {
    if (this.openState) this.close();
    else this.open();
  }

  open() {
    if (this.openState) return;
    this.openState = true;
    // Les interrupteurs suivent ce qui a pu changer au clavier (G…)
    this.ghostSwitch.checked = this.actions.ghost.visible();
    this.skidSwitch.checked = this.actions.skids.visible();
    this.soundSwitch.checked = this.actions.sound.enabled;
    this.overlay.hidden = false;
    this.overlay.querySelector<HTMLButtonElement>(".om-button.primary")?.focus();
    this.actions.onOpenChange(true);
  }

  close() {
    if (!this.openState) return;
    this.openState = false;
    this.overlay.hidden = true;
    // Rend le focus au jeu : Espace ne doit pas recliquer un bouton du menu
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.actions.onOpenChange(false);
  }
}
