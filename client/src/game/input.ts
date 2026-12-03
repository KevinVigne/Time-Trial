import type { CarInput } from "@time-trial/shared/physics";

/** Vrai quand la touche est destinée à un champ de saisie (pseudo…), pas à la voiture. */
function typingInField(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "INPUT") return (el as HTMLInputElement).type !== "range";
  return el.tagName === "TEXTAREA" || el.isContentEditable;
}

/** Lecture du clavier : flèches ou ZQSD / WASD, espace = frein, R = retry. */
export class KeyboardInput {
  private down = new Set<string>();
  onReset: () => void = () => {};
  onToggleGhost: () => void = () => {};
  onChoosePseudo: () => void = () => {};
  onToggleMute: () => void = () => {};
  /** Touches 0 à 9 (rangée du haut, quelle que soit la disposition du clavier, ou pavé numérique). */
  onDigit: (digit: number) => void = () => {};

  constructor() {
    window.addEventListener("keydown", (e) => {
      if (typingInField(e)) return;
      if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
      if (e.code === "KeyR" && !e.repeat) this.onReset();
      if (e.code === "KeyG" && !e.repeat) this.onToggleGhost();
      if (e.code === "KeyP" && !e.repeat) this.onChoosePseudo();
      if (e.code === "KeyM" && !e.repeat) this.onToggleMute();
      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (digit && !e.repeat) this.onDigit(Number(digit[1]));
      this.down.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.down.delete(e.code));
    window.addEventListener("blur", () => this.down.clear());
  }

  private any(...codes: string[]) {
    return codes.some((c) => this.down.has(c));
  }

  read(): CarInput {
    const left = this.any("ArrowLeft", "KeyA", "KeyQ");
    const right = this.any("ArrowRight", "KeyD");
    return {
      throttle: this.any("ArrowUp", "KeyW", "KeyZ") ? 1 : 0,
      brake: this.any("ArrowDown", "KeyS", "Space") ? 1 : 0,
      steer: (left ? 1 : 0) - (right ? 1 : 0),
    };
  }
}
