import type { CarInput } from "@time-trial/shared/physics";
import type { KeyBindings } from "./keybindings";

/** Vrai quand la touche est destinée à un champ de saisie (pseudo…), pas à la voiture. */
function typingInField(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "INPUT") return (el as HTMLInputElement).type !== "range" && (el as HTMLInputElement).type !== "checkbox";
  return el.tagName === "TEXTAREA" || el.isContentEditable;
}

/** Lecture du clavier selon les touches choisies par le joueur (voir keybindings.ts). */
export class KeyboardInput {
  private down = new Set<string>();
  onReset: () => void = () => {};
  onToggleGhost: () => void = () => {};
  onChoosePseudo: () => void = () => {};
  onToggleTuning: () => void = () => {};
  onCycleCamera: () => void = () => {};
  /** Respawn demandé : transmis une seule fois, au prochain pas de physique. */
  private respawnPending = false;
  /** Touches 0 à 9 (rangée du haut, quelle que soit la disposition du clavier, ou pavé numérique). */
  onDigit: (digit: number) => void = () => {};
  /** Quand c'est faux (saisie d'une nouvelle touche dans le menu), le clavier est ignoré. */
  enabled = true;

  constructor(private bindings: KeyBindings) {
    window.addEventListener("keydown", (e) => {
      if (!this.enabled || typingInField(e)) return;
      const action = bindings.actionOf(e.code);
      // Empêche le défilement de la page par les touches de conduite
      if (action === "accelerate" || action === "brake" || action === "left" || action === "right") e.preventDefault();
      if (!e.repeat) {
        if (action === "restart") this.onReset();
        if (action === "ghost") this.onToggleGhost();
        if (action === "pseudo") this.onChoosePseudo();
        if (action === "tuning") this.onToggleTuning();
        if (action === "camera") this.onCycleCamera();
        if (action === "respawn") this.respawnPending = true;
        const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
        if (digit) this.onDigit(Number(digit[1]));
      }
      this.down.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.down.delete(e.code));
    window.addEventListener("blur", () => this.down.clear());
  }

  /** Oublie les touches enfoncées (changement de touches, pause). */
  clear() {
    this.down.clear();
    this.respawnPending = false;
  }

  private held(action: Parameters<KeyBindings["keys"]>[0]) {
    return this.bindings.keys(action).some((code) => this.down.has(code));
  }

  read(): CarInput {
    const left = this.held("left");
    const right = this.held("right");
    const input: CarInput = {
      throttle: this.held("accelerate") ? 1 : 0,
      brake: this.held("brake") ? 1 : 0,
      steer: (left ? 1 : 0) - (right ? 1 : 0),
    };
    if (this.respawnPending) {
      input.respawn = true;
      this.respawnPending = false;
    }
    return input;
  }
}
