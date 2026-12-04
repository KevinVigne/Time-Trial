import "./options-menu.css";
import { ACTIONS, RESERVED, SLOTS, keyName, type Action, type KeyBindings } from "../game/keybindings";
import type { CarModel } from "../game/car-models";
import { FINISHES, PRESETS, SKIN_ZONES, sameSkin, type Skin } from "../game/skin";

/**
 * Menu d'options : il s'ouvre avec l'engrenage (en bas à droite) ou Échap, et met le jeu en
 * pause. La pause ne fausse pas le classement : le chrono compte des pas de physique, et
 * aucun pas n'est joué tant que le menu est ouvert.
 *
 * Trois onglets : « Jeu » (actions, son, affichage, administration), « Voiture » (modèle
 * et skin, appliqués en direct) et « Touches » (modification des touches).
 */

export interface OptionsMenuActions {
  restart(): void;
  choosePseudo(): void;
  tuning: { open(): void; close(): void; readonly isOpen: boolean };
  sound: { readonly enabled: boolean; readonly volume: number; setEnabled(on: boolean): void; setVolume(v: number): void };
  ghost: { visible: () => boolean; setVisible(on: boolean): void };
  skids: { visible: () => boolean; setVisible(on: boolean): void };
  hitbox: { visible: () => boolean; setVisible(on: boolean): void };
  car: {
    models: readonly CarModel[];
    model(): CarModel;
    setModel(model: CarModel): void;
    skin(): Skin;
    setSkin(skin: Skin): void;
  };
  bindings: KeyBindings;
  /** Pendant la saisie d'une touche, le jeu doit ignorer le clavier. */
  onCapture(capturing: boolean): void;
  /** Appelé à chaque ouverture ou fermeture (pause du jeu et du son). */
  onOpenChange(open: boolean): void;
}

const GEAR_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
  <path fill="currentColor" fill-rule="evenodd" d="M10.3 2h3.4l.5 2.6a7.7 7.7 0 0 1 1.9 1.1l2.5-.9 1.7 3-2 1.7a7.9 7.9 0 0 1 0 2.2l2 1.7-1.7 3-2.5-.9a7.7 7.7 0 0 1-1.9 1.1l-.5 2.6h-3.4l-.5-2.6a7.7 7.7 0 0 1-1.9-1.1l-2.5.9-1.7-3 2-1.7a7.9 7.9 0 0 1 0-2.2l-2-1.7 1.7-3 2.5.9a7.7 7.7 0 0 1 1.9-1.1zM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z"/>
