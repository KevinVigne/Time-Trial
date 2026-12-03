import type { CarInput } from "./physics";

/** Lecture du clavier : flèches ou ZQSD / WASD, espace = frein, R = retry. */
export class KeyboardInput {
  private down = new Set<string>();
  onReset: () => void = () => {};
  onToggleGhost: () => void = () => {};

  constructor() {
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
      if (e.code === "KeyR" && !e.repeat) this.onReset();
      if (e.code === "KeyG" && !e.repeat) this.onToggleGhost();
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