</svg>`;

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

const actionLabel = (a: Action) => ACTIONS.find((x) => x.id === a)!.label;

export class OptionsMenu {
  private overlay: HTMLDivElement;
  private ghostSwitch: HTMLInputElement;
  private skidSwitch: HTMLInputElement;
  private soundSwitch: HTMLInputElement;
  private hitboxSwitch: HTMLInputElement;
  private volume: HTMLInputElement;
  private adminSection: HTMLElement;
  private keyList: HTMLElement;
  private notice: HTMLElement;
  private tabs: { button: HTMLButtonElement; panel: HTMLElement }[] = [];
  /** Met à jour les contrôles de l'onglet Voiture (après un clic sur une livrée…). */
  private refreshCar: () => void = () => {};
  private openState = false;
  private admin = false;
  /** Saisie d'une nouvelle touche en cours : action et emplacement. */
  private capture: { action: Action; slot: number } | null = null;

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

    const tabBar = el("div", "om-tabs", dialog);
    tabBar.setAttribute("role", "tablist");
    const gamePanel = el("div", "om-panel", dialog);
    const carPanel = el("div", "om-panel", dialog);
    const keysPanel = el("div", "om-panel", dialog);
    for (const [label, panel] of [
      ["Jeu", gamePanel],
      ["Voiture", carPanel],
      ["Touches", keysPanel],
    ] as const) {
      const index = this.tabs.length;
      const button = el("button", "om-tab", tabBar);
      button.type = "button";
      button.setAttribute("role", "tab");
      button.textContent = label;
      button.addEventListener("click", () => this.showTab(index));
      panel.setAttribute("role", "tabpanel");
      this.tabs.push({ button, panel });
    }

    // --- Onglet Jeu ---
    const main = el("div", "om-actions", gamePanel);
    const action = (label: string, run: () => void, primary = false, key = "") => {
      const b = el("button", primary ? "om-button primary" : "om-button", main);
      b.type = "button";
      el("span", "", b).textContent = label;
      el("kbd", "", b).textContent = key;
      b.addEventListener("click", run);
      return b;
    };
    action("Reprendre", () => this.close(), true, "Échap");
    action("Recommencer le tour", () => {
      this.close();
      actions.restart();
    });
    action("Changer de pseudo", () => {
      this.close();
      actions.choosePseudo();
    });

    const sound = el("section", "om-section", gamePanel);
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

    const display = el("section", "om-section", gamePanel);
    el("h3", "", display).textContent = "Affichage";
    this.ghostSwitch = toggle(display, "Fantôme", actions.ghost.visible(), (on) => actions.ghost.setVisible(on));
    this.skidSwitch = toggle(display, "Traces de pneus", actions.skids.visible(), (on) => actions.skids.setVisible(on));

    // Réservé à l'administrateur (rôle donné côté serveur)
    this.adminSection = el("section", "om-section", gamePanel);
    this.adminSection.hidden = true;
    el("h3", "", this.adminSection).textContent = "Administration";
    const tuningRow = el("div", "om-actions", this.adminSection);
    const tuningButton = el("button", "om-button", tuningRow);
    tuningButton.type = "button";
    el("span", "", tuningButton).textContent = "Réglages de conduite";
    tuningButton.addEventListener("click", () => {
      this.close();
      actions.tuning.open();
    });
    this.hitboxSwitch = toggle(this.adminSection, "Afficher la hitbox", actions.hitbox.visible(), (on) =>
      actions.hitbox.setVisible(on),
    );

    this.buildCarPanel(carPanel);

    // --- Onglet Touches ---
    el("p", "om-note", keysPanel).textContent =
      "Clique sur une case puis appuie sur la touche voulue. Suppr retire la touche, Échap annule. Échap (menu) et 0 à 9 (choix du fantôme) ne se modifient pas.";
    this.keyList = el("div", "om-keys", keysPanel);
    this.notice = el("p", "om-notice", keysPanel);
    this.notice.setAttribute("role", "status");
    const resetRow = el("div", "om-actions", keysPanel);
    const resetKeys = el("button", "om-button", resetRow);
    resetKeys.type = "button";
    el("span", "", resetKeys).textContent = "Touches par défaut";
    resetKeys.addEventListener("click", () => {
      this.stopCapture();
      actions.bindings.reset();
      this.notice.textContent = "Touches par défaut rétablies.";
    });
    el("p", "om-note", keysPanel).textContent =
      "Drift : au-dessus de 185 km/h, braquer puis taper le frein. Braquer met la voiture plus en travers, contre-braquer la redresse.";
    actions.bindings.onChange(() => this.renderKeys());
    this.renderKeys();
    this.showTab(0);

    // Saisie d'une touche : écoute en capture, avant le jeu et le reste du menu
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.capture) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        const { action: target, slot } = this.capture;
        if (e.code === "Escape") {
          this.notice.textContent = "";
        } else if (e.code === "Delete" || e.code === "Backspace") {
          actions.bindings.clear(target, slot);
          this.notice.textContent = "";
        } else if (RESERVED.has(e.code)) {
          this.notice.textContent = `${keyName(e.code)} est réservée : choisis une autre touche.`;
          return; // on attend une autre touche
        } else {
          const lost = actions.bindings.assign(target, slot, e.code);
          this.notice.textContent = lost
            ? `${keyName(e.code)} servait à « ${actionLabel(lost)} » : elle sert maintenant à « ${actionLabel(target)} ».`
            : "";
        }
        this.stopCapture();
      },
      true,
    );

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

  /** Onglet Voiture : modèle, livrées toutes prêtes, couleur par zone, finition. */
  private buildCarPanel(panel: HTMLElement) {
    const { car } = this.actions;
    el("p", "om-note", panel).textContent =
      "Purement visuel : la conduite, la hitbox et le classement sont les mêmes quelle que soit la voiture.";

    const models = el("section", "om-section", panel);
    el("h3", "", models).textContent = "Modèle";
    const modelList = el("div", "om-choices", models);
    modelList.setAttribute("role", "radiogroup");
    const modelButtons = car.models.map((model) => {
      const b = el("button", "om-choice", modelList);
      b.type = "button";
      b.setAttribute("role", "radio");
      el("strong", "", b).textContent = model.label;
      el("small", "", b).textContent = model.credit;
      b.addEventListener("click", () => {
        car.setModel(model);
        this.refreshCar();
      });
      return { model, b };
    });

    const presets = el("section", "om-section", panel);
    el("h3", "", presets).textContent = "Livrées";
    const presetList = el("div", "om-presets", presets);
    const presetButtons = PRESETS.map((preset) => {
      const b = el("button", "om-preset", presetList);
      b.type = "button";
      const swatch = el("span", "om-swatch", b);
      swatch.style.background = `linear-gradient(135deg, ${preset.skin.body} 0 55%, ${preset.skin.wing} 55% 78%, ${preset.skin.nose} 78%)`;
      el("span", "", b).textContent = preset.name;
      b.addEventListener("click", () => {
        car.setSkin({ ...preset.skin });
        this.refreshCar();
      });
      return { preset, b };
    });

    const colors = el("section", "om-section", panel);
    el("h3", "", colors).textContent = "Couleurs";
    const pickers = SKIN_ZONES.map(({ key, label }) => {
      const row = el("label", "om-row om-color", colors);
      el("span", "", row).textContent = label;
      const input = el("input", "", row);
      input.type = "color";
      input.addEventListener("input", () => {
        car.setSkin({ ...car.skin(), [key]: input.value });
        this.refreshCar();
      });
      return { key, input };
    });

    const finishes = el("section", "om-section", panel);
    el("h3", "", finishes).textContent = "Finition";
    const finishBar = el("div", "om-segments", finishes);
    finishBar.setAttribute("role", "radiogroup");
    const finishButtons = FINISHES.map((finish) => {
      const b = el("button", "om-segment", finishBar);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.textContent = finish.label;
      b.addEventListener("click", () => {
        car.setSkin({ ...car.skin(), finish: finish.id });
        this.refreshCar();
      });
      return { finish, b };
    });

    this.refreshCar = () => {
      const model = car.model();
      const skin = car.skin();
      for (const { model: m, b } of modelButtons) b.setAttribute("aria-checked", String(m.id === model.id));
      for (const { preset, b } of presetButtons) b.classList.toggle("selected", sameSkin(preset.skin, skin));
      for (const { key, input } of pickers) if (input.value.toLowerCase() !== skin[key].toLowerCase()) input.value = skin[key];
      for (const { finish, b } of finishButtons) b.setAttribute("aria-checked", String(finish.id === skin.finish));
    };
    this.refreshCar();
  }

  private showTab(index: number) {
    this.stopCapture();
    // Onglet Voiture : fond net et menu sur le côté, pour voir la voiture changer en direct
    this.overlay.classList.toggle("preview", this.tabs[index]?.button.textContent === "Voiture");
    this.tabs.forEach((t, i) => {
      t.button.setAttribute("aria-selected", String(i === index));
      t.panel.hidden = i !== index;
    });
  }

  private renderKeys() {
    this.keyList.replaceChildren();
    let group = "";
    for (const a of ACTIONS) {
      if (a.id === "tuning" && !this.admin) continue;
      if (a.group !== group) {
        group = a.group;
        el("h3", "", this.keyList).textContent = group;
      }
      const row = el("div", "om-key-row", this.keyList);
      el("span", "", row).textContent = a.label;
      const keys = this.actions.bindings.keys(a.id);
      for (let slot = 0; slot < SLOTS; slot++) {
        const b = el("button", "om-key", row);
        b.type = "button";
        const code = keys[slot];
        const capturing = this.capture?.action === a.id && this.capture.slot === slot;
        b.textContent = capturing ? "…" : code ? keyName(code) : "—";
        b.classList.toggle("empty", !code);
        b.classList.toggle("capturing", capturing);
        b.setAttribute("aria-label", `${a.label}, touche ${slot + 1} : ${code ? keyName(code) : "aucune"}. Modifier`);
        b.addEventListener("click", () => this.startCapture(a.id, slot));
      }
    }
  }

  private startCapture(action: Action, slot: number) {
    this.capture = { action, slot };
    this.notice.textContent = `Appuie sur la touche pour « ${actionLabel(action)} »…`;
    this.actions.onCapture(true);
    this.renderKeys();
  }

  private stopCapture() {
    if (!this.capture) return;
    this.capture = null;
    this.actions.onCapture(false);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.renderKeys();
  }

  /** Affiche ou cache ce qui est réservé à l'administrateur. */
  setAdmin(on: boolean) {
    this.admin = on;
    this.adminSection.hidden = !on;
    this.renderKeys();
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
    // Les interrupteurs suivent ce qui a pu changer au clavier (touche du fantôme…)
    this.ghostSwitch.checked = this.actions.ghost.visible();
    this.skidSwitch.checked = this.actions.skids.visible();
    this.soundSwitch.checked = this.actions.sound.enabled;
    this.hitboxSwitch.checked = this.actions.hitbox.visible();
    this.refreshCar();
    this.overlay.hidden = false;
    this.overlay.querySelector<HTMLButtonElement>(".om-button.primary")?.focus();
    this.actions.onOpenChange(true);
  }

  close() {
    if (!this.openState) return;
    this.stopCapture();
    this.openState = false;
    this.overlay.hidden = true;
    // Rend le focus au jeu : Espace ne doit pas recliquer un bouton du menu
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.actions.onOpenChange(false);
  }
}
